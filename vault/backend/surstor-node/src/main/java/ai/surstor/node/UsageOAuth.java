package ai.surstor.node;

import java.net.URI;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Clock;
import java.util.*;

/** Bounded, pre-registered OAuth client for usage upload only, with durable rotating refresh grants. */
final class UsageOAuth {
    static final long ACCESS_TTL = 15 * 60_000L;
    private static final long REQUEST_TTL = 10 * 60_000L, CODE_TTL = 60_000L;
    private static final int CAPACITY = 256;
    record Config(String clientId, String clientSecret, Set<String> redirects) {
        Config {
            if (clientId == null || !clientId.matches("[A-Za-z0-9._-]{1,128}")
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
    private record Pending(String redirect, String state, String challenge, long expires) {}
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
        return Map.of("issuer", issuer, "authorization_endpoint", issuer + base + "/oauth/authorize",
            "token_endpoint", issuer + base + "/oauth/token", "response_types_supported", List.of("code"),
            "grant_types_supported", List.of("authorization_code", "refresh_token"), "scopes_supported", List.of("usage:write"),
            "token_endpoint_auth_methods_supported", List.of("client_secret_basic"),
            "code_challenge_methods_supported", List.of("S256"), "authorization_response_iss_parameter_supported", true,
            "revocation_endpoint", issuer + base + "/oauth/revoke");
    }
    String challengeHeader() {
        return "Bearer resource_metadata=\"" + issuer + "/.well-known/oauth-protected-resource" + base
            + "/api/usage-mcp\", scope=\"usage:write\"";
    }
    synchronized String begin(String query) {
        Map<String,String> p = form(query);
        // ChatGPT sends ui_locales as a display preference. Never persist or echo it.
        allowed(p, Set.of("client_id", "redirect_uri", "response_type", "scope", "state", "resource",
            "code_challenge", "code_challenge_method", "ui_locales"));
        if (!config.clientId.equals(p.get("client_id")) || !config.redirects.contains(p.get("redirect_uri")))
            throw fail("invalid_request"); // Never redirect an unvalidated client or URI.
        if (!"code".equals(p.get("response_type"))) throw fail("unsupported_response_type");
        if (!"usage:write".equals(p.get("scope"))) throw fail("invalid_scope");
        if (!resource.equals(p.get("resource"))) throw fail("invalid_target");
        if (!"S256".equals(p.get("code_challenge_method")) || !canonicalChallenge(p.get("code_challenge")))
            throw fail("invalid_request");
        String state = p.getOrDefault("state", "");
        if (state.length() > 1024 || state.chars().anyMatch(Character::isISOControl)) throw fail("invalid_request");
        prune(); if (requests.size() >= CAPACITY) throw new Failure(503, "temporarily_unavailable");
        String id = AccountCrypto.token("oq_");
        requests.put(digest(id), new Pending(p.get("redirect_uri"), state, p.get("code_challenge"), now() + REQUEST_TTL));
        return issuer + base + "/#oauth=" + id;
    }
    synchronized Map<String,Object> describe(String id) {
        pending(id);
        return Map.of("clientName", "ChatGPT", "clientId", config.clientId, "scope", "usage:write");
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
        var token = accounts.createApiToken(user, "ChatGPT OAuth", true, recipient, ACCESS_TTL);
        String code = AccountCrypto.token("oc_");
        codes.put(digest(code), new Code(p, token.secret(), now() + CODE_TTL, token.info().expiresAt()));
        requests.remove(digest(id));
        return callback(p, "code", code);
    }
    synchronized Map<String,Object> exchange(String authorization, String encodedForm, AccountStore accounts) throws java.io.IOException {
        authenticateClient(authorization);
        Map<String,String> p = form(encodedForm);
        if (p.containsKey("client_id") && !config.clientId.equals(p.get("client_id"))) throw fail("invalid_client");
        if (!resource.equals(p.get("resource"))) throw fail("invalid_target");
        if ("refresh_token".equals(p.get("grant_type"))) {
            allowed(p, Set.of("grant_type", "refresh_token", "resource", "scope", "client_id"));
            if (p.containsKey("scope") && !"usage:write".equals(p.get("scope"))) throw fail("invalid_scope");
            return tokenResponse(accounts.refreshOAuthGrant(p.get("refresh_token"), config.clientId, resource));
        }
        if (!"authorization_code".equals(p.get("grant_type"))) throw fail("unsupported_grant_type");
        allowed(p, Set.of("grant_type", "code", "redirect_uri", "code_verifier", "resource", "client_id"));
        String raw = p.get("code");
        if (raw == null || raw.length() > 256) throw fail("invalid_grant");
        prune(); Code code = codes.remove(digest(raw)); // Each exchange attempt consumes the code.
        String verifier = p.get("code_verifier");
        if (code == null || !code.request.redirect.equals(p.get("redirect_uri"))
                || verifier == null || !verifier.matches("[A-Za-z0-9._~-]{43,128}")
                || !equal(code.request.challenge, pkce(verifier)) || accounts.authenticateApiToken(code.accessToken) == null)
            throw fail("invalid_grant");
        return tokenResponse(accounts.createOAuthGrant(code.accessToken, config.clientId, resource));
    }
    private Map<String,Object> tokenResponse(AccountStore.OAuthTokens tokens) {
        if (tokens == null) throw fail("invalid_grant");
        return Map.of("access_token", tokens.accessToken(), "refresh_token", tokens.refreshToken(), "token_type", "Bearer",
            "expires_in", Math.max(0, (tokens.accessExpiresAt() - now()) / 1000), "scope", "usage:write");
    }
    synchronized Map<String,Object> revoke(String authorization, String encodedForm, AccountStore accounts) throws java.io.IOException {
        authenticateClient(authorization);
        Map<String,String> p = form(encodedForm);
        allowed(p, Set.of("token", "token_type_hint", "client_id"));
        if (p.containsKey("client_id") && !config.clientId.equals(p.get("client_id"))) throw fail("invalid_client");
        String token = p.get("token");
        if (token == null || token.isEmpty() || token.length() > 256) throw fail("invalid_request");
        // Unknown tokens return success, as required for idempotent OAuth revocation.
        accounts.revokeOAuthCredential(token, config.clientId, resource);
        return Map.of();
    }
    private void authenticateClient(String authorization) {
        try {
            if (authorization == null || !authorization.startsWith("Basic ") || authorization.length() > 2048) throw fail("invalid_client");
            String decoded = new String(Base64.getDecoder().decode(authorization.substring(6)), StandardCharsets.UTF_8);
            int colon = decoded.indexOf(':');
            if (colon < 0 || !equal(config.clientId, decode(decoded.substring(0, colon)))
                    || !equal(config.clientSecret, decode(decoded.substring(colon + 1)))) throw fail("invalid_client");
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
