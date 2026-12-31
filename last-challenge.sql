-- HUB MIND · The Last Challenge 2026. Run entire script in Supabase SQL Editor.
-- Isolated, no changes to existing competition tables, bookings, WODs or membership.
BEGIN;
CREATE TABLE IF NOT EXISTS public.lc_heats (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 organization_id uuid NOT NULL REFERENCES public.organizations(id),
 discipline text NOT NULL CHECK(discipline IN ('crossfit','hyrox')),
 name text NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 80),
 practice boolean NOT NULL DEFAULT false,
 created_by uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 started_at timestamptz,
 cancelled_at timestamptz,
 cancel_reason text
);
CREATE TABLE IF NOT EXISTS public.lc_teams (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 heat_id uuid NOT NULL REFERENCES public.lc_heats(id),
 name text NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 60),
 captain_id uuid NOT NULL,
 members text[] NOT NULL CHECK(cardinality(members)=4 AND array_position(members,NULL) IS NULL),
 start_station int NOT NULL CHECK(start_station BETWEEN 1 AND 7),
 UNIQUE(heat_id,start_station), UNIQUE(heat_id,captain_id)
);
CREATE TABLE IF NOT EXISTS public.lc_scores (
 team_id uuid NOT NULL REFERENCES public.lc_teams(id),
 station int NOT NULL CHECK(station BETWEEN 1 AND 7),
 elapsed_ms int NOT NULL CHECK(elapsed_ms BETWEEN 0 AND 420000),
 recorded_by uuid NOT NULL,
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(team_id,station)
);
CREATE TABLE IF NOT EXISTS public.lc_audit (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 heat_id uuid NOT NULL REFERENCES public.lc_heats(id),
 team_id uuid REFERENCES public.lc_teams(id),
 station int,
 actor uuid NOT NULL,
 old_value jsonb,
 new_value jsonb,
 reason text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS lc_heats_org_idx ON public.lc_heats(organization_id,created_at DESC);
ALTER TABLE public.lc_heats ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lc_teams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lc_scores ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lc_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.lc_heats, public.lc_teams, public.lc_scores, public.lc_audit FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.lc_org(p_staff boolean DEFAULT false) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE o uuid:=public.current_organization_id();
BEGIN
 IF auth.uid() IS NULL OR o IS NULL OR NOT EXISTS (
  SELECT 1 FROM public.organization_members m WHERE m.organization_id=o AND m.user_id=auth.uid()
   AND m.is_active IS TRUE AND (NOT p_staff OR m.role IN ('master_admin','admin','coach'))
 ) THEN RAISE EXCEPTION 'Acceso denegado' USING ERRCODE='42501'; END IF;
 RETURN o;
END;
$$;
CREATE OR REPLACE FUNCTION public.lc_is_staff(p_org uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT EXISTS (SELECT 1 FROM public.organization_members m WHERE m.organization_id=p_org AND m.user_id=auth.uid() AND m.is_active IS TRUE AND m.role IN ('master_admin','admin','coach'));
$$;
CREATE OR REPLACE FUNCTION public.lc_list() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE o uuid:=public.lc_org(false); staff boolean:=public.lc_is_staff(o);
BEGIN
 RETURN jsonb_build_object('staff',staff,'heats',coalesce((
  SELECT jsonb_agg(to_jsonb(q) ORDER BY q.created_at DESC) FROM (
   SELECT h.id,h.name,h.discipline,h.practice,h.started_at,h.cancelled_at,h.created_at,
    EXISTS(SELECT 1 FROM public.lc_teams t WHERE t.heat_id=h.id AND t.captain_id=auth.uid()) AS mine
   FROM public.lc_heats h WHERE h.organization_id=o AND (staff OR h.cancelled_at IS NULL)
  ) q
 ),'[]'::jsonb));
END;
$$;
CREATE OR REPLACE FUNCTION public.lc_members(p_query text DEFAULT '') RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE o uuid:=public.lc_org(true);
BEGIN
 RETURN coalesce((SELECT jsonb_agg(to_jsonb(q) ORDER BY q.full_name) FROM (
  SELECT p.id, p.full_name FROM public.organization_members m JOIN public.profiles p ON p.id=m.user_id
  WHERE m.organization_id=o AND m.is_active IS TRUE AND p.full_name IS NOT NULL
   AND p.full_name ILIKE '%'||left(coalesce(p_query,''),100)||'%'
  ORDER BY p.full_name,p.id LIMIT 60
 ) q),'[]'::jsonb);
END;
$$;
CREATE OR REPLACE FUNCTION public.lc_snapshot(p_heat_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE o uuid:=public.lc_org(false); h public.lc_heats%ROWTYPE; staff boolean:=public.lc_is_staff(o);
BEGIN
 SELECT * INTO h FROM public.lc_heats WHERE id=p_heat_id AND organization_id=o;
 IF NOT FOUND OR (h.cancelled_at IS NOT NULL AND NOT staff) THEN RAISE EXCEPTION 'Heat no disponible'; END IF;
 RETURN jsonb_build_object('server_now',clock_timestamp(),'staff',staff,
  'heat',jsonb_build_object('id',h.id,'name',h.name,'discipline',h.discipline,'practice',h.practice,'started_at',h.started_at,'cancelled_at',h.cancelled_at),
  'teams',coalesce((SELECT jsonb_agg(jsonb_build_object('id',t.id,'name',t.name,'start_station',t.start_station,
    'mine',t.captain_id=auth.uid(),'captain_id',CASE WHEN staff THEN t.captain_id ELSE NULL END,
    'members',CASE WHEN staff OR t.captain_id=auth.uid() THEN to_jsonb(t.members) ELSE NULL END)
   ORDER BY t.start_station) FROM public.lc_teams t WHERE t.heat_id=h.id),'[]'::jsonb),
  'scores',coalesce((SELECT jsonb_agg(jsonb_build_object('team_id',s.team_id,'station',s.station,'elapsed_ms',s.elapsed_ms))
    FROM public.lc_scores s JOIN public.lc_teams t ON t.id=s.team_id WHERE t.heat_id=h.id),'[]'::jsonb));
END;
$$;
CREATE OR REPLACE FUNCTION public.lc_create_heat(p_discipline text,p_name text,p_practice boolean DEFAULT false) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE o uuid:=public.lc_org(true); v uuid;
BEGIN
 INSERT INTO public.lc_heats(organization_id,discipline,name,practice,created_by)
 VALUES(o,p_discipline,trim(p_name),coalesce(p_practice,false),auth.uid()) RETURNING id INTO v;
 RETURN v;
END;
$$;
CREATE OR REPLACE FUNCTION public.lc_save_team(p_heat_id uuid,p_team_id uuid,p_name text,p_captain_id uuid,p_members text[],p_start int) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE o uuid:=public.lc_org(true); h public.lc_heats%ROWTYPE; cap text; v uuid; roster text[];
BEGIN
 SELECT * INTO h FROM public.lc_heats WHERE id=p_heat_id AND organization_id=o FOR UPDATE;
 IF NOT FOUND OR h.started_at IS NOT NULL OR h.cancelled_at IS NOT NULL THEN RAISE EXCEPTION 'Heat no editable'; END IF;
 SELECT p.full_name INTO cap FROM public.organization_members m JOIN public.profiles p ON p.id=m.user_id
 WHERE m.organization_id=o AND m.user_id=p_captain_id AND m.is_active IS TRUE;
 IF cap IS NULL OR trim(cap)='' THEN RAISE EXCEPTION 'Capitán sin cuenta activa'; END IF;
 IF coalesce(cardinality(p_members),0)<>3 OR EXISTS(SELECT 1 FROM unnest(p_members) n WHERE n IS NULL OR trim(n)='' OR length(trim(n))>100)
 THEN RAISE EXCEPTION 'Registra a los tres compañeros del capitán'; END IF;
 SELECT ARRAY[cap]||array_agg(trim(n)) INTO roster FROM unnest(p_members) n;
 IF (SELECT count(DISTINCT lower(trim(n))) FROM unnest(roster) n)<>4 THEN RAISE EXCEPTION 'Cuatro atletas distintos'; END IF;
 IF p_team_id IS NULL THEN
  INSERT INTO public.lc_teams(heat_id,name,captain_id,members,start_station)
  VALUES(h.id,trim(p_name),p_captain_id,roster,p_start) RETURNING id INTO v;
 ELSE
  UPDATE public.lc_teams SET name=trim(p_name),captain_id=p_captain_id,members=roster,start_station=p_start
   WHERE id=p_team_id AND heat_id=h.id RETURNING id INTO v;
  IF v IS NULL THEN RAISE EXCEPTION 'Equipo no encontrado'; END IF;
 END IF;
 RETURN v;
END;
$$;
CREATE OR REPLACE FUNCTION public.lc_remove_team(p_heat_id uuid,p_team_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE o uuid:=public.lc_org(true); h public.lc_heats%ROWTYPE;
BEGIN
 SELECT * INTO h FROM public.lc_heats WHERE id=p_heat_id AND organization_id=o FOR UPDATE;
 IF NOT FOUND OR h.started_at IS NOT NULL OR h.cancelled_at IS NOT NULL THEN RAISE EXCEPTION 'Heat no editable'; END IF;
 DELETE FROM public.lc_teams WHERE id=p_team_id AND heat_id=h.id;
END;
$$;
CREATE OR REPLACE FUNCTION public.lc_start_heat(p_heat_id uuid) RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE o uuid:=public.lc_org(true); h public.lc_heats%ROWTYPE; v timestamptz;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('lc-floor:'||o::text,0));
 SELECT * INTO h FROM public.lc_heats WHERE id=p_heat_id AND organization_id=o FOR UPDATE;
 IF NOT FOUND OR h.cancelled_at IS NOT NULL THEN RAISE EXCEPTION 'Heat no disponible'; END IF;
 IF h.started_at IS NOT NULL THEN RETURN h.started_at; END IF;
 IF EXISTS(SELECT 1 FROM public.lc_heats x WHERE x.organization_id=o AND x.id<>h.id AND x.cancelled_at IS NULL AND x.started_at IS NOT NULL AND x.started_at+interval '49 minutes'>clock_timestamp())
 THEN RAISE EXCEPTION 'Ya hay un heat corriendo en el floor'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.lc_teams t WHERE t.heat_id=h.id) THEN RAISE EXCEPTION 'Registra al menos un equipo'; END IF;
 v:=clock_timestamp()+interval '3 seconds';
 UPDATE public.lc_heats SET started_at=v WHERE id=h.id;
 RETURN v;
END;
$$;
CREATE OR REPLACE FUNCTION public.lc_cancel_heat(p_heat_id uuid,p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE o uuid:=public.lc_org(true);
BEGIN
 IF length(trim(coalesce(p_reason,'')))=0 THEN RAISE EXCEPTION 'Indica el motivo'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('lc-floor:'||o::text,0));
 UPDATE public.lc_heats SET cancelled_at=clock_timestamp(),cancel_reason=left(trim(p_reason),500)
 WHERE id=p_heat_id AND organization_id=o AND cancelled_at IS NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'Heat no disponible'; END IF;
 INSERT INTO public.lc_audit(heat_id,actor,reason) VALUES(p_heat_id,auth.uid(),left(trim(p_reason),500));
END;
$$;
CREATE OR REPLACE FUNCTION public.lc_finish(p_heat_id uuid,p_team_id uuid,p_round int,p_station int) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE received timestamptz:=clock_timestamp(); o uuid:=public.lc_org(false); h public.lc_heats%ROWTYPE;
 t public.lc_teams%ROWTYPE; old public.lc_scores%ROWTYPE; elapsed numeric; ms int; actual_round int;
BEGIN
 SELECT * INTO h FROM public.lc_heats WHERE id=p_heat_id AND organization_id=o FOR SHARE;
 IF NOT FOUND OR h.cancelled_at IS NOT NULL OR h.started_at IS NULL THEN RAISE EXCEPTION 'Heat no activo'; END IF;
 SELECT * INTO t FROM public.lc_teams WHERE id=p_team_id AND heat_id=h.id AND captain_id=auth.uid() FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Solo el capitán puede registrar' USING ERRCODE='42501'; END IF;
 IF p_round IS NULL OR p_station IS NULL OR p_round NOT BETWEEN 1 AND 7 OR p_station<>1+mod(t.start_station+p_round-2,7)
 THEN RAISE EXCEPTION 'Estación incorrecta'; END IF;
 SELECT * INTO old FROM public.lc_scores WHERE team_id=t.id AND station=p_station;
 IF FOUND THEN RETURN jsonb_build_object('elapsed_ms',old.elapsed_ms,'station',old.station,'already',true); END IF;
 elapsed:=extract(epoch FROM(received-h.started_at))*1000;
 IF elapsed<0 OR elapsed>=2940000 THEN RAISE EXCEPTION 'Fuera de tiempo; solicita corrección al coach'; END IF;
 actual_round:=1+floor(elapsed/420000)::int;
 IF actual_round<>p_round THEN RAISE EXCEPTION 'La ronda cambió; solicita corrección al coach'; END IF;
 ms:=floor(elapsed-((actual_round-1)*420000))::int;
 INSERT INTO public.lc_scores(team_id,station,elapsed_ms,recorded_by,recorded_at) VALUES(t.id,p_station,ms,auth.uid(),received);
 RETURN jsonb_build_object('elapsed_ms',ms,'station',p_station,'already',false);
END;
$$;
CREATE OR REPLACE FUNCTION public.lc_correct(p_heat_id uuid,p_team_id uuid,p_station int,p_elapsed_ms int,p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE o uuid:=public.lc_org(true); h public.lc_heats%ROWTYPE; t public.lc_teams%ROWTYPE; prev jsonb; target_round int; elapsed numeric;
BEGIN
 IF p_station IS NULL OR p_station NOT BETWEEN 1 AND 7 OR p_elapsed_ms IS NULL OR p_elapsed_ms NOT BETWEEN 0 AND 420000 OR length(trim(coalesce(p_reason,'')))=0 THEN RAISE EXCEPTION 'Tiempo, estación o motivo inválido'; END IF;
 SELECT * INTO h FROM public.lc_heats WHERE id=p_heat_id AND organization_id=o FOR SHARE;
 IF NOT FOUND OR h.started_at IS NULL OR h.cancelled_at IS NOT NULL THEN RAISE EXCEPTION 'Heat no editable'; END IF;
 SELECT * INTO t FROM public.lc_teams WHERE id=p_team_id AND heat_id=h.id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Equipo no encontrado'; END IF;
 target_round:=1+mod(p_station-t.start_station+7,7);
 elapsed:=extract(epoch FROM(clock_timestamp()-h.started_at))*1000;
 IF elapsed < (target_round-1)*420000+p_elapsed_ms THEN RAISE EXCEPTION 'No se puede registrar un tiempo de una estación futura'; END IF;
 SELECT to_jsonb(s) INTO prev FROM public.lc_scores s WHERE s.team_id=t.id AND s.station=p_station;
 INSERT INTO public.lc_scores(team_id,station,elapsed_ms,recorded_by) VALUES(t.id,p_station,p_elapsed_ms,auth.uid())
 ON CONFLICT(team_id,station) DO UPDATE SET elapsed_ms=excluded.elapsed_ms,recorded_by=excluded.recorded_by,recorded_at=clock_timestamp();
 INSERT INTO public.lc_audit(heat_id,team_id,station,actor,old_value,new_value,reason)
 VALUES(h.id,t.id,p_station,auth.uid(),prev,jsonb_build_object('elapsed_ms',p_elapsed_ms),left(trim(p_reason),500));
END;
$$;
-- Internal helpers stay private; only these explicit RPCs are callable.
REVOKE ALL ON FUNCTION public.lc_org(boolean),public.lc_is_staff(uuid) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.lc_list(),public.lc_members(text),public.lc_snapshot(uuid),public.lc_create_heat(text,text,boolean),public.lc_save_team(uuid,uuid,text,uuid,text[],int),public.lc_remove_team(uuid,uuid),public.lc_start_heat(uuid),public.lc_cancel_heat(uuid,text),public.lc_finish(uuid,uuid,int,int),public.lc_correct(uuid,uuid,int,int,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.lc_list(),public.lc_members(text),public.lc_snapshot(uuid),public.lc_create_heat(text,text,boolean),public.lc_save_team(uuid,uuid,text,uuid,text[],int),public.lc_remove_team(uuid,uuid),public.lc_start_heat(uuid),public.lc_cancel_heat(uuid,text),public.lc_finish(uuid,uuid,int,int),public.lc_correct(uuid,uuid,int,int,text) TO authenticated;
-- Smoke test: all test records are rolled back, including audit.
DO $lc_smoke$
DECLARE
 o constant uuid:='e775f0f4-30e7-48e1-805c-1cd06d85248e';
 actor uuid; old_sub text:=current_setting('request.jwt.claim.sub',true);
 old_claims text:=current_setting('request.jwt.claims',true);
 hid uuid; tid uuid; ans jsonb; repeat_ans jsonb; snap jsonb; was_rolled boolean:=false;
BEGIN
 SELECT m.user_id INTO actor FROM public.organization_members m JOIN public.profiles p ON p.id=m.user_id
 WHERE m.organization_id=o AND m.is_active IS TRUE AND m.role IN ('master_admin','admin','coach')
   AND length(trim(coalesce(p.full_name,'')))>0 ORDER BY CASE WHEN m.role='master_admin' THEN 0 ELSE 1 END,m.user_id LIMIT 1;
 IF actor IS NULL THEN RAISE EXCEPTION 'No hay staff activo para prueba'; END IF;
 PERFORM set_config('request.jwt.claim.sub',actor::text,true);
 PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated')::text,true);
 IF public.lc_org(true) IS DISTINCT FROM o THEN RAISE EXCEPTION 'Organización inesperada en prueba'; END IF;
 BEGIN
  hid:=public.lc_create_heat('hyrox','SMOKE TEST — ROLLBACK',true);
  tid:=public.lc_save_team(hid,NULL,'TEAM TEST',actor,ARRAY['Smoke athlete 2','Smoke athlete 3','Smoke athlete 4'],7);
  IF NOT EXISTS(SELECT 1 FROM public.lc_heats WHERE organization_id=o AND id<>hid AND cancelled_at IS NULL AND started_at IS NOT NULL AND started_at+interval '49 minutes'>clock_timestamp()) THEN
   PERFORM public.lc_start_heat(hid);
  END IF;
  UPDATE public.lc_heats SET started_at=clock_timestamp()-interval '7 minutes 1 second' WHERE id=hid;
  ans:=public.lc_finish(hid,tid,2,1);
  repeat_ans:=public.lc_finish(hid,tid,2,1);
  IF ans->>'station' IS DISTINCT FROM '1' OR (ans->>'elapsed_ms')::int NOT BETWEEN 0 AND 419999
   OR repeat_ans->>'elapsed_ms' IS DISTINCT FROM ans->>'elapsed_ms' OR repeat_ans->>'already' IS DISTINCT FROM 'true'
   OR (SELECT count(*) FROM public.lc_scores WHERE team_id=tid)<>1
  THEN RAISE EXCEPTION 'Fallo en rotación/captura idempotente'; END IF;
  PERFORM public.lc_correct(hid,tid,7,420000,'Smoke CAP');
  snap:=public.lc_snapshot(hid);
  IF jsonb_array_length(snap->'scores')<>2 OR NOT EXISTS(SELECT 1 FROM public.lc_audit WHERE heat_id=hid AND station=7)
   THEN RAISE EXCEPTION 'Fallo de corrección o snapshot'; END IF;
  RAISE EXCEPTION 'LC_SMOKE_ROLLBACK';
 EXCEPTION WHEN raise_exception THEN
  IF SQLERRM<>'LC_SMOKE_ROLLBACK' THEN RAISE; END IF;
  was_rolled:=true;
 END;
 IF NOT was_rolled OR EXISTS(SELECT 1 FROM public.lc_heats WHERE id=hid) THEN RAISE EXCEPTION 'Fallo reversión de prueba'; END IF;
 PERFORM set_config('request.jwt.claim.sub',coalesce(old_sub,''),true);
 PERFORM set_config('request.jwt.claims',coalesce(old_claims,''),true);
 RAISE NOTICE 'LC_SMOKE_OK: rotación, idempotencia, CAP y auditoría; prueba revertida';
END;
$lc_smoke$;
NOTIFY pgrst,'reload schema';
COMMIT;
SELECT to_regprocedure('public.lc_finish(uuid,uuid,integer,integer)') IS NOT NULL AS last_challenge_instalado,
 to_regprocedure('public.lc_snapshot(uuid)') IS NOT NULL AS reloj_y_tablero,
 to_regprocedure('public.lc_correct(uuid,uuid,integer,integer,text)') IS NOT NULL AS respaldo_coach;
