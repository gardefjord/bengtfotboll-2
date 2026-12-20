alter table public.practice_sessions add column if not exists is_cancelled boolean not null default false;
alter table public.players add column archived_at timestamptz;
alter table public.semester_player add column paid_amount integer not null default 0
  check (paid_amount >= 0 and paid_amount <= coalesce(fee, 0));
update public.semester_player set paid_amount = fee where payment = 'paid' and fee is not null;

create table public.kansliet_settings (
  group_id uuid primary key references public.training_groups on delete cascade,
  visible boolean not null default false
);
create table public.kansliet_notes (
  semester_id uuid not null,
  player_id uuid not null,
  note text not null check (length(note) <= 2000),
  primary key (semester_id, player_id),
  foreign key (semester_id, player_id) references public.semester_player on delete cascade
);
create table public.kansliet_events (
  id bigint generated always as identity primary key,
  semester_id uuid not null references public.semester_registration on delete cascade,
  player_id uuid references public.players on delete restrict,
  actor uuid,
  happened_at timestamptz not null default now(),
  kind text not null,
  detail jsonb not null
);
create index kansliet_events_semester_idx on public.kansliet_events(semester_id, happened_at desc);

create function public.is_kansliet(target_group uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select from public.semester_accounts a
    where a.user_id = auth.uid() and a.group_id = target_group and a.is_admin)
$$;
revoke all on function public.is_kansliet(uuid) from public, anon;
grant execute on function public.is_kansliet(uuid) to authenticated;

alter table public.kansliet_settings enable row level security;
alter table public.kansliet_notes enable row level security;
alter table public.kansliet_events enable row level security;
revoke all on public.kansliet_settings, public.kansliet_notes, public.kansliet_events from anon, authenticated;
grant select on public.kansliet_settings, public.kansliet_notes, public.kansliet_events to authenticated;
create policy kansliet_settings_read on public.kansliet_settings for select to authenticated
  using (public.is_kansliet(group_id));
create policy kansliet_notes_read on public.kansliet_notes for select to authenticated
  using (exists (select from public.semester_registration s where s.id = semester_id and public.is_kansliet(s.group_id)));
create policy kansliet_events_read on public.kansliet_events for select to authenticated
  using (exists (select from public.semester_registration s where s.id = semester_id and public.is_kansliet(s.group_id)));

-- Keep previous payment callers working and capture changes made by players as well as Kansliet.
create function public.kansliet_log_player()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.answer is distinct from old.answer then
    insert into public.kansliet_events(semester_id, player_id, actor, kind, detail)
    values (new.semester_id, new.player_id, auth.uid(), 'answer', jsonb_build_object('answer', new.answer));
  end if;
  if new.fee is distinct from old.fee then
    insert into public.kansliet_events(semester_id, player_id, actor, kind, detail)
    values (new.semester_id, new.player_id, auth.uid(), 'fee', jsonb_build_object('amount', new.fee));
  end if;
  if new.payment is distinct from old.payment or new.paid_amount is distinct from coalesce(old.paid_amount, 0) then
    insert into public.kansliet_events(semester_id, player_id, actor, kind, detail)
    values (new.semester_id, new.player_id, auth.uid(), 'payment', jsonb_build_object('payment', new.payment, 'amount', new.paid_amount, 'fee', new.fee));
  end if;
  return new;
end $$;

create function public.kansliet_sync_payment()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.payment = 'paid' then new.paid_amount := coalesce(new.fee, 0); end if;
  return new;
end $$;

create function public.kansliet_log_term()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.phase is distinct from old.phase or new.deadline is distinct from old.deadline then
    insert into public.kansliet_events(semester_id, actor, kind, detail)
    values (new.id, auth.uid(), 'term', jsonb_build_object('phase', new.phase, 'deadline', new.deadline));
  end if;
  return new;
end $$;

create trigger kansliet_payment_amount before insert or update on public.semester_player
  for each row execute function public.kansliet_sync_payment();
create trigger kansliet_player_history after insert or update on public.semester_player
  for each row execute function public.kansliet_log_player();
create trigger kansliet_term_history after insert or update on public.semester_registration
  for each row execute function public.kansliet_log_term();
revoke all on function public.kansliet_log_player(), public.kansliet_sync_payment(), public.kansliet_log_term() from public, anon, authenticated;

create function public.kansliet_action(target_group uuid, action text, semester uuid default null, payload jsonb default '{}')
returns void language plpgsql security definer set search_path = '' as $$
declare
  term public.semester_registration%rowtype;
  entry public.semester_player%rowtype;
  target uuid := (payload->>'player')::uuid;
  cents integer := (payload->>'amount')::integer;
  response text := payload->>'answer';
