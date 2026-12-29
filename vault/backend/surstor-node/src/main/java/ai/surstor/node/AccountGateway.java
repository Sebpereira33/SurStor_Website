package ai.surstor.node;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import convex.core.data.ACell;
import convex.core.data.AMap;
import convex.core.data.AString;
import convex.core.data.Maps;
import convex.core.data.Strings;
import convex.core.util.JSON;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.*;
import java.util.concurrent.*;

/**
 * Deliberately small account boundary. Only validated ciphertext reaches the storage adapter.
 * MCP is stateless: transport IDs never select a tenant. No generic venue API,
 * capture handler, job persistence, remote adapter or server-side search is exposed.
 */
final class AccountGateway implements AutoCloseable {
    private static final Set<String> TOOLS = Set.of("surstor_store", "surstor_list", "surstor_retrieve",
        "surstor_sessions", "surstor_verify", "surstor_export");
    private static final Set<String> PROTOCOLS = Set.of("2025-03-26", "2025-06-18", "2025-11-25");
    private static final String STATELESS = "2026-07-28";
    private static final String VERSION_META = "io.modelcontextprotocol/protocolVersion";
    private static final Map<String,String> USAGE_INFO = Map.of("name", "surstor-usage", "version", "1.0.0");
    private static final String COOKIE = "surstor_vault_session";
    private static final boolean TRACE_MCP = Boolean.getBoolean("surstor.mcp.diagnostics");
    private final AccountStore accounts;
    private final TenantManager tenants;
    private final HttpServer server;
    // JDK 21 HTTP/embedded-store monitor waits can pin virtual-thread carriers.
    // Bound platform workers instead so a slow request cannot starve other accounts.
    private final ExecutorService executor = new ThreadPoolExecutor(4, 32, 60, TimeUnit.SECONDS,
        new ArrayBlockingQueue<>(64), Thread.ofPlatform().name("vault-http-", 0).factory());
    private final Semaphore requests = new Semaphore(32);
    private final Semaphore derivations = new Semaphore(2);
    private final Semaphore exports = new Semaphore(1);
    private final RateLimit authentication = new RateLimit(30, 60_000, 2048);
    private final RateLimit identities = new RateLimit(12, 300_000, 2048);
    private final RateLimit registrations = new RateLimit(10, 3_600_000, 1);
    private final boolean emailRegistration;
    private final String adminId;
    private final RateLimit adminReads = new RateLimit(500, 60_000, 1);
    private volatile boolean usageWriteFailed;
    private final RateLimit writes = new RateLimit(60, 60_000, 1024);
    private final String origin, authority, base;
    private final boolean secure;
    private final UsageOAuth oauth;
    private volatile boolean closed;

    AccountGateway(AccountStore accounts, TenantManager tenants, String bind, int port,
            String publicOrigin, String basePath) throws IOException {
        this(accounts, tenants, bind, port, publicOrigin, basePath,
            "email".equals(System.getenv("SURSTOR_REGISTRATION_MODE")), System.getenv("SURSTOR_ADMIN_ACCOUNT_ID"));
    }

    AccountGateway(AccountStore accounts, TenantManager tenants, String bind, int port,
            String publicOrigin, String basePath, boolean emailRegistration, String configuredAdmin) throws IOException {
        this(accounts, tenants, bind, port, publicOrigin, basePath, emailRegistration, configuredAdmin, UsageOAuth.Config.environment());
    }

    AccountGateway(AccountStore accounts, TenantManager tenants, String bind, int port,
            String publicOrigin, String basePath, boolean emailRegistration, String configuredAdmin, UsageOAuth.Config oauthConfig) throws IOException {
        this.emailRegistration = emailRegistration;
        adminId = configuredAdmin != null && accounts.registeredUsers().stream().anyMatch(u -> u.id().equals(configuredAdmin))
            ? configuredAdmin : null;
        if (adminId == null && configuredAdmin != null && !configuredAdmin.isBlank())
            System.err.println("Admin analytics disabled: check SURSTOR_ADMIN_ACCOUNT_ID.");
        if (!Set.of("127.0.0.1", "::1").contains(bind))
            throw new IllegalArgumentException("Account gateway must bind a literal loopback address");
        URI uri = URI.create(publicOrigin);
        if (uri.getHost() == null || uri.getRawUserInfo() != null || uri.getRawQuery() != null
                || uri.getRawFragment() != null || !uri.getRawPath().isEmpty())
            throw new IllegalArgumentException("Public origin must contain only scheme and authority");
        secure = "https".equals(uri.getScheme());
        if (!secure && !("http".equals(uri.getScheme()) && Set.of("127.0.0.1", "[::1]").contains(uri.getHost())))
            throw new IllegalArgumentException("HTTPS is required except for literal loopback development");
        if (!basePath.matches("/[a-z][a-z0-9-]{0,31}")) throw new IllegalArgumentException("Invalid base path");
        this.accounts = accounts; this.tenants = tenants; origin = publicOrigin;
        authority = uri.getRawAuthority(); base = basePath;
        oauth = oauthConfig == null ? null : new UsageOAuth(oauthConfig, origin, base);
        // Bound slow headers/bodies even if a local reverse proxy is misconfigured.
        System.setProperty("sun.net.httpserver.maxReqTime", "30");
        System.setProperty("sun.net.httpserver.maxRspTime", "120");
        System.setProperty("sun.net.httpserver.idleInterval", "30");
        System.setProperty("sun.net.httpserver.maxConnections", "128");
        server = HttpServer.create(new InetSocketAddress(bind, port), 32);
        server.createContext("/", this::handle);
        server.setExecutor(executor);
        server.start();
    }

