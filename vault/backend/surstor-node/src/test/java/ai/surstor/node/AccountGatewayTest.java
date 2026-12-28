package ai.surstor.node;

import static org.junit.jupiter.api.Assertions.*;
import convex.core.util.JSON;
import java.io.IOException;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Real HTTP boundary tests. Rejected MCP requests must never need a tenant engine. */
class AccountGatewayTest {
    @TempDir Path dir;
    private static final String ORIGIN = "http://127.0.0.1:31849";
    private record Response(int status, Map<String, String> headers, String body) {
        Map<?, ?> json() { return (Map<?, ?>) JSON.jvm(body); }
        String code() { return (String) ((Map<?, ?>) json().get("error")).get("code"); }
    }
    private record Client(String name, String proof, String recoveryProof, Map<String, Object> envelope,
            String cookie, String csrf, String id) {
        Map<String, String> headers() {
            return Map.of("Cookie", cookie, "X-CSRF-Token", csrf, "X-SurStor-Account", id);
        }
    }
    private final class Fixture implements AutoCloseable {
        final AccountStore accounts;
        AccountGateway gateway;
        void enableOAuth() throws Exception {
            gateway.close();
            gateway = new AccountGateway(accounts, null, "127.0.0.1", 0, ORIGIN, "/vault", false, null, UsageOAuthTest.CONFIG);
        }
        void enableAdmin(String id) throws Exception {
            gateway.close();
            gateway = new AccountGateway(accounts, null, "127.0.0.1", 0, ORIGIN, "/vault", false, id);
        }
        Fixture() throws Exception { this(false); }
        Fixture(boolean emailRegistration) throws Exception {
            Path key = dir.resolve("master.key"); Files.write(key, AccountCrypto.random(32));
            accounts = new AccountStore(dir.resolve("data"), key);
            // Every exercised MCP call either serves static discovery or fails before tenant dispatch.
            gateway = new AccountGateway(accounts, null, "127.0.0.1", 0, ORIGIN, "/vault", emailRegistration, null);
        }
        Response request(String method, String path, Object body, Map<String, String> overrides) throws IOException {
            return raw(method, path, body == null ? "" : JSON.toString(body), overrides);
        }
        Response raw(String method, String path, String body, Map<String, String> overrides) throws IOException {
            Map<String, String> headers = new LinkedHashMap<>();
            headers.put("Host", "127.0.0.1:31849"); headers.put("Origin", ORIGIN);
            headers.put("Content-Type", "application/json"); headers.put("Connection", "close");
            headers.putAll(overrides);
            byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
            StringBuilder request = new StringBuilder(method + " " + path + " HTTP/1.1\r\n");
            headers.forEach((name, value) -> { if (value != null) request.append(name).append(": ").append(value).append("\r\n"); });
            request.append("Content-Length: ").append(bytes.length).append("\r\n\r\n");
            try (Socket socket = new Socket("127.0.0.1", gateway.port())) {
                socket.setSoTimeout(10_000);
                socket.getOutputStream().write(request.toString().getBytes(StandardCharsets.US_ASCII));
                socket.getOutputStream().write(bytes); socket.getOutputStream().flush();
                String response = new String(socket.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
                int split = response.indexOf("\r\n\r\n"); assertTrue(split > 0, "HTTP response should contain headers");
                String[] lines = response.substring(0, split).split("\r\n");
                int status = Integer.parseInt(lines[0].split(" ")[1]);
                Map<String, String> result = new LinkedHashMap<>();
                for (int i = 1; i < lines.length; i++) {
                    int colon = lines[i].indexOf(':');
                    result.put(lines[i].substring(0, colon).toLowerCase(Locale.ROOT), lines[i].substring(colon + 1).strip());
                }
                return new Response(status, result, response.substring(split + 4));
            }
        }
        Client register(String username) throws Exception {
            String proof = binary(32), recovery = binary(32); Map<String, Object> envelope = envelope();
            Response response = request("POST", "/vault/api/auth/register", Map.of("username", username,
                "authProof", proof, "recoveryAuthProof", recovery, "keyEnvelope", envelope), Map.of());
            assertEquals(201, response.status, response.body);
            Map<?, ?> user = (Map<?, ?>) response.json().get("user");
            assertEquals("user", user.get("role"));
            return new Client(username, proof, recovery, envelope, response.headers.get("set-cookie").split(";", 2)[0],
                (String) response.json().get("csrfToken"), (String) user.get("id"));
        }
        @Override public void close() throws Exception { gateway.close(); accounts.close(); }
    }

