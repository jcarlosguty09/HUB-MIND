begin;

-- One event, with an explicit list of existing HUB-MIND users who can operate it.
create table public.christmas_games_2026_operators (
  user_id uuid primary key references auth.users(id) on delete cascade
);

create table public.christmas_games_2026_event (
  id integer primary key check (id = 2026),
  revision bigint not null default 0,
  state jsonb check (state is null or jsonb_typeof(state) = 'object')
);

create table public.christmas_games_2026_board (
  id integer primary key check (id = 2026),
  revision bigint not null default 0,
  board jsonb check (board is null or jsonb_typeof(board) = 'array')
);

alter table public.christmas_games_2026_operators enable row level security;
alter table public.christmas_games_2026_event enable row level security;
alter table public.christmas_games_2026_board enable row level security;

revoke all on public.christmas_games_2026_operators, public.christmas_games_2026_event,
  public.christmas_games_2026_board from public, anon, authenticated;

grant select on public.christmas_games_2026_operators, public.christmas_games_2026_event to authenticated;
grant select on public.christmas_games_2026_board to anon, authenticated;

create policy christmas_games_2026_own_operator on public.christmas_games_2026_operators
  for select to authenticated using (user_id = (select auth.uid()));

create policy christmas_games_2026_operator_read on public.christmas_games_2026_event
  for select to authenticated using (
    exists (select 1 from public.christmas_games_2026_operators where user_id = (select auth.uid()))
  );

create policy christmas_games_2026_public_board on public.christmas_games_2026_board
  for select to anon, authenticated using (true);

insert into public.christmas_games_2026_event(id) values (2026);
insert into public.christmas_games_2026_board(id) values (2026);

-- The authenticated operator's client sends one validated transition. The
-- revision check serializes writes across stations, including concurrent starts.
create function public.christmas_games_2026_save(
  expected_revision bigint, next_state jsonb, next_board jsonb
) returns bigint
language plpgsql security definer set search_path = ''
as $$
declare
  saved_revision bigint;
begin
  if not exists (
    select 1 from public.christmas_games_2026_operators where user_id = (select auth.uid())
  ) then
    raise exception 'Tu cuenta no tiene acceso a la organización del evento.' using errcode = '42501';
  end if;

  if jsonb_typeof(next_state) is distinct from 'object'
    or jsonb_typeof(next_board) is distinct from 'array' then
    raise exception 'Estado o clasificación inválidos.' using errcode = '22023';
  end if;

  update public.christmas_games_2026_event
    set state = next_state, revision = revision + 1
    where id = 2026 and revision = expected_revision
    returning revision into saved_revision;

  if saved_revision is null then
    raise exception 'Otra estación guardó cambios. Revisa los datos actualizados e inténtalo de nuevo.' using errcode = '40001';
  end if;

  update public.christmas_games_2026_board
    set board = next_board, revision = saved_revision where id = 2026;
  return saved_revision;
end;
$$;

revoke all on function public.christmas_games_2026_save(bigint, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.christmas_games_2026_save(bigint, jsonb, jsonb) to authenticated;

commit;
