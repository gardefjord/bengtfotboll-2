-- The player list stays readable. Only Kansliet can change roster membership.
drop policy if exists "players_all_anon" on public.players;

create policy "players_read" on public.players
for select to anon, authenticated using (true);

create policy "players_kansliet_insert" on public.players
for insert to authenticated with check (
  exists (
    select 1 from public.semester_accounts a
    where a.user_id = auth.uid() and a.group_id = players.group_id and a.is_admin
  )
);

create policy "players_kansliet_delete" on public.players
for delete to authenticated using (
  exists (
    select 1 from public.semester_accounts a
    where a.user_id = auth.uid() and a.group_id = players.group_id and a.is_admin
  )
);
