-- =============================================================================
--  도립 훈련소 — 관리자 본인 예약은 수강권 없이 (2026-12-08)
--  대상: Supabase 프로젝트 yarieqkukjtxmhxemkjx
--  여러 번 실행해도 안전합니다. (함수 정의만 교체, 데이터 변경 없음)
--
--  무엇이 바뀌나
--    · book_slot
--        관리자(profiles.role = 'admin')가 본인 명의로(p_user_id 없이,
--        p_pass_id 없이) 예약하면 수강권 조회·잔여 회차·유효기간 검사를
--        건너뛰고 pass_id = null 로 예약합니다.
--        프로그램(60·120·yoga·free)에 상관없이 횟수·기간 제한이 없습니다.
--        관리자가 다른 회원을 대신 예약할 때(p_user_id 지정)는 그 회원의
--        수강권이 그대로 필요합니다.
--        일반 회원의 규칙(수강권 필수·회차 차감·유효기간·2주 제한·1시간 전
--        마감·차단 슬롯·정원)은 바뀌지 않습니다.
--
--    · cancel_my_reservation
--        관리자가 본인 예약을 취소할 때는 '수업 2시간 전' 제한을 받지 않습니다.
--        (다른 회원 예약 취소는 관리자 화면의 상태 변경을 그대로 씁니다.)
--
--    · get_my_overview
--        위 취소 규칙에 맞춰 관리자 본인 예약의 can_cancel 을 열어 둡니다.
--
--    · sync_reservation_calendar
--        pass_id 가 null 인 예약은 구글 캘린더 일정 제목을
--        '홍정석님 60' 처럼 회차 없이 만듭니다. (예전 '1/1' 표기 방지)
--
--    · 예약 테이블의 reservations.pass_id 는 이미 NULL 을 허용하고 있어
--      (references … on delete set null) 스키마 변경은 필요 없습니다.
-- =============================================================================

-- 1) 예약하기 ---------------------------------------------------------------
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

