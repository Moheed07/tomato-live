package com.moheed.tomatolive;

import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.stereotype.Service;

@Service
class OrderView {
    private final JdbcTemplate db;

    OrderView(JdbcTemplate db) {
        this.db = db;
    }

    Map<String, Object> authorized(Jwt jwt, UUID order) {
        var result = snapshot(order);
        UUID actor = UUID.fromString(jwt.getSubject());
        if (!actor.equals(result.get("customer_id")) && !actor.equals(result.get("restaurant_id")) &&
                !actor.equals(result.get("rider_id")) && !"ADMIN".equals(jwt.getClaimAsString("role")))
            throw Failure.forbidden();
        return result;
    }

    Map<String, Object> customer(Jwt jwt, UUID order) {
        Security.require(jwt, "CUSTOMER");
        return authorized(jwt, order);
    }

    Map<String, Object> snapshot(UUID order) {
        var rows = db.queryForList("""
                select o.id,o.status,o.total,o.customer_id,o.restaurant_id,o.rider_id,
                    o.paid_at is not null as paid, o.created_at,o.updated_at,
                    a.lat,a.lng,a.last_seen, a.last_seen>now()-interval '60 seconds' as online,
                    case when o.status='DELIVERED' then 0
                         when o.status='PICKED_UP' then ceil(
                             earth_distance(ll_to_earth(a.lat,a.lng),ll_to_earth(o.drop_lat,o.drop_lng))/5)
                         when o.status='READY' and a.id is not null then 90 + ceil((
                             earth_distance(ll_to_earth(a.lat,a.lng),ll_to_earth(r.lat,r.lng)) +
                             earth_distance(ll_to_earth(r.lat,r.lng),ll_to_earth(o.drop_lat,o.drop_lng)))/5)
                    end::integer as eta_seconds
                from orders o join actors r on r.id=o.restaurant_id
                left join actors a on a.id=o.rider_id and o.status in ('READY','PICKED_UP')
                where o.id=?
                """, order);
        if (rows.isEmpty()) throw Failure.missing("Order");
        var result = new LinkedHashMap<>(rows.getFirst());
        Object lat = result.remove("lat");
        Object lng = result.remove("lng");
        Object seen = result.remove("last_seen");
        Object online = result.remove("online");
        result.put("rider_location", lat == null ? null :
                Map.of("lat", lat, "lng", lng, "last_seen", seen, "online", online));
        if (Boolean.FALSE.equals(online)) result.put("eta_seconds", null);
        return result;
    }
}
