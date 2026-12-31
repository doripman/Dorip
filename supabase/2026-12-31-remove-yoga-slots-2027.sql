-- =============================================================================
--  도립 물구나무 훈련소 — 도립 요가(수업 종류 yoga) 예약 차단 (2026-12-31)
--  대표님 지시: "도립요가는 아예 막아둬 없앨거야"
--  적용: Supabase Dashboard → SQL Editor → 이 파일 전체 실행 (여러 번 실행해도 안전)
--
--  들어 있는 것
--    1. 2027년 1월~ 시간표(schedule_versions.effective_from >= 2027-01-01)의
--       도립 요가 슬롯(slot_kind = 'yoga')을 모두 삭제
--       → 2027-01-01 버전의 화 09:00 · 수 09:00 요가 두 칸
--    2. 오늘(2026-12-31 목)에 남아 있던 도립 요가 슬롯을 삭제
--       (2026년 12월 시간표의 목 21:00 요가 — 미래 예약 0건 확인 후 처리)
--
--  손대지 않는 것
--    · 지난 날짜의 12월 시간표 요가 칸(월 19·화 21·수 19·금 19시)은 기록으로 그대로 둡니다.
--      (12월 버전은 2027-01-01부터 쓰이지 않으므로 예약에 전혀 쓰이지 않습니다)
--    · slot_kinds · program_settings · 지난 예약(reservations) · 수강권(passes)의 yoga 값
--    · 홈페이지 소개·요금표·시간표 이미지 — 별도 지시 시 처리
--
--  왜 이것만으로 예약이 막히는가
--    · 회원·관리자 대리 예약 모두 book_slot() 을 쓰는데, 이 함수는
--      schedule_slots 에 같은 버전·요일·시작 시각·slot_kind 칸이 있는지 확인한 뒤에만 예약합니다
--      (없으면 code 'slot', '그 시간에는 예약할 수 없습니다.').
--    · 예약 화면(get_booking_schedule)도 schedule_slots 를 그대로 읽으므로 요가 칸이 사라집니다.
--    · 관리자 1:1 예약(admin_book_private)은 private 전용이라 영향 없습니다.
--    · slot_booking_cutoff_at() 은 각 요일 min(start_hour) 를 보므로,
--      화·수 09:00 요가 칸이 빠지면 화·수 첫 수업이 자동으로 10:00 → 전날 22:00 마감이 됩니다.
--      (함수 본문은 바꾸지 않습니다)
--
--  확인용
--    select v.id, v.effective_from, v.label, count(*) filter (where s.slot_kind = 'yoga') as yoga,
--           count(*) as total
--      from public.schedule_versions v left join public.schedule_slots s on s.version_id = v.id
--     group by 1,2,3 order by 1;
--    -- 2027년 1월~ 버전: yoga 0 / 40 → 38칸, 2026년 12월 버전: yoga 5 → 4 / 43 → 42칸
--    select public.slot_booking_cutoff_at(date '2027-01-05', 10);  -- 2027-01-04 22:00 KST (화)
--    select public.slot_booking_cutoff_at(date '2027-01-06', 10);  -- 2027-01-05 22:00 KST (수)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1) 2027년 1월~ 시간표의 도립 요가 슬롯 + 오늘(2026-12-31) 남은 도립 요가 슬롯 삭제
-- -----------------------------------------------------------------------------
delete from public.schedule_slots s
 using public.schedule_versions v
 where s.version_id = v.id
   and s.slot_kind = 'yoga'
   and (
     v.effective_from >= date '2027-01-01'
     or (v.id = public.schedule_version_for(date '2026-12-31')
         and s.weekday = extract(dow from date '2026-12-31')::smallint)
   );

-- 앱이 바뀐 시간표를 바로 볼 수 있게 스키마 캐시를 새로 읽게 합니다.
notify pgrst, 'reload schema';
