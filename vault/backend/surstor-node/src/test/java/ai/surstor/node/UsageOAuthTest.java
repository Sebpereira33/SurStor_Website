package ai.surstor.node;

import static org.junit.jupiter.api.Assertions.*;
import convex.core.util.JSON;
import java.net.URI;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.time.*;
import java.util.*;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class UsageOAuthTest {
    @TempDir Path dir;
    static final String ORIGIN = "https://surstor.example", REDIRECT = "https://chatgpt.com/connector/oauth/test",
        RESOURCE = ORIGIN + "/vault/api/usage-mcp", SECRET = "s".repeat(48), VERIFIER = "v".repeat(43);
    static final UsageOAuth.Config CONFIG = new UsageOAuth.Config("chatgpt", SECRET, Set.of(REDIRECT));
    static final class Time extends Clock {
        long millis = System.currentTimeMillis();
        @Override public ZoneId getZone() { return ZoneOffset.UTC; }
        @Override public Clock withZone(ZoneId zone) { return this; }
        @Override public Instant instant() { return Instant.ofEpochMilli(millis); }
        @Override public long millis() { return millis; }
    }
    static String binary(int n) { return Base64.getUrlEncoder().withoutPadding().encodeToString(AccountCrypto.random(n)); }
    static String encoded(Map<String,String> values) {
        return values.entrySet().stream().map(e -> URLEncoder.encode(e.getKey(), StandardCharsets.UTF_8) + "="
            + URLEncoder.encode(e.getValue(), StandardCharsets.UTF_8)).reduce((a,b) -> a + "&" + b).orElse("");
    }
    static Map<String,String> authorization() {
        return new HashMap<>(Map.of("client_id", "chatgpt", "redirect_uri", REDIRECT, "response_type", "code",
            "scope", "usage:write", "state", "caller-state", "resource", RESOURCE,
            "code_challenge", UsageOAuth.pkce(VERIFIER), "code_challenge_method", "S256"));
    }
    static String basic(String secret) { return "Basic " + Base64.getEncoder().encodeToString(("chatgpt:" + secret).getBytes(StandardCharsets.UTF_8)); }
    static Map<String,String> token(String code) {
        return new HashMap<>(Map.of("grant_type", "authorization_code", "code", code, "redirect_uri", REDIRECT,
            "code_verifier", VERIFIER, "resource", RESOURCE));
    }
    final class Fixture implements AutoCloseable {
        final Time time = new Time();
        final UsageOAuth oauth = new UsageOAuth(CONFIG, ORIGIN, "/vault", time);
        AccountStore accounts;
        final AccountStore.User user;
        Fixture() throws Exception { this("alice"); }
        Fixture(String username) throws Exception {
            Path key = dir.resolve("master.key"); Files.write(key, AccountCrypto.random(32));
            accounts = new AccountStore(dir.resolve("data"), key, 100, time);
            var envelope = Map.of("version", 1, "vaultId", UUID.randomUUID().toString(),
                "kdf", Map.of("name", "PBKDF2-SHA256", "iterations", 600000, "salt", binary(32)),
                "password", Map.of("iv", binary(12), "ciphertext", binary(48)),
                "recovery", Map.of("iv", binary(12), "ciphertext", binary(48)));
            user = accounts.register(username, binary(32), binary(32), JSON.toString(envelope)).user();
        }
        String begin() { return URI.create(oauth.begin(encoded(authorization()), accounts)).getFragment().substring("oauth=".length()); }
        String code() throws Exception {
            return UsageOAuth.form(URI.create(oauth.approve(begin(), accounts, user, binary(32))).getRawQuery()).get("code");
        }
        Map<String,Object> exchange(String code) throws Exception { return oauth.exchange(basic(SECRET), encoded(token(code)), accounts); }
        Map<String,Object> refresh(String token) throws Exception {
            return oauth.exchange(basic(SECRET), encoded(Map.of("grant_type", "refresh_token", "refresh_token", token, "resource", RESOURCE)), accounts);
        }
        void restart() throws Exception {
            accounts.close(); accounts = new AccountStore(dir.resolve("data"), dir.resolve("master.key"), 100, time);
        }
        @Override public void close() throws Exception { accounts.close(); }
    }
    @Test void standardPkceVector() {
        assertEquals("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
            UsageOAuth.pkce("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"));
    }
    @Test void codeIsSingleUseAndAccessIsUploadOnlyShortLivedAndRevocable() throws Exception {
        try (var f = new Fixture()) {
            String id = f.begin();
            assertEquals("usage:write", f.oauth.describe(id).get("scope"));
            var callback = UsageOAuth.form(URI.create(f.oauth.approve(id, f.accounts, f.user, binary(32))).getRawQuery());
            assertEquals("caller-state", callback.get("state")); assertEquals(ORIGIN, callback.get("iss"));
            var result = f.exchange(callback.get("code"));
            assertEquals("usage:write", result.get("scope")); assertEquals(900L, result.get("expires_in"));
            String access = (String) result.get("access_token");
            var auth = f.accounts.authenticateApiToken(access);
            assertNotNull(auth); assertTrue(auth.uploadOnly()); assertEquals(f.user.id(), auth.user().id());
            assertThrows(UsageOAuth.Failure.class, () -> f.exchange(callback.get("code")));
            assertThrows(UsageOAuth.Failure.class, () -> f.oauth.approve(id, f.accounts, f.user, binary(32)));
            assertNull(f.accounts.authenticate(access));
            f.accounts.revokeApiToken(f.user, auth.sessionId());
            assertNull(f.accounts.authenticateApiToken(access));
        }
    }
    @Test void chatGptLocaleHintIsIgnoredOnlyOnAuthorization() {
        var oauth = new UsageOAuth(CONFIG, ORIGIN, "/vault");
        var params = authorization();
        params.put("ui_locales", "en-US es");
        String query = encoded(params);
        String id = URI.create(oauth.begin(query, null)).getFragment().substring("oauth=".length());
        assertEquals("usage:write", oauth.describe(id).get("scope"));
        assertEquals(Map.of("error", "access_denied", "state", "caller-state", "iss", ORIGIN),
            UsageOAuth.form(URI.create(oauth.deny(id)).getRawQuery()));
        assertThrows(UsageOAuth.Failure.class, () -> oauth.begin(query + "&ui_locales=es", null));
        assertThrows(UsageOAuth.Failure.class, () -> oauth.begin(query + "&unexpected=1", null));
        params.put("redirect_uri", REDIRECT + "/extra");
        assertThrows(UsageOAuth.Failure.class, () -> oauth.begin(encoded(params), null));
    }
    @Test void rejectsUnregisteredRedirectClientScopeAndNonS256BeforeCreatingRequest() {
        var oauth = new UsageOAuth(CONFIG, ORIGIN, "/vault");
        for (var change : Map.of("redirect_uri", REDIRECT + "/extra", "client_id", "attacker", "scope", "vault",
                "resource", "https://other.example/mcp", "code_challenge_method", "plain", "response_type", "token").entrySet()) {
            var p = authorization(); p.put(change.getKey(), change.getValue());
            assertThrows(UsageOAuth.Failure.class, () -> oauth.begin(encoded(p), null));
        }
        assertThrows(UsageOAuth.Failure.class, () -> oauth.begin(encoded(authorization()) + "&client_id=chatgpt", null));
        assertThrows(UsageOAuth.Failure.class, () -> UsageOAuth.form("client_id=%ZZ"));
    }
    @Test void badVerifierConsumesCodeAndTokenCannotBeReplayed() throws Exception {
        try (var f = new Fixture()) {
            String code = f.code(); var p = token(code); p.put("code_verifier", "x".repeat(43));
            assertThrows(UsageOAuth.Failure.class, () -> f.oauth.exchange(basic(SECRET), encoded(p), f.accounts));
            assertThrows(UsageOAuth.Failure.class, () -> f.exchange(code));
        }
    }
    @Test void clientAuthenticationAndResourceBindingAreRequired() throws Exception {
        try (var f = new Fixture()) {
            String code = f.code();
            var badClient = assertThrows(UsageOAuth.Failure.class, () -> f.oauth.exchange(basic("incorrect"), encoded(token(code)), f.accounts));
            assertEquals(401, badClient.status);
            var p = token(code); p.put("resource", "https://other.example/mcp");
            assertThrows(UsageOAuth.Failure.class, () -> f.oauth.exchange(basic(SECRET), encoded(p), f.accounts));
            assertNotNull(f.exchange(code).get("access_token"));
        }
    }
    @Test void pendingRequestsCodesAndAccessTokensExpire() throws Exception {
        try (var f = new Fixture()) {
            String pending = f.begin(), code = f.code();
            f.time.millis += 60_001;
            assertThrows(UsageOAuth.Failure.class, () -> f.exchange(code));
            f.time.millis += 10 * 60_000;
            assertThrows(UsageOAuth.Failure.class, () -> f.oauth.describe(pending));
            String access = (String) f.exchange(f.code()).get("access_token");
            f.time.millis += UsageOAuth.ACCESS_TTL;
            assertNull(f.accounts.authenticateApiToken(access));
        }
    }
    @Test void cancellationAndBadRecipientNeverIssueTokens() throws Exception {
        try (var f = new Fixture()) {
            String id = f.begin();
            assertThrows(UsageOAuth.Failure.class, () -> f.oauth.approve(id, f.accounts, f.user, "invalid"));
            assertTrue(f.accounts.listApiTokens(f.user).isEmpty());
            var callback = UsageOAuth.form(URI.create(f.oauth.deny(id)).getRawQuery());
            assertEquals("access_denied", callback.get("error")); assertEquals("caller-state", callback.get("state"));
            assertThrows(UsageOAuth.Failure.class, () -> f.oauth.describe(id));
        }
    }
    @Test void requestQueueIsBoundedAndConfigurationFailsClosed() {
        var oauth = new UsageOAuth(CONFIG, ORIGIN, "/vault");
        for (int i = 0; i < 256; i++) oauth.begin(encoded(authorization()), null);
        assertEquals(503, assertThrows(UsageOAuth.Failure.class, () -> oauth.begin(encoded(authorization()), null)).status);
        assertThrows(IllegalArgumentException.class, () -> new UsageOAuth.Config("chatgpt", "short", Set.of(REDIRECT)));
        assertThrows(IllegalArgumentException.class, () -> new UsageOAuth.Config("chatgpt", SECRET, Set.of("https://chatgpt.com/callback#fragment")));
        assertFalse(CONFIG.toString().contains(SECRET));
    }

    @Test void refreshSurvivesRestartAndExpiredAccessAndPreservesStableRevocation() throws Exception {
        try (var f = new Fixture()) {
            var first = f.exchange(f.code());
            String original = (String) first.get("access_token"), refresh = (String) first.get("refresh_token");
            String grantId = f.accounts.listApiTokens(f.user).getFirst().id();
            f.time.millis += UsageOAuth.ACCESS_TTL;
            f.restart();
            assertNull(f.accounts.authenticateApiToken(original));
            assertEquals(grantId, f.accounts.listApiTokens(f.user).getFirst().id());
            // A new OAuth process also needs no in-memory authorization state to renew.
            var restartedOAuth = new UsageOAuth(CONFIG, ORIGIN, "/vault", f.time);
            var renewed = restartedOAuth.exchange(basic(SECRET), encoded(Map.of("grant_type", "refresh_token",
                "refresh_token", refresh, "resource", RESOURCE)), f.accounts);
            assertNotEquals(refresh, renewed.get("refresh_token"));
            assertNotEquals(original, renewed.get("access_token"));
            assertTrue(f.accounts.authenticateApiToken((String) renewed.get("access_token")).uploadOnly());
            assertEquals(grantId, f.accounts.listApiTokens(f.user).getFirst().id());
            f.accounts.revokeApiToken(f.user, grantId);
            f.restart();
            assertNull(f.accounts.authenticateApiToken((String) renewed.get("access_token")));
            assertThrows(UsageOAuth.Failure.class, () -> f.refresh((String) renewed.get("refresh_token")));
        }
    }

    @Test void authenticReplayRevokesFamilyWithoutAffectingOtherKeys() throws Exception {
        try (var f = new Fixture()) {
            var independent = f.accounts.createApiToken(f.user, "Existing Simple key", true, binary(32));
            var first = f.exchange(f.code());
            var second = f.refresh((String) first.get("refresh_token"));
            assertNull(f.accounts.authenticateApiToken((String) first.get("access_token")));
            assertThrows(UsageOAuth.Failure.class, () -> f.refresh((String) first.get("refresh_token")));
            f.restart();
            assertNull(f.accounts.authenticateApiToken((String) second.get("access_token")));
            assertThrows(UsageOAuth.Failure.class, () -> f.refresh((String) second.get("refresh_token")));
            assertNotNull(f.accounts.authenticateApiToken(independent.secret()));
        }
    }

    @Test void forgedRefreshWrongResourceScopeAndClientCannotRevokeConnection() throws Exception {
        try (var f = new Fixture()) {
            var first = f.exchange(f.code()); String refresh = (String) first.get("refresh_token");
            String forged = refresh.substring(0, refresh.length() - 1) + (refresh.endsWith("A") ? "B" : "A");
            assertThrows(UsageOAuth.Failure.class, () -> f.refresh(forged));
            assertNull(f.accounts.refreshOAuthGrant(refresh, "other-client", RESOURCE));
            for (var change : Map.of("resource", "https://other.example/mcp", "scope", "vault:read").entrySet()) {
                var p = new HashMap<>(Map.of("grant_type", "refresh_token", "refresh_token", refresh, "resource", RESOURCE));
                p.put(change.getKey(), change.getValue());
                assertThrows(UsageOAuth.Failure.class, () -> f.oauth.exchange(basic(SECRET), encoded(p), f.accounts));
            }
            assertNotNull(f.refresh(refresh).get("access_token"));
        }
    }

    @Test void refreshHasIdleAndAbsoluteExpiry() throws Exception {
        try (var f = new Fixture()) {
            var first = f.exchange(f.code());
            f.time.millis += AccountStore.OAUTH_IDLE_TTL;
            assertThrows(UsageOAuth.Failure.class, () -> f.refresh((String) first.get("refresh_token")));
            var active = f.exchange(f.code());
            for (int i = 0; i < 4; i++) {
                f.time.millis += 20 * AccountStore.SESSION_TTL;
                active = f.refresh((String) active.get("refresh_token"));
            }
            f.time.millis += 10 * AccountStore.SESSION_TTL;
            String refresh = (String) active.get("refresh_token");
            assertThrows(UsageOAuth.Failure.class, () -> f.refresh(refresh));
            assertTrue(f.accounts.listApiTokens(f.user).isEmpty());
        }
    }

    @Test void revocationIsAuthenticatedIdempotentAndCoversAccessOrRefresh() throws Exception {
        try (var f = new Fixture()) {
            for (String field : List.of("access_token", "refresh_token")) {
                var first = f.exchange(f.code()); String body = encoded(Map.of("token", (String) first.get(field)));
                assertThrows(UsageOAuth.Failure.class, () -> f.oauth.revoke(basic("wrong"), body, f.accounts));
                assertNotNull(f.accounts.authenticateApiToken((String) first.get("access_token")));
                f.oauth.revoke(basic(SECRET), body, f.accounts);
                f.oauth.revoke(basic(SECRET), body, f.accounts);
                assertNull(f.accounts.authenticateApiToken((String) first.get("access_token")));
                assertThrows(UsageOAuth.Failure.class, () -> f.refresh((String) first.get("refresh_token")));
            }
        }
    }

    @Test void migratesUsernameRegistryOnlyOnFirstGrantAndNeverDowngrades() throws Exception {
        verifyRegistryMigration("alice", 3);
    }
    @Test void migratesEmailRegistryAndPreservesExistingKeys() throws Exception {
        verifyRegistryMigration("alice@example.com", 4);
    }
    private void verifyRegistryMigration(String username, int originalVersion) throws Exception {
        try (var f = new Fixture(username)) {
            byte[] master = Files.readAllBytes(dir.resolve("master.key"));
            Path registry = dir.resolve("data/accounts.enc");
            assertEquals(originalVersion, java.nio.ByteBuffer.wrap(AccountCrypto.decrypt(master, Files.readAllBytes(registry))).getInt());
            var simple = f.accounts.createApiToken(f.user, "Existing Simple", true, binary(32));
            var first = f.exchange(f.code());
            byte[] plaintext = AccountCrypto.decrypt(master, Files.readAllBytes(registry));
            assertEquals(5, java.nio.ByteBuffer.wrap(plaintext).getInt());
            String persisted = new String(plaintext, StandardCharsets.ISO_8859_1);
            assertFalse(persisted.contains((String) first.get("refresh_token")));
            assertFalse(persisted.contains((String) first.get("access_token")));
            f.restart();
            assertEquals(username, f.accounts.authenticateApiToken(simple.secret()).user().username());
            f.oauth.revoke(basic(SECRET), encoded(Map.of("token", (String) first.get("refresh_token"))), f.accounts);
            f.restart();
            assertEquals(5, java.nio.ByteBuffer.wrap(AccountCrypto.decrypt(master, Files.readAllBytes(registry))).getInt());
            assertNotNull(f.accounts.authenticateApiToken(simple.secret()));
        }
    }

    @Test void refreshReuseAcrossConcurrentRequestsRevokesTheFamily() throws Exception {
        try (var f = new Fixture()) {
            var first = f.exchange(f.code()); String refresh = (String) first.get("refresh_token");
            var start = new java.util.concurrent.CountDownLatch(1);
            try (var workers = java.util.concurrent.Executors.newFixedThreadPool(2)) {
                java.util.concurrent.Callable<AccountStore.OAuthTokens> request = () -> {
                    start.await(); return f.accounts.refreshOAuthGrant(refresh, "chatgpt", RESOURCE);
                };
                var a = workers.submit(request); var b = workers.submit(request); start.countDown();
                var ar = a.get(); var br = b.get();
                assertNotEquals(ar == null, br == null);
                var issued = ar == null ? br : ar;
                assertNull(f.accounts.authenticateApiToken(issued.accessToken()));
                assertNull(f.accounts.refreshOAuthGrant(issued.refreshToken(), "chatgpt", RESOURCE));
            }
        }
    }

    @Test void failedRotationReturnsNoReplacementAndPoisonsTheStore() throws Exception {
        try (var f = new Fixture()) {
            var first = f.exchange(f.code()); String refresh = (String) first.get("refresh_token");
            Path registry = dir.resolve("data/accounts.enc"), backup = dir.resolve("data/before-failure.enc");
            Files.move(registry, backup);
            Files.createDirectory(registry); // A file cannot atomically replace a directory.
            try {
                assertThrows(java.io.IOException.class, () -> f.refresh(refresh));
                assertThrows(IllegalStateException.class, () -> f.accounts.authenticateApiToken((String) first.get("access_token")));
                assertThrows(IllegalStateException.class, () -> f.refresh(refresh));
            } finally {
                f.accounts.close(); Files.delete(registry); Files.move(backup, registry);
            }
            f.restart();
            assertNotNull(f.refresh(refresh).get("refresh_token"));
        }
    }
    static Map<String,Object> nativeRegistration(String uri) {
        return new HashMap<>(Map.of("redirect_uris", List.of(uri), "token_endpoint_auth_method", "none",
            "grant_types", List.of("authorization_code", "refresh_token"), "response_types", List.of("code"),
            "scope", "usage:write", "client_name", "kimi-code (plugin-surstor-kimi:surstor)"));
    }
    @Test void nativeRegistrationRejectsNonLoopbackAndOtherProfiles() {
        var oauth = new UsageOAuth(CONFIG, ORIGIN, "/vault");
        for (String invalid : List.of(REDIRECT, "http://localhost:1234/callback", "http://127.0.0.1:65536/callback",
                "http://127.0.0.1:0/callback", "http://127.0.0.1:51234/callback?url=test",
                "http://127.0.0.1:1234@evil.example/callback", "http://127.0.0.1:1234/%63allback",
                "http://127.0.0.1:1234/other", "http://127.0.0.1:1234/callback#fragment")) {
            assertThrows(UsageOAuth.Failure.class, () -> oauth.register(nativeRegistration(invalid), null));
        }
        for (var change : Map.of("scope", "vault", "client_name", "ChatGPT", "token_endpoint_auth_method",
                "client_secret_basic", "logo_uri", "https://example.com").entrySet()) {
            var reg = nativeRegistration("http://127.0.0.1:12345/callback");
            reg.put(change.getKey(), change.getValue());
            assertThrows(UsageOAuth.Failure.class, () -> oauth.register(reg, null));
        }
    }
    static final String HOSTED = "https://claude.ai/api/mcp/auth_callback";
    static final String LOCAL = "http://127.0.0.1:61307/callback";
    static Map<String,Object> claudeRegistration() {
        var registration = nativeRegistration(HOSTED);
        registration.put("client_name", "Claude");
        registration.remove("scope");
        registration.put("logo_uri", "https://untrusted.example/logo");
        return registration;
    }
    @Test void claudeRejectsOtherCallbacksAndPermissions() {
        var oauth = new UsageOAuth(CONFIG, ORIGIN, "/vault");
        for (var candidates : List.of(List.of(HOSTED + "?next=evil"), List.of(HOSTED + "#fragment"),
                List.of(HOSTED, LOCAL), List.of(LOCAL), List.of(HOSTED.replace(".ai", ".ai.example")))) {
            var reg = claudeRegistration();
            reg.put("redirect_uris", candidates);
            assertThrows(UsageOAuth.Failure.class, () -> oauth.register(reg, null));
        }
        for (var change : Map.of("scope", "vault", "response_types", List.of("token"),
                "grant_types", List.of("client_credentials"), "token_endpoint_auth_method", "client_secret_basic").entrySet()) {
            var reg = claudeRegistration();
            reg.put(change.getKey(), change.getValue());
            assertThrows(UsageOAuth.Failure.class, () -> oauth.register(reg, null));
        }
    }
    @Test void nativeCodeRefreshAndRevokeAreBoundToOneRegistration() throws Exception {
        verifyPublicClient(nativeRegistration("http://127.0.0.1:45678/callback"), LOCAL, "Kimi Code");
    }
    @Test void claudeCodeExchangeRefreshAndRevokeAreBoundToOneRegistration() throws Exception {
        verifyPublicClient(claudeRegistration(), HOSTED, "Claude");
    }
    private void verifyPublicClient(Map<String,Object> registration, String redirect, String name) throws Exception {
        try (var f = new Fixture()) {
            var client = f.oauth.register(registration, f.accounts);
            assertFalse(client.containsKey("client_secret"));
            assertFalse(client.containsKey("logo_uri"));
            assertEquals("usage:write", client.get("scope"));
            String id = (String) client.get("client_id");
            String other = (String) f.oauth.register(registration, f.accounts).get("client_id");
            assertNotEquals(id, other);
            var params = authorization();
            params.put("client_id", id);
            assertThrows(UsageOAuth.Failure.class, () -> f.oauth.begin(encoded(params), f.accounts));
            boolean hosted = HOSTED.equals(redirect);
            params.put("redirect_uri", hosted ? LOCAL : HOSTED);
            assertThrows(UsageOAuth.Failure.class, () -> f.oauth.begin(encoded(params), f.accounts));
            params.put("client_id", (hosted ? "kimi" : "claude") + id.substring(id.indexOf('.')));
            assertThrows(UsageOAuth.Failure.class, () -> f.oauth.begin(encoded(params), f.accounts));
            params.put("client_id", id);
            params.put("redirect_uri", redirect);
            for (var change : Map.of("client_id", id.substring(0, id.lastIndexOf('.') + 1) + binary(32),
                    "state", "", "code_challenge_method", "plain", "scope", "vault", "resource", ORIGIN).entrySet()) {
                var bad = new HashMap<>(params); bad.put(change.getKey(), change.getValue());
                assertThrows(UsageOAuth.Failure.class, () -> f.oauth.begin(encoded(bad), f.accounts));
            }
            String request = URI.create(f.oauth.begin(encoded(params), f.accounts)).getFragment().substring(6);
            assertEquals(hosted ? null : redirect, f.oauth.describe(request).get("loopback"));
            assertEquals(name, f.oauth.describe(request).get("clientName"));
            var callback = URI.create(f.oauth.approve(request, f.accounts, f.user, binary(32)));
            assertTrue(callback.toString().startsWith(redirect + "?"));
            var body = token(UsageOAuth.form(callback.getRawQuery()).get("code"));
            body.put("redirect_uri", redirect);
            assertThrows(UsageOAuth.Failure.class, () -> f.oauth.exchange(basic(SECRET), encoded(body), f.accounts));
            body.put("client_id", other);
            assertThrows(UsageOAuth.Failure.class, () -> f.oauth.exchange(null, encoded(body), f.accounts));
            body.put("client_id", id);
            var issued = f.oauth.exchange(null, encoded(body), f.accounts);
            assertThrows(UsageOAuth.Failure.class, () -> f.oauth.exchange(null, encoded(body), f.accounts));
            String access = (String) issued.get("access_token"), refresh = (String) issued.get("refresh_token");
            f.restart();
            assertEquals(name + " OAuth", f.accounts.listApiTokens(f.user).getFirst().name());
            assertThrows(UsageOAuth.Failure.class, () -> f.refresh(refresh));
            var renew = new HashMap<>(Map.of("grant_type","refresh_token", "client_id",other,
                "refresh_token",refresh, "resource",RESOURCE));
            assertThrows(UsageOAuth.Failure.class, () -> f.oauth.exchange(null, encoded(renew), f.accounts));
            renew.put("client_id", id);
            var pair = f.oauth.exchange(null, encoded(renew), f.accounts);
            String replacement = (String) pair.get("access_token");
            assertNull(f.accounts.authenticateApiToken(access));
            f.oauth.revoke(null, encoded(Map.of("client_id",other, "token",replacement)), f.accounts);
            assertNotNull(f.accounts.authenticateApiToken(replacement));
            f.oauth.revoke(null, encoded(Map.of("client_id",id, "token",replacement)), f.accounts);
            assertNull(f.accounts.authenticateApiToken(replacement));
            assertTrue(f.accounts.listApiTokens(f.user).isEmpty());
        }
    }
}
