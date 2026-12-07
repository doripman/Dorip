-- =============================================================================
--  도립 훈련소 — 관리자 활동 로그(알림 · 히스토리)
--  2026-12-08 · supabase-setup.sql 16번 섹션과 같은 내용(차이분만).
--  대상: Supabase 프로젝트 yarieqkukjtxmhxemkjx
--  여러 번 실행해도 안전합니다. (표가 있으면 그대로 두고 함수·트리거·정책만 새로 만듭니다)
--
--  기록되는 일
--    가입(member)      : signup · member_approved · member_unapproved
--    예약(reservation) : reservation_created · reservation_proxy_created
--                        reservation_canceled · reservation_proxy_canceled
--                        reservation_status (출석·노쇼·복구)
--    차단(block)       : slot_blocked · slot_unblocked
--
--  보안
--    관리자(public.is_admin())만 읽을 수 있습니다.
--    anon 은 표 권한 자체가 없고, authenticated 는 RLS 정책으로 관리자만 행이 보입니다.
--    기록은 security definer 트리거가 하므로 회원·앱에서 직접 넣을 수 없습니다.
-- =============================================================================

-- 16-1) 표 ---------------------------------------------------------------------
create table if not exists public.admin_activity_logs (
  id             uuid primary key default gen_random_uuid(),
  created_at     timestamptz not null default now(),
  category       text not null check (category in ('member', 'reservation', 'block')),
  event_type     text not null check (event_type in (
                   'signup',
                   'member_approved',
                   'member_unapproved',
                   'reservation_created',
                   'reservation_proxy_created',
                   'reservation_canceled',
                   'reservation_proxy_canceled',
                   'reservation_status',
                   'slot_blocked',
                   'slot_unblocked'
                 )),
  actor_id       uuid,
  actor_name     text,
  target_user_id uuid,
  target_name    text,
  summary        text not null,
  detail         text,
  metadata       jsonb not null default '{}'::jsonb
);

comment on table  public.admin_activity_logs is '관리자 활동 로그(알림 창). 회원가입·승인·예약·취소·차단을 자동 기록합니다.';
comment on column public.admin_activity_logs.actor_name  is '한 일을 한 사람(관리자·회원·시스템)';
comment on column public.admin_activity_logs.target_name is '그 일이 일어난 대상 회원';
comment on column public.admin_activity_logs.summary     is '알림 창에 그대로 보이는 한 줄 요약';
comment on column public.admin_activity_logs.detail      is '부가 설명(프로그램·사유 등)';
comment on column public.admin_activity_logs.metadata    is '기계용 부가 정보(backfill 표시, 참조 id 등)';

create index if not exists admin_activity_logs_created_idx
  on public.admin_activity_logs (created_at desc);
create index if not exists admin_activity_logs_category_created_idx
  on public.admin_activity_logs (category, created_at desc);

-- 16-2) 보안 규칙 --------------------------------------------------------------
alter table public.admin_activity_logs enable row level security;

revoke all on table public.admin_activity_logs from public, anon, authenticated;
grant select on table public.admin_activity_logs to authenticated;

drop policy if exists "admin_activity_logs_select_admin" on public.admin_activity_logs;
create policy "admin_activity_logs_select_admin"
  on public.admin_activity_logs
  for select to authenticated
  using (public.is_admin());

-- 16-3) 도우미 함수 (트리거에서만 씁니다) ---------------------------------------
-- 예약 시각을 '12/08(화) 11:00' 꼴로
create or replace function public.activity_slot_when(p_date date, p_hour integer)
returns text
language sql
immutable
as $$
  select to_char(p_date, 'MM/DD')
         || '(' || (array['일', '월', '화', '수', '목', '금', '토'])[extract(dow from p_date)::integer + 1] || ') '
         || to_char(make_time(p_hour, 0, 0), 'HH24:MI');
$$;

