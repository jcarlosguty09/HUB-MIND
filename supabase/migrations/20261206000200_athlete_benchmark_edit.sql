BEGIN;
CREATE TABLE public.athlete_benchmark_revisions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 benchmark_id uuid NOT NULL REFERENCES public.athlete_benchmarks(id),
 editor_id uuid NOT NULL,
 previous_record jsonb NOT NULL,
 revised_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.athlete_benchmark_revisions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.athlete_benchmark_revisions FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.a360_benchmark_edit(p_id uuid,p_name text,p_unit text,p_direction text,p_value numeric,p_date date,p_notes text DEFAULT '') RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE b public.athlete_benchmarks%ROWTYPE;
BEGIN
 SELECT * INTO b FROM public.athlete_benchmarks WHERE id=p_id FOR UPDATE;
 IF NOT FOUND OR NOT coalesce(public.a360_allowed(b.organization_id,b.athlete_id),false) THEN RAISE EXCEPTION 'Acceso denegado'; END IF;
 IF p_date > (now() AT TIME ZONE 'America/Mexico_City')::date THEN RAISE EXCEPTION 'Fecha futura'; END IF;
 INSERT INTO public.athlete_benchmark_revisions(benchmark_id,editor_id,previous_record) VALUES(b.id,auth.uid(),to_jsonb(b));
 UPDATE public.athlete_benchmarks SET benchmark=lower(regexp_replace(trim(p_name),'[[:space:]]+',' ','g')),unit=p_unit,direction=p_direction,value=p_value,performed_on=p_date,notes=coalesce(p_notes,'') WHERE id=b.id;
END; $$;
REVOKE ALL ON FUNCTION public.a360_benchmark_edit(uuid,text,text,text,numeric,date,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.a360_benchmark_edit(uuid,text,text,text,numeric,date,text) TO authenticated;
COMMIT;