    int port() { return server.getAddress().getPort(); }

    private void handle(HttpExchange exchange) throws IOException {
        boolean acquired = requests.tryAcquire();
        try {
            exchange.getResponseHeaders().set("Cache-Control", "no-store");
            exchange.getResponseHeaders().set("X-Content-Type-Options", "nosniff");
            exchange.getResponseHeaders().set("Referrer-Policy", "no-referrer");
            if (!acquired || closed) throw problem(503, "BUSY", "Service is busy; try again shortly.");
            route(exchange);
        } catch (UsageOAuth.Failure e) {
            if (e.status == 401) exchange.getResponseHeaders().set("WWW-Authenticate", "Basic realm=\"SurStor OAuth\"");
            reply(exchange, e.status, Map.of("error", e.error));
        } catch (Problem e) {
            if (e.status == 401 && oauth != null && exchange.getRequestURI().getRawPath().equals(base + "/api/usage-mcp"))
                exchange.getResponseHeaders().set("WWW-Authenticate", oauth.challengeHeader());
            reply(exchange, e.status, Map.of("error", Map.of("code", e.code, "message", e.getMessage())));
        }
        catch (SecurityException e) { error(exchange, 401, "AUTH_FAILED", "Authentication failed. Check your credentials."); }
        catch (IllegalArgumentException e) { error(exchange, 422, "INVALID_REQUEST", "Request is invalid or the username is unavailable."); }
        catch (TenantManager.BusyException e) { error(exchange, 503, "BUSY", "All vault workers are busy; try again shortly."); }
        catch (Exception e) {
            // Exception messages may contain submitted fields. Never log them or send them back.
            System.err.println("Vault request failed (" + e.getClass().getSimpleName() + ").");
            error(exchange, 500, "REQUEST_FAILED", "Request could not be completed. Check existing records before retrying a save.");
        } finally {
            if (acquired) requests.release();
            if (TRACE_MCP && exchange.getRequestURI().getRawPath().equals(base + "/api/usage-mcp"))
                System.err.println("Usage MCP status " + exchange.getResponseCode());
            exchange.close();
        }
    }

