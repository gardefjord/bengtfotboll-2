-- Player actions use the selected roster entry, like training attendance.
-- Admin actions stay in semester_action and require an authenticated admin.
create or replace function public.semester_player_access(
  selected_player uuid, action text, expected_semester uuid default null, response text default null
)
returns table (
  id uuid, name text, deadline date, estimate_min integer, estimate_max integer,
  phase text, answer text, fee integer, payment text
)
language plpgsql security definer set search_path = '' as $$
declare
  current_term public.semester_registration%rowtype;
begin
  if action is null or action not in ('visit', 'answer', 'report') then
    raise exception 'Det går inte att göra den ändringen som spelare.';
  end if;

  select s.* into current_term
  from public.semester_registration s
  join public.players p on p.group_id = s.group_id
  where p.id = selected_player
  order by s.created_at desc, s.id desc
  limit 1 for update of s;

  if action <> 'visit' and (current_term.id is null or current_term.id is distinct from expected_semester) then
    raise exception 'Terminen har ändrats. Ladda om sidan och försök igen.';
  end if;
  if current_term.id is null then return; end if;

  if action = 'visit' and current_term.phase = 'open' then
    insert into public.semester_player as player (semester_id, player_id, visited_at)
    values (current_term.id, selected_player, now())
    on conflict (semester_id, player_id) do update set visited_at = excluded.visited_at
    where player.visited_at is null;
  elsif action = 'answer' and current_term.phase = 'open'
    and (now() at time zone 'Europe/Stockholm')::date <= current_term.deadline
    and response in ('yes', 'no') then
    insert into public.semester_player as player (semester_id, player_id, answer, visited_at)
    values (current_term.id, selected_player, response, now())
    on conflict (semester_id, player_id) do update set answer = excluded.answer,
      visited_at = coalesce(player.visited_at, excluded.visited_at);
  elsif action = 'report' and current_term.phase = 'approved' then
    update public.semester_player p set payment = 'reported'
    where p.semester_id = current_term.id and p.player_id = selected_player and p.payment = 'unpaid';
  elsif action <> 'visit' then
    raise exception 'Det går inte att göra den ändringen nu.';
  end if;

  return query
    select s.id, s.name, s.deadline, s.estimate_min, s.estimate_max, s.phase, p.answer, p.fee, p.payment
    from public.semester_registration s
    left join public.semester_player p on p.semester_id = s.id and p.player_id = selected_player
    where s.id = current_term.id;
end;
$$;

revoke execute on function public.semester_action(text, uuid, jsonb) from anon;

revoke all on function public.semester_player_access(uuid, text, uuid, text) from public;
grant execute on function public.semester_player_access(uuid, text, uuid, text) to anon, authenticated;

-- Remove the earlier local-only estimate endpoint if it was installed during testing.
drop function if exists public.semester_fee_overview(uuid);
