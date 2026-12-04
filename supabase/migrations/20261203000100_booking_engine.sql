begin;
create table public.booking_schedules (
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null references public.organizations(id),
 service text not null check(service in ('openbox','strength')),
 weekday int not null check(weekday between 0 and 6),
 start_time time not null, end_time time not null,
 capacity int not null check(capacity > 0),
 external_quota int not null default 0 check(external_quota >= 0 and external_quota <= capacity),
 enabled boolean not null default true,
 check(end_time > start_time),
 unique(organization_id,service,weekday,start_time)
);
create table public.booking_sessions (
 id uuid primary key default gen_random_uuid(),
 schedule_id uuid not null references public.booking_schedules(id),
 local_day date not null,
 starts_at timestamptz not null, ends_at timestamptz not null,
 capacity int not null check(capacity > 0),
 external_quota int not null check(external_quota between 0 and capacity),
 blocked boolean not null default false,
 unique(schedule_id,local_day)
);
create table public.bookings (
 id uuid primary key default gen_random_uuid(),
 session_id uuid not null references public.booking_sessions(id),
 user_id uuid references auth.users(id),
 guest_name text, guest_channel text,
 status text not null default 'confirmed' check(status in ('confirmed','cancelled','attended','no_show')),
 created_by uuid not null references auth.users(id),
 created_at timestamptz not null default now(),
 check((user_id is not null and guest_name is null and guest_channel is null) or
 (user_id is null and nullif(btrim(guest_name),'') is not null and nullif(btrim(guest_channel),'') is not null))
);
create unique index booking_one_user_session on public.bookings(session_id,user_id) where status <> 'cancelled';
create table public.booking_audit (
 id bigint generated always as identity primary key,
 booking_id uuid not null references public.bookings(id),
 actor uuid not null, action text not null, occurred_at timestamptz not null default now()
);
alter table public.booking_schedules enable row level security;
alter table public.booking_sessions enable row level security;
alter table public.bookings enable row level security;
alter table public.booking_audit enable row level security;
revoke all on public.booking_schedules,public.booking_sessions,public.bookings,public.booking_audit from public,anon,authenticated;
-- Explicit organization scope, no client-supplied role.
create function public.booking_is_staff(p_org uuid) returns boolean
language sql stable security definer set search_path=pg_catalog as $$
 select exists(select 1 from public.organization_members m where m.organization_id=p_org and m.user_id=auth.uid() and m.is_active and m.role::text in ('admin','master_admin','coach'))
$$;
create function public.booking_is_member(p_org uuid) returns boolean
language sql stable security definer set search_path=pg_catalog as $$
 select exists(select 1 from public.organization_members m where m.organization_id=p_org and m.user_id=auth.uid() and m.is_active)
 and exists(select 1 from public.member_memberships m where m.organization_id=p_org and m.user_id=auth.uid() and m.status::text='active' and m.starts_at<=(now() at time zone 'America/Mexico_City')::date and (m.expires_at is null or m.expires_at>=(now() at time zone 'America/Mexico_City')::date))
$$;
create function public.booking_list(p_org uuid,p_day date) returns table(session_id uuid,service text,starts_at timestamptz,ends_at timestamptz,capacity int,member_available int,external_available int,my_booking uuid,blocked boolean)
language plpgsql security definer set search_path=pg_catalog as $$
begin
 if not (public.booking_is_staff(p_org) or public.booking_is_member(p_org)) then raise exception 'Acceso denegado'; end if;
 if p_day is null or p_day not between (now() at time zone 'America/Mexico_City')::date and (now() at time zone 'America/Mexico_City')::date+7 then raise exception 'Fecha fuera de rango'; end if;
 insert into public.booking_sessions(schedule_id,local_day,starts_at,ends_at,capacity,external_quota)
 select s.id,p_day,(p_day+s.start_time) at time zone 'America/Mexico_City',(p_day+s.end_time) at time zone 'America/Mexico_City',s.capacity,s.external_quota
 from public.booking_schedules s where s.organization_id=p_org and s.enabled and s.weekday=extract(dow from p_day)
 on conflict(schedule_id,local_day) do nothing;
 return query select x.id,s.service,x.starts_at,x.ends_at,x.capacity,
 greatest(0,least(x.capacity-c.total,case when x.starts_at-now()>interval '2 hours' then x.capacity-x.external_quota-c.members else x.capacity-c.total end)),
 greatest(0,least(x.capacity-c.total,x.external_quota-c.guests)),
 (select b.id from public.bookings b where b.session_id=x.id and b.user_id=auth.uid() and b.status='confirmed'),(x.blocked or not s.enabled)
 from public.booking_sessions x join public.booking_schedules s on s.id=x.schedule_id
 cross join lateral(select count(*)::int total,count(*) filter(where b.user_id is not null)::int members,count(*) filter(where b.user_id is null)::int guests from public.bookings b where b.session_id=x.id and b.status<>'cancelled') c
 where s.organization_id=p_org and x.local_day=p_day order by x.starts_at;
