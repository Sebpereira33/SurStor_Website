package ai.surstor.node;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.channels.FileLock;
import java.nio.channels.OverlappingFileLockException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.nio.file.attribute.PosixFilePermissions;
import java.security.GeneralSecurityException;
import java.time.Clock;
import java.util.Arrays;
import java.util.Base64;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import convex.core.util.JSON;

/**
 * One-writer, encrypted account registry for a single hosted SurStor installation.
 *
 * <p>All account metadata, authentication-proof verifiers, opaque client key
 * envelopes, storage keys, signing seeds and credential hashes live in one
 * AES-256-GCM envelope. These server storage keys cannot decrypt client content.
 * The browser password, recovery code, vault root and wrapping keys never enter
 * this class. The random master
 * key is supplied by an operator outside the data directory. Every successful
 * mutation atomically replaces and fsyncs the file before becoming visible in
 * memory. A failed write poisons this instance: restart and inspect durable state
 * instead of guessing whether an authentication change committed.</p>
 *
 * <p>Authentication returns null for invalid/expired credentials. Validation throws
 * IllegalArgumentException; failed authentication/authorization throws
 * SecurityException. Mutations and construction may throw IOException. Public
 * records deliberately exclude persistent password and key material. Methods
 * accepting User re-resolve its ID and role from current durable state.</p>
 */
public final class AccountStore implements AutoCloseable {
    static final int MAX_ACCOUNTS = 100;
    static final long SESSION_TTL = 24 * 60 * 60 * 1000L;
    static final long API_TOKEN_TTL = 30 * SESSION_TTL;
    static final long OAUTH_IDLE_TTL = 30 * SESSION_TTL, OAUTH_ABSOLUTE_TTL = 90 * SESSION_TTL;
    private static final int MAX_FILE_BYTES = 16 * 1024 * 1024;
    private static final int MAX_CONFIGURED_ACCOUNTS = 1000;
    private static final int MAX_SESSIONS = MAX_CONFIGURED_ACCOUNTS * 5;
    private static final int MAX_API_TOKENS = MAX_CONFIGURED_ACCOUNTS * 32;
    private static final LinkOption[] NOFOLLOW = {LinkOption.NOFOLLOW_LINKS};

    public record User(String id, String username, String role, long createdAt) {}
    /** Server-side Etch encryption and node-signing material, never client E2E key material. */
    public record VaultMaterial(byte[] key, byte[] seed) {
        public VaultMaterial { key = key.clone(); seed = seed.clone(); }
        @Override public byte[] key() { return key.clone(); }
        @Override public byte[] seed() { return seed.clone(); }
    }
    public record Session(User user, String token, String csrfToken, long expiresAt) {}
    public record Authenticated(User user, String sessionId, String csrfToken, long expiresAt, boolean apiToken) {
        boolean uploadOnly() { return apiToken && UUID.fromString(sessionId).version() == 8; }
    }
    public record ApiToken(String id, String name, long createdAt, long expiresAt) {
        boolean uploadOnly() { return UUID.fromString(id).version() == 8; }
    }
    public record IssuedApiToken(ApiToken info, String secret) {}
    public static final class EncryptionException extends IOException {
        public EncryptionException(String message) { super(message); }
    }
    private record Account(User user, byte[] salt, byte[] passwordHash, byte[] recoverySalt,
            byte[] recoveryHash, String keyEnvelope, byte[] key, byte[] seed, boolean vaultAllocated) {}
    private record Envelope(String vaultId, String salt, String recoveryIv, String recoveryCiphertext) {
        String challenge() {
            return "{\"version\":1,\"vaultId\":\"" + vaultId + "\",\"kdf\":{\"name\":\"PBKDF2-SHA256\",\"iterations\":600000,\"salt\":\"" + salt + "\"}}";
        }
    }
    private record StoredSession(String id, String userId, long createdAt, long expiresAt) {}
    private record StoredApiToken(ApiToken info, String userId, String grantId) {
        StoredApiToken(ApiToken info, String userId) { this(info, userId, null); }
    }
    private record OAuthGrant(String id, String userId, String clientId, String resource, String recipient,
            long createdAt, long idleExpiresAt, long absoluteExpiresAt, long generation, String refreshHash) {}
    record OAuthTokens(String accessToken, String refreshToken, long accessExpiresAt) {
        @Override public String toString() { return "OAuth tokens (credentials redacted)"; }
    }
    private static final class State {
        final Map<String, Account> accounts = new HashMap<>();
        // Existing username accounts can add one login alias without changing their vault ID.
        final Map<String, String> aliases = new HashMap<>();
        final Map<String, StoredSession> sessions = new HashMap<>();
        final Map<String, StoredApiToken> tokens = new HashMap<>();
        final Map<String, OAuthGrant> grants = new HashMap<>();
        boolean oauthFormat;
        State copy() {
            State result = new State();
            result.accounts.putAll(accounts); result.sessions.putAll(sessions);
            result.tokens.putAll(tokens); result.aliases.putAll(aliases);
            result.grants.putAll(grants); result.oauthFormat = oauthFormat;
            return result;
        }
    }

    private final Path directory;
    private final Path file;
    private final byte[] masterKey;
    private final byte[] dummySalt = AccountCrypto.random(16);
    private final Clock clock;
    private final int maxAccounts;
    private final FileChannel lockChannel;
    private final FileLock lock;
    private State state;
    private boolean closed;
    private boolean poisoned;

    public AccountStore(Path dataDirectory, Path masterKeyFile) throws IOException {
        this(dataDirectory, masterKeyFile, MAX_ACCOUNTS, Clock.systemUTC());
    }

    public AccountStore(Path dataDirectory, Path masterKeyFile, int maxAccounts) throws IOException {
        this(dataDirectory, masterKeyFile, maxAccounts, Clock.systemUTC());
    }

