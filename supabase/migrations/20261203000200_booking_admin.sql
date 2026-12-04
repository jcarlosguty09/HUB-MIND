begin;
-- Staff may block a concrete session; existing bookings are preserved for explicit cancellation.
create function public.booking_block(p_session uuid,p_blocked boolean) returns void
language plpgsql security definer set search_path=pg_catalog as $$
begin
 if p_blocked is null or not exists(select 1 from public.booking_sessions x join public.booking_schedules s on s.id=x.schedule_id where x.id=p_session and public.booking_is_staff(s.organization_id)) then raise exception 'Acceso denegado'; end if;
 update public.booking_sessions set blocked=p_blocked where id=p_session;
end $$;
create function public.booking_staff_schedules(p_org uuid) returns setof public.booking_schedules
language plpgsql security definer set search_path=pg_catalog as $$
begin
 if not public.booking_is_staff(p_org) then raise exception 'Acceso denegado'; end if;
 return query select * from public.booking_schedules where organization_id=p_org order by service,weekday,start_time;
end $$;
-- Existing materialized sessions retain their original times and capacity.
create function public.booking_edit_schedule(p_id uuid,p_start time,p_end time,p_enabled boolean) returns void
language plpgsql security definer set search_path=pg_catalog as $$
declare s public.booking_schedules%rowtype;
begin
 select * into s from public.booking_schedules where id=p_id for update;
 if not found or not public.booking_is_staff(s.organization_id) then raise exception 'Acceso denegado'; end if;
 if p_start is null or p_end is null or p_enabled is null or p_end-p_start<>(case when s.service='openbox' then interval '120 minutes' else interval '40 minutes' end) then raise exception 'Duración inválida'; end if;
 perform pg_advisory_xact_lock(hashtextextended(s.organization_id::text||':schedule:'||s.service||':'||s.weekday::text,0));
 if p_enabled and exists(select 1 from public.booking_schedules t where t.id<>s.id and t.organization_id=s.organization_id and t.service=s.service and t.weekday=s.weekday and t.enabled and t.start_time<p_end and t.end_time>p_start) then raise exception 'Horario superpuesto'; end if;
 update public.booking_schedules set start_time=p_start,end_time=p_end,enabled=p_enabled where id=p_id;
end $$;
create function public.booking_roster_named(p_session uuid) returns table(id uuid,display_name text,guest_channel text,status text)
language plpgsql security definer set search_path=pg_catalog as $$
begin
 if not exists(select 1 from public.booking_sessions x join public.booking_schedules s on s.id=x.schedule_id where x.id=p_session and public.booking_is_staff(s.organization_id)) then raise exception 'Acceso denegado'; end if;
 return query select b.id,coalesce(b.guest_name,p.full_name,b.user_id::text),b.guest_channel,b.status from public.bookings b left join public.profiles p on p.id=b.user_id where b.session_id=p_session order by b.created_at;
end $$;
revoke all on function public.booking_block(uuid,boolean),public.booking_staff_schedules(uuid),public.booking_edit_schedule(uuid,time,time,boolean),public.booking_roster_named(uuid) from public,anon,authenticated;
grant execute on function public.booking_block(uuid,boolean),public.booking_staff_schedules(uuid),public.booking_edit_schedule(uuid,time,time,boolean),public.booking_roster_named(uuid) to authenticated;
create function public.booking_capacity(p_session uuid,p_capacity int,p_external int) returns void
language plpgsql security definer set search_path=pg_catalog as $booking$
declare x public.booking_sessions%rowtype; s public.booking_schedules%rowtype; n int; g int; m int;
begin
 select * into x from public.booking_sessions where id=p_session for update;
 if not found then raise exception 'Horario inexistente'; end if;
 select * into s from public.booking_schedules where id=x.schedule_id;
 if not public.booking_is_staff(s.organization_id) then raise exception 'Acceso denegado'; end if;
 if p_capacity is null or p_external is null or p_capacity<1 or p_capacity>(case when s.service='openbox' then 7 else 5 end) or p_external<0 or p_external>least(p_capacity,case when s.service='openbox' then 0 else 2 end) then raise exception 'Capacidad inválida'; end if;
 select count(*),count(*) filter(where user_id is null),count(*) filter(where user_id is not null) into n,g,m from public.bookings where session_id=x.id and status<>'cancelled';
 if n>p_capacity or g>p_external or (x.starts_at-clock_timestamp()>interval '2 hours' and m>p_capacity-p_external) then raise exception 'Existen reservas incompatibles'; end if;
 update public.booking_sessions set capacity=p_capacity,external_quota=p_external where id=x.id;
end $booking$;
revoke all on function public.booking_capacity(uuid,int,int) from public,anon,authenticated;
grant execute on function public.booking_capacity(uuid,int,int) to authenticated;
commit;