-- 차단한 날·시간을 '2027-01-30 10:00' 또는 '2027-01-30 종일' 꼴로
create or replace function public.activity_block_when(p_date date, p_hour integer)
returns text
language sql
immutable
as $$
  select case
           when p_hour is null then to_char(p_date, 'YYYY-MM-DD') || ' 종일'
           else to_char(p_date, 'YYYY-MM-DD') || ' ' || to_char(make_time(p_hour, 0, 0), 'HH24:MI')
         end;
$$;

-- 프로그램 짧은 이름 ('60' → '60분', 'yoga' → '도립 요가')
create or replace function public.activity_program_label(p_type text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case p_type
           when '60'  then '60분'
           when '120' then '120분'
           else coalesce((select ps.label_ko from public.program_settings ps
                           where ps.program_type = p_type), '수업')
         end;
$$;

-- 회원 이름 (없으면 이메일 앞부분)
create or replace function public.activity_member_name(p_uid uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(nullif(p.name, ''), split_part(coalesce(p.email, ''), '@', 1), '회원')
    from public.profiles p
   where p.id = p_uid;
$$;

-- 지금 요청을 보낸 사람의 이름. 로그인 없이(SQL 관리 작업) 실행되면 '시스템'.
create or replace function public.activity_current_actor_name()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
           public.activity_member_name(auth.uid()),
           case when auth.uid() is null then '시스템' else '관리자' end
         );
$$;

revoke all on function public.activity_slot_when(date, integer)   from public, anon, authenticated;
revoke all on function public.activity_block_when(date, integer)  from public, anon, authenticated;
revoke all on function public.activity_program_label(text)        from public, anon, authenticated;
revoke all on function public.activity_member_name(uuid)          from public, anon, authenticated;
revoke all on function public.activity_current_actor_name()       from public, anon, authenticated;

-- 16-4) 자동 기록 트리거 -------------------------------------------------------
--  (1) 프로필 — 가입 신청 · 승인 · 승인 해제
create or replace function public.log_profile_activity()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name       text;
  v_actor_id   uuid;
  v_actor_name text;
begin
  -- 기록이 실패해도 회원가입·승인 자체는 그대로 저장되게 합니다.
  begin
    v_name := coalesce(nullif(new.name, ''), split_part(coalesce(new.email, ''), '@', 1), '회원');

    if tg_op = 'INSERT' then
      insert into public.admin_activity_logs
        (created_at, category, event_type, actor_id, actor_name,
         target_user_id, target_name, summary, detail, metadata)
      values
        (new.created_at, 'member',
         case when new.approved then 'member_approved' else 'signup' end,
         new.id, v_name, new.id, v_name,
         case when new.approved
              then format('%s님이 승인된 회원으로 등록되었습니다.', v_name)
              else format('%s님이 회원가입을 신청했습니다.', v_name) end,
         nullif(new.email, ''),
         jsonb_build_object('approved', new.approved, 'role', new.role));
      return null;
    end if;

    if tg_op = 'UPDATE' and new.approved is distinct from old.approved then
      v_actor_id   := auth.uid();
      v_actor_name := public.activity_current_actor_name();

      insert into public.admin_activity_logs
        (category, event_type, actor_id, actor_name,
         target_user_id, target_name, summary, detail, metadata)
      values
        ('member',
         case when new.approved then 'member_approved' else 'member_unapproved' end,
         v_actor_id, v_actor_name, new.id, v_name,
         case when new.approved
              then format('%s님이 승인되었습니다. (처리: %s)', v_name, v_actor_name)
              else format('%s님의 승인이 해제되었습니다. (처리: %s)', v_name, v_actor_name) end,
         nullif(new.email, ''),
         jsonb_build_object('approved', new.approved, 'before', old.approved));
    end if;
  exception when others then
    raise warning 'admin_activity_logs(profiles) 기록 실패: %', sqlerrm;
  end;
  return null;
end;
$$;

