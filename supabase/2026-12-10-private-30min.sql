-- =============================================================================
--  도립 물구나무 훈련소 — 1:1 수업 30분 단위 시작·90분 수업 지원 (2026-12-10)
--  적용: Supabase Dashboard → SQL Editor → 이 파일 전체 실행 (여러 번 실행해도 안전)
--
--  들어 있는 것
--   1. reservations 칸 추가
--      · start_minute(0·30) — 1:1 수업의 30분 단위 시작 (일반 수업은 0)
--      · duration_minutes(30분 단위) — 실제 수업 길이(분). 예) 90
--      · duration_hours 는 start_minute + duration_minutes 를 시간 단위로 올림한 값으로
--        트리거(reservations_sync_span)가 자동으로 채웁니다. 시간표 한 칸(1시간) 계산용.
--   2. 도우미 함수 — slot_start_at_min(date, hour, minute), res_start_min, res_end_min
--   3. private_taken(date, hour) — 1:1 구간이 그 정시 칸과 1분이라도 겹치면 true
--      (10:30~12:00 → 10시·11시 마감, 9시·12시는 열림)
--   4. get_booking_schedule() — 내 예약 표시(my_status·my_id)를 분 단위 겹침으로
--   5. get_my_overview() — start_minute·duration_minutes·분 단위 start_at·취소 마감
--   6. cancel_my_reservation() — 취소 2시간 제한을 분 단위 시작으로
--   7. admin_book_private(user, date, start_hour, duration_hours, pass_id,
--      start_minute, duration_minutes) — 30분 단위 시작·60·90·120분(기본 90분)
--      · 예전 5-인자 함수는 지우고, 예전 앱(시간 단위)도 그대로 동작하게 받습니다
--   8. admin_day_schedule() — 10:30 칸 표시·시간 칸 계산을 분 단위로
--   9. calendar_event_fields() — 구글 캘린더 시작·끝을 분 단위 그대로(10:30~12:00)
--  10. notify_reservation_push() — 푸시 본문에 start_minute·duration_minutes 전달
--  11. log_reservation_activity()·member_list_activity_logs()·activity_slot_when(date,int,int)
--      — 활동 로그·회원 알림에 '12/15(월) 10:30'
--  12. 권한 정리 (authenticated 만 execute)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1) reservations 칸·제약·트리거
-- -----------------------------------------------------------------------------
alter table public.reservations add column if not exists start_minute smallint not null default 0;
alter table public.reservations add column if not exists duration_minutes smallint;

update public.reservations
   set duration_minutes = duration_hours * 60
 where duration_minutes is null;

alter table public.reservations alter column duration_minutes set default 60;
alter table public.reservations alter column duration_minutes set not null;

alter table public.reservations drop constraint if exists reservations_duration_hours_check;
alter table public.reservations add constraint reservations_duration_hours_check
  check (duration_hours between 1 and 3);
alter table public.reservations drop constraint if exists reservations_duration_minutes_check;
alter table public.reservations add constraint reservations_duration_minutes_check
  check (duration_minutes between 30 and 1440 and duration_minutes % 30 = 0);
alter table public.reservations drop constraint if exists reservations_start_minute_check;
alter table public.reservations add constraint reservations_start_minute_check
  check (start_minute between 0 and 59);
alter table public.reservations drop constraint if exists reservations_private_minute_check;
alter table public.reservations add constraint reservations_private_minute_check
  check (slot_kind = 'private' or start_minute = 0);

----- reservations_sync_span
create or replace function public.reservations_sync_span()
returns trigger
language plpgsql
as $$
begin
  if new.start_minute is null then
    new.start_minute := 0;
  end if;
  if new.duration_minutes is null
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

comment on column public.reservations.start_minute is '시작 분(0·30). 1:1 수업만 30분 단위를 씁니다. 일반 시간표는 0.';
comment on column public.reservations.duration_minutes is '실제 수업 길이(분). 예) 90. 30분 단위.';
comment on column public.reservations.duration_hours is 'start_minute + duration_minutes 를 60으로 올림한 시간 칸 수. 트리거가 자동으로 채웁니다.';

-- -----------------------------------------------------------------------------
-- 2) 도우미 함수
-- -----------------------------------------------------------------------------
----- slot_start_at_min
create or replace function public.slot_start_at_min(p_date date, p_hour integer, p_minute integer)
returns timestamptz
language sql
immutable
as $$
  select (p_date + make_interval(hours => coalesce(p_hour, 0), mins => coalesce(p_minute, 0)))
         at time zone 'Asia/Seoul';