-- 2) 내 예약 취소 -----------------------------------------------------------
create or replace function public.cancel_my_reservation(p_reservation_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := auth.uid();
  v_row   public.reservations%rowtype;
  v_start timestamptz;
begin
  if v_actor is null then
    return jsonb_build_object('ok', false, 'code', 'auth', 'message', '로그인이 필요합니다.');
  end if;

  if not public.is_admin() and not public.is_approved_member() then
    return jsonb_build_object('ok', false, 'code', 'unapproved', 'message', '승인된 회원만 예약을 취소할 수 있습니다.');
  end if;

  select * into v_row from public.reservations where id = p_reservation_id for update;
  if v_row.id is null then
    return jsonb_build_object('ok', false, 'code', 'not_found', 'message', '예약을 찾을 수 없습니다.');
  end if;
  if v_row.user_id <> v_actor and not public.is_admin() then
    return jsonb_build_object('ok', false, 'code', 'forbidden', 'message', '본인 예약만 취소할 수 있습니다.');
  end if;
  if v_row.status <> 'booked' then
    return jsonb_build_object('ok', false, 'code', 'state', 'message', '이미 처리된 예약입니다.');
  end if;

  v_start := public.slot_start_at(v_row.slot_date, v_row.start_hour);
  -- 관리자 본인 예약은 2시간 전 제한 없이 취소할 수 있습니다.
  if not (v_row.user_id = v_actor and public.is_admin())
     and v_start - interval '2 hours' <= now() then
    return jsonb_build_object('ok', false, 'code', 'too_late',
      'message', '수업 2시간 전부터는 취소할 수 없습니다. 훈련소로 연락해 주세요.');
  end if;

  update public.reservations
     set status = 'canceled', canceled_at = now()
   where id = v_row.id;

  return jsonb_build_object('ok', true, 'message', '예약을 취소했습니다.');
end;
$$;

-- 3) 내 수강권 · 예약 · 훈련 기록 -------------------------------------------
create or replace function public.get_my_overview()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid   uuid := auth.uid();
  v_today date := public.kst_today();
  v_out   jsonb;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'code', 'auth');
  end if;

  select jsonb_build_object(
    'ok', true,
    'today', v_today,
    'horizon_end', v_today + 13,
    'profile', (
      select jsonb_build_object(
        'name',  coalesce(nullif(p.name, ''), split_part(coalesce(p.email, ''), '@', 1), '회원'),
        'email', p.email,
        'approved', p.approved,
        'role', p.role
      )
      from public.profiles p where p.id = v_uid
    ),
    'passes', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', pa.id,
               'program_type', pa.program_type,
               'label', ps.label_ko,
               'kind', ps.kind,
               'duration_hours', ps.duration_hours,
               'total', pa.total_sessions,
               'used', pa.used_sessions,
               'booked', coalesce(b.booked, 0),
               'noshow', coalesce(b.noshow, 0),
               'remaining', greatest(pa.total_sessions - pa.used_sessions - coalesce(b.booked, 0), 0),
               'started_on', pa.started_on,
               'expires_on', pa.expires_on,
               'active', pa.active,
               'expired', (pa.expires_on < v_today),
               'usable', (pa.active and pa.expires_on >= v_today
                          and (pa.total_sessions - pa.used_sessions - coalesce(b.booked, 0)) > 0),
               'note', pa.note
             ) order by (pa.expires_on >= v_today and pa.active) desc, ps.sort_order, pa.expires_on desc)
        from public.passes pa
        join public.program_settings ps on ps.program_type = pa.program_type
        left join lateral (
          select (count(*) filter (where r.status = 'booked'))::integer as booked,
                 (count(*) filter (where r.status = 'noshow'))::integer as noshow
            from public.reservations r
           where r.pass_id = pa.id
        ) b on true
       where pa.user_id = v_uid
    ), '[]'::jsonb),
    'reservations', coalesce((
      select jsonb_agg(t.obj order by t.slot_date, t.start_hour)
        from (
          select jsonb_build_object(
                   'id', r.id,
                   'slot_date', r.slot_date,
                   'weekday', extract(dow from r.slot_date)::integer,
                   'start_hour', r.start_hour,
                   'duration_hours', r.duration_hours,
                   'program_type', r.program_type,
                   'label', ps.label_ko,
                   'kind', r.slot_kind,
                   'status', r.status,
                   'start_at', public.slot_start_at(r.slot_date, r.start_hour),
                   'pass_id', r.pass_id,
                   'pass_total', pa.total_sessions,
                   'pass_remaining', public.pass_remaining(r.pass_id),
                   -- 회차 = 수기로 차감한 초기 회차 + 이 예약까지 남아 있는 예약 수
                   --   used_sessions 에는 웹앱 도입 전 수기 차감분과 출석·노쇼로 차감된
                   --   웹앱 예약이 함께 들어 있으므로, 웹앱에서 이미 차감된 건을 빼고
                   --   (slot_date, start_hour) 순서로 다시 세어 더합니다.
                   --   이렇게 하면 예약이 attended 로 바뀌어도 회차 숫자가 흔들리지 않습니다.
                   'session_index', case when r.pass_id is null then null else
                     greatest(0,
                       coalesce(pa.used_sessions, 0)
                       - (select count(*)::integer
                            from public.reservations y
                           where y.pass_id = r.pass_id
                             and y.status in ('attended', 'noshow')))
                     + (select count(*)::integer
                          from public.reservations y
                         where y.pass_id = r.pass_id
                           and y.status <> 'canceled'
                           and (y.slot_date, y.start_hour) <= (r.slot_date, r.start_hour))
                   end,
                   -- 관리자 본인 예약은 2시간 전 제한 없이 취소할 수 있습니다.
                   'can_cancel', (r.status = 'booked'
                                  and (public.is_admin()
                                       or public.slot_start_at(r.slot_date, r.start_hour) - interval '2 hours' > now())),
                   'cancel_deadline', public.slot_start_at(r.slot_date, r.start_hour) - interval '2 hours'
                 ) as obj,
                 r.slot_date,
                 r.start_hour
            from public.reservations r
            left join public.passes pa on pa.id = r.pass_id
            left join public.program_settings ps on ps.program_type = r.program_type
           where r.user_id = v_uid
        ) t
    ), '[]'::jsonb)
  ) into v_out;

  return v_out;
end;
$$;

-- 4) 예약 → 구글 캘린더 일정 제목 (수강권 없는 예약은 회차 없이) ---------------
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
              when '60'   then '60'
              when '120'  then '120'
              when 'yoga' then '도립요가'
              when 'free' then '자율'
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
