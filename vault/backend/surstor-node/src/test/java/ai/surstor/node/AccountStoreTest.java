package ai.surstor.node;

import static org.junit.jupiter.api.Assertions.*;
import convex.core.util.JSON;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.Arrays;
import java.util.Base64;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class AccountStoreTest {
    @TempDir Path dir;
    private record Client(AccountStore.Session session, String proof, String recoveryProof, String envelope) {}
    private Path key() throws IOException {
        Path key = dir.resolve("master.key");
        if (!Files.exists(key)) Files.write(key, AccountCrypto.random(32));
        return key;
    }
    private AccountStore store() throws IOException { return new AccountStore(dir.resolve("data"), key()); }
    private static String binary(int size) { return Base64.getUrlEncoder().withoutPadding().encodeToString(AccountCrypto.random(size)); }
    private static String envelope() { return envelope(UUID.randomUUID().toString(), binary(12), binary(48)); }
    private static String envelope(String vaultId, String recoveryIv, String recoveryCipher) {
        return "{\"version\":1,\"vaultId\":\"" + vaultId + "\",\"kdf\":{\"name\":\"PBKDF2-SHA256\",\"iterations\":600000,\"salt\":\"" + binary(32)
            + "\"},\"password\":{\"iv\":\"" + binary(12) + "\",\"ciphertext\":\"" + binary(48)
            + "\"},\"recovery\":{\"iv\":\"" + recoveryIv + "\",\"ciphertext\":\"" + recoveryCipher + "\"}}";
    }
    private static String rewrap(String existing) {
        Map<?, ?> envelope = (Map<?, ?>) JSON.jvm(existing); Map<?, ?> recovery = (Map<?, ?>) envelope.get("recovery");
        return envelope((String) envelope.get("vaultId"), (String) recovery.get("iv"), (String) recovery.get("ciphertext"));
    }
    private static Client register(AccountStore store, String name) throws IOException {
        String proof = binary(32), recovery = binary(32), envelope = envelope();
        return new Client(store.register(name, proof, recovery, envelope), proof, recovery, envelope);
    }

    @Test void openRegistrationCreatesOrdinaryUsersAndIndependentDurableStorageKeys() throws Exception {
        Client alice; byte[] aliceKey, aliceSeed;
        try (AccountStore store = store()) {
            var first = register(store, "FirstUser");
            assertEquals("user", first.session.user().role()); assertEquals("firstuser", first.session.user().username());
            alice = register(store, "alice");
            assertThrows(IllegalArgumentException.class, () -> register(store, "ALICE"));
            var material = store.material(alice.session.user().id());
            aliceKey = material.key(); aliceSeed = material.seed();
            assertFalse(Arrays.equals(aliceKey, aliceSeed));
            assertFalse(Arrays.equals(aliceKey, store.material(first.session.user().id()).key()));
            material.key()[0] ^= 1; assertArrayEquals(aliceKey, store.material(alice.session.user().id()).key());
            assertThrows(IllegalArgumentException.class, () -> store.material("nonexistent"));
            assertEquals(alice.envelope, store.envelope(alice.session.user()));
            assertThrows(SecurityException.class, () -> store.login("firstuser", alice.proof));
        }
        byte[] encrypted = Files.readAllBytes(dir.resolve("data/accounts.enc"));
        String disk = new String(encrypted, StandardCharsets.ISO_8859_1);
        for (String sensitive : new String[] {"alice", alice.proof, alice.recoveryProof, alice.envelope, alice.session.token()})
            assertFalse(disk.contains(sensitive));
        assertFalse(contains(encrypted, aliceKey)); assertFalse(contains(encrypted, aliceSeed));
        try (AccountStore store = store()) {
            assertArrayEquals(aliceKey, store.material(alice.session.user().id()).key());
            assertArrayEquals(aliceSeed, store.material(alice.session.user().id()).seed());
            assertEquals(alice.session.user(), store.authenticate(alice.session.token()).user());
            assertEquals(alice.session.csrfToken(), store.authenticate(alice.session.token()).csrfToken());
            assertEquals(alice.session.user(), store.login("ALICE", alice.proof).user());
            assertEquals(alice.envelope, store.envelope(alice.session.user()));
        }
    }

    @Test void challengeContainsOnlyPublicParametersAndUnknownsStayStable() throws Exception {
        String dummy;
        try (AccountStore store = store()) {
            var alice = register(store, "alice"); String challenge = store.challenge("alice");
            Map<?, ?> fields = (Map<?, ?>) JSON.jvm(challenge);
            assertEquals(java.util.Set.of("version", "vaultId", "kdf"), fields.keySet());
            assertEquals(((Map<?, ?>) JSON.jvm(alice.envelope)).get("vaultId"), fields.get("vaultId"));
            assertFalse(challenge.contains("ciphertext")); assertFalse(challenge.contains("recovery"));
            dummy = store.challenge("missing"); assertEquals(dummy, store.challenge("MISSING"));
            assertNotEquals(dummy, store.challenge("another-missing"));
            assertEquals(fields.keySet(), ((Map<?, ?>) JSON.jvm(dummy)).keySet());
            assertThrows(SecurityException.class, () -> store.login("missing", alice.proof));
            assertThrows(SecurityException.class, () -> store.recoveryEnvelope("missing", alice.recoveryProof));
        }
        try (AccountStore store = store()) { assertEquals(dummy, store.challenge("missing")); }
    }

    @Test void cookieCsrfLogoutPasswordChangeAndApiCredentialBoundaries() throws Exception {
        try (AccountStore store = store()) {
            var bob = register(store, "bob"); var alice = register(store, "alice");
            var user = alice.session.user(); var auth = store.authenticate(alice.session.token());
            store.requireCsrf(auth, alice.session.csrfToken());
            assertThrows(SecurityException.class, () -> store.requireCsrf(auth, bob.session.csrfToken()));
            assertThrows(SecurityException.class, () -> store.requireCsrf(auth, null));
            var token = store.createApiToken(user, "My test client");
            var oauthAccess = store.createApiToken(user, "ChatGPT OAuth", true, binary(32), UsageOAuth.ACCESS_TTL);
            var oauth = store.createOAuthGrant(oauthAccess.secret(), "chatgpt", "https://surstor.example/vault/api/usage-mcp");
            assertNull(store.authenticate(token.secret())); assertNull(store.authenticateApiToken(alice.session.token()));
            assertEquals(user, store.authenticateApiToken(token.secret()).user());
            assertThrows(SecurityException.class, () -> store.requireCsrf(store.authenticateApiToken(token.secret()), alice.session.csrfToken()));
            store.revokeApiToken(bob.session.user(), token.info().id()); assertNotNull(store.authenticateApiToken(token.secret()));
            String grantId = store.listApiTokens(user).stream().filter(t -> t.name().equals("ChatGPT OAuth")).findFirst().orElseThrow().id();
            store.revokeApiToken(bob.session.user(), grantId);
            assertNotNull(store.authenticateApiToken(oauth.accessToken()));
            assertTrue(store.listApiTokens(bob.session.user()).isEmpty()); assertEquals(2, store.listApiTokens(user).size());
            var storage = store.material(user.id()); var secondSession = store.login("alice", alice.proof);
            String nextProof = binary(32), updated = rewrap(alice.envelope);
            assertThrows(SecurityException.class, () -> store.changePassword(user, binary(32), nextProof, updated));
            assertThrows(IllegalArgumentException.class, () -> store.changePassword(user, alice.proof, nextProof, envelope()));
            assertThrows(IllegalArgumentException.class, () -> store.changePassword(user, alice.proof, nextProof, alice.envelope));
            store.changePassword(user, alice.proof, nextProof, updated); assertEquals(updated, store.envelope(user));
            assertNull(store.authenticate(alice.session.token())); assertNull(store.authenticate(secondSession.token()));
            assertNull(store.authenticateApiToken(token.secret()));
            assertNull(store.authenticateApiToken(oauth.accessToken()));
            assertNull(store.refreshOAuthGrant(oauth.refreshToken(), "chatgpt", "https://surstor.example/vault/api/usage-mcp"));
            assertThrows(SecurityException.class, () -> store.requireCsrf(auth, alice.session.csrfToken()));
            assertThrows(SecurityException.class, () -> store.login("alice", alice.proof));
            var renewed = store.login("alice", nextProof);
            assertArrayEquals(storage.key(), store.material(user.id()).key()); assertArrayEquals(storage.seed(), store.material(user.id()).seed());
            assertEquals(updated, store.recoveryEnvelope("alice", alice.recoveryProof));
            store.logout(renewed.token()); assertNull(store.authenticate(renewed.token()));
            assertNotNull(store.authenticate(bob.session.token())); store.logout(renewed.token());
        }
    }

    @Test void recoveryNeedsClientProofPreservesWrapperAndRevokesOldCredentials() throws Exception {
        Client alice; String nextProof = binary(32), updated; AccountStore.Session recovered;
        try (AccountStore store = store()) {
            alice = register(store, "alice"); var material = store.material(alice.session.user().id());
            var api = store.createApiToken(alice.session.user(), "Before recovery");
            var oauthAccess = store.createApiToken(alice.session.user(), "ChatGPT OAuth", true, binary(32), UsageOAuth.ACCESS_TTL);
            var oauth = store.createOAuthGrant(oauthAccess.secret(), "chatgpt", "https://surstor.example/vault/api/usage-mcp");
            assertThrows(SecurityException.class, () -> store.recoveryEnvelope("alice", alice.proof));
            assertEquals(alice.envelope, store.recoveryEnvelope("alice", alice.recoveryProof)); updated = rewrap(alice.envelope);
            assertThrows(SecurityException.class, () -> store.recover("alice", binary(32), nextProof, updated));
            assertThrows(IllegalArgumentException.class, () -> store.recover("alice", alice.recoveryProof, nextProof, envelope()));
            recovered = store.recover("alice", alice.recoveryProof, nextProof, updated);
            assertNull(store.authenticate(alice.session.token())); assertNull(store.authenticateApiToken(api.secret()));
            assertNull(store.authenticateApiToken(oauth.accessToken()));
            assertNull(store.refreshOAuthGrant(oauth.refreshToken(), "chatgpt", "https://surstor.example/vault/api/usage-mcp"));
            assertEquals(alice.session.user(), store.authenticate(recovered.token()).user());
            assertArrayEquals(material.key(), store.material(alice.session.user().id()).key());
            assertArrayEquals(material.seed(), store.material(alice.session.user().id()).seed());
        }
        try (AccountStore store = store()) {
            assertEquals(updated, store.recoveryEnvelope("alice", alice.recoveryProof));
            assertThrows(SecurityException.class, () -> store.login("alice", alice.proof));
            assertEquals(alice.session.user(), store.login("alice", nextProof).user());
            assertNotNull(store.authenticate(recovered.token()));
        }
    }

    @Test void strictProofAndEnvelopeValidationRejectsPlaintextAndIdentityReplacement() throws Exception {
        try (AccountStore store = store()) {
            String proof = binary(32), recovery = binary(32), envelope = envelope();
            assertThrows(IllegalArgumentException.class, () -> store.register("alice", "my plaintext password", recovery, envelope));
            assertThrows(IllegalArgumentException.class, () -> store.register("alice", proof, "raw recovery phrase", envelope));
            assertThrows(IllegalArgumentException.class, () -> store.register("alice", proof + "=", recovery, envelope));
            for (String broken : new String[] {"{}", envelope.replace("600000", "1"), envelope.replace("PBKDF2-SHA256", "other"),
                    envelope.replace("\"version\":1", "\"version\":2"), envelope.substring(0, envelope.length() - 1) + ",\"rawKey\":\"forbidden\"}"})
                assertThrows(IllegalArgumentException.class, () -> store.register("alice", proof, recovery, broken));
            assertNotNull(store.register("alice", proof, recovery, envelope));
        }
    }

    @Test void expiryCapacityAndSessionEvictionAreEnforcedAcrossRestart() throws Exception {
        MutableClock clock = new MutableClock(); String cookie, api;
        try (AccountStore store = new AccountStore(dir.resolve("data"), key(), 2, clock)) {
            var alice = register(store, "alice"); cookie = alice.session.token(); api = store.createApiToken(alice.session.user(), "Expiry").secret();
            register(store, "bob"); assertThrows(IllegalArgumentException.class, () -> register(store, "carol"));
            for (int i = 0; i < 5; i++) { clock.advance(1); store.login("alice", alice.proof); }
            assertNull(store.authenticate(cookie)); cookie = store.login("alice", alice.proof).token();
            clock.advance(AccountStore.SESSION_TTL); assertNull(store.authenticate(cookie)); assertNotNull(store.authenticateApiToken(api));
        }
        try (AccountStore store = new AccountStore(dir.resolve("data"), key(), 2, clock)) {
            assertNull(store.authenticate(cookie)); assertNotNull(store.authenticateApiToken(api));
            clock.advance(AccountStore.API_TOKEN_TTL); assertNull(store.authenticateApiToken(api));
        }
    }

    @Test void wrongKeyCorruptionAndSecondWriterFailClosedWithoutOverwriting() throws Exception {
        Client alice;
        try (AccountStore store = store()) { alice = register(store, "alice"); assertThrows(IOException.class, this::store); }
        Path database = dir.resolve("data/accounts.enc"); byte[] before = Files.readAllBytes(database);
        Path wrong = dir.resolve("wrong.key"); Files.write(wrong, AccountCrypto.random(32));
        assertThrows(AccountStore.EncryptionException.class, () -> new AccountStore(dir.resolve("data"), wrong));
        assertArrayEquals(before, Files.readAllBytes(database));
        byte[] damaged = before.clone(); damaged[damaged.length - 1] ^= 1; Files.write(database, damaged);
        assertThrows(AccountStore.EncryptionException.class, this::store); assertArrayEquals(damaged, Files.readAllBytes(database));
        Files.write(database, before);
        try (AccountStore recovered = store()) { assertNotNull(recovered.login("alice", alice.proof)); }
    }

    @Test void missingRegistryNeverBootstrapsOverVaultsOrIncompleteWrites() throws Exception {
        Path key = key(); Path data = dir.resolve("data"); Files.createDirectories(data.resolve("vaults/old-tenant"));
        assertThrows(AccountStore.EncryptionException.class, () -> new AccountStore(data, key)); assertFalse(Files.exists(data.resolve("accounts.enc")));
        Path other = dir.resolve("other"); Files.createDirectories(other); Files.writeString(other.resolve(".accounts-interrupted.tmp"), "incomplete");
        assertThrows(AccountStore.EncryptionException.class, () -> new AccountStore(other, key)); assertFalse(Files.exists(other.resolve("accounts.enc")));
        Path nested = dir.resolve("nested"); Files.createDirectories(nested); Files.write(nested.resolve("key"), AccountCrypto.random(32));
        assertThrows(IOException.class, () -> new AccountStore(nested, nested.resolve("key")));
    }

    @Test void restoreRetainsStorageIdentityAndOnlyOpaqueClientWrappers() throws Exception {
        Client alice; AccountStore.VaultMaterial material;
        try (AccountStore store = store()) { alice = register(store, "alice"); material = store.material(alice.session.user().id()); }
        Path restored = dir.resolve("restored"); Files.createDirectories(restored);
        Files.copy(dir.resolve("data/accounts.enc"), restored.resolve("accounts.enc"));
        try (AccountStore copy = new AccountStore(restored, key())) {
            assertEquals(alice.session.user(), copy.login("alice", alice.proof).user());
            assertArrayEquals(material.key(), copy.material(alice.session.user().id()).key());
            assertArrayEquals(material.seed(), copy.material(alice.session.user().id()).seed());
            assertEquals(alice.envelope, copy.envelope(alice.session.user()));
        }
    }

    @Test void vaultAllocationFenceSurvivesRestartPasswordChangeAndRecovery() throws Exception {
        Client alice;
        try (AccountStore store = store()) {
            alice = register(store, "alice");
            assertTrue(store.reserveVault(alice.session.user().id()));
            assertFalse(store.reserveVault(alice.session.user().id()));
            String updated = rewrap(alice.envelope);
            store.changePassword(alice.session.user(), alice.proof, binary(32), updated);
            assertFalse(store.reserveVault(alice.session.user().id()));
            store.recover("alice", alice.recoveryProof, binary(32), rewrap(updated));
            assertFalse(store.reserveVault(alice.session.user().id()));
        }
        try (AccountStore store = store()) {
            assertFalse(store.reserveVault(alice.session.user().id()));
            var bob = register(store, "bob"); assertTrue(store.reserveVault(bob.session.user().id()));
            assertThrows(IllegalArgumentException.class, () -> store.reserveVault(UUID.randomUUID().toString()));
        }
    }

    private static boolean contains(byte[] value, byte[] part) {
        outer: for (int i = 0; i <= value.length - part.length; i++) {
            for (int j = 0; j < part.length; j++) if (value[i + j] != part[j]) continue outer;
            return true;
        }
        return false;
    }
    private static final class MutableClock extends Clock {
        long time = Instant.parse("2026-10-13T12:00:00Z").toEpochMilli();
        void advance(long millis) { time += millis; }
        @Override public ZoneId getZone() { return ZoneOffset.UTC; }
        @Override public Clock withZone(ZoneId zone) { return this; }
        @Override public Instant instant() { return Instant.ofEpochMilli(time); }
        @Override public long millis() { return time; }
    }
}