$$;

----- res_start_min
create or replace function public.res_start_min(p_start_hour integer, p_start_minute integer)
returns integer
language sql
immutable
as $$
  select coalesce(p_start_hour, 0) * 60 + coalesce(p_start_minute, 0);
$$;

----- res_end_min
create or replace function public.res_end_min(p_start_hour integer, p_start_minute integer, p_duration_minutes integer)
returns integer
language sql
immutable
as $$
  select coalesce(p_start_hour, 0) * 60 + coalesce(p_start_minute, 0)
         + coalesce(p_duration_minutes, 60);
$$;

-- -----------------------------------------------------------------------------
-- 3) 함수
-- -----------------------------------------------------------------------------
----- private_taken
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
       and coalesce(p_hour, 0) * 60 < public.res_end_min(r.start_hour, r.start_minute, r.duration_minutes)
       and (coalesce(p_hour, 0) + 1) * 60 > public.res_start_min(r.start_hour, r.start_minute)
  );
$$;

----- get_booking_schedule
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

----- get_my_overview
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

----- cancel_my_reservation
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

  v_start := public.slot_start_at_min(v_row.slot_date, v_row.start_hour, v_row.start_minute);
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

----- admin_book_private (예전 5-인자 함수 삭제 후 새 시그니처)
drop function if exists public.admin_book_private(uuid, date, integer, integer, uuid);
drop function if exists public.admin_book_private(uuid, date, integer, integer, uuid, integer, integer);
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

