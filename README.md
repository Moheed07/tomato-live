# Tomato Live

A Spring Boot backend for restaurant orders, rider dispatch and customer tracking. PostgreSQL stores the queue, the current rider locations and the reservations that enforce capacity.

[Live dashboard](https://tomato-live-moheed07.onrender.com/) · [Swagger UI](https://tomato-live-moheed07.onrender.com/docs) · [OpenAPI JSON](https://tomato-live-moheed07.onrender.com/v3/api-docs) · [Architecture](ARCHITECTURE.md)

## Dispatch dashboard

Open `/` or `/dashboard` and select **Swagger** in the header to open the API documentation at `/docs` in a new tab.

Select an order to follow its rider on the Hyderabad map. Open **View details** for pickup, drop-off, payment and event history. The Orders tab includes completed deliveries. Riders lists assigned riders. Map layers, search and status filters narrow the view.

- **Simulation** starts immediately with synthetic trips in the browser. Use pause or 1×, 5× and 15× playback to inspect a delivery. This mode makes no dispatch or payment requests.
- **Live feed** is available from the Simulation menu. Paste a customer JWT returned by the evaluation hook to see that customer's orders, or use an admin JWT to view the fleet. The dashboard keeps the token in memory. Select **Use simulation** or reload to disconnect.

The live dashboard reads `GET /api/dashboard` every five seconds while the tab is visible. Its counts reflect up to 100 orders with active orders first, then the most recent closed orders. Riders on duty counts distinct online riders on those orders. The mapped area covers central Hyderabad. Beyond it, the dashboard shows positions on a coordinate grid. Solid simulation paths follow the bundled street network. Dashed live lines connect the known points and indicate direction only. The customer SSE tracking endpoint remains available for continuous updates.

The free web service can take a minute to start after inactivity. Open `/health` before a timed run. The evaluation environment uses mock payments and disposable actors. Use synthetic data.

## Public load test

The [27 December 2026 IST run](https://github.com/Moheed07/tomato-live/actions/runs/51993290150) exercised the public deployment with 100 riders and 300 orders. All 300 reached DELIVERED in 70.881 seconds. The simulator sent 1,100 location updates and observed zero duplicate assignments. A separate database check found exactly one ASSIGNED event per order.

| Interval | 95th percentile | Measurement |
| --- | ---: | --- |
| READY to first offer | 0.903 s | Database timestamps from history and offers |
| Start of READY request to successful acceptance | 14.188 s | Simulator clock, including polling, request latency and time spent processing other riders |

These measurements cover a single warm run. To inspect a run, substitute its seeded restaurant ID in the following query.

```sql
with per_order as (
    select o.id, min(h.recorded_at) filter (where h.event='READY') as ready,
           count(*) filter (where h.event='ASSIGNED') as assignments,
           (select min(f.created_at) from offers f where f.order_id=o.id) as first_offer
    from orders o join history h on h.order_id=o.id
    where o.restaurant_id = :restaurant_id
    group by o.id
)
select count(*) as orders, count(*) filter (where assignments <> 1) as violations,
       percentile_cont(0.95) within group (order by first_offer-ready) as p95
from per_order;
```

## Run a complete order against the public deployment

Use Node.js 22 or later. The scripts use built-in modules. From a checkout, run the following in PowerShell with the test signing value specified in the brief.

```powershell
$env:BASE_URL = 'https://tomato-live-moheed07.onrender.com'
$env:WEBHOOK_SECRET = 'whsec_aiopen_r2_test'
Invoke-RestMethod "$env:BASE_URL/health"
node scripts/check.mjs --timeout
```

The check creates isolated actors, races eight creates and twelve accepts, verifies payment failure cases, reads SSE updates, queries support, fills and releases rider slots, and waits for an offer to expire. Omit `--timeout` for a faster check. Each run creates new test records.

## Local setup

Docker Compose starts PostgreSQL 16 and the API. Run from the repository root.

```powershell
$env:JWT_SECRET = [guid]::NewGuid().ToString('N')
$env:DB_PASSWORD = [guid]::NewGuid().ToString('N')
$env:WEBHOOK_SECRET = [guid]::NewGuid().ToString('N')
$env:ADMIN_KEY = [guid]::NewGuid().ToString('N')
$env:EVAL_ENABLED = 'true'
$env:BASE_URL = 'http://localhost:8080'
docker compose up -d --build
docker compose logs api
```

Keep these values in the current shell, or save them privately in an ignored `.env` file. The database volume retains its initial password. After startup check [health](http://localhost:8080/health) and [Swagger UI](http://localhost:8080/docs). Use `docker compose down` to stop the services.

For a native build use Java 21, Maven 3.9 and an empty PostgreSQL database whose owner can install `cube` and `earthdistance`. Set the same environment variables plus `JDBC_URL` (e.g. `jdbc:postgresql://localhost:5432/tomato`) and `DB_USER`. Run `mvn test` and `mvn spring-boot:run`. Flyway applies the schema at startup.

| Environment | Purpose |
| --- | --- |
| JWT_SECRET | Independent random JWT key, at least 32 bytes |
| WEBHOOK_SECRET | Mock payment signing key, separate from JWT signing |
| EVAL_ENABLED | Set to true for the evaluator. Defaults to false |
| ADMIN_KEY | Optional admin token exchange key. Empty disables exchange |
| RADIUS_METERS | Search radius around the restaurant, default 5000 |
| RATE_PER_MINUTE | Per actor or public endpoint and client IP, default 600 |
| PORT | HTTP port, default 8080 |

## API walkthrough

Use JSON request bodies. After seeding, send `Authorization: Bearer <token>` with the relevant actor's token. Tokens expire in 24 hours. The API uses UUIDs. The JSON error format is `{"error":{"code":"CONFLICT","message":"..."}}`.

1. **Seed actors** with `POST /api/eval/actors` and the following payload.

   ```json
   {"riders":2,"restaurants":1,"customers":1,"near":{"lat":17.385,"lng":78.4867},"rider_capacity":2}
   ```

   The response has arrays named `riders`, `restaurants` and `customers`. Each entry includes `id` and `token`. Riders also include `capacity`. Initial coordinates equal `near`. A seeded rider starts online.

2. **Send rider pings** every five seconds using the rider token and `POST /api/riders/{id}/location` with `{"lat":17.386,"lng":78.487}`. A rider becomes ineligible after 60 seconds of silence.

3. **Place the order** using the customer token and `POST /api/orders`. Include `Idempotency-Key: lunch-01`. Replace the restaurant UUID with a seeded ID.

   ```json
   {"restaurant_id":"00000000-0000-0000-0000-000000000001","total":175,"delivery_location":{"lat":17.4,"lng":78.49}}
   ```

   The delivery point defaults to the customer's seed location. The server takes the customer ID from the JWT. Reusing the same key and payload returns the current order. A changed payload returns 409. Totals are positive decimal amounts with up to two fractional digits. Read the result at `GET /api/orders/{id}`.

4. **Confirm payment** via `POST /api/payments/webhook`. Send the following shape using the newly created order ID.

   ```json
   {"id":"evt_123","type":"payment.succeeded","data":{"order_id":"00000000-0000-0000-0000-000000000002","amount":175}}
   ```

   Sign the exact bytes sent. Set `X-Signature: t=<unix_seconds>,v1=<hex>` where the hex is HMAC-SHA256 of the timestamp, a dot and the raw body with the mock webhook secret. See [the signing example](scripts/client.mjs). Invalid signatures or timestamps outside five minutes return 401. A replay returns 409 with no second payment. Payment sets `paid=true`. Restaurant acceptance is a separate action.

5. **Prepare food** using the restaurant token. Post `{"status":"ACCEPTED"}` then `{"status":"READY"}` to `/api/orders/{id}/status`. READY enqueues dispatch. The order stays READY during offers and assignment.

6. **Accept an offer** using the rider token. Poll `GET /api/riders/{id}/offers` for `{"offers":[{"offer_id":"…","order_id":"…"}]}`. Post an empty JSON object to `/api/riders/{id}/offers/{offerId}/accept` within 30 seconds. The assigned rider sends `PICKED_UP` then `DELIVERED` to the status endpoint. Each accepted offer occupies one slot until delivery or cancellation.

7. **Track the order** using the owning customer's token. Start the following command before pickup in another terminal. Replace both placeholders.

   ```sh
   curl -N -H "Authorization: Bearer CUSTOMER_TOKEN" https://tomato-live-moheed07.onrender.com/api/orders/ORDER_ID/track
   ```

   Each SSE data frame contains a fresh order snapshot with `status`, `rider_location` and `eta_seconds`. The first snapshot is immediate. The stream closes on delivery or cancellation. Reconnect for a current snapshot after a timeout. Use `GET /api/orders/{id}/history` to inspect the ordered event timeline.

8. **Ask support** with the customer token at `POST /api/support/ask` using `{"order_id":"…","question":"Why is it late?"}` or `"Where is my order?"`. The response includes the answer, classification, status and tools used. A local intent classifier and database lookups run without an external model account.

An admin can obtain a JWT through `POST /api/admin/token` with the private `X-Admin-Key` header and inspect `GET /api/admin/orders/{id}/delay`. Customers can cancel PLACED and ACCEPTED orders. Restaurants and administrators can also cancel READY orders. Administrators may perform legal transitions. Pickup requires an assigned rider. Delivered and cancelled orders are terminal.

## Reproduce the checks

With the environment set above, run against a dedicated test deployment or local instance.

```sh
node scripts/check.mjs --timeout
node scripts/offline.mjs
node scripts/simulate.mjs
node scripts/simulate.mjs 300
```

The offline check waits 61 seconds. The simulator creates 100 moving riders and 200 orders by default. The 300-order run has a two-minute deadline. It verifies unique assignments, checks outstanding offers against capacity and drives accepted orders through delivery. Reported ready-to-accept latency includes polling and network time. The load generator sends bursts, so run one simulation at a time.

The [manual GitHub Actions workflow](https://github.com/Moheed07/tomato-live/actions/workflows/live-check.yml) runs the 300-order simulation against the live service from a standard Linux runner. A timed-out offer stays in the simulation until a subsequent offer succeeds.
