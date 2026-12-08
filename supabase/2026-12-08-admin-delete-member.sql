-- =============================================================================
--  도립 물구나무 훈련소 — 관리자 회원 삭제 (2026-12-08)
--  적용: Supabase Dashboard → SQL Editor → 이 파일 전체 실행 (여러 번 실행해도 안전)
--
--  들어 있는 것
--   1. admin_activity_logs.event_type 에 'member_deleted' 추가
--   2. public.admin_delete_member(p_user_id uuid) RPC
--      - 관리자만, 관리자 계정·본인은 삭제 불가
--      - 예약 중 booked 건을 먼저 DELETE → sync_reservation_calendar 가 구글 캘린더 일정을 지움
--      - auth.users 삭제 → profiles·passes·reservations·push_subscriptions 가 cascade 로 정리
--      - 같은 이메일로 다시 가입할 수 있음
--      - admin_activity_logs 에 삭제 이력 기록
--   3. 권한 정리 (authenticated 만 execute)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1) 활동 로그 유형에 'member_deleted' 추가
-- -----------------------------------------------------------------------------
alter table public.admin_activity_logs
  drop constraint if exists admin_activity_logs_event_type_check;

alter table public.admin_activity_logs
  add constraint admin_activity_logs_event_type_check check (event_type in (
    'signup',
    'member_approved',
    'member_unapproved',
    'member_deleted',
    'reservation_created',
    'reservation_proxy_created',
    'reservation_canceled',
    'reservation_proxy_canceled',
    'reservation_status',
    'slot_blocked',
    'slot_unblocked'
  ));

-- -----------------------------------------------------------------------------
-- 2) 회원 삭제 RPC
-- -----------------------------------------------------------------------------
create or replace function public.admin_delete_member(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor        uuid := auth.uid();
  v_target       public.profiles%rowtype;
  v_name         text;
  v_email        text;
  v_passes       integer := 0;
  v_reservations integer := 0;
  v_booked       integer := 0;
  v_auth_rows    integer := 0;
  v_actor_name   text;
begin
  if not public.is_admin() then
    return jsonb_build_object('ok', false, 'code', 'forbidden', 'message', '관리자만 할 수 있습니다.');
  end if;

  if p_user_id is null then
    return jsonb_build_object('ok', false, 'code', 'user', 'message', '삭제할 회원을 골라 주세요.');
  end if;

  -- 대상 회원 (profiles 가 회원 목록의 기준입니다)
  select * into v_target from public.profiles p where p.id = p_user_id;
  if v_target.id is null then
    return jsonb_build_object('ok', false, 'code', 'not_found', 'message', '회원을 찾을 수 없습니다.');
  end if;

  if v_target.role = 'admin' then
    return jsonb_build_object('ok', false, 'code', 'admin', 'message', '관리자 계정은 삭제할 수 없습니다.');
  end if;

  if v_actor = p_user_id then
    return jsonb_build_object('ok', false, 'code', 'self', 'message', '본인 계정은 삭제할 수 없습니다.');
  end if;

  v_name  := coalesce(nullif(btrim(v_target.name), ''), split_part(coalesce(v_target.email, ''), '@', 1), '회원');
  v_email := nullif(btrim(coalesce(v_target.email, '')), '');

  select count(*)::integer into v_passes
    from public.passes pa where pa.user_id = p_user_id;
  select count(*)::integer,
         count(*) filter (where r.status = 'booked')::integer
    into v_reservations, v_booked
    from public.reservations r where r.user_id = p_user_id;

  -- 2-1) 구글 캘린더에 등록되어 있을 수 있는 예약(booked)을 먼저 지웁니다.
  --      reservations 의 AFTER DELETE 트리거(sync_reservation_calendar)가
  --      Apps Script 로 예약 id(doripReservationId) 삭제 요청을 보냅니다.
  --      취소(canceled) 로 바꾸지 않고 지우는 이유: 삭제 이력이 예약 취소 알림·기록으로
  --      남지 않게 하기 위해서입니다. (남은 예약은 계정 삭제 시 cascade 로 함께 지워집니다)
  if v_booked > 0 then
    delete from public.reservations r
     where r.user_id = p_user_id
       and r.status = 'booked';
  end if;

  -- 2-2) 계정 삭제 — profiles·passes·reservations·push_subscriptions 는 cascade 로 정리됩니다.
  delete from auth.users u where u.id = p_user_id;
  get diagnostics v_auth_rows = row_count;

  if v_auth_rows = 0 then
    -- 계정이 없는 비정상 상태: 예약·수강권만 지우고 실패를 알립니다. (트랜잭션 전체 롤백)
    raise exception '회원 계정(auth.users)을 찾을 수 없습니다.';
  end if;

  -- 2-3) 관리자 활동 로그에 삭제 이력 남기기 (실패해도 삭제 자체는 유지)
  begin
    v_actor_name := public.activity_current_actor_name();
    insert into public.admin_activity_logs
      (category, event_type, actor_id, actor_name,
       target_user_id, target_name, summary, detail, metadata)
    values
      ('member', 'member_deleted', v_actor, v_actor_name,
       p_user_id, v_name,
       format('%s님이 %s(%s) 회원을 삭제했습니다.', v_actor_name, v_name, coalesce(v_email, '이메일 없음')),
       format('수강권 %s장 · 예약 %s건이 함께 삭제되었습니다.', v_passes, v_reservations),
       jsonb_build_object('email', v_email,
                          'passes', v_passes,
                          'reservations', v_reservations,
                          'booked_canceled', v_booked));
  exception when others then
    raise warning 'admin_activity_logs(admin_delete_member) 기록 실패: %', sqlerrm;
  end;

  return jsonb_build_object(
    'ok', true,
    'name', v_name,
    'email', v_email,
    'passes', v_passes,
    'reservations', v_reservations,
    'booked', v_booked,
    'message', '회원을 삭제했습니다.'
  );
end;
$$;

comment on function public.admin_delete_member(uuid) is
  '관리자 회원 삭제. booked 예약은 캘린더 일정 삭제를 위해 먼저 지우고, auth.users 를 지워 profiles·passes·reservations·push_subscriptions 를 cascade 로 정리합니다.';

-- -----------------------------------------------------------------------------
-- 3) 권한
-- -----------------------------------------------------------------------------
revoke all on function public.admin_delete_member(uuid) from public, anon;
grant execute on function public.admin_delete_member(uuid) to authenticated;

-- 앱이 새 함수를 바로 볼 수 있게 스키마 캐시를 새로 읽게 합니다.
notify pgrst, 'reload schema';

-- 확인용
-- select p.proname, pg_get_function_identity_arguments(p.oid) as args
--   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
--  where n.nspname = 'public' and p.proname = 'admin_delete_member';
