package com.moheed.tomatolive;

import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.assertEquals;

class IntentClassifierTest {
    private final IntentClassifier model = new IntentClassifier();

    @Test
    void routesTrackingAndDelayQuestions() {
        assertEquals("tracking", model.classify("Where is my order?"));
        assertEquals("tracking", model.classify("When will my delivery arrive?"));
        assertEquals("delay", model.classify("Why is it late?"));
        assertEquals("delay", model.classify("Why is my order delayed?"));
        assertEquals("unknown", model.classify("coupon?"));
    }
}
