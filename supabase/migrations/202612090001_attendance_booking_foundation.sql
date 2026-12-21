-- Additive foundation only. Existing ingestion and credit rules remain active.
begin;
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
commit;
