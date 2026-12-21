-- =============================================================================
--  도립 물구나무 훈련소 — 1:1 수업 180분(3시간) 길이 지원 (2026-12-21)
--  적용: Supabase Dashboard → SQL Editor → 이 파일 전체 실행 (여러 번 실행해도 안전)
--
--  들어 있는 것
--   1. reservations_duration_hours_check 제약을 1~4로 확장
--      · 1:1 180분이 30분에 시작하면(예: 10:30~13:30) 10·11·12·13시 네 칸(duration_hours=4)을 차지합니다.
--   2. admin_book_private() — 길이에 180분 추가 (60·90·120·180분, 기본 90분)
--      · 나머지 동작(30분 단위 시작, 겹침 거절, 수강권 자동 사용, 자정 넘김 거절)은 그대로입니다.
--   앱 화면(`1:1 수업 추가` → 길이 선택)은 app.js v60부터 180분을 보여 줍니다.
-- =============================================================================

alter table public.reservations drop constraint if exists reservations_duration_hours_check;
alter table public.reservations add constraint reservations_duration_hours_check
  check (duration_hours between 1 and 4);

CREATE OR REPLACE FUNCTION public.admin_book_private(p_user_id uuid, p_date date, p_start_hour integer, p_duration_hours integer DEFAULT NULL::integer, p_pass_id uuid DEFAULT NULL::uuid, p_start_minute integer DEFAULT 0, p_duration_minutes integer DEFAULT NULL::integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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

  if v_duration is null or v_duration not in (60, 90, 120, 180) then
    return jsonb_build_object('ok', false, 'code', 'duration', 'message', '1:1 수업 길이는 60·90·120·180분 중에서 골라 주세요.');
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
$function$;

comment on function public.admin_book_private(uuid, date, integer, integer, uuid, integer, integer) is
  '관리자 1:1 수업 예약. 날짜·시작 시각(30분 단위)·길이(60·90·120·180분, 기본 90분)를 정해 넣고, 회원의 1:1 수업 수강권이 있으면 한 회차를 자동 사용합니다. 수강권이 없으면 pass_id null 로 등록합니다.';

-- 앱이 새 함수를 바로 볼 수 있게 스키마 캐시를 새로 읽게 합니다.
notify pgrst, 'reload schema';
