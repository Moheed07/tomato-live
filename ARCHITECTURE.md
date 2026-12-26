# Dispatch and tracking design

A single Java 21 process hosts the HTTP API, a scheduled queue consumer and a server-sent events gateway. PostgreSQL 16 stores orders, actors, signed payment receipts, dispatch jobs, offers and an append-only order history. The schema lives in [V1__dispatch.sql](src/main/resources/db/migration/V1__dispatch.sql).

```mermaid
sequenceDiagram
    participant R as Restaurant
    participant A as Order API
    participant P as PostgreSQL
    participant W as Dispatch worker
    participant D as Rider
    participant C as Customer
    R->>A: READY
    A->>P: Commit READY and job together
    A-->>R: Order snapshot
    W->>P: Claim due order under row lock
    W->>P: Reserve nearest eligible slot and schedule expiry
    D->>A: Poll offers and accept
    A->>P: Check deadline, assign rider, remove job
    A-->>C: SSE snapshot after commit
    D->>A: Location ping
    A->>P: Update latest coordinates
    A-->>C: SSE location and ETA
```

## Order and payment boundaries

The customer ID comes from a signed JWT. A unique pair of customer ID and idempotency key serializes duplicate creation attempts. The losing insert reads the existing order, compares the restaurant, amount and effective destination, then returns the same ID or a conflict.

[Payments](src/main/java/com/moheed/tomatolive/Payments.java) checks a five-minute clock window, computes HMAC-SHA256 over the timestamp, dot and unmodified request bytes, and compares digests before parsing JSON. Inside one transaction it locks the order, checks the amount, inserts a unique provider event and sets the paid timestamp. A second event for the same order or a reused event ID cannot create another payment.

[Orders](src/main/java/com/moheed/tomatolive/Orders.java) locks the order for every status change. The legal path is PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED. Acceptance requires payment. Cancellation before pickup releases reservations and deletes the queue entry in the same transaction. This mock flow records cancellation without issuing a provider refund.

## How assignment stays unique

[Dispatch](src/main/java/com/moheed/tomatolive/Dispatch.java) enforces three rules.

| Invariant | Enforcement |
| --- | --- |
| One live offer per order | A partial unique index on order ID covers OPEN and ACCEPTED offers. The order row serializes acceptance, expiry and cancellation. |
| Bounded rider capacity | The worker locks the candidate rider and selects a free numbered slot from 1 through capacity. A second partial unique index covers rider ID and slot. Pending offers reserve space. |
| One acceptance before expiry | A conditional update requires OPEN and a future expiry according to the database clock. The order must still be READY with a null rider. A failed update rolls back the transaction. |

The HTTP request commits READY and a durable job together. The worker calls [dispatch_batch](src/main/resources/db/migration/V2__dispatch_batch.sql) to process up to eight due jobs per transaction in one database round trip. It locks the corresponding orders with `FOR UPDATE SKIP LOCKED`. This lets an independent worker skip contested orders. A crash before commit rolls back the batch. After commit each job contains the next deadline. On startup the worker checks for overdue work.

Candidate selection applies a radius, a fresh last-seen timestamp and an available slot. It ranks untried riders by distance and uses rider ID as a stable tie-breaker. After every eligible rider has had a chance, it retries the least recently offered rider. A locked candidate may be skipped under contention. If nobody qualifies the job is due again in two seconds.

The rider has 30 seconds. A late accept fails even if the expiry worker wakes up late because the accepting statement checks database time after locking the order. Acceptance converts the reserved slot in place, records the assigned rider and removes the job. Delivery or cancellation releases the slot. An accepted assignment survives a connectivity gap so a temporary outage cannot send a second rider to the same order.

## Location and tracking

[Actors](src/main/java/com/moheed/tomatolive/Actors.java) updates one row per rider and stamps it with server time. At five-second intervals 100 riders produce about 20 updates per second. A partial GiST index covers rider coordinates. PostgreSQL's cube and earthdistance extensions provide a bounding-box filter followed by an exact spherical distance calculation in metres. A last-seen predicate excludes silent riders at 60 seconds without a cleanup job.

[Tracking](src/main/java/com/moheed/tomatolive/Tracking.java) authorizes the owning customer before opening an SSE connection. Local after-commit notifications trigger fresh reads. Each stream serializes writes and refreshes every 15 seconds so offline status can change without another ping. Terminal states close the stream. Reconnection starts with current state, while the history endpoint supplies earlier business events.

[OrderView](src/main/java/com/moheed/tomatolive/OrderView.java) estimates travel at five metres per second. Before pickup the route includes rider to restaurant, 90 seconds of handoff time and restaurant to destination. After pickup only the final leg remains. The estimate is null while unassigned or offline and zero after delivery. Straight-line distance omits street layout and traffic. Live coordinates are omitted after the order closes.

## Support and operations

[Support](src/main/java/com/moheed/tomatolive/Support.java) uses a small local multinomial naive Bayes classifier with add-one smoothing to route tracking and delay questions. Its training phrases are in the source. The order lookup tool enforces ownership. Delay questions also call a classifier that reads the current stage, rider freshness and recorded offer timeouts. A template renders the returned facts. The model cannot supply a status or fabricate a traffic explanation. Operations can query the same reason codes with an admin token. The vocabulary covers the two required English intents and has limited coverage of unfamiliar phrasing.

The API applies a per-minute fixed-window rate limit per authenticated actor, or per client IP and public endpoint. A 429 response includes Retry-After. The evaluation actor factory is gated by EVAL_ENABLED. The public evaluation deployment uses a shared test payment secret and synthetic actors.

## Scaling boundaries and verification

The same Spring Boot service serves a static [dispatch dashboard](src/main/resources/static/dashboard). Its public simulation advances in browser memory. Live mode uses [Dashboard.snapshot](src/main/java/com/moheed/tomatolive/Dashboard.java), a read-only projection that applies JWT ownership before limiting the result to 100 orders. Only admins can view multiple customers. The projection omits rider coordinates on closed orders and uses the same ETA calculation as customer tracking. History comes from the existing authorized order endpoint. The UI suspends polling in background tabs.

A single instance owns the active SSE connections and rate counters. Additional API replicas would need shared event delivery and coordinated rate counters. A dedicated presence table would separate frequent location writes from rider reservation locks. The SQL queue survives a restart. Local wakeups shorten polling delays and an idle worker rechecks the queue within a minute.

Use [the HTTP race check](scripts/check.mjs) to reproduce duplicate creation and acceptance, capacity contention and stale offers. [The offline check](scripts/offline.mjs) waits beyond the freshness window. [The simulator](scripts/simulate.mjs) exercises concurrent dispatch, pings, pickup and delivery. The operational limit depends on database latency, available CPU and network round trips. The free web instance can sleep when idle.
