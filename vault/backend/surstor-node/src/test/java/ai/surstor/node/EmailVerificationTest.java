package ai.surstor.node;

import static org.junit.jupiter.api.Assertions.*;
import java.io.IOException;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.List;
import org.junit.jupiter.api.Test;

class EmailVerificationTest {
    private static final String EMAIL = "person@example.com";
    private static final class TestClock extends Clock {
        long now;
        public Instant instant() { return Instant.ofEpochMilli(now); }
        public ZoneId getZone() { return ZoneOffset.UTC; }
        public Clock withZone(ZoneId zone) { throw new UnsupportedOperationException(); }
    }
    private final TestClock clock = new TestClock();
    private String delivered;
    private final EmailVerification mail = new EmailVerification((email, code, link) -> delivered = code, clock);

    @Test void addressesAreNormalizedAndSingleRecipientOnly() {
        assertEquals("p+tag@example.com", EmailVerification.normalize("P+tag@EXAMPLE.COM"));
        for (String raw : List.of("p@", "a@b@c.com", ".p@example.com", "p@-foo.com", "a..b@test.io",
                "person@example.com,other@example.com", "person@example.com\nBcc:other@example.com"))
            assertThrows(IllegalArgumentException.class, () -> EmailVerification.normalize(raw));
    }

    @Test void challengesBindAddressPurposeSessionAndLatestDelivery() throws Exception {
        String old = mail.issue(EMAIL, "link:1:2");
        String previous = delivered;
        String challenge = mail.issue(EMAIL, "link:1:2");
        assertTrue(delivered.matches("[0-9]{6}"));
        assertFalse(mail.verify(EMAIL, "link:1:2", old, previous));
        assertFalse(mail.verify(EMAIL, "signup", challenge, delivered));
        assertFalse(mail.verify(EMAIL, "link:1:3", challenge, delivered));
        assertFalse(mail.verify("other@test.com", "link:1:2", challenge, delivered));
        assertTrue(mail.verify(EMAIL, "link:1:2", challenge, delivered));
        assertFalse(mail.verify(EMAIL, "link:1:2", challenge, delivered));
    }

    @Test void fiveFailuresOrTenMinutesInvalidateCode() throws Exception {
        String challenge = mail.issue(EMAIL, "signup");
        String wrong = delivered.equals("111111") ? "222222" : "111111";
        for (int i = 0; i < 5; i++) assertFalse(mail.verify(EMAIL, "signup", challenge, wrong));
        assertFalse(mail.verify(EMAIL, "signup", challenge, delivered));
        challenge = mail.issue(EMAIL, "signup");
        clock.now += 600_000;
        assertFalse(mail.verify(EMAIL, "signup", challenge, delivered));
    }

    @Test void ticketsAreSingleUseShortLivedAndBoundToAddress() {
        String ticket = mail.grant(EMAIL);
        assertTrue(mail.consume(EMAIL, ticket));
        assertFalse(mail.consume(EMAIL, ticket));
        assertFalse(mail.consume("other@test.com", mail.grant(EMAIL)));
        ticket = mail.grant(EMAIL);
        clock.now += 600_000;
        assertFalse(mail.consume(EMAIL, ticket));
    }

    @Test void deliveryFailureDoesNotReturnAChallenge() {
        EmailVerification broken = new EmailVerification((email, code, link) -> { throw new IOException(); }, clock);
        assertThrows(IOException.class, () -> broken.issue(EMAIL, "signup"));
    }
}