    @Test void emailIsOnlyALoginIdentifierAndNeedsNoInboxVerification() throws Exception {
        try (Fixture f = new Fixture(true)) {
            String base = "/vault/api/auth/";
            assertEquals("email", f.request("GET", base + "session", null, Map.of()).json().get("registrationMode"));
            for (String endpoint : List.of("email/request", "email/verify"))
                assertEquals(404, f.request("POST", base + endpoint, Map.of(), Map.of()).status);
            for (String invalid : List.of("username", ".test@example.com", "test@-example.com", "a@b@c.io", "x@example.com\nBcc:y@test.io"))
                assertEquals(422, f.request("POST", base + "register", Map.of("username", invalid,
                    "authProof", binary(32), "recoveryAuthProof", binary(32), "keyEnvelope", envelope()), Map.of()).status);
            Client c = f.register("Test+user@EXAMPLE.com");
            String address = "test+user@example.com";
            Response login = f.request("POST", base + "login", Map.of("username", address, "authProof", c.proof), Map.of());
            assertEquals(200, login.status, login.body);
            assertEquals(address, login.json().get("email"));
            assertEquals(c.id, ((Map<?,?>)login.json().get("user")).get("id"));
            assertEquals(false, login.json().get("usageAdmin"));
            assertEquals(401, f.request("POST", base + "login", Map.of("username", address, "authProof", binary(32)), Map.of()).status);
            assertEquals(422, f.request("POST", base + "register", Map.of("username", address, "authProof", binary(32),
                "recoveryAuthProof", binary(32), "keyEnvelope", envelope()), Map.of()).status);
            assertEquals(200, f.request("POST", base + "recovery/envelope", Map.of("username", address,
                "recoveryAuthProof", c.recoveryProof), Map.of()).status);
        }
    }

    @Test void existingAccountCanAddAnEmailWithCurrentPasswordAndKeepUsername() throws Exception {
        String address = "alternate@example.com", proof = binary(32), recovery = binary(32);
        AccountStore.User original;
        try (Fixture f = new Fixture(true)) {
            var session = f.accounts.register("legacy", proof, recovery, JSON.toString(envelope()));
            original = session.user();
            var headers = Map.of("Cookie", "surstor_vault_session=" + session.token(), "X-CSRF-Token",
                session.csrfToken(), "X-SurStor-Account", original.id());
            String link = "/vault/api/auth/email/link";
            var body = Map.of("email", address, "currentAuthProof", proof);
            var missing = new LinkedHashMap<>(headers);
            missing.remove("X-CSRF-Token");
            assertEquals(403, f.request("POST", link, body, missing).status);
            assertEquals(403, f.request("POST", link, Map.of("email", address, "currentAuthProof", binary(32)), headers).status);
            assertNull(f.accounts.email(original));
            assertEquals(200, f.request("POST", link, body, headers).status);
            assertEquals(address, f.accounts.email(original));
            assertThrows(IllegalArgumentException.class, () -> f.accounts.register(address, proof, recovery, JSON.toString(envelope())));
        }
        try (AccountStore reopened = new AccountStore(dir.resolve("data"), dir.resolve("master.key"))) {
            assertEquals(original, reopened.login(address, proof).user());
            assertEquals(original, reopened.login("legacy", proof).user());
            assertEquals(reopened.challenge("legacy"), reopened.challenge(address));
            assertEquals(reopened.recoveryEnvelope("legacy", recovery), reopened.recoveryEnvelope(address, recovery));
        }
    }

