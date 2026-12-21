-- ROLLBACK ONLY: functional attendance and credit test using current draft migrations.
-- This briefly takes schema locks. Run only at a quiet time; aborts if busy.
-- Copy and execute this ENTIRE file as one query, never in sections.
-- Foundation blob: 4d2696991271e895823d81e9790ec26215538d8f
-- Engine blob: aa8fa2889e60ee1d2ed47b4ed60acd88f78ae5a0
-- This functional test temporarily creates rows and ledger movements for ONE designated test account. All changes roll back.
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


-- FUNCTIONAL TEST: only for the owner-designated test account.
-- Replace the placeholder with the test account UUID before execution.
-- No test account identifier is stored in this repository.
set local app.attendance_test_user_id = 'TEST_USER_UUID_HERE';

do $test$
declare
 v_user uuid;
 v_actor uuid;
 v_candidate uuid;
 v_org uuid;
 v_membership uuid;
 v_today date := (clock_timestamp() at time zone 'America/Mexico_City')::date;
 v_day date;
 v_weekday int;
 v_times time[];
 v_start time;
 v_end time;
 v_balance_before int;
 v_balance int;
 v_arrival uuid;
 v_replay uuid;
 v_class1 uuid;
 v_class2 uuid;
 v_extra uuid;
 v_retry uuid;
 v_strength_schedule uuid;
 v_strength_session uuid;
 v_strength_booking uuid;
 v_strength_checkin uuid;
 v_open_schedule uuid;
 v_open_session uuid;
 v_open_booking uuid;
 v_open_checkin uuid;
 v_result jsonb;
 v_unknown_triggers text;
