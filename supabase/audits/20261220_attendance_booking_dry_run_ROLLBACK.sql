-- ROLLBACK ONLY: compile and validate DDL from the current draft migrations.
-- This briefly takes schema locks. Run only at a quiet time; aborts if busy.
-- Copy and execute this ENTIRE file as one query, never in sections.
-- Foundation blob: 4d2696991271e895823d81e9790ec26215538d8f
-- Engine blob: aa8fa2889e60ee1d2ed47b4ed60acd88f78ae5a0
-- No application rows are inserted, modified, or deleted by this dry-run.
begin;
set local lock_timeout = '3s';
set local statement_timeout = '45s';

do $$
begin
 if exists(select 1 from information_schema.columns
  where table_schema='public' and table_name='checkins'
  and column_name in ('attendance_v2','booking_session_id','booking_id')) then
   raise exception 'Dry-run expects the original schema; check existing migration state first';
 end if;
 if exists(select 1 from public.checkins
   where user_id is not null and assigned_class_id is not null
   group by organization_id,user_id,checkin_date,assigned_class_id having count(*)>1) then
   raise exception 'Hay asistencias históricas duplicadas';
 end if;
end $$;

-- FOUNDATION
alter table public.checkins
 add column if not exists booking_session_id uuid references public.booking_sessions(id),
 add column if not exists booking_id uuid references public.bookings(id);
do $$ begin
 if not exists(select 1 from pg_constraint where conrelid='public.checkins'::regclass and conname='checkins_booking_identity_check') then
  alter table public.checkins add constraint checkins_booking_identity_check check (booking_id is null or booking_session_id is not null);
 end if;
end $$;
create unique index if not exists checkins_unique_booking on public.checkins(booking_id) where booking_id is not null;
create unique index if not exists checkins_unique_booking_session_user on public.checkins(organization_id,user_id,booking_session_id) where user_id is not null and booking_session_id is not null;
-- Regular-class uniqueness must be introduced after checking historical duplicates.
-- Do not remove daily guard until ingestion, assignment and credit processing are switched together.

-- ENGINE
alter table public.checkins
 add column if not exists attendance_pending boolean not null default false,
 add column if not exists attendance_v2 boolean not null default false,
 add column if not exists booking_service text,
 add column if not exists booking_starts_at timestamptz,
 add column if not exists attendance_credit_result jsonb;

do $$
begin
 if exists(
   select 1 from public.checkins c left join public.bookings b on b.id=c.booking_id
   left join public.booking_sessions x on x.id=c.booking_session_id
   left join public.booking_schedules s on s.id=x.schedule_id
   where (c.booking_id is not null or c.booking_session_id is not null)
   and (b.id is null or x.id is null or s.id is null or b.session_id is distinct from x.id
    or b.status is distinct from 'attended' or b.user_id is distinct from c.user_id
    or c.organization_id is distinct from s.organization_id or c.checkin_date is distinct from x.local_day)
 ) then raise exception 'Existen vínculos históricos de reserva incompatibles; revisar antes de migrar'; end if;
end $$;

-- Fail closed rather than silently deduplicate historical attendance.
create unique index if not exists checkins_unique_scheduled_class_user
 on public.checkins(organization_id,user_id,checkin_date,assigned_class_id)
 where user_id is not null and assigned_class_id is not null;

-- A booking has exactly one identity; class_schedule is optional for booking
-- slots not present in the regular class schedule.
create or replace function public.validate_attendance_identity()
returns trigger language plpgsql security definer set search_path=pg_catalog as $$
declare
  v_date date;
  v_booking public.bookings%rowtype;
  v_session public.booking_sessions%rowtype;
  v_schedule public.booking_schedules%rowtype;
  v_class public.class_schedule%rowtype;
  v_class_changed boolean;