    AccountStore(Path dataDirectory, Path masterKeyFile, int maxAccounts, Clock clock) throws IOException {
        if (maxAccounts < 1 || maxAccounts > MAX_CONFIGURED_ACCOUNTS)
            throw new IllegalArgumentException("Account capacity must be between 1 and 1000");
        this.maxAccounts = maxAccounts;
        this.clock = clock;
        Files.createDirectories(dataDirectory);
        this.directory = dataDirectory.toRealPath();
        Path actualKey = masterKeyFile.toRealPath();
        if (actualKey.startsWith(directory)) throw new IOException("Keep the master key outside the account data directory");
        if (!Files.isRegularFile(actualKey) || Files.size(actualKey) != 32)
            throw new EncryptionException("The master key must contain exactly 32 raw bytes");
        this.masterKey = Files.readAllBytes(actualKey);
        if (masterKey.length != 32) throw new EncryptionException("The master key must contain exactly 32 raw bytes");
        this.file = directory.resolve("accounts.enc");
        Path lockFile = directory.resolve(".accounts.lock");
        if (Files.isSymbolicLink(file) || Files.isSymbolicLink(lockFile))
            throw new IOException("Account database and lock must not be symbolic links");
        FileChannel channel = FileChannel.open(lockFile, StandardOpenOption.CREATE, StandardOpenOption.WRITE);
        FileLock acquired = null;
        try {
            permissions(lockFile);
            try { acquired = channel.tryLock(); }
            catch (OverlappingFileLockException e) { throw new IOException("Account database is already open by another writer"); }
            if (acquired == null) throw new IOException("Account database is already open by another writer");
            if (Files.exists(file, NOFOLLOW)) {
                if (!Files.isRegularFile(file, NOFOLLOW) || Files.size(file) > MAX_FILE_BYTES)
                    throw new EncryptionException("Invalid encrypted account database");
                byte[] plaintext = null;
                try {
                    plaintext = AccountCrypto.decrypt(masterKey, Files.readAllBytes(file));
                    this.state = decode(plaintext);
                } catch (GeneralSecurityException | RuntimeException | IOException e) {
                    throw new EncryptionException("Account database cannot be decrypted or validated; verify the master key and restore a valid backup if needed");
                } finally { if (plaintext != null) Arrays.fill(plaintext, (byte) 0); }
            } else {
                try (var entries = Files.list(directory)) {
                    if (entries.anyMatch(p -> !p.getFileName().toString().equals(".accounts.lock")
                            && !p.getFileName().toString().equals("lost+found")))
                        throw new EncryptionException("Account registry is missing from a nonempty data directory; restore the registry instead of creating new keys");
                }
                this.state = new State();
                persist(state);
            }
        } catch (IOException | RuntimeException e) {
            if (acquired != null) acquired.release();
            channel.close(); Arrays.fill(masterKey, (byte) 0); throw e;
        }
        this.lockChannel = channel; this.lock = acquired;
    }

    /** Open registration. Every account is an ordinary user; there is no first-user administrator. */
    public synchronized Session register(String username, String authProof, String recoveryAuthProof, String keyEnvelope) throws IOException {
        requireOpen(); String normalized = username(username); proof(authProof); proof(recoveryAuthProof);
        parseEnvelope(keyEnvelope);
        if (find(normalized) != null) throw new IllegalArgumentException("That username is unavailable");
        if (state.accounts.size() >= maxAccounts) throw new IllegalArgumentException("Account limit reached");
        State next = cleanCopy();
        User user = new User(UUID.randomUUID().toString(), normalized, "user", now());
        byte[] salt = AccountCrypto.random(16), recoverySalt = AccountCrypto.random(16);
        next.accounts.put(user.id, new Account(user, salt, AccountCrypto.passwordHash(authProof, salt),
            recoverySalt, AccountCrypto.passwordHash(recoveryAuthProof, recoverySalt), keyEnvelope,
            AccountCrypto.random(32), AccountCrypto.random(32), false));
        Session session = newSession(next, user); commit(next); return session;
    }

    /** Public derivation parameters only. Unknown names receive stable pseudorandom dummy parameters. */
    public synchronized String challenge(String username) {
        requireOpen(); String normalized = username(username); Account account = find(normalized);
        if (account != null) return parseEnvelope(account.keyEnvelope).challenge();
        byte[] id = Base64.getUrlDecoder().decode(AccountCrypto.csrfToken(masterKey, "challenge-id:" + normalized));
        id[6] = (byte) ((id[6] & 0x0f) | 0x40); id[8] = (byte) ((id[8] & 0x3f) | 0x80);
        ByteBuffer bytes = ByteBuffer.wrap(id);
        String vaultId = new UUID(bytes.getLong(), bytes.getLong()).toString();
        return new Envelope(vaultId, AccountCrypto.csrfToken(masterKey, "challenge-salt:" + normalized), null, null).challenge();
    }

    /** Only expose the encrypted wrappers after authenticating a browser or recovery proof. */
    public synchronized String envelope(User user) { requireOpen(); return account(user).keyEnvelope; }

    public synchronized Session login(String username, String authProof) throws IOException {
        requireOpen();
        Account account = null;
        try { account = find(username(username)); } catch (IllegalArgumentException ignored) {}
        boolean validFormat = isProof(authProof);
        String candidate = validFormat ? authProof : "invalid-authentication-proof";
        boolean valid = AccountCrypto.verifyPassword(candidate, account == null ? dummySalt : account.salt,
            account == null ? new byte[32] : account.passwordHash);
        if (!valid || account == null || !validFormat)
            throw new SecurityException("Invalid username or password");
        State next = cleanCopy(); Session session = newSession(next, account.user); commit(next); return session;
    }