begin
 -- Abort before fixture writes if an external/user-defined trigger exists on
 -- any table touched by the test other than the already-reviewed checkins
 -- triggers. Review its behavior before retrying in a live database.
 select string_agg(tgrelid::regclass::text||'.'||tgname,', ')
 into v_unknown_triggers
 from pg_trigger
 where not tgisinternal and tgenabled <> 'D' and (
  tgrelid in ('public.class_schedule'::regclass,'public.booking_schedules'::regclass,
    'public.booking_sessions'::regclass,'public.bookings'::regclass,
    'public.booking_audit'::regclass,'public.membership_credit_ledger'::regclass,
    'private.checkin_duplicate_events'::regclass)
  or (tgrelid='public.checkins'::regclass and tgname not in (
    'trg_audit_checkin_class_assignment','trg_process_membership_checkin',
    'trg_set_checkin_organization','zzz_prevent_duplicate_daily_checkin','zz_attendance_identity'))
 );
 if v_unknown_triggers is not null then
  raise exception 'Revisar triggers no incluidos en la prueba antes de crear fixtures: %',v_unknown_triggers;
 end if;
 if coalesce(current_setting('app.attendance_test_user_id',true),'') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}
 end if;
 select id into v_user from auth.users
 where id::text=trim(current_setting('app.attendance_test_user_id',true));
 if v_user is null then raise exception 'No existe la cuenta de prueba'; end if;

 -- Pick the same active membership the engine would choose on a recent
 -- local day with no existing check-ins, with at least two credits.
 select o.organization_id,dt.day,m.id,bal.balance
 into v_org,v_day,v_membership,v_balance_before
 from (select distinct organization_id from public.member_memberships where user_id=v_user) o
 cross join lateral (select v_today-n as day from generate_series(0,30) as days(n)) dt
 cross join lateral (
  select mm.id,mm.plan_id from public.member_memberships mm
   where mm.organization_id=o.organization_id and mm.user_id=v_user
     and mm.status='active' and mm.starts_at<=dt.day
     and (mm.expires_at is null or mm.expires_at>=dt.day)
   order by mm.expires_at desc nulls first,mm.created_at desc limit 1
 ) m
 join public.membership_plans p on p.id=m.plan_id and p.organization_id=o.organization_id
 cross join lateral (select coalesce(sum(l.quantity),0)::int as balance
  from public.membership_credit_ledger l where l.membership_id=m.id) bal
 where p.access_type='class_pack' and bal.balance>=2
  and not exists(select 1 from public.checkins c where c.organization_id=o.organization_id
    and c.user_id=v_user and c.checkin_date=dt.day)
  and ((dt.day+time '06:00') at time zone 'America/Mexico_City') < clock_timestamp()
 order by dt.day desc,m.id limit 1;
 if v_membership is null then
  raise exception 'La cuenta de prueba necesita un paquete vigente con al menos 2 créditos y un día reciente sin check-ins';
 end if;
 perform 1 from public.member_memberships where id=v_membership for update;
 select coalesce(sum(quantity),0)::int into v_balance_before
 from public.membership_credit_ledger where membership_id=v_membership;
 if v_balance_before<2 then raise exception 'Saldo de prueba insuficiente'; end if;

 -- Simulate the claim of an actual active admin in the same organization.
 -- The SQL editor retains its privileged connection: this exercises the RPC
 -- role checks and business logic, not a real PostgREST authenticated session.
 for v_candidate in select user_id from public.organization_members
  where organization_id=v_org and is_active and role in ('admin','master_admin')
  order by (role='master_admin') desc,user_id
 loop
  perform set_config('request.jwt.claim.sub',v_candidate::text,true);
  perform set_config('request.jwt.claim.role','authenticated',true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_candidate,'role','authenticated')::text,true);
  if auth.uid()=v_candidate and public.current_organization_id()=v_org
    and public.booking_is_staff(v_org) then
   v_actor:=v_candidate;
   exit;
  end if;
 end loop;
 if v_actor is null then raise exception 'No se pudo simular un administrador con organización actual correcta'; end if;
 if not has_function_privilege('authenticated','public.attendance_record_class(uuid,uuid,boolean)','EXECUTE')
  or not has_function_privilege('authenticated','public.delete_checkin_v23(uuid)','EXECUTE') then
  raise exception 'Faltan permisos RPC para usuarios autenticados';
 end if;

 -- Four distinct fictional early-morning slots, avoiding existing schedules.
 v_weekday:=extract(dow from v_day)::int;
 select array(select g::time from generate_series(timestamp '2000-01-01 00:01',
   timestamp '2000-01-01 04:01',interval '1 hour') as times(g)
  where not exists(select 1 from public.class_schedule c where c.organization_id=v_org
    and c.day_of_week=v_weekday and c.start_time=g::time)
    and not exists(select 1 from public.booking_schedules s where s.organization_id=v_org
    and s.weekday=v_weekday and s.start_time=g::time)
  order by g limit 4) into v_times;
 if cardinality(v_times)<>4 then raise exception 'No se encontraron cuatro horarios exclusivos de prueba'; end if;

 insert into public.class_schedule(organization_id,day_of_week,start_time,end_time,class_type,sort_order)
 values(v_org,v_weekday,v_times[1],v_times[1]+interval '45 minutes','crossfit',999) returning id into v_class1;
 insert into public.class_schedule(organization_id,day_of_week,start_time,end_time,class_type,sort_order)
 values(v_org,v_weekday,v_times[2],v_times[2]+interval '45 minutes','hyrox',1000) returning id into v_class2;

 -- ARRIVAL: one physical scan plus replay, no class credit yet.
 insert into public.checkins(organization_id,user_id,zk_user_id,"timestamp",verify_type,is_manual,device_sn,raw_data)
 values(v_org,v_user,'attendance-smoke-'||gen_random_uuid()::text,
  (v_day+v_times[1]) at time zone 'America/Mexico_City','face',false,null,'{"rollback_test":true}'::jsonb)
 returning id into v_arrival;
 if v_arrival is null or not exists(select 1 from public.checkins where id=v_arrival and attendance_pending) then
  raise exception 'Fallo: llegada no quedó pendiente';
 end if;
 insert into public.checkins(organization_id,user_id,zk_user_id,"timestamp",verify_type,is_manual,device_sn,raw_data)
 select organization_id,user_id,zk_user_id,"timestamp"+interval '1 minute','face',false,null,'{"rollback_test":true}'::jsonb
 from public.checkins where id=v_arrival returning id into v_replay;
 if v_replay is not null then raise exception 'Fallo: se insertó el scan repetido'; end if;
 select coalesce(sum(quantity),0)::int into v_balance from public.membership_credit_ledger where membership_id=v_membership;
 if v_balance<>v_balance_before then raise exception 'Fallo: llegada consumió crédito'; end if;

 -- REGULAR CLASS 1: reuse the scan and debit one.
 v_retry:=public.attendance_record_class(v_arrival,v_class1,false);
 if v_retry is distinct from v_arrival then raise exception 'Fallo: no se reutilizó la llegada'; end if;
 if not exists(select 1 from public.checkins where id=v_arrival and not attendance_pending
  and attendance_credit_result->>'action'='credit_consumed') then raise exception 'Fallo: primera clase sin consumo confirmado'; end if;
 select coalesce(sum(quantity),0)::int into v_balance from public.membership_credit_ledger where membership_id=v_membership;
 if v_balance<>v_balance_before-1 then raise exception 'Fallo: primera clase no descontó exactamente 1'; end if;

 -- REGULAR CLASS 2: distinct class on the same day, and idempotent retry.
 v_extra:=public.attendance_record_class(v_arrival,v_class2,true);
 v_retry:=public.attendance_record_class(v_arrival,v_class2,true);
 if v_extra is null or v_extra=v_arrival or v_retry is distinct from v_extra then
  raise exception 'Fallo: segunda clase no tiene identidad única o reintento no idempotente';
 end if;
 if (select count(*) from public.checkins where organization_id=v_org and user_id=v_user
      and checkin_date=v_day and not attendance_pending)<>2 then raise exception 'Fallo: no hay exactamente 2 asistencias'; end if;
 select coalesce(sum(quantity),0)::int into v_balance from public.membership_credit_ledger where membership_id=v_membership;
 if v_balance<>v_balance_before-2 then raise exception 'Fallo: segunda clase o reintento debitó mal'; end if;

 v_result:=public.delete_checkin_v23(v_extra);
 if not coalesce((v_result->>'refunded')::boolean,false)
  or (select count(*) from public.membership_credit_ledger where source_checkin_id=v_extra and transaction_type='refund')<>1
  or exists(select 1 from public.checkins where id=v_extra) then raise exception 'Fallo: devolución de clase normal'; end if;
 select coalesce(sum(quantity),0)::int into v_balance from public.membership_credit_ledger where membership_id=v_membership;
 if v_balance<>v_balance_before-1 then raise exception 'Fallo: saldo después de devolución regular'; end if;

 -- STRENGTH LAB: confirmed booking is free; attended consumes one more.
 insert into public.booking_schedules(organization_id,service,weekday,start_time,end_time,capacity,external_quota,enabled)
 values(v_org,'strength',v_weekday,v_times[3],v_times[3]+interval '40 minutes',5,0,true) returning id into v_strength_schedule;
 insert into public.booking_sessions(schedule_id,local_day,starts_at,ends_at,capacity,external_quota,blocked)
 values(v_strength_schedule,v_day,(v_day+v_times[3]) at time zone 'America/Mexico_City',
  (v_day+(v_times[3]+interval '40 minutes')) at time zone 'America/Mexico_City',5,0,false) returning id into v_strength_session;
 insert into public.bookings(session_id,user_id,status,created_by)
 values(v_strength_session,v_user,'confirmed',v_actor) returning id into v_strength_booking;
 if exists(select 1 from public.checkins where booking_id=v_strength_booking) then raise exception 'Fallo: reservar creó asistencia'; end if;
 select coalesce(sum(quantity),0)::int into v_balance from public.membership_credit_ledger where membership_id=v_membership;
 if v_balance<>v_balance_before-1 then raise exception 'Fallo: reservar debitó crédito'; end if;
 perform public.booking_set_status(v_strength_booking,'attended');
 select id into v_strength_checkin from public.checkins where booking_id=v_strength_booking and booking_session_id=v_strength_session;
 if v_strength_checkin is null or v_strength_checkin=v_arrival then raise exception 'Fallo: Strength no creó asistencia independiente'; end if;
 perform public.booking_set_status(v_strength_booking,'attended');
 if (select count(*) from public.checkins where booking_id=v_strength_booking)<>1 then raise exception 'Fallo: reserva duplicada'; end if;
 if not exists(select 1 from public.booking_roster_attendance(v_strength_session) r
  where r.id=v_strength_booking and r.checkin_id=v_strength_checkin and r.credit_action='credit_consumed') then
  raise exception 'Fallo: roster no muestra la asistencia y su consumo';
 end if;
 select coalesce(sum(quantity),0)::int into v_balance from public.membership_credit_ledger where membership_id=v_membership;
 if v_balance<>v_balance_before-2 then raise exception 'Fallo: Strength o reintento debitó mal'; end if;
 v_result:=public.delete_checkin_v23(v_strength_checkin);
 if not coalesce((v_result->>'refunded')::boolean,false)
  or not exists(select 1 from public.bookings where id=v_strength_booking and status='confirmed')
  or exists(select 1 from public.checkins where id=v_strength_checkin) then raise exception 'Fallo: devolución/reapertura Strength'; end if;
 perform public.booking_set_status(v_strength_booking,'no_show');
 if exists(select 1 from public.checkins where booking_id=v_strength_booking) then raise exception 'Fallo: no-show creó asistencia'; end if;
 select coalesce(sum(quantity),0)::int into v_balance from public.membership_credit_ledger where membership_id=v_membership;
 if v_balance<>v_balance_before-1 then raise exception 'Fallo: devolución/no-show Strength'; end if;

 -- OPEN BOX: owner-approved one class credit per attended session.
 insert into public.booking_schedules(organization_id,service,weekday,start_time,end_time,capacity,external_quota,enabled)
 values(v_org,'openbox',v_weekday,v_times[4],v_times[4]+interval '120 minutes',7,0,true) returning id into v_open_schedule;
 insert into public.booking_sessions(schedule_id,local_day,starts_at,ends_at,capacity,external_quota,blocked)
 values(v_open_schedule,v_day,(v_day+v_times[4]) at time zone 'America/Mexico_City',
  (v_day+(v_times[4]+interval '120 minutes')) at time zone 'America/Mexico_City',7,0,false) returning id into v_open_session;
 insert into public.bookings(session_id,user_id,status,created_by)
 values(v_open_session,v_user,'confirmed',v_actor) returning id into v_open_booking;
 perform public.booking_set_status(v_open_booking,'attended');
 select id into v_open_checkin from public.checkins where booking_id=v_open_booking and booking_service='openbox';
 if v_open_checkin is null or v_open_checkin=v_arrival then raise exception 'Fallo: Open Box no creó asistencia distinta'; end if;
 select coalesce(sum(quantity),0)::int into v_balance from public.membership_credit_ledger where membership_id=v_membership;
 if v_balance<>v_balance_before-2 then raise exception 'Fallo: Open Box no descontó exactamente 1'; end if;
 perform public.booking_set_status(v_open_booking,'attended');
 select coalesce(sum(quantity),0)::int into v_balance from public.membership_credit_ledger where membership_id=v_membership;
 if v_balance<>v_balance_before-2 then raise exception 'Fallo: reintento Open Box duplicó consumo'; end if;
 v_result:=public.delete_checkin_v23(v_open_checkin);
 if not coalesce((v_result->>'refunded')::boolean,false) then raise exception 'Fallo: devolución Open Box'; end if;
 perform public.booking_set_status(v_open_booking,'cancelled');
 select coalesce(sum(quantity),0)::int into v_balance from public.membership_credit_ledger where membership_id=v_membership;
 if v_balance<>v_balance_before-1 or exists(select 1 from public.checkins where booking_id=v_open_booking) then
  raise exception 'Fallo: devolución/cancelación Open Box';
 end if;

 raise notice 'Pruebas aprobadas: llegada, duplicado, dos clases, reintentos, Strength, Open Box, no-show, cancelación y devoluciones. Todo será revertido.';