end $$;
create function public.booking_reserve(p_session uuid,p_guest_name text default null,p_guest_channel text default null) returns uuid
language plpgsql security definer set search_path=pg_catalog as $$
declare x public.booking_sessions%rowtype; s public.booking_schedules%rowtype; n int; members int; guests int; result_id uuid; external boolean:=p_guest_name is not null;
begin
 select * into x from public.booking_sessions where id=p_session;
 if not found then raise exception 'Horario inexistente'; end if;
 select * into s from public.booking_schedules where id=x.schedule_id;
 if external then
 if not public.booking_is_staff(s.organization_id) or s.service<>'strength' or nullif(btrim(p_guest_name),'') is null or nullif(btrim(p_guest_channel),'') is null then raise exception 'Visitante no autorizado'; end if;
 else
 if p_guest_channel is not null or not public.booking_is_member(s.organization_id) then raise exception 'Membresía activa requerida'; end if;
 perform pg_advisory_xact_lock(hashtextextended(s.organization_id::text||':'||auth.uid()::text||':'||x.local_day::text,0));
 end if;
 select * into x from public.booking_sessions where id=p_session for update;
 if x.blocked or not s.enabled or x.starts_at<=clock_timestamp() or x.starts_at>clock_timestamp()+interval '24 hours' then raise exception 'Horario no disponible'; end if;
 if not external and s.service='openbox' and exists(select 1 from public.bookings b join public.booking_sessions y on y.id=b.session_id join public.booking_schedules z on z.id=y.schedule_id where b.user_id=auth.uid() and b.status<>'cancelled' and y.local_day=x.local_day and z.organization_id=s.organization_id and z.service='openbox') then raise exception 'Solo un bloque de Open Box al día'; end if;
 select count(*),count(*) filter(where user_id is not null),count(*) filter(where user_id is null) into n,members,guests from public.bookings where session_id=x.id and status<>'cancelled';
 if n>=x.capacity or (external and guests>=x.external_quota) or (not external and x.starts_at-clock_timestamp()>interval '2 hours' and members>=x.capacity-x.external_quota) then raise exception 'Cupo completo'; end if;
 insert into public.bookings(session_id,user_id,guest_name,guest_channel,created_by) values(x.id,case when external then null else auth.uid() end,p_guest_name,p_guest_channel,auth.uid()) returning id into result_id;
 insert into public.booking_audit(booking_id,actor,action) values(result_id,auth.uid(),'confirmed');
 return result_id;
end $$;
create function public.booking_set_status(p_booking uuid,p_status text) returns void
language plpgsql security definer set search_path=pg_catalog as $$
declare b public.bookings%rowtype; x public.booking_sessions%rowtype; org uuid; staff boolean;
begin
 select * into b from public.bookings where id=p_booking;
 if not found then raise exception 'Reserva inexistente'; end if;
 select * into x from public.booking_sessions where id=b.session_id for update;
 select organization_id into org from public.booking_schedules where id=x.schedule_id;
 staff:=public.booking_is_staff(org);
 if not staff and (b.user_id is distinct from auth.uid() or auth.uid() is null or p_status<>'cancelled' or x.starts_at-clock_timestamp()<interval '2 hours') then raise exception 'Cambio no autorizado'; end if;
 select * into b from public.bookings where id=p_booking for update;
 if b.status<>'confirmed' or p_status is null or p_status not in ('cancelled','attended','no_show') or (p_status='no_show' and clock_timestamp()<x.ends_at) or (p_status='attended' and clock_timestamp()<x.starts_at) then raise exception 'Transición inválida'; end if;
 update public.bookings set status=p_status where id=b.id;
 insert into public.booking_audit(booking_id,actor,action) values(b.id,auth.uid(),p_status);
end $$;
create function public.booking_roster(p_session uuid) returns setof public.bookings
language plpgsql security definer set search_path=pg_catalog as $$
begin
 if not exists(select 1 from public.booking_sessions x join public.booking_schedules s on s.id=x.schedule_id where x.id=p_session and public.booking_is_staff(s.organization_id)) then raise exception 'Acceso denegado'; end if;
 return query select * from public.bookings where session_id=p_session order by created_at;
end $$;
revoke all on function public.booking_is_staff(uuid),public.booking_is_member(uuid),public.booking_list(uuid,date),public.booking_reserve(uuid,text,text),public.booking_set_status(uuid,text),public.booking_roster(uuid) from public,anon,authenticated;
grant execute on function public.booking_list(uuid,date),public.booking_reserve(uuid,text,text),public.booking_set_status(uuid,text),public.booking_roster(uuid) to authenticated;
insert into public.booking_schedules(organization_id,service,weekday,start_time,end_time,capacity,external_quota)
select 'e775f0f4-30e7-48e1-805c-1cd06d85248e'::uuid,'openbox',d,make_time(h,0,0),make_time(h+2,0,0),7,0 from generate_series(1,5) d cross join generate_series(6,18,2) h
union all select 'e775f0f4-30e7-48e1-805c-1cd06d85248e'::uuid,'openbox',6,time '06:00',time '08:00',7,0
union all select 'e775f0f4-30e7-48e1-805c-1cd06d85248e'::uuid,'openbox',0,time '09:00',time '11:00',7,0
union all select 'e775f0f4-30e7-48e1-805c-1cd06d85248e'::uuid,'strength',d,(case when d in (1,3,5) then time '06:00' else time '17:00' end)+i*interval '40 minutes',(case when d in (1,3,5) then time '06:00' else time '17:00' end)+(i+1)*interval '40 minutes',5,2 from generate_series(1,5) d cross join generate_series(0,4) i;
commit;
