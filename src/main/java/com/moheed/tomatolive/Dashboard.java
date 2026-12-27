package com.moheed.tomatolive;

import io.swagger.v3.oas.annotations.Hidden;
import java.util.*;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.stereotype.Controller;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.GetMapping;

@Controller
class Dashboard {
    private final JdbcTemplate db;

    Dashboard(JdbcTemplate db) {
        this.db = db;
    }

    @Hidden
    @GetMapping({"/", "/dashboard", "/dashboard/"})
    String dashboard() {
        return "forward:/dashboard/index.html";
    }

    @GetMapping("/api/dashboard")
    @Transactional(readOnly = true, timeout = 4)
    ResponseEntity<?> snapshot(@AuthenticationPrincipal Jwt jwt) {
        boolean admin = "ADMIN".equals(jwt.getClaimAsString("role"));
        UUID customer = admin ? null : Security.require(jwt, "CUSTOMER");
        // Only the authenticated scope is queried. Completed trips have no rider coordinates.
        var orders = db.queryForList("""
                with recent as (
                    select * from orders
                    where (? or customer_id=?)
                    order by (status in ('CANCELLED','DELIVERED')), created_at desc, id
                    limit 100
                )
                select o.id, o.status, o.total, o.created_at, o.updated_at, o.restaurant_id,
                       o.paid_at is not null as paid, o.drop_lat, o.drop_lng,
                       shop.lat as shop_lat, shop.lng as shop_lng, o.rider_id,
                       rider.lat, rider.lng, rider.last_seen, rider.capacity,
                       rider.last_seen > now()-interval '60 seconds' as online,
                       case when o.status='DELIVERED' then 0
                            when rider.last_seen > now()-interval '60 seconds' then
                                case when o.status='PICKED_UP' then ceil(earth_distance(
                                   ll_to_earth(rider.lat,rider.lng),ll_to_earth(o.drop_lat,o.drop_lng))/5)
                                else 90 + ceil((earth_distance(ll_to_earth(rider.lat,rider.lng),
                                   ll_to_earth(shop.lat,shop.lng)) + earth_distance(ll_to_earth(shop.lat,shop.lng),
                                   ll_to_earth(o.drop_lat,o.drop_lng)))/5) end
                       end::integer as eta_seconds
                from recent o join actors shop on shop.id=o.restaurant_id
                left join actors rider on rider.id=o.rider_id and o.status in ('READY','PICKED_UP')
                order by (o.status in ('CANCELLED','DELIVERED')), o.created_at desc, o.id
                """, admin, customer);
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
                .body(Map.of("scope", admin ? "Admin" : "Customer", "orders", orders));
    }
}
