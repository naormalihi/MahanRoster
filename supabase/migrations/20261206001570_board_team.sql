-- 3.5.0: "הצוות שלי" on the board – each user keeps a list of people (names as on the board) and
-- opens their duties in one tap: a team leader's overview of his team. One row per user, his own only.
create table if not exists public.board_teams (
  user_id    uuid primary key default auth.uid(),
  names      text[] not null default '{}',
  updated_at timestamptz not null default now()
);
alter table public.board_teams enable row level security;
create policy board_teams_own on public.board_teams
  for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert, update, delete on public.board_teams to authenticated;