begin
  if not public.is_kansliet(target_group) then raise exception 'Kanslibehörighet krävs.'; end if;
  if action = 'visibility' then
    insert into public.kansliet_settings(group_id, visible) values (target_group, (payload->>'visible')::boolean)
    on conflict (group_id) do update set visible = excluded.visible;
    return;
  end if;
  if action in ('archive_player', 'restore_player') then
    update public.players set archived_at = case when action = 'archive_player' then now() else null end
    where id = target and group_id = target_group;
    if not found then raise exception 'Spelaren finns inte.'; end if;
    return;
  end if;
  if action = 'create' then
    perform public.semester_action(action, semester, payload);
    return;
  end if;

  select * into term from public.semester_registration where id = semester and group_id = target_group for update;
  if not found then raise exception 'Terminen finns inte.'; end if;
  if term.phase = 'settled' then raise exception 'Terminen är avslutad.'; end if;
  if target is not null then
    if not exists (select from public.players where id = target and group_id = target_group) then
      raise exception 'Spelaren tillhör inte gruppen.';
    end if;
    select * into entry from public.semester_player where semester_id = semester and player_id = target;
  end if;

  if action = 'deadline' and term.phase = 'open' then
    update public.semester_registration set deadline = (payload->>'deadline')::date where id = semester;
  elsif action = 'note' and target is not null then
    insert into public.semester_player(semester_id, player_id) values (semester, target) on conflict do nothing;
    insert into public.kansliet_notes(semester_id, player_id, note) values (semester, target, trim(payload->>'note'))
      on conflict (semester_id, player_id) do update set note = excluded.note;
    insert into public.kansliet_events(semester_id, player_id, actor, kind, detail)
      values (semester, target, auth.uid(), 'note', '{}');
  elsif action = 'answer' and target is not null then
    if response is not null and response not in ('yes', 'no') then raise exception 'Ogiltigt svar.'; end if;
    if entry.fee is not null and response is distinct from 'yes' then
      if entry.paid_amount > 0 or entry.payment <> 'unpaid' then raise exception 'Återställ betalningen innan du ändrar svaret.'; end if;
    elsif term.phase = 'approved' and response = 'yes' and entry.fee is null then
      raise exception 'Ange en avgift för den sena anmälan.';
    end if;
    insert into public.semester_player as p(semester_id, player_id, answer) values (semester, target, response)
      on conflict (semester_id, player_id) do update set answer = excluded.answer,
        fee = case when response = 'yes' then p.fee end,
        payment = case when response = 'yes' then p.payment end;
  elsif action = 'payment' and term.phase = 'approved' then
    if cents is null or entry.fee is null or cents < 0 or cents > entry.fee then
      raise exception 'Ange ett belopp mellan noll och spelarens avgift.';
    end if;
    update public.semester_player set paid_amount = cents,
      payment = case when cents = fee then 'paid' else 'unpaid' end
      where semester_id = semester and player_id = target;
  elsif action = 'settle' then
    insert into public.semester_player(semester_id, player_id)
      select semester, p.id from public.players p where p.group_id = target_group and p.archived_at is null
      on conflict do nothing;
    perform public.semester_action(action, semester, payload);
  elsif action in ('close', 'reopen', 'approve', 'confirm', 'review', 'adjust', 'late') then
    if action = 'adjust' and coalesce(entry.paid_amount, 0) > 0 then raise exception 'Avgiften har delbetalats.'; end if;
    perform public.semester_action(action, semester, payload);
  else
    raise exception 'Åtgärden är inte tillgänglig för den här terminen.';
  end if;
end $$;
revoke all on function public.kansliet_action(uuid, text, uuid, jsonb) from public, anon;
grant execute on function public.kansliet_action(uuid, text, uuid, jsonb) to authenticated;

create function public.kansliet_attendance(target_group uuid)
returns table (player_id uuid, attended bigint, last_date date, session_count bigint, term_label text, terms bigint)
language sql stable security definer set search_path = '' as $$
  with latest as (
    select coalesce(max(s.session_date), (now() at time zone 'Europe/Stockholm')::date) as day
    from public.practice_sessions s where s.group_id = target_group and s.status = 'closed' and not s.is_cancelled
  ), period as (
    select make_date(extract(year from day)::int, case when extract(month from day) < 7 then 1 else 7 end, 1) as start_date
    from latest
  ), sessions as (
    select s.id, s.session_date from public.practice_sessions s
    where s.group_id = target_group and s.status = 'closed' and not s.is_cancelled
  ), info as (
    select p.id, count(*) filter (where s.session_date >= period.start_date) as attended, max(s.session_date) as last_date
    from public.players p cross join period
    join public.attendance a on a.player_id = p.id and a.status = 'yes'
    join sessions s on s.id = a.session_id
    where p.group_id = target_group group by p.id
  )
  select p.id, coalesce(i.attended, 0), i.last_date,
    (select count(*) from sessions where session_date >= period.start_date),
    (case when extract(month from period.start_date) = 1 then 'VT ' else 'HT ' end) || extract(year from period.start_date)::int,
    (select count(*) from public.semester_player sp where sp.player_id = p.id and (sp.answer is not null or sp.fee is not null))
  from public.players p cross join period left join info i on i.id = p.id
  where p.group_id = target_group and public.is_kansliet(target_group)
$$;
revoke all on function public.kansliet_attendance(uuid) from public, anon;
grant execute on function public.kansliet_attendance(uuid) to authenticated;

-- Archiving retains the row and its history, while writes from the public roster are blocked.
drop policy if exists "players_kansliet_delete" on public.players;
drop policy if exists "attendance_all_anon" on public.attendance;
create policy attendance_read on public.attendance for select using (true);
create policy attendance_active_insert on public.attendance for insert
  with check (exists (select from public.players p where p.id = player_id and p.archived_at is null));
create policy attendance_active_update on public.attendance for update
  using (exists (select from public.players p where p.id = player_id and p.archived_at is null))
  with check (exists (select from public.players p where p.id = player_id and p.archived_at is null));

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
  where p.id = selected_player and p.archived_at is null
    and coalesce((select ks.visible from public.kansliet_settings ks where ks.group_id = s.group_id), false)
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
