-- =============================================================================
--  도립 물구나무 훈련소 — 1:1 수업 기능 (2026-12-09)
--  적용: Supabase Dashboard → SQL Editor → 이 파일 전체 실행 (여러 번 실행해도 안전)
--
--  들어 있는 것
--   1. slot_kinds.kind / program_settings.program_type 제약 확장 + 'private'(1:1 수업) 추가
--      · slot_kinds 'private' 정원 1명
--      · program_settings 'private' = 라벨 '1:1 수업', 종류 private, 기본 길이 1시간
--      · schedule_slots 에는 'private' 칸을 넣지 않습니다(고정 시간표 없음)
--   2. private_taken(date, hour) — 그 시간에 1:1 예약(booked·attended·noshow)이 있는지
--   3. get_booking_schedule() — 1:1 예약이 있는 시간은 open·open_120 을 false 로(회원 화면 '마감',
--      이름·인원은 돌려주지 않음)
--   4. book_slot() — 1:1 예약이 있는 시간은 거절, 1:1 프로그램은 이 함수로 받지 않음
--   5. admin_day_schedule() — 고정 시간표에 없는 시간의 1:1 예약도 하루 화면에 '1:1 수업' 칸으로 표시,
--      각 칸에 private_blocked 표시(일반 칸이면 화면에서 '+ 예약'을 숨김)
--   6. admin_book_private(user, date, start_hour, duration_hours, pass_id) — 관리자 1:1 예약 RPC
--      · 수강권은 회원의 1:1 수업 수강권을 자동 선택, 없으면 수강권 없이(pass_id null) 등록
--      · 같은 시간에 다른 예약이 있으면 거절
--   7. sync_reservation_calendar() — 캘린더 제목 약어에 '1:1' 추가
--   8. 권한 정리 (authenticated 만 execute)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1) 프로그램·칸 정의 확장
-- -----------------------------------------------------------------------------
alter table public.slot_kinds drop constraint if exists slot_kinds_kind_check;
alter table public.slot_kinds add constraint slot_kinds_kind_check
  check (kind in ('hb', 'yoga', 'free', 'private'));

insert into public.slot_kinds (kind, label_ko, capacity) values
  ('private', '1:1 수업', 1)
on conflict (kind) do update
  set label_ko = excluded.label_ko;

alter table public.program_settings drop constraint if exists program_settings_program_type_check;
alter table public.program_settings add constraint program_settings_program_type_check
  check (program_type in ('60', '120', 'yoga', 'free', 'private'));

insert into public.program_settings (program_type, label_ko, kind, duration_hours, sort_order) values
  ('private', '1:1 수업', 'private', 1, 5)
on conflict (program_type) do update
  set label_ko       = excluded.label_ko,
      kind           = excluded.kind,
      duration_hours = excluded.duration_hours,
      sort_order     = excluded.sort_order;

-- -----------------------------------------------------------------------------
-- 2) 함수
-- -----------------------------------------------------------------------------


-- >>> private_taken

create or replace function public.private_taken(p_date date, p_hour integer)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
      from public.reservations r
     where r.slot_date = p_date
       and r.slot_kind = 'private'
       and r.status in ('booked', 'attended', 'noshow')
       and p_hour >= r.start_hour
       and p_hour < r.start_hour + r.duration_hours
  );
$$;