drop trigger if exists profiles_activity_log on public.profiles;
create trigger profiles_activity_log
  after insert or update of approved on public.profiles
  for each row execute function public.log_profile_activity();

--  (2) 예약 — 등록(본인/대리) · 취소(본인/관리자) · 출석·노쇼·복구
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
    v_when        := public.activity_slot_when(new.slot_date, new.start_hour);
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
                            'duration_hours', new.duration_hours,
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
                          'duration_hours', new.duration_hours,
                          'program_type', new.program_type,
                          'status', new.status,
                          'before', old.status));
  exception when others then
    raise warning 'admin_activity_logs(reservations) 기록 실패: %', sqlerrm;
  end;
  return null;
end;
$$;

drop trigger if exists reservations_activity_log on public.reservations;
create trigger reservations_activity_log
  after insert or update of status on public.reservations
  for each row execute function public.log_reservation_activity();

--  (3) 예약 차단 — 차단 · 해제
--      (종일 차단으로 바꿀 때 시간별 차단을 정리하는 삭제는 기록하지 않습니다.
--       admin_set_block_slot 이 dorip.suppress_block_log 를 켜 두고 지웁니다.)
create or replace function public.log_block_activity()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row        public.blocked_slots%rowtype;
  v_actor_name text;
  v_when       text;
  v_reason     text;
  v_summary    text;
  v_event      text;
begin
  begin
    if tg_op = 'DELETE' and coalesce(current_setting('dorip.suppress_block_log', true), '') = 'on' then
      return null;
    end if;

    if tg_op = 'DELETE' then
      v_row := old;
    else
      v_row := new;
    end if;
    v_actor_name := public.activity_current_actor_name();
    v_when       := public.activity_block_when(v_row.block_date, v_row.hour);
    v_reason     := nullif(btrim(coalesce(v_row.reason, '')), '');

    if tg_op = 'DELETE' then
      v_event   := 'slot_unblocked';
      v_summary := format('%s님이 %s 예약 차단을 해제했습니다.', v_actor_name, v_when);
    else
      v_event   := 'slot_blocked';
      v_summary := format('%s님이 %s 예약을 차단했습니다.', v_actor_name, v_when)
                   || case when v_reason is null then '' else format(' (사유: %s)', v_reason) end;
    end if;

    insert into public.admin_activity_logs
      (created_at, category, event_type, actor_id, actor_name,
       target_user_id, target_name, summary, detail, metadata)
    values
      (case when tg_op = 'DELETE' then now() else coalesce(v_row.created_at, now()) end,
       'block', v_event, auth.uid(), v_actor_name, null, null, v_summary, v_reason,
       jsonb_build_object('block_id', v_row.id,
                          'block_date', v_row.block_date,
                          'hour', v_row.hour,
                          'reason', v_row.reason));
  exception when others then
    raise warning 'admin_activity_logs(blocked_slots) 기록 실패: %', sqlerrm;
  end;
  return null;
end;
$$;

drop trigger if exists blocked_slots_activity_log on public.blocked_slots;
create trigger blocked_slots_activity_log
  after insert or delete on public.blocked_slots
  for each row execute function public.log_block_activity();

revoke all on function public.log_profile_activity()     from public, anon, authenticated;
revoke all on function public.log_reservation_activity() from public, anon, authenticated;
revoke all on function public.log_block_activity()       from public, anon, authenticated;