begin
  v_date := (new.timestamp at time zone 'America/Mexico_City')::date;
  if tg_op='UPDATE' then
    new.attendance_v2:=old.attendance_v2 or new.assigned_class_id is distinct from old.assigned_class_id or new.booking_id is distinct from old.booking_id;
    v_class_changed := new.assigned_class_id is distinct from old.assigned_class_id;
    if old.booking_id is not null and (
      new.booking_id is distinct from old.booking_id
      or new.booking_session_id is distinct from old.booking_session_id
      or new.assigned_class_id is distinct from old.assigned_class_id
      or new.user_id is distinct from old.user_id
      or new.organization_id is distinct from old.organization_id
      or v_date is distinct from old.checkin_date
    ) then
      raise exception 'La asistencia de una reserva solo se corrige eliminándola y reabriendo la reserva';
    end if;
    if old.assigned_class_id is not null and new.assigned_class_id is null then
      raise exception 'Para retirar una asistencia confirmada, elimina el check-in y devuelve su crédito';
    end if;
    if old.user_id is not null and (old.assigned_class_id is not null or not old.attendance_pending)
       and (new.user_id is distinct from old.user_id or new.organization_id is distinct from old.organization_id
            or v_date is distinct from old.checkin_date) then
      raise exception 'No se puede cambiar el socio, organización o fecha de una asistencia registrada';
    end if;
  else
    new.attendance_v2:=true;
    v_class_changed := new.assigned_class_id is not null;
  end if;

  if (new.booking_id is null) <> (new.booking_session_id is null) then
    raise exception 'Reserva y sesión deben estar vinculadas juntas';
  end if;
  if new.booking_id is not null then
    select * into v_booking from public.bookings where id=new.booking_id;
    select * into v_session from public.booking_sessions where id=new.booking_session_id;
    select * into v_schedule from public.booking_schedules where id=v_session.schedule_id;
    if v_booking.id is null or v_session.id is null or v_schedule.id is null
       or v_booking.session_id is distinct from v_session.id
       or v_booking.status is distinct from 'attended'
       or v_booking.user_id is distinct from new.user_id
       or v_schedule.organization_id is distinct from new.organization_id
       or v_session.local_day is distinct from v_date then
      raise exception 'Identidad de asistencia y reserva incompatibles';
    end if;
    if tg_op='INSERT' then
      if not public.booking_is_staff(new.organization_id) then raise exception 'Acceso denegado'; end if;
      new.assigned_class_by:=auth.uid();
      new.assigned_class_at:=now();
    elsif old.booking_id is null then
      if not public.booking_is_staff(new.organization_id) then raise exception 'Acceso denegado'; end if;
      new.assigned_class_by:=auth.uid();
      new.assigned_class_at:=now();
    end if;
    new.booking_service:=v_schedule.service;
    new.booking_starts_at:=v_session.starts_at;
    new.attendance_pending:=false;
  else
    new.booking_service:=null;
    new.booking_starts_at:=null;
    if tg_op='INSERT' then
      new.attendance_pending:=new.assigned_class_id is null;
    elsif new.assigned_class_id is not null then
      new.attendance_pending:=false;
    else
      -- Legacy unassigned records keep historical debit/report semantics.
      -- Pending new arrivals cannot be marked attended by setting a flag.
      new.attendance_pending:=old.attendance_pending;
    end if;
  end if;

  if v_class_changed and new.assigned_class_id is not null then
    if not public.booking_is_staff(new.organization_id) then raise exception 'Acceso denegado'; end if;
    select * into v_class from public.class_schedule where id=new.assigned_class_id;
    if v_class.id is null or v_class.organization_id is distinct from new.organization_id
       or v_date is null or v_class.day_of_week is distinct from extract(dow from v_date)::int then
      raise exception 'La clase no corresponde a la organización y fecha';
    end if;
    if ((v_date+v_class.start_time) at time zone 'America/Mexico_City') > clock_timestamp() then
      raise exception 'La clase todavía no ha iniciado';
    end if;
    if new.booking_id is null and v_class.class_type='strength' and exists(
      select 1 from public.booking_schedules s
      where s.organization_id=new.organization_id and s.service='strength'
      and s.weekday=v_class.day_of_week and s.start_time=v_class.start_time and s.enabled
    ) then
      raise exception 'Confirma esta sesión de Strength Lab desde Reservas';
    end if;
    if new.booking_id is not null and (
      v_class.class_type is distinct from v_schedule.service
      or v_class.start_time is distinct from (v_session.starts_at at time zone 'America/Mexico_City')::time
    ) then raise exception 'La clase no corresponde al horario de reserva'; end if;
    new.assigned_class_by:=auth.uid();
    new.assigned_class_at:=now();
  end if;
  return new;