    @Test void analyticsAreBoundToTheConfiguredAccountAndExcludePrivateFields() throws Exception {
        String owner;
        try (Fixture f = new Fixture()) {
            Client admin = f.register("operator"), user = f.register("member");
            owner = user.id;
            String base = "/vault/api/auth/admin/";
            assertEquals(403, f.request("POST", base + "accounts", Map.of(), admin.headers()).status);
            f.enableAdmin(admin.id);
            assertEquals(true, f.request("GET", "/vault/api/auth/session", null, admin.headers()).json().get("usageAdmin"));
            assertEquals(false, f.request("GET", "/vault/api/auth/session", null, user.headers()).json().get("usageAdmin"));
            assertEquals(401, f.request("POST", base + "accounts", Map.of(), Map.of()).status);
            assertEquals(401, f.request("POST", base + "accounts", Map.of(), Map.of("Authorization","Bearer test")).status);
            assertEquals(403, f.request("POST", base + "accounts", Map.of(), user.headers()).status);
            assertEquals(403, f.request("POST", base + "usage", Map.of("accountId", owner), user.headers()).status);
            var forged = new LinkedHashMap<>(user.headers()); forged.put("X-SurStor-Account", admin.id);
            assertEquals(409, f.request("POST", base + "accounts", Map.of(), forged).status);
            var noCsrf = new LinkedHashMap<>(admin.headers()); noCsrf.remove("X-CSRF-Token");
            assertEquals(403, f.request("POST", base + "accounts", Map.of(), noCsrf).status);
            Response directory = f.request("POST", base + "accounts", Map.of(), admin.headers());
            assertEquals(200, directory.status);
            assertEquals(2, ((List<?>)directory.json().get("accounts")).size());
            assertFalse(directory.body.contains("keyEnvelope"));
            assertFalse(directory.body.contains("authProof"));
            var details = new LinkedHashMap<String,Object>(Map.of("event_id", UUID.randomUUID().toString(),
                "occurred_at", "2026-01-02T01:15:00+03:00", "provider", "sample", "model", "example-model",
                "integration", "claude-code", "input_tokens", 150L, "output_tokens", 30L,
                "project_id", UUID.randomUUID().toString(), "session_id", UUID.randomUUID().toString()));
            assertThrows(IllegalArgumentException.class, () -> UsageSummary.from(details, false));
            var projection = UsageSummary.from(details, true);
            var member = f.accounts.authenticate(user.cookie.split("=",2)[1]).user();
            var operator = f.accounts.authenticate(admin.cookie.split("=",2)[1]).user();
            f.accounts.recordUsage(member, projection);
            f.accounts.recordUsage(member, projection);
            f.accounts.recordUsage(operator, projection);
            Response report = f.request("POST", base + "usage", Map.of("accountId", owner), admin.headers());
            assertEquals(200, report.status, report.body);
            assertEquals(1, ((List<?>)report.json().get("rows")).size());
            assertTrue(report.body.contains("2026-01-01T00:00:00Z"));
            for (String field : List.of("event_id", "project_id", "session_id"))
                assertFalse(report.body.contains((String)details.get(field)));
            details.put("input_tokens", 172L);
            f.accounts.recordUsage(operator, UsageSummary.from(details, true));
            assertEquals(1, f.accounts.usageReport(admin.id).get("conflicts"));
            assertEquals(List.of(), f.accounts.usageReport(admin.id).get("rows"));
            byte[] raw = Files.readAllBytes(dir.resolve("data/usage-" + owner + ".enc"));
            assertFalse(new String(raw, StandardCharsets.ISO_8859_1).contains("example-model"));
        }
        try (AccountStore reopened = new AccountStore(dir.resolve("data"), dir.resolve("master.key"))) {
            assertEquals(1, ((List<?>)reopened.usageReport(owner).get("rows")).size());
        }
    }

    @Test void anonymousSessionIsSafeAndHostOriginAndRoutesFailClosed() throws Exception {
        try (Fixture f = new Fixture()) {
            Response session = f.request("GET", "/vault/api/auth/session", null, Map.of());
            assertEquals(200, session.status); assertNull(session.json().get("user")); assertNull(session.json().get("keyEnvelope"));
            assertEquals("open", session.json().get("registrationMode")); assertEquals("no-store", session.headers.get("cache-control"));
            assertEquals(403, f.request("GET", "/vault/api/auth/session", null, Map.of("Host", "attacker.invalid")).status);
            assertEquals(403, f.request("GET", "/vault/api/auth/session", null, Map.of("Origin", "https://attacker.invalid")).status);
            assertEquals(403, f.request("POST", "/vault/api/auth/challenge", Map.of("username", "alice"), Map.of("Sec-Fetch-Site", "cross-site")).status);
            Map<String, String> noOrigin = new LinkedHashMap<>(); noOrigin.put("Origin", null);
            assertEquals(403, f.request("POST", "/vault/api/auth/challenge", Map.of("username", "alice"), noOrigin).status);
            assertEquals(401, f.request("GET", "/vault/api/auth/tokens", null, Map.of()).status);
            assertEquals(401, f.request("POST", "/vault/mcp", rpc("tools/list", Map.of()), Map.of()).status);
            for (String path : List.of("/", "/capture", "/api/v1/assets", "/mcp", "/vault/api/auth/admin/users"))
                assertEquals(404, f.request("POST", path, Map.of(), Map.of()).status, path);
            assertEquals(403, f.request("GET", "/vault/api/auth/session?token=forbidden", null, Map.of()).status);
        }
    }

