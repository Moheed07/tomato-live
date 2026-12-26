package com.moheed.tomatolive;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.annotation.JsonProperty;
import io.swagger.v3.oas.annotations.security.SecurityRequirements;
import io.swagger.v3.oas.annotations.media.Content;
import io.swagger.v3.oas.annotations.media.Schema;
import jakarta.validation.Valid;
import jakarta.validation.Validator;
import jakarta.validation.constraints.*;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.*;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

@RestController
class Payments {
    private final JdbcTemplate db;
    private final Events events;
    private final ObjectMapper mapper;
    private final Validator validator;
    private final SecretKeySpec key;

    Payments(JdbcTemplate db, Events events, ObjectMapper mapper, Validator validator,
             @Value("${app.webhook}") String secret) {
        this.db = db;
        this.events = events;
        this.mapper = mapper;
        this.validator = validator;
        key = new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256");
    }

    record Payment(@NotBlank @Size(max=200) String id, @NotNull String type, @Valid @NotNull Details data) {}
    record Details(@NotNull @JsonProperty("order_id") UUID orderId, @NotNull @Positive BigDecimal amount) {}

    @SecurityRequirements
    @PostMapping(value="/api/payments/webhook", consumes="application/json")
    @Transactional
    Map<String, Object> webhook(@RequestHeader("X-Signature") String signature,
            @io.swagger.v3.oas.annotations.parameters.RequestBody(
                    content=@Content(schema=@Schema(implementation=Payment.class)))
            @RequestBody byte[] raw) throws Exception {
        verify(signature, raw);
        Payment event;
        try {
            event = mapper.readValue(raw, Payment.class);
        } catch (java.io.IOException e) {
            throw new Failure(400, "INVALID_EVENT", "Invalid JSON");
        }
        if (event == null || !validator.validate(event).isEmpty() || !"payment.succeeded".equals(event.type()))
            throw new Failure(400, "INVALID_EVENT", "Expected payment.succeeded with id, order_id and amount");
        UUID order = event.data().orderId();
        var rows = db.queryForList("select total,status,paid_at from orders where id=? for update", order);
        if (rows.isEmpty()) throw Failure.missing("Order");
        var row = rows.getFirst();
        if (!row.get("status").equals("PLACED") || row.get("paid_at") != null)
            throw Failure.conflict("Order cannot receive another payment");
        if (event.data().amount().compareTo((BigDecimal) row.get("total")) != 0)
            throw new Failure(400, "AMOUNT_MISMATCH", "Payment must equal the order total");
        int inserted = db.update("insert into payments(event_id,order_id) values (?,?) on conflict do nothing",
                event.id(), order);
        if (inserted == 0) throw Failure.conflict("Payment already processed");
        db.update("update orders set paid_at=clock_timestamp() where id=?", order);
        events.record(order, "PAID", null);
        return Map.of("order_id", order, "paid", true);
    }

    private void verify(String header, byte[] raw) throws Exception {
        var invalid = new Failure(401, "INVALID_SIGNATURE", "Invalid or expired payment signature");
        if (!header.matches("t=[0-9]{1,12},v1=[a-fA-F0-9]{64}")) throw invalid;
        String timestamp = header.substring(2, header.indexOf(','));
        if (Math.abs(Instant.now().getEpochSecond() - Long.parseLong(timestamp)) > 300) throw invalid;
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(key);
        mac.update((timestamp + ".").getBytes(StandardCharsets.US_ASCII));
        byte[] signature = HexFormat.of().parseHex(header.substring(header.indexOf("v1=") + 3));
        if (!MessageDigest.isEqual(mac.doFinal(raw), signature)) throw invalid;
    }
}
