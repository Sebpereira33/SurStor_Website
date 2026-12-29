package ai.surstor.node;

import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.Base64;
import java.util.HexFormat;
import javax.crypto.Cipher;
import javax.crypto.Mac;
import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.PBEKeySpec;
import javax.crypto.spec.SecretKeySpec;

/** Small JCA-only primitives for the hosted account registry. Never logs secrets. */
final class AccountCrypto {
    static final int PASSWORD_ITERATIONS = 600_000;
    private static final byte[] MAGIC = "SURSTOR-ACCOUNTS\0\1".getBytes(StandardCharsets.US_ASCII);
    private static final SecureRandom RANDOM = new SecureRandom();
    private AccountCrypto() {}

    static byte[] random(int length) {
        byte[] result = new byte[length]; RANDOM.nextBytes(result); return result;
    }

    static String token(String prefix) {
        return prefix + Base64.getUrlEncoder().withoutPadding().encodeToString(random(32));
    }

    static String hashToken(String token) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                .digest(token.getBytes(StandardCharsets.UTF_8)));
        } catch (GeneralSecurityException e) { throw new IllegalStateException("SHA-256 unavailable", e); }
    }

    static byte[] passwordHash(String password, byte[] salt) {
        char[] characters = password.toCharArray();
        PBEKeySpec spec = new PBEKeySpec(characters, salt, PASSWORD_ITERATIONS, 256);
        try {
            return SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).getEncoded();
        } catch (GeneralSecurityException e) { throw new IllegalStateException("Password hashing unavailable", e); }
        finally { spec.clearPassword(); Arrays.fill(characters, '\0'); }
    }

    static boolean verifyPassword(String password, byte[] salt, byte[] expected) {
        byte[] actual = passwordHash(password, salt);
        try { return MessageDigest.isEqual(expected, actual); }
        finally { Arrays.fill(actual, (byte) 0); }
    }

    static boolean equal(String a, String b) {
        return a != null && b != null && MessageDigest.isEqual(
            a.getBytes(StandardCharsets.UTF_8), b.getBytes(StandardCharsets.UTF_8));
    }

    static String uploadDigest(byte[] masterKey, String token) {
        // Earlier deployments only recognize SHA-256(token). Rollback must fail closed.
        return HexFormat.of().formatHex(hmac(masterKey, "surstor/agent-credential/v1:" + token));
    }

    static String csrfToken(byte[] masterKey, String sessionToken) {
        byte[] derived = hmac(masterKey, "surstor/account-csrf-key/v1");
        try {
            return Base64.getUrlEncoder().withoutPadding().encodeToString(
                hmac(derived, "surstor/session-csrf/v1:" + sessionToken));
        } finally { Arrays.fill(derived, (byte) 0); }
    }

    static String oauthRefreshTag(byte[] masterKey, String payload) {
        return Base64.getUrlEncoder().withoutPadding().encodeToString(
            hmac(masterKey, "surstor/oauth-refresh/v1:" + payload));
    }

    static String nativeClientTag(byte[] masterKey, String resource, String nonce) {
        return Base64.getUrlEncoder().withoutPadding().encodeToString(
            hmac(masterKey, "surstor/kimi-registration/v1:" + resource + ":" + nonce));
    }

    private static byte[] hmac(byte[] key, String message) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(key, "HmacSHA256"));
            return mac.doFinal(message.getBytes(StandardCharsets.UTF_8));
        } catch (GeneralSecurityException e) { throw new IllegalStateException("HMAC unavailable", e); }
    }

    /** Versioned AEAD envelope: authenticated magic, fresh 96-bit nonce, ciphertext and 128-bit tag. */
    static byte[] encrypt(byte[] key, byte[] plaintext) throws GeneralSecurityException {
        if (key.length != 32) throw new GeneralSecurityException("A 32-byte master key is required");
        byte[] nonce = random(12);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(key, "AES"), new GCMParameterSpec(128, nonce));
        cipher.updateAAD(MAGIC);
        byte[] encrypted = cipher.doFinal(plaintext);
        return ByteBuffer.allocate(MAGIC.length + nonce.length + encrypted.length)
            .put(MAGIC).put(nonce).put(encrypted).array();
    }

    static byte[] decrypt(byte[] key, byte[] envelope) throws GeneralSecurityException {
        if (key.length != 32 || envelope.length < MAGIC.length + 12 + 16)
            throw new GeneralSecurityException("Invalid encrypted account envelope");
        ByteBuffer input = ByteBuffer.wrap(envelope);
        byte[] magic = new byte[MAGIC.length]; input.get(magic);
        if (!MessageDigest.isEqual(MAGIC, magic))
            throw new GeneralSecurityException("Unsupported encrypted account envelope");
        byte[] nonce = new byte[12]; input.get(nonce);
        byte[] encrypted = new byte[input.remaining()]; input.get(encrypted);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, new SecretKeySpec(key, "AES"), new GCMParameterSpec(128, nonce));
        cipher.updateAAD(MAGIC);
        return cipher.doFinal(encrypted);
    }
}