    @Test void registrationSetsProtectedCookieAndMutationsRequireCsrfAndAccountBinding() throws Exception {
        try (Fixture f = new Fixture()) {
            Client alice = f.register("alice"); Client bob = f.register("bob");
            Response session = f.request("GET", "/vault/api/auth/session", null, Map.of("Cookie", alice.cookie));
            assertEquals(alice.id, ((Map<?, ?>) session.json().get("user")).get("id"));
            assertEquals(alice.csrf, session.json().get("csrfToken"));
            assertEquals(403, f.request("POST", "/vault/api/auth/tokens", Map.of("name", "test"),
                Map.of("Cookie", alice.cookie, "X-SurStor-Account", alice.id)).status);
            assertEquals(409, f.request("POST", "/vault/api/auth/tokens", Map.of("name", "test"),
                Map.of("Cookie", bob.cookie, "X-SurStor-Account", alice.id, "X-CSRF-Token", alice.csrf)).status);
            assertEquals(403, f.request("POST", "/vault/api/auth/tokens", Map.of("name", "test"),
                Map.of("Cookie", bob.cookie, "X-SurStor-Account", bob.id, "X-CSRF-Token", alice.csrf)).status);
            assertEquals(401, f.request("GET", "/vault/api/auth/session", null,
                Map.of("Cookie", alice.cookie + "; " + bob.cookie)).status);
            Response login = f.request("POST", "/vault/api/auth/login", Map.of("username", "alice", "authProof", alice.proof), Map.of());
            String cookie = login.headers.get("set-cookie");
            assertTrue(cookie.contains("HttpOnly")); assertTrue(cookie.contains("SameSite=Strict")); assertTrue(cookie.contains("Path=/vault/"));
            assertFalse(cookie.contains("Secure"), "Literal loopback is the explicit development exception");
            assertFalse(cookie.startsWith(alice.cookie + ";"), "Login must issue a fresh session");
        }
    }

    @Test void agentKeysCanOnlyAppendCiphertext() throws Exception {
        try (Fixture f = new Fixture()) {
            Client alice = f.register("alice");
            Response issued = f.request("POST", "/vault/api/auth/upload-keys", Map.of("name", "Laptop"), alice.headers());
            assertEquals(201, issued.status);
            String token = (String) issued.json().get("token");
            var info = (Map<?, ?>) issued.json().get("info");
            assertEquals("usage:write", info.get("scope"));
            var bearer = Map.of("Authorization", "Bearer " + token);
            Response tools = f.request("POST", "/vault/mcp", rpc("tools/list", Map.of()), bearer);
            assertEquals(200, tools.status);
            assertTrue(tools.body.contains("surstor_store"));
            assertFalse(tools.body.contains("surstor_list"));
            for (String tool : List.of("surstor_list","surstor_export","surstor_retrieve","surstor_sessions","surstor_verify")) {
                assertEquals(403, f.request("POST", "/vault/mcp", rpc("tools/call", Map.of("name", tool, "arguments", Map.of())), bearer).status);
            }
            assertEquals(401, f.request("GET", "/vault/api/auth/tokens", null, bearer).status);
            assertEquals(401, f.request("POST", "/vault/mcp", rpc("tools/list", Map.of()),
                Map.of("Authorization", "Bearer " + token.replace("ssu_", "sst_"))).status);
            assertEquals(200, f.request("DELETE", "/vault/api/auth/tokens/" + info.get("id"), Map.of(), alice.headers()).status);
            assertEquals(401, f.request("POST", "/vault/mcp", rpc("tools/list", Map.of()), bearer).status);
        }
    }

