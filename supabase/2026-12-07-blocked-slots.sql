-- =============================================================================
--  도립 훈련소 — 예약 차단(blocked_slots) 추가 + 공휴일 대응 스키마 변경
--  2026-12-07 · supabase-setup.sql 과 같은 내용(차이분만). 여러 번 실행해도 안전합니다.
--  대상: Supabase 프로젝트 yarieqkukjtxmhxemkjx
-- =============================================================================

-- 4-1) 예약 차단(차단해 둔 날·시간) --------------------------------------------
--    hour 가 null 이면 그 날 종일, 0~23 이면 그 한 시간만 새 예약을 차단합니다.
--    이미 잡힌 예약은 그대로 두고, 새 예약만 차단합니다.
create table if not exists public.blocked_slots (
  id         uuid primary key default gen_random_uuid(),
  block_date date not null,
  hour       integer check (hour is null or (hour >= 0 and hour <= 23)),
  reason     text,
  created_at timestamptz not null default now()
);

comment on table  public.blocked_slots is '예약을 차단해 둔 날·시간. hour 가 null 이면 종일 차단.';
comment on column public.blocked_slots.hour is 'null = 종일 차단 | 0~23 = 그 한 시간 슬롯만 차단';

-- 같은 날·같은 시간은 한 줄만 (종일 차단은 coalesce(hour, -1) = -1 로 구분)
create unique index if not exists blocked_slots_date_hour_uidx
  on public.blocked_slots (block_date, (coalesce(hour, -1)));

create index if not exists blocked_slots_date_idx
  on public.blocked_slots (block_date);

-- 처음 차단해 두는 날: 2027-01-30 10:00·11:00 (해부학 오프라인 수업)
insert into public.blocked_slots (block_date, hour, reason)
values ('2027-01-30', 10, '해부학 오프라인 수업'),
       ('2027-01-30', 11, '해부학 오프라인 수업')
on conflict (block_date, (coalesce(hour, -1))) do nothing;

-- =============================================================================
-- get_booking_schedule : blocked 필드 추가(차단된 시간은 open·open_120·cutoff 모두 false)
-- =============================================================================
create or replace function public.get_booking_schedule(
  p_start_date date default null,
  p_days integer default 14
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid   uuid := auth.uid();
  v_today date := public.kst_today();
  v_start date;
  v_end   date;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'code', 'auth');
  end if;

  v_start := greatest(coalesce(p_start_date, v_today), v_today);
  v_end   := least(v_start + (least(greatest(coalesce(p_days, 14), 1), 14) - 1), v_today + 13);
  if v_end < v_start then
    v_end := v_start;
  end if;

  return jsonb_build_object(
    'ok', true,
    'today', v_today,
    'horizon_end', v_today + 13,
    'start_date', v_start,
    'slots', coalesce((
      select jsonb_agg(jsonb_build_object(
               'slot_date', d.dt::date,
               'weekday', extract(dow from d.dt)::integer,
               'start_hour', s.start_hour,
               'slot_kind', s.slot_kind,
               'label', k.label_ko,
               'capacity', k.capacity,
               'past', (public.slot_start_at(d.dt::date, s.start_hour) <= now()),
               'blocked', bl.blocked,
               'cutoff', (not bl.blocked
                          and not public.is_admin()
                          and public.slot_start_at(d.dt::date, s.start_hour) - interval '1 hour' <= now()),
               'open', (not bl.blocked
                        and (public.slot_load(d.dt::date, s.start_hour, s.slot_kind) < k.capacity)
                        and (public.is_admin()
                             or public.slot_start_at(d.dt::date, s.start_hour) - interval '1 hour' > now())),
               'open_120', case when s.slot_kind = 'hb' then (
                   not bl.blocked
                   and not bl.blocked_next
                   and exists (
                     select 1 from public.schedule_slots s2
                      where s2.version_id = v.id
                        and s2.weekday = s.weekday
                        and s2.start_hour = s.start_hour + 1
                        and s2.slot_kind = 'hb'
                   )
                   and public.slot_load(d.dt::date, s.start_hour + 1, 'hb') < k.capacity
                   and public.slot_load(d.dt::date, s.start_hour, 'hb') < k.capacity
                   and (public.is_admin()
                        or public.slot_start_at(d.dt::date, s.start_hour) - interval '1 hour' > now())
                 ) else null end,
               'my_status', (
                   select r.status
                     from public.reservations r
                    where r.user_id = v_uid
                      and r.slot_date = d.dt
                      and r.status in ('booked', 'attended', 'noshow')
                      and s.start_hour >= r.start_hour
                      and s.start_hour < r.start_hour + r.duration_hours
                    limit 1
                 ),
               'my_id', (
                   select r.id
                     from public.reservations r
                    where r.user_id = v_uid
                      and r.slot_date = d.dt
                      and r.status in ('booked', 'attended', 'noshow')
                      and s.start_hour >= r.start_hour
                      and s.start_hour < r.start_hour + r.duration_hours
                    limit 1
                 )
             ) order by d.dt, s.start_hour)
        from generate_series(v_start::timestamp, v_end::timestamp, interval '1 day') as d(dt)
        join lateral (
          select public.schedule_version_for(d.dt::date) as id
        ) v on true
        join public.schedule_slots s
          on s.version_id = v.id
         and s.weekday = extract(dow from d.dt)::smallint
        join public.slot_kinds k on k.kind = s.slot_kind
        join lateral (
          select exists (
                   select 1 from public.blocked_slots b
                    where b.block_date = d.dt::date
                      and (b.hour is null or b.hour = s.start_hour)
                 ) as blocked,
                 exists (
                   select 1 from public.blocked_slots b2
                    where b2.block_date = d.dt::date
                      and (b2.hour is null or b2.hour = s.start_hour + 1)
                 ) as blocked_next
        ) bl on true
    ), '[]'::jsonb)
  );