-- 16-5) 종일 차단으로 정리할 때 시간별 차단 삭제는 기록에서 뺍니다 --------------
create or replace function public.admin_set_block_slot(
  p_date    date,
  p_hour    integer default null,
  p_blocked boolean default true,
  p_reason  text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception '관리자만 사용할 수 있습니다.';
  end if;

  if p_date is null then
    return jsonb_build_object('ok', false, 'code', 'date', 'message', '날짜를 골라 주세요.');
  end if;

  if p_hour is not null and (p_hour < 0 or p_hour > 23) then
    return jsonb_build_object('ok', false, 'code', 'time', 'message', '시간이 올바르지 않습니다.');
  end if;

  if coalesce(p_blocked, true) then
    if p_hour is null then
      -- 종일 차단으로 합치면서 지우는 시간별 차단은 '해제' 기록을 남기지 않습니다.
      perform set_config('dorip.suppress_block_log', 'on', true);
      delete from public.blocked_slots b
       where b.block_date = p_date and b.hour is not null;
      perform set_config('dorip.suppress_block_log', 'off', true);
    end if;

    insert into public.blocked_slots (block_date, hour, reason)
    values (p_date, p_hour, nullif(btrim(coalesce(p_reason, '')), ''))
    on conflict (block_date, (coalesce(hour, -1))) do update
      set reason = coalesce(excluded.reason, public.blocked_slots.reason);

    return jsonb_build_object('ok', true, 'message', '예약을 차단했습니다.');
  end if;

  delete from public.blocked_slots b
   where b.block_date = p_date
     and b.hour is not distinct from p_hour;

  return jsonb_build_object('ok', true, 'message', '차단을 해제했습니다.');
end;
$$;

-- 16-6) 관리자 조회 함수 -------------------------------------------------------
create or replace function public.admin_list_activity_logs(
  p_category text    default null,
  p_limit    integer default 60,
  p_offset   integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_limit  integer := least(greatest(coalesce(p_limit, 60), 1), 200);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_total  integer;
  v_items  jsonb;
begin
  if not public.is_admin() then
    raise exception '관리자만 사용할 수 있습니다.';
  end if;

  select count(*)::integer
    into v_total
    from public.admin_activity_logs l
   where p_category is null or l.category = p_category;

  select coalesce(jsonb_agg(t.obj order by t.created_at desc, t.id), '[]'::jsonb)
    into v_items
    from (
      select l.created_at,
             l.id,
             jsonb_build_object(
               'id',             l.id,
               'created_at',     l.created_at,
               'category',       l.category,
               'event_type',     l.event_type,
               'actor_id',       l.actor_id,
               'actor_name',     l.actor_name,
               'target_user_id', l.target_user_id,
               'target_name',    l.target_name,
               'summary',        l.summary,
               'detail',         l.detail,
               'metadata',       l.metadata
             ) as obj
        from public.admin_activity_logs l
       where p_category is null or l.category = p_category
       order by l.created_at desc, l.id
       limit v_limit offset v_offset
    ) t;

  return jsonb_build_object(
    'ok',       true,
    'total',    v_total,
    'limit',    v_limit,
    'offset',   v_offset,
    'has_more', (v_offset + jsonb_array_length(v_items) < v_total),
    'items',    v_items
  );
end;
$$;

revoke all on function public.admin_list_activity_logs(text, integer, integer) from public, anon;
grant execute on function public.admin_list_activity_logs(text, integer, integer) to authenticated;

-- 16-7) 기존 이력 백필 ---------------------------------------------------------
--   이미 쌓여 있던 가입·예약·취소·출석·차단 내역을 예전 시각으로 옮겨 담습니다.
--   metadata.backfill = true / metadata.ref 로 한 번만 들어가게 합니다(여러 번 실행해도 안전).

-- (1) 회원가입
with src as (
  select p.id,
         p.created_at,
         coalesce(nullif(p.name, ''), split_part(coalesce(p.email, ''), '@', 1), '회원') as nm,
         p.email,
         p.approved,
         p.role
    from public.profiles p
)
insert into public.admin_activity_logs
  (created_at, category, event_type, actor_id, actor_name,
   target_user_id, target_name, summary, detail, metadata)
select s.created_at, 'member', 'signup', s.id, s.nm, s.id, s.nm,
       format('%s님이 회원가입을 신청했습니다.', s.nm),
       nullif(s.email, ''),
       jsonb_build_object('backfill', true, 'ref', 'profile_signup:' || s.id::text)
  from src s
 where not exists (
   select 1 from public.admin_activity_logs l
    where l.metadata ->> 'backfill' = 'true'
      and l.metadata ->> 'ref' = 'profile_signup:' || s.id::text
 );

