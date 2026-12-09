-- =============================================================================
--  도립 물구나무 훈련소 — 회원 차량번호(주차) 관리 · 구글 캘린더 메모 연동 (2026-12-09)
--  적용: Supabase Dashboard → SQL Editor → 이 파일 전체 실행 (여러 번 실행해도 안전)
--
--  들어 있는 것
--   1. profiles.car_number text 추가 — 한 번 적으면 예약마다 그대로 이어집니다.
--      (예약할 때 주차 여부를 체크하는 칸은 두지 않습니다. 비워 두면 null)
--   2. normalize_car_number(text) — 앞뒤·겹친 공백 정리, 빈 값은 null, 20자 제한
--   3. save_my_car_number(text) — 회원 본인이 내 예약 화면에서 저장·수정·비우기
--   4. admin_save_car_number(user_id, text) — 관리자가 관리 → 회원에서 넣기·빼기
--   5. calendar_event_fields(reservations) — 캘린더 제목·시작·종료·메모 만들기
--      · 제목(summary)에는 차량번호를 넣지 않습니다 (예: 김형진님 60 2/5)
--      · 메모(description)에만, 차량번호가 있을 때만 '차량번호: 12가 3456' 한 줄을 더합니다
--   6. sync_reservation_calendar() — 위 함수로 제목·메모를 만들어 보냅니다(제목은 그대로)
--   7. refresh_member_calendar(user_id) — 차량번호를 바꾼 회원의 앞으로의 예약 일정 메모를 다시 맞춤
--   8. get_my_overview() — 회원 화면이 차량번호를 보여 줄 수 있게 profile.car_number 추가
--   9. admin_day_schedule() — 관리 하루 화면의 예약자마다 car_number 추가
--  10. notify_reservation_push() — 관리자 예약 알림 본문에 차량번호 참고용으로 추가(있을 때만)
--  11. 권한 정리 (로그인한 회원만 execute)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1) 회원 프로필에 차량번호 칸
-- -----------------------------------------------------------------------------
alter table public.profiles add column if not exists car_number text;

comment on column public.profiles.car_number is
  '회원 차량번호(주차용). 앞뒤 공백 제거, 빈 값은 null. 예약 캘린더 메모에만 표시';

-- -----------------------------------------------------------------------------
-- 2) 차량번호 정리 함수
-- -----------------------------------------------------------------------------
create or replace function public.normalize_car_number(p_text text)
returns text
language sql
immutable
as $$
  select left(nullif(btrim(regexp_replace(coalesce(p_text, ''), '\s+', ' ', 'g')), ''), 20);
$$;

comment on function public.normalize_car_number(text) is '차량번호 정리 — 공백 정리·빈 값 null·20자 제한';


-- -----------------------------------------------------------------------------
-- 3) 캘린더 제목·메모 만들기 (제목에는 차량번호 없음, 메모에만)
-- -----------------------------------------------------------------------------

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
    'start',       to_char(p_res.slot_date + make_interval(hours => p_res.start_hour),
                           'YYYY-MM-DD"T"HH24:MI:SS') || '+09:00',
    'end',         to_char(p_res.slot_date + make_interval(hours => p_res.start_hour + p_res.duration_hours),
                           'YYYY-MM-DD"T"HH24:MI:SS') || '+09:00',
    'description', v_desc,
    'car_number',  v_car
  );
end;
$$;

comment on function public.calendar_event_fields(public.reservations) is
  '예약 1건의 캘린더 제목·시작·종료·메모. 차량번호는 제목이 아니라 메모에만 넣습니다.';

-- -----------------------------------------------------------------------------
-- 4) 예약 → 캘린더 (제목 그대로, 메모만 위 함수에서)
-- -----------------------------------------------------------------------------

create or replace function public.sync_reservation_calendar()
returns trigger
language plpgsql
security definer
set search_path = public, net, extensions
as $$
declare
  v_row    public.reservations%rowtype;
  v_action text;
  v_url    text;
  v_secret text;
  v_fields jsonb;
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

  v_fields := public.calendar_event_fields(v_row);

  v_body := jsonb_build_object(
    'secret',         v_secret,
    'action',         v_action,
    'reservation_id', v_row.id,
    'title',          v_fields ->> 'title',
    'start',          v_fields ->> 'start',
    'end',            v_fields ->> 'end',
    'slot_date',      v_row.slot_date,
    'description',    v_fields ->> 'description'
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
-- 5) 차량번호를 바꾼 회원의 앞으로의 예약 일정 메모 다시 맞추기
-- -----------------------------------------------------------------------------

create or replace function public.refresh_member_calendar(p_user_id uuid)
returns integer
language plpgsql
security definer
set search_path = public, net, extensions
as $$
declare
  v_url    text;
  v_secret text;
  v_res    public.reservations%rowtype;
  v_fields jsonb;
  v_count  integer := 0;
