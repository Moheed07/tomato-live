package com.moheed.tomatolive;

import java.util.UUID;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

@Component
class Events {
    record Change(UUID orderId) {}
    private final ApplicationEventPublisher publisher;
    private final JdbcTemplate db;

    Events(ApplicationEventPublisher publisher, JdbcTemplate db) {
        this.publisher = publisher;
        this.db = db;
    }

    void record(UUID order, String event, UUID rider) {
        db.update("insert into history(order_id,event,rider_id) values (?,?,?)", order, event, rider);
        changed(order);
    }

    void changed(UUID order) {
        publisher.publishEvent(new Change(order));
    }
}
