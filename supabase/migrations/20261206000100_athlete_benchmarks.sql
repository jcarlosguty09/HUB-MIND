BEGIN;
CREATE TABLE public.athlete_benchmarks (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 organization_id uuid NOT NULL,
 athlete_id uuid NOT NULL,
 author_id uuid NOT NULL DEFAULT auth.uid(),
 benchmark text NOT NULL CHECK (length(trim(benchmark)) BETWEEN 1 AND 120),
 unit text NOT NULL CHECK (unit IN ('lb','kg','seconds','reps','meters','watts')),
 direction text NOT NULL CHECK(direction IN ('high','low')),
 value numeric NOT NULL CHECK(value > 0 AND value < 10000000),
 performed_on date NOT NULL DEFAULT current_date,
 notes text NOT NULL DEFAULT '' CHECK(length(notes)<=1000),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX athlete_benchmarks_lookup ON public.athlete_benchmarks(organization_id,athlete_id,performed_on DESC);
ALTER TABLE public.athlete_benchmarks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.athlete_benchmarks FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.a360_benchmarks(p_org uuid,p_athlete uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF NOT coalesce(public.a360_allowed(p_org,p_athlete),false) THEN RAISE EXCEPTION 'Acceso denegado'; END IF;
 RETURN coalesce((SELECT jsonb_agg(to_jsonb(b) ORDER BY performed_on DESC,created_at DESC) FROM public.athlete_benchmarks b WHERE organization_id=p_org AND athlete_id=p_athlete),'[]'::jsonb);
END; $$;
CREATE FUNCTION public.a360_benchmark_add(p_org uuid,p_athlete uuid,p_name text,p_unit text,p_direction text,p_value numeric,p_date date,p_notes text DEFAULT '') RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE v_id uuid;
BEGIN
 IF NOT coalesce(public.a360_allowed(p_org,p_athlete),false) THEN RAISE EXCEPTION 'Acceso denegado'; END IF;
 IF p_date > (now() AT TIME ZONE 'America/Mexico_City')::date THEN RAISE EXCEPTION 'Fecha futura'; END IF;
 INSERT INTO public.athlete_benchmarks(organization_id,athlete_id,author_id,benchmark,unit,direction,value,performed_on,notes)
 VALUES(p_org,p_athlete,auth.uid(),lower(regexp_replace(trim(p_name),'[[:space:]]+',' ','g')),p_unit,p_direction,p_value,p_date,coalesce(p_notes,'')) RETURNING id INTO v_id;
 RETURN v_id;
END; $$;
REVOKE ALL ON FUNCTION public.a360_benchmarks(uuid,uuid),public.a360_benchmark_add(uuid,uuid,text,text,text,numeric,date,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.a360_benchmarks(uuid,uuid),public.a360_benchmark_add(uuid,uuid,text,text,text,numeric,date,text) TO authenticated;
COMMIT;