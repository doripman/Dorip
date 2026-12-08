-- =============================================================================
--  도립 훈련소 — 예약 → 구글 캘린더 연동 회차 계산 수정
--  2026-12-08 · supabase-setup.sql 15번 섹션과 같은 내용(차이분만).
--  대상: Supabase 프로젝트 yarieqkukjtxmhxemkjx
--  여러 번 실행해도 안전합니다. (함수 정의만 교체)
--
--  무엇이 바뀌나
--    회차(v_index) = passes.used_sessions (출석·노쇼로 이미 차감된 회차)
--                  + 같은 수강권에서 이 예약까지 남아 있는 status='booked' 예약 수
--
--    이전에는 status <> 'canceled' 인 예약 행 수만 세어서, 웹앱 도입 전에 수기로
--    회차를 써 온 회원(예: used_sessions = 9)이 웹앱으로 예약하면 제목이
--    '3/10' 대신 '1/10' 처럼 계산되는 문제가 있었습니다.
-- =============================================================================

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

  select pa.total_sessions, pa.used_sessions into v_total, v_used
    from public.passes pa
   where pa.id = v_row.pass_id;
  v_total := coalesce(v_total, 1);
  v_used  := coalesce(v_used, 0);

  -- 회차 = 이미 차감된 회차(출석·노쇼, 웹앱 도입 전 수기 차감 포함) + 이 예약까지의 'booked' 예약 수
  -- 트리거는 AFTER INSERT 이므로 지금 넣는 이 예약도 아래 개수에 포함됩니다.
  -- used_sessions 를 더하지 않으면 수기로 회차를 써 온 회원이 1/10 부터 다시 세어집니다.
  if v_row.pass_id is not null then
    select count(*)::integer into v_booked
      from public.reservations y
     where y.pass_id = v_row.pass_id
       and y.status = 'booked'
       and (y.slot_date, y.start_hour) <= (v_row.slot_date, v_row.start_hour);
  end if;
  v_index := v_used + coalesce(v_booked, 0);
  if v_index < 1 then
    v_index := 1;
  end if;

  v_title := format('%s님 %s %s/%s', coalesce(v_name, '회원'), v_abbr, v_index, v_total);

  v_start := to_char(v_row.slot_date + make_interval(hours => v_row.start_hour),
                     'YYYY-MM-DD"T"HH24:MI:SS') || '+09:00';
  v_end   := to_char(v_row.slot_date + make_interval(hours => v_row.start_hour + v_row.duration_hours),
                     'YYYY-MM-DD"T"HH24:MI:SS') || '+09:00';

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
