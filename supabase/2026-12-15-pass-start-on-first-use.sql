-- =============================================================================
--  도립 물구나무 훈련소 — 수강권 '1회 차감 시점부터 기간 시작' (2026-12-15)
--  적용: Supabase Dashboard → SQL Editor → 이 파일 전체 실행 (여러 번 실행해도 안전)
--
--  들어 있는 것
--   1. passes — duration_days(유효기간 일수)·start_on_first_use(첫 수업 시 시작) 칸 추가
--      · 기존 행은 duration_days = greatest(1, 만료일 - 시작일) 로 채웁니다
--   2. sync_pass_usage() — 미사용 수강권이 처음 차감(출석·노쇼)되는 날 그 수업 날짜를
--      시작일로, 시작일 + 유효기간(일)을 만료일로 다시 잡습니다.
--      출석을 잘못 눌러 예약으로 되돌려 0회가 되면, 다음 첫 차감 날짜로 다시 잡힙니다.
--   3. get_my_overview() — 수강권 카드에 '미사용·첫 수업 시 시작'과 유효기간(일)을 내려주고,
--      미사용 수강권은 만료로 보지 않으며 예약 가능으로 판정합니다
--   4. book_slot() — 미사용 '첫 수업 시 시작' 수강권은 만료일 제한 없이 예약됩니다
--      (수강권을 지정하지 않았을 때 고르는 조건도 같습니다)
--   5. admin_save_pass() — 저장할 때 duration_days = greatest(1, 만료일 - 시작일)를 함께 저장
--      (RPC 인자 순서·이름은 그대로 — 앱은 고치지 않아도 됩니다)
--   6. admin_book_private() — 1:1 수업 예약도 같은 규칙
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1) passes — 유효기간(일)·첫 수업 시 시작
-- -----------------------------------------------------------------------------
alter table public.passes add column if not exists duration_days integer;
alter table public.passes add column if not exists start_on_first_use boolean not null default true;

update public.passes
   set duration_days = greatest(1, (expires_on - started_on))
 where duration_days is null;

comment on column public.passes.duration_days is '유효기간(일) = 만료일 - 시작일. 첫 차감 시 만료일을 다시 계산하는 기준입니다.';
comment on column public.passes.start_on_first_use is 'true 면 미사용 동안 기간이 확정되지 않고, 첫 수업(출석·노쇼) 날짜로 시작일·만료일을 다시 잡습니다.';

-- -----------------------------------------------------------------------------
-- 2) sync_pass_usage — 첫 차감 날짜로 시작일·만료일 확정
-- -----------------------------------------------------------------------------
create or replace function public.sync_pass_usage()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_was_counted boolean := false;
  v_is_counted  boolean := false;
  v_pass        public.passes%rowtype;
begin
  if tg_op = 'UPDATE' then
    v_was_counted := (old.status in ('attended', 'noshow'));
  end if;
  v_is_counted := (new.status in ('attended', 'noshow'));

  if new.pass_id is null or v_was_counted = v_is_counted then
    return new;
  end if;

  -- 수강권 행을 잠그고 지금 값을 읽습니다 (같은 수강권에 두 건이 동시에 들어와도 기간이 두 번 밀리지 않게).
  select * into v_pass from public.passes where id = new.pass_id for update;
  if v_pass.id is null then
    return new;
  end if;

  -- 첫 차감(0 → 1)이고 '첫 수업 출석 시 시작' 수강권이면
  --   이 수업 날짜를 시작일로, 시작일 + 유효기간(일)을 만료일로 확정합니다 (2026-12-15).
  --   출석을 잘못 눌러 예약으로 되돌리면 used_sessions 가 다시 0 이 되고,
  --   다음에 처음 차감되는 날짜로 다시 잡힙니다 (duration_days 는 그대로 두므로 유지됩니다).
  if v_is_counted
     and coalesce(v_pass.used_sessions, 0) = 0
     and v_pass.start_on_first_use
     and new.slot_date is not null then
    update public.passes
       set used_sessions = 1,
           started_on    = new.slot_date,
           expires_on    = new.slot_date
                           + coalesce(nullif(v_pass.duration_days, 0),
                                      greatest(1, (v_pass.expires_on - v_pass.started_on)))
     where id = v_pass.id;
    return new;
  end if;

  update public.passes
     set used_sessions = greatest(0, coalesce(v_pass.used_sessions, 0)
                                     + case when v_is_counted then 1 else -1 end)
   where id = v_pass.id;

  return new;
