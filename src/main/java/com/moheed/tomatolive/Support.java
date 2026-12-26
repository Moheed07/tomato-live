package com.moheed.tomatolive;

import com.fasterxml.jackson.annotation.JsonProperty;
import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import java.util.*;
import java.util.regex.Pattern;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.*;

@RestController
class Support {
    private final OrderView view;
    private final JdbcTemplate db;
    private final IntentClassifier classifier = new IntentClassifier();

    Support(OrderView view, JdbcTemplate db) {
        this.view = view;
        this.db = db;
    }

    record Question(@NotNull @JsonProperty("order_id") UUID orderId, @NotBlank @Size(max=500) String question) {}

    @PostMapping("/api/support/ask")
    Map<String, Object> ask(@AuthenticationPrincipal Jwt jwt, @Valid @RequestBody Question request) {
        UUID id = request.orderId();
        var order = view.customer(jwt, id);
        var tools = new ArrayList<>(List.of("get_order"));
        String intent = classifier.classify(request.question());
        String reason = "UNASSESSED";
        String answer = "Your order status is " + order.get("status") + ".";
        if (intent.equals("delay")) {
            tools.add("classify_delay");
            reason = classifyDelay(order);
            answer += " " + explanation(reason);
        } else if (intent.equals("tracking")) {
            if (order.get("rider_location") instanceof Map<?,?> location) {
                answer += " Last rider coordinates: " + location.get("lat") + ", " + location.get("lng") + ".";
            }
        } else {
            answer += " I can help with tracking and delays.";
        }
        if (order.get("eta_seconds") instanceof Integer eta && eta > 0)
            answer += " Estimated arrival in " + ((eta + 59) / 60) + " minutes.";
        else if (!Set.of("DELIVERED","CANCELLED").contains(order.get("status")))
            answer += " A current arrival estimate is unavailable.";
        return Map.of("answer", answer, "order_id", id, "status", order.get("status"),
                "delay_reason", reason, "tool_calls", tools, "intent", intent);
    }

    @GetMapping("/api/admin/orders/{id}/delay")
    Map<String, Object> delay(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID id) {
        Security.require(jwt, "ADMIN");
        return Map.of("order_id", id, "delay_reason", classifyDelay(view.snapshot(id)));
    }

    private String classifyDelay(Map<String, Object> order) {
        if (order.get("rider_location") instanceof Map<?,?> location && Boolean.FALSE.equals(location.get("online")))
            return "RIDER_OFFLINE";
        return switch ((String) order.get("status")) {
            case "PLACED" -> Boolean.TRUE.equals(order.get("paid")) ? "RESTAURANT_CONFIRMATION" : "PAYMENT_PENDING";
            case "ACCEPTED" -> "PREPARING";
            case "READY" -> {
                if (order.get("rider_id") != null) yield "AWAITING_PICKUP";
                boolean expired = Boolean.TRUE.equals(db.queryForObject("""
                        select exists(select 1 from history where order_id=? and event='OFFER_EXPIRED')
                        """, Boolean.class, order.get("id")));
                yield expired ? "OFFER_TIMEOUT" : "AWAITING_RIDER";
            }
            case "PICKED_UP" -> "IN_TRANSIT";
            default -> "CLOSED";
        };
    }

    private String explanation(String reason) {
        return switch (reason) {
            case "RIDER_OFFLINE" -> "The last rider update is at least a minute old.";
            case "RESTAURANT_CONFIRMATION" -> "Payment is recorded and restaurant confirmation is pending.";
            case "PAYMENT_PENDING" -> "Payment confirmation is pending.";
            case "PREPARING" -> "The restaurant has yet to mark the food ready.";
            case "AWAITING_PICKUP" -> "A rider is assigned and pickup is pending.";
            case "OFFER_TIMEOUT" -> "A previous rider offer expired. Assignment is pending.";
            case "AWAITING_RIDER" -> "The food is ready and rider assignment is pending.";
            case "IN_TRANSIT" -> "The rider has collected the order. The cause of any delay is unknown.";
            default -> "This order is closed.";
        };
    }
}

// Two-class multinomial naive Bayes. The classifier chooses tools, never order facts.
class IntentClassifier {
    private static final Pattern WORD = Pattern.compile("[a-z]+");
    private final Set<String> vocabulary = new HashSet<>();
    private final Map<String, Integer> tracking = train(
            "where is my order track my order where is rider location eta arrival status live tracking map " +
            "when will my food arrive how far is delivery show position get update where is it");
    private final Map<String, Integer> delay = train(
            "why is it late why is my order late delay delayed waiting slow taking too long reason " +
            "what happened stuck behind schedule why hasn't my food arrived yet delay overdue");

    private Map<String, Integer> train(String corpus) {
        Map<String, Integer> counts = new HashMap<>();
        for (String word : corpus.split(" ")) {
            vocabulary.add(word);
            counts.merge(word, 1, Integer::sum);
        }
        return counts;
    }

    String classify(String text) {
        var words = WORD.matcher(text.toLowerCase(Locale.ROOT)).results().map(match -> match.group())
                .filter(vocabulary::contains).toList();
        if (words.isEmpty()) return "unknown";
        return score(words, delay) > score(words, tracking) ? "delay" : "tracking";
    }

    private double score(List<String> words, Map<String, Integer> counts) {
        double total = counts.values().stream().mapToInt(Integer::intValue).sum() + vocabulary.size();
        return words.stream().mapToDouble(w -> Math.log((counts.getOrDefault(w, 0) + 1) / total)).sum();
    }
}