    /** Cookie authentication. API tokens deliberately cannot authenticate as browser sessions. */
    public synchronized Authenticated authenticate(String token) {
        requireOpen(); String hash = tokenHash(token);
        StoredSession session = hash == null ? null : state.sessions.get(hash);
        if (session == null || session.expiresAt <= now()) return null;
        Account account = state.accounts.get(session.userId);
        return account == null ? null : new Authenticated(account.user, session.id,
            AccountCrypto.csrfToken(masterKey, token), session.expiresAt, false);
    }

    /** Bearer authentication for separately revocable personal API credentials. */
    public synchronized Authenticated authenticateApiToken(String token) {
        requireOpen();
        if (token == null || !token.matches("(?:ss[tu]_[A-Za-z0-9_-]{43}|ssm_[A-Za-z0-9_-]{43}[.][A-Za-z0-9_-]{43})")) return null;
        boolean upload = !token.startsWith("sst_");
        String hash = upload ? AccountCrypto.uploadDigest(masterKey, token) : tokenHash(token);
        StoredApiToken stored = hash == null ? null : state.tokens.get(hash);
        if (stored == null || stored.info.uploadOnly() != upload || stored.info.expiresAt <= now()) return null;
        Account account = state.accounts.get(stored.userId);
        return account == null ? null : new Authenticated(account.user, stored.info.id, null, stored.info.expiresAt, true);
    }

    public synchronized void requireCsrf(Authenticated authenticated, String token) {
        requireOpen();
        if (authenticated == null || authenticated.apiToken || authenticated.expiresAt <= now()
                || !AccountCrypto.equal(authenticated.csrfToken, token)
                || state.sessions.values().stream().noneMatch(s -> s.id.equals(authenticated.sessionId)
                    && s.userId.equals(authenticated.user.id) && s.expiresAt > now()))
            throw new SecurityException("Invalid request verification token");
    }

    public synchronized void logout(String token) throws IOException {
        requireOpen(); String hash = tokenHash(token);
        if (hash == null || !state.sessions.containsKey(hash)) return;
        State next = cleanCopy(); next.sessions.remove(hash); commit(next);
    }

    /** Browser supplies a rewrapped client key, never its plaintext password or encryption key. */
    public synchronized void changePassword(User user, String currentProof, String newProof, String newEnvelope) throws IOException {
        requireOpen(); Account account = account(user); proof(newProof); validateRewrap(account.keyEnvelope, newEnvelope);
        if (!isProof(currentProof) || !AccountCrypto.verifyPassword(currentProof, account.salt, account.passwordHash))
            throw new SecurityException("Current password is incorrect");
        State next = cleanCopy(); replaceProof(next, account, newProof, newEnvelope); commit(next);
    }

    public synchronized String recoveryEnvelope(String username, String recoveryProof) {
        requireOpen(); return verifyRecovery(username, recoveryProof).keyEnvelope;
    }

    /** Recovery requires the browser's domain-separated recovery proof; operators cannot reset client keys. */
    public synchronized Session recover(String username, String recoveryProof, String newProof, String newEnvelope) throws IOException {
        requireOpen(); proof(newProof); Account account = verifyRecovery(username, recoveryProof);
        validateRewrap(account.keyEnvelope, newEnvelope);
        State next = cleanCopy(); replaceProof(next, account, newProof, newEnvelope);
        Session session = newSession(next, account.user); commit(next); return session;
    }

    private Account verifyRecovery(String username, String recoveryProof) {
        Account account = null;
        try { account = find(username(username)); } catch (IllegalArgumentException ignored) {}
        boolean validFormat = isProof(recoveryProof);
        boolean valid = AccountCrypto.verifyPassword(validFormat ? recoveryProof : "invalid-recovery-proof",
            account == null ? dummySalt : account.recoverySalt, account == null ? new byte[32] : account.recoveryHash);
        if (!valid || account == null || !validFormat) throw new SecurityException("Invalid recovery credentials");
        return account;
    }

    /** Internal tenant manager only: callers must derive userId from authenticated session state. */
    public synchronized VaultMaterial material(String userId) {
        requireOpen(); Account account = state.accounts.get(userId);
        if (account == null) throw new IllegalArgumentException("Account not found");
        return new VaultMaterial(account.key, account.seed);
    }

    /**
     * Durable one-time allocation fence for the tenant manager. True authorizes
     * creation only in a previously absent directory. False requires an existing
     * encrypted store; a missing store is data loss, never an empty new vault.
     * An interrupted initial creation deliberately requires operator recovery.
     */
    public synchronized boolean reserveVault(String userId) throws IOException {
        requireOpen(); Account account = state.accounts.get(userId);
        if (account == null) throw new IllegalArgumentException("Account not found");
        if (account.vaultAllocated) return false;
        State next = cleanCopy();
        next.accounts.put(userId, new Account(account.user, account.salt, account.passwordHash,
            account.recoverySalt, account.recoveryHash, account.keyEnvelope, account.key, account.seed, true));
        commit(next); return true;
    }

    public synchronized IssuedApiToken createApiToken(User user, String name) throws IOException {
        return createApiToken(user, name, false);
    }

    public synchronized IssuedApiToken createApiToken(User user, String name, boolean upload) throws IOException {
        return createApiToken(user, name, upload, null);
    }

    synchronized IssuedApiToken createApiToken(User user, String name, boolean upload, String recipient) throws IOException {
        return createApiToken(user, name, upload, recipient, API_TOKEN_TTL);
    }

