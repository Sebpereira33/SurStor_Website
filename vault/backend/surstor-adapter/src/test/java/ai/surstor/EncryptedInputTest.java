package ai.surstor;

import static org.junit.jupiter.api.Assertions.*;
import convex.core.data.*;
import convex.core.data.prim.CVMBool;
import convex.core.lang.RT;
import convex.core.util.JSON;
import covia.venue.Engine;
import covia.venue.RequestContext;
import java.util.Base64;
import java.util.UUID;
import java.util.concurrent.ExecutionException;
import org.junit.jupiter.api.Test;

class EncryptedInputTest {
    private static final String SESSION = Base64.getUrlEncoder().withoutPadding().encodeToString(new byte[32]);
    private static final String IV = Base64.getUrlEncoder().withoutPadding().encodeToString(new byte[12]);
    private static AMap<AString, ACell> input(String ciphertext) {
        AMap<AString, ACell> wire = Maps.of("format", "surstor-e2e/1", "vaultId", UUID.randomUUID().toString(),
            "recordId", UUID.randomUUID().toString(), "sessionTag", SESSION, "iv", IV, "ciphertext", ciphertext);
        return Maps.of("content", JSON.toString(wire), "contentType", "text", "sessionId", SESSION, "agentId", "encrypted-client");
    }
    private static AMap<AString, ACell> operation(String name) { return Maps.of("operation", Maps.of("adapter", "surstor:" + name)); }
    private static RequestContext user(Engine engine) { return RequestContext.of(Strings.create(engine.getDIDString() + ":public")); }
    private static Engine engine(boolean encrypted) {
        Engine engine = Engine.createTemp(Maps.of("adapters", Maps.of("surstor", Maps.of(
            "encrypted-input-only", CVMBool.create(encrypted), "search-enabled", "false"))));
        engine.registerAdapter(new SurStorAdapter()); return engine;
    }

    @Test void credentialLookingCiphertextIsPreservedOnlyInConfiguredEncryptedMode() throws Exception {
        // Valid unpadded base64url that also deliberately matches the legacy API-key detector.
        AMap<AString, ACell> input = input("sk-" + "A".repeat(61));
        assertThrows(PrivacyFilter.Blocked.class, () -> PrivacyFilter.requireClean(input, PrivacyFilter.load(null)));
        EncryptedInput.requireCiphertext(input);
        Engine plain = engine(false);
        try {
            var failure = assertThrows(ExecutionException.class,
                () -> plain.getAdapter("surstor").invokeFuture(user(plain), operation("store"), input).get());
            assertInstanceOf(PrivacyFilter.Blocked.class, failure.getCause());
        } finally { plain.close(); }
        Engine encrypted = engine(true);
        try {
            var adapter = encrypted.getAdapter("surstor");
            ACell saved = adapter.invokeFuture(user(encrypted), operation("store"), input).get();
            ACell id = RT.getIn(saved, Strings.create("id")); assertNotNull(id);
            ACell restored = adapter.invokeFuture(user(encrypted), operation("retrieve"), Maps.of("id", id)).get();
            assertEquals(input.get(Strings.create("content")), RT.getIn(restored, Strings.create("content")));
            ACell verified = adapter.invokeFuture(user(encrypted), operation("verify"), Maps.of("id", id, "deep", true)).get();
            assertEquals(CVMBool.TRUE, RT.getIn(verified, Strings.create("valid")));
            var cell = Evidence.resolveCell2(encrypted, user(encrypted), id.toString());
            assertEquals("validated-client-ciphertext", RT.getIn(cell, Strings.create("privacy"), Strings.create("result")).toString());
        } finally { encrypted.close(); }
    }

    @Test void encryptedModeRejectsPlaintextExtraMetadataAndCallerControlledBypass() throws Exception {
        AMap<AString, ACell> valid = input("A".repeat(64));
        Engine encrypted = engine(true);
        try {
            for (AMap<AString, ACell> invalid : java.util.List.of(
                    valid.assoc(Strings.create("content"), Strings.create("ordinary plaintext")),
                    valid.assoc(Strings.create("sessionId"), Strings.create("plaintext session name")),
                    valid.assoc(Strings.create("agentId"), Strings.create("private agent name")),
                    valid.assoc(Strings.create("modelVersion"), Strings.create("private model")),
                    valid.assoc(Strings.create("encrypted-input-only"), CVMBool.FALSE))) {
                assertThrows(IllegalArgumentException.class, () -> EncryptedInput.requireCiphertext(invalid));
                assertThrows(ExecutionException.class, () -> encrypted.getAdapter("surstor")
                    .invokeFuture(user(encrypted), operation("store"), invalid).get());
            }
        } finally { encrypted.close(); }
        Engine plain = engine(false);
        try {
            var malicious = input("sk-" + "A".repeat(61)).assoc(Strings.create("encrypted-input-only"), CVMBool.TRUE);
            assertThrows(ExecutionException.class, () -> plain.getAdapter("surstor")
                .invokeFuture(user(plain), operation("store"), malicious).get());
        } finally { plain.close(); }
    }
}