    private void route(HttpExchange x) throws Exception {
        String path = x.getRequestURI().getRawPath(), method = x.getRequestMethod();
        if (path.equals("/healthz") && method.equals("GET")) { reply(x, 200, Map.of("status", "ok")); return; }
        if (!authority.equals(header(x, "Host")))
            throw problem(403, "ORIGIN_DENIED", "Request origin is not allowed.");
        // Cross-site navigation is required only for the validated OAuth authorization endpoint.
        // All account APIs retain their existing exact-origin and CSRF requirements.
        if (oauth != null && path.equals(base + "/oauth/authorize") && method.equals("GET")) {
            rate(authentication, "oauth-authorize");
            redirect(x, oauth.begin(x.getRequestURI().getRawQuery(), accounts)); return;
        }
        if (x.getRequestURI().getRawQuery() != null) throw problem(403, "ORIGIN_DENIED", "Request origin is not allowed.");
        String requestedOrigin = header(x, "Origin");
        if ((requestedOrigin != null && !origin.equals(requestedOrigin)) || "cross-site".equals(header(x, "Sec-Fetch-Site")))
            throw problem(403, "ORIGIN_DENIED", "Request origin is not allowed.");
        if (oauth != null && method.equals("GET") && (path.equals("/.well-known/oauth-protected-resource")
                || path.equals("/.well-known/oauth-protected-resource" + base + "/api/usage-mcp"))) {
            reply(x, 200, oauth.resourceMetadata()); return;
        }
        if (oauth != null && method.equals("GET") && path.equals("/.well-known/oauth-authorization-server")) {
            reply(x, 200, oauth.serverMetadata()); return;
        }
        if (oauth != null && path.equals(base + "/api/oauth/register")) {
            if (!method.equals("POST")) throw problem(405, "METHOD_NOT_ALLOWED", "Use POST.");
            if (cookie(x) != null || header(x, "Authorization") != null)
                throw new UsageOAuth.Failure(400, "invalid_request");
            rate(authentication, "oauth-register");
            reply(x, 201, oauth.register(readObject(x, 4096), accounts)); return;
        }
        if (oauth != null && (path.equals(base + "/oauth/token") || path.equals(base + "/oauth/revoke"))) {
            if (!method.equals("POST")) throw problem(405, "METHOD_NOT_ALLOWED", "Use POST.");
            if (cookie(x) != null) throw new UsageOAuth.Failure(400, "invalid_request");
            rate(authentication, "oauth-token");
            String type = header(x, "Content-Type");
            if (type == null || !type.toLowerCase(Locale.ROOT).matches("application/x-www-form-urlencoded(?:;\\s*charset=utf-8)?")
                    || header(x, "Content-Encoding") != null) throw new UsageOAuth.Failure(400, "invalid_request");
            byte[] body = x.getRequestBody().readNBytes(16_385);
            if (body.length > 16_384) throw new UsageOAuth.Failure(400, "invalid_request");
            String form = new String(body, StandardCharsets.UTF_8);
            reply(x, 200, path.endsWith("/revoke") ? oauth.revoke(header(x, "Authorization"), form, accounts)
                : oauth.exchange(header(x, "Authorization"), form, accounts)); return;
        }
        if (path.equals(base + "/mcp")) { mcp(x, false); return; }
        if (path.equals(base + "/api/usage-mcp")) { mcp(x, true); return; }
        if (!path.startsWith(base + "/api/auth/")) throw problem(404, "NOT_FOUND", "Route not found.");
        if (header(x, "Authorization") != null) throw problem(401, "AUTH_REQUIRED", "A browser session is required.");
        String route = path.substring((base + "/api/auth").length());
        AccountStore.Authenticated auth = accounts.authenticate(cookie(x));
        if (method.equals("GET") && route.equals("/session")) { reply(x, 200, sessionBody(auth)); return; }
        if (method.equals("GET") && route.equals("/tokens")) {
            requireBound(x, auth, false);
            reply(x, 200, Map.of("tokens", accounts.listApiTokens(auth.user()).stream().map(AccountGateway::tokenBody).toList())); return;
        }
        if (!Set.of("POST", "DELETE").contains(method)) throw problem(405, "METHOD_NOT_ALLOWED", "Method not allowed.");
        requireOrigin(x);
        Map<String, Object> body = readObject(x, 16_384);
        if (method.equals("DELETE") && route.startsWith("/tokens/")) {
            requireBound(x, auth, true); exact(body);
            String id = route.substring(8); uuid(id);
            accounts.revokeApiToken(auth.user(), id); reply(x, 200, Map.of("ok", true)); return;
        }
        if (!method.equals("POST")) throw problem(404, "NOT_FOUND", "Route not found.");
        switch (route) {
            case "/oauth/request", "/oauth/approve", "/oauth/deny" -> {
                if (oauth == null) throw problem(404, "NOT_FOUND", "Route not found.");
                requireBound(x, auth, true);
                rate(writes, auth.user().id());
                if (route.equals("/oauth/approve")) exact(body, "requestId", "publicKey");
                else exact(body, "requestId");
                String id = string(body, "requestId");
                if (route.equals("/oauth/request")) reply(x, 200, oauth.describe(id));
                else reply(x, 200, Map.of("redirectUri", route.equals("/oauth/deny") ? oauth.deny(id)
                    : oauth.approve(id, accounts, auth.user(), string(body, "publicKey"))));
            }
            case "/admin/accounts", "/admin/usage" -> {
                requireBound(x, auth, true);
                if (!isAdmin(auth)) throw problem(403, "ADMIN_REQUIRED", "Administrator access required.");
                rate(adminReads, "admin");
                if (route.equals("/admin/accounts")) {
                    exact(body);
                    reply(x, 200, Map.of("accounts", accounts.registeredUsers().stream().map(u ->
                        Map.of("id", u.id(), "username", u.username(), "createdAt", u.createdAt())).toList(),
                        "writeWarning", usageWriteFailed));
                } else {
                    exact(body, "accountId");
                    reply(x, 200, accounts.usageReport(string(body, "accountId")));
                }
            }
            case "/email/link" -> {
                if (!emailRegistration) throw problem(404, "NOT_FOUND", "Route not found.");
                requireBound(x, auth, true);
                exact(body, "email", "currentAuthProof");
                String address = AccountStore.normalizeEmail(string(body, "email"));
                rate(identities, auth.user().id());
                if (!derivations.tryAcquire()) throw problem(429, "BUSY", "Try again later.");
                try { accounts.linkEmail(auth, address, string(body, "currentAuthProof")); }
                catch (SecurityException e) { throw problem(403, "PASSWORD_REQUIRED", "Check your current password."); }
                finally { derivations.release(); }
                reply(x, 200, Map.of("email", address));
            }
            case "/challenge" -> {
                exact(body, "username"); rate(authentication, "global");
                reply(x, 200, JSON.jvm(accounts.challenge(string(body, "username"))));
            }
            case "/register", "/login", "/recovery/envelope", "/recover" -> {
                rate(authentication, "global");
                String username = string(body, "username");
                rate(identities, AccountCrypto.hashToken(username.toLowerCase(Locale.ROOT)));
                if (route.equals("/register")) rate(registrations, "global");
                if (!derivations.tryAcquire()) throw problem(429, "RATE_LIMITED", "Authentication is busy; try again shortly.");
                try {
                    switch (route) {
                        case "/register" -> {
                            exact(body, "username", "authProof", "recoveryAuthProof", "keyEnvelope");
                            if (emailRegistration) AccountStore.normalizeEmail(username);
                            else if (username.contains("@")) throw new IllegalArgumentException();
                            AccountStore.Session session = accounts.register(username, string(body, "authProof"),
                                string(body, "recoveryAuthProof"), json(body.get("keyEnvelope")));
                            setCookie(x, session.token()); reply(x, 201, sessionBody(accounts.authenticate(session.token())));
                        }
                        case "/login" -> {
                            exact(body, "username", "authProof");
                            AccountStore.Session session = accounts.login(username, string(body, "authProof"));
                            setCookie(x, session.token()); reply(x, 200, sessionBody(accounts.authenticate(session.token())));
                        }
                        case "/recovery/envelope" -> {
                            exact(body, "username", "recoveryAuthProof");
                            reply(x, 200, Map.of("keyEnvelope", JSON.jvm(accounts.recoveryEnvelope(username, string(body, "recoveryAuthProof")))));
                        }
                        case "/recover" -> {
                            exact(body, "username", "recoveryAuthProof", "authProof", "keyEnvelope");
                            // Recovery ends signed out: the new password must unlock the unchanged client key.
                            AccountStore.Session fresh = accounts.recover(username, string(body, "recoveryAuthProof"),
                                string(body, "authProof"), json(body.get("keyEnvelope")));
                            accounts.logout(fresh.token()); clearCookie(x); reply(x, 200, sessionBody(null));
                        }
                    }
                } finally { derivations.release(); }
            }
            case "/logout" -> {
                requireBound(x, auth, true); exact(body); accounts.logout(cookie(x));
                clearCookie(x); reply(x, 200, Map.of("ok", true));
            }
            case "/password" -> {
                requireBound(x, auth, true); exact(body, "currentAuthProof", "authProof", "keyEnvelope");
                rate(authentication, "global"); rate(identities, auth.user().id());
                if (!derivations.tryAcquire()) throw problem(429, "RATE_LIMITED", "Authentication is busy; try again shortly.");
                try { accounts.changePassword(auth.user(), string(body, "currentAuthProof"), string(body, "authProof"), json(body.get("keyEnvelope"))); }
                finally { derivations.release(); }
                clearCookie(x); reply(x, 200, Map.of("ok", true));
            }
            case "/simple-keys" -> {
                requireBound(x, auth, true); exact(body, "name", "publicKey"); rate(writes, auth.user().id());
                String recipient = string(body, "publicKey");
                binary(recipient, 32, 32);
                var issued = accounts.createApiToken(auth.user(), string(body, "name"), true, recipient);
                reply(x, 201, Map.of("token", issued.secret(), "info", tokenBody(issued.info())));
            }
            case "/tokens", "/upload-keys" -> {
                requireBound(x, auth, true); exact(body, "name"); rate(writes, auth.user().id());
                var issued = accounts.createApiToken(auth.user(), string(body, "name"), route.equals("/upload-keys"));
                reply(x, 201, Map.of("token", issued.secret(), "info", tokenBody(issued.info())));
            }
            default -> throw problem(404, "NOT_FOUND", "Route not found.");
        }
    }