    synchronized IssuedApiToken createApiToken(User user, String name, boolean upload, String recipient, long ttl) throws IOException {
        if (ttl <= 0 || ttl > API_TOKEN_TTL) throw new IllegalArgumentException("Invalid token lifetime");
        if (recipient != null && !upload) throw new IllegalArgumentException();
        requireOpen(); Account account = account(user);
        if (name == null || name.isBlank() || name.length() > 80 || name.chars().anyMatch(Character::isISOControl))
            throw new IllegalArgumentException("Token name must contain 1Ã¢â‚¬â€œ80 printable characters");
        State next = cleanCopy();
        if (next.tokens.size() >= MAX_API_TOKENS || next.tokens.values().stream().filter(t -> t.userId.equals(user.id)).count() >= 32)
            throw new IllegalArgumentException("API token limit reached");
        // Bind the destination key to the secret using the same upload-only registry digest.
        String token = recipient == null ? AccountCrypto.token(upload ? "ssu_" : "sst_")
            : AccountCrypto.token("ssm_") + "." + recipient;
        // v4 = legacy client. Reserve custom UUIDv8 for upload keys in the existing registry format.
        String id = UUID.randomUUID().toString();
        if (upload) id = id.substring(0, 14) + "8" + id.substring(15);
        ApiToken info = new ApiToken(id, name.strip(), now(), now() + ttl);
        next.tokens.put(upload ? AccountCrypto.uploadDigest(masterKey, token) : AccountCrypto.hashToken(token), new StoredApiToken(info, account.user.id));
        commit(next); return new IssuedApiToken(info, token);
    }

    public synchronized List<ApiToken> listApiTokens(User user) {
        requireOpen(); account(user);
        var personal = state.tokens.values().stream().filter(t -> t.grantId == null && t.userId.equals(user.id) && t.info.expiresAt > now())
            .map(StoredApiToken::info);
        var connections = state.grants.values().stream().filter(g -> g.userId.equals(user.id) && g.idleExpiresAt > now())
            .map(g -> new ApiToken(g.id, UsageOAuth.label(g.clientId), g.createdAt, g.idleExpiresAt));
        return java.util.stream.Stream.concat(personal, connections).sorted(Comparator.comparing(ApiToken::createdAt)).toList();
    }

    /** Unknown and other-account IDs are indistinguishable idempotent no-ops. */
    public synchronized void revokeApiToken(User user, String id) throws IOException {
        requireOpen(); account(user); State next = cleanCopy();
        String grantId = next.grants.containsKey(id) && next.grants.get(id).userId.equals(user.id) ? id :
            next.tokens.values().stream().filter(t -> t.userId.equals(user.id) && t.info.id.equals(id))
                .map(t -> t.grantId == null ? "" : t.grantId).findFirst().orElse("");
        if (!grantId.isEmpty()) { removeGrant(next, grantId); commit(next); return; }
        boolean changed = next.tokens.values().removeIf(t -> t.userId.equals(user.id) && t.info.id.equals(id));
        if (changed) commit(next);
    }

    synchronized String nativeClientTag(String resource, String nonce) {
        requireOpen();
        return AccountCrypto.nativeClientTag(masterKey, resource, nonce);
    }

    /** Create a durable family only after the authorization code and PKCE have been verified. */
    synchronized OAuthTokens createOAuthGrant(String accessToken, String clientId, String resource) throws IOException {
        requireOpen();
        if (authenticateApiToken(accessToken) == null || !accessToken.startsWith("ssm_")) return null;
        State next = cleanCopy();
        String digest = AccountCrypto.uploadDigest(masterKey, accessToken);
        StoredApiToken token = next.tokens.get(digest);
        if (token == null || token.grantId != null) return null;
        // A fixed per-account cap also bounds families whose access token has expired.
        if (next.grants.size() >= MAX_API_TOKENS || next.grants.values().stream()
                .filter(g -> g.userId.equals(token.userId)).count() >= 16)
            throw new IllegalArgumentException("OAuth connection limit reached");
        String id = UUID.randomUUID().toString(); id = id.substring(0, 14) + "8" + id.substring(15);
        String refresh = refreshToken(id, 0);
        long created = now();
        next.grants.put(id, new OAuthGrant(id, token.userId, clientId, resource,
            accessToken.substring(accessToken.indexOf('.') + 1), created, created + OAUTH_IDLE_TTL,
            created + OAUTH_ABSOLUTE_TTL, 0, AccountCrypto.hashToken(refresh)));
        next.tokens.put(digest, new StoredApiToken(token.info, token.userId, id));
        next.oauthFormat = true;
        commit(next);
        return new OAuthTokens(accessToken, refresh, token.info.expiresAt);
    }

    /** Rotation, old access retirement and replay revocation are each one durable registry transaction. */
    synchronized OAuthTokens refreshOAuthGrant(String refresh, String clientId, String resource) throws IOException {
        requireOpen();
        RefreshHandle handle = refreshHandle(refresh);
        if (handle == null) return null;
        OAuthGrant grant = state.grants.get(handle.id);
        if (grant == null || !grant.clientId.equals(clientId) || !grant.resource.equals(resource)) return null;
        if (grant.idleExpiresAt <= now() || grant.absoluteExpiresAt <= now()) return null;
        if (handle.generation > grant.generation) return null;
        State next = cleanCopy();
        if (handle.generation != grant.generation || !AccountCrypto.equal(grant.refreshHash, AccountCrypto.hashToken(refresh))) {
            // The MAC was checked before looking up the family: random or modified tokens cannot revoke it.
            removeGrant(next, grant.id); commit(next); return null;
        }
        if (grant.generation == Long.MAX_VALUE) { removeGrant(next, grant.id); commit(next); return null; }
        String replacement = refreshToken(grant.id, grant.generation + 1);
        long issued = now(), idle = Math.min(issued + OAUTH_IDLE_TTL, grant.absoluteExpiresAt);
        next.grants.put(grant.id, new OAuthGrant(grant.id, grant.userId, grant.clientId, grant.resource,
            grant.recipient, grant.createdAt, idle, grant.absoluteExpiresAt, grant.generation + 1,
            AccountCrypto.hashToken(replacement)));
        next.tokens.values().removeIf(t -> grant.id.equals(t.grantId));
        if (next.tokens.size() >= MAX_API_TOKENS || next.tokens.values().stream()
                .filter(t -> t.userId.equals(grant.userId)).count() >= 32)
            throw new IllegalArgumentException("API token limit reached");
        String access = AccountCrypto.token("ssm_") + "." + grant.recipient;
        String id = UUID.randomUUID().toString(); id = id.substring(0, 14) + "8" + id.substring(15);
        long expiry = Math.min(issued + UsageOAuth.ACCESS_TTL, idle);
        next.tokens.put(AccountCrypto.uploadDigest(masterKey, access), new StoredApiToken(
            new ApiToken(id, UsageOAuth.label(grant.clientId), issued, expiry), grant.userId, grant.id));
        commit(next);
        return new OAuthTokens(access, replacement, expiry);
    }