begin
  if p_user_id is null then
    return 0;
  end if;

  select c.value into v_url    from public.private_config c where c.key = 'calendar_function_url';
  select c.value into v_secret from public.private_config c where c.key = 'calendar_webhook_secret';

  if v_url is null or v_url = '' or v_secret is null or v_secret = '' then
    return 0;
  end if;

  for v_res in
    select r.*
      from public.reservations r
     where r.user_id = p_user_id
       and r.status = 'booked'
       and r.slot_date >= public.kst_today()
     order by r.slot_date, r.start_hour
  loop
    v_fields := public.calendar_event_fields(v_res);
    begin
      perform net.http_post(
        url    := v_url,
        body   := jsonb_build_object(
                    'secret',         v_secret,
                    'action',         'create',
                    'reservation_id', v_res.id,
                    'title',          v_fields ->> 'title',
                    'start',          v_fields ->> 'start',
                    'end',            v_fields ->> 'end',
                    'slot_date',      v_res.slot_date,
                    'description',    v_fields ->> 'description'
                  ),
        headers := jsonb_build_object('Content-Type', 'application/json'),
        timeout_milliseconds := 8000
      );
      v_count := v_count + 1;
    exception when others then
      raise warning 'refresh_member_calendar 호출 실패: %', sqlerrm;
    end;
  end loop;

  return v_count;
end;
$$;

comment on function public.refresh_member_calendar(uuid) is
  '회원의 앞으로의 예약(booked) 캘린더 일정을 지금 회원 정보(차량번호 포함)로 다시 씁니다.';

-- -----------------------------------------------------------------------------
-- 6) 회원 화면·관리 화면에 차량번호 보이기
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
                              -- 차량번호 — 관리자가 그 회원의 주차 여부와 번호를 바로 보도록 (없으면 null)
                              'car_number', p.car_number,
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

-- -----------------------------------------------------------------------------
-- 7) 관리자 예약 알림 본문에 차량번호 참고용으로 (있을 때만)
-- -----------------------------------------------------------------------------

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
    'duration_hours', v_row.duration_hours,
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

-- -----------------------------------------------------------------------------
-- 8) 회원·관리자 차량번호 저장·수정·비우기
-- -----------------------------------------------------------------------------

create or replace function public.save_my_car_number(p_car_number text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_car text;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'code', 'auth', 'message', '로그인이 필요합니다.');
  end if;

  if not exists (select 1 from public.profiles where id = v_uid) then
    return jsonb_build_object('ok', false, 'code', 'profile', 'message', '회원 정보를 찾을 수 없습니다.');
  end if;

  v_car := public.normalize_car_number(p_car_number);

  update public.profiles
     set car_number = v_car
   where id = v_uid;

  -- 앞으로의 예약 일정 메모도 지금 값으로 다시 맞춥니다 (실패해도 저장은 그대로).
  begin
    perform public.refresh_member_calendar(v_uid);
  exception when others then
    raise warning 'refresh_member_calendar(회원) 실패: %', sqlerrm;
  end;

  return jsonb_build_object(
    'ok', true,
    'car_number', v_car,
    'message', case when v_car is null then '차량번호를 비웠습니다.' else '차량번호를 저장했습니다.' end
  );
end;
$$;

comment on function public.save_my_car_number(text) is
  '회원 본인 차량번호 저장·수정·비우기(빈 칸이면 null). 바꾼 뒤 앞으로의 예약 캘린더 메모를 다시 맞춥니다.';

create or replace function public.admin_save_car_number(p_user_id uuid, p_car_number text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name text;
  v_car  text;
begin
  if not public.is_admin() then
    return jsonb_build_object('ok', false, 'code', 'forbidden', 'message', '관리자만 할 수 있습니다.');
  end if;

  if p_user_id is null then
    return jsonb_build_object('ok', false, 'code', 'user', 'message', '회원을 골라 주세요.');
  end if;

  select coalesce(nullif(p.name, ''), split_part(coalesce(p.email, ''), '@', 1), '회원')
    into v_name
    from public.profiles p
   where p.id = p_user_id;

  if v_name is null then
    return jsonb_build_object('ok', false, 'code', 'not_found', 'message', '회원을 찾을 수 없습니다.');
  end if;

  v_car := public.normalize_car_number(p_car_number);

  update public.profiles
     set car_number = v_car
   where id = p_user_id;

  begin
    perform public.refresh_member_calendar(p_user_id);
  exception when others then
    raise warning 'refresh_member_calendar(관리자) 실패: %', sqlerrm;
  end;

  return jsonb_build_object(
    'ok', true,
    'user_id', p_user_id,
    'name', v_name,
    'car_number', v_car,
    'message', case when v_car is null then '차량번호를 비웠습니다.' else '차량번호를 저장했습니다.' end
  );
end;
$$;

comment on function public.admin_save_car_number(uuid, text) is
  '관리자가 회원 차량번호를 저장·수정·비우기(null). 바꾼 뒤 그 회원의 앞으로의 예약 캘린더 메모를 다시 맞춥니다.';

-- -----------------------------------------------------------------------------
-- 9) 권한
-- -----------------------------------------------------------------------------
revoke all on function public.normalize_car_number(text) from public, anon, authenticated;
revoke all on function public.calendar_event_fields(public.reservations) from public, anon, authenticated;
revoke all on function public.sync_reservation_calendar() from public, anon, authenticated;
revoke all on function public.refresh_member_calendar(uuid) from public, anon, authenticated;
revoke all on function public.notify_reservation_push() from public, anon, authenticated;
revoke all on function public.save_my_car_number(text) from public, anon;
revoke all on function public.admin_save_car_number(uuid, text) from public, anon;
grant execute on function public.save_my_car_number(text) to authenticated;
grant execute on function public.admin_save_car_number(uuid, text) to authenticated;

notify pgrst, 'reload schema';

-- 확인용
-- select name, car_number from public.profiles order by created_at;
-- select id, status_code, left(content, 300) from net._http_response order by id desc limit 5; -- 최근 캘린더 호출 결과
