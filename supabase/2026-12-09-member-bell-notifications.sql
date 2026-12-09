-- =============================================================================
--  도립 물구나무 훈련소 — 회원 알림(상단 종) 3종 제한 조회 (2026-12-09)
--  적용: Supabase Dashboard → SQL Editor → 이 파일 전체 실행 (여러 번 실행해도 안전)
--
--  들어 있는 것
--   1. profiles.activity_seen_at — 회원이 마지막으로 알림을 본 시각
--   2. member_list_activity_logs(p_limit, p_offset)
--      · 로그인한 회원(auth.uid()) 본인의 예약에 대한 세 가지만 돌려줍니다.
--          ① 예약 확정 (reservation_created · reservation_proxy_created, 취소→예약 복구)
--          ② 예약 취소 (reservation_canceled · reservation_proxy_canceled)
--          ③ 수업 완료 (reservation_status + status=attended)
--      · 다른 회원·노쇼·가입·승인·수강권·차단 로그는 돌려주지 않습니다.
--        (target_user_id = auth.uid() 이고 event_type 이 위 목록일 때만 조회)
--   3. member_mark_activity_seen() — 알림 창을 열었을 때 본 시각 저장
--   4. 권한 정리 (로그인한 회원만 execute, anon 은 막음)
--
--  참고: 관리자용 admin_list_activity_logs()·admin_activity_logs 표와
--        트리거(log_profile_activity·log_reservation_activity)는 그대로 둡니다.
--        기록은 이미 세 가지 이벤트가 모두 남고 target_user_id 도 채워집니다.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1) 회원 프로필에 '마지막으로 알림을 본 시각'
-- -----------------------------------------------------------------------------
-- 칸을 처음 만들 때만, 이미 쌓여 있던 지난 로그가 회원에게
-- '새 알림 30개'처럼 보이지 않도록 지금 시각으로 한 번 맞춰 둡니다.
-- (앞으로 가입하는 회원은 null 로 시작해 첫 알림부터 새 알림으로 보입니다.)
-- 두 번째 실행부터는 칸이 이미 있어 아무것도 바꾸지 않습니다.
do $$
begin
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'profiles' and column_name = 'activity_seen_at'
  ) then
    alter table public.profiles add column activity_seen_at timestamptz;
    update public.profiles set activity_seen_at = now() where activity_seen_at is null;
  end if;
end
$$;

comment on column public.profiles.activity_seen_at is
  '회원이 상단 종(알림)을 마지막으로 연 시각. 이 시각 뒤에 생긴 알림만 새 알림으로 셉니다.';

-- -----------------------------------------------------------------------------
-- 2) 회원용 알림 조회 — 본인 예약의 확정·취소·수업 완료만
-- -----------------------------------------------------------------------------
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

comment on function public.member_list_activity_logs(integer, integer) is
  '회원 본인 예약의 확정·취소·수업 완료 알림만 최신순으로 돌려줍니다. 다른 회원·노쇼·가입·수강권·차단 로그는 제외.';

-- -----------------------------------------------------------------------------
-- 3) 알림 창을 열었을 때 '본 시각' 저장
-- -----------------------------------------------------------------------------
create or replace function public.member_mark_activity_seen()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid  uuid := auth.uid();
  v_seen timestamptz;
begin
  if v_uid is null then
    raise exception '로그인이 필요합니다.';
  end if;

  update public.profiles p
     set activity_seen_at = now()
   where p.id = v_uid
  returning p.activity_seen_at into v_seen;

  if v_seen is null then
    select p.activity_seen_at into v_seen from public.profiles p where p.id = v_uid;
  end if;

  return jsonb_build_object('ok', true, 'seen_at', v_seen);
end;
$$;

comment on function public.member_mark_activity_seen() is
  '회원이 알림 창을 열었을 때 profiles.activity_seen_at 을 지금 시각으로 저장합니다.';

-- -----------------------------------------------------------------------------
-- 4) 권한 — 로그인한 사용자만. 표는 그대로 관리자만 읽습니다.
-- -----------------------------------------------------------------------------
revoke all on function public.member_list_activity_logs(integer, integer) from public, anon;
revoke all on function public.member_mark_activity_seen()                   from public, anon;
grant execute on function public.member_list_activity_logs(integer, integer) to authenticated;
grant execute on function public.member_mark_activity_seen()                 to authenticated;

notify pgrst, 'reload schema';

-- -----------------------------------------------------------------------------
-- 확인용 (주석을 풀고 실행)
-- -----------------------------------------------------------------------------
-- 회원 본인 알림 3종만 나오는지 (로그인한 회원 세션에서 실행)
-- select public.member_list_activity_logs(10, 0);
-- select event_type, target_user_id, summary, metadata
--   from public.admin_activity_logs
--  where target_user_id = auth.uid() order by created_at desc limit 20;