end $test$;

rollback;

select jsonb_pretty(jsonb_build_object(
 'resultado','Prueba funcional completada y revertida',
 'pruebas','llegada sin débito, duplicado, 2 clases normales, Strength Lab, Open Box, reintentos, devoluciones, no-show, cancelación',
 'motor_v2_no_instalado', not exists(select 1 from information_schema.columns
  where table_schema='public' and table_name='checkins' and column_name='attendance_v2'),
 'indice_diario_intacto', to_regclass('public.checkins_one_per_day') is not null,
 'funcion_nueva_no_instalada', to_regprocedure('public.attendance_record_class(uuid,uuid,boolean)') is null
)) as validacion;
 then
  raise exception 'Configura el UUID de la cuenta de pruebas al inicio de la sección FUNCTIONAL TEST';
 end if;
 select id into v_user from auth.users
 where id::text=trim(current_setting('app.attendance_test_user_id',true));
 if v_user is null then raise exception 'No existe la cuenta de prueba'; end if;

 -- Pick the same active membership the engine would choose on a recent
 -- local day with no existing check-ins, with at least two credits.
 select o.organization_id,dt.day,m.id,bal.balance
 into v_org,v_day,v_membership,v_balance_before
 from (select distinct organization_id from public.member_memberships where user_id=v_user) o
 cross join lateral (select v_today-n as day from generate_series(0,30) as days(n)) dt
 cross join lateral (
  select mm.id,mm.plan_id from public.member_memberships mm
   where mm.organization_id=o.organization_id and mm.user_id=v_user
     and mm.status='active' and mm.starts_at<=dt.day
     and (mm.expires_at is null or mm.expires_at>=dt.day)
   order by mm.expires_at desc nulls first,mm.created_at desc limit 1
 ) m
 join public.membership_plans p on p.id=m.plan_id and p.organization_id=o.organization_id
 cross join lateral (select coalesce(sum(l.quantity),0)::int as balance
  from public.membership_credit_ledger l where l.membership_id=m.id) bal
 where p.access_type='class_pack' and bal.balance>=2
  and not exists(select 1 from public.checkins c where c.organization_id=o.organization_id
    and c.user_id=v_user and c.checkin_date=dt.day)
  and ((dt.day+time '06:00') at time zone 'America/Mexico_City') < clock_timestamp()
 order by dt.day desc,m.id limit 1;
 if v_membership is null then
  raise exception 'La cuenta de prueba necesita un paquete vigente con al menos 2 créditos y un día reciente sin check-ins';
 end if;
 perform 1 from public.member_memberships where id=v_membership for update;
 select coalesce(sum(quantity),0)::int into v_balance_before
 from public.membership_credit_ledger where membership_id=v_membership;
 if v_balance_before<2 then raise exception 'Saldo de prueba insuficiente'; end if;

 -- Simulate the claim of an actual active admin in the same organization.
 -- The SQL editor retains its privileged connection: this exercises the RPC
 -- role checks and business logic, not a real PostgREST authenticated session.
 for v_candidate in select user_id from public.organization_members
  where organization_id=v_org and is_active and role in ('admin','master_admin')
  order by (role='master_admin') desc,user_id
 loop
  perform set_config('request.jwt.claim.sub',v_candidate::text,true);
  perform set_config('request.jwt.claim.role','authenticated',true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_candidate,'role','authenticated')::text,true);
  if auth.uid()=v_candidate and public.current_organization_id()=v_org
    and public.booking_is_staff(v_org) then
   v_actor:=v_candidate;
   exit;
  end if;
 end loop;
 if v_actor is null then raise exception 'No se pudo simular un administrador con organización actual correcta'; end if;
 if not has_function_privilege('authenticated','public.attendance_record_class(uuid,uuid,boolean)','EXECUTE')
  or not has_function_privilege('authenticated','public.delete_checkin_v23(uuid)','EXECUTE') then
  raise exception 'Faltan permisos RPC para usuarios autenticados';
 end if;

 -- Four distinct fictional early-morning slots, avoiding existing schedules.
 v_weekday:=extract(dow from v_day)::int;
 select array(select g::time from generate_series(timestamp '2000-01-01 00:01',
   timestamp '2000-01-01 04:01',interval '1 hour') as times(g)
  where not exists(select 1 from public.class_schedule c where c.organization_id=v_org
    and c.day_of_week=v_weekday and c.start_time=g::time)
    and not exists(select 1 from public.booking_schedules s where s.organization_id=v_org
    and s.weekday=v_weekday and s.start_time=g::time)
  order by g limit 4) into v_times;
 if cardinality(v_times)<>4 then raise exception 'No se encontraron cuatro horarios exclusivos de prueba'; end if;

 insert into public.class_schedule(organization_id,day_of_week,start_time,end_time,class_type,sort_order)
 values(v_org,v_weekday,v_times[1],v_times[1]+interval '45 minutes','crossfit',999) returning id into v_class1;
 insert into public.class_schedule(organization_id,day_of_week,start_time,end_time,class_type,sort_order)
 values(v_org,v_weekday,v_times[2],v_times[2]+interval '45 minutes','hyrox',1000) returning id into v_class2;

 -- ARRIVAL: one physical scan plus replay, no class credit yet.
 insert into public.checkins(organization_id,user_id,zk_user_id,"timestamp",verify_type,is_manual,device_sn,raw_data)
 values(v_org,v_user,'attendance-smoke-'||gen_random_uuid()::text,
  (v_day+v_times[1]) at time zone 'America/Mexico_City','face',false,null,'{"rollback_test":true}'::jsonb)
 returning id into v_arrival;
 if v_arrival is null or not exists(select 1 from public.checkins where id=v_arrival and attendance_pending) then
  raise exception 'Fallo: llegada no quedó pendiente';
 end if;
 insert into public.checkins(organization_id,user_id,zk_user_id,"timestamp",verify_type,is_manual,device_sn,raw_data)
 select organization_id,user_id,zk_user_id,"timestamp"+interval '1 minute','face',false,null,'{"rollback_test":true}'::jsonb
 from public.checkins where id=v_arrival returning id into v_replay;
 if v_replay is not null then raise exception 'Fallo: se insertó el scan repetido'; end if;
 select coalesce(sum(quantity),0)::int into v_balance from public.membership_credit_ledger where membership_id=v_membership;
 if v_balance<>v_balance_before then raise exception 'Fallo: llegada consumió crédito'; end if;

 -- REGULAR CLASS 1: reuse the scan and debit one.
 v_retry:=public.attendance_record_class(v_arrival,v_class1,false);
 if v_retry is distinct from v_arrival then raise exception 'Fallo: no se reutilizó la llegada'; end if;
 if not exists(select 1 from public.checkins where id=v_arrival and not attendance_pending
  and attendance_credit_result->>'action'='credit_consumed') then raise exception 'Fallo: primera clase sin consumo confirmado'; end if;
 select coalesce(sum(quantity),0)::int into v_balance from public.membership_credit_ledger where membership_id=v_membership;
 if v_balance<>v_balance_before-1 then raise exception 'Fallo: primera clase no descontó exactamente 1'; end if;

 -- REGULAR CLASS 2: distinct class on the same day, and idempotent retry.
 v_extra:=public.attendance_record_class(v_arrival,v_class2,true);
 v_retry:=public.attendance_record_class(v_arrival,v_class2,true);
 if v_extra is null or v_extra=v_arrival or v_retry is distinct from v_extra then
  raise exception 'Fallo: segunda clase no tiene identidad única o reintento no idempotente';
 end if;
 if (select count(*) from public.checkins where organization_id=v_org and user_id=v_user
      and checkin_date=v_day and not attendance_pending)<>2 then raise exception 'Fallo: no hay exactamente 2 asistencias'; end if;
 select coalesce(sum(quantity),0)::int into v_balance from public.membership_credit_ledger where membership_id=v_membership;
 if v_balance<>v_balance_before-2 then raise exception 'Fallo: segunda clase o reintento debitó mal'; end if;

 v_result:=public.delete_checkin_v23(v_extra);
 if not coalesce((v_result->>'refunded')::boolean,false)
  or (select count(*) from public.membership_credit_ledger where source_checkin_id=v_extra and transaction_type='refund')<>1
  or exists(select 1 from public.checkins where id=v_extra) then raise exception 'Fallo: devolución de clase normal'; end if;
 select coalesce(sum(quantity),0)::int into v_balance from public.membership_credit_ledger where membership_id=v_membership;
 if v_balance<>v_balance_before-1 then raise exception 'Fallo: saldo después de devolución regular'; end if;

 -- STRENGTH LAB: confirmed booking is free; attended consumes one more.
 insert into public.booking_schedules(organization_id,service,weekday,start_time,end_time,capacity,external_quota,enabled)
 values(v_org,'strength',v_weekday,v_times[3],v_times[3]+interval '40 minutes',5,0,true) returning id into v_strength_schedule;
 insert into public.booking_sessions(schedule_id,local_day,starts_at,ends_at,capacity,external_quota,blocked)
 values(v_strength_schedule,v_day,(v_day+v_times[3]) at time zone 'America/Mexico_City',
  (v_day+(v_times[3]+interval '40 minutes')) at time zone 'America/Mexico_City',5,0,false) returning id into v_strength_session;
 insert into public.bookings(session_id,user_id,status,created_by)
 values(v_strength_session,v_user,'confirmed',v_actor) returning id into v_strength_booking;
 if exists(select 1 from public.checkins where booking_id=v_strength_booking) then raise exception 'Fallo: reservar creó asistencia'; end if;
 select coalesce(sum(quantity),0)::int into v_balance from public.membership_credit_ledger where membership_id=v_membership;
 if v_balance<>v_balance_before-1 then raise exception 'Fallo: reservar debitó crédito'; end if;
 perform public.booking_set_status(v_strength_booking,'attended');
 select id into v_strength_checkin from public.checkins where booking_id=v_strength_booking and booking_session_id=v_strength_session;
 if v_strength_checkin is null or v_strength_checkin=v_arrival then raise exception 'Fallo: Strength no creó asistencia independiente'; end if;
 perform public.booking_set_status(v_strength_booking,'attended');
 if (select count(*) from public.checkins where booking_id=v_strength_booking)<>1 then raise exception 'Fallo: reserva duplicada'; end if;
 if not exists(select 1 from public.booking_roster_attendance(v_strength_session) r
  where r.id=v_strength_booking and r.checkin_id=v_strength_checkin and r.credit_action='credit_consumed') then
  raise exception 'Fallo: roster no muestra la asistencia y su consumo';
 end if;
 select coalesce(sum(quantity),0)::int into v_balance from public.membership_credit_ledger where membership_id=v_membership;
 if v_balance<>v_balance_before-2 then raise exception 'Fallo: Strength o reintento debitó mal'; end if;
 v_result:=public.delete_checkin_v23(v_strength_checkin);
 if not coalesce((v_result->>'refunded')::boolean,false)
  or not exists(select 1 from public.bookings where id=v_strength_booking and status='confirmed')
  or exists(select 1 from public.checkins where id=v_strength_checkin) then raise exception 'Fallo: devolución/reapertura Strength'; end if;
 perform public.booking_set_status(v_strength_booking,'no_show');
 if exists(select 1 from public.checkins where booking_id=v_strength_booking) then raise exception 'Fallo: no-show creó asistencia'; end if;
 select coalesce(sum(quantity),0)::int into v_balance from public.membership_credit_ledger where membership_id=v_membership;
 if v_balance<>v_balance_before-1 then raise exception 'Fallo: devolución/no-show Strength'; end if;

 -- OPEN BOX: owner-approved one class credit per attended session.
 insert into public.booking_schedules(organization_id,service,weekday,start_time,end_time,capacity,external_quota,enabled)
 values(v_org,'openbox',v_weekday,v_times[4],v_times[4]+interval '120 minutes',7,0,true) returning id into v_open_schedule;
 insert into public.booking_sessions(schedule_id,local_day,starts_at,ends_at,capacity,external_quota,blocked)
 values(v_open_schedule,v_day,(v_day+v_times[4]) at time zone 'America/Mexico_City',
  (v_day+(v_times[4]+interval '120 minutes')) at time zone 'America/Mexico_City',7,0,false) returning id into v_open_session;
 insert into public.bookings(session_id,user_id,status,created_by)
 values(v_open_session,v_user,'confirmed',v_actor) returning id into v_open_booking;
 perform public.booking_set_status(v_open_booking,'attended');
 select id into v_open_checkin from public.checkins where booking_id=v_open_booking and booking_service='openbox';
 if v_open_checkin is null or v_open_checkin=v_arrival then raise exception 'Fallo: Open Box no creó asistencia distinta'; end if;
 select coalesce(sum(quantity),0)::int into v_balance from public.membership_credit_ledger where membership_id=v_membership;
 if v_balance<>v_balance_before-2 then raise exception 'Fallo: Open Box no descontó exactamente 1'; end if;
 perform public.booking_set_status(v_open_booking,'attended');
 select coalesce(sum(quantity),0)::int into v_balance from public.membership_credit_ledger where membership_id=v_membership;
 if v_balance<>v_balance_before-2 then raise exception 'Fallo: reintento Open Box duplicó consumo'; end if;
 v_result:=public.delete_checkin_v23(v_open_checkin);
 if not coalesce((v_result->>'refunded')::boolean,false) then raise exception 'Fallo: devolución Open Box'; end if;
 perform public.booking_set_status(v_open_booking,'cancelled');
 select coalesce(sum(quantity),0)::int into v_balance from public.membership_credit_ledger where membership_id=v_membership;
 if v_balance<>v_balance_before-1 or exists(select 1 from public.checkins where booking_id=v_open_booking) then
  raise exception 'Fallo: devolución/cancelación Open Box';
 end if;

 raise notice 'Pruebas aprobadas: llegada, duplicado, dos clases, reintentos, Strength, Open Box, no-show, cancelación y devoluciones. Todo será revertido.';
end $test$;

rollback;

select jsonb_pretty(jsonb_build_object(
 'resultado','Prueba funcional completada y revertida',
 'pruebas','llegada sin débito, duplicado, 2 clases normales, Strength Lab, Open Box, reintentos, devoluciones, no-show, cancelación',
 'motor_v2_no_instalado', not exists(select 1 from information_schema.columns
  where table_schema='public' and table_name='checkins' and column_name='attendance_v2'),
 'indice_diario_intacto', to_regclass('public.checkins_one_per_day') is not null,
 'funcion_nueva_no_instalada', to_regprocedure('public.attendance_record_class(uuid,uuid,boolean)') is null
)) as validacion;