----- admin_day_schedule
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
      select jsonb_agg(t.slot_json order by t.start_hour, t.start_minute, t.slot_kind)
        from (
          select b.start_hour,
                 b.start_minute,
                 b.slot_kind,
                 jsonb_build_object(
                   'start_hour', b.start_hour,
                   -- 1:1 수업은 10:30처럼 분 단위 시작이 있을 수 있습니다 (첫 시간 칸에만)
                   'start_minute', b.start_minute,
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
                              -- 차량번호 — 관리자가 그 회원의 주차 여부와 번호를 바로 보도록 (없으면 null)
                              'car_number', p.car_number,
                              'program_type', r.program_type,
                              'label', ps.label_ko,
                              'duration_hours', r.duration_hours,
                              'duration_minutes', r.duration_minutes,
                              'status', r.status,
                              'start_hour', r.start_hour,
                              'start_minute', r.start_minute,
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
                            ) order by r.start_hour, r.start_minute, r.created_at)
                       from public.reservations r
                       join public.profiles p on p.id = r.user_id
                       left join public.passes pa on pa.id = r.pass_id
                       left join public.program_settings ps on ps.program_type = r.program_type
                      where r.slot_date = p_date
                        and r.slot_kind = b.slot_kind
                        and r.status in ('booked', 'attended', 'noshow')
                        and b.start_hour * 60 < public.res_end_min(r.start_hour, r.start_minute, r.duration_minutes)
                        and (b.start_hour + 1) * 60 > public.res_start_min(r.start_hour, r.start_minute)
                     ), '[]'::jsonb)
                 ) as slot_json
            from (
              -- 고정 시간표 칸
              select s.start_hour, 0::smallint as start_minute, s.slot_kind
                from public.schedule_slots s
               where v_version is not null
                 and s.version_id = v_version
                 and s.weekday = v_weekday
              union
              -- 1:1 수업 칸 — 고정 시간표에 없는 시간도, 이미 다른 칸이 있는 시간도 따로 보여 줍니다.
              --  10:30~12:00 수업이면 10시 칸(10:30)·11시 칸(계속) 두 줄입니다.
              select g.hour::smallint,
                     case when g.hour = public.res_start_min(r.start_hour, r.start_minute) / 60
                          then r.start_minute else 0 end::smallint,
                     'private'::text
                from public.reservations r
                cross join lateral generate_series(
                  public.res_start_min(r.start_hour, r.start_minute) / 60,
                  (public.res_end_min(r.start_hour, r.start_minute, r.duration_minutes) - 1) / 60) as g(hour)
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

----- calendar_event_fields
create or replace function public.calendar_event_fields(p_res public.reservations)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_name   text;
  v_car    text;
  v_abbr   text;
  v_total  integer;
  v_used   integer;
  v_booked integer;
  v_index  integer;
  v_title  text;
  v_desc   text;
begin
  select coalesce(nullif(p.name, ''), split_part(coalesce(p.email, ''), '@', 1), '회원'),
         nullif(btrim(coalesce(p.car_number, '')), '')
    into v_name, v_car
    from public.profiles p
   where p.id = p_res.user_id;

  v_abbr := case p_res.program_type
              when '60'      then '60'
              when '120'     then '120'
              when 'yoga'    then '도립요가'
              when 'free'    then '자율'
              when 'private' then '1:1'
              else coalesce((select ps.label_ko from public.program_settings ps
                              where ps.program_type = p_res.program_type), '수업')
            end;

  if p_res.pass_id is null then
    -- 수강권 없이 잡은 예약(관리자 본인)은 회차 없이 '이름님 프로그램' 으로.
    v_title := format('%s님 %s', coalesce(v_name, '회원'), v_abbr);
  else
    select pa.total_sessions, pa.used_sessions into v_total, v_used
      from public.passes pa
     where pa.id = p_res.pass_id;
    v_total := coalesce(v_total, 1);
    v_used  := coalesce(v_used, 0);

    -- 회차 = 이미 차감된 회차(출석·노쇼, 웹앱 도입 전 수기 차감 포함) + 이 예약까지의 'booked' 예약 수
    select count(*)::integer into v_booked
      from public.reservations y
     where y.pass_id = p_res.pass_id
       and y.status = 'booked'
       and (y.slot_date, y.start_hour) <= (p_res.slot_date, p_res.start_hour);
    v_index := v_used + coalesce(v_booked, 0);
    if v_index < 1 then
      v_index := 1;
    end if;

    v_title := format('%s님 %s %s/%s', coalesce(v_name, '회원'), v_abbr, v_index, v_total);
  end if;

  -- 메모(설명) — 차량번호는 여기에만 넣습니다.
  v_desc := '도립 물구나무 훈련소 · 웹앱 예약 자동 등록'
            || case when v_car is not null then E'\n차량번호: ' || v_car else '' end;

  return jsonb_build_object(
    'title',       v_title,
    -- 시작·끝을 분 단위 그대로 넣습니다 (1:1 10:30~12:00 → 10:30:00~12:00:00)
    'start',       to_char(p_res.slot_date + make_interval(hours => p_res.start_hour,
                                                          mins  => p_res.start_minute),
                           'YYYY-MM-DD"T"HH24:MI:SS') || '+09:00',
    'end',         to_char(p_res.slot_date + make_interval(hours => p_res.start_hour,
                                                          mins  => p_res.start_minute + p_res.duration_minutes),
                           'YYYY-MM-DD"T"HH24:MI:SS') || '+09:00',
    'description', v_desc,
    'car_number',  v_car
  );
end;
$$;

----- notify_reservation_push
create or replace function public.notify_reservation_push()
returns trigger
language plpgsql
security definer
set search_path = public, net, extensions
as $$
declare
  v_row     public.reservations%rowtype;
  v_event   text;
  v_name    text;
  v_car     text;
  v_program text;
  v_url     text;
  v_secret  text;
  v_payload jsonb;
begin
  if tg_op = 'INSERT' then
    if new.status <> 'booked' then
      return new;
    end if;
    v_row   := new;
    v_event := 'booked';
  elsif tg_op = 'UPDATE' then
    -- 취소로 바뀐 순간에만 알립니다 (출석·노쇼 변경은 알리지 않음)
    if new.status <> 'canceled' or old.status = 'canceled' then
      return new;
    end if;
    v_row   := new;
    v_event := 'canceled';
  else
    -- 이미 취소된 예약을 지운 경우는 알리지 않습니다.
    if old.status = 'canceled' then
      return old;
    end if;
    v_row   := old;
    v_event := 'canceled';
  end if;

  select coalesce(nullif(p.name, ''), split_part(coalesce(p.email, ''), '@', 1), '회원'),
         p.car_number
    into v_name, v_car
    from public.profiles p
   where p.id = v_row.user_id;

  select ps.label_ko
    into v_program
    from public.program_settings ps
   where ps.program_type = v_row.program_type;

  select c.value into v_url    from public.private_config c where c.key = 'push_function_url';
  select c.value into v_secret from public.private_config c where c.key = 'push_webhook_secret';

  if v_url is null or v_secret is null then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  v_payload := jsonb_build_object(
    'event',          v_event,
    'name',           coalesce(v_name, '회원'),
    'slot_date',      v_row.slot_date,
    'start_hour',     v_row.start_hour,
    'start_minute',   v_row.start_minute,
    'duration_hours', v_row.duration_hours,
    'duration_minutes', v_row.duration_minutes,
    'program',        coalesce(v_program, '수업'),
    -- 차량번호 — 있을 때만 관리자 알림 본문에 참고로 함께 보입니다 (없으면 null)
    'car_number',     v_car
  );

  -- 알림이 실패해도 예약·취소 자체는 그대로 저장되게 합니다.
  begin
    perform net.http_post(
      url    := v_url,
      body   := v_payload,
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-dorip-secret', v_secret
      ),
      timeout_milliseconds := 5000
    );
  exception when others then
    raise warning 'send-reservation-push 호출 실패: %', sqlerrm;
  end;

  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