    @Test void bearerCredentialsAreScopedAndGenericToolsOrPlaintextNeverReachTenants() throws Exception {
        try (Fixture f = new Fixture()) {
            Client alice = f.register("alice"); Client bob = f.register("bob");
            Response issued = f.request("POST", "/vault/api/auth/tokens", Map.of("name", "External encrypted client"), alice.headers());
            assertEquals(201, issued.status); String token = (String) issued.json().get("token");
            String tokenId = (String) ((Map<?, ?>) issued.json().get("info")).get("id");
            var bearer = Map.of("Authorization", "Bearer " + token);
            Response discovery = f.request("POST", "/vault/mcp", rpc("tools/list", Map.of()), bearer);
            assertEquals(200, discovery.status); assertFalse(discovery.body.contains("secret_get"));
            assertEquals(6, ((List<?>) ((Map<?, ?>) discovery.json().get("result")).get("tools")).size());
            assertEquals(401, f.request("GET", "/vault/api/auth/session", null, bearer).status);
            assertEquals(401, f.request("POST", "/vault/mcp", rpc("tools/list", Map.of()),
                Map.of("Authorization", "Bearer " + token, "Cookie", alice.cookie)).status);
            assertEquals(401, f.request("POST", "/vault/mcp", rpc("tools/list", Map.of()),
                Map.of("Cookie", "surstor_vault_session=" + token, "X-CSRF-Token", alice.csrf, "X-SurStor-Account", alice.id)).status);
            for (String tool : List.of("secret_get", "grid_run", "surstor_search", "surstor_diff", "surstor_prices_put")) {
                Response denied = f.request("POST", "/vault/mcp", rpc("tools/call", Map.of("name", tool, "arguments", Map.of())), bearer);
                assertEquals(422, denied.status); assertEquals("TOOL_DENIED", denied.code());
            }
            Map<String, Object> plain = Map.of("content", "must never be stored", "contentType", "text", "sessionId", binary(32), "agentId", "encrypted-client");
            assertEquals(422, f.request("POST", "/vault/mcp", rpc("tools/call", Map.of("name", "surstor_store", "arguments", plain)), bearer).status);
            Map<String, Object> wire = new LinkedHashMap<>(Map.of("format", "surstor-e2e/1", "vaultId", bob.envelope.get("vaultId"),
                "recordId", UUID.randomUUID().toString(), "sessionTag", binary(32), "iv", binary(12), "ciphertext", binary(32)));
            Map<String, Object> wrongTenant = Map.of("content", JSON.toString(wire), "contentType", "text", "sessionId", wire.get("sessionTag"), "agentId", "encrypted-client");
            assertEquals(422, f.request("POST", "/vault/mcp", rpc("tools/call", Map.of("name", "surstor_store", "arguments", wrongTenant)), bearer).status);
            wire.put("vaultId", alice.envelope.get("vaultId"));
            Map<String, Object> wrongSession = Map.of("content", JSON.toString(wire), "contentType", "text", "sessionId", binary(32), "agentId", "encrypted-client");
            assertEquals(422, f.request("POST", "/vault/mcp", rpc("tools/call", Map.of("name", "surstor_store", "arguments", wrongSession)), bearer).status);
            assertEquals(200, f.request("DELETE", "/vault/api/auth/tokens/" + tokenId, Map.of(), bob.headers()).status);
            assertEquals(200, f.request("POST", "/vault/mcp", rpc("tools/list", Map.of()), bearer).status);
            assertEquals(200, f.request("DELETE", "/vault/api/auth/tokens/" + tokenId, Map.of(), alice.headers()).status);
            assertEquals(401, f.request("POST", "/vault/mcp", rpc("tools/list", Map.of()), bearer).status);
        }
    }

