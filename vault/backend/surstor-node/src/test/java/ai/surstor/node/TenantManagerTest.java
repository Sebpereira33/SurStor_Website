package ai.surstor.node;

import static org.junit.jupiter.api.Assertions.*;

import convex.core.data.ACell;
import convex.core.data.AMap;
import convex.core.data.AString;
import convex.core.data.Maps;
import convex.core.data.Strings;
import convex.core.util.JSON;
import covia.venue.Engine;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Real packaged-module, encrypted Etch and headless tenant-engine boundaries. */
class TenantManagerTest {
    @TempDir Path directory;
    // Reactor `verify` packages the adapter before running the node module tests.
    private static final Path MODULE = Path.of(System.getProperty("surstor.test.module", ""));
    private record Client(AccountStore.User user, String vaultId) {}
    private record Saved(String id, String content, String sessionTag) {}

    @AfterEach void releaseClosedStoreMappings() { System.gc(); }

    private final class Fixture implements AutoCloseable {
        final Path data;
        final Path master;
        final AccountStore accounts;
        final TenantManager tenants;
        Fixture(String name, int maxOpen) throws Exception {
            assertTrue(Files.isRegularFile(MODULE), "Build the adapter module with reactor verify before these tests");
            data = directory.resolve(name);
            master = directory.resolve(name + "-master.key");
            Files.write(master, AccountCrypto.random(32));
            accounts = new AccountStore(data, master);
            tenants = new TenantManager(accounts, data, MODULE, maxOpen);
        }
        Client register(String name) throws Exception {
            String vaultId = UUID.randomUUID().toString();
            String envelope = JSON.toString(Map.of("version", 1, "vaultId", vaultId,
                "kdf", Map.of("name", "PBKDF2-SHA256", "iterations", 600000, "salt", binary(32)),
                "password", Map.of("iv", binary(12), "ciphertext", binary(48)),
                "recovery", Map.of("iv", binary(12), "ciphertext", binary(48))));
            return new Client(accounts.register(name, binary(32), binary(32), envelope).user(), vaultId);
        }
        @Override public void close() throws Exception {
            try { tenants.close(); } finally { accounts.close(); }
        }
    }