    private void mcp(HttpExchange x, boolean simple) throws Exception {
        if (!x.getRequestMethod().equals("POST")) x.getResponseHeaders().set("Allow", "POST");
        if (!x.getRequestMethod().equals("POST")) throw problem(405, "METHOD_NOT_ALLOWED", "Use stateless MCP POST requests.");
        AccountStore.Authenticated auth;
        String bearer = header(x, "Authorization");
        // HTTP authentication scheme names are case-insensitive. The token itself is not.
        boolean hasBearer = bearer != null && bearer.regionMatches(true, 0, "Bearer ", 0, 7);
        if (simple != (hasBearer && bearer.startsWith("ssm_", 7)))
            throw problem(401, "AUTH_REQUIRED", "Use a key issued for this connection mode.");
        if (bearer != null) {
            if (!hasBearer || cookie(x) != null)
                throw problem(401, "AUTH_REQUIRED", "Use one authentication method.");
            auth = accounts.authenticateApiToken(bearer.substring(7)); requireAuth(auth);
            if (simple && !auth.uploadOnly()) throw problem(401, "AUTH_REQUIRED", "Use a Simple upload key.");
        } else {
            requireOrigin(x); auth = accounts.authenticate(cookie(x)); requireBound(x, auth, true);
        }
        Map<String, Object> body = readObject(x, simple ? 20_480 : 262_144);
        only(body, "jsonrpc", "id", "method", "params");
        if (!"2.0".equals(body.get("jsonrpc"))) throw new IllegalArgumentException();
        Object id = body.get("id");
        if (id != null && !(id instanceof Number) && !(id instanceof String s && s.length() <= 80)) throw new IllegalArgumentException();
        String method = string(body, "method");
        if (simple && TRACE_MCP) {
            // Only fixed protocol labels. Never log user-controlled fields, IDs, headers or bodies.
            System.err.println("Usage MCP method " + switch (method) {
                case "initialize", "notifications/initialized", "ping", "tools/list", "tools/call",
                     "server/discover", "prompts/list", "resources/list", "resources/templates/list" -> method;
                default -> "other";
            });
        }
        Map<String, Object> params = body.get("params") == null ? Map.of() : object(body.get("params"));
        Map<String, Object> transportMeta = Map.of();
        if (simple && params.containsKey("_meta")) {
            params = new HashMap<>(params);
            transportMeta = object(params.remove("_meta")); // MCP transport metadata is never part of an event.
        }
        String versionHeader = simple ? header(x, "MCP-Protocol-Version") : null;
        boolean modern = simple && (STATELESS.equals(versionHeader) || STATELESS.equals(transportMeta.get(VERSION_META)));
        if (!modern && method.equals("notifications/initialized") && id == null) { reply(x, 202, null); return; }
        if (id == null) throw new IllegalArgumentException();
        if (modern && (!STATELESS.equals(versionHeader) || !STATELESS.equals(transportMeta.get(VERSION_META))
                || !method.equals(header(x, "Mcp-Method"))
                || (method.equals("tools/call") && !string(params, "name").equals(header(x, "Mcp-Name"))))) {
            rpcError(x, id, 400, -32020, "MCP header mismatch");
            return;
        }
        switch (method) {
            case "server/discover" -> {
                if (!simple) throw problem(422, "METHOD_DENIED", "MCP method is unavailable.");
                exact(params);
                rpc(x, id, Map.of("resultType", "complete", "supportedVersions", List.of(STATELESS),
                    "capabilities", Map.of("tools", Map.of()),
                    "_meta", Map.of("io.modelcontextprotocol/serverInfo", USAGE_INFO),
                    "ttlMs", 0, "cacheScope", "private"));
            }
            case "initialize" -> {
                only(params, "protocolVersion", "capabilities", "clientInfo");
                String version = string(params, "protocolVersion");
                rpc(x, id, Map.of("protocolVersion", PROTOCOLS.contains(version) ? version : "2025-03-26",
                    "capabilities", Map.of("tools", Map.of("listChanged", false)),
                    "serverInfo", simple ? USAGE_INFO : Map.of("name", "surstor-encrypted-vault", "version", "1.0.0")));
            }
            case "ping" -> { exact(params); rpc(x, id, modern ? Map.of("resultType", "complete") : Map.of()); }
            case "tools/list" -> {
                if (simple) {
                    // There is a single page. Some clients send an explicit empty first cursor.
                    only(params, "cursor");
                    if (params.get("cursor") != null && !"".equals(params.get("cursor")))
                        throw new IllegalArgumentException();
                } else exact(params);
                var discovery = new LinkedHashMap<String,Object>();
                discovery.put("tools", simple ? SimpleUsage.tools(oauth != null) : toolDefinitions(auth.uploadOnly()));
                if (modern) discovery.putAll(Map.of("resultType", "complete", "ttlMs", 0, "cacheScope", "private"));
                if (!simple && adminId != null) discovery.put("_meta", Map.of("surstor.net/usageSummary", true));
                rpc(x, id, discovery);
            }
            case "tools/call" -> {
                only(params, "name", "arguments");
                String requested = string(params, "name");
                Map<String,Object> submitted = object(params.getOrDefault("arguments", Map.of()));
                if (simple && requested.equals("surstor_check_connection")) {
                    exact(submitted);
                    toolResult(x, id, modern, Map.of("content", List.of(Map.of("type","text","text","Connected. Upload only. No usage saved.")), "isError", false));
                    return;
                }
                if (simple && !requested.equals("surstor_report_usage"))
                    throw problem(403, "UPLOAD_ONLY", "This key can only check connectivity and report usage.");
                String name = simple ? "surstor_store" : requested;
                if (auth.uploadOnly() && !"surstor_store".equals(name))
                    throw problem(403, "UPLOAD_ONLY", "This key can only submit encrypted usage.");
                if (!TOOLS.contains(name)) throw problem(422, "TOOL_DENIED", "This operation is unavailable in encrypted vaults.");
                if (name.equals("surstor_store")) rate(writes, auth.user().id());
                // Only a successful new store contributes. Strip the projection before validating
                // or forwarding the encrypted artifact. Client-supplied figures are self-reported.
                UsageSummary projection = null;
                if (!simple && name.equals("surstor_store") && submitted.containsKey("usageSummary")) {
                    submitted = new HashMap<>(submitted);
                    var summary = object(submitted.remove("usageSummary"));
                    if (adminId != null) projection = UsageSummary.from(summary, false);
                }
                final Map<String,Object> args;
                try {
                    args = simple ? SimpleUsage.seal(submitted, bearer.substring(7),
                        string(object(JSON.jvm(accounts.envelope(auth.user()))), "vaultId")) : submitted;
                } catch (SimpleUsage.Invalid e) {
                    toolResult(x, id, modern, Map.of("content", List.of(Map.of("type","text","text",e.getMessage())), "isError",true));
                    return;
                }
                final UsageSummary summary = simple && adminId != null ? UsageSummary.from(submitted, true) : projection;
                validateArguments(name, args, auth.user(), auth.uploadOnly() ? bearer.substring(7) : null);
                boolean exporting = name.equals("surstor_export");
                if (exporting && !exports.tryAcquire()) throw problem(503, "BUSY", "Another export is running. Try again shortly.");
                try {
                AccountStore.Authenticated current = auth;
                Object result = tenants.withUser(auth.user(), engine -> {
                    // Revalidate after waiting for the tenant lock: logout/reset must fence queued writes.
                    AccountStore.Authenticated valid = bearer == null ? accounts.authenticate(cookie(x)) : accounts.authenticateApiToken(bearer.substring(7));
                    if (valid == null || !valid.user().id().equals(current.user().id()))
                        throw problem(401, "AUTH_REQUIRED", "Your session has ended.");
                    if (!valid.apiToken()) requireBound(x, valid, true);
                    if (name.equals("surstor_store")) {
                        if (valid.uploadOnly() && artifactCount(engine, Map.of("sessionId", args.get("sessionId"))) > 0) {
                            engine.flush();
                            return Map.of("accepted", true, "duplicate", true);
                        }
                        tenants.requireCapacity(current.user());
                        if (artifactCount(engine, Map.of()) >= 2000 || artifactCount(engine, Map.of("sessionId", args.get("sessionId"))) >= 256)
                            throw problem(413, "CAPACITY", "Vault limit reached: 2000 records per account, 256 per session. Start a new session if needed.");
                    }
                    if (exporting && artifactCount(engine, Map.of("sessionId", args.get("sessionId"))) > 256)
                        throw problem(413, "CAPACITY", "This session exceeds the safe export limit.");
                    AMap<AString, ACell> meta = Maps.of(Strings.create("operation"), Maps.of(
                        Strings.create("adapter"), Strings.create("surstor:" + name.substring(8))));
                    ACell value;
                    try {
                        // Use the conventional user namespace inside this private
                        // tenant. The venue DID names the operation catalog on
                        // reads and cannot be the owner of SurStor user assets.
                        var context = covia.venue.RequestContext.of(Strings.create(engine.getDIDString() + ":public"));
                        value = engine.getAdapter("surstor").invokeFuture(context, meta, JSON.parse(json(args))).get();
                    } catch (Exception e) {
                        // Saves may already have changed memory; never label a downstream failure safe to replay.
                        throw problem(500, "OPERATION_FAILED", "Operation could not be confirmed. Check existing records before retrying a save.");
                    }
                    // A successful save response is a durability boundary, not
                    // merely a request to the background persistence sweep.
                    if (name.equals("surstor_store")) {
                        engine.flush();
                        if (summary != null) {
                            try { accounts.recordUsage(valid.user(), summary); }
                            catch (IOException | RuntimeException failure) {
                                // The Vault write is durable. Never tell a client to replay it on an analytics error.
                                usageWriteFailed = true;
                                System.err.println("Usage summary unavailable after save. Check the analytics volume.");
                            }
                        }
                    }
                    if (valid.uploadOnly()) return Map.of("accepted", true, "duplicate", false);
                    return JSON.jvm(JSON.toString(value));
                });
                toolResult(x, id, modern, Map.of("content", List.of(Map.of("type", "text", "text", json(result))), "structuredContent", result, "isError", false));
                } finally { if (exporting) exports.release(); }
            }
            default -> {
                if (!simple) throw problem(422, "METHOD_DENIED", "MCP method is unavailable.");
                rpcError(x, id, modern ? 404 : 200, -32601, "Method not found");
            }
        }
    }