    @Test void passwordChangeAndRecoveryRevokeCredentialsAndRecoveryFinishesSignedOut() throws Exception {
        try (Fixture f = new Fixture()) {
            Client alice = f.register("alice");
            Response issued = f.request("POST", "/vault/api/auth/tokens", Map.of("name", "Before change"), alice.headers());
            String token = (String) issued.json().get("token"); String nextProof = binary(32);
            Map<String, Object> updated = rewrap(alice.envelope);
            Response changed = f.request("POST", "/vault/api/auth/password", Map.of("currentAuthProof", alice.proof, "authProof", nextProof, "keyEnvelope", updated), alice.headers());
            assertEquals(200, changed.status); assertTrue(changed.headers.get("set-cookie").contains("Max-Age=0"));
            assertNull(f.request("GET", "/vault/api/auth/session", null, Map.of("Cookie", alice.cookie)).json().get("user"));
            assertEquals(401, f.request("POST", "/vault/mcp", rpc("tools/list", Map.of()), Map.of("Authorization", "Bearer " + token)).status);
            assertEquals(401, f.request("POST", "/vault/api/auth/login", Map.of("username", "alice", "authProof", alice.proof), Map.of()).status);
            Response login = f.request("POST", "/vault/api/auth/login", Map.of("username", "alice", "authProof", nextProof), Map.of());
            assertEquals(200, login.status); String newCookie = login.headers.get("set-cookie").split(";", 2)[0];
            assertEquals(401, f.request("POST", "/vault/api/auth/recovery/envelope", Map.of("username", "alice", "recoveryAuthProof", nextProof), Map.of()).status);
            Response recoveryEnvelope = f.request("POST", "/vault/api/auth/recovery/envelope", Map.of("username", "alice", "recoveryAuthProof", alice.recoveryProof), Map.of());
            assertEquals(200, recoveryEnvelope.status);
            assertEquals(JSON.jvm(JSON.toString(updated)), recoveryEnvelope.json().get("keyEnvelope"));
            String recoveredProof = binary(32);
            Response recovered = f.request("POST", "/vault/api/auth/recover", Map.of("username", "alice", "recoveryAuthProof", alice.recoveryProof,
                "authProof", recoveredProof, "keyEnvelope", rewrap(updated)), Map.of());
            assertEquals(200, recovered.status); assertNull(recovered.json().get("user")); assertNull(recovered.json().get("keyEnvelope"));
            assertTrue(recovered.headers.get("set-cookie").contains("Max-Age=0"));
            assertNull(f.request("GET", "/vault/api/auth/session", null, Map.of("Cookie", newCookie)).json().get("user"));
            assertEquals(200, f.request("POST", "/vault/api/auth/login", Map.of("username", "alice", "authProof", recoveredProof), Map.of()).status);
        }
    }

    @Test void requestShapeSizeAndRateLimitsReturnSafeErrors() throws Exception {
        try (Fixture f = new Fixture()) {
            assertEquals(415, f.request("POST", "/vault/api/auth/challenge", Map.of("username", "alice"), Map.of("Content-Type", "text/plain")).status);
            assertEquals(415, f.request("POST", "/vault/api/auth/challenge", Map.of("username", "alice"), Map.of("Content-Encoding", "gzip")).status);
            assertEquals(413, f.raw("POST", "/vault/api/auth/challenge", "x".repeat(16385), Map.of()).status);
            assertEquals(422, f.raw("POST", "/vault/api/auth/challenge", "{\"username\":" + "[".repeat(4000)
                + "0" + "]".repeat(4000) + "}", Map.of()).status);
            assertEquals(200, f.request("GET", "/vault/api/auth/session", null, Map.of()).status);
            Response invalid = f.request("POST", "/vault/api/auth/challenge", Map.of("username", "alice", "secret", "must-not-echo"), Map.of());
            assertEquals(422, invalid.status); assertFalse(invalid.body.contains("must-not-echo"));
            String invalidProof = binary(32);
            for (int i = 0; i < 12; i++) assertEquals(401, f.request("POST", "/vault/api/auth/login", Map.of("username", "missing", "authProof", invalidProof), Map.of()).status);
            assertEquals(429, f.request("POST", "/vault/api/auth/login", Map.of("username", "missing", "authProof", invalidProof), Map.of()).status);
        }
    }

