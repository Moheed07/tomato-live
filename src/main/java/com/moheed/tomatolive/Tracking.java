package com.moheed.tomatolive;

import jakarta.servlet.http.HttpServletResponse;
import java.util.*;
import java.util.concurrent.*;
import org.springframework.http.MediaType;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.transaction.event.TransactionalEventListener;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

@RestController
class Tracking {
    private final OrderView view;
    private final ConcurrentMap<UUID, Set<SseEmitter>> subscriptions = new ConcurrentHashMap<>();

    Tracking(OrderView view) {
        this.view = view;
    }

    @GetMapping(value="/api/orders/{id}/track", produces=MediaType.TEXT_EVENT_STREAM_VALUE)
    SseEmitter track(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id, HttpServletResponse response) {
        view.customer(jwt, id);
        response.setHeader("Cache-Control", "no-cache, no-transform");
        response.setHeader("X-Accel-Buffering", "no");
        var stream = new SseEmitter(30 * 60_000L);
        Runnable remove = () -> subscriptions.computeIfPresent(id, (key, streams) -> {
            streams.remove(stream);
            return streams.isEmpty() ? null : streams;
        });
        stream.onCompletion(remove);
        stream.onTimeout(remove);
        stream.onError(error -> remove.run());
        subscriptions.compute(id, (key, streams) -> {
            if (streams == null) streams = ConcurrentHashMap.newKeySet();
            streams.add(stream);
            return streams;
        });
        send(id, stream);
        return stream;
    }

    @TransactionalEventListener
    void changed(Events.Change event) {
        publish(event.orderId());
    }

    // Refresh the online flag even when a rider stops sending pings.
    @Scheduled(fixedDelay = 15000)
    void refresh() {
        subscriptions.keySet().forEach(this::publish);
    }

    private void publish(UUID id) {
        var streams = subscriptions.get(id);
        if (streams != null) streams.forEach(stream -> Thread.startVirtualThread(() -> send(id, stream)));
    }

    private void send(UUID id, SseEmitter stream) {
        synchronized (stream) {
            try {
                var snapshot = view.snapshot(id);
                stream.send(SseEmitter.event().data(snapshot, MediaType.APPLICATION_JSON));
                if (Set.of("DELIVERED","CANCELLED").contains(snapshot.get("status"))) stream.complete();
            } catch (Exception error) {
                stream.completeWithError(error);
            }
        }
    }
}