-- >>> get_booking_schedule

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
                        and not public.private_taken(d.dt::date, s.start_hour)
                        and (public.slot_load(d.dt::date, s.start_hour, s.slot_kind) < k.capacity)
                        and (public.is_admin()
                             or public.slot_start_at(d.dt::date, s.start_hour) - interval '1 hour' > now())),
               'open_120', case when s.slot_kind = 'hb' then (
                   not bl.blocked
                   and not bl.blocked_next
                   and not public.private_taken(d.dt::date, s.start_hour)
                   and not public.private_taken(d.dt::date, s.start_hour + 1)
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



-- >>> book_slot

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
  v_actor      uuid := auth.uid();
  v_target     uuid;
  v_today      date := public.kst_today();
  v_start_at   timestamptz;
  v_kind       text;
  v_duration   integer;
  v_capacity   integer;
  v_version    bigint;
  v_approved   boolean;
  v_pass       public.passes%rowtype;
  v_booked     integer := 0;
  v_hour       integer;
  v_load       integer;
  v_overlap    uuid;
  v_id         uuid;
  v_admin_free boolean := false;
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

  -- 1:1 수업은 고정 시간표 칸이 없고 관리자가 날짜·시각을 직접 정하므로
  -- 이 함수(회원·관리자 공용 예약)로는 넣지 않습니다. → admin_book_private()
  if v_kind = 'private' then
    return jsonb_build_object('ok', false, 'code', 'private_only',
      'message', '1:1 수업은 관리 화면에서 넣어 주세요.');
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

  -- 관리자 본인이 예약할 때는 수강권 없이 (모든 프로그램, 횟수·기간 제한 없음).
  --   다른 회원을 대신 예약할 때는 그 회원의 수강권이 그대로 필요합니다.
  v_admin_free := (p_pass_id is null
                   and v_target = v_actor
                   and public.is_admin());

  if not v_admin_free then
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

  -- 1:1 수업이 잡힌 시간은 훈련소를 혼자 쓰므로 다른 예약을 받지 않습니다(관리자 포함).
  for v_hour in p_start_hour .. (p_start_hour + v_duration - 1) loop
    if public.private_taken(p_date, v_hour) then
      return jsonb_build_object('ok', false, 'code', 'private_taken',
        'message', to_char(make_time(v_hour, 0, 0), 'HH24:MI') || ' 시간에는 1:1 수업이 있어 예약할 수 없습니다.');
    end if;
  end loop;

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
    (v_target, case when v_admin_free then null else v_pass.id end,
     p_date, p_start_hour::smallint, v_duration, v_kind, p_program_type, 'booked', v_actor)
  returning id into v_id;

  return jsonb_build_object('ok', true, 'id', v_id, 'message', '예약했습니다.');
end;
$$;



-- >>> admin_day_schedule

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
      select jsonb_agg(t.slot_json order by t.start_hour, t.slot_kind)
        from (
          select b.start_hour,
                 b.slot_kind,
                 jsonb_build_object(
                   'start_hour', b.start_hour,
                   'slot_kind', b.slot_kind,
                   'label', k.label_ko,
                   'capacity', k.capacity,
                   'load', public.slot_load(p_date, b.start_hour, b.slot_kind),
                   'past', (public.slot_start_at(p_date, b.start_hour) <= now()),
                   -- 이 시간에 1:1 수업이 잡려 있으면 일반 예약은 받지 않습니다(화면에서 '+ 예약' 숨감).
                   'private_blocked', public.private_taken(p_date, b.start_hour),
                   'blocked', exists (
                     select 1 from public.blocked_slots b2
                      where b2.block_date = p_date
                        and (b2.hour is null or b2.hour = b.start_hour)
                   ),
                   'blocked_reason', (
                     select b2.reason from public.blocked_slots b2
                      where b2.block_date = p_date
                        and (b2.hour is null or b2.hour = b.start_hour)
                      order by b2.hour nulls first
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
                              -- 회차 = 수기로 차감한 초기 회차 + 이 예약까지 남아 있는 예약 수
                              --   (get_my_overview 와 같은 식)
                              'session_index', case when r.pass_id is null then null else
                                greatest(0,
                                  coalesce(pa.used_sessions, 0)
                                  - (select count(*)::integer from public.reservations y
                                      where y.pass_id = r.pass_id
                                        and y.status in ('attended', 'noshow')))
                                + (select count(*)::integer from public.reservations y
                                     where y.pass_id = r.pass_id
                                       and y.status <> 'canceled'
                                       and (y.slot_date, y.start_hour) <= (r.slot_date, r.start_hour))
                              end,
                              'pass_total', pa.total_sessions,
                              'pass_remaining', public.pass_remaining(r.pass_id),
                              'pass_expires_on', pa.expires_on
                            ) order by r.start_hour, r.created_at)
                       from public.reservations r
                       join public.profiles p on p.id = r.user_id
                       left join public.passes pa on pa.id = r.pass_id
                       left join public.program_settings ps on ps.program_type = r.program_type
                      where r.slot_date = p_date
                        and r.slot_kind = b.slot_kind
                        and r.status in ('booked', 'attended', 'noshow')
                        and b.start_hour >= r.start_hour
                        and b.start_hour < r.start_hour + r.duration_hours
                     ), '[]'::jsonb)
                 ) as slot_json
            from (
              -- 고정 시간표 칸
              select s.start_hour, s.slot_kind
                from public.schedule_slots s
               where v_version is not null
                 and s.version_id = v_version
                 and s.weekday = v_weekday
              union
              -- 1:1 수업 칸 — 고정 시간표에 없는 시간도, 이미 다른 칸이 있는 시간도 따로 보여 줍니다.
              select g.hour::smallint, 'private'::text
                from public.reservations r
                cross join lateral generate_series(
                  r.start_hour, r.start_hour + r.duration_hours - 1) as g(hour)
               where r.slot_date = p_date
                 and r.slot_kind = 'private'
                 and r.status in ('booked', 'attended', 'noshow')
            ) b
            join public.slot_kinds k on k.kind = b.slot_kind
        ) t
    ), '[]'::jsonb)
  ) into v_out;

  return v_out;
