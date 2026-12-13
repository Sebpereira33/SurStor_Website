package ai.surstor.node;

import convex.core.crypto.AKeyPair;
import convex.core.data.ACell;
import convex.core.data.AMap;
import convex.core.data.AString;
import convex.core.data.AccountKey;
import convex.core.data.Blob;
import convex.core.data.Maps;
import convex.core.data.Strings;
import convex.core.data.Vectors;
import convex.core.data.Index;
import convex.core.data.Keyword;
import convex.core.data.prim.CVMBool;
import convex.core.data.prim.CVMLong;
import convex.etch.EtchConfig;
import convex.etch.EtchStore;
import covia.venue.Config;
import convex.node.NodeServer;
import convex.lattice.LatticeContext;
import covia.lattice.Covia;
import covia.venue.CoviaApplication;
import covia.venue.Engine;
import covia.venue.Modules;
import java.io.IOException;
import java.nio.file.*;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.*;
import java.util.concurrent.locks.ReentrantLock;

/** Separate encrypted venue, identity and request serialization for each account. */
final class TenantManager implements AutoCloseable {
    interface Operation<T> { T run(Engine engine) throws Exception; }
    private static final class Tenant {
        final Engine engine;
        final NodeServer<Index<Keyword, ACell>> node;
        final EtchStore store;
        final byte[] key;
        final ReentrantLock lock = new ReentrantLock(true);
        int references;
        long lastUsed = System.nanoTime();
        Tenant(Engine engine, NodeServer<Index<Keyword, ACell>> node, EtchStore store, byte[] key) {
            this.engine = engine; this.node = node; this.store = store; this.key = key;
        }
        void close() {
            try { engine.close(); }
            finally {
                try { node.close(); } catch (IOException e) { throw new IllegalStateException("Vault shutdown failed"); }
                finally { try { store.close(); } finally { Arrays.fill(key, (byte) 0); } }
            }
        }
    }

    private final AccountStore accounts;
    private final Path root;
    private final Path module;
    private final int maxOpen;
    private final long maxVaultBytes;
    private final Map<String, Tenant> open = new HashMap<>();
    private boolean closed;

    TenantManager(AccountStore accounts, Path data, Path module, int maxOpen) throws IOException {
        this(accounts, data, module, maxOpen, 256L * 1024 * 1024);
    }

    TenantManager(AccountStore accounts, Path data, Path module, int maxOpen, long maxVaultBytes) throws IOException {
        this.accounts = accounts;
        this.module = module.toRealPath();
        if (maxOpen < 1 || maxOpen > 16) throw new IllegalArgumentException("Invalid vault capacity");
        this.maxOpen = maxOpen;
        if (maxVaultBytes < 16 * 1024 * 1024L) throw new IllegalArgumentException("Vault capacity must be at least 16 MiB");
        this.maxVaultBytes = maxVaultBytes;
        root = data.resolve("vaults");
        Files.createDirectories(root);
        if (Files.isSymbolicLink(root)) throw new IOException("Vault directory cannot be a symbolic link");
        privateDirectory(root);
    }

    /** Apply conservative disk budgets before a new artifact, while its tenant lock is held. */
    void requireCapacity(AccountStore.User user) throws IOException {
        Path file = root.resolve(user.id()).resolve("etch");
        if (Files.size(file) >= maxVaultBytes - 1024 * 1024
                || Files.getFileStore(root).getUsableSpace() < 256L * 1024 * 1024)
            throw new IllegalArgumentException("Vault storage capacity reached");
    }

    <T> T withUser(AccountStore.User user, Operation<T> action) throws Exception {
        Tenant tenant;
        synchronized (this) {
            if (closed) throw new IllegalStateException("Vault service is closing");
            tenant = open.get(user.id());
            if (tenant == null) {
                if (open.size() >= maxOpen) {
                    var candidate = open.entrySet().stream().filter(e -> e.getValue().references == 0)
                        .min(Comparator.comparingLong(e -> e.getValue().lastUsed)).orElse(null);
                    if (candidate == null) throw new BusyException();
                    open.remove(candidate.getKey());
                    candidate.getValue().close();
                }
                tenant = start(user.id());
                open.put(user.id(), tenant);
            }
            tenant.references++;
        }
        tenant.lock.lock();
        try { return action.run(tenant.engine); }
        finally {
            tenant.lock.unlock();
            synchronized (this) { tenant.references--; tenant.lastUsed = System.nanoTime(); notifyAll(); }
        }
    }

    static final class BusyException extends IllegalStateException {
        BusyException() { super("All vault workers are busy; try again shortly"); }
    }

