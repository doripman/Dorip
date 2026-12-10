-- =============================================================================
--  도립 물구나무 훈련소 — 자율 훈련 2시간(120분) 단위 예약 (2026-12-10)
--  적용: Supabase Dashboard → SQL Editor → 이 파일 전체 실행 (여러 번 실행해도 안전)
--
--  들어 있는 것
--   1. program_settings — 자율 훈련(free) 길이 1시간 → 2시간
--   2. reservations_sync_span() — 시간(duration_hours)만 주고 넣은 예약(book_slot)이
--      duration_minutes 기본값 60 에 밀려 1시간으로 줄어들던 문제 수정
--      (2시간·120분 예약이 120분으로 저장됩니다. book_slot 도 duration_minutes 를 직접 넣습니다)
--   3. get_booking_schedule() — open_120 을 자율 훈련(free)에도 계산
--      · 그 시간 H 와 다음 시간 H+1 이 모두 같은 종류(free) 칸이고,
--        둘 다 정원(7명) 미만이며, 차단되지 않았고, 1:1 수업과도 겹치지 않을 때만 true
--      · 프론트(app.js)는 자율 훈련 예약 버튼을 open_120 으로 판단합니다
--   4. book_slot() — 2시간 안내 문구를 자율 훈련에 맞게, duration_minutes 를 직접 기록
--
--  자율 훈련 예약은 reservations 에 duration_minutes = 120 으로 저장되고,
--  구글 캘린더(calendar_event_fields)·푸시·하루 화면·내 예약이 모두 17:00~19:00 으로
--  표시됩니다 (duration_minutes 를 그대로 쓰므로 다른 함수는 고치지 않습니다).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1) 자율 훈련 = 2시간
-- -----------------------------------------------------------------------------
update public.program_settings
   set duration_hours = 2
 where program_type = 'free';

-- -----------------------------------------------------------------------------
-- 2) reservations_sync_span — 시간만 준 INSERT 의 길이(분) 계산
-- -----------------------------------------------------------------------------
create or replace function public.reservations_sync_span()
returns trigger
language plpgsql
as $$
begin
  if new.start_minute is null then
    new.start_minute := 0;
  end if;
  -- 길이(분)을 따로 주지 않고 시간(duration_hours)만 준 INSERT 는 그 시간을 그대로 씁니다.
  --   (duration_minutes 기본값 60 이 이미 들어 있어 그냥 두면 2시간·120분 예약이 1시간으로 줄어듭니다 — 2026-12-10)
  if new.duration_minutes is null
     or (tg_op = 'INSERT'
         and new.duration_minutes = 60
         and coalesce(new.duration_hours, 1) > 1)
     or (tg_op = 'UPDATE'
         and new.duration_hours is distinct from old.duration_hours
         and new.duration_minutes is not distinct from old.duration_minutes) then
    new.duration_minutes := coalesce(new.duration_hours, 1) * 60;
  end if;
  new.duration_hours := ceil((new.start_minute + new.duration_minutes)::numeric / 60)::smallint;
  return new;
end;
$$;

drop trigger if exists reservations_sync_span on public.reservations;
create trigger reservations_sync_span
  before insert or update of start_hour, start_minute, duration_hours, duration_minutes
  on public.reservations
  for each row execute function public.reservations_sync_span();

-- -----------------------------------------------------------------------------
-- 3) 예약 가능 시간표 — open_120 을 자율 훈련에도
-- -----------------------------------------------------------------------------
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
               'open_120', case when s.slot_kind in ('hb', 'free') then (
                   not bl.blocked
                   and not bl.blocked_next
                   and not public.private_taken(d.dt::date, s.start_hour)
                   and not public.private_taken(d.dt::date, s.start_hour + 1)
                   and exists (
                     select 1 from public.schedule_slots s2
                      where s2.version_id = v.id
                        and s2.weekday = s.weekday
                        and s2.start_hour = s.start_hour + 1
                        and s2.slot_kind = s.slot_kind
                   )
                   and public.slot_load(d.dt::date, s.start_hour + 1, s.slot_kind) < k.capacity
                   and public.slot_load(d.dt::date, s.start_hour, s.slot_kind) < k.capacity
                   and (public.is_admin()
                        or public.slot_start_at(d.dt::date, s.start_hour) - interval '1 hour' > now())
                 ) else null end,
               'my_status', (
                   select r.status
                     from public.reservations r
                    where r.user_id = v_uid
                      and r.slot_date = d.dt
                      and r.status in ('booked', 'attended', 'noshow')
                      and public.res_start_min(r.start_hour, r.start_minute) < (s.start_hour + 1) * 60
                      and s.start_hour * 60 < public.res_end_min(r.start_hour, r.start_minute, r.duration_minutes)
                    limit 1
                 ),
               'my_id', (
                   select r.id
                     from public.reservations r
                    where r.user_id = v_uid
                      and r.slot_date = d.dt
                      and r.status in ('booked', 'attended', 'noshow')
                      and public.res_start_min(r.start_hour, r.start_minute) < (s.start_hour + 1) * 60
                      and s.start_hour * 60 < public.res_end_min(r.start_hour, r.start_minute, r.duration_minutes)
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

-- -----------------------------------------------------------------------------
-- 4) 예약하기 — 2시간 안내 문구·길이(분) 기록
-- -----------------------------------------------------------------------------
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
        'message', case when v_kind = 'free'
                        then '자율 훈련은 2시간(두 시간 연속)으로만 예약할 수 있습니다. 두 시간이 이어서 열린 시작 시간을 골라 주세요.'
                        else '120분 수업은 두 시간이 연속으로 열린 시간에만 예약할 수 있습니다.' end);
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
    (user_id, pass_id, slot_date, start_hour, start_minute, duration_hours, duration_minutes,
     slot_kind, program_type, status, created_by)
  values
    (v_target, case when v_admin_free then null else v_pass.id end,
     p_date, p_start_hour::smallint, 0, v_duration, (v_duration * 60)::smallint,
     v_kind, p_program_type, 'booked', v_actor)
  returning id into v_id;

  return jsonb_build_object('ok', true, 'id', v_id, 'message', '예약했습니다.');
end;
$$;

-- 앱이 새 함수를 바로 볼 수 있게 스키마 캐시를 새로 읽게 합니다.
notify pgrst, 'reload schema';

-- 확인용
-- select program_type, label_ko, kind, duration_hours from public.program_settings order by sort_order;
-- select public.get_booking_schedule(current_date, 7);
