package com.moheed.tomatolive;

import com.fasterxml.jackson.annotation.JsonProperty;
import io.swagger.v3.oas.annotations.security.SecurityRequirements;
import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.servlet.view.RedirectView;

@RestController
class Actors {
    private final JdbcTemplate db;
    private final Security security;
    private final Events events;
    @Value("${app.eval}") private boolean enabled;
    @Value("${app.admin}") private String adminKey;

    Actors(JdbcTemplate db, Security security, Events events) {
        this.db = db;
        this.security = security;
        this.events = events;
    }

    record Point(@NotNull @DecimalMin("-90") @DecimalMax("90") Double lat,
                 @NotNull @DecimalMin("-180") @DecimalMax("180") Double lng) {}
    record Seed(@Min(0) @Max(500) int riders, @Min(0) @Max(500) int restaurants,
                @Min(0) @Max(500) int customers, @NotNull @Valid Point near,
                @Min(1) @Max(20) @JsonProperty("rider_capacity") Integer riderCapacity) {}

    @SecurityRequirements
    @GetMapping("/")
    RedirectView index() {
        return new RedirectView("/docs");
    }

    @SecurityRequirements
    @GetMapping("/health")
    Map<String, String> health() {
        db.queryForObject("select 1", Integer.class);
        return Map.of("status", "UP");
    }

    @SecurityRequirements
    @PostMapping("/api/eval/actors")
    @Transactional
    Map<String, ?> seed(@Valid @RequestBody Seed seed) {
        if (!enabled) throw Failure.missing("Route");
        int capacity = seed.riderCapacity() == null ? 2 : seed.riderCapacity();
        return Map.of("riders", create("RIDER", seed.riders(), seed.near(), capacity),
                "restaurants", create("RESTAURANT", seed.restaurants(), seed.near(), 0),
                "customers", create("CUSTOMER", seed.customers(), seed.near(), 0));
    }

    private List<Map<String, Object>> create(String role, int count, Point point, int capacity) {
        List<UUID> ids = db.queryForList("""
                insert into actors(role,lat,lng,capacity,last_seen)
                select ?,?,?,?,case when ?='RIDER' then clock_timestamp() end
                from generate_series(1,?) returning id
                """, UUID.class, role, point.lat(), point.lng(), capacity, role, count);
        List<Map<String, Object>> actors = new ArrayList<>();
        for (UUID id : ids) {
            Map<String, Object> actor = new LinkedHashMap<>();
            actor.put("id", id);
            actor.put("token", security.token(id, role));
            if (capacity > 0) actor.put("capacity", capacity);
            actors.add(actor);
        }
        return actors;
    }

    @SecurityRequirements
    @PostMapping("/api/admin/token")
    Map<String, String> admin(@RequestHeader("X-Admin-Key") String key) {
        if (adminKey.isBlank() || !MessageDigest.isEqual(adminKey.getBytes(StandardCharsets.UTF_8),
                key.getBytes(StandardCharsets.UTF_8))) throw Failure.forbidden();
        return Map.of("token", security.token(UUID.randomUUID(), "ADMIN"));
    }

    @PostMapping("/api/riders/{id}/location")
    @Transactional
    Map<String, ?> location(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id,
                            @Valid @RequestBody Point point) {
        Security.rider(jwt, id);
        int changed = db.update("""
                update actors set lat=?, lng=?, last_seen=clock_timestamp() where id=? and role='RIDER'
                """, point.lat(), point.lng(), id);
        if (changed == 0) throw Failure.missing("Rider");
        db.queryForList("select id from orders where rider_id=? and status in ('READY','PICKED_UP')",
                UUID.class, id).forEach(events::changed);
        return Map.of("id", id, "online", true);
    }
}
