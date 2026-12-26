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
        for (int i = 0; i < 48; i++) {
            if (!Boolean.TRUE.equals(tx.execute(status -> dispatchOne()))) {
                long marker = System.currentTimeMillis();
                nextPoll.set(marker);
                Long delay = db.queryForObject("""
                        select case when min(due_at) is null then 60000
                            else greatest(0,extract(epoch from (min(due_at)-clock_timestamp()))*1000)::bigint end from dispatch_jobs
                        """, Long.class);
                nextPoll.compareAndSet(marker, marker + Math.min(60000, delay));
                break;
            }
        }
    }

    private boolean dispatchOne() {
        // Every path locks the order before touching its offer, including cancellation and acceptance.
        var jobs = db.queryForList("""
                select o.id,r.lat,r.lng from dispatch_jobs j
                join orders o on o.id=j.order_id join actors r on r.id=o.restaurant_id
                where j.due_at<=now() order by j.due_at limit 1 for update of o skip locked
                """);
        if (jobs.isEmpty()) return false;
        var job = jobs.getFirst();
        UUID order = (UUID) job.get("id");
        var expired = db.queryForList("""
                update offers set state='EXPIRED' where order_id=? and state='OPEN'
                and expires_at<=clock_timestamp() returning rider_id
                """, UUID.class, order);
        if (!expired.isEmpty()) events.record(order, "OFFER_EXPIRED", expired.getFirst());

        // Reserve a capacity slot even while the rider is deciding. Prefer untried riders first.
        var candidates = db.queryForList("""
                with origin as (select ll_to_earth(?,?) as point)
                select a.id, available.slot, earth_distance(point,ll_to_earth(a.lat,a.lng)) as metres
                from actors a cross join origin
                cross join lateral (
                    select s as slot from generate_series(1,a.capacity) s
                    where not exists (select 1 from offers f where f.rider_id=a.id and f.slot=s
                        and f.state in ('OPEN','ACCEPTED')) limit 1
                ) available
                where a.role='RIDER' and a.last_seen>now()-interval '60 seconds'
                    and earth_box(point,?) @> ll_to_earth(a.lat,a.lng)
                    and earth_distance(point,ll_to_earth(a.lat,a.lng))<=?
                order by (select max(f.created_at) from offers f where f.order_id=? and f.rider_id=a.id)
                    asc nulls first, metres,a.id limit 1 for update of a skip locked
                """, job.get("lat"), job.get("lng"), radius, radius, order);
        if (candidates.isEmpty()) {
            retry(order);
            return true;
        }
        var candidate = candidates.getFirst();
        UUID rider = (UUID) candidate.get("id");
        int inserted = db.update("""
                insert into offers(order_id,rider_id,slot,distance_m) values (?,?,?,?)
                on conflict do nothing
                """, order, rider, candidate.get("slot"), Math.round((Double) candidate.get("metres")));
        if (inserted == 0) {
            retry(order);
            return true;
        }
        db.update("""
                update dispatch_jobs set due_at=(select expires_at from offers where order_id=? and state='OPEN')
                where order_id=?
                """, order, order);
        events.record(order, "OFFERED", rider);
        return true;
    }

    private void retry(UUID order) {
        db.update("update dispatch_jobs set due_at=clock_timestamp()+interval '2 seconds' where order_id=?", order);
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