    @Test void oauthHttpFlowRequiresConsentCsrfAndAccountBinding() throws Exception {
        try (Fixture f = new Fixture()) {
            assertEquals(404, f.request("GET", "/.well-known/oauth-authorization-server", null, Map.of()).status);
            f.enableOAuth();
            Response discovery = f.request("GET", "/.well-known/oauth-authorization-server", null, Map.of("Origin", ORIGIN));
            assertEquals(200, discovery.status);
            assertEquals(List.of("S256"), discovery.json().get("code_challenge_methods_supported"));
            String resource = ORIGIN + "/vault/api/usage-mcp";
            Response metadata = f.request("GET", "/.well-known/oauth-protected-resource/vault/api/usage-mcp", null, Map.of());
            assertEquals(resource, metadata.json().get("resource"));
            Response missing = f.request("POST", "/vault/api/usage-mcp", rpc("tools/list", Map.of()), Map.of());
            assertEquals(401, missing.status); assertTrue(missing.headers.get("www-authenticate").contains("oauth-protected-resource"));
            var params = UsageOAuthTest.authorization(); params.put("resource", resource);
            var navigationHeaders = new LinkedHashMap<String,String>(); navigationHeaders.put("Origin", null); navigationHeaders.put("Sec-Fetch-Site", "cross-site");
            Response begin = f.raw("GET", "/vault/oauth/authorize?" + UsageOAuthTest.encoded(params), "", navigationHeaders);
            assertEquals(303, begin.status);
            String id = java.net.URI.create(begin.headers.get("location")).getFragment().substring("oauth=".length());
            Client alice = f.register("alice"); Client bob = f.register("bob");
            assertEquals(401, f.request("POST", "/vault/api/auth/oauth/request", Map.of("requestId", id), Map.of()).status);
            var wrongCsrf = new LinkedHashMap<>(alice.headers()); wrongCsrf.put("X-CSRF-Token", "wrong");
            var approval = Map.of("requestId", id, "publicKey", binary(32));
            assertEquals(403, f.request("POST", "/vault/api/auth/oauth/approve", approval, wrongCsrf).status);
            var wrongAccount = new LinkedHashMap<>(bob.headers()); wrongAccount.put("X-SurStor-Account", alice.id);
            assertEquals(409, f.request("POST", "/vault/api/auth/oauth/approve", approval, wrongAccount).status);
            Response details = f.request("POST", "/vault/api/auth/oauth/request", Map.of("requestId", id), alice.headers());
            assertEquals("usage:write", details.json().get("scope"));
            Response consent = f.request("POST", "/vault/api/auth/oauth/approve", approval, alice.headers());
            assertEquals(200, consent.status);
            String code = UsageOAuth.form(java.net.URI.create((String) consent.json().get("redirectUri")).getRawQuery()).get("code");
            var form = UsageOAuthTest.token(code); form.put("resource", resource);
            var tokenHeaders = Map.of("Authorization", UsageOAuthTest.basic(UsageOAuthTest.SECRET), "Content-Type", "application/x-www-form-urlencoded");
            Response exchange = f.raw("POST", "/vault/oauth/token", UsageOAuthTest.encoded(form), tokenHeaders);
            assertEquals(200, exchange.status, exchange.body);
            assertTrue(exchange.headers.get("cache-control").contains("no-store"));
            String token = (String) exchange.json().get("access_token");
            assertEquals(alice.id, f.accounts.authenticateApiToken(token).user().id());
            var bearer = Map.of("Authorization", "Bearer " + token);
            String endpoint = "/vault/api/usage-mcp";
            var client = Map.of("Authorization", "bearer " + token);
            var meta = Map.of("progressToken", 1);
            var init = f.request("POST", endpoint, rpc("initialize", Map.of("protocolVersion", "2025-11-25",
                "capabilities", Map.of(), "clientInfo", Map.of("name", "test", "version", "1"), "_meta", meta)), client);
            assertEquals(200, init.status);
            assertEquals(202, f.request("POST", endpoint, Map.of("jsonrpc", "2.0", "method", "notifications/initialized"), client).status);
            var listing = f.request("POST", endpoint, rpc("tools/list", Map.of("_meta", meta, "cursor", "")), client);
            assertEquals(200, listing.status);
            var tools = (List<?>) ((Map<?,?>) listing.json().get("result")).get("tools");
            assertEquals(2, tools.size());
            for (int i = 0; i < tools.size(); i++) {
                var tool = (Map<?,?>) tools.get(i);
                assertEquals(i == 0 ? "surstor_check_connection" : "surstor_report_usage", tool.get("name"));
                assertEquals(i == 0, ((Map<?,?>) tool.get("annotations")).get("readOnlyHint"));
                assertEquals(List.of(Map.of("type", "oauth2", "scopes", List.of("usage:write"))), tool.get("securitySchemes"));
                assertEquals(tool.get("securitySchemes"), ((Map<?,?>) tool.get("_meta")).get("securitySchemes"));
            }
            assertFalse(SimpleUsage.tools(false).toString().contains("securitySchemes"));
            checkStatelessDiscovery(f, client);
            assertEquals(422, f.request("POST", endpoint, rpc("tools/list", Map.of("cursor", "unissued")), client).status);
            assertEquals(401, f.request("POST", endpoint, rpc("tools/call", Map.of("name", "surstor_check_connection")), Map.of()).status);
            assertEquals(200, f.request("POST", "/vault/api/usage-mcp", rpc("tools/call", Map.of("name", "surstor_check_connection", "arguments", Map.of())), bearer).status);
            assertEquals(403, f.request("POST", "/vault/api/usage-mcp", rpc("tools/call", Map.of("name", "surstor_list", "arguments", Map.of())), bearer).status);
            assertEquals(400, f.raw("POST", "/vault/oauth/token", UsageOAuthTest.encoded(form), tokenHeaders).status);
            var renewalForm = Map.of("grant_type", "refresh_token", "refresh_token", (String) exchange.json().get("refresh_token"), "resource", resource);
            Response renewal = f.raw("POST", "/vault/oauth/token", UsageOAuthTest.encoded(renewalForm), tokenHeaders);
            assertEquals(200, renewal.status, renewal.body);
            String renewed = (String) renewal.json().get("access_token");
            assertNull(f.accounts.authenticateApiToken(token));
            assertNotNull(f.accounts.authenticateApiToken(renewed));
            String revocation = UsageOAuthTest.encoded(Map.of("token", (String) renewal.json().get("refresh_token")));
            assertEquals(401, f.raw("POST", "/vault/oauth/revoke", revocation, Map.of("Content-Type", "application/x-www-form-urlencoded")).status);
            assertEquals(200, f.raw("POST", "/vault/oauth/revoke", revocation, tokenHeaders).status);
            assertEquals(200, f.raw("POST", "/vault/oauth/revoke", revocation, tokenHeaders).status);
            assertNull(f.accounts.authenticateApiToken(renewed));
            assertEquals(403, f.request("GET", "/vault/api/auth/session?redirect=external", null, alice.headers()).status);
        }
    }