end $$;
revoke all on function public.validate_attendance_identity() from public,anon,authenticated;

drop trigger if exists zz_attendance_identity on public.checkins;
create trigger zz_attendance_identity before insert or update of assigned_class_id,booking_id,booking_session_id,user_id,organization_id,"timestamp",attendance_pending,attendance_v2,booking_service,booking_starts_at
 on public.checkins for each row execute function public.validate_attendance_identity();

-- Reuse the currently deployed duplicate protection, membership processor and
-- refund function (patched below). The physical reader's unique key stays intact.
CREATE OR REPLACE FUNCTION public.prevent_duplicate_daily_checkin()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE
    v_date date;
    v_existing public.checkins%ROWTYPE;
BEGIN

    IF NEW.user_id IS NULL
       OR NEW.organization_id IS NULL
       OR NEW.timestamp IS NULL THEN
        RETURN NEW;
    END IF;

    -- Calcular fecha sin depender de la columna generada.
    v_date := (
        NEW.timestamp AT TIME ZONE 'America/Mexico_City'
    )::date;

    -- Proteger contra inserciones simultáneas.
    PERFORM pg_advisory_xact_lock(
        hashtextextended(
            NEW.organization_id::text || ':' ||
            NEW.user_id::text || ':' ||
            v_date::text,
            0
        )
    );

    -- Explicit, staff-confirmed class/session identities are not door scans.
    -- Their partial unique indexes protect retries independently of the daily
    -- biometric index. The preceding identity trigger validates authorization.
    IF NEW.assigned_class_id IS NOT NULL OR NEW.booking_session_id IS NOT NULL THEN
        RETURN NEW;
    END IF;

    SELECT c.*
    INTO v_existing
    FROM public.checkins c
    WHERE c.organization_id = NEW.organization_id
      AND c.user_id = NEW.user_id
      AND c.checkin_date = v_date
    ORDER BY c.timestamp ASC NULLS LAST, c.id
    LIMIT 1
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN NEW;
    END IF;

    -- Auditar el intento duplicado.
    INSERT INTO private.checkin_duplicate_events (
        organization_id,
        user_id,
        checkin_date,
        existing_checkin_id,
        incoming_checkin
    )
    VALUES (
        NEW.organization_id,
        NEW.user_id,
        v_date,
        v_existing.id,
        to_jsonb(NEW) ||
        jsonb_build_object('checkin_date', v_date)
    );

    -- Enriquecer el registro manual con evidencia biométrica.
    IF v_existing.is_manual IS TRUE
       AND NEW.is_manual IS NOT TRUE
       AND NEW.verify_type = 'face'
       AND NEW.zk_user_id IS NOT NULL
       AND NOT EXISTS (
           SELECT 1
           FROM public.checkins c
           WHERE c.organization_id = NEW.organization_id
             AND c.zk_user_id = NEW.zk_user_id
             AND c.checkin_date = v_date
             AND c.id <> v_existing.id
       )
    THEN

        UPDATE public.checkins
        SET
            zk_user_id = NEW.zk_user_id,
            verify_type = NEW.verify_type,
            device_sn = NEW.device_sn,
            raw_data = NEW.raw_data,
            is_manual = false
        WHERE id = v_existing.id
          AND organization_id = NEW.organization_id;

    END IF;

    -- No insertar otra asistencia ni consumir otro crédito.
    RETURN NULL;

END;
$function$;

