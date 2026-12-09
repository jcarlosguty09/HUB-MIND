-- Additive foundation only. Existing ingestion and credit rules remain active.
begin;
alter table public.checkins
 add column booking_session_id uuid references public.booking_sessions(id),
 add column booking_id uuid references public.bookings(id);
alter table public.checkins add constraint checkins_booking_identity_check
 check (booking_id is null or booking_session_id is not null);
create unique index checkins_unique_booking on public.checkins(booking_id) where booking_id is not null;
create unique index checkins_unique_booking_session_user on public.checkins(organization_id,user_id,booking_session_id) where user_id is not null and booking_session_id is not null;
-- Regular-class uniqueness must be introduced after checking historical duplicates.
-- Do not remove daily guard until ingestion, assignment and credit processing are switched together.
commit;
