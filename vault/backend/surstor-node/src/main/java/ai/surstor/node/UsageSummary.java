package ai.surstor.node;

import convex.core.util.JSON;
import java.io.*;
import java.math.BigDecimal;
import java.time.*;
import java.util.*;

/** A separate operator projection. Never copy the encrypted record or its free-form metadata. */
record UsageSummary(String eventId, String row) {
    private static final List<String> COUNTS = List.of("input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens");
    private static final Set<String> ALLOWED = Set.of("event_id", "occurred_at", "provider", "model", "integration",
        "usage_status", "input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens", "cost");

    static UsageSummary from(Map<String,Object> event, boolean simple) {
        if (!simple && !ALLOWED.containsAll(event.keySet())) throw new IllegalArgumentException();
        if (!(event.get("event_id") instanceof String id) || !UUID.fromString(id).toString().equalsIgnoreCase(id))
            throw new IllegalArgumentException();
        var row = new TreeMap<String,Object>();
        if (!(event.get("occurred_at") instanceof String time)) throw new IllegalArgumentException();
        try {
            Instant at = OffsetDateTime.parse(time).toInstant();
            LocalDate day = at.atOffset(ZoneOffset.UTC).toLocalDate();
            if (day.getYear() < 1 || at.isAfter(Instant.now().plusSeconds(300))) throw new IllegalArgumentException();
            row.put("occurred_at", day + "T00:00:00Z");
        } catch (DateTimeException e) { throw new IllegalArgumentException(); }
        for (String field : List.of("provider", "model", "integration")) {
            if (!SimpleUsage.identifier(event.get(field))) throw new IllegalArgumentException();
            row.put(field, event.get(field));
        }
        if (!(event.getOrDefault("usage_status", "reported") instanceof String status)
                || !Set.of("reported", "estimated", "incomplete", "unknown").contains(status)) throw new IllegalArgumentException();
        row.put("usage_status", status);
        for (String field : COUNTS) {
            Object n = event.get(field);
            if (n != null && (!(n instanceof Integer || n instanceof Long) || ((Number)n).longValue() < 0
                    || ((Number)n).longValue() > 1_000_000_000L || status.equals("unknown"))) throw new IllegalArgumentException();
            row.put(field, n);
        }
        if (status.equals("reported") && (row.get("input_tokens") == null || row.get("output_tokens") == null))
            throw new IllegalArgumentException();
        if (row.get("input_tokens") instanceof Number input &&
                count(row.get("cache_read_tokens")) + count(row.get("cache_write_tokens")) > input.longValue())
            throw new IllegalArgumentException();
        row.put("cost", null);
        if (event.get("cost") != null) {
            if (!(event.get("cost") instanceof Map<?,?> c)
                    || (!simple && !c.keySet().equals(Set.of("amount", "currency", "kind")))
                    || !(c.get("amount") instanceof String amount) || !amount.matches("[0-9]{1,9}([.][0-9]{1,6})?")
                    || !(c.get("currency") instanceof String currency) || !currency.matches("[A-Z]{3}")
                    || !(c.get("kind") instanceof String kind) || !Set.of("estimated", "provider_reported").contains(kind))
                throw new IllegalArgumentException();
            row.put("cost", new TreeMap<>(Map.of("amount", new BigDecimal(amount).setScale(6).toPlainString(),
                "currency", currency, "kind", kind)));
        }
        return new UsageSummary(id.toLowerCase(Locale.ROOT), JSON.toString(row));
    }

    private static long count(Object v) { return v instanceof Number n ? n.longValue() : 0; }

    // One bounded file per account, containing only a retry fingerprint and a canonical projection.
    static Map<String,String> decode(String owner, byte[] raw) throws IOException {
        var rows = new LinkedHashMap<String,String>();
        try (var in = new DataInputStream(new ByteArrayInputStream(raw))) {
            if (!in.readUTF().equals("usage/1:" + owner)) throw new IOException("Invalid usage owner");
            while (in.available() > 0) {
                if (rows.size() >= 2000 || rows.put(in.readUTF(), in.readUTF()) != null)
                    throw new IOException("Invalid usage index");
            }
        }
        return rows;
    }

    static byte[] encode(String owner, Map<String,String> rows) throws IOException {
        var bytes = new ByteArrayOutputStream();
        try (var out = new DataOutputStream(bytes)) {
            out.writeUTF("usage/1:" + owner);
            for (var entry : rows.entrySet()) {
                out.writeUTF(entry.getKey());
                out.writeUTF(entry.getValue());
            }
        }
        return bytes.toByteArray();
    }
}