    private Tenant start(String accountId) throws Exception {
        // UUIDs originate in the authenticated account registry, never a URL/header.
        if (!UUID.fromString(accountId).toString().equals(accountId)) throw new SecurityException("Invalid account");
        var material = accounts.material(accountId);
        byte[] key = material.key();
        byte[] seed = material.seed();
        EtchStore store = null;
        NodeServer<Index<Keyword, ACell>> node = null;
        Engine engine = null;
        try {
            Path directory = root.resolve(accountId);
            boolean fresh = accounts.reserveVault(accountId);
            if (fresh) {
                // Reservation is durable first. A partial first creation requires operator
                // inspection; it must never silently adopt leftovers or replace lost data.
                Files.createDirectory(directory);
            } else if (!Files.isDirectory(directory, LinkOption.NOFOLLOW_LINKS)
                    || !Files.isRegularFile(directory.resolve("etch"), LinkOption.NOFOLLOW_LINKS)
                    || Files.size(directory.resolve("etch")) == 0) {
                throw new IOException("Allocated vault storage is missing; restore it instead of creating an empty vault");
            }
            if (Files.isSymbolicLink(directory)) throw new IOException("Vault directory cannot be a symbolic link");
            privateDirectory(directory);
            Path file = directory.resolve("etch");
            if (Files.isSymbolicLink(file)) throw new IOException("Vault file cannot be a symbolic link");
            // Never adopt residual plaintext identity/index files as protected data.
            try (var paths = Files.list(directory)) {
                if (paths.anyMatch(p -> !p.getFileName().toString().equals("etch"))) {
                    throw new IOException("Unexpected files in encrypted vault");
                }
            }
            AccountKey keyHint = AKeyPair.create(Blob.wrap(key)).getAccountKey();
            AMap<AString, ACell> policy = Maps.of(
                Strings.create("version"), CVMLong.create(3),
                Strings.create("cipher"), Strings.create("aes-256-ctr"),
                Strings.create("encryptIndex"), CVMBool.TRUE,
                Strings.create("publicKeyHint"), keyHint);
            Config policyConfig = new Config(Maps.of(Strings.create("etch"), policy));
            EtchConfig etch = policyConfig.getEtchConfig(hint -> {
                if (hint != null && !hint.equals(keyHint)) throw new SecurityException("Incorrect vault key");
                return key;
            });
            store = EtchStore.create(file.toFile(), etch);
            EtchConfig actual = store.getEtch().getConfig();
            if (actual.getVersion() != 3 || actual.getCipherMode() != etch.getCipherMode() || !actual.isIndexEncrypted()) {
                throw new IOException("Encrypted vault policy mismatch");
            }
            Files.setPosixFilePermissions(file, PosixFilePermissions.fromString("rw-------"));
            AMap<AString, ACell> config = Maps.of(
                Strings.create("name"), Strings.create("Private SurStor vault"),
                Strings.create("hostname"), Strings.create("localhost"),
                Strings.create("port"), CVMLong.ZERO,
                Strings.create("bindAddress"), Strings.create("127.0.0.1"),
                Strings.create("store"), Strings.create(file.toString()),
                Strings.create("etch"), policy,
                Strings.create("seed"), Strings.create(java.util.HexFormat.of().formatHex(seed)),
                Strings.create("storage"), Maps.of(Strings.create("content"), Strings.create("lattice")),
                Strings.create("auth"), Maps.of(Strings.create("public"), Maps.of(Strings.create("caps"), Strings.create("unrestricted"))),
                Strings.create("mcp"), Maps.of(Strings.create("includeAdapters"), Vectors.of(Strings.create("surstor"))),
                Strings.create("adapters"), Maps.of(Strings.create("surstor"), Maps.of(
                    Strings.create("encrypted-input-only"), CVMBool.TRUE,
                    Strings.create("search-enabled"), Strings.create("false"),
                    Strings.create("session-budget-usd"), Strings.create("5.00"))),
                Strings.create("modules"), Vectors.of(Strings.create(module.toString())));
            // Blob.wrap adopts its byte array. The keypair must own a separate
            // immutable copy before the temporary material is wiped in finally.
            AKeyPair identity = AKeyPair.create(Blob.wrap(seed.clone()));
            node = new NodeServer<>(Covia.ROOT, store, convex.node.NodeConfig.port(-1));
            node.setMergeContext(LatticeContext.create(null, identity));
            node.launch(); // Restore the durable root BEFORE constructing the tenant engine.
            engine = new Engine(new Config(config), CoviaApplication.connect(node.getRootComponent()), identity).start();
            // Load only the configured SurStor module. No HTTP listeners, generic
            // adapters, demo assets, plaintext captures or persisted invocation jobs.
            Modules.loadModules(engine);
            engine.materialiseBootstrapState();
            engine.flush();
            return new Tenant(engine, node, store, key);
        } catch (Exception e) {
            try { if (engine != null) engine.close(); } catch (Exception failure) { e.addSuppressed(failure); }
            try { if (node != null) node.close(); } catch (Exception failure) { e.addSuppressed(failure); }
            try { if (store != null) store.close(); } catch (Exception failure) { e.addSuppressed(failure); }
            Arrays.fill(key, (byte) 0);
            throw e;
        } finally { Arrays.fill(seed, (byte) 0); }
    }

    private static void privateDirectory(Path path) throws IOException {
        Files.setPosixFilePermissions(path, PosixFilePermissions.fromString("rwx------"));
    }

    @Override public synchronized void close() {
        closed = true;
        // Gateway stops accepting work before closing tenants. Wait for in-flight calls.
        long deadline = System.nanoTime() + java.util.concurrent.TimeUnit.SECONDS.toNanos(60);
        while (open.values().stream().anyMatch(t -> t.references > 0)) {
            long remaining = deadline - System.nanoTime();
            if (remaining <= 0) throw new IllegalStateException("Vault requests did not drain");
            try { wait(Math.min(1000, Math.max(1, remaining / 1_000_000))); }
            catch (InterruptedException e) { Thread.currentThread().interrupt(); throw new IllegalStateException("Interrupted shutdown"); }
        }
        for (Tenant tenant : open.values()) tenant.close();
        open.clear();
    }
}
