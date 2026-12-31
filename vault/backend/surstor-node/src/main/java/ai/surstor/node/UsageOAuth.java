package ai.surstor.node;

import java.net.URI;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Clock;
import java.util.*;

/** Usage-only OAuth for a confidential web client and restricted public native clients. */
final class UsageOAuth {
    static final long ACCESS_TTL = 15 * 60_000L;
    private static final long REQUEST_TTL = 10 * 60_000L, CODE_TTL = 60_000L;
    private static final int CAPACITY = 256;
    record Config(String clientId, String clientSecret, Set<String> redirects) {
        Config {
            if (clientId == null || nativeId(clientId) || claudeId(clientId) || !clientId.matches("[A-Za-z0-9._-]{1,128}")
                    || clientSecret == null || !clientSecret.matches("[\\x21-\\x7e]{32,256}")
                    || redirects == null || redirects.isEmpty() || redirects.size() > 8)
                throw new IllegalArgumentException("Invalid OAuth client configuration");
            redirects = Set.copyOf(redirects);
            for (String value : redirects) {
                URI uri = URI.create(value);
                if (!"https".equals(uri.getScheme()) || uri.getHost() == null || uri.getRawUserInfo() != null
                        || uri.getRawFragment() != null || uri.getRawQuery() != null || value.length() > 2048)
                    throw new IllegalArgumentException("OAuth redirect URIs must be exact HTTPS URLs without query or fragment");
            }
        }
        static Config environment() {
            String id = System.getenv("SURSTOR_OAUTH_CLIENT_ID"), secret = System.getenv("SURSTOR_OAUTH_CLIENT_SECRET"),
                redirects = System.getenv("SURSTOR_OAUTH_REDIRECT_URIS");
            if (id == null && secret == null && redirects == null) return null;
            return new Config(id, secret, redirects == null ? null : new HashSet<>(Arrays.asList(redirects.split(",", -1))));
        }
        @Override public String toString() { return "OAuth client configuration (credentials redacted)"; }
    }
    static final class Failure extends RuntimeException {
        final int status; final String error;
        Failure(int status, String error) { super(error); this.status = status; this.error = error; }
    }
    private record Pending(String client, String redirect, String state, String challenge, long expires) {}
    private record Code(Pending request, String accessToken, long expires, long accessExpires) {
        @Override public String toString() { return "OAuth code (credentials redacted)"; }
    }
    private final Config config;
    private final String issuer, base, resource;
    private final Clock clock;
    private final Map<String, Pending> requests = new HashMap<>();
    private final Map<String, Code> codes = new HashMap<>();