    private static void toolResult(HttpExchange x, Object id, boolean modern, Map<String,Object> result) throws IOException {
        if (modern) {
            result = new LinkedHashMap<>(result);
            result.put("resultType", "complete");
        }
        rpc(x, id, result);
    }

    private static void rpcError(HttpExchange x, Object id, int status, int code, String message) throws IOException {
        reply(x, status, Map.of("jsonrpc", "2.0", "id", id, "error", Map.of("code", code, "message", message)));
    }

    private static long artifactCount(covia.venue.Engine engine, Map<String, Object> filter) throws Exception {
        Map<String, Object> args = new HashMap<>(filter); args.put("limit", 1);
        AMap<AString, ACell> meta = Maps.of(Strings.create("operation"), Maps.of(Strings.create("adapter"), Strings.create("surstor:list")));
        var context = covia.venue.RequestContext.of(Strings.create(engine.getDIDString() + ":public"));
        ACell result = engine.getAdapter("surstor").invokeFuture(context, meta, JSON.parse(json(args))).get();
        Object total = object(JSON.jvm(JSON.toString(result))).get("total");
        if (!(total instanceof Number number) || number.longValue() < 0) throw new IllegalStateException("Invalid record count");
        return number.longValue();
    }

    private static void redirect(HttpExchange x, String location) throws IOException {
        x.getResponseHeaders().set("Location", location);
        x.sendResponseHeaders(303, -1);
    }