end;
$$;



-- >>> admin_book_private

create or replace function public.admin_book_private(
  p_user_id        uuid,
  p_date           date,
  p_start_hour     integer,
  p_duration_hours integer default 1,
  p_pass_id        uuid    default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor    uuid := auth.uid();
  v_duration integer := coalesce(p_duration_hours, 1);
  v_start_at timestamptz;
  v_pass     public.passes%rowtype;
  v_pass_id  uuid;
  v_overlap  uuid;
  v_booked   integer := 0;
  v_id       uuid;
  v_hour     integer;
  v_name     text;
begin
  if not public.is_admin() then
    return jsonb_build_object('ok', false, 'code', 'forbidden', 'message', '관리자만 할 수 있습니다.');
  end if;

  if p_user_id is null then
    return jsonb_build_object('ok', false, 'code', 'user', 'message', '회원을 골라 주세요.');
  end if;

  if not exists (
    select 1 from public.profiles p
     where p.id = p_user_id and (p.approved or p.role = 'admin')
  ) then
    return jsonb_build_object('ok', false, 'code', 'unapproved', 'message', '승인된 회원만 예약할 수 있습니다.');
  end if;

  if p_date is null then
    return jsonb_build_object('ok', false, 'code', 'date', 'message', '날짜를 골라 주세요.');
  end if;

  if p_start_hour is null or p_start_hour < 0 or p_start_hour > 23 then
    return jsonb_build_object('ok', false, 'code', 'time', 'message', '시작 시간이 올바르지 않습니다.');
  end if;

  if v_duration not in (1, 2) then
    return jsonb_build_object('ok', false, 'code', 'duration', 'message', '1:1 수업 길이는 1시간 또는 2시간입니다.');
  end if;

  if p_start_hour + v_duration > 24 then
    return jsonb_build_object('ok', false, 'code', 'time', 'message', '그 시간에 시작하면 자정을 넘깁니다. 다른 시간을 골라 주세요.');
  end if;

  v_start_at := public.slot_start_at(p_date, p_start_hour);
  if v_start_at <= now() then
    return jsonb_build_object('ok', false, 'code', 'past', 'message', '이미 지난 시간입니다.');
  end if;

  -- 같은 시간에 다른 예약(60·120·요가·자율·1:1)이 있으면 넣지 않습니다.
  select r.id into v_overlap
    from public.reservations r
   where r.slot_date = p_date
     and r.status in ('booked', 'attended', 'noshow')
     and r.start_hour < p_start_hour + v_duration
     and p_start_hour < r.start_hour + r.duration_hours
   limit 1;

  if v_overlap is not null then
    return jsonb_build_object('ok', false, 'code', 'overlap',
      'message', '그 시간에 이미 예약이 있습니다. 다른 시간을 골라 주세요.');
  end if;

  -- 수강권 고르기 — 지정하지 않으면 1:1 수업 수강권 중 만료가 가까운 것부터
  if p_pass_id is not null then
    select * into v_pass from public.passes pa where pa.id = p_pass_id and pa.user_id = p_user_id;
    if v_pass.id is null then
      return jsonb_build_object('ok', false, 'code', 'no_pass', 'message', '그 회원의 수강권을 찾을 수 없습니다.');
    end if;
    if v_pass.program_type <> 'private' then
      return jsonb_build_object('ok', false, 'code', 'pass_mismatch', 'message', '1:1 수업 수강권이 아닙니다.');
    end if;
    if not v_pass.active then
      return jsonb_build_object('ok', false, 'code', 'pass_inactive', 'message', '정지된 수강권입니다.');
    end if;
    if v_pass.expires_on < public.kst_today() then
      return jsonb_build_object('ok', false, 'code', 'pass_expired', 'message', '유효기간이 지난 수강권입니다.');
    end if;
    if p_date > v_pass.expires_on then
      return jsonb_build_object('ok', false, 'code', 'pass_expired_on_date',
        'message', '예약하려는 날짜가 수강권 만료일을 지났습니다.');
    end if;
  else
    select * into v_pass
      from public.passes pa
     where pa.user_id = p_user_id
       and pa.program_type = 'private'
       and pa.active
       and pa.expires_on >= p_date
       and (pa.total_sessions - pa.used_sessions - coalesce((
              select count(*)::integer from public.reservations r
               where r.pass_id = pa.id and r.status = 'booked'), 0)) > 0
     order by pa.expires_on asc, pa.created_at asc
     limit 1;
  end if;

  if v_pass.id is not null then
    -- 같은 수강권으로 동시에 여러 건이 들어와도 회차를 넘기지 않게 잠급니다.
    perform pg_advisory_xact_lock(hashtextextended('dorip-pass:' || v_pass.id::text, 0));

    select count(*)::integer into v_booked
      from public.reservations r
     where r.pass_id = v_pass.id and r.status = 'booked';

    if v_pass.used_sessions + v_booked >= v_pass.total_sessions then
      return jsonb_build_object('ok', false, 'code', 'no_remaining', 'message', '남은 회차가 없습니다.');
    end if;

    v_pass_id := v_pass.id;
  end if;

  -- 같은 시간에 두 건이 동시에 들어오지 않게 시간 단위로 잠급니다.
  for v_hour in p_start_hour .. (p_start_hour + v_duration - 1) loop
    perform pg_advisory_xact_lock(
      hashtextextended('dorip-slot:' || p_date::text || ':' || v_hour::text, 0));
  end loop;

  insert into public.reservations
    (user_id, pass_id, slot_date, start_hour, duration_hours, slot_kind, program_type, status, created_by)
  values
    (p_user_id, v_pass_id, p_date, p_start_hour::smallint, v_duration, 'private', 'private', 'booked', v_actor)
  returning id into v_id;

  v_name := coalesce(public.activity_member_name(p_user_id), '회원');

  return jsonb_build_object(
    'ok', true,
    'id', v_id,
    'pass_id', v_pass_id,
    'with_pass', (v_pass_id is not null),
    'used_sessions', case when v_pass_id is null then null else v_pass.used_sessions + v_booked + 1 end,
    'total_sessions', case when v_pass_id is null then null else v_pass.total_sessions end,
    'message', case
      when v_pass_id is null then format('%s님 1:1 수업을 수강권 없이 넣었습니다.', v_name)
      else format('%s님 1:1 수업을 넣었습니다. (%s/%s회)', v_name,
                  v_pass.used_sessions + v_booked + 1, v_pass.total_sessions)
    end
  );
end;
$$;



-- >>> sync_reservation_calendar

create or replace function public.sync_reservation_calendar()
returns trigger
language plpgsql
security definer
set search_path = public, net, extensions
as $$
declare
  v_row    public.reservations%rowtype;
  v_action text;
  v_name   text;
  v_abbr   text;
  v_total  integer;
  v_used   integer;
  v_booked integer;
  v_index  integer;
  v_url    text;
  v_secret text;
  v_title  text;
  v_start  text;
  v_end    text;
  v_body   jsonb;
begin
  -- 어떤 변화가 캘린더에 반영되어야 하는지 고릅니다.
  if tg_op = 'INSERT' then
    if new.status <> 'booked' then
      return new;
    end if;
    v_row    := new;
    v_action := 'create';
  elsif tg_op = 'UPDATE' then
    if new.status = 'booked' and old.status <> 'booked' then
      v_row    := new;
      v_action := 'create';
    elsif new.status = 'canceled' and old.status <> 'canceled' then
      v_row    := new;
      v_action := 'delete';
    else
      -- 출석·노쇼 표시, 메모 변경 등은 캘린더를 건드리지 않습니다.
      return new;
    end if;
  else
    -- 이미 취소하면서 지운 예약은 캘린더에서도 이미 지워졌습니다.
    if old.status = 'canceled' then
      return old;
    end if;
    v_row    := old;
    v_action := 'delete';
  end if;

  select c.value into v_url    from public.private_config c where c.key = 'calendar_function_url';
  select c.value into v_secret from public.private_config c where c.key = 'calendar_webhook_secret';

  if v_url is null or v_url = '' or v_secret is null or v_secret = '' then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  select coalesce(nullif(p.name, ''), split_part(coalesce(p.email, ''), '@', 1), '회원')
    into v_name
    from public.profiles p
   where p.id = v_row.user_id;

  v_abbr := case v_row.program_type
              when '60'      then '60'
              when '120'     then '120'
              when 'yoga'    then '도립요가'
              when 'free'    then '자율'
              when 'private' then '1:1'
              else coalesce((select ps.label_ko from public.program_settings ps
                              where ps.program_type = v_row.program_type), '수업')
            end;

  v_start := to_char(v_row.slot_date + make_interval(hours => v_row.start_hour),
                     'YYYY-MM-DD"T"HH24:MI:SS') || '+09:00';
  v_end   := to_char(v_row.slot_date + make_interval(hours => v_row.start_hour + v_row.duration_hours),
                     'YYYY-MM-DD"T"HH24:MI:SS') || '+09:00';

  if v_row.pass_id is null then
    -- 수강권 없이 잡은 예약(관리자 본인)은 회차 없이 '이름님 프로그램' 으로.
    v_title := format('%s님 %s', coalesce(v_name, '회원'), v_abbr);
  else
    select pa.total_sessions, pa.used_sessions into v_total, v_used
      from public.passes pa
     where pa.id = v_row.pass_id;
    v_total := coalesce(v_total, 1);
    v_used  := coalesce(v_used, 0);

    -- 회차 = 이미 차감된 회차(출석·노쇼, 웹앱 도입 전 수기 차감 포함) + 이 예약까지의 'booked' 예약 수
    -- 트리거는 AFTER INSERT 이므로 지금 넣는 이 예약도 아래 개수에 포함됩니다.
    -- used_sessions 를 더하지 않으면 수기로 회차를 써 온 회원이 1/10 부터 다시 세어집니다.
    select count(*)::integer into v_booked
      from public.reservations y
     where y.pass_id = v_row.pass_id
       and y.status = 'booked'
       and (y.slot_date, y.start_hour) <= (v_row.slot_date, v_row.start_hour);
    v_index := v_used + coalesce(v_booked, 0);
    if v_index < 1 then
      v_index := 1;
    end if;

    v_title := format('%s님 %s %s/%s', coalesce(v_name, '회원'), v_abbr, v_index, v_total);
  end if;

  v_body := jsonb_build_object(
    'secret',         v_secret,
    'action',         v_action,
    'reservation_id', v_row.id,
    'title',          v_title,
    'start',          v_start,
    'end',            v_end,
    'slot_date',      v_row.slot_date,
    'description',    '도립 물구나무 훈련소 · 웹앱 예약 자동 등록'
  );

  -- 캘린더 연동이 실패해도 예약·취소 자체는 그대로 저장되게 합니다.
  begin
    perform net.http_post(
      url    := v_url,
      body   := v_body,
      headers := jsonb_build_object('Content-Type', 'application/json'),
      timeout_milliseconds := 8000
    );
  exception when others then
    raise warning 'sync_reservation_calendar 호출 실패: %', sqlerrm;
  end;

  return case when tg_op = 'DELETE' then old else new end;
end;
$$;



-- -----------------------------------------------------------------------------
-- 3) 권한
-- -----------------------------------------------------------------------------
revoke all on function public.private_taken(date, integer) from public, anon, authenticated;
revoke all on function public.get_booking_schedule(date, integer) from public, anon;
revoke all on function public.book_slot(date, integer, text, uuid, uuid) from public, anon;
revoke all on function public.admin_book_private(uuid, date, integer, integer, uuid) from public, anon;

grant execute on function public.get_booking_schedule(date, integer) to authenticated;
grant execute on function public.book_slot(date, integer, text, uuid, uuid) to authenticated;
grant execute on function public.admin_book_private(uuid, date, integer, integer, uuid) to authenticated;

-- 앱이 새 함수를 바로 볼 수 있게 스키마 캐시를 새로 읽게 합니다.
notify pgrst, 'reload schema';

-- 확인용
-- select * from public.slot_kinds order by kind;
-- select * from public.program_settings order by sort_order;
-- select public.private_taken(current_date, 10);
-- select public.admin_day_schedule(current_date);