----- activity_slot_when (분 단위)
create or replace function public.activity_slot_when(p_date date, p_hour integer, p_minute integer)
returns text
language sql
immutable
as $$
  select to_char(p_date, 'MM/DD')
         || '(' || (array['일', '월', '화', '수', '목', '금', '토'])[extract(dow from p_date)::integer + 1] || ') '
         || lpad(coalesce(p_hour, 0)::text, 2, '0') || ':' || lpad(coalesce(p_minute, 0)::text, 2, '0');
$$;

----- log_reservation_activity
create or replace function public.log_reservation_activity()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor        uuid;
  v_actor_name   text;
  v_target_name  text;
  v_when         text;
  v_program      text;
  v_event        text;
  v_summary      text;
  v_status_label text;
  v_stamp        timestamptz;
begin
  -- 기록이 실패해도 예약·취소 자체는 그대로 저장되게 합니다.
  begin
    v_target_name := coalesce(public.activity_member_name(new.user_id), '회원');
    v_when        := public.activity_slot_when(new.slot_date, new.start_hour, new.start_minute);
    v_program     := public.activity_program_label(new.program_type);

    if tg_op = 'INSERT' then
      v_actor      := coalesce(auth.uid(), new.created_by);
      v_actor_name := coalesce(public.activity_member_name(v_actor), '시스템');

      if v_actor is not null and v_actor = new.user_id then
        v_event   := 'reservation_created';
        v_summary := format('%s님이 %s (%s) 예약을 등록했습니다.', v_target_name, v_when, v_program);
      elsif v_actor is null then
        v_event   := 'reservation_created';
        v_summary := format('%s님 %s (%s) 예약이 등록되었습니다.', v_target_name, v_when, v_program);
      else
        v_event   := 'reservation_proxy_created';
        v_summary := format('%s님이 %s님 %s (%s) 예약을 대리 등록했습니다.',
                            v_actor_name, v_target_name, v_when, v_program);
      end if;

      insert into public.admin_activity_logs
        (created_at, category, event_type, actor_id, actor_name,
         target_user_id, target_name, summary, detail, metadata)
      values
        (coalesce(new.created_at, now()), 'reservation', v_event, v_actor, v_actor_name,
         new.user_id, v_target_name, v_summary, v_program,
         jsonb_build_object('reservation_id', new.id,
                            'slot_date', new.slot_date,
                            'start_hour', new.start_hour,
                            'start_minute', new.start_minute,
                            'duration_hours', new.duration_hours,
                            'duration_minutes', new.duration_minutes,
                            'program_type', new.program_type,
                            'status', new.status));
      return null;
    end if;

    -- UPDATE : 상태가 실제로 바뀐 경우만
    if new.status is not distinct from old.status then
      return null;
    end if;

    v_actor      := auth.uid();
    v_actor_name := public.activity_current_actor_name();

    if new.status = 'canceled' then
      v_stamp := coalesce(new.canceled_at, now());
      if v_actor is not null and v_actor = new.user_id then
        v_event   := 'reservation_canceled';
        v_summary := format('%s님이 %s 예약을 취소했습니다.', v_target_name, v_when);
      elsif v_actor is null then
        v_event   := 'reservation_canceled';
        v_summary := format('%s님 %s 예약이 취소되었습니다.', v_target_name, v_when);
      else
        v_event   := 'reservation_proxy_canceled';
        v_summary := format('%s님이 %s님 %s 예약을 취소했습니다.', v_actor_name, v_target_name, v_when);
      end if;
      if old.status = 'attended' then
        v_summary := v_summary || ' (출석 처리된 예약을 되돌렸습니다)';
      elsif old.status = 'noshow' then
        v_summary := v_summary || ' (노쇼 처리된 예약을 되돌렸습니다)';
      end if;
    else
      v_stamp   := coalesce(new.updated_at, now());
      v_event   := 'reservation_status';

      if new.status = 'booked' and old.status = 'canceled' then
        v_status_label := '복구';
        v_summary := case
          when v_actor is null then format('%s님 %s 예약이 다시 살아났습니다.', v_target_name, v_when)
          else format('%s님이 %s님 %s 예약을 다시 살렸습니다.', v_actor_name, v_target_name, v_when)
        end;
      else
        v_status_label := case new.status
                            when 'attended' then '출석'
                            when 'noshow'   then '노쇼'
                            when 'booked'   then '예약됨'
                            else new.status
                          end;
        v_summary := case
          when v_actor is null then format('%s님 %s 예약이 %s 처리되었습니다.', v_target_name, v_when, v_status_label)
          else format('%s님이 %s님 %s 예약을 %s 처리했습니다.', v_actor_name, v_target_name, v_when, v_status_label)
        end;
      end if;
    end if;

    insert into public.admin_activity_logs
      (created_at, category, event_type, actor_id, actor_name,
       target_user_id, target_name, summary, detail, metadata)
    values
      (v_stamp, 'reservation', v_event, v_actor, v_actor_name,
       new.user_id, v_target_name, v_summary, v_program,
       jsonb_build_object('reservation_id', new.id,
                          'slot_date', new.slot_date,
                          'start_hour', new.start_hour,
                          'start_minute', new.start_minute,
                          'duration_hours', new.duration_hours,
                          'duration_minutes', new.duration_minutes,
                          'program_type', new.program_type,
                          'status', new.status,
                          'before', old.status));
  exception when others then
    raise warning 'admin_activity_logs(reservations) 기록 실패: %', sqlerrm;
  end;
  return null;
