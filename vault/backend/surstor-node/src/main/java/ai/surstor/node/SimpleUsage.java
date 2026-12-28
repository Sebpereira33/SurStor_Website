package ai.surstor.node;

import convex.core.util.JSON;
import java.nio.ByteBuffer;
import java.security.*;
import java.security.spec.X509EncodedKeySpec;
import java.time.*;
import java.util.*;
import java.util.regex.Pattern;
import javax.crypto.*;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import static java.nio.charset.StandardCharsets.UTF_8;

/** Remote MCP accepts measured usage only. Seal before crossing the tenant/storage boundary. */
final class SimpleUsage {
    private SimpleUsage() {}
    private static final String IDENT = "^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$";
    private static final Pattern SENSITIVE = Pattern.compile(
        "ss[tum]_|sk-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|bearer|BEGIN.*KEY|://|\\.\\.|^[a-z]:/", Pattern.CASE_INSENSITIVE);
    private static final String AMOUNT = "^[0-9]{1,9}(\\.[0-9]{1,6})?$";
    private static final List<String> SOURCES = List.of("provider_response", "harness_event", "inference_server", "manual");
    private static final List<String> KINDS = List.of("estimated", "provider_reported");
    private static final List<String> REQUIRED = List.of("event_id", "occurred_at", "provider", "model", "integration",
        "usage_source", "input_tokens", "output_tokens");
    private static final List<String> COST = List.of("amount", "currency", "kind", "pricing_version");
    private static final Map<String,Object> FIELDS = fields();

    private static Map<String,Object> fields() {
        Map<String,Object> fields = new TreeMap<>();
        fields.put("version", Map.of("type","integer","enum",List.of(1)));
        fields.put("usage_status", Map.of("type","string","enum",List.of("reported")));
        fields.put("usage_source", Map.of("type","string","enum",SOURCES));
        fields.put("occurred_at", Map.of("type","string","format","date-time","description","Time of the request with timezone, up to six fractional digits."));
        for (String key : List.of("event_id","session_id","project_id"))
            fields.put(key, Map.of("type","string","format","uuid"));
        for (String key : List.of("model","integration","provider"))
            fields.put(key, Map.of("type","string","pattern",IDENT));
        for (String key : List.of("input_tokens","output_tokens","cache_read_tokens","cache_write_tokens"))
            fields.put(key, Map.of("type","integer","minimum",0,"maximum",1_000_000_000));
        fields.put("cost", Map.of("type","object","required",COST,"additionalProperties",false,"properties",Map.of(
            "amount",Map.of("type","string","pattern",AMOUNT),
            "currency",Map.of("type","string","pattern","^[A-Z]{3}$"),
            "kind",Map.of("type","string","enum",KINDS),
            "pricing_version",Map.of("anyOf",List.of(Map.of("type","string","pattern",IDENT),Map.of("type","null")),
                "description","Price list identifier. Null allowed only for provider-reported costs."))));
        return fields;
    }

    static List<Object> tools(boolean oauth) {
        return List.of(
            tool("surstor_check_connection", "Check SurStor connection", true, oauth,
                "Verify the SurStor upload connection without saving usage or reading any records.",
                Map.of("type","object","properties",Map.of(),"additionalProperties",false)),
            tool("surstor_report_usage", "Report measured usage", false, oauth,
                "Send one measured request to SurStor. Use a stable event UUID and time for retries. Include cache reads and writes in input_tokens. Never guess counts or include prompts, responses, paths or secrets. The server encrypts metadata before storage.",
                Map.of("type","object","required",REQUIRED,"properties",FIELDS,"additionalProperties",false)));
    }

    private static Map<String,Object> tool(String name, String title, boolean readOnly, boolean oauth,
            String description, Map<String,?> schema) {
        var tool = new LinkedHashMap<String,Object>();
        tool.put("name", name);
        tool.put("title", title);
        tool.put("description", description);
        tool.put("inputSchema", schema);
        tool.put("annotations", Map.of("readOnlyHint", readOnly, "openWorldHint", false, "destructiveHint", false));
        if (oauth) {
            var schemes = List.of(Map.of("type", "oauth2", "scopes", List.of("usage:write")));
            tool.put("securitySchemes", schemes);
            tool.put("_meta", Map.of("securitySchemes", schemes));
        }
        return tool;
    }

    static final class Invalid extends IllegalArgumentException {
        Invalid(String message) { super(message); }
    }

    private static void require(boolean ok, String message) {
        if (!ok) throw new Invalid(message);
    }

    static boolean identifier(Object value) {
        return value instanceof String s && s.matches(IDENT) && !SENSITIVE.matcher(s).find();
    }

    private static long count(Map<String,Object> event, String field) {
        Object value = event.getOrDefault(field, 0L);
        require((value instanceof Long || value instanceof Integer) && ((Number)value).longValue() >= 0
            && ((Number)value).longValue() <= 1_000_000_000L, field + " must be an integer from 0 to 1000000000.");
        return ((Number)value).longValue();
    }

