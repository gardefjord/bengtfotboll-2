-- Assign accounts to players and grant administrator access through the SQL editor.
create table public.semester_accounts (
  user_id uuid primary key references auth.users on delete cascade,
  group_id uuid not null references public.training_groups on delete cascade,
  player_id uuid unique references public.players on delete set null,
  is_admin boolean not null default false
);

create table public.semester_registration (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.training_groups on delete cascade,
  name text not null,
  deadline date not null,
  estimate_min integer not null check (estimate_min >= 0),
  estimate_max integer not null check (estimate_max >= estimate_min),
  invoice integer check (invoice >= 0),
  phase text not null default 'open' check (phase in ('open', 'closed', 'approved', 'settled')),
  created_at timestamptz not null default now()
);
create unique index semester_one_active_per_group
  on public.semester_registration(group_id) where phase <> 'settled';

create table public.semester_player (
  semester_id uuid references public.semester_registration on delete cascade,
  player_id uuid references public.players on delete restrict,
  answer text check (answer in ('yes', 'no')),
  visited_at timestamptz,
  fee integer check (fee >= 0),
  payment text check (payment in ('unpaid', 'reported', 'paid', 'review')),
  primary key (semester_id, player_id)
);

alter table public.semester_accounts enable row level security;
alter table public.semester_registration enable row level security;
alter table public.semester_player enable row level security;
revoke all on public.semester_accounts, public.semester_registration, public.semester_player from anon, authenticated;
grant select on public.semester_accounts, public.semester_registration, public.semester_player to authenticated;
create policy own_semester_account on public.semester_accounts for select to authenticated using (user_id = auth.uid());
create policy group_semester on public.semester_registration for select to authenticated using (
  exists (select 1 from public.semester_accounts a where a.user_id = auth.uid() and a.group_id = semester_registration.group_id)
);
create policy own_or_admin_semester_player on public.semester_player for select to authenticated using (
  exists (
    select 1 from public.semester_accounts a
    join public.semester_registration s on s.group_id = a.group_id
    where a.user_id = auth.uid() and s.id = semester_player.semester_id and (a.is_admin or a.player_id = semester_player.player_id)
  )
);

-- Serialize changes on the semester row so approval and player responses cannot race.
create function public.semester_action(action text, semester uuid default null, payload jsonb default '{}')
returns void language plpgsql security definer set search_path = '' as $$
declare
  account public.semester_accounts%rowtype;
  entry public.semester_registration%rowtype;
  target uuid;
  cents integer;
begin
  select * into account from public.semester_accounts where user_id = auth.uid();
  if not found then raise exception 'Kontot saknar tillgång till terminsanmälan.'; end if;
  if action = 'create' and account.is_admin then
    insert into public.semester_registration (group_id, name, deadline, estimate_min, estimate_max)
    values (account.group_id, payload->>'name', (payload->>'deadline')::date,
      (payload->>'min')::integer, (payload->>'max')::integer);
    return;
  end if;
  select * into entry from public.semester_registration
    where id = semester and group_id = account.group_id for update;
  if not found then raise exception 'Terminen finns inte.'; end if;

  if action in ('visit', 'answer', 'report') and account.player_id is not null then
    if not exists (select 1 from public.players where id = account.player_id and group_id = account.group_id)
      then raise exception 'Spelaren tillhör inte gruppen.'; end if;
    if action = 'visit' and entry.phase = 'open' then
      insert into public.semester_player(semester_id, player_id, visited_at)
      values (semester, account.player_id, now()) on conflict (semester_id, player_id) do nothing;
      update public.semester_player set visited_at = now()
        where semester_id = semester and player_id = account.player_id and visited_at is null;
    elsif action = 'answer' and entry.phase = 'open'
      and (now() at time zone 'Europe/Stockholm')::date <= entry.deadline
      and payload->>'answer' in ('yes', 'no') then
      insert into public.semester_player(semester_id, player_id, answer, visited_at)
      values (semester, account.player_id, payload->>'answer', now())
      on conflict (semester_id, player_id) do update set answer = excluded.answer,
        visited_at = coalesce(public.semester_player.visited_at, excluded.visited_at);
    elsif action = 'report' and entry.phase = 'approved' then
      update public.semester_player set payment = 'reported'
        where semester_id = semester and player_id = account.player_id and payment = 'unpaid';
    elsif action <> 'visit' then raise exception 'Det går inte att göra den ändringen nu.';
    end if;
    return;
  end if;

  if not account.is_admin then raise exception 'Kanslibehörighet krävs.'; end if;
  if action = 'close' and entry.phase = 'open' then
    update public.semester_registration set phase = 'closed' where id = semester;
  elsif action = 'reopen' and entry.phase = 'closed' then
    update public.semester_registration set phase = 'open', deadline = (payload->>'deadline')::date where id = semester;
  elsif action = 'approve' and entry.phase = 'closed' then
    cents := (payload->>'invoice')::integer;
    if cents is null or cents < 0 then raise exception 'Ange ett giltigt fakturabelopp.'; end if;
    with ranked as (
      select player_id, row_number() over (order by player_id) as position, count(*) over () as participants
      from public.semester_player where semester_id = semester and answer = 'yes'
    )
    update public.semester_player p set payment = 'unpaid',
      fee = cents / ranked.participants + case when ranked.position <= cents % ranked.participants then 1 else 0 end
    from ranked where p.semester_id = semester and p.player_id = ranked.player_id;
    if not found then raise exception 'Minst en spelare måste vara anmäld.'; end if;
    update public.semester_registration set phase = 'approved', invoice = cents where id = semester;
  elsif action = 'settle' and entry.phase = 'approved' and not exists (
    select 1 from public.semester_player where semester_id = semester and fee is not null and payment <> 'paid'
  ) then
    update public.semester_registration set phase = 'settled' where id = semester;
  elsif entry.phase = 'approved' and action in ('confirm', 'review', 'adjust', 'late') then
    target := (payload->>'player')::uuid;
    if not exists (select 1 from public.players where id = target and group_id = entry.group_id)
      then raise exception 'Spelaren tillhör inte gruppen.'; end if;
    if action = 'late' then
      cents := (payload->>'fee')::integer;
      insert into public.semester_player(semester_id, player_id, answer, fee, payment)
      values (semester, target, 'yes', cents, 'unpaid')
      on conflict(semester_id, player_id) do update set answer = 'yes', fee = excluded.fee, payment = 'unpaid'
        where public.semester_player.fee is null;
    elsif action = 'confirm' then
      update public.semester_player set payment = 'paid'
        where semester_id = semester and player_id = target and fee is not null;
    elsif action = 'review' then
      update public.semester_player set payment = 'review'
        where semester_id = semester and player_id = target and payment = 'reported';
    else
      update public.semester_player set fee = (payload->>'fee')::integer
        where semester_id = semester and player_id = target and payment = 'unpaid';
    end if;
  else
    raise exception 'Det går inte att göra den ändringen nu.';
  end if;
end;
$$;
revoke all on function public.semester_action(text, uuid, jsonb) from public;
grant execute on function public.semester_action(text, uuid, jsonb) to authenticated;