    private void validateArguments(String name, Map<String, Object> args, AccountStore.User user, String uploadKey) {
        switch (name) {
            case "surstor_store" -> {
                exact(args, "content", "contentType", "sessionId", "agentId");
                if (!"text".equals(args.get("contentType")) || !"encrypted-client".equals(args.get("agentId"))) throw new IllegalArgumentException();
                Map<String, Object> wire = object(parseJson(string(args, "content")));
                exact(wire, "format", "vaultId", "recordId", "sessionTag", "iv", "ciphertext");
                if (uploadKey == null) {
                    if (!"surstor-e2e/1".equals(wire.get("format"))) throw new IllegalArgumentException();
                } else {
                    if (!"surstor-upload/1".equals(wire.get("format"))) throw new IllegalArgumentException();
                    // Restrict retries to this key's opaque tag. Never accept a client-chosen history filter.
                    String expected = Base64.getUrlEncoder().withoutPadding().encodeToString(HexFormat.of().parseHex(
                        AccountCrypto.hashToken(string(wire, "recordId") + ":" + uploadKey)));
                    if (!AccountCrypto.equal(expected, string(wire, "sessionTag"))) throw new IllegalArgumentException();
                    binary(string(wire, "ciphertext"), 49, 32_768);
                }
                if (!object(JSON.jvm(accounts.envelope(user))).get("vaultId").equals(wire.get("vaultId"))) throw new IllegalArgumentException();
                uuid(string(wire, "recordId")); binary(string(wire, "sessionTag"), 32, 32);
                if (!wire.get("sessionTag").equals(args.get("sessionId"))) throw new IllegalArgumentException();
                binary(string(wire, "iv"), 12, 12); binary(string(wire, "ciphertext"), 17, 65_552);
            }
            case "surstor_list" -> {
                only(args, "sessionId", "offset", "limit");
                if (args.containsKey("sessionId")) binary(string(args, "sessionId"), 32, 32);
                if (args.containsKey("offset")) integer(args.get("offset"), 0, 1_000_000);
                if (args.containsKey("limit")) integer(args.get("limit"), 1, 1000);
            }
            case "surstor_sessions" -> exact(args);
            case "surstor_retrieve" -> { exact(args, "id"); artifactId(string(args, "id")); }
            case "surstor_verify" -> {
                only(args, "id", "deep"); artifactId(string(args, "id"));
                if (args.containsKey("deep") && !(args.get("deep") instanceof Boolean)) throw new IllegalArgumentException();
            }
            case "surstor_export" -> { exact(args, "sessionId"); binary(string(args, "sessionId"), 32, 32); }
            default -> throw new IllegalArgumentException();
        }
    }