    synchronized void revokeOAuthCredential(String token, String clientId, String resource) throws IOException {
        requireOpen();
        RefreshHandle handle = refreshHandle(token);
        String id = handle == null ? null : handle.id;
        if (id == null && token != null && token.matches("ssm_[A-Za-z0-9_-]{43}\\.[A-Za-z0-9_-]{43}")) {
            StoredApiToken access = state.tokens.get(AccountCrypto.uploadDigest(masterKey, token));
            if (access != null) id = access.grantId;
        }
        OAuthGrant grant = id == null ? null : state.grants.get(id);
        if (grant == null || !grant.clientId.equals(clientId) || !grant.resource.equals(resource)) return;
        State next = cleanCopy(); removeGrant(next, id); commit(next);
    }

    private static void removeGrant(State next, String id) {
        next.grants.remove(id); next.tokens.values().removeIf(t -> id.equals(t.grantId));
    }
    private record RefreshHandle(String id, long generation) {}
    private String refreshToken(String id, long generation) {
        String payload = "ssr_" + id + "." + generation + "." + AccountCrypto.token("");
        return payload + "." + AccountCrypto.oauthRefreshTag(masterKey, payload);
    }
    private RefreshHandle refreshHandle(String token) {
        if (token == null || token.length() > 256 || !token.matches(
                "ssr_[0-9a-f-]{36}\\.(0|[1-9][0-9]{0,18})\\.[A-Za-z0-9_-]{43}\\.[A-Za-z0-9_-]{43}")) return null;
        int split = token.lastIndexOf('.');
        if (!AccountCrypto.equal(token.substring(split + 1), AccountCrypto.oauthRefreshTag(masterKey, token.substring(0, split)))) return null;
        String[] fields = token.substring(4).split("\\.");
        try { return new RefreshHandle(uuid(fields[0]), Long.parseLong(fields[1])); }
        catch (IOException | NumberFormatException e) { return null; }
    }

    private void replaceProof(State next, Account account, String authProof, String envelope) {
        byte[] salt = AccountCrypto.random(16);
        next.accounts.put(account.user.id, new Account(account.user, salt, AccountCrypto.passwordHash(authProof, salt),
            account.recoverySalt, account.recoveryHash, envelope, account.key, account.seed, account.vaultAllocated));
        next.sessions.values().removeIf(s -> s.userId.equals(account.user.id));
        next.tokens.values().removeIf(t -> t.userId.equals(account.user.id));
        next.grants.values().removeIf(g -> g.userId.equals(account.user.id));
    }

    private Session newSession(State next, User user) {
        var existing = next.sessions.entrySet().stream().filter(e -> e.getValue().userId.equals(user.id))
            .sorted(Comparator.comparingLong(e -> e.getValue().createdAt)).toList();
        for (int i = 0; i <= existing.size() - 5; i++) next.sessions.remove(existing.get(i).getKey());
        if (next.sessions.size() >= MAX_SESSIONS) throw new IllegalArgumentException("Session limit reached");
        String token = AccountCrypto.token("sss_"); long expires = now() + SESSION_TTL;
        next.sessions.put(AccountCrypto.hashToken(token), new StoredSession(UUID.randomUUID().toString(), user.id, now(), expires));
        return new Session(user, token, AccountCrypto.csrfToken(masterKey, token), expires);
    }

    private Account account(User user) {
        Account result = user == null ? null : state.accounts.get(user.id);
        if (result == null) throw new SecurityException("Authentication required");
        return result;
    }
    private Account find(String username) {
        return state.accounts.values().stream().filter(a -> a.user.username.equals(username)
            || username.equals(state.aliases.get(a.user.id))).findFirst().orElse(null);
    }
    synchronized String email(User user) {
        requireOpen();
        String name = account(user).user.username;
        return name.contains("@") ? name : state.aliases.get(user.id);
    }

    synchronized void linkEmail(Authenticated auth, String email, String currentProof) throws IOException {
        requireOpen();
        String normalized = normalizeEmail(email);
        if (auth == null || auth.apiToken || auth.expiresAt <= now()
                || state.sessions.values().stream().noneMatch(s -> s.id.equals(auth.sessionId) && s.userId.equals(auth.user.id)))
            throw new SecurityException();
        Account current = account(auth.user);
        if (!isProof(currentProof) || !AccountCrypto.verifyPassword(currentProof, current.salt, current.passwordHash))
            throw new SecurityException();
        if (email(auth.user) != null || find(normalized) != null) throw new IllegalArgumentException();
        State next = cleanCopy();
        next.aliases.put(auth.user.id, normalized);
        commit(next);
    }

