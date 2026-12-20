alter table public.semester_registration add column swish_number text
  check (swish_number ~ '^(07[0-9]{8}|123[0-9]{7})$');

create function public.kansliet_set_swish(target_group uuid, semester uuid, swish text, final_invoice integer default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  current_phase text;
  number text := regexp_replace(swish, '[[:space:]-]', '', 'g');
begin
  if not public.is_kansliet(target_group) then raise exception 'Kanslibehörighet krävs.'; end if;
  if left(number, 3) = '+46' then number := '0' || substr(number, 4); end if;
  if number is null or number !~ '^(07[0-9]{8}|123[0-9]{7})$' then
    raise exception 'Ange ett Swishnummer med tio siffror.';
  end if;

  select s.phase into current_phase from public.semester_registration s
    where s.id = semester and s.group_id = target_group for update;
  if not found then raise exception 'Terminen finns inte.'; end if;
  if final_invoice is not null then
    perform public.kansliet_action(target_group, 'approve', semester, jsonb_build_object('invoice', final_invoice));
  elsif current_phase <> 'approved' then
    raise exception 'Swishnumret anges när avgiften fastställs.';
  end if;

  update public.semester_registration s set swish_number = number where s.id = semester
    and s.swish_number is distinct from number;
  if found then
    insert into public.kansliet_events(semester_id, actor, kind, detail)
    values (semester, auth.uid(), 'swish', '{}');
  end if;
end $$;

create function public.semester_swish_number(selected_player uuid, semester uuid)
returns text language sql stable security definer set search_path = '' as $$
  select s.swish_number
  from public.semester_registration s
  join public.players p on p.group_id = s.group_id
  join public.semester_player sp on sp.semester_id = s.id and sp.player_id = p.id
  left join public.kansliet_settings ks on ks.group_id = s.group_id
  where s.id = semester and p.id = selected_player and p.archived_at is null
    and s.phase = 'approved' and sp.fee is not null and sp.payment = 'unpaid'
    and coalesce(ks.visible, false)
$$;

revoke all on function public.kansliet_set_swish(uuid, uuid, text, integer) from public, anon;
grant execute on function public.kansliet_set_swish(uuid, uuid, text, integer) to authenticated;
revoke all on function public.semester_swish_number(uuid, uuid) from public;
grant execute on function public.semester_swish_number(uuid, uuid) to anon, authenticated;
