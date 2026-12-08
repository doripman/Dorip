-- =============================================================================
--  도립 훈련소 — 웹앱 화면 회차 표시(session_index) 계산 통일
--  2026-12-08 · supabase-setup.sql 10-1·11-1번 섹션과 같은 내용(차이분만).
--  대상: Supabase 프로젝트 yarieqkukjtxmhxemkjx
--  여러 번 실행해도 안전합니다. (함수 정의만 교체)
--
--  무엇이 바뀌나
--    회원 화면 '내 예약' 카드와 관리자 '하루 화면'의 회차(session_index)를
--    구글 캘린더 일정 제목과 같은 식으로 계산합니다.
--
--      초기 회차 = greatest(0, passes.used_sessions
--                            - 같은 수강권에서 status in ('attended','noshow') 인 예약 수)
--      회차      = 초기 회차
--                + 같은 수강권에서 status <> 'canceled' 이고
--                  (slot_date, start_hour) <= (이 예약) 인 행 수
--
--    passes.used_sessions 에는 웹앱 도입 전에 수기로 차감한 회차와 웹앱에서
--    출석·노쇼로 차감된 회차가 함께 들어 있습니다. 그중 웹앱 건을 빼고 다시
--    세어 더하므로, 예약이 attended 로 바뀌어도 회차 숫자가 흔들리지 않고
--    과거 완료 건과 현재 booked 건이 모두 이어서 표시됩니다.
--
--    예) 이은택 used 9 + booked 1 → 10/10, 전민규 used 1 + booked 1 → 2/10,
--        이연주 used 2 + booked 1 → 3/5
-- =============================================================================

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
        'role', p.role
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
                   'can_cancel', (r.status = 'booked'
                                  and public.slot_start_at(r.slot_date, r.start_hour) - interval '2 hours' > now()),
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

  if v_version is null then
    return jsonb_build_object('ok', true, 'date', p_date, 'weekday', v_weekday, 'version', null, 'slots', '[]'::jsonb);
  end if;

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
      select jsonb_agg(t.slot_json order by t.start_hour)
        from (
          select s.start_hour,
                 jsonb_build_object(
                   'start_hour', s.start_hour,
                   'slot_kind', s.slot_kind,
                   'label', k.label_ko,
                   'capacity', k.capacity,
                   'load', public.slot_load(p_date, s.start_hour, s.slot_kind),
                   'past', (public.slot_start_at(p_date, s.start_hour) <= now()),
                   'blocked', exists (
                     select 1 from public.blocked_slots b
                      where b.block_date = p_date
                        and (b.hour is null or b.hour = s.start_hour)
                   ),
                   'blocked_reason', (
                     select b.reason from public.blocked_slots b
                      where b.block_date = p_date
                        and (b.hour is null or b.hour = s.start_hour)
                      order by b.hour nulls first
                      limit 1
                   ),
                   'reservations', coalesce((
                     select jsonb_agg(jsonb_build_object(
                              'id', r.id,
                              'user_id', r.user_id,
                              'name', coalesce(nullif(p.name, ''), split_part(coalesce(p.email, ''), '@', 1), '회원'),
                              'email', p.email,
                              'phone', null,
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
                        and r.slot_kind = s.slot_kind
                        and r.status in ('booked', 'attended', 'noshow')
                        and s.start_hour >= r.start_hour
                        and s.start_hour < r.start_hour + r.duration_hours
                     ), '[]'::jsonb)
                 ) as slot_json
            from public.schedule_slots s
            join public.slot_kinds k on k.kind = s.slot_kind
           where s.version_id = v_version and s.weekday = v_weekday
        ) t
    ), '[]'::jsonb)
  ) into v_out;

  return v_out;
end;
$$;
