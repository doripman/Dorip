-- =============================================================================
--  도립 물구나무 훈련소 — 희망 수업 요일·시간대 설문 (schedule_surveys)
--  적용: Supabase Dashboard → SQL Editor → 이 파일 전체 실행 (여러 번 실행해도 안전)
--
--  들어 있는 것
--   1. public.schedule_surveys 테이블 — 회원 1명당 1행
--      · user_id      회원 계정 (auth.users 와 연결, 회원이 지워지면 함께 삭제)
--      · member_name  응답 당시 회원 이름
--      · slots        선택한 시간대 배열 (예: ["tue-19","tue-20","thu-19","thu-20","sat-10","sat-11"])
--                     요일 mon|tue|wed|thu|fri|sat|sun, 시각 09~22
--      · weekly_freq  '1'(주 1회) | '2'(주 2회) | 'flex'(유동적)
--      · note         기타 요청사항 (없으면 빈 문자열)
--      · updated_at   마지막 수정 시각 (수정할 때 자동 갱신)
--   2. RLS 정책
--      · 본인(user_id = auth.uid()): 조회 · 등록 · 수정
--      · 관리자(public.is_admin()): 전체 조회
--   3. 권한 — 로그인한 회원(authenticated)만 select · insert · update
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1) 테이블
-- -----------------------------------------------------------------------------
create table if not exists public.schedule_surveys (
  user_id     uuid primary key references auth.users(id) on delete cascade,
  member_name text not null,
  slots       jsonb not null default '[]'::jsonb check (jsonb_typeof(slots) = 'array'),
  weekly_freq text not null check (weekly_freq in ('1', '2', 'flex')),
  note        text not null default '',
  updated_at  timestamptz not null default now()
);

comment on table  public.schedule_surveys is '희망 수업 요일·시간대 설문 응답 (회원 1명당 1행)';
comment on column public.schedule_surveys.member_name is '응답 당시 회원 이름';
comment on column public.schedule_surveys.slots is '선택한 시간대 배열 — 요일(mon|tue|wed|thu|fri|sat|sun) + "-" + 시각(09~22), 예: tue-19';
comment on column public.schedule_surveys.weekly_freq is '희망 주 횟수 — 1(주 1회) | 2(주 2회) | flex(유동적)';
comment on column public.schedule_surveys.note is '기타 요청사항 (없으면 빈 문자열)';
comment on column public.schedule_surveys.updated_at is '마지막 수정 시각';

-- -----------------------------------------------------------------------------
-- 2) 수정 시각 자동 갱신 — 기존 touch_updated_at() 함수를 그대로 씁니다
-- -----------------------------------------------------------------------------
drop trigger if exists touch_schedule_surveys_updated_at on public.schedule_surveys;
create trigger touch_schedule_surveys_updated_at
  before update on public.schedule_surveys
  for each row execute function public.touch_updated_at();

-- -----------------------------------------------------------------------------
-- 3) RLS — 본인 것은 조회·등록·수정, 관리자는 전체 조회
--    (관리자 판별은 기존 profiles RLS 와 같은 public.is_admin() 사용)
-- -----------------------------------------------------------------------------
alter table public.schedule_surveys enable row level security;

drop policy if exists "schedule_surveys_select_own" on public.schedule_surveys;
create policy "schedule_surveys_select_own"
  on public.schedule_surveys for select
  to authenticated
  using (user_id = auth.uid());

drop policy if exists "schedule_surveys_insert_own" on public.schedule_surveys;
create policy "schedule_surveys_insert_own"
  on public.schedule_surveys for insert
  to authenticated
  with check (user_id = auth.uid());

drop policy if exists "schedule_surveys_update_own" on public.schedule_surveys;
create policy "schedule_surveys_update_own"
  on public.schedule_surveys for update
  to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists "schedule_surveys_select_admin" on public.schedule_surveys;
create policy "schedule_surveys_select_admin"
  on public.schedule_surveys for select
  to authenticated
  using (public.is_admin());

-- -----------------------------------------------------------------------------
-- 4) 권한 — 로그인한 회원만 (anon 은 RLS·권한 모두 막힘)
-- -----------------------------------------------------------------------------
revoke all on table public.schedule_surveys from public, anon;
grant select, insert, update on table public.schedule_surveys to authenticated;

notify pgrst, 'reload schema';

-- 확인용
-- select user_id, member_name, weekly_freq, slots, note, updated_at from public.schedule_surveys order by updated_at desc;
