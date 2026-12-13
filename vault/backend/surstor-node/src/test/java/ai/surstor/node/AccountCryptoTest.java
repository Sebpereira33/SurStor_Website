package ai.surstor.node;

import static org.junit.jupiter.api.Assertions.*;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.Arrays;
import org.junit.jupiter.api.Test;

class AccountCryptoTest {
    @Test void authenticatedEncryptionRejectsWrongKeysAndEveryEnvelopeSection() throws Exception {
        byte[] key = AccountCrypto.random(32);
        byte[] plain = "synthetic private account registry".getBytes(StandardCharsets.UTF_8);
        byte[] first = AccountCrypto.encrypt(key, plain), second = AccountCrypto.encrypt(key, plain);
        assertFalse(Arrays.equals(first, second));
        assertArrayEquals(plain, AccountCrypto.decrypt(key, first));
        assertThrows(GeneralSecurityException.class, () -> AccountCrypto.decrypt(AccountCrypto.random(32), first));
        for (int offset : new int[] {0, 18, first.length - 17, first.length - 1}) {
            byte[] damaged = first.clone(); damaged[offset] ^= 1;
            assertThrows(GeneralSecurityException.class, () -> AccountCrypto.decrypt(key, damaged));
        }
        assertThrows(GeneralSecurityException.class, () -> AccountCrypto.decrypt(key, Arrays.copyOf(first, 10)));
    }

    @Test void passwordSaltsAndCsrfDomainsAreIndependent() {
        byte[] salt = AccountCrypto.random(16);
        byte[] first = AccountCrypto.passwordHash("synthetic password", salt);
        assertTrue(AccountCrypto.verifyPassword("synthetic password", salt, first));
        assertFalse(AccountCrypto.verifyPassword("other password", salt, first));
        assertFalse(Arrays.equals(first, AccountCrypto.passwordHash("synthetic password", AccountCrypto.random(16))));
        byte[] master = AccountCrypto.random(32);
        String token = AccountCrypto.token("sss_");
        assertEquals(AccountCrypto.csrfToken(master, token), AccountCrypto.csrfToken(master, token));
        assertNotEquals(AccountCrypto.csrfToken(master, token), AccountCrypto.csrfToken(master, token + "x"));
        assertNotEquals(AccountCrypto.csrfToken(master, token), AccountCrypto.csrfToken(AccountCrypto.random(32), token));
        assertNotEquals(AccountCrypto.hashToken(token), AccountCrypto.csrfToken(master, token));
    }
}