end;
$$;

----- member_list_activity_logs
create or replace function public.member_list_activity_logs(
  p_limit  integer default 40,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid    uuid := auth.uid();
  v_limit  integer := least(greatest(coalesce(p_limit, 40), 1), 100);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_seen   timestamptz;
  v_total  integer := 0;
  v_unread integer := 0;
  v_items  jsonb := '[]'::jsonb;
begin
  if v_uid is null then
    raise exception '로그인이 필요합니다.';
  end if;

  select p.activity_seen_at
    into v_seen
    from public.profiles p
   where p.id = v_uid;

  with mine as (
    select l.id,
           l.created_at,
           l.event_type,
           l.metadata,
           case
             when l.event_type in ('reservation_created', 'reservation_proxy_created') then 'confirmed'
             when l.event_type in ('reservation_canceled', 'reservation_proxy_canceled') then 'canceled'
             when l.event_type = 'reservation_status'
                  and l.metadata->>'status' = 'attended' then 'attended'
             -- 관리자가 취소한 예약을 다시 살린 경우도 '확정'으로 알립니다.
             when l.event_type = 'reservation_status'
                  and l.metadata->>'status' = 'booked'
                  and l.metadata->>'before' = 'canceled' then 'confirmed'
             else null
           end as kind
      from public.admin_activity_logs l
     where l.category = 'reservation'
       and l.target_user_id = v_uid
       and (l.event_type in ('reservation_created', 'reservation_proxy_created',
                             'reservation_canceled', 'reservation_proxy_canceled')
            or (l.event_type = 'reservation_status'
                and (l.metadata->>'status' = 'attended'
                     or (l.metadata->>'status' = 'booked'
                         and l.metadata->>'before' = 'canceled'))))
  ),
  listed as (
    select m.*,
           case
             when m.metadata->>'slot_date' is not null
                  and m.metadata->>'start_hour' ~ '^[0-9]{1,2}$'
                  and coalesce(m.metadata->>'start_minute', '') ~ '^[0-9]{1,2}$'
               then public.activity_slot_when((m.metadata->>'slot_date')::date,
                                              (m.metadata->>'start_hour')::integer,
                                              (m.metadata->>'start_minute')::integer)
             when m.metadata->>'slot_date' is not null
                  and m.metadata->>'start_hour' ~ '^[0-9]{1,2}$'
               then public.activity_slot_when((m.metadata->>'slot_date')::date,
                                              (m.metadata->>'start_hour')::integer)
             else to_char(m.created_at at time zone 'Asia/Seoul', 'MM/DD')
           end as when_text,
           coalesce(
             (select ps.label_ko from public.program_settings ps
               where ps.program_type = m.metadata->>'program_type'),
             '수업'
           ) as program_label
      from mine m
     where m.kind is not null
  ),
  page as (
    select l.*
      from listed l
     order by l.created_at desc, l.id
     limit v_limit offset v_offset
  )
  select
    (select count(*)::integer from listed),
    (select count(*)::integer from listed l
      where l.created_at > coalesce(v_seen, 'epoch'::timestamptz)),
    coalesce((
      select jsonb_agg(
               jsonb_build_object(
                 'id',           p.id,
                 'created_at',   p.created_at,
                 'kind',         p.kind,
                 'summary',      case p.kind
                                   when 'confirmed' then format('%s 예약이 확정되었습니다.', p.when_text)
                                   when 'canceled'  then format('%s 예약이 취소되었습니다.', p.when_text)
                                   when 'attended'  then format('%s 수업이 완료되었습니다.', p.when_text)
                                   else '예약 소식이 있습니다.'
                                 end,
                 'detail',       p.program_label,
                 'slot_date',    p.metadata->>'slot_date',
                 'start_hour',   case when p.metadata->>'start_hour' ~ '^[0-9]{1,2}$'
                                      then (p.metadata->>'start_hour')::integer end,
                 'start_minute', case when p.metadata->>'start_minute' ~ '^[0-9]{1,2}$'
                                      then (p.metadata->>'start_minute')::integer end,
                 'program_type', p.metadata->>'program_type',
                 'status',       p.metadata->>'status'
               )
               order by p.created_at desc, p.id
             )
        from page p
    ), '[]'::jsonb)
    into v_total, v_unread, v_items;

  return jsonb_build_object(
    'ok',       true,
    'total',    v_total,
    'unread',   v_unread,
    'seen_at',  v_seen,
    'limit',    v_limit,
    'offset',   v_offset,
    'has_more', (v_offset + jsonb_array_length(v_items) < v_total),
    'items',    v_items
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- 4) 권한
-- -----------------------------------------------------------------------------
revoke all on function public.slot_start_at_min(date, integer, integer) from public, anon, authenticated;
revoke all on function public.res_start_min(integer, integer) from public, anon, authenticated;
revoke all on function public.res_end_min(integer, integer, integer) from public, anon, authenticated;
revoke all on function public.private_taken(date, integer) from public, anon, authenticated;
revoke all on function public.reservations_sync_span() from public, anon, authenticated;
revoke all on function public.activity_slot_when(date, integer, integer) from public, anon, authenticated;
revoke all on function public.get_booking_schedule(date, integer) from public, anon;
revoke all on function public.get_my_overview() from public, anon;
revoke all on function public.cancel_my_reservation(uuid) from public, anon;
revoke all on function public.admin_day_schedule(date) from public, anon;
revoke all on function public.admin_book_private(uuid, date, integer, integer, uuid, integer, integer) from public, anon;

grant execute on function public.get_booking_schedule(date, integer) to authenticated;
grant execute on function public.get_my_overview() to authenticated;
grant execute on function public.cancel_my_reservation(uuid) to authenticated;
grant execute on function public.admin_day_schedule(date) to authenticated;
grant execute on function public.admin_book_private(uuid, date, integer, integer, uuid, integer, integer) to authenticated;

comment on function public.admin_book_private(uuid, date, integer, integer, uuid, integer, integer) is
  '관리자 1:1 수업 예약. 날짜·시작 시각(30분 단위)·길이(60·90·120분, 기본 90분)를 정해 넣고, 회원의 1:1 수업 수강권이 있으면 한 회차를 자동 사용합니다. 수강권이 없으면 pass_id null 로 등록합니다.';

-- 앱이 새 함수를 바로 볼 수 있게 스키마 캐시를 새로 읽게 합니다.
notify pgrst, 'reload schema';

-- 확인용
-- select public.private_taken(current_date, 10);
-- select public.admin_day_schedule(current_date);
-- select * from public.reservations where slot_kind = 'private' order by slot_date, start_hour;