    // An email is a login identifier only. Never infer inbox ownership or privileges from it.
    static String normalizeEmail(String raw) {
        if (raw == null || raw.length() > 254 || !raw.matches("[!-~]+")) throw new IllegalArgumentException();
        String email = raw.toLowerCase(Locale.ROOT);
        int at = email.indexOf('@');
        if (at < 1 || at > 64 || email.startsWith(".") || email.contains("..") || email.contains(".@")
                || !email.substring(0, at).matches("[a-z0-9.!#$%&'*+/=?^_\u0060{|}~-]+")) throw new IllegalArgumentException();
        String[] parts = email.substring(at + 1).split("\\.", -1);
        if (parts.length < 2) throw new IllegalArgumentException();
        for (String part : parts)
            if (!part.matches("[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")) throw new IllegalArgumentException();
        return email;
    }

    private static String username(String username) {
        if (username == null) throw new IllegalArgumentException("Username is required");
        if (username.contains("@")) return normalizeEmail(username);
        String normalized = username.toLowerCase(Locale.ROOT);
        if (!normalized.matches("[a-z0-9._-]{3,48}"))
            throw new IllegalArgumentException("Username must be 3Ã¢â‚¬â€œ48 ASCII letters, digits, dots, underscores or hyphens");
        return normalized;
    }
    private static void proof(String proof) {
        if (!isProof(proof)) throw new IllegalArgumentException("A 32-byte authentication proof is required");
    }
    private static boolean isProof(String proof) {
        try { binary(proof, 32); return true; } catch (IllegalArgumentException e) { return false; }
    }
    private static Envelope parseEnvelope(String json) {
        if (json == null || json.length() > 4096) throw new IllegalArgumentException("Invalid encrypted key envelope");
        try {
            Map<?, ?> value = object(JSON.jvm(json), "version", "vaultId", "kdf", "password", "recovery");
            number(value.get("version"), 1);
            String vaultId = uuid((String) value.get("vaultId"));
            Map<?, ?> kdf = object(value.get("kdf"), "name", "iterations", "salt");
            if (!"PBKDF2-SHA256".equals(kdf.get("name"))) throw new IllegalArgumentException();
            number(kdf.get("iterations"), 600000);
            String salt = binary((String) kdf.get("salt"), 32);
            Map<?, ?> password = object(value.get("password"), "iv", "ciphertext");
            binary((String) password.get("iv"), 12); binary((String) password.get("ciphertext"), 48);
            Map<?, ?> recovery = object(value.get("recovery"), "iv", "ciphertext");
            return new Envelope(vaultId, salt, binary((String) recovery.get("iv"), 12),
                binary((String) recovery.get("ciphertext"), 48));
        } catch (Exception e) { throw new IllegalArgumentException("Invalid encrypted key envelope"); }
    }
    private static Map<?, ?> object(Object value, String... fields) {
        if (!(value instanceof Map<?, ?> map) || map.size() != fields.length
                || !map.keySet().equals(java.util.Set.of(fields))) throw new IllegalArgumentException();
        return map;
    }
    private static void number(Object value, int expected) {
        if (!(value instanceof Number n) || n.longValue() != expected || n.doubleValue() != expected)
            throw new IllegalArgumentException();
    }
    private static String binary(String value, int size) {
        if (value == null || !value.matches("[A-Za-z0-9_-]+") || value.length() > size * 2)
            throw new IllegalArgumentException();
        byte[] decoded = Base64.getUrlDecoder().decode(value);
        if (decoded.length != size || !Base64.getUrlEncoder().withoutPadding().encodeToString(decoded).equals(value))
            throw new IllegalArgumentException();
        return value;
    }
    private static void validateRewrap(String oldJson, String newJson) {
        Envelope old = parseEnvelope(oldJson), updated = parseEnvelope(newJson);
        if (!old.vaultId.equals(updated.vaultId) || !old.recoveryIv.equals(updated.recoveryIv)
                || !old.recoveryCiphertext.equals(updated.recoveryCiphertext))
            throw new IllegalArgumentException("Password changes must preserve the vault identity and recovery wrapper");
        if (old.salt.equals(updated.salt))
            throw new IllegalArgumentException("Password changes require a new derivation salt");
    }
    private static String tokenHash(String token) {
        return token == null || token.length() < 32 || token.length() > 256 ? null : AccountCrypto.hashToken(token);
    }
    private long now() { return clock.millis(); }
    private void requireOpen() {
        if (closed) throw new IllegalStateException("Account store is closed");
        if (poisoned) throw new IllegalStateException("Account store encountered an uncertain write; restart before continuing");
    }
    private State cleanCopy() {
        State next = state.copy(); long now = now();
        next.sessions.values().removeIf(s -> s.expiresAt <= now);
        next.tokens.values().removeIf(t -> t.info.expiresAt <= now);
        next.grants.values().removeIf(g -> g.idleExpiresAt <= now || g.absoluteExpiresAt <= now);
        next.tokens.values().removeIf(t -> t.grantId != null && !next.grants.containsKey(t.grantId));
        return next;
    }
    private void commit(State next) throws IOException {
        try { persist(next); state = next; }
        catch (IOException e) { poisoned = true; throw e; }
    }

    synchronized List<User> registeredUsers() {
        requireOpen();
        return state.accounts.values().stream().map(Account::user).sorted(Comparator.comparing(User::id)).toList();
    }

    private Path usageFile(String id) {
        requireOpen();
        if (!state.accounts.containsKey(id)) throw new IllegalArgumentException();
        return directory.resolve("usage-" + id + ".enc");
    }

    private Map<String,String> readUsage(String id) throws IOException {
        Path path = usageFile(id);
        if (Files.notExists(path, LinkOption.NOFOLLOW_LINKS)) return new HashMap<>();
        if (!Files.isRegularFile(path, LinkOption.NOFOLLOW_LINKS) || Files.size(path) > 4 * 1024 * 1024)
            throw new IOException("Invalid usage file");
        byte[] raw;
        try { raw = AccountCrypto.decrypt(masterKey, Files.readAllBytes(path)); }
        catch (GeneralSecurityException e) { throw new IOException("Unreadable usage data", e); }
        try { return UsageSummary.decode(id, raw); }
        finally { Arrays.fill(raw, (byte) 0); }
    }