    @Test void accountsHaveSeparateRealStoresAndOnlyTheSurstorAdapter() throws Exception {
        String outerMarker = Base64.getUrlEncoder().withoutPadding().encodeToString(
            "synthetic-opaque-ciphertext-marker-for-outer-storage-check".repeat(4).getBytes(StandardCharsets.UTF_8));
        Client alice; Client bob; Saved aliceSaved; Saved bobSaved; Path data;
        try (Fixture f = new Fixture("isolated", 2)) {
            data = f.data; alice = f.register("alice"); bob = f.register("bob");
            aliceSaved = save(f.tenants, alice, outerMarker);
            bobSaved = save(f.tenants, bob, binary(96));
            assertNotEquals(aliceSaved.id, bobSaved.id);
            String aliceIdentity = f.tenants.withUser(alice.user, engine -> {
                assertEquals(Set.of("surstor"), engine.getAdapterNames());
                assertNull(engine.getAdapter("http")); assertNull(engine.getAdapter("grid"));
                assertNull(engine.getAdapter("file")); assertNull(engine.getAdapter("secret"));
                assertEquals(aliceSaved.content, invoke(engine, "retrieve", Map.of("id", aliceSaved.id)).get("content"));
                assertTrue(Boolean.TRUE.equals(invoke(engine, "verify", Map.of("id", aliceSaved.id, "deep", true)).get("valid")));
                assertThrows(ExecutionException.class, () -> invoke(engine, "retrieve", Map.of("id", bobSaved.id)));
                List<?> rows = (List<?>) invoke(engine, "list", Map.of()).get("items");
                assertEquals(1, rows.size()); assertEquals(aliceSaved.id, ((Map<?, ?>) rows.getFirst()).get("id"));
                return engine.getDIDString().toString();
            });
            String bobIdentity = f.tenants.withUser(bob.user, engine -> {
                assertEquals(Set.of("surstor"), engine.getAdapterNames());
                assertEquals(bobSaved.content, invoke(engine, "retrieve", Map.of("id", bobSaved.id)).get("content"));
                assertThrows(ExecutionException.class, () -> invoke(engine, "retrieve", Map.of("id", aliceSaved.id)));
                assertEquals(1, ((List<?>) invoke(engine, "list", Map.of()).get("items")).size());
                return engine.getDIDString().toString();
            });
            assertNotEquals(aliceIdentity, bobIdentity);
            // The server boundary must not turn off ciphertext-only input merely
            // because a trusted embedder calls the adapter without HTTP.
            f.tenants.withUser(alice.user, engine -> {
                assertThrows(ExecutionException.class, () -> invoke(engine, "store", Map.of(
                    "content", "plaintext is forbidden", "contentType", "text",
                    "sessionId", aliceSaved.sessionTag, "agentId", "encrypted-client")));
                assertEquals(1, ((List<?>) invoke(engine, "list", Map.of()).get("items")).size());
                return null;
            });
        }
        for (Client client : List.of(alice, bob)) {
            Path vault = data.resolve("vaults").resolve(client.user.id());
            try (var files = Files.list(vault)) {
                assertEquals(List.of("etch"), files.map(path -> path.getFileName().toString()).toList(),
                    "No signing seed, file-content store or plaintext search index may appear beside Etch");
            }
            assertEquals(PosixFilePermissions.fromString("rwx------"), Files.getPosixFilePermissions(vault));
            assertEquals(PosixFilePermissions.fromString("rw-------"), Files.getPosixFilePermissions(vault.resolve("etch")));
        }
        String disk = new String(Files.readAllBytes(data.resolve("vaults").resolve(alice.user.id()).resolve("etch")), StandardCharsets.ISO_8859_1);
        assertFalse(disk.contains(outerMarker), "The outer Etch encryption must also hide the client ciphertext on disk");
        assertFalse(disk.contains(aliceSaved.content));
    }

    @Test void maxOpenOneEvictsAndReopensWithoutLosingRecordsOrSigningIdentity() throws Exception {
        Client alice; Client bob; Saved a; Saved b; String aliceIdentity; Path data; Path master;
        try (Fixture f = new Fixture("eviction", 1)) {
            data = f.data; master = f.master;
            alice = f.register("alice"); bob = f.register("bob");
            AtomicReference<Engine> original = new AtomicReference<>();
            aliceIdentity = f.tenants.withUser(alice.user, engine -> { original.set(engine); return engine.getDIDString().toString(); });
            a = save(f.tenants, alice, binary(96));
            b = save(f.tenants, bob, binary(96)); // Capacity one must close Alice first.
            f.tenants.withUser(alice.user, engine -> {
                assertNotSame(original.get(), engine, "Alice must have been evicted at capacity one");
                assertEquals(aliceIdentity, engine.getDIDString().toString());
                assertEquals(a.content, invoke(engine, "retrieve", Map.of("id", a.id)).get("content"));
                assertEquals(Boolean.TRUE, invoke(engine, "verify", Map.of("id", a.id, "deep", true)).get("valid"));
                return null;
            });
            assertEquals(b.content, f.tenants.withUser(bob.user, engine -> invoke(engine, "retrieve", Map.of("id", b.id)).get("content")));
        }
        // Restart both the encrypted account registry and tenant manager, not just an adapter object.
        try (AccountStore accounts = new AccountStore(data, master);
             TenantManager restarted = new TenantManager(accounts, data, MODULE, 1)) {
            restarted.withUser(alice.user, engine -> {
                assertEquals(aliceIdentity, engine.getDIDString().toString());
                assertEquals(a.content, invoke(engine, "retrieve", Map.of("id", a.id)).get("content"));
                assertEquals(Boolean.TRUE, invoke(engine, "verify", Map.of("id", a.id, "deep", true)).get("valid"));
                return null;
            });
            assertEquals(b.content, restarted.withUser(bob.user, engine -> invoke(engine, "retrieve", Map.of("id", b.id)).get("content")));
        }
    }