    UsageOAuth(Config config, String issuer, String base) { this(config, issuer, base, Clock.systemUTC()); }
    UsageOAuth(Config config, String issuer, String base, Clock clock) {
        this.config = Objects.requireNonNull(config); this.issuer = issuer; this.base = base;
        this.resource = issuer + base + "/api/usage-mcp"; this.clock = clock;
    }
    Map<String,Object> resourceMetadata() {
        return Map.of("resource", resource, "authorization_servers", List.of(issuer),
            "scopes_supported", List.of("usage:write"), "bearer_methods_supported", List.of("header"));
    }
    Map<String,Object> serverMetadata() {
        var metadata = new LinkedHashMap<String,Object>();
        metadata.put("registration_endpoint", issuer + base + "/api/oauth/register");
        metadata.putAll(Map.of("issuer", issuer, "authorization_endpoint", issuer + base + "/oauth/authorize",
            "token_endpoint", issuer + base + "/oauth/token", "response_types_supported", List.of("code"),
            "grant_types_supported", List.of("authorization_code", "refresh_token"), "scopes_supported", List.of("usage:write"),
            "token_endpoint_auth_methods_supported", List.of("client_secret_basic", "none"),
            "code_challenge_methods_supported", List.of("S256"), "authorization_response_iss_parameter_supported", true,
            "revocation_endpoint", issuer + base + "/oauth/revoke"));
        metadata.put("revocation_endpoint_auth_methods_supported", List.of("client_secret_basic", "none"));
        return metadata;
    }
    String challengeHeader() {
        return "Bearer resource_metadata=\"" + issuer + "/.well-known/oauth-protected-resource" + base
            + "/api/usage-mcp\", scope=\"usage:write\"";
    }
    // Public registration never proves the identity of the local program. Only
    // fixed callback profiles are supported. No registration-supplied URLs are fetched.
    private static final String KIMI_PREFIX = "kimi.v1.";
    private static final String CLAUDE_PREFIX = "claude.v1.";
    private static final String CLAUDE_REDIRECT = "https://claude.ai/api/mcp/auth_callback";
    static String label(String client) {
        if (claudeId(client)) return "Claude OAuth";
        return nativeId(client) ? "Kimi Code OAuth" : "ChatGPT OAuth";
    }
    private static boolean nativeId(String id) {
        return issuedId(id, KIMI_PREFIX);
    }
    private static boolean claudeId(String id) {
        return issuedId(id, CLAUDE_PREFIX);
    }
    private static boolean issuedId(String id, String prefix) {
        return id != null && id.startsWith(prefix)
            && id.substring(prefix.length()).matches("[A-Za-z0-9_-]{43}\\.[A-Za-z0-9_-]{43}");
    }
    private static boolean loopback(String value) {
        return value != null && value.matches("http://127\\.0\\.0\\.1:[1-9][0-9]{0,4}/callback")
            && URI.create(value).getPort() <= 65535;
    }
    private boolean registered(String id, AccountStore accounts) {
        boolean hosted = claudeId(id);
        if (accounts == null || (!hosted && !nativeId(id)) || config.clientId.equals(id)) return false;
        String nonce = id.substring(hosted ? CLAUDE_PREFIX.length() : KIMI_PREFIX.length(), id.lastIndexOf('.'));
        return equal(registrationTag(accounts, hosted, nonce), id.substring(id.lastIndexOf('.') + 1));
    }
    private String registrationTag(AccountStore accounts, boolean hosted, String nonce) {
        // Bind the callback profile to the tag and preserve existing Kimi registrations.
        return accounts.nativeClientTag(resource, hosted ? "claude:" + nonce : nonce);
    }
    Map<String,Object> register(Map<String,Object> body, AccountStore accounts) {
        if (!(body.get("redirect_uris") instanceof List<?> redirects) || redirects.size() != 1
                || !(redirects.get(0) instanceof String redirect) || !(CLAUDE_REDIRECT.equals(redirect) || loopback(redirect)))
            throw fail("invalid_redirect_uri");
        boolean hosted = CLAUDE_REDIRECT.equals(redirect);
        var registration = new LinkedHashMap<String,Object>();
        if (hosted) {
            // Discard display metadata, including any URLs. The callback determines the profile.
            var grants = List.of("authorization_code", "refresh_token");
            Object requested = body.getOrDefault("grant_types", grants);
            if (!"none".equals(body.get("token_endpoint_auth_method"))
                    || !List.of("code").equals(body.getOrDefault("response_types", List.of("code")))
                    || !"usage:write".equals(body.getOrDefault("scope", "usage:write"))
                    || !(grants.equals(requested) || grants.reversed().equals(requested)
                         || List.of("authorization_code").equals(requested)))
                throw fail("invalid_client_metadata");
            registration.put("client_name", "Claude");
            registration.put("redirect_uris", List.of(CLAUDE_REDIRECT));
            registration.put("token_endpoint_auth_method", "none");
            registration.put("response_types", List.of("code"));
            registration.put("grant_types", requested);
            registration.put("scope", "usage:write");
        } else {
            if (!Set.of("redirect_uris", "token_endpoint_auth_method", "grant_types", "response_types",
                    "client_name", "scope").containsAll(body.keySet())
                    || !"none".equals(body.get("token_endpoint_auth_method"))
                    || !List.of("authorization_code", "refresh_token").equals(body.get("grant_types"))
                    || !List.of("code").equals(body.get("response_types"))
                    || !"usage:write".equals(body.get("scope"))
                    || !(body.get("client_name") instanceof String name)
                    || !Set.of("kimi-code (plugin-surstor-kimi:surstor)", "kimi-code (surstor)").contains(name))
                throw fail("invalid_client_metadata");
            registration.putAll(body);
        }
        // Unique, stateless registration survives restarts without an unbounded client table.
        String nonce = AccountCrypto.token("");
        String prefix = hosted ? CLAUDE_PREFIX : KIMI_PREFIX;
        registration.put("client_id", prefix + nonce + "." + registrationTag(accounts, hosted, nonce));
        registration.put("client_id_issued_at", now() / 1000);
        return registration;
    }
    synchronized String begin(String query, AccountStore accounts) {
        Map<String,String> p = form(query);
        // ChatGPT sends ui_locales as a display preference. Never persist or echo it.
        allowed(p, Set.of("client_id", "redirect_uri", "response_type", "scope", "state", "resource",
            "code_challenge", "code_challenge_method", "ui_locales"));
        String client = p.get("client_id"), redirect = p.get("redirect_uri");
        if (config.clientId.equals(client)) {
            if (redirect == null || !config.redirects.contains(redirect)) throw fail("invalid_request");
        } else if (!registered(client, accounts)
                || (claudeId(client) ? !CLAUDE_REDIRECT.equals(redirect) : !loopback(redirect))
                || p.getOrDefault("state", "").isBlank()) {
            throw fail("invalid_request");
        }
        if (!"code".equals(p.get("response_type"))) throw fail("unsupported_response_type");
        if (!"usage:write".equals(p.get("scope"))) throw fail("invalid_scope");
        if (!resource.equals(p.get("resource"))) throw fail("invalid_target");
        if (!"S256".equals(p.get("code_challenge_method")) || !canonicalChallenge(p.get("code_challenge")))
            throw fail("invalid_request");
        String state = p.getOrDefault("state", "");
        if (state.length() > 1024 || state.chars().anyMatch(Character::isISOControl)) throw fail("invalid_request");
        prune(); if (requests.size() >= CAPACITY) throw new Failure(503, "temporarily_unavailable");
        String id = AccountCrypto.token("oq_");
        requests.put(digest(id), new Pending(client, redirect, state, p.get("code_challenge"), now() + REQUEST_TTL));
        return issuer + base + "/#oauth=" + id;
    }
    synchronized Map<String,Object> describe(String id) {
        Pending p = pending(id);
        if (nativeId(p.client)) return Map.of("clientName", "Kimi Code", "clientId", p.client,
            "scope", "usage:write", "loopback", p.redirect);
        return Map.of("clientName", claudeId(p.client) ? "Claude" : "ChatGPT", "clientId", p.client, "scope", "usage:write");
    }
    synchronized String deny(String id) {
        Pending p = pending(id); requests.remove(digest(id));
        return callback(p, "error", "access_denied");
    }
    synchronized String approve(String id, AccountStore accounts, AccountStore.User user, String recipient) throws java.io.IOException {
        Pending p = pending(id);
        if (!canonicalChallenge(recipient)) throw fail("invalid_request");
        prune(); if (codes.size() >= CAPACITY) throw new Failure(503, "temporarily_unavailable");
        // AccountStore validates and durably records a separately revocable upload-only credential.
        var token = accounts.createApiToken(user, label(p.client), true, recipient, ACCESS_TTL);
        String code = AccountCrypto.token("oc_");
        codes.put(digest(code), new Code(p, token.secret(), now() + CODE_TTL, token.info().expiresAt()));
        requests.remove(digest(id));
        return callback(p, "code", code);
    }
    synchronized Map<String,Object> exchange(String authorization, String encodedForm, AccountStore accounts) throws java.io.IOException {
        Map<String,String> p = form(encodedForm);
        String client = authenticateClient(authorization, p, accounts);
        if (!resource.equals(p.get("resource"))) throw fail("invalid_target");
        if ("refresh_token".equals(p.get("grant_type"))) {
            allowed(p, Set.of("grant_type", "refresh_token", "resource", "scope", "client_id"));
            if (p.containsKey("scope") && !"usage:write".equals(p.get("scope"))) throw fail("invalid_scope");
            return tokenResponse(accounts.refreshOAuthGrant(p.get("refresh_token"), client, resource));
        }
        if (!"authorization_code".equals(p.get("grant_type"))) throw fail("unsupported_grant_type");
        allowed(p, Set.of("grant_type", "code", "redirect_uri", "code_verifier", "resource", "client_id"));
        String raw = p.get("code");
        if (raw == null || raw.length() > 256) throw fail("invalid_grant");
        prune(); Code code = codes.get(digest(raw));
        if (code == null || !code.request.client.equals(client)) throw fail("invalid_grant");
        codes.remove(digest(raw)); // Only the bound client may consume the code.
        String verifier = p.get("code_verifier");
        if (!code.request.redirect.equals(p.get("redirect_uri"))
                || verifier == null || !verifier.matches("[A-Za-z0-9._~-]{43,128}")
                || !equal(code.request.challenge, pkce(verifier)) || accounts.authenticateApiToken(code.accessToken) == null)
            throw fail("invalid_grant");
        return tokenResponse(accounts.createOAuthGrant(code.accessToken, client, resource));
    }
    private Map<String,Object> tokenResponse(AccountStore.OAuthTokens tokens) {
        if (tokens == null) throw fail("invalid_grant");
        return Map.of("access_token", tokens.accessToken(), "refresh_token", tokens.refreshToken(), "token_type", "Bearer",
            "expires_in", Math.max(0, (tokens.accessExpiresAt() - now()) / 1000), "scope", "usage:write");
    }
    synchronized Map<String,Object> revoke(String authorization, String encodedForm, AccountStore accounts) throws java.io.IOException {
        Map<String,String> p = form(encodedForm);
        String client = authenticateClient(authorization, p, accounts);
        allowed(p, Set.of("token", "token_type_hint", "client_id"));
        String token = p.get("token");
        if (token == null || token.isEmpty() || token.length() > 256) throw fail("invalid_request");
        // Unknown tokens return success, as required for idempotent OAuth revocation.
        accounts.revokeOAuthCredential(token, client, resource);
        return Map.of();
    }
    private String authenticateClient(String authorization, Map<String,String> form, AccountStore accounts) {
        String id = form.get("client_id");
        if (authorization == null && registered(id, accounts)) return id;
        if (id != null && !config.clientId.equals(id)) throw fail("invalid_client");
        try {
            if (authorization == null || !authorization.startsWith("Basic ") || authorization.length() > 2048) throw fail("invalid_client");
            String decoded = new String(Base64.getDecoder().decode(authorization.substring(6)), StandardCharsets.UTF_8);
            int colon = decoded.indexOf(':');
            if (colon < 0 || !equal(config.clientId, decode(decoded.substring(0, colon)))
                    || !equal(config.clientSecret, decode(decoded.substring(colon + 1)))) throw fail("invalid_client");
            return config.clientId;
        } catch (IllegalArgumentException | Failure e) { throw new Failure(401, "invalid_client"); }
    }
    private Pending pending(String id) {
        if (id == null || !id.matches("oq_[A-Za-z0-9_-]{20,128}")) throw fail("invalid_request");
        prune(); Pending p = requests.get(digest(id)); if (p == null) throw fail("invalid_request"); return p;
    }
    private String callback(Pending p, String name, String value) {
        return p.redirect + "?" + name + "=" + encode(value) + "&state=" + encode(p.state) + "&iss=" + encode(issuer);
    }
    private void prune() {
        long now = now(); requests.values().removeIf(p -> p.expires <= now); codes.values().removeIf(c -> c.expires <= now);
    }
    private long now() { return clock.millis(); }
    static Map<String,String> form(String raw) {
        if (raw == null || raw.length() > 16_384) throw fail("invalid_request");
        Map<String,String> out = new HashMap<>();
        for (String pair : raw.split("&", -1)) {
            int split = pair.indexOf('='); if (split < 1 || out.size() >= 16) throw fail("invalid_request");
            String name = decode(pair.substring(0, split)), value = decode(pair.substring(split + 1));
            if (out.putIfAbsent(name, value) != null) throw fail("invalid_request");
        }
        return out;
    }
    private static String decode(String value) {
        try { return URLDecoder.decode(value, StandardCharsets.UTF_8); }
        catch (IllegalArgumentException e) { throw fail("invalid_request"); }
    }
    private static String encode(String value) { return URLEncoder.encode(value, StandardCharsets.UTF_8); }
    private static void allowed(Map<String,String> p, Set<String> names) { if (!names.containsAll(p.keySet())) throw fail("invalid_request"); }
    private static boolean canonicalChallenge(String value) {
        try { return value != null && value.length() == 43 && Base64.getUrlDecoder().decode(value).length == 32
            && Base64.getUrlEncoder().withoutPadding().encodeToString(Base64.getUrlDecoder().decode(value)).equals(value); }
        catch (IllegalArgumentException e) { return false; }
    }
    static String pkce(String verifier) {
        try { return Base64.getUrlEncoder().withoutPadding().encodeToString(MessageDigest.getInstance("SHA-256").digest(verifier.getBytes(StandardCharsets.US_ASCII))); }
        catch (java.security.NoSuchAlgorithmException e) { throw new IllegalStateException(e); }
    }
    private static String digest(String value) { return AccountCrypto.hashToken(value); }
    private static boolean equal(String a, String b) { return MessageDigest.isEqual(a.getBytes(StandardCharsets.UTF_8), b.getBytes(StandardCharsets.UTF_8)); }
    private static Failure fail(String error) { return new Failure(400, error); }
}