CREATE OR REPLACE FUNCTION public.process_membership_checkin(p_checkin_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_checkin public.checkins%rowtype;
  v_membership public.member_memberships%rowtype;
  v_plan public.membership_plans%rowtype;

  v_local_date date;
  v_balance integer := 0;
  v_existing_consumption uuid;
begin

  -- ----------------------------------------------------------
  -- 1. Obtener check-in
  -- ----------------------------------------------------------
  select *
  into v_checkin
  from public.checkins
  where id = p_checkin_id
  for update;

  if v_checkin.id is null then
    return jsonb_build_object(
      'processed', false,
      'action', 'none',
      'reason', 'checkin_not_found'
    );
  end if;


  -- ----------------------------------------------------------
  -- 2. Check-in sin usuario vinculado
  -- ----------------------------------------------------------
  if v_checkin.user_id is null then
    return jsonb_build_object(
      'processed', false,
      'action', 'none',
      'reason', 'unidentified_user',
      'checkin_id', v_checkin.id
    );
  end if;


  if v_checkin.attendance_pending then
    return jsonb_build_object('processed',false,'action','none','reason','pending_class');
  end if;

  -- ----------------------------------------------------------
  -- 3. Fecha local del check-in
  -- ----------------------------------------------------------
  v_local_date :=
    (coalesce(v_checkin.timestamp, now())
      at time zone 'America/Mexico_City')::date;


  -- ----------------------------------------------------------
  -- 4. Buscar membresía vigente PARA LA FECHA DEL CHECK-IN
  -- ----------------------------------------------------------
  select mm.*
  into v_membership
  from public.member_memberships mm
  where mm.organization_id = v_checkin.organization_id
    and mm.user_id = v_checkin.user_id
    and mm.status = 'active'
    and mm.starts_at <= v_local_date
    and (
      mm.expires_at is null
      or mm.expires_at >= v_local_date
    )
  order by
    mm.expires_at desc nulls first,
    mm.created_at desc
  limit 1;


  if v_membership.id is null then
    return jsonb_build_object(
      'processed', true,
      'action', 'warning',
      'reason', 'no_active_membership',
      'checkin_id', v_checkin.id,
      'user_id', v_checkin.user_id
    );
  end if;


  -- ----------------------------------------------------------
  -- 5. Obtener plan
  -- ----------------------------------------------------------
  select *
  into v_plan
  from public.membership_plans
  where id = v_membership.plan_id
    and organization_id = v_checkin.organization_id
  limit 1;


  if v_plan.id is null then
    return jsonb_build_object(
      'processed', true,
      'action', 'warning',
      'reason', 'membership_plan_missing',
      'checkin_id', v_checkin.id,
      'membership_id', v_membership.id
    );
  end if;


  -- ==========================================================
  -- UNLIMITED
  -- No hay nada que consumir.
  -- ==========================================================
  if v_plan.access_type = 'unlimited' then

    return jsonb_build_object(
      'processed', true,
      'action', 'allow',
      'reason', 'unlimited',
      'checkin_id', v_checkin.id,
      'membership_id', v_membership.id,
      'plan_name', v_plan.name
    );

  end if;


  -- ==========================================================
  -- WEEKLY FREQUENCY
  -- El propio check-in ya queda como evidencia de ese día.
  -- No existe saldo que descontar.
  -- ==========================================================
  if v_plan.access_type = 'weekly_frequency' then

    return jsonb_build_object(
      'processed', true,
      'action', 'allow',
      'reason', 'weekly_frequency_recorded',
      'checkin_id', v_checkin.id,
      'membership_id', v_membership.id,
      'plan_name', v_plan.name,
      'weekly_limit', v_plan.weekly_limit
    );

  end if;


  -- ==========================================================
  -- CLASS PACK
  -- ==========================================================
  if v_plan.access_type = 'class_pack' then

    -- --------------------------------------------------------
    -- 6. ¿Este check-in ya consumió crédito?
    -- --------------------------------------------------------
    select l.id
    into v_existing_consumption
    from public.membership_credit_ledger l
    where l.checkin_id = v_checkin.id
      and l.transaction_type = 'checkin'
    limit 1;


    if v_existing_consumption is not null then

      select coalesce(sum(quantity), 0)::integer
      into v_balance
      from public.membership_credit_ledger
      where membership_id = v_membership.id;

      return jsonb_build_object(
        'processed', true,
        'action', 'already_processed',
        'reason', 'checkin_credit_already_consumed',
        'checkin_id', v_checkin.id,
        'membership_id', v_membership.id,
        'credit_balance', v_balance
      );

    end if;


    -- --------------------------------------------------------
    -- 7. Bloqueamos la membresía durante la operación.
    --
    -- Esto evita que dos check-ins concurrentes puedan ver
    -- el mismo último crédito al mismo tiempo.
    -- --------------------------------------------------------
    perform 1
    from public.member_memberships
    where id = v_membership.id
    for update;


    -- --------------------------------------------------------
    -- 8. Calcular saldo actual
    -- --------------------------------------------------------
    select coalesce(sum(quantity), 0)::integer
    into v_balance
    from public.membership_credit_ledger
    where membership_id = v_membership.id;


    -- --------------------------------------------------------
    -- 9. Sin créditos
    --
    -- WARNING MODE:
    -- registramos el check-in, pero NO generamos saldo negativo.
    -- --------------------------------------------------------
    if v_balance <= 0 then

      return jsonb_build_object(
        'processed', true,
        'action', 'warning',
        'reason', 'class_pack_empty',
        'checkin_id', v_checkin.id,
        'membership_id', v_membership.id,
        'plan_name', v_plan.name,
        'credit_balance', v_balance
      );

    end if;


    -- --------------------------------------------------------
    -- 10. Consumir exactamente una clase
    -- --------------------------------------------------------
    insert into public.membership_credit_ledger (
      organization_id,
      membership_id,
      user_id,
      quantity,
      transaction_type,
      checkin_id,
      note
    )
    values (
      v_checkin.organization_id,
      v_membership.id,
      v_checkin.user_id,
      -1,
      'checkin',
      v_checkin.id,
      'Consumo automático por check-in'
    );


    v_balance := v_balance - 1;


    return jsonb_build_object(
      'processed', true,
      'action', 'credit_consumed',
      'reason', 'class_pack_checkin',
      'checkin_id', v_checkin.id,
      'membership_id', v_membership.id,
      'plan_name', v_plan.name,
      'credit_balance', v_balance
    );

  end if;


  -- ----------------------------------------------------------
  -- Tipo inesperado
  -- ----------------------------------------------------------
  return jsonb_build_object(
    'processed', true,
    'action', 'warning',
    'reason', 'unknown_access_type',
    'checkin_id', v_checkin.id,
    'membership_id', v_membership.id,
    'access_type', v_plan.access_type
  );

end;
$function$;

CREATE OR REPLACE FUNCTION public.trigger_process_membership_checkin()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin

  -- Solo procesamos check-ins vinculados a un usuario.
  -- Las visitas / ZK todavía no vinculados no afectan membresías.
  if new.user_id is not null and new.attendance_v2 and not new.attendance_pending then
    if TG_OP = 'INSERT' then
      update public.checkins set attendance_credit_result = public.process_membership_checkin(new.id) where id=new.id;
    elsif old.attendance_pending or old.user_id is distinct from new.user_id or
          (old.assigned_class_id is null and old.booking_id is null and
           (new.assigned_class_id is not null or new.booking_id is not null)) then
      update public.checkins set attendance_credit_result = public.process_membership_checkin(new.id) where id=new.id;
    end if;
  end if;

  return new;

end;
$function$;

CREATE OR REPLACE FUNCTION public.delete_checkin_v23(p_checkin_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org_id uuid;
  v_role text;
  v_checkin public.checkins%rowtype;
  v_consumption public.membership_credit_ledger%rowtype;
  v_refunded boolean := false;
begin

  v_org_id := public.current_organization_id();

  if v_org_id is null then
    raise exception 'No se encontró organización actual';
  end if;


  select om.role
  into v_role
  from public.organization_members om
  where om.organization_id = v_org_id
    and om.user_id = auth.uid()
    and om.is_active = true
  limit 1;


  if v_role is null or v_role not in ('master_admin','admin') then
    raise exception 'No autorizado para eliminar check-ins';
  end if;


  -- Follow the same lock order as booking_set_status: attendee/day,
  -- booking session, booking, and finally check-in.
  select * into v_checkin from public.checkins where id=p_checkin_id and organization_id=v_org_id;
  if v_checkin.id is null then raise exception 'Check-in no encontrado'; end if;
  if v_checkin.user_id is not null and v_checkin.checkin_date is not null then
    perform pg_advisory_xact_lock(hashtextextended(v_org_id::text||':'||v_checkin.user_id::text||':'||v_checkin.checkin_date::text,0));
  end if;
  select * into v_checkin from public.checkins where id=p_checkin_id and organization_id=v_org_id;
  if v_checkin.id is null then raise exception 'Check-in no encontrado'; end if;
  if v_checkin.booking_id is not null then
    perform 1 from public.booking_sessions where id=v_checkin.booking_session_id for update;
    perform 1 from public.bookings where id=v_checkin.booking_id for update;
  end if;

  -- Bloqueamos el check-in durante toda la operación.
  select *
  into v_checkin
  from public.checkins
  where id = p_checkin_id
    and organization_id = v_org_id
  for update;


  if v_checkin.id is null then
    raise exception 'Check-in no encontrado';
  end if;


  -- ----------------------------------------------------------
  -- ¿Este check-in consumió una clase?
  -- ----------------------------------------------------------

  select *
  into v_consumption
  from public.membership_credit_ledger
  where checkin_id = p_checkin_id
    and transaction_type = 'checkin'
  limit 1;


  if v_consumption.id is not null then

    -- Solo puede existir UNA devolución por check-in.
    if not exists (
      select 1
      from public.membership_credit_ledger
      where source_checkin_id = p_checkin_id
        and transaction_type = 'refund'
    ) then

      insert into public.membership_credit_ledger (
        organization_id,
        membership_id,
        user_id,
        quantity,
        transaction_type,
        source_checkin_id,
        note,
        created_by
      )
      values (
        v_consumption.organization_id,
        v_consumption.membership_id,
        v_consumption.user_id,
        abs(v_consumption.quantity),
        'refund',
        p_checkin_id,
        'Devolución automática por eliminación de check-in',
        auth.uid()
      );

      v_refunded := true;

    end if;

  end if;


  -- Reopen the reservation if its attendance was removed. The seat is
  -- preserved and staff can confirm again explicitly, or mark no-show.
  if v_checkin.booking_id is not null then
    update public.bookings set status='confirmed'
    where id=v_checkin.booking_id and status='attended';
    if found then
      insert into public.booking_audit(booking_id,actor,action)
      values(v_checkin.booking_id,auth.uid(),'attendance_removed');
    end if;
  end if;

  -- El FK existente deja checkin_id=NULL en el movimiento histórico.
  delete from public.checkins
  where id = p_checkin_id
    and organization_id = v_org_id;


  return jsonb_build_object(
    'success', true,
    'deleted_checkin_id', p_checkin_id,
    'refunded', v_refunded
  );

end;
$function$;

-- The live preflight confirmed that anon and authenticated currently have
-- table-level DELETE. The browser uses delete_checkin_v23, not direct DELETE.
-- Require that audited/refunding path for staff and keep service-role maintenance.
revoke delete on table public.checkins from public,anon,authenticated;
revoke all on function public.delete_checkin_v23(uuid) from public,anon,authenticated;
grant execute on function public.delete_checkin_v23(uuid) to authenticated;

-- Trigger on a new attendance or first assignment, never on a mere reserve.
-- UPDATE OF avoids recursing when storing the returned credit result.
drop trigger if exists trg_process_membership_checkin on public.checkins;
create trigger trg_process_membership_checkin after insert or update of assigned_class_id,booking_id,user_id
 on public.checkins for each row execute function public.trigger_process_membership_checkin();
revoke all on function public.process_membership_checkin(uuid),public.trigger_process_membership_checkin() from public,anon,authenticated;

-- Regular class confirmation. Existing arrival can be assigned; another class
-- creates a separate synthetic row without touching the ZK device key.
create or replace function public.attendance_record_class(p_checkin uuid,p_class uuid,p_additional boolean default false)
returns uuid language plpgsql security definer set search_path=pg_catalog as $$
declare c public.checkins%rowtype; s public.class_schedule%rowtype; result_id uuid;
begin
  select * into c from public.checkins where id=p_checkin;
  if c.id is null or not public.booking_is_staff(c.organization_id) then raise exception 'Acceso denegado'; end if;
  if p_class is null or p_additional is null or c.checkin_date is null then raise exception 'Selecciona una clase'; end if;
  if c.user_id is not null then
    perform pg_advisory_xact_lock(hashtextextended(c.organization_id::text||':'||c.user_id::text||':'||c.checkin_date::text,0));
  end if;
  select * into c from public.checkins where id=p_checkin for update;
  if c.id is null or not public.booking_is_staff(c.organization_id) then raise exception 'Check-in no encontrado'; end if;
  select * into s from public.class_schedule where id=p_class and organization_id=c.organization_id;
  if s.id is null or s.day_of_week <> extract(dow from c.checkin_date)::int then raise exception 'Clase fuera de fecha'; end if;
  if p_additional and c.user_id is null then raise exception 'Vincula primero al atleta'; end if;
  if c.user_id is not null then
    select id into result_id from public.checkins where organization_id=c.organization_id and user_id=c.user_id
      and checkin_date=c.checkin_date and assigned_class_id=p_class limit 1;
    if result_id is not null then
      if p_additional or result_id=c.id then return result_id; end if;
      raise exception 'El atleta ya tiene asistencia en esta clase';
    end if;
  end if;
  if not p_additional then
    if c.booking_id is not null then raise exception 'Asistencia vinculada a una reserva'; end if;
    update public.checkins set assigned_class_id=p_class where id=c.id returning id into result_id;
  else
    -- Reuse an unassigned arrival if present rather than creating/charging twice.
    update public.checkins set assigned_class_id=p_class where id=(
      select id from public.checkins where organization_id=c.organization_id and user_id=c.user_id
      and checkin_date=c.checkin_date and assigned_class_id is null and booking_id is null
      order by "timestamp",id limit 1
    ) returning id into result_id;
    if result_id is null then
      insert into public.checkins(organization_id,user_id,"timestamp",assigned_class_id,is_manual,verify_type,device_sn,manual_name)
        values(c.organization_id,c.user_id,(c.checkin_date+s.start_time) at time zone 'America/Mexico_City',
          p_class,true,'manual',null,coalesce(c.manual_name,(select full_name from public.profiles where id=c.user_id)))
        returning id into result_id;
    end if;
  end if;
  if result_id is null then raise exception 'No se pudo registrar asistencia'; end if;
  return result_id;
end $$;
revoke all on function public.attendance_record_class(uuid,uuid,boolean) from public,anon,authenticated;
grant execute on function public.attendance_record_class(uuid,uuid,boolean) to authenticated;

-- Mirror status and check-ins atomically. No credit is consumed for confirmed,
-- cancelled or no-show bookings. An attended member or guest has one check-in.
create or replace function public.booking_set_status(p_booking uuid,p_status text)
returns void language plpgsql security definer set search_path=pg_catalog as $$
declare
 b public.bookings%rowtype; x public.booking_sessions%rowtype; s public.booking_schedules%rowtype;
 staff boolean; v_class uuid; v_checkin uuid;
begin
 if auth.uid() is null or p_status is null or p_status not in ('cancelled','attended','no_show') then raise exception 'Cambio no autorizado'; end if;
 select * into b from public.bookings where id=p_booking;
 if not found then raise exception 'Reserva inexistente'; end if;
 select * into x from public.booking_sessions where id=b.session_id;
 select * into s from public.booking_schedules where id=x.schedule_id;
 if s.id is null then raise exception 'Sesión inexistente'; end if;
 staff:=public.booking_is_staff(s.organization_id);
 if not staff and (b.user_id is distinct from auth.uid() or p_status<>'cancelled' or x.starts_at-clock_timestamp()<interval '2 hours') then raise exception 'Cambio no autorizado'; end if;
 if b.user_id is not null then
   perform pg_advisory_xact_lock(hashtextextended(s.organization_id::text||':'||b.user_id::text||':'||x.local_day::text,0));
 end if;
 select * into x from public.booking_sessions where id=b.session_id for update;
 select * into b from public.bookings where id=p_booking for update;
 if not staff and x.starts_at-clock_timestamp()<interval '2 hours' then raise exception 'Cambio no autorizado'; end if;
 if b.status='attended' and p_status='attended' and staff and exists(
   select 1 from public.checkins where booking_id=b.id
 ) then return; end if;
 if b.status<>'confirmed' or (p_status='no_show' and clock_timestamp()<x.ends_at)
    or (p_status='attended' and clock_timestamp()<x.starts_at) then raise exception 'Transición inválida'; end if;
 update public.bookings set status=p_status where id=b.id;
 insert into public.booking_audit(booking_id,actor,action) values(b.id,auth.uid(),p_status);
 if p_status<>'attended' then return; end if;

 -- Mapping to the ordinary roster is optional and only when unambiguous.
 select (array_agg(cs.id))[1] into v_class
 from public.class_schedule cs
 where cs.organization_id=s.organization_id and cs.class_type=s.service
  and cs.day_of_week=extract(dow from x.local_day)::int
  and cs.start_time=(x.starts_at at time zone 'America/Mexico_City')::time
 having count(*)=1;

 -- Reuse a matching scheduled attendance or the day's first unassigned scan.
 if b.user_id is not null then
   select c.id into v_checkin from public.checkins c
   where c.organization_id=s.organization_id and c.user_id=b.user_id and c.checkin_date=x.local_day
     and c.booking_id is null and (c.assigned_class_id=v_class or c.assigned_class_id is null)
   order by (c.assigned_class_id is not null) desc,c."timestamp",c.id limit 1 for update;
 end if;
 if v_checkin is not null then
   update public.checkins set booking_id=b.id,booking_session_id=x.id,
     assigned_class_id=coalesce(assigned_class_id,v_class)
   where id=v_checkin;
 else
   insert into public.checkins(organization_id,user_id,"timestamp",is_manual,verify_type,device_sn,
      manual_name,assigned_class_id,booking_id,booking_session_id)
   values(s.organization_id,b.user_id,x.starts_at,true,'manual',null,
      coalesce(b.guest_name,(select full_name from public.profiles where id=b.user_id)),v_class,b.id,x.id)
   returning id into v_checkin;
 end if;
 if v_checkin is null then raise exception 'No se pudo registrar la asistencia'; end if;
end $$;
revoke all on function public.booking_set_status(uuid,text) from public,anon,authenticated;
grant execute on function public.booking_set_status(uuid,text) to authenticated;

-- Staff-only roster, including the actual attendance link and consumption result.
create or replace function public.booking_roster_attendance(p_session uuid)
returns table(id uuid,display_name text,guest_channel text,status text,user_id uuid,checkin_id uuid,credit_action text,credit_reason text)
language plpgsql security definer set search_path=pg_catalog as $$
begin
 if not exists(select 1 from public.booking_sessions x join public.booking_schedules s on s.id=x.schedule_id
  where x.id=p_session and public.booking_is_staff(s.organization_id)) then raise exception 'Acceso denegado'; end if;
 return query select b.id,coalesce(b.guest_name,p.full_name,b.user_id::text),b.guest_channel,b.status,b.user_id,c.id,
 c.attendance_credit_result->>'action',c.attendance_credit_result->>'reason'
 from public.bookings b left join public.profiles p on p.id=b.user_id
 left join public.checkins c on c.booking_id=b.id
 where b.session_id=p_session order by b.created_at;
end $$;
revoke all on function public.booking_roster_attendance(uuid) from public,anon,authenticated;
grant execute on function public.booking_roster_attendance(uuid) to authenticated;

-- Structural assertions inside the transaction (no production data writes).
do $$
begin
 if to_regclass('public.checkins_one_per_day') is null
   or to_regclass('public.checkins_unique_scheduled_class_user') is null
   or to_regclass('public.checkins_unique_booking') is null
   or to_regclass('public.checkins_unique_booking_session_user') is null
   or to_regprocedure('public.attendance_record_class(uuid,uuid,boolean)') is null
   or to_regprocedure('public.booking_roster_attendance(uuid)') is null
   or not exists(select 1 from pg_trigger
      where tgrelid='public.checkins'::regclass and tgname='zz_attendance_identity' and tgenabled<>'D')
   or has_table_privilege('authenticated','public.checkins','DELETE')
   or has_table_privilege('anon','public.checkins','DELETE') then
    raise exception 'Falló una validación estructural de Attendance V2';
 end if;
end $$;

rollback;

-- The last result is visible in Supabase SQL Editor.
-- All these boolean fields should be true.
select jsonb_pretty(jsonb_build_object(
 'resultado','DDL revisado y transacción revertida',
 'motor_v2_no_instalado',not exists(
    select 1 from information_schema.columns
    where table_schema='public' and table_name='checkins' and column_name='attendance_v2'),
 'columnas_booking_no_instaladas',not exists(
    select 1 from information_schema.columns
    where table_schema='public' and table_name='checkins' and column_name in ('booking_id','booking_session_id')),
 'indice_diario_intacto',to_regclass('public.checkins_one_per_day') is not null,
 'funcion_nueva_no_instalada',to_regprocedure('public.attendance_record_class(uuid,uuid,boolean)') is null,
 'indice_nuevo_no_instalado',to_regclass('public.checkins_unique_scheduled_class_user') is null
)) as validacion;
