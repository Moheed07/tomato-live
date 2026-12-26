package com.moheed.tomatolive;

import com.fasterxml.jackson.annotation.JsonProperty;
import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import java.math.BigDecimal;
import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.stereotype.*;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/orders")
class Orders {
    private final JdbcTemplate db;
    private final Events events;
    private final OrderView view;

    Orders(JdbcTemplate db, Events events, OrderView view) {
        this.db = db;
        this.events = events;
        this.view = view;
    }

    record Create(@NotNull @JsonProperty("restaurant_id") UUID restaurantId,
                  @Valid @JsonProperty("delivery_location") Actors.Point deliveryLocation,
                  @NotNull @Positive @Digits(integer = 12, fraction = 2) BigDecimal total) {}
    record Transition(@NotBlank String status) {}

    @PostMapping
    @Transactional
    Map<String, Object> create(@AuthenticationPrincipal Jwt jwt,
                              @RequestHeader("Idempotency-Key") String key, @Valid @RequestBody Create body) {
        UUID customer = Security.require(jwt, "CUSTOMER");
        if (key.isBlank() || key.length() > 160) throw new Failure(400, "INVALID_KEY", "Use 1 to 160 characters");
        var drop = body.deliveryLocation();
        List<UUID> ids = db.queryForList("""
                insert into orders(customer_id,restaurant_id,total,idem_key,drop_lat,drop_lng)
                select c.id,r.id,?,?,coalesce(?,c.lat),coalesce(?,c.lng) from actors c, actors r
                where c.id=? and r.id=? and r.role='RESTAURANT'
                on conflict(customer_id,idem_key) do nothing returning id
                """, UUID.class, body.total(), key, drop == null ? null : drop.lat(),
                drop == null ? null : drop.lng(), customer, body.restaurantId());
        if (!ids.isEmpty()) {
            events.record(ids.getFirst(), "PLACED", null);
            return view.snapshot(ids.getFirst());
        }
        var existing = db.queryForList("""
                select o.id,restaurant_id,total,drop_lat,drop_lng,c.lat,c.lng
                from orders o join actors c on c.id=o.customer_id where customer_id=? and idem_key=?
                """,
                customer, key);
        if (existing.isEmpty()) throw Failure.missing("Restaurant");
        var row = existing.getFirst();
        if (!body.restaurantId().equals(row.get("restaurant_id")) ||
                !row.get("drop_lat").equals(drop == null ? row.get("lat") : drop.lat()) ||
                !row.get("drop_lng").equals(drop == null ? row.get("lng") : drop.lng()) ||
                body.total().compareTo((BigDecimal) row.get("total")) != 0)
            throw Failure.conflict("Idempotency key already used for a different request");
        return view.snapshot((UUID) row.get("id"));
    }

    @GetMapping("/{id}")
    Map<String, Object> get(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id) {
        return view.authorized(jwt, id);
    }

    @GetMapping("/{id}/history")
    List<Map<String, Object>> history(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id) {
        view.authorized(jwt, id);
        return db.queryForList("""
                select seq,event,rider_id,recorded_at from history where order_id=? order by seq
                """, id);
    }

    @PostMapping("/{id}/status")
    @Transactional
    Map<String, Object> status(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id,
                               @Valid @RequestBody Transition body) {
        var rows = db.queryForList("select * from orders where id=? for update", id);
        if (rows.isEmpty()) throw Failure.missing("Order");
        var row = rows.getFirst();
        String from = (String) row.get("status");
        String to = body.status();
        UUID actor = UUID.fromString(jwt.getSubject());
        boolean admin = "ADMIN".equals(jwt.getClaimAsString("role"));
        boolean restaurant = actor.equals(row.get("restaurant_id"));
        boolean customer = actor.equals(row.get("customer_id"));
        boolean rider = actor.equals(row.get("rider_id"));
        boolean allowed = switch (to) {
            case "ACCEPTED", "READY" -> restaurant;
            case "PICKED_UP", "DELIVERED" -> rider;
            case "CANCELLED" -> customer || restaurant;
            default -> throw new Failure(400, "INVALID_STATUS", "Unknown target status");
        };
        if (!admin && !allowed) throw Failure.forbidden();
        boolean legal = switch (to) {
            case "ACCEPTED" -> from.equals("PLACED") && row.get("paid_at") != null;
            case "READY" -> from.equals("ACCEPTED");
            case "PICKED_UP" -> from.equals("READY") && row.get("rider_id") != null;
            case "DELIVERED" -> from.equals("PICKED_UP");
            case "CANCELLED" -> from.equals("PLACED") || from.equals("ACCEPTED") ||
                    (from.equals("READY") && (restaurant || admin));
            default -> false;
        };
        if (!legal) throw Failure.conflict("Transition unavailable from " + from + " to " + to);
        db.update("update orders set status=?,updated_at=clock_timestamp() where id=?", to, id);
        if (to.equals("READY")) {
            db.update("insert into dispatch_jobs(order_id) values (?)", id);
        }
        if (to.equals("DELIVERED") || to.equals("CANCELLED")) {
            db.update("delete from dispatch_jobs where order_id=?", id);
            db.update("update offers set state='RELEASED' where order_id=? and state in ('OPEN','ACCEPTED')", id);
        }
        events.record(id, to, (UUID) row.get("rider_id"));
        return view.snapshot(id);
    }
}