end;
$$;

-- =============================================================================
-- book_slot : 회원이 막힌 날·시간을 예약하면 code=blocked 로 거절
-- =============================================================================
create or replace function public.book_slot(
  p_date         date,
  p_start_hour   integer,
  p_program_type text,
  p_pass_id      uuid default null,
  p_user_id      uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor    uuid := auth.uid();
  v_target   uuid;
  v_today    date := public.kst_today();
  v_start_at timestamptz;
  v_kind     text;
  v_duration integer;
  v_capacity integer;
  v_version  bigint;
  v_approved boolean;
  v_pass     public.passes%rowtype;
  v_booked   integer := 0;
  v_hour     integer;
  v_load     integer;
  v_overlap  uuid;
  v_id       uuid;
begin
  if v_actor is null then
    return jsonb_build_object('ok', false, 'code', 'auth', 'message', '로그인이 필요합니다.');
  end if;

  v_target := coalesce(p_user_id, v_actor);
  if v_target <> v_actor and not public.is_admin() then
    return jsonb_build_object('ok', false, 'code', 'forbidden', 'message', '다른 회원 대신 예약할 권한이 없습니다.');
  end if;

  -- 승인된 회원(또는 관리자)만 예약할 수 있습니다.
  select p.approved into v_approved
    from public.profiles p
   where p.id = v_target;

  if v_approved is not true then
    return jsonb_build_object('ok', false, 'code', 'unapproved', 'message', '승인된 회원만 예약할 수 있습니다.');
  end if;

  if p_start_hour is null or p_start_hour < 0 or p_start_hour > 23 then
    return jsonb_build_object('ok', false, 'code', 'time', 'message', '시간이 올바르지 않습니다.');
  end if;

  select ps.kind, ps.duration_hours
    into v_kind, v_duration
    from public.program_settings ps
   where ps.program_type = p_program_type and ps.active;

  if v_kind is null then
    return jsonb_build_object('ok', false, 'code', 'program', 'message', '알 수 없는 수강권 종류입니다.');
  end if;

  if p_date is null then
    return jsonb_build_object('ok', false, 'code', 'date', 'message', '날짜를 골라 주세요.');
  end if;

  if p_date < v_today then
    return jsonb_build_object('ok', false, 'code', 'past', 'message', '지난 날짜는 예약할 수 없습니다.');
  end if;

  -- 관리자가 차단해 둔 날·시간은 회원이 예약할 수 없습니다.
  -- (종일 차단이면 어느 시간이든, 120분은 두 시간 중 하나라도 차단되었으면 불가. 관리자는 예외)
  if not public.is_admin() then
    if exists (
      select 1 from public.blocked_slots b
       where b.block_date = p_date
         and (b.hour is null or b.hour between p_start_hour and (p_start_hour + v_duration - 1))
    ) then
      return jsonb_build_object('ok', false, 'code', 'blocked',
        'message', '예약이 차단된 시간입니다. 훈련소로 연락해 주세요.');
    end if;
  end if;

  -- 회원은 2주 안의 날짜만. 관리자는 그 이후 날짜도 대신 예약할 수 있습니다.
  if p_date > v_today + 13 and not public.is_admin() then
    return jsonb_build_object('ok', false, 'code', 'horizon', 'message', '예약은 오늘부터 2주(14일) 안의 날짜만 가능합니다.');
  end if;

  v_start_at := public.slot_start_at(p_date, p_start_hour);
  if v_start_at <= now() then
    return jsonb_build_object('ok', false, 'code', 'past', 'message', '이미 지난 시간입니다.');
  end if;

  -- 회원은 수업 시작 1시간 전까지만 예약 (관리자는 1시간 이내라도 대신 예약할 수 있음)
  if not public.is_admin() and v_start_at - interval '1 hour' <= now() then
    return jsonb_build_object('ok', false, 'code', 'cutoff',
      'message', '수업 1시간 전부터는 예약할 수 없습니다. 훈련소로 연락해 주세요.');
  end if;

  v_version := public.schedule_version_for(p_date);
  if v_version is null then
    return jsonb_build_object('ok', false, 'code', 'closed', 'message', '그 날짜의 시간표가 아직 없습니다.');
  end if;

  if not exists (
    select 1 from public.schedule_slots s
     where s.version_id = v_version
       and s.weekday = extract(dow from p_date)::smallint
       and s.start_hour = p_start_hour
       and s.slot_kind = v_kind
  ) then
    return jsonb_build_object('ok', false, 'code', 'slot', 'message', '그 시간에는 예약할 수 없습니다.');
  end if;

  if v_duration = 2 then
    if p_start_hour + 1 > 23 or not exists (
      select 1 from public.schedule_slots s
       where s.version_id = v_version
         and s.weekday = extract(dow from p_date)::smallint
         and s.start_hour = p_start_hour + 1
         and s.slot_kind = v_kind
    ) then
      return jsonb_build_object('ok', false, 'code', 'slot_next',
        'message', '120분 수업은 두 시간이 연속으로 열린 시간에만 예약할 수 있습니다.');
    end if;
  end if;

  -- 수강권 고르기 (지정하지 않으면 만료가 가까운 것부터)
  if p_pass_id is not null then
    select * into v_pass
      from public.passes
     where id = p_pass_id and user_id = v_target;
  else
    select * into v_pass
      from public.passes pa
     where pa.user_id = v_target
       and pa.program_type = p_program_type
       and pa.active
       and pa.expires_on >= p_date
       and (pa.total_sessions - pa.used_sessions - coalesce((
              select count(*)::integer from public.reservations r
               where r.pass_id = pa.id and r.status = 'booked'), 0)) > 0
     order by pa.expires_on asc, pa.created_at asc
     limit 1;
  end if;

  if v_pass.id is null then
    return jsonb_build_object('ok', false, 'code', 'no_pass', 'message', '사용할 수 있는 수강권이 없습니다.');
  end if;
  if v_pass.program_type <> p_program_type then
    return jsonb_build_object('ok', false, 'code', 'pass_mismatch', 'message', '이 수강권으로는 그 수업을 예약할 수 없습니다.');
  end if;
  if not v_pass.active then
    return jsonb_build_object('ok', false, 'code', 'pass_inactive', 'message', '정지된 수강권입니다.');
  end if;
  if v_pass.expires_on < v_today then
    return jsonb_build_object('ok', false, 'code', 'pass_expired', 'message', '유효기간이 지난 수강권입니다.');
  end if;
  if p_date > v_pass.expires_on then
    return jsonb_build_object('ok', false, 'code', 'pass_expired_on_date',
      'message', '예약하려는 날짜가 수강권 만료일을 지났습니다.');
  end if;

  -- 같은 수강권으로 예약이 동시에 여러 건 들어와도 회차를 넘기지 않도록,
  -- 잔여 회차 확인·중복 확인·정원 잠금보다 먼저 수강권 단위로 잠급니다.
  perform pg_advisory_xact_lock(
    hashtextextended('dorip-pass:' || v_pass.id::text, 0));

  select count(*)::integer into v_booked
    from public.reservations r
   where r.pass_id = v_pass.id and r.status = 'booked';

  if v_pass.used_sessions + v_booked >= v_pass.total_sessions then
    return jsonb_build_object('ok', false, 'code', 'no_remaining', 'message', '남은 회차가 없습니다.');
  end if;

  -- 같은 시간 중복
  select r.id into v_overlap
    from public.reservations r
   where r.user_id = v_target
     and r.slot_date = p_date
     and r.status in ('booked', 'attended', 'noshow')
     and r.start_hour < p_start_hour + v_duration
     and p_start_hour < r.start_hour + r.duration_hours
   limit 1;

  if v_overlap is not null then
    return jsonb_build_object('ok', false, 'code', 'duplicate', 'message', '같은 시간에 이미 예약이 있습니다.');
  end if;

  select k.capacity into v_capacity from public.slot_kinds k where k.kind = v_kind;

  -- 정원 확인 (같은 시간에 동시에 예약이 들어와도 넘치지 않게 잠금)
  for v_hour in p_start_hour .. (p_start_hour + v_duration - 1) loop
    perform pg_advisory_xact_lock(
      hashtextextended('dorip-slot:' || p_date::text || ':' || v_hour::text, 0));
  end loop;

  for v_hour in p_start_hour .. (p_start_hour + v_duration - 1) loop
    v_load := public.slot_load(p_date, v_hour, v_kind);
    if v_load >= v_capacity then
      return jsonb_build_object('ok', false, 'code', 'full',
        'message', to_char(make_time(v_hour, 0, 0), 'HH24:MI') || ' 시간이 마감되었습니다.');
    end if;
  end loop;

  insert into public.reservations
    (user_id, pass_id, slot_date, start_hour, duration_hours, slot_kind, program_type, status, created_by)
  values
    (v_target, v_pass.id, p_date, p_start_hour::smallint, v_duration, v_kind, p_program_type, 'booked', v_actor)
  returning id into v_id;

  return jsonb_build_object('ok', true, 'id', v_id, 'message', '예약했습니다.');
end;
$$;

-- =============================================================================
-- admin_day_schedule : 관리자 화면에 슬롯별 blocked·blocked_reason, 날짜별 blocked_all_day
-- =============================================================================
create or replace function public.admin_day_schedule(p_date date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_version bigint;
  v_out     jsonb;
  v_weekday smallint;
begin
  if not public.is_admin() then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;

  if p_date is null then
    return jsonb_build_object('ok', false, 'code', 'date');
  end if;

  v_version := public.schedule_version_for(p_date);
  v_weekday := extract(dow from p_date)::smallint;

  if v_version is null then
    return jsonb_build_object('ok', true, 'date', p_date, 'weekday', v_weekday, 'version', null, 'slots', '[]'::jsonb);
  end if;

  select jsonb_build_object(
    'ok', true,
    'date', p_date,
    'weekday', v_weekday,
    'version_label', (select sv.label from public.schedule_versions sv where sv.id = v_version),
    'blocked_all_day', exists (
      select 1 from public.blocked_slots b
       where b.block_date = p_date and b.hour is null
    ),
    'slots', coalesce((
      select jsonb_agg(t.slot_json order by t.start_hour)
        from (
          select s.start_hour,
                 jsonb_build_object(
                   'start_hour', s.start_hour,
                   'slot_kind', s.slot_kind,
                   'label', k.label_ko,
                   'capacity', k.capacity,
                   'load', public.slot_load(p_date, s.start_hour, s.slot_kind),
                   'past', (public.slot_start_at(p_date, s.start_hour) <= now()),
                   'blocked', exists (
                     select 1 from public.blocked_slots b
                      where b.block_date = p_date
                        and (b.hour is null or b.hour = s.start_hour)
                   ),
                   'blocked_reason', (
                     select b.reason from public.blocked_slots b
                      where b.block_date = p_date
                        and (b.hour is null or b.hour = s.start_hour)
                      order by b.hour nulls first
                      limit 1
                   ),
                   'reservations', coalesce((
                     select jsonb_agg(jsonb_build_object(
                              'id', r.id,
                              'user_id', r.user_id,
                              'name', coalesce(nullif(p.name, ''), split_part(coalesce(p.email, ''), '@', 1), '회원'),
                              'email', p.email,
                              'phone', null,
                              'program_type', r.program_type,
                              'label', ps.label_ko,
                              'duration_hours', r.duration_hours,
                              'status', r.status,
                              'start_hour', r.start_hour,
                              'session_index', case when r.pass_id is null then null else (
                                  select count(*)::integer from public.reservations y
                                   where y.pass_id = r.pass_id
                                     and y.status <> 'canceled'
                                     and (y.slot_date, y.start_hour) <= (r.slot_date, r.start_hour)
                                ) end,
                              'pass_total', pa.total_sessions,
                              'pass_remaining', public.pass_remaining(r.pass_id),
                              'pass_expires_on', pa.expires_on
                            ) order by r.start_hour, r.created_at)
                       from public.reservations r
                       join public.profiles p on p.id = r.user_id
                       left join public.passes pa on pa.id = r.pass_id
                       left join public.program_settings ps on ps.program_type = r.program_type
                      where r.slot_date = p_date
                        and r.slot_kind = s.slot_kind
                        and r.status in ('booked', 'attended', 'noshow')
                        and s.start_hour >= r.start_hour
                        and s.start_hour < r.start_hour + r.duration_hours
                     ), '[]'::jsonb)
                 ) as slot_json
            from public.schedule_slots s
            join public.slot_kinds k on k.kind = s.slot_kind
           where s.version_id = v_version and s.weekday = v_weekday
        ) t
    ), '[]'::jsonb)
  ) into v_out;

  return v_out;
end;
$$;

-- =============================================================================
-- 관리자용 : 차단해 둔 목록 조회 / 차단·해제
-- =============================================================================
create or replace function public.admin_list_blocked_slots(p_from date default current_date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_out jsonb;
begin
  if not public.is_admin() then
    raise exception '관리자만 사용할 수 있습니다.';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', b.id,
           'block_date', b.block_date,
           'hour', b.hour,
           'reason', b.reason,
           'created_at', b.created_at
         ) order by b.block_date asc, b.hour asc nulls first), '[]'::jsonb)
    into v_out
    from public.blocked_slots b
   where b.block_date >= coalesce(p_from, current_date);

  return v_out;
