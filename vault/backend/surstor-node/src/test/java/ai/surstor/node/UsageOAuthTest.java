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
        final AccountStore accounts;
        final AccountStore.User user;
        Fixture() throws Exception {
            Path key = dir.resolve("master.key"); Files.write(key, AccountCrypto.random(32));
            accounts = new AccountStore(dir.resolve("data"), key, 100, time);
            var envelope = Map.of("version", 1, "vaultId", UUID.randomUUID().toString(),
                "kdf", Map.of("name", "PBKDF2-SHA256", "iterations", 600000, "salt", binary(32)),
                "password", Map.of("iv", binary(12), "ciphertext", binary(48)),
                "recovery", Map.of("iv", binary(12), "ciphertext", binary(48)));
            user = accounts.register("alice", binary(32), binary(32), JSON.toString(envelope)).user();
        }
        String begin() { return URI.create(oauth.begin(encoded(authorization()))).getFragment().substring("oauth=".length()); }
        String code() throws Exception {
            return UsageOAuth.form(URI.create(oauth.approve(begin(), accounts, user, binary(32))).getRawQuery()).get("code");
        }
        Map<String,Object> exchange(String code) { return oauth.exchange(basic(SECRET), encoded(token(code)), accounts); }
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
    @Test void rejectsUnregisteredRedirectClientScopeAndNonS256BeforeCreatingRequest() {
        var oauth = new UsageOAuth(CONFIG, ORIGIN, "/vault");
        for (var change : Map.of("redirect_uri", REDIRECT + "/extra", "client_id", "attacker", "scope", "vault",
                "resource", "https://other.example/mcp", "code_challenge_method", "plain", "response_type", "token").entrySet()) {
            var p = authorization(); p.put(change.getKey(), change.getValue());
            assertThrows(UsageOAuth.Failure.class, () -> oauth.begin(encoded(p)));
        }
        assertThrows(UsageOAuth.Failure.class, () -> oauth.begin(encoded(authorization()) + "&client_id=chatgpt"));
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
        for (int i = 0; i < 256; i++) oauth.begin(encoded(authorization()));
        assertEquals(503, assertThrows(UsageOAuth.Failure.class, () -> oauth.begin(encoded(authorization()))).status);
        assertThrows(IllegalArgumentException.class, () -> new UsageOAuth.Config("chatgpt", "short", Set.of(REDIRECT)));
        assertThrows(IllegalArgumentException.class, () -> new UsageOAuth.Config("chatgpt", SECRET, Set.of("https://chatgpt.com/callback#fragment")));
        assertFalse(CONFIG.toString().contains(SECRET));
    }
}
