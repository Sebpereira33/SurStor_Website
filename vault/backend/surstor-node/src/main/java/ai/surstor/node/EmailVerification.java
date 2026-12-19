package ai.surstor.node;

import convex.core.util.JSON;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.Duration;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/** Short-lived inbox challenges. A restart invalidates pending codes, never account data. */
final class EmailVerification {
    interface Sender { void send(String email, String code, boolean linking) throws IOException, InterruptedException; }
    private record Pending(String challenge, String digest, long expires, int attempts) {}
    private record Grant(String email, long expires) {}
    private final Map<String, Pending> pending = new HashMap<>();
    private final Map<String, Grant> grants = new HashMap<>();
    private final SecureRandom random = new SecureRandom();
    private final byte[] secret = AccountCrypto.random(32);
    private final Sender sender;
    private final Clock clock;
    private static final long TTL = 600_000;

    EmailVerification(Sender sender, Clock clock) { this.sender = sender; this.clock = clock; }

    static String normalize(String raw) {
        if (raw == null || raw.length() > 254 || !raw.matches("[!-~]+")) throw new IllegalArgumentException();
        String email = raw.toLowerCase(Locale.ROOT);
        int at = email.indexOf('@');
        if (at < 1 || at > 64 || email.startsWith(".") || email.contains("..") || email.contains(".@")
                || !email.substring(0, at).matches("[a-z0-9.!#$%&'*+/=?^_\u0060{|}~-]+")) throw new IllegalArgumentException();
        String[] parts = email.substring(at + 1).split("\\.", -1);
        if (parts.length < 2) throw new IllegalArgumentException();
        for (String part : parts)
            if (!part.matches("[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")) throw new IllegalArgumentException();
        return email;
    }

    private void purge() {
        long now = clock.millis();
        pending.values().removeIf(p -> p.expires <= now);
        grants.values().removeIf(g -> g.expires <= now);
    }

    String issue(String email, String binding) throws IOException, InterruptedException {
        String key = binding + ":" + email;
        String challenge = AccountCrypto.token("ev_");
        String code = String.format(Locale.ROOT, "%06d", random.nextInt(1_000_000));
        Pending entry = new Pending(challenge, digest(challenge, code), clock.millis() + TTL, 5);
        synchronized (this) {
            purge();
            pending.put(key, entry);
        }
        try {
            sender.send(email, code, !binding.equals("signup"));
            return challenge;
        } catch (IOException | InterruptedException | RuntimeException failure) {
            synchronized (this) { pending.remove(key, entry); }
            throw failure;
        }
    }

    private String digest(String challenge, String code) {
        return AccountCrypto.csrfToken(secret, challenge + ":" + code);
    }

    synchronized boolean verify(String email, String binding, String challenge, String code) {
        purge();
        String key = binding + ":" + email;
        Pending entry = pending.get(key);
        if (entry == null || !AccountCrypto.equal(entry.challenge, challenge)) return false;
        pending.remove(key);
        if (code.matches("[0-9]{6}") && AccountCrypto.equal(entry.digest, digest(challenge, code))) return true;
        if (entry.attempts > 1)
            pending.put(key, new Pending(entry.challenge, entry.digest, entry.expires, entry.attempts - 1));
        return false;
    }

    synchronized String grant(String email) {
        purge();
        String ticket = AccountCrypto.token("signup_");
        grants.put(AccountCrypto.hashToken(ticket), new Grant(email, clock.millis() + TTL));
        return ticket;
    }

    synchronized boolean consume(String email, String ticket) {
        purge();
        Grant grant = grants.remove(AccountCrypto.hashToken(ticket));
        return grant != null && grant.email.equals(email);
    }

    static EmailVerification configured() {
        String key = System.getenv("RESEND_API_KEY");
        if (key == null || key.isBlank()) return null;
        String from = normalize(System.getenv().getOrDefault("SURSTOR_EMAIL_FROM", "noreply@surstor.net"));
        HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(4)).build();
        return new EmailVerification((recipient, code, linking) -> {
            String purpose = linking ? "link this email to your existing SurStor account" : "create your SurStor account";
            String body = JSON.toString(Map.of("from", "SurStor <" + from + ">", "to", List.of(recipient),
                "subject", "Verify your SurStor email",
                "text", "Enter " + code + " to " + purpose + ". This code expires in 10 minutes.\n\n"
                    + "Never share this code. If you did not request this, ignore this email."));
            HttpRequest request = HttpRequest.newBuilder(URI.create("https://api.resend.com/emails"))
                .header("Authorization", "Bearer " + key).header("Content-Type", "application/json")
                .header("User-Agent", "SurStor/1.0").timeout(Duration.ofSeconds(10))
                .POST(HttpRequest.BodyPublishers.ofString(body)).build();
            int status = client.send(request, HttpResponse.BodyHandlers.discarding()).statusCode();
            if (status < 200 || status >= 300) throw new IOException("Email delivery unavailable");
        }, Clock.systemUTC());
    }
}