end;
$$;

create or replace function public.admin_set_block_slot(
  p_date    date,
  p_hour    integer default null,
  p_blocked boolean default true,
  p_reason  text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception '관리자만 사용할 수 있습니다.';
  end if;

  if p_date is null then
    return jsonb_build_object('ok', false, 'code', 'date', 'message', '날짜를 골라 주세요.');
  end if;

  if p_hour is not null and (p_hour < 0 or p_hour > 23) then
    return jsonb_build_object('ok', false, 'code', 'time', 'message', '시간이 올바르지 않습니다.');
  end if;

  if coalesce(p_blocked, true) then
    if p_hour is null then
      delete from public.blocked_slots b
       where b.block_date = p_date and b.hour is not null;
    end if;

    insert into public.blocked_slots (block_date, hour, reason)
    values (p_date, p_hour, nullif(btrim(coalesce(p_reason, '')), ''))
    on conflict (block_date, (coalesce(hour, -1))) do update
      set reason = coalesce(excluded.reason, public.blocked_slots.reason);

    return jsonb_build_object('ok', true, 'message', '예약을 차단했습니다.');
  end if;

  delete from public.blocked_slots b
   where b.block_date = p_date
     and b.hour is not distinct from p_hour;

  return jsonb_build_object('ok', true, 'message', '차단을 해제했습니다.');
end;
$$;

-- =============================================================================
-- RLS + 권한
-- =============================================================================
alter table public.blocked_slots enable row level security;

-- 12-7) blocked_slots : 승인된 회원은 조회만, 추가·수정·삭제는 관리자만
--    (실제 추가·삭제는 admin_set_block_slot 함수로 합니다)
drop policy if exists "blocked_slots_select" on public.blocked_slots;
create policy "blocked_slots_select"
  on public.blocked_slots for select
  to authenticated
  using (public.is_approved_member() or public.is_admin());

drop policy if exists "blocked_slots_admin_all" on public.blocked_slots;
create policy "blocked_slots_admin_all"
  on public.blocked_slots for all
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

grant select, insert, update, delete on public.blocked_slots to authenticated;

revoke all on function public.get_booking_schedule(date, integer) from public, anon;
revoke all on function public.book_slot(date, integer, text, uuid, uuid) from public, anon;
revoke all on function public.admin_day_schedule(date) from public, anon;
revoke all on function public.admin_list_blocked_slots(date) from public, anon;
revoke all on function public.admin_set_block_slot(date, integer, boolean, text) from public, anon;

grant execute on function public.get_booking_schedule(date, integer) to authenticated;
grant execute on function public.book_slot(date, integer, text, uuid, uuid) to authenticated;
grant execute on function public.admin_day_schedule(date) to authenticated;
grant execute on function public.admin_list_blocked_slots(date) to authenticated;
grant execute on function public.admin_set_block_slot(date, integer, boolean, text) to authenticated;

-- 확인
-- select * from public.blocked_slots order by block_date, hour nulls first;
