package ai.surstor;

import convex.core.data.ACell;
import convex.core.data.AMap;
import convex.core.data.AString;
import convex.core.data.Strings;
import java.util.Base64;
import java.util.Set;
import java.util.UUID;

/**
 * Strict framing check for operator-configured ciphertext-only venues. The node
 * cannot authenticate ciphertext without the user's key; the browser does that.
 * Framing prevents plaintext fields entering a venue that promises encrypted input.
 */
public final class EncryptedInput {
    private EncryptedInput() {}

    public static void requireCiphertext(ACell input) {
        try {
            AMap<?, ?> args = object(input, "content", "contentType", "sessionId", "agentId");
            if (!"text".equals(string(args, "contentType")) || !"encrypted-client".equals(string(args, "agentId")))
                throw new IllegalArgumentException();
            AMap<?, ?> wire = object(PrivacyFilter.parse(string(args, "content")),
                "format", "vaultId", "recordId", "sessionTag", "iv", "ciphertext");
            if (!Set.of("surstor-e2e/1", "surstor-upload/1").contains(string(wire, "format"))) throw new IllegalArgumentException();
            uuid(string(wire, "vaultId")); uuid(string(wire, "recordId"));
            String session = string(wire, "sessionTag"); binary(session, 32, 32);
            if (!session.equals(string(args, "sessionId"))) throw new IllegalArgumentException();
            binary(string(wire, "iv"), 12, 12);
            binary(string(wire, "ciphertext"), 17, 65_552);
        } catch (Exception e) {
            // Keep untrusted input and parser diagnostics out of errors and logs.
            throw new IllegalArgumentException("This vault accepts only validated encrypted ciphertext envelopes");
        }
    }

    private static AMap<?, ?> object(ACell value, String... fields) {
        if (!(value instanceof AMap<?, ?> map) || map.count() != fields.length) throw new IllegalArgumentException();
        Set<String> allowed = Set.of(fields);
        for (ACell key : map.keySet()) if (!(key instanceof AString) || !allowed.contains(key.toString())) throw new IllegalArgumentException();
        return map;
    }
    private static String string(AMap<?, ?> value, String key) {
        ACell cell = value.get(Strings.create(key));
        if (!(cell instanceof AString)) throw new IllegalArgumentException();
        return cell.toString();
    }
    private static void uuid(String value) {
        if (!UUID.fromString(value).toString().equals(value)) throw new IllegalArgumentException();
    }
    private static void binary(String value, int minimum, int maximum) {
        if (value.length() > (maximum * 4L + 2) / 3 || !value.matches("[A-Za-z0-9_-]+")) throw new IllegalArgumentException();
        byte[] bytes = Base64.getUrlDecoder().decode(value);
        if (bytes.length < minimum || bytes.length > maximum
                || !Base64.getUrlEncoder().withoutPadding().encodeToString(bytes).equals(value)) throw new IllegalArgumentException();
    }
}