end;
$$;

-- -----------------------------------------------------------------------------
-- 3) get_my_overview — 미사용 수강권 안내·예약 가능 판정
-- -----------------------------------------------------------------------------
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
        'role', p.role,
        -- 차량번호 — 회원 화면의 '차량번호' 칸에 그대로 채워 보여 줍니다 (없으면 null)
        'car_number', p.car_number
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
               -- 유효기간(일) — 미사용이면 '첫 수업 출석 시 시작 (유효기간 OO일)'로 안내합니다 (2026-12-15)
               'duration_days', pa.duration_days,
               'start_on_first_use', pa.start_on_first_use,
               -- 아직 한 번도 차감되지 않아 시작일·만료일이 확정되지 않은 수강권
               'not_started', (pa.used_sessions = 0 and pa.start_on_first_use),
               'active', pa.active,
               -- 미사용 '첫 수업 시 시작' 수강권은 첫 차감 날짜로 기간이 잡히므로, 지금 만료일로 막지 않습니다.
               'expired', (pa.expires_on < v_today
                           and not (pa.used_sessions = 0 and pa.start_on_first_use)),
               'usable', (pa.active
                          and (pa.expires_on >= v_today
                               or (pa.used_sessions = 0 and pa.start_on_first_use))
                          and (pa.total_sessions - pa.used_sessions - coalesce(b.booked, 0)) > 0),
               'note', pa.note
             ) order by (pa.active and (pa.expires_on >= v_today
                                        or (pa.used_sessions = 0 and pa.start_on_first_use))) desc,
                        ps.sort_order, pa.expires_on desc)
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
                   'start_minute', r.start_minute,
                   'duration_hours', r.duration_hours,
                   'duration_minutes', r.duration_minutes,
                   'program_type', r.program_type,
                   'label', ps.label_ko,
                   'kind', r.slot_kind,
                   'status', r.status,
                   'start_at', public.slot_start_at_min(r.slot_date, r.start_hour, r.start_minute),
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
                                       or public.slot_start_at_min(r.slot_date, r.start_hour, r.start_minute) - interval '2 hours' > now())),
                   'cancel_deadline', public.slot_start_at_min(r.slot_date, r.start_hour, r.start_minute) - interval '2 hours'
                 ) as obj,
                 r.slot_date,
                 r.start_hour,
                 -- 회원이 지운 기록인지 — 마지막에 거르기만 하고, 회차 계산에는 넣습니다.
                 r.member_hidden_at
            from public.reservations r
            left join public.passes pa on pa.id = r.pass_id
            left join public.program_settings ps on ps.program_type = r.program_type
           where r.user_id = v_uid
        ) t
       where t.member_hidden_at is null
    ), '[]'::jsonb)
  ) into v_out;

  return v_out;
end;
$$;

-- -----------------------------------------------------------------------------
-- 4) book_slot — 미사용 수강권은 만료일 제한 없이 예약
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
    --   미사용 '첫 수업 시 시작' 수강권은 첫 차감 날짜로 기간이 잡히므로 만료일로 막지 않습니다 (2026-12-15).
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
         and (pa.expires_on >= p_date
              or (pa.used_sessions = 0 and pa.start_on_first_use))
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
    -- 미사용 '첫 수업 시 시작' 수강권은 아직 기간이 확정되지 않은 상태입니다.
    if not (coalesce(v_pass.used_sessions, 0) = 0 and v_pass.start_on_first_use) then
      if v_pass.expires_on < v_today then
        return jsonb_build_object('ok', false, 'code', 'pass_expired', 'message', '유효기간이 지난 수강권입니다.');
      end if;
      if p_date > v_pass.expires_on then
        return jsonb_build_object('ok', false, 'code', 'pass_expired_on_date',
          'message', '예약하려는 날짜가 수강권 만료일을 지났습니다.');
      end if;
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