    private static List<Object> toolDefinitions(boolean uploadOnly) {
        return TOOLS.stream().filter(n -> !uploadOnly || n.equals("surstor_store")).sorted().map(name -> {
            String op = name.substring(8);
            Map<String, Object> properties = new LinkedHashMap<>(); List<String> required = new ArrayList<>();
            switch (op) {
                case "store" -> {
                    properties.put("content", Map.of("type", "string", "description", "Serialized surstor-e2e/1 ciphertext envelope; never plaintext."));
                    properties.put("contentType", Map.of("type", "string", "enum", List.of("text")));
                    properties.put("sessionId", Map.of("type", "string"));
                    properties.put("agentId", Map.of("type", "string", "enum", List.of("encrypted-client")));
                    required.addAll(List.of("content", "contentType", "sessionId", "agentId"));
                }
                case "list" -> {
                    properties.put("sessionId", Map.of("type", "string"));
                    properties.put("offset", Map.of("type", "integer", "minimum", 0));
                    properties.put("limit", Map.of("type", "integer", "minimum", 1, "maximum", 1000));
                }
                case "retrieve", "verify" -> {
                    properties.put("id", Map.of("type", "string")); required.add("id");
                    if (op.equals("verify")) properties.put("deep", Map.of("type", "boolean"));
                }
                case "export" -> { properties.put("sessionId", Map.of("type", "string")); required.add("sessionId"); }
            }
            return (Object) Map.of("name", name, "description", "Private encrypted vault " + op + ". Session IDs are HMAC tags; all content is client ciphertext.",
                "inputSchema", Map.of("type", "object", "properties", properties, "required", required, "additionalProperties", false));
        }).toList();
    }

    private boolean isAdmin(AccountStore.Authenticated auth) {
        return adminId != null && auth != null && !auth.apiToken() && adminId.equals(auth.user().id());
    }

