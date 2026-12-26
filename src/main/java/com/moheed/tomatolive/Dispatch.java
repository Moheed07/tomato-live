package com.moheed.tomatolive;

import java.util.*;
import java.util.concurrent.atomic.AtomicLong;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.event.TransactionalEventListener;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/riders/{id}/offers")
class Dispatch {
    private final JdbcTemplate db;
    private final Events events;
    private final TransactionTemplate tx;
    private final int radius;
    private final AtomicLong nextPoll = new AtomicLong(Long.MAX_VALUE);

    Dispatch(JdbcTemplate db, Events events, TransactionTemplate tx, @Value("${app.radius}") int radius) {
        this.db = db;
        this.events = events;
        this.tx = tx;
        this.radius = radius;
    }

    @EventListener(ApplicationReadyEvent.class)
    void start() {
        nextPoll.set(0);
    }

    @TransactionalEventListener
    void wake(Events.Change change) {
        nextPoll.set(0);
    }

    // Sleep between scheduled retries. A committed order change wakes the worker early.
    @Scheduled(fixedDelay = 150)
    void poll() {
        if (System.currentTimeMillis() < nextPoll.get()) return;
        nextPoll.set(0);
        for (int i = 0; i < 6; i++) {
            Integer processed = tx.execute(status -> {
                var orders = db.queryForList("select * from dispatch_batch(?)", UUID.class, radius);
                orders.forEach(events::changed);
                return orders.size();
            });
            if (processed == null || processed < 8) {
                scheduleNextPoll();
                break;
            }
        }
    }

    private void scheduleNextPoll() {
        // A concurrent READY commit resets the marker to zero and wins over this sleep.
        long marker = System.currentTimeMillis();
        nextPoll.set(marker);
        Long delay = db.queryForObject("""
                select case when min(due_at) is null then 60000
                    else greatest(0,extract(epoch from (min(due_at)-clock_timestamp()))*1000)::bigint end
                from dispatch_jobs
                """, Long.class);
        nextPoll.compareAndSet(marker, marker + Math.min(60000, delay));
    }

    @GetMapping
    Map<String, ?> offers(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id) {
        Security.rider(jwt, id);
        return Map.of("offers", db.queryForList("""
                select id as offer_id,order_id from offers where rider_id=? and state='OPEN'
                and expires_at>clock_timestamp() order by created_at
                """, id));
    }

    @PostMapping("/{offerId}/accept")
    @Transactional
    Map<String, ?> accept(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id, @PathVariable UUID offerId) {
        Security.rider(jwt, id);
        List<UUID> orders = db.queryForList("""
                select o.id from orders o join offers f on o.id=f.order_id
                where f.id=? and f.rider_id=? for update of o
                """, UUID.class, offerId, id);
        if (orders.isEmpty()) throw Failure.missing("Offer");
        UUID order = orders.getFirst();
        if (db.update("""
                update offers set state='ACCEPTED' where id=? and state='OPEN' and expires_at>clock_timestamp()
                """, offerId) != 1) throw Failure.conflict("Offer expired or already handled");
        if (db.update("""
                update orders set rider_id=?,updated_at=clock_timestamp()
                where id=? and status='READY' and rider_id is null
                """, id, order) != 1) throw Failure.conflict("Order is no longer available");
        db.update("delete from dispatch_jobs where order_id=?", order);
        events.record(order, "ASSIGNED", id);
        return Map.of("order_id", order, "rider_id", id, "accepted", true);
    }
}
