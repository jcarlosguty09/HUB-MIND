begin;
create table public.athlete_injuries (
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null references public.organizations(id),
 athlete_id uuid not null references auth.users(id),
 body_area text not null check(length(trim(body_area)) between 1 and 120),
 status text not null default 'active' check(status in ('active','resolved')),
 created_by uuid not null references auth.users(id),
 created_at timestamptz not null default now()
);
create table public.athlete_injury_notes (
 id uuid primary key default gen_random_uuid(),
 injury_id uuid not null references public.athlete_injuries(id),
 author_id uuid not null references auth.users(id),
 note text not null check(length(trim(note)) between 1 and 2000),
 pain integer check(pain between 0 and 10),
 created_at timestamptz not null default now()
);
create index on public.athlete_injuries(organization_id,athlete_id,status);
create index on public.athlete_injury_notes(injury_id,created_at);
alter table public.athlete_injuries enable row level security;
alter table public.athlete_injury_notes enable row level security;
revoke all on public.athlete_injuries,public.athlete_injury_notes from public,anon,authenticated;
create function public.a360_allowed(p_org uuid,p_athlete uuid) returns boolean language sql stable security definer set search_path=public,pg_temp as $$
 select exists(select 1 from public.organization_members t where t.organization_id=p_org and t.user_id=p_athlete and t.is_active)
 and exists(select 1 from public.organization_members a where a.organization_id=p_org and a.user_id=auth.uid() and a.is_active and (a.user_id=p_athlete or a.role in ('coach','admin','master_admin')))
$$;
create function public.a360_list(p_org uuid,p_athletes uuid[]) returns jsonb language sql stable security definer set search_path=public,pg_temp as $$
 select coalesce(jsonb_agg(to_jsonb(i)||jsonb_build_object('notes',coalesce((select jsonb_agg(to_jsonb(n)||jsonb_build_object('author_name',coalesce(p.full_name,'Usuario')) order by n.created_at desc) from public.athlete_injury_notes n left join public.profiles p on p.id=n.author_id where n.injury_id=i.id),'[]'::jsonb)) order by i.created_at desc),'[]'::jsonb)
 from public.athlete_injuries i where i.organization_id=p_org and i.athlete_id=any(p_athletes) and public.a360_allowed(p_org,i.athlete_id)
$$;
create function public.a360_report(p_org uuid,p_athlete uuid,p_area text,p_note text,p_pain integer default null) returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
 declare v_id uuid;
 begin
 if not public.a360_allowed(p_org,p_athlete) then raise exception 'Acceso denegado'; end if;
 insert into public.athlete_injuries(organization_id,athlete_id,body_area,created_by) values(p_org,p_athlete,trim(p_area),auth.uid()) returning id into v_id;
 insert into public.athlete_injury_notes(injury_id,author_id,note,pain) values(v_id,auth.uid(),trim(p_note),p_pain);
 return v_id;
 end $$;
create function public.a360_note(p_id uuid,p_note text,p_pain integer default null,p_resolve boolean default false) returns void language plpgsql security definer set search_path=public,pg_temp as $$
 declare i public.athlete_injuries%rowtype;
 begin
 select * into i from public.athlete_injuries where id=p_id for update;
 if not found or not public.a360_allowed(i.organization_id,i.athlete_id) then raise exception 'Acceso denegado'; end if;
 if i.status<>'active' then raise exception 'Reporte cerrado'; end if;
 insert into public.athlete_injury_notes(injury_id,author_id,note,pain) values(p_id,auth.uid(),case when p_resolve then 'Cierre: '||trim(p_note) else trim(p_note) end,p_pain);
 if p_resolve then update public.athlete_injuries set status='resolved' where id=p_id; end if;
 end $$;
revoke all on function public.a360_allowed(uuid,uuid),public.a360_list(uuid,uuid[]),public.a360_report(uuid,uuid,text,text,integer),public.a360_note(uuid,text,integer,boolean) from public,anon,authenticated;
grant execute on function public.a360_list(uuid,uuid[]),public.a360_report(uuid,uuid,text,text,integer),public.a360_note(uuid,text,integer,boolean) to authenticated;
commit;