    @Test void missingAllocatedDirectoryOrEtchNeverBecomesAnEmptyReplacement() throws Exception {
        for (String missing : List.of("directory", "etch")) {
            Client alice; Saved saved; Path data; Path master;
            try (Fixture f = new Fixture("missing-" + missing, 1)) {
                alice = f.register("alice"); saved = save(f.tenants, alice, binary(96));
                data = f.data; master = f.master;
            }
            Path vault = data.resolve("vaults").resolve(alice.user.id());
            Path missingPath = missing.equals("directory") ? vault : vault.resolve("etch");
            Path retained = directory.resolve("retained-" + missing);
            Files.move(missingPath, retained); // Preserve original bytes for a recovery test below.
            try (AccountStore accounts = new AccountStore(data, master);
                 TenantManager manager = new TenantManager(accounts, data, MODULE, 1)) {
                IOException failure = assertThrows(IOException.class, () -> manager.withUser(alice.user, engine -> null));
                assertTrue(failure.getMessage().contains("Allocated vault storage is missing"));
                assertFalse(Files.exists(missingPath), "Lost storage must not be silently recreated");
                assertThrows(IOException.class, () -> manager.withUser(alice.user, engine -> null));
                assertFalse(Files.exists(missingPath), "A second attempt must remain closed");
            }
            Files.move(retained, missingPath);
            try (AccountStore accounts = new AccountStore(data, master);
                 TenantManager restored = new TenantManager(accounts, data, MODULE, 1)) {
                assertEquals(saved.content, restored.withUser(alice.user, engine -> invoke(engine, "retrieve", Map.of("id", saved.id)).get("content")));
            }
        }
    }

    @Test void zeroLengthAllocatedEtchAndInterruptedAllocationRemainClosed() throws Exception {
        try (Fixture f = new Fixture("incomplete", 1)) {
            Client emptyFile = f.register("empty-file"); Client absentDirectory = f.register("absent-directory");
            // Simulate a process interruption after the durable allocation fence.
            assertTrue(f.accounts.reserveVault(emptyFile.user.id()));
            assertTrue(f.accounts.reserveVault(absentDirectory.user.id()));
            Path emptyVault = f.data.resolve("vaults").resolve(emptyFile.user.id());
            Files.createDirectory(emptyVault); Files.createFile(emptyVault.resolve("etch"));
            assertThrows(IOException.class, () -> f.tenants.withUser(emptyFile.user, engine -> null));
            assertEquals(0, Files.size(emptyVault.resolve("etch")));
            assertThrows(IOException.class, () -> f.tenants.withUser(absentDirectory.user, engine -> null));
            assertFalse(Files.exists(f.data.resolve("vaults").resolve(absentDirectory.user.id())));
        }
    }

    private static Saved save(TenantManager tenants, Client client, String ciphertext) throws Exception {
        String tag = binary(32);
        String content = JSON.toString(Map.of("format", "surstor-e2e/1", "vaultId", client.vaultId,
            "recordId", UUID.randomUUID().toString(), "sessionTag", tag,
            "iv", binary(12), "ciphertext", ciphertext));
        return tenants.withUser(client.user, engine -> {
            Map<?, ?> result = invoke(engine, "store", Map.of("content", content,
                "contentType", "text", "sessionId", tag, "agentId", "encrypted-client"));
            engine.flush();
            return new Saved((String) result.get("id"), content, tag);
        });
    }

    private static Map<?, ?> invoke(Engine engine, String operation, Map<String, ?> arguments) throws Exception {
        AMap<AString, ACell> metadata = Maps.of(Strings.create("operation"), Maps.of(
            Strings.create("adapter"), Strings.create("surstor:" + operation)));
        var context = covia.venue.RequestContext.of(Strings.create(engine.getDIDString() + ":public"));
        ACell value = engine.getAdapter("surstor").invokeFuture(context, metadata,
            JSON.parse(JSON.toString(arguments))).get();
        return (Map<?, ?>) JSON.jvm(JSON.toString(value));
    }

    private static String binary(int size) {
        return Base64.getUrlEncoder().withoutPadding().encodeToString(AccountCrypto.random(size));
    }
}