-- (2) 승인 (승인 시각 칸이 없어 마지막 수정 시각을 씁니다)
with src as (
  select p.id,
         coalesce(nullif(p.name, ''), split_part(coalesce(p.email, ''), '@', 1), '회원') as nm,
         p.created_at,
         p.updated_at
    from public.profiles p
   where p.approved
     and p.updated_at > p.created_at + interval '2 seconds'
)
insert into public.admin_activity_logs
  (created_at, category, event_type, actor_id, actor_name,
   target_user_id, target_name, summary, detail, metadata)
select s.updated_at, 'member', 'member_approved', null, '시스템', s.id, s.nm,
       format('%s님이 승인되었습니다. (처리: 이전 기록)', s.nm),
       '이전 기록에서 옮겨 담았습니다.',
       jsonb_build_object('backfill', true, 'ref', 'profile_approved:' || s.id::text)
  from src s
 where not exists (
   select 1 from public.admin_activity_logs l
    where l.metadata ->> 'backfill' = 'true'
      and l.metadata ->> 'ref' = 'profile_approved:' || s.id::text
 );

-- (3) 예약 등록 (본인 / 관리자 대리)
with src as (
  select r.id,
         r.created_at,
         r.created_by,
         r.user_id,
         coalesce(public.activity_member_name(r.user_id), '회원')  as nm_target,
         public.activity_member_name(r.created_by)                 as nm_actor,
         public.activity_slot_when(r.slot_date, r.start_hour)      as when_txt,
         public.activity_program_label(r.program_type)             as prog,
         r.slot_date, r.start_hour, r.duration_hours, r.program_type, r.status
    from public.reservations r
)
insert into public.admin_activity_logs
  (created_at, category, event_type, actor_id, actor_name,
   target_user_id, target_name, summary, detail, metadata)
select s.created_at, 'reservation',
       case when s.created_by is not null and s.created_by <> s.user_id
            then 'reservation_proxy_created' else 'reservation_created' end,
       s.created_by,
       coalesce(s.nm_actor, '시스템'),
       s.user_id, s.nm_target,
       case
         when s.created_by is not null and s.created_by <> s.user_id
           then format('%s님이 %s님 %s (%s) 예약을 대리 등록했습니다.',
                       coalesce(s.nm_actor, '시스템'), s.nm_target, s.when_txt, s.prog)
         when s.created_by is null
           then format('%s님 %s (%s) 예약이 등록되었습니다.', s.nm_target, s.when_txt, s.prog)
         else format('%s님이 %s (%s) 예약을 등록했습니다.', s.nm_target, s.when_txt, s.prog)
       end,
       s.prog,
       jsonb_build_object('backfill', true, 'ref', 'reservation:' || s.id::text,
                          'reservation_id', s.id, 'slot_date', s.slot_date,
                          'start_hour', s.start_hour, 'duration_hours', s.duration_hours,
                          'program_type', s.program_type, 'status', s.status)
  from src s
 where not exists (
   select 1 from public.admin_activity_logs l
    where l.metadata ->> 'backfill' = 'true'
      and l.metadata ->> 'ref' = 'reservation:' || s.id::text
 );

-- (4) 예약 취소
with src as (
  select r.id,
         coalesce(r.canceled_at, r.updated_at)                     as stamp,
         r.user_id,
         coalesce(public.activity_member_name(r.user_id), '회원')  as nm_target,
         public.activity_slot_when(r.slot_date, r.start_hour)      as when_txt,
         public.activity_program_label(r.program_type)             as prog,
         r.slot_date, r.start_hour, r.duration_hours, r.program_type
    from public.reservations r
   where r.status = 'canceled'
)
insert into public.admin_activity_logs
  (created_at, category, event_type, actor_id, actor_name,
   target_user_id, target_name, summary, detail, metadata)
