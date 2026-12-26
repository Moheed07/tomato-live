create extension if not exists cube;
create extension if not exists earthdistance;

create table actors (
    id uuid primary key default gen_random_uuid(),
    role text not null check (role in ('CUSTOMER','RESTAURANT','RIDER','ADMIN')),
    lat double precision not null check (lat between -90 and 90),
    lng double precision not null check (lng between -180 and 180),
    capacity integer not null default 0 check (capacity between 0 and 20),
    last_seen timestamptz
);
create index nearby_riders on actors using gist (ll_to_earth(lat,lng)) where role='RIDER';

create table orders (
    id uuid primary key default gen_random_uuid(),
    customer_id uuid not null references actors,
    restaurant_id uuid not null references actors,
    drop_lat double precision not null,
    drop_lng double precision not null,
    rider_id uuid references actors,
    total numeric(14,2) not null check (total > 0),
    status text not null default 'PLACED'
        check (status in ('PLACED','ACCEPTED','READY','PICKED_UP','DELIVERED','CANCELLED')),
    idem_key text not null,
    paid_at timestamptz,
    created_at timestamptz not null default clock_timestamp(),
    updated_at timestamptz not null default clock_timestamp(),
    unique(customer_id,idem_key)
);
create index rider_work on orders(rider_id) where status in ('READY','PICKED_UP');

create table payments (
    event_id text primary key,
    order_id uuid unique not null references orders,
    received_at timestamptz not null default clock_timestamp()
);

create table dispatch_jobs (
    order_id uuid primary key references orders,
    due_at timestamptz not null default clock_timestamp()
);
create index runnable on dispatch_jobs(due_at);

create table offers (
    id uuid primary key default gen_random_uuid(),
    order_id uuid not null references orders,
    rider_id uuid not null references actors,
    slot integer not null check (slot > 0),
    distance_m integer not null,
    state text not null default 'OPEN' check (state in ('OPEN','ACCEPTED','EXPIRED','RELEASED')),
    created_at timestamptz not null default clock_timestamp(),
    expires_at timestamptz not null default clock_timestamp() + interval '30 seconds'
);
create unique index one_live_offer on offers(order_id) where state in ('OPEN','ACCEPTED');
create unique index one_slot on offers(rider_id,slot) where state in ('OPEN','ACCEPTED');
create index attempts on offers(order_id, rider_id, created_at);

create table history (
    seq bigserial primary key,
    order_id uuid not null references orders,
    event text not null,
    rider_id uuid references actors,
    recorded_at timestamptz not null default clock_timestamp()
);
create index timeline on history(order_id,seq);
