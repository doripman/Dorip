-- =============================================================================
--  도립 물구나무 훈련소 — 관리자 수강권 삭제 (2026-12-08)
--  적용: Supabase Dashboard → SQL Editor → 이 파일 전체 실행 (여러 번 실행해도 안전)
--
--  들어 있는 것
--   1. admin_activity_logs.event_type 에 'pass_deleted' 추가
--   2. public.admin_delete_pass(p_pass_id uuid) RPC
--      - 관리자만
--      - 예약 중 'booked' 건이 있으면 지우지 않고 안내를 돌려줍니다
--        (예약을 지우면 회원의 수업과 구글 캘린더 일정까지 사라지므로,
--         예약을 먼저 취소한 뒤 수강권을 지우게 합니다)
--      - 출석·노쇼·취소 예약은 남기고 수강권 연결만 끊깁니다
--        (reservations.pass_id 는 on delete set null 이라 삭제가 막히지 않습니다)
--      - admin_activity_logs 에 삭제 이력 기록
--   3. 권한 정리 (authenticated 만 execute)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1) 활동 로그 유형에 'pass_deleted' 추가
-- -----------------------------------------------------------------------------
alter table public.admin_activity_logs
  drop constraint if exists admin_activity_logs_event_type_check;

alter table public.admin_activity_logs
  add constraint admin_activity_logs_event_type_check check (event_type in (
    'signup',
    'member_approved',
    'member_unapproved',
    'member_deleted',
    'pass_deleted',
    'reservation_created',
    'reservation_proxy_created',
    'reservation_canceled',
    'reservation_proxy_canceled',
    'reservation_status',
    'slot_blocked',
    'slot_unblocked'
  ));

-- -----------------------------------------------------------------------------
-- 2) 수강권 삭제 RPC
-- -----------------------------------------------------------------------------
create or replace function public.admin_delete_pass(p_pass_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor       uuid := auth.uid();
  v_pass        public.passes%rowtype;
  v_name        text;
  v_program     text;
  v_booked      integer := 0;
  v_attended    integer := 0;
  v_noshow      integer := 0;
  v_canceled    integer := 0;
  v_kept        integer := 0;
  v_actor_name  text;
begin
  if not public.is_admin() then
    return jsonb_build_object('ok', false, 'code', 'forbidden', 'message', '관리자만 할 수 있습니다.');
  end if;

  if p_pass_id is null then
    return jsonb_build_object('ok', false, 'code', 'pass', 'message', '삭제할 수강권을 골라 주세요.');
  end if;

  -- 같은 수강권을 두 곳에서 동시에 지우지 않게 잠급니다.
  select * into v_pass from public.passes pa where pa.id = p_pass_id for update;
  if v_pass.id is null then
    return jsonb_build_object('ok', false, 'code', 'not_found', 'message', '수강권을 찾을 수 없습니다.');
  end if;

  v_name    := coalesce(public.activity_member_name(v_pass.user_id), '회원');
  v_program := public.activity_program_label(v_pass.program_type);

  select count(*) filter (where r.status = 'booked')::integer,
         count(*) filter (where r.status = 'attended')::integer,
         count(*) filter (where r.status = 'noshow')::integer,
         count(*) filter (where r.status = 'canceled')::integer
    into v_booked, v_attended, v_noshow, v_canceled
    from public.reservations r
   where r.pass_id = p_pass_id;

  -- 2-1) 아직 지나지 않은 예약이 남아 있으면 지우지 않습니다.
  --      수강권을 지우면 그 예약의 캘린더 일정·회차 표시가 어긋나고,
  --      회원의 수업을 말없이 없애는 셈이 되기 때문입니다.
  if v_booked > 0 then
    return jsonb_build_object(
      'ok', false,
      'code', 'booked',
      'booked', v_booked,
      'message', format('이 수강권으로 잡힌 예약이 %s건 있습니다. 예약을 먼저 취소한 뒤 삭제해 주세요.', v_booked)
    );
  end if;

  v_kept := v_attended + v_noshow + v_canceled;

  -- 2-2) 수강권 삭제
  --      reservations.pass_id 는 on delete set null 이라 출석·노쇼·취소 기록은 그대로 남고
  --      수강권 연결만 끊깁니다. (status 변경이 아니라 캘린더·활동 로그 트리거는 울리지 않습니다)
  delete from public.passes pa where pa.id = p_pass_id;

  -- 2-3) 관리자 활동 로그에 삭제 이력 남기기 (실패해도 삭제 자체는 유지)
  begin
    v_actor_name := public.activity_current_actor_name();
    insert into public.admin_activity_logs
      (category, event_type, actor_id, actor_name,
       target_user_id, target_name, summary, detail, metadata)
    values
      ('member', 'pass_deleted', v_actor, v_actor_name,
       v_pass.user_id, v_name,
       format('%s님이 %s님의 %s 수강권을 삭제했습니다.', v_actor_name, v_name, v_program),
       format('사용 %s/%s회 · %s ~ %s', v_pass.used_sessions, v_pass.total_sessions,
              to_char(v_pass.started_on, 'YYYY-MM-DD'), to_char(v_pass.expires_on, 'YYYY-MM-DD'))
         || case when v_kept > 0
                 then format(' · 예약 기록 %s건은 수강권 연결만 해제', v_kept)
                 else '' end,
       jsonb_build_object(
         'pass_id',         p_pass_id,
         'program_type',    v_pass.program_type,
         'total_sessions',  v_pass.total_sessions,
         'used_sessions',   v_pass.used_sessions,
         'started_on',      v_pass.started_on,
         'expires_on',      v_pass.expires_on,
         'reservations_kept', v_kept
       ));
  exception when others then
    raise warning 'admin_activity_logs(admin_delete_pass) 기록 실패: %', sqlerrm;
  end;

  return jsonb_build_object(
    'ok', true,
    'name', v_name,
    'program_type', v_pass.program_type,
    'total_sessions', v_pass.total_sessions,
    'used_sessions', v_pass.used_sessions,
    'reservations_kept', v_kept,
    'message', '수강권을 삭제했습니다.'
  );
end;
$$;

comment on function public.admin_delete_pass(uuid) is
  '관리자 수강권 삭제. 예약(booked)이 남아 있으면 삭제하지 않고 안내를 돌려주며, 출석·노쇼·취소 기록은 pass_id 만 null 로 두고 남깁니다.';

-- -----------------------------------------------------------------------------
-- 3) 권한
-- -----------------------------------------------------------------------------
revoke all on function public.admin_delete_pass(uuid) from public, anon;
grant execute on function public.admin_delete_pass(uuid) to authenticated;

-- 앱이 새 함수를 바로 볼 수 있게 스키마 캐시를 새로 읽게 합니다.
notify pgrst, 'reload schema';

-- 확인용
-- select p.proname, pg_get_function_identity_arguments(p.oid) as args
--   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
--  where n.nspname = 'public' and p.proname = 'admin_delete_pass';