select s.stamp, 'reservation', 'reservation_canceled', null, '시스템', s.user_id, s.nm_target,
       format('%s님 %s 예약이 취소되었습니다. (이전 기록)', s.nm_target, s.when_txt),
       s.prog,
       jsonb_build_object('backfill', true, 'ref', 'reservation_canceled:' || s.id::text,
                          'reservation_id', s.id, 'slot_date', s.slot_date,
                          'start_hour', s.start_hour, 'duration_hours', s.duration_hours,
                          'program_type', s.program_type, 'status', 'canceled')
  from src s
 where not exists (
   select 1 from public.admin_activity_logs l
    where l.metadata ->> 'backfill' = 'true'
      and l.metadata ->> 'ref' = 'reservation_canceled:' || s.id::text
 );

-- (5) 출석 · 노쇼
with src as (
  select r.id,
         r.updated_at                                              as stamp,
         r.user_id,
         r.status,
         coalesce(public.activity_member_name(r.user_id), '회원')  as nm_target,
         public.activity_slot_when(r.slot_date, r.start_hour)      as when_txt,
         public.activity_program_label(r.program_type)             as prog,
         r.slot_date, r.start_hour, r.duration_hours, r.program_type
    from public.reservations r
   where r.status in ('attended', 'noshow')
     and r.updated_at > r.created_at + interval '2 seconds'
)
insert into public.admin_activity_logs
  (created_at, category, event_type, actor_id, actor_name,
   target_user_id, target_name, summary, detail, metadata)
select s.stamp, 'reservation', 'reservation_status', null, '시스템', s.user_id, s.nm_target,
       format('%s님 %s 예약이 %s 처리되었습니다. (이전 기록)', s.nm_target, s.when_txt,
              case s.status when 'attended' then '출석' else '노쇼' end),
       s.prog,
       jsonb_build_object('backfill', true, 'ref', 'reservation_status:' || s.id::text,
                          'reservation_id', s.id, 'slot_date', s.slot_date,
                          'start_hour', s.start_hour, 'duration_hours', s.duration_hours,
                          'program_type', s.program_type, 'status', s.status)
  from src s
 where not exists (
   select 1 from public.admin_activity_logs l
    where l.metadata ->> 'backfill' = 'true'
      and l.metadata ->> 'ref' = 'reservation_status:' || s.id::text
 );

-- (6) 예약 차단
with src as (
  select b.id,
         b.created_at,
         b.block_date,
         b.hour,
         nullif(btrim(coalesce(b.reason, '')), '') as reason,
         public.activity_block_when(b.block_date, b.hour) as when_txt
    from public.blocked_slots b
)
insert into public.admin_activity_logs
  (created_at, category, event_type, actor_id, actor_name,
   target_user_id, target_name, summary, detail, metadata)
select s.created_at, 'block', 'slot_blocked', null, '시스템', null, null,
       format('관리자가 %s 예약을 차단했습니다.', s.when_txt)
         || case when s.reason is null then '' else format(' (사유: %s)', s.reason) end,
       s.reason,
       jsonb_build_object('backfill', true, 'ref', 'block:' || s.id::text,
                          'block_id', s.id, 'block_date', s.block_date, 'hour', s.hour,
                          'reason', s.reason)
  from src s
 where not exists (
   select 1 from public.admin_activity_logs l
    where l.metadata ->> 'backfill' = 'true'
      and l.metadata ->> 'ref' = 'block:' || s.id::text
 );

-- 16-8) 앱이 새 함수를 바로 볼 수 있게 스키마 캐시를 새로 읽게 합니다.
notify pgrst, 'reload schema';

-- 확인용
-- select created_at, category, event_type, actor_name, target_name, summary
--   from public.admin_activity_logs order by created_at desc limit 30;
-- select public.admin_list_activity_logs(null, 5, 0);