    private void checkStatelessDiscovery(Fixture f, Map<String,String> client) throws IOException {
        String path = "/vault/api/usage-mcp";
        String version = "2026-07-28";
        String name = "surstor_check_connection";
        var headers = new LinkedHashMap<>(client);
        headers.put("MCP-Protocol-Version", version);
        var transport = Map.of("io.modelcontextprotocol/protocolVersion", version,
            "io.modelcontextprotocol/clientInfo", Map.of("name", "test", "version", "1"),
            "io.modelcontextprotocol/clientCapabilities", Map.of());
        headers.put("Mcp-Method", "server/discover");
        var probe = rpc("server/discover", Map.of("_meta", transport));
        assertEquals(401, f.request("POST", path, probe, Map.of()).status);
        var info = (Map<?,?>) f.request("POST", path, probe, headers).json().get("result");
        assertEquals(List.of(version), info.get("supportedVersions"));
        assertEquals("private", info.get("cacheScope"));
        var list = rpc("tools/list", Map.of("_meta", transport));
        assertEquals(400, f.request("POST", path, list, headers).status);
        headers.put("Mcp-Method", "tools/list");
        var page = (Map<?,?>) f.request("POST", path, list, headers).json().get("result");
        assertEquals("complete", page.get("resultType"));
        assertEquals(2, ((List<?>) page.get("tools")).size());
        headers.put("Mcp-Method", "tools/call");
        var check = rpc("tools/call", Map.of("_meta", transport, "name", name, "arguments", Map.of()));
        headers.put("Mcp-Name", "surstor_report_usage");
        assertEquals(400, f.request("POST", path, check, headers).status);
        headers.put("Mcp-Name", name);
        var checked = (Map<?,?>) f.request("POST", path, check, headers).json().get("result");
        assertEquals("complete", checked.get("resultType"));
        assertTrue(checked.get("content").toString().contains("No usage saved"));
        var unknown = f.request("POST", path, rpc("unknown", Map.of()), client);
        assertTrue(unknown.body.contains("-32601"));
    }

    private static Map<String, Object> rpc(String method, Map<String, Object> params) {
        return Map.of("jsonrpc", "2.0", "id", 1, "method", method, "params", params);
    }
    private static String binary(int length) { return Base64.getUrlEncoder().withoutPadding().encodeToString(AccountCrypto.random(length)); }
    private static Map<String, Object> envelope() {
        return Map.of("version", 1, "vaultId", UUID.randomUUID().toString(),
            "kdf", Map.of("name", "PBKDF2-SHA256", "iterations", 600000, "salt", binary(32)),
            "password", Map.of("iv", binary(12), "ciphertext", binary(48)), "recovery", Map.of("iv", binary(12), "ciphertext", binary(48)));
    }
    private static Map<String, Object> rewrap(Map<String, Object> old) {
        return Map.of("version", 1, "vaultId", old.get("vaultId"),
            "kdf", Map.of("name", "PBKDF2-SHA256", "iterations", 600000, "salt", binary(32)),
            "password", Map.of("iv", binary(12), "ciphertext", binary(48)), "recovery", old.get("recovery"));
    }
}
