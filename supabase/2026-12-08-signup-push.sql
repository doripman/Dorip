-- =============================================================================
--  도립 훈련소 — 회원가입 신청 관리자 푸시 알림
--  2026-12-08 · supabase-setup.sql 17번 섹션과 같은 내용(차이분만).
--  대상: Supabase 프로젝트 yarieqkukjtxmhxemkjx
--  여러 번 실행해도 안전합니다. (함수·트리거만 새로 만듭니다)
--
--  흐름
--    회원이 앱에서 회원가입(이메일+비밀번호, 이름)을 하면
--      auth.users INSERT
--        → public.handle_new_user() 가 public.profiles 에 회원 행 생성(role='member', approved=false)
--        → 트리거 public.notify_signup_push()
--        → pg_net 으로 Edge Function(send-reservation-push) 호출 (event: 'signup')
--        → push_subscriptions 에 저장된 관리자 기기로 Web Push 전송
--    알림 제목: '도립 · 새 회원가입 신청'
--    알림 본문: '{이름}님이 회원가입을 신청했습니다. ({이메일})'
--    누르면 관리자 화면(./#/admin)이 열립니다.
--
--  조건
--    새로 생긴 프로필이 회원(role='member')이고 아직 승인 전(approved=false)일 때만 보냅니다.
--    (관리자 계정·이미 승인된 계정, 이름 변경 같은 UPDATE 는 알리지 않습니다)
--  필요한 것
--    private_config 의 push_function_url / push_webhook_secret (14번 섹션에서 만들어 둔 값)
--    Edge Function send-reservation-push 가 event: 'signup' 을 처리해야 합니다.
-- =============================================================================

-- 17-1) 회원가입 이벤트 → Edge Function 호출 ------------------------------------
create or replace function public.notify_signup_push()
returns trigger
language plpgsql
security definer
set search_path = public, net, extensions
as $$
declare
  v_name    text;
  v_url     text;
  v_secret  text;
  v_email   text;
  v_payload jsonb;
begin
  -- 승인 전 회원의 새 프로필만 알립니다.
  if coalesce(new.role, 'member') <> 'member' or coalesce(new.approved, false) then
    return null;
  end if;

  select c.value into v_url    from public.private_config c where c.key = 'push_function_url';
  select c.value into v_secret from public.private_config c where c.key = 'push_webhook_secret';

  if v_url is null or v_url = '' or v_secret is null or v_secret = '' then
    return null;
  end if;

  v_email := nullif(btrim(coalesce(new.email, '')), '');
  v_name  := coalesce(nullif(btrim(new.name), ''), split_part(coalesce(v_email, ''), '@', 1), '회원');

  v_payload := jsonb_build_object(
    'event', 'signup',
    'name',  v_name,
    'email', v_email
  );

  -- 알림이 실패해도 회원가입 자체는 그대로 저장되게 합니다.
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
    raise warning 'send-reservation-push(회원가입) 호출 실패: %', sqlerrm;
  end;

  return null;
end;
$$;

drop trigger if exists trg_notify_signup_push on public.profiles;
create trigger trg_notify_signup_push
  after insert on public.profiles
  for each row execute function public.notify_signup_push();

-- 알림 트리거 함수도 앱에서 직접 부를 수 없게 막습니다.
revoke all on function public.notify_signup_push() from public, anon, authenticated;

-- 17-2) 확인용 -----------------------------------------------------------------
-- select tgname, tgenabled, pg_get_triggerdef(oid)
--   from pg_trigger where tgrelid = 'public.profiles'::regclass and not tgisinternal;
-- select id, status_code, left(content, 200) as content, error_msg
--   from net._http_response order by id desc limit 5;   -- 최근 푸시 호출 결과
