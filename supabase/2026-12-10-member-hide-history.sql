-- =============================================================================
--  도립 물구나무 훈련소 — 회원 훈련 기록 접기 · 5개씩 페이지 · 기록 삭제 (2026-12-10)
--  적용: Supabase Dashboard → SQL Editor → 이 파일 전체 실행 (여러 번 실행해도 안전)
--
--  들어 있는 것
--   1. reservations.member_hidden_at timestamptz — 회원이 자기 화면에서 지운 기록 표시
--      · 실제 행은 지우지 않습니다. 관리자 화면(예약 현황)·수강권 회차·활동 로그는 그대로입니다.
--   2. get_my_overview() — member_hidden_at is null 인 기록만 내려줍니다
--      · 회차(session_index)는 숨긴 기록까지 넣어 계산한 뒤 마지막에 거릅니다.
--        그래서 하나를 지워도 남은 기록의 '3회째 · 4회째' 번호가 밀리지 않습니다.
--   3. member_hide_reservation_history(uuid) — 본인 기록만, 다가오는 예약은 빼고 숨김
--   4. 권한 정리 (로그인한 회원만 execute)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1) 회원이 지운 기록 표시
-- -----------------------------------------------------------------------------
alter table public.reservations add column if not exists member_hidden_at timestamptz;

comment on column public.reservations.member_hidden_at is
  '회원이 자기 화면(내 예약 → 훈련 기록)에서 지운 시각. null 이면 그대로 보입니다. 행 자체는 지우지 않습니다.';

-- -----------------------------------------------------------------------------
-- 2) 내 수강권 · 예약 · 훈련 기록 — 지운 기록은 빼고
--    (회차 계산은 전체 기록 기준 그대로 → 남은 기록의 회차 번호가 밀리지 않음)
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
                   --   회원이 지운 기록도 여기서는 그대로 세므로 남은 기록의 회차 번호가 밀리지 않습니다.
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

comment on function public.get_my_overview() is
  '회원 화면용 — 내 수강권·예약·훈련 기록. 회원이 지운 기록(member_hidden_at)은 빼고, 회차 번호는 전체 기록 기준 그대로입니다.';

-- -----------------------------------------------------------------------------
-- 3) 회원이 자기 훈련 기록 지우기 (행은 그대로 두고 화면에서만 숨김)
-- -----------------------------------------------------------------------------
create or replace function public.member_hide_reservation_history(p_reservation_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid   uuid := auth.uid();
  v_row   public.reservations%rowtype;
  v_today date := public.kst_today();
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'code', 'auth', 'message', '로그인이 필요합니다.');
  end if;

  if p_reservation_id is null then
    return jsonb_build_object('ok', false, 'code', 'id', 'message', '지울 기록을 찾을 수 없습니다.');
  end if;

  select * into v_row
    from public.reservations r
   where r.id = p_reservation_id;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found', 'message', '지울 기록을 찾을 수 없습니다.');
  end if;

  -- 본인 기록만
  if v_row.user_id <> v_uid then
    return jsonb_build_object('ok', false, 'code', 'forbidden', 'message', '본인 훈련 기록만 지울 수 있습니다.');
  end if;

  -- 다가오는 예약은 지울 수 없습니다 (예약 취소를 써야 합니다)
  if v_row.status = 'booked' and v_row.slot_date >= v_today then
    return jsonb_build_object('ok', false, 'code', 'upcoming',
                              'message', '다가오는 예약은 지울 수 없습니다. 예약을 취소해 주세요.');
  end if;

  if v_row.member_hidden_at is not null then
    return jsonb_build_object('ok', true, 'id', v_row.id, 'message', '이미 지운 기록입니다.');
  end if;

  update public.reservations
     set member_hidden_at = now(),
         updated_at       = now()
   where id = p_reservation_id
     and user_id = v_uid;

  return jsonb_build_object('ok', true, 'id', p_reservation_id, 'message', '훈련 기록을 삭제했습니다.');
end;
$$;

comment on function public.member_hide_reservation_history(uuid) is
  '회원이 자기 훈련 기록 한 건을 화면에서 지웁니다(member_hidden_at). 본인 기록만, 다가오는 예약은 제외. 수강권 회차·관리자 화면·활동 로그는 그대로입니다.';

-- -----------------------------------------------------------------------------
-- 4) 권한 — 로그인한 회원만
-- -----------------------------------------------------------------------------
revoke all on function public.member_hide_reservation_history(uuid) from public, anon;
grant execute on function public.member_hide_reservation_history(uuid) to authenticated;

notify pgrst, 'reload schema';

-- 확인용
-- select id, slot_date, status, member_hidden_at from public.reservations
--  where member_hidden_at is not null order by member_hidden_at desc limit 10;
