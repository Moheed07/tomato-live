-- Keep the queue and reservation changes together on the database server.
-- Each call locks at most eight orders. The caller publishes changes after commit.
create function dispatch_batch(radius_m integer)
returns setof uuid language plpgsql as $$
declare
    job record;
    candidate record;
    expired_rider uuid;
    deadline timestamptz;
begin
    for job in
        select o.id, ll_to_earth(r.lat,r.lng) as origin
        from dispatch_jobs j
        join orders o on o.id=j.order_id
        join actors r on r.id=o.restaurant_id
        where j.due_at <= now() and o.status='READY' and o.rider_id is null
        order by j.due_at, j.order_id
        limit 8 for update of o skip locked
    loop
        update offers set state='EXPIRED'
        where order_id=job.id and state='OPEN' and expires_at<=clock_timestamp()
        returning rider_id into expired_rider;
        if found then
            insert into history(order_id,event,rider_id) values (job.id,'OFFER_EXPIRED',expired_rider);
        end if;

        -- Reserve a real slot while the rider decides. Try fresh riders by distance first.
        select a.id, available.slot, earth_distance(job.origin,ll_to_earth(a.lat,a.lng)) as metres
        into candidate
        from actors a
        cross join lateral (
            select s as slot from generate_series(1,a.capacity) s
            where not exists (
                select 1 from offers f where f.rider_id=a.id and f.slot=s
                and f.state in ('OPEN','ACCEPTED')
            ) limit 1
        ) available
        where a.role='RIDER' and a.last_seen>clock_timestamp()-interval '60 seconds'
            and earth_box(job.origin,radius_m) @> ll_to_earth(a.lat,a.lng)
            and earth_distance(job.origin,ll_to_earth(a.lat,a.lng))<=radius_m
        order by (select max(f.created_at) from offers f where f.order_id=job.id and f.rider_id=a.id)
            asc nulls first, metres,a.id
        limit 1 for no key update of a skip locked;

        deadline := null;
        if found then
            insert into offers(order_id,rider_id,slot,distance_m)
            values (job.id,candidate.id,candidate.slot,round(candidate.metres)::integer)
            on conflict do nothing returning expires_at into deadline;
            if found then
                insert into history(order_id,event,rider_id) values (job.id,'OFFERED',candidate.id);
            end if;
        end if;

        update dispatch_jobs set due_at=coalesce(deadline,clock_timestamp()+interval '2 seconds')
        where order_id=job.id;
        return next job.id;
    end loop;
end;
$$;