-- -----------------------------------------------------------------------------
-- 5) admin_save_pass — 유효기간(일) 함께 저장
-- -----------------------------------------------------------------------------
create or replace function public.admin_save_pass(
  p_pass_id      uuid,
  p_user_id      uuid,
  p_program_type text,
  p_total        integer,
  p_used         integer,
  p_started_on   date,
  p_expires_on   date,
  p_active       boolean default true,
  p_note         text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  if not public.is_admin() then
    return jsonb_build_object('ok', false, 'code', 'forbidden', 'message', '관리자만 할 수 있습니다.');
  end if;

  if p_user_id is null then
    return jsonb_build_object('ok', false, 'code', 'user', 'message', '회원을 골라 주세요.');
  end if;

  if not exists (select 1 from public.program_settings ps where ps.program_type = p_program_type) then
    return jsonb_build_object('ok', false, 'code', 'program', 'message', '프로그램을 골라 주세요.');
  end if;

  if p_total is null or p_total < 1 then
    return jsonb_build_object('ok', false, 'code', 'total', 'message', '총 회차는 1 이상이어야 합니다.');
  end if;

  if p_used is null or p_used < 0 then
    p_used := 0;
  end if;

  if p_expires_on is null then
    return jsonb_build_object('ok', false, 'code', 'expires', 'message', '유효기간(만료일)을 넣어 주세요.');
  end if;

  if p_started_on is null then
    p_started_on := public.kst_today();
  end if;

  if p_expires_on < p_started_on then
    return jsonb_build_object('ok', false, 'code', 'expires', 'message', '만료일이 시작일보다 빠릅니다.');
  end if;

  if p_pass_id is null then
    insert into public.passes
      (user_id, program_type, total_sessions, used_sessions, started_on, expires_on,
       duration_days, active, note)
    values
      (p_user_id, p_program_type, p_total, least(p_used, p_total), p_started_on, p_expires_on,
       greatest(1, (p_expires_on - p_started_on)),
       coalesce(p_active, true), nullif(trim(coalesce(p_note, '')), ''))
    returning id into v_id;
  else
    update public.passes
       set user_id        = p_user_id,
           program_type   = p_program_type,
           total_sessions = p_total,
           used_sessions  = least(p_used, p_total),
           started_on     = p_started_on,
           expires_on     = p_expires_on,
           -- 유효기간(일) — 미사용이면 첫 수업 출석일에 이 일수로 만료일을 다시 잡습니다 (2026-12-15)
           duration_days  = greatest(1, (p_expires_on - p_started_on)),
           active         = coalesce(p_active, true),
           note           = nullif(trim(coalesce(p_note, '')), '')
     where id = p_pass_id
    returning id into v_id;

    if v_id is null then
      return jsonb_build_object('ok', false, 'code', 'not_found', 'message', '수강권을 찾을 수 없습니다.');
    end if;
  end if;

  return jsonb_build_object('ok', true, 'id', v_id, 'message', '수강권을 저장했습니다.');
end;
$$;

-- -----------------------------------------------------------------------------
-- 6) admin_book_private — 1:1 수업도 같은 규칙
-- -----------------------------------------------------------------------------
create or replace function public.admin_book_private(
  p_user_id          uuid,
  p_date             date,
  p_start_hour       integer,
  p_duration_hours   integer default null,
  p_pass_id          uuid    default null,
  p_start_minute     integer default 0,
  p_duration_minutes integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor     uuid := auth.uid();
  v_minute    integer := coalesce(p_start_minute, 0);
  v_duration  integer;          -- 분
  v_start_min integer;
  v_end_min   integer;
  v_hour      integer;
  v_start_at  timestamptz;
  v_pass      public.passes%rowtype;
  v_pass_id   uuid;
  v_overlap   uuid;
  v_booked    integer := 0;
  v_id        uuid;
  v_name      text;
  v_when      text;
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

  -- 시작은 30분 단위만
  if v_minute not in (0, 30) then
    return jsonb_build_object('ok', false, 'code', 'time', 'message', '시작 시각은 30분 단위로 골라 주세요. (예: 10:00, 10:30)');
  end if;

  -- 길이: 지정한 분이 있으면 그 값, 없으면 시간×60, 둘 다 없으면 90분
  v_duration := coalesce(p_duration_minutes,
                         case when p_duration_hours is null then 90 else p_duration_hours * 60 end);

  if v_duration is null or v_duration not in (60, 90, 120) then
    return jsonb_build_object('ok', false, 'code', 'duration', 'message', '1:1 수업 길이는 60·90·120분 중에서 골라 주세요.');
  end if;

  v_start_min := p_start_hour * 60 + v_minute;
  v_end_min   := v_start_min + v_duration;

  if v_end_min > 24 * 60 then
    return jsonb_build_object('ok', false, 'code', 'time', 'message', '그 시각에 시작하면 자정을 넘깁니다. 다른 시간을 골라 주세요.');
  end if;

  v_when := lpad((v_start_min / 60)::text, 2, '0') || ':' || lpad((v_start_min % 60)::text, 2, '0')
            || '~' || lpad((v_end_min / 60)::text, 2, '0') || ':' || lpad((v_end_min % 60)::text, 2, '0');

  v_start_at := public.slot_start_at_min(p_date, p_start_hour, v_minute);
  if v_start_at <= now() then
    return jsonb_build_object('ok', false, 'code', 'past', 'message', '이미 지난 시간입니다.');
  end if;

  -- 같은 시간에 다른 예약(60·120·요가·자율·1:1)이 1분이라도 겹치면 넣지 않습니다.
  select r.id into v_overlap
    from public.reservations r
   where r.slot_date = p_date
     and r.status in ('booked', 'attended', 'noshow')
     and public.res_start_min(r.start_hour, r.start_minute) < v_end_min
     and v_start_min < public.res_end_min(r.start_hour, r.start_minute, r.duration_minutes)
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
    -- 미사용 '첫 수업 시 시작' 수강권은 첫 차감 날짜로 기간이 잡히므로 만료일로 막지 않습니다 (2026-12-15).
    if not (coalesce(v_pass.used_sessions, 0) = 0 and v_pass.start_on_first_use) then
      if v_pass.expires_on < public.kst_today() then
        return jsonb_build_object('ok', false, 'code', 'pass_expired', 'message', '유효기간이 지난 수강권입니다.');
      end if;
      if p_date > v_pass.expires_on then
        return jsonb_build_object('ok', false, 'code', 'pass_expired_on_date',
          'message', '예약하려는 날짜가 수강권 만료일을 지났습니다.');
      end if;
    end if;
  else
    select * into v_pass
      from public.passes pa
     where pa.user_id = p_user_id
       and pa.program_type = 'private'
       and pa.active
       and (pa.expires_on >= p_date
            or (pa.used_sessions = 0 and pa.start_on_first_use))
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

  -- 같은 시간에 두 건이 동시에 들어오지 않게, 차지하는 시간 칸마다 잠급니다.
  for v_hour in (v_start_min / 60) .. ((v_end_min - 1) / 60) loop
    perform pg_advisory_xact_lock(
      hashtextextended('dorip-slot:' || p_date::text || ':' || v_hour::text, 0));
  end loop;

  insert into public.reservations
    (user_id, pass_id, slot_date, start_hour, start_minute, duration_hours, duration_minutes,
     slot_kind, program_type, status, created_by)
  values
    (p_user_id, v_pass_id, p_date, p_start_hour::smallint, v_minute::smallint,
     ceil(v_duration / 60.0)::smallint, v_duration::smallint,
     'private', 'private', 'booked', v_actor)
  returning id into v_id;

  v_name := coalesce(public.activity_member_name(p_user_id), '회원');

  return jsonb_build_object(
    'ok', true,
    'id', v_id,
    'pass_id', v_pass_id,
    'with_pass', (v_pass_id is not null),
    'start_hour', p_start_hour,
    'start_minute', v_minute,
    'duration_minutes', v_duration,
    'time_label', v_when,
    'used_sessions', case when v_pass_id is null then null else v_pass.used_sessions + v_booked + 1 end,
    'total_sessions', case when v_pass_id is null then null else v_pass.total_sessions end,
    'message', case
      when v_pass_id is null then format('%s님 1:1 수업을 넣었습니다. (%s · 수강권 없이)', v_name, v_when)
      else format('%s님 1:1 수업을 넣었습니다. (%s · %s/%s회)', v_name, v_when,
                  v_pass.used_sessions + v_booked + 1, v_pass.total_sessions)
    end
  );
end;
$$;