    private Map<String, Object> sessionBody(AccountStore.Authenticated auth) {
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("user", auth == null ? null : userBody(auth.user()));
        result.put("csrfToken", auth == null ? null : auth.csrfToken());
        result.put("sessionExpiresAt", auth == null ? null : auth.expiresAt());
        result.put("usageAnalytics", adminId != null);
        result.put("usageAdmin", isAdmin(auth));
        result.put("registrationMode", emailRegistration ? "email" : "open");
        if (auth != null) result.put("email", accounts.email(auth.user()));
        result.put("encryption", Map.of("enabled", true, "mode", "end-to-end", "searchEnabled", false));
        result.put("keyEnvelope", auth == null ? null : JSON.jvm(accounts.envelope(auth.user())));
        return result;
    }
    private static Object userBody(AccountStore.User user) {
        return Map.of("id", user.id(), "username", user.username(), "role", user.role(), "createdAt", user.createdAt());
    }
    private static Object tokenBody(AccountStore.ApiToken token) {
        return Map.of("id", token.id(), "name", token.name(), "createdAt", token.createdAt(), "expiresAt", token.expiresAt(), "scope", token.uploadOnly() ? "usage:write" : "vault");
    }
    private void requireOrigin(HttpExchange x) {
        if (!origin.equals(header(x, "Origin"))) throw problem(403, "ORIGIN_DENIED", "Request origin is not allowed.");
    }
    private static void requireAuth(AccountStore.Authenticated auth) {
        if (auth == null) throw problem(401, "AUTH_REQUIRED", "Sign in to your account.");
    }
    private void requireBound(HttpExchange x, AccountStore.Authenticated auth, boolean csrf) {
        requireAuth(auth);
        if (!auth.user().id().equals(header(x, "X-SurStor-Account")))
            throw problem(409, "SESSION_CHANGED", "Your account session changed. Unlock the current account.");
        if (csrf) {
            try { accounts.requireCsrf(auth, header(x, "X-CSRF-Token")); }
            catch (SecurityException e) { throw problem(403, "CSRF_FAILED", "Request verification failed."); }
        }
    }
    private static String cookie(HttpExchange x) {
        String found = null;
        for (String header : x.getRequestHeaders().getOrDefault("Cookie", List.of())) {
            for (String part : header.split(";")) {
                String[] pair = part.strip().split("=", 2);
                if (pair.length == 2 && pair[0].equals(COOKIE)) {
                    if (found != null) throw problem(401, "AUTH_REQUIRED", "Ambiguous session. Clear site cookies and sign in again.");
                    found = pair[1];
                }
            }
        }
        return found;
    }
    private void setCookie(HttpExchange x, String token) {
        x.getResponseHeaders().add("Set-Cookie", COOKIE + "=" + token + "; Path=" + base + "/; Max-Age=86400; HttpOnly; SameSite=Strict" + (secure ? "; Secure" : ""));
    }
    private void clearCookie(HttpExchange x) {
        x.getResponseHeaders().add("Set-Cookie", COOKIE + "=; Path=" + base + "/; Max-Age=0; HttpOnly; SameSite=Strict" + (secure ? "; Secure" : ""));
    }
    private static String header(HttpExchange x, String name) {
        List<String> values = x.getRequestHeaders().get(name);
        if (values == null || values.isEmpty()) return null;
        if (values.size() != 1) throw problem(400, "INVALID_REQUEST", "Duplicate request header.");
        return values.getFirst();
    }
    private static Map<String, Object> readObject(HttpExchange x, int max) throws IOException {
        String type = header(x, "Content-Type");
        if (header(x, "Content-Encoding") != null || type == null || !type.toLowerCase(Locale.ROOT).matches("application/json(?:;\\s*charset=utf-8)?"))
            throw problem(415, "JSON_REQUIRED", "Send an uncompressed JSON request.");
        byte[] bytes = x.getRequestBody().readNBytes(max + 1);
        if (bytes.length > max) throw problem(413, "TOO_LARGE", "Request is too large.");
        try { return object(parseJson(new String(bytes, StandardCharsets.UTF_8))); }
        catch (Exception e) { throw new IllegalArgumentException(); }
    }
    /** Reject excessive nesting before the JSON parser can recurse on an unauthenticated body. */
    private static Object parseJson(String text) {
        int depth = 0; boolean quoted = false, escape = false;
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            if (quoted) {
                if (escape) escape = false;
                else if (c == '\\') escape = true;
                else if (c == '"') quoted = false;
            } else if (c == '"') quoted = true;
            else if (c == '{' || c == '[') { if (++depth > 32) throw new IllegalArgumentException(); }
            else if (c == '}' || c == ']') { if (--depth < 0) throw new IllegalArgumentException(); }
        }
        if (quoted || depth != 0) throw new IllegalArgumentException();
        try { return JSON.jvm(text); }
        catch (Exception e) { throw new IllegalArgumentException(); }
    }
    @SuppressWarnings("unchecked") private static Map<String, Object> object(Object value) {
        if (!(value instanceof Map<?, ?> map) || map.keySet().stream().anyMatch(k -> !(k instanceof String))) throw new IllegalArgumentException();
        return (Map<String, Object>) map;
    }
    private static String string(Map<String, Object> value, String key) {
        if (!(value.get(key) instanceof String result)) throw new IllegalArgumentException(); return result;
    }
    private static void exact(Map<String, Object> value, String... keys) {
        if (!value.keySet().equals(Set.of(keys))) throw new IllegalArgumentException();
    }
    private static void only(Map<String, Object> value, String... keys) {
        if (!Set.of(keys).containsAll(value.keySet())) throw new IllegalArgumentException();
    }
    private static void uuid(String value) {
        if (!UUID.fromString(value).toString().equals(value)) throw new IllegalArgumentException();
    }
    private static void artifactId(String value) {
        if (!value.matches("(?:[0-9a-f]{64}|ss_[0-9a-f]{12})")) throw new IllegalArgumentException();
    }
    private static void binary(String value, int min, int max) {
        if (value.length() > (max * 4L + 2) / 3 || !value.matches("[A-Za-z0-9_-]+")) throw new IllegalArgumentException();
        byte[] decoded = Base64.getUrlDecoder().decode(value);
        if (decoded.length < min || decoded.length > max || !Base64.getUrlEncoder().withoutPadding().encodeToString(decoded).equals(value)) throw new IllegalArgumentException();
    }
    private static void integer(Object value, int min, int max) {
        if (!(value instanceof Number n) || n.doubleValue() != n.longValue() || n.longValue() < min || n.longValue() > max) throw new IllegalArgumentException();
    }
    private static String json(Object value) { return JSON.toString(value); }
    private static void rpc(HttpExchange x, Object id, Object result) throws IOException { reply(x, 200, Map.of("jsonrpc", "2.0", "id", id, "result", result)); }
    private static void error(HttpExchange x, int status, String code, String message) throws IOException { reply(x, status, Map.of("error", Map.of("code", code, "message", message))); }
    private static void reply(HttpExchange x, int status, Object body) throws IOException {
        if (body == null) { x.sendResponseHeaders(status, -1); return; }
        byte[] data = json(body).getBytes(StandardCharsets.UTF_8);
        x.getResponseHeaders().set("Content-Type", "application/json; charset=utf-8");
        x.sendResponseHeaders(status, data.length); x.getResponseBody().write(data);
    }
    private static Problem problem(int status, String code, String message) { return new Problem(status, code, message); }
    private static final class Problem extends RuntimeException {
        final int status; final String code;
        Problem(int status, String code, String message) { super(message); this.status = status; this.code = code; }
    }
    private static void rate(RateLimit limiter, String key) {
        if (!limiter.take(key)) throw problem(429, "RATE_LIMITED", "Too many requests. Wait before trying again.");
    }
    /** Bounded fixed windows. Full tables reject new keys instead of dropping active limits. */
    private static final class RateLimit {
        record Window(long start, int count) {}
        final int limit, capacity; final long period; final Map<String, Window> entries = new HashMap<>();
        RateLimit(int limit, long period, int capacity) { this.limit = limit; this.period = period; this.capacity = capacity; }
        synchronized boolean take(String key) {
            long now = System.nanoTime() / 1_000_000;
            entries.values().removeIf(w -> now - w.start >= period);
            Window previous = entries.get(key);
            if (previous == null) {
                if (entries.size() >= capacity) return false;
                entries.put(key, new Window(now, 1)); return true;
            }
            if (previous.count >= limit) return false;
            entries.put(key, new Window(previous.start, previous.count + 1)); return true;
        }
    }
    @Override public void close() {
        closed = true;
        // HttpServer otherwise waits the full grace period even when no exchange
        // is active. Queued handlers observe closed before dispatching mutations.
        server.stop(requests.availablePermits() == 32 ? 0 : 30);
        executor.close();
    }
}