    synchronized void recordUsage(User user, UsageSummary summary) throws IOException {
        String id = account(user).user.id;
        var rows = readUsage(id);
        String key = AccountCrypto.hashToken(id + ":" + summary.eventId());
        String old = rows.get(key);
        if (old != null && (old.isEmpty() || old.equals(summary.row()))) return;
        if (old == null && rows.size() >= 2000) throw new IOException("Usage capacity reached");
        // A reused ID with different usage is ambiguous. Exclude it permanently, even on later retries.
        rows.put(key, old == null ? summary.row() : "");
        persistEncrypted(usageFile(id), UsageSummary.encode(id, rows));
    }

    synchronized Map<String,Object> usageReport(String id) throws IOException {
        var rows = readUsage(id);
        var visible = rows.values().stream().filter(row -> !row.isEmpty()).map(JSON::jvm).toList();
        return Map.of("rows", visible, "conflicts", rows.size() - visible.size());
    }

    private void persist(State value) throws IOException {
        persistEncrypted(file, encode(value));
    }

    private void persistEncrypted(Path destination, byte[] plaintext) throws IOException {
        byte[] envelope;
        try { envelope = AccountCrypto.encrypt(masterKey, plaintext); }
        catch (GeneralSecurityException e) { throw new IOException("Account encryption unavailable", e); }
        finally { Arrays.fill(plaintext, (byte) 0); }
        Path temporary = Files.createTempFile(directory, ".accounts-", ".tmp",
            PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------")));
        try {
            try (FileChannel output = FileChannel.open(temporary, StandardOpenOption.WRITE)) {
                ByteBuffer bytes = ByteBuffer.wrap(envelope);
                while (bytes.hasRemaining()) output.write(bytes);
                output.force(true);
            }
            Files.move(temporary, destination, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
            try (FileChannel parent = FileChannel.open(directory, StandardOpenOption.READ)) { parent.force(true); }
        } finally { Files.deleteIfExists(temporary); }
    }

    private static void permissions(Path file) throws IOException {
        try { Files.setPosixFilePermissions(file, PosixFilePermissions.fromString("rw-------")); }
        catch (UnsupportedOperationException e) { throw new IOException("Account storage requires POSIX file permissions", e); }
    }

    /** Explicit bounded binary schema avoids Java object deserialization and persists no raw bearer tokens. */
    private static byte[] encode(State state) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        try (DataOutputStream out = new DataOutputStream(bytes)) {
            boolean emailAccounts = !state.aliases.isEmpty() ||
                state.accounts.values().stream().anyMatch(a -> a.user.username.contains("@"));
            out.writeInt(state.oauthFormat ? 5 : emailAccounts ? 4 : 3);
            out.writeInt(state.accounts.size());
            for (Account account : state.accounts.values()) {
                User user = account.user;
                out.writeUTF(user.id); out.writeUTF(user.username); out.writeUTF(user.role); out.writeLong(user.createdAt);
                out.write(account.salt); out.write(account.passwordHash); out.write(account.recoverySalt);
                out.write(account.recoveryHash); out.writeUTF(account.keyEnvelope);
                out.write(account.key); out.write(account.seed); out.writeBoolean(account.vaultAllocated);
            }
            out.writeInt(state.sessions.size());
            for (var entry : state.sessions.entrySet()) {
                StoredSession session = entry.getValue();
                out.writeUTF(entry.getKey()); out.writeUTF(session.id); out.writeUTF(session.userId);
                out.writeLong(session.createdAt); out.writeLong(session.expiresAt);
            }
            out.writeInt(state.tokens.size());
            for (var entry : state.tokens.entrySet()) {
                StoredApiToken token = entry.getValue();
                out.writeUTF(entry.getKey()); out.writeUTF(token.userId); out.writeUTF(token.info.id);
                out.writeUTF(token.info.name); out.writeLong(token.info.createdAt); out.writeLong(token.info.expiresAt);
                if (state.oauthFormat) out.writeUTF(token.grantId == null ? "" : token.grantId);
            }
            if (emailAccounts || state.oauthFormat) {
                out.writeInt(state.aliases.size());
                for (var entry : state.aliases.entrySet()) {
                    out.writeUTF(entry.getKey()); out.writeUTF(entry.getValue());
                }
            }
            if (state.oauthFormat) {
                out.writeInt(state.grants.size());
                for (OAuthGrant grant : state.grants.values()) {
                    out.writeUTF(grant.id); out.writeUTF(grant.userId); out.writeUTF(grant.clientId);
                    out.writeUTF(grant.resource); out.writeUTF(grant.recipient);
                    out.writeLong(grant.createdAt); out.writeLong(grant.idleExpiresAt); out.writeLong(grant.absoluteExpiresAt);
                    out.writeLong(grant.generation); out.writeUTF(grant.refreshHash);
                }
            }
        }
        if (bytes.size() > MAX_FILE_BYTES - 64) throw new IOException("Account database exceeded its size limit");
        return bytes.toByteArray();
    }

    private static State decode(byte[] bytes) throws IOException {
        State state = new State();
        try (DataInputStream in = new DataInputStream(new ByteArrayInputStream(bytes))) {
            int version = in.readInt();
            if (version != 3 && version != 4 && version != 5) throw new IOException("Unsupported account database version");
            state.oauthFormat = version == 5;
            for (int remaining = count(in, MAX_CONFIGURED_ACCOUNTS); remaining > 0; remaining--) {
                String id = uuid(in.readUTF()); String name = in.readUTF();
                if ((version == 3 && name.contains("@")) || !username(name).equals(name)) throw new IOException("Invalid account name");
                String role = in.readUTF(); if (!"user".equals(role)) throw new IOException("Unsupported account role");
                User user = new User(id, name, role, in.readLong());
                if (state.accounts.values().stream().anyMatch(a -> a.user.username.equals(name))) throw new IOException("Duplicate account");
                byte[] salt = fixed(in, 16), proofHash = fixed(in, 32), recoverySalt = fixed(in, 16), recoveryHash = fixed(in, 32);
                String envelope = in.readUTF(); parseEnvelope(envelope);
                Account account = new Account(user, salt, proofHash, recoverySalt, recoveryHash, envelope, fixed(in, 32), fixed(in, 32), in.readBoolean());
                if (state.accounts.put(id, account) != null) throw new IOException("Duplicate account");
            }
            for (int remaining = count(in, MAX_SESSIONS); remaining > 0; remaining--) {
                String hash = hash(in.readUTF()); String id = uuid(in.readUTF()); String owner = owner(state, in.readUTF());
                StoredSession session = new StoredSession(id, owner, in.readLong(), in.readLong());
                if (session.createdAt >= session.expiresAt || state.sessions.put(hash, session) != null) throw new IOException("Invalid session");
            }
            for (int remaining = count(in, MAX_API_TOKENS); remaining > 0; remaining--) {
                String hash = hash(in.readUTF()); String owner = owner(state, in.readUTF()); String id = uuid(in.readUTF());
                String name = in.readUTF();
                if (name.isBlank() || name.length() > 80 || name.chars().anyMatch(Character::isISOControl)) throw new IOException("Invalid token name");
                ApiToken info = new ApiToken(id, name, in.readLong(), in.readLong());
                String grant = version == 5 ? in.readUTF() : "";
                if (!grant.isEmpty()) uuid(grant);
                if (info.createdAt >= info.expiresAt || state.tokens.put(hash, new StoredApiToken(info, owner, grant.isEmpty() ? null : grant)) != null) throw new IOException("Invalid token");
            }
            if (version >= 4) {
                for (int left = count(in, state.accounts.size()); left > 0; left--) {
                    String id = owner(state, in.readUTF()), email = in.readUTF();
                    if (!normalizeEmail(email).equals(email) || state.accounts.get(id).user.username.contains("@")
                            || state.accounts.values().stream().anyMatch(a -> a.user.username.equals(email))
                            || state.aliases.containsValue(email) || state.aliases.put(id, email) != null)
                        throw new IOException("Invalid email alias");
                }
            }
            if (version == 5) {
                for (int left = count(in, MAX_API_TOKENS); left > 0; left--) {
                    String id = uuid(in.readUTF()), userId = owner(state, in.readUTF()), client = in.readUTF(), resource = in.readUTF();
                    String recipient = in.readUTF(); binary(recipient, 32);
                    long created = in.readLong(), idle = in.readLong(), absolute = in.readLong(), generation = in.readLong();
                    String digest = hash(in.readUTF());
                    if (UUID.fromString(id).version() != 8 || !client.matches("[A-Za-z0-9._-]{1,128}")
                            || resource.length() > 4096 || !validOAuthResource(resource) || generation < 0
                            || created < 0 || idle <= created || idle > absolute || absolute - created != OAUTH_ABSOLUTE_TTL
                            || state.grants.put(id, new OAuthGrant(id, userId, client, resource, recipient, created, idle, absolute, generation, digest)) != null)
                        throw new IOException("Invalid OAuth grant");
                }
                for (StoredApiToken token : state.tokens.values()) if (token.grantId != null) {
                    OAuthGrant grant = state.grants.get(token.grantId);
                    if (grant == null || !grant.userId.equals(token.userId) || !token.info.uploadOnly()
                            || token.info.expiresAt > grant.absoluteExpiresAt)
                        throw new IOException("Invalid OAuth access token");
                }
            }
            if (in.available() != 0) throw new IOException("Unexpected account data");
        }
        return state;
    }
    private static boolean validOAuthResource(String value) {
        try {
            java.net.URI uri = java.net.URI.create(value);
            return ("https".equals(uri.getScheme()) || "http".equals(uri.getScheme())) && uri.getHost() != null
                && uri.getRawUserInfo() == null && uri.getRawQuery() == null && uri.getRawFragment() == null;
        } catch (IllegalArgumentException e) { return false; }
    }
    private static int count(DataInputStream input, int maximum) throws IOException {
        int count = input.readInt();
        if (count < 0 || count > maximum) throw new IOException("Account data exceeds configured limits");
        return count;
    }
    private static byte[] fixed(DataInputStream input, int size) throws IOException {
        byte[] bytes = new byte[size]; input.readFully(bytes); return bytes;
    }
    private static String hash(String value) throws IOException {
        if (!value.matches("[0-9a-f]{64}")) throw new IOException("Invalid credential digest"); return value;
    }
    private static String uuid(String value) throws IOException {
        try { if (UUID.fromString(value).toString().equals(value)) return value; }
        catch (IllegalArgumentException ignored) {}
        throw new IOException("Invalid account identifier");
    }
    private static String owner(State state, String id) throws IOException {
        if (!state.accounts.containsKey(id)) throw new IOException("Unknown credential owner"); return id;
    }

    @Override public synchronized void close() throws IOException {
        if (closed) return; closed = true;
        Arrays.fill(masterKey, (byte) 0);
        if (state != null) for (Account account : state.accounts.values()) {
            Arrays.fill(account.key, (byte) 0); Arrays.fill(account.seed, (byte) 0);
            Arrays.fill(account.passwordHash, (byte) 0); Arrays.fill(account.salt, (byte) 0);
            Arrays.fill(account.recoveryHash, (byte) 0); Arrays.fill(account.recoverySalt, (byte) 0);
        }
        try { lock.release(); } finally { lockChannel.close(); }
    }
}