    private static byte[] validate(Map<String,Object> event) {
        require(FIELDS.keySet().containsAll(event.keySet()), "Unsupported field. Submit only the usage fields in the tool schema.");
        for (String key : REQUIRED) require(event.containsKey(key), key + " is required.");
        require(countVersion(event.getOrDefault("version", 1L)), "version must be 1.");
        require("reported".equals(event.getOrDefault("usage_status", "reported")), "usage_status must be reported. Only send measured counts.");
        require(event.get("usage_source") instanceof String source && SOURCES.contains(source),
            "usage_source must be provider_response, harness_event, inference_server or manual.");
        for (String key : List.of("event_id","session_id","project_id")) {
            if (event.containsKey(key)) require(event.get(key) instanceof String s && s.matches("(?i)[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}"),
                key + " must be a UUID.");
        }
        for (String key : List.of("provider","integration","model"))
            require(identifier(event.get(key)), key + " must be a short identifier without secrets, paths or URLs.");
        String timeError = "occurred_at must be an ISO date-time with timezone, at most five minutes ahead.";
        require(event.get("occurred_at") instanceof String s && s.matches("\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d(?:\\.\\d{1,6})?(?:Z|[+-]\\d\\d:\\d\\d)"), timeError);
        try {
            OffsetDateTime time = OffsetDateTime.parse((String)event.get("occurred_at"));
            require(time.getYear() > 0 && !time.toInstant().isAfter(Instant.now().plusSeconds(300)), timeError);
        } catch (DateTimeException e) { throw new Invalid(timeError); }
        count(event, "output_tokens");
        require(count(event, "input_tokens") >= count(event, "cache_read_tokens") + count(event, "cache_write_tokens"),
            "input_tokens must include cache reads and writes.");
        var sorted = new TreeMap<>(event);
        sorted.put("version", 1);
        sorted.put("usage_status", "reported");
        if (event.containsKey("cost")) {
            require(event.get("cost") instanceof Map<?,?>, "Omit cost if unknown.");
            var c = (Map<?,?>) event.get("cost");
            require(c.size() == COST.size() && c.keySet().containsAll(COST), "cost requires amount, currency, kind and pricing_version only.");
            require(c.get("amount") instanceof String a && a.matches(AMOUNT), "cost.amount must be a nonnegative decimal string with up to six decimal places.");
            require(c.get("currency") instanceof String currency && currency.matches("[A-Z]{3}"), "cost.currency must have three uppercase letters.");
            require(c.get("kind") instanceof String kind && KINDS.contains(kind), "cost.kind must be estimated or provider_reported.");
            require(identifier(c.get("pricing_version")) || (c.get("pricing_version") == null && "provider_reported".equals(c.get("kind"))),
                "cost.pricing_version must identify the price list for estimated costs.");
            sorted.put("cost", new TreeMap<>(c));
        }
        byte[] raw = JSON.toString(sorted).getBytes(UTF_8);
        require(raw.length <= 16384, "Event exceeds 16 KiB.");
        return raw;
    }

    private static boolean countVersion(Object value) { return Long.valueOf(1).equals(value) || Integer.valueOf(1).equals(value); }

    private static String encode(byte[] bytes) {
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }

    private static byte[] hmac(byte[] key, byte[] data) throws GeneralSecurityException {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(key, "HmacSHA256"));
        return mac.doFinal(data);
    }

    // Match the connector's surstor-upload/1 X25519, HKDF-SHA256 and AES-GCM framing.
    static Map<String,Object> seal(Map<String,Object> event, String token, String vault) throws GeneralSecurityException {
        byte[] raw = validate(event);
        byte[] shared = null, prk = null, key = null;
        try {
            byte[] digest = hmac(token.getBytes(UTF_8), raw);
            digest[6] = (byte)((digest[6] & 15) | 64);
            digest[8] = (byte)((digest[8] & 63) | 128);
            ByteBuffer id = ByteBuffer.wrap(digest);
            String record = new UUID(id.getLong(), id.getLong()).toString();
            String tag = encode(MessageDigest.getInstance("SHA-256").digest((record + ":" + token).getBytes(UTF_8)));
            // The registry authenticates the entire credential, including the recipient.
            byte[] pub = Base64.getUrlDecoder().decode(token.substring(token.indexOf('.') + 1));
            var spki = ByteBuffer.allocate(44).put(HexFormat.of().parseHex("302a300506032b656e032100")).put(pub);
            var recipient = KeyFactory.getInstance("X25519").generatePublic(new X509EncodedKeySpec(spki.array()));
            KeyPair ephemeral = KeyPairGenerator.getInstance("X25519").generateKeyPair();
            var agreement = KeyAgreement.getInstance("X25519");
            agreement.init(ephemeral.getPrivate());
            agreement.doPhase(recipient, true);
            shared = agreement.generateSecret();
            byte[] encoded = ephemeral.getPublic().getEncoded();
            byte[] epk = Arrays.copyOfRange(encoded, encoded.length - 32, encoded.length);
            String aad = "surstor-upload/1|" + vault + "|" + record + "|" + tag + "|" + encode(epk);
            prk = hmac(vault.getBytes(UTF_8), shared);
            key = hmac(prk, (aad + "\001").getBytes(UTF_8));
            byte[] iv = AccountCrypto.random(12);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(key, "AES"), new GCMParameterSpec(128, iv));
            cipher.updateAAD(aad.getBytes(UTF_8));
            byte[] ciphertext = ByteBuffer.allocate(32 + raw.length + 16).put(epk).put(cipher.doFinal(raw)).array();
            var wire = Map.of("format","surstor-upload/1","vaultId",vault,"recordId",record,"sessionTag",tag,
                "iv",encode(iv),"ciphertext",encode(ciphertext));
            return Map.of("content",JSON.toString(wire),"contentType","text","sessionId",tag,"agentId","encrypted-client");
        } finally {
            Arrays.fill(raw, (byte)0);
            if (shared != null) Arrays.fill(shared, (byte)0);
            if (prk != null) Arrays.fill(prk, (byte)0);
            if (key != null) Arrays.fill(key, (byte)0);
        }
    }
}
