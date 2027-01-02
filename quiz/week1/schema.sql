-- =============================================================================
-- 1주차 용어 챌린지 — 수강생 진도 저장소 (Dorip/quiz/week1/schema.sql)
-- Supabase 프로젝트: Dorip (yarieqkukjtxmhxemkjx)
-- 실행 방법: Supabase 대시보드 → SQL Editor → 이 파일 전체를 붙여넣고 Run
-- -----------------------------------------------------------------------------
-- · 수강생은 로그인하지 않습니다(익명). 쓰기는 SECURITY DEFINER RPC 하나로만 허용합니다.
-- · SELECT 는 public.is_admin() (도립 웹앱과 같은 관리자 판별 함수)만 가능합니다.
-- · 1주차는 1~4일차 10문항, 5~7일차 11문항(총 73문항)이라 점수 범위를 0~20으로 열어 둡니다.
-- · 7일차 완주(done)는 수강생 화면이 계산해 p_done 으로 보냅니다(11문항 모두 맞혀야 완주).
-- =============================================================================

create table if not exists public.anatomy_quiz_progress (
  student_id   text        not null,
  student_name text        not null,
  quiz_key     text        not null default 'week1',
  day          int         not null check (day between 1 and 7),
  score        int         not null check (score between 0 and 20),
  best_score   int         not null check (best_score between 0 and 20),
  done         boolean     not null default true,
  updated_at   timestamptz not null default now(),
  primary key (quiz_key, student_id, day)
);

comment on table public.anatomy_quiz_progress is '1주차 해부학 용어 챌린지 수강생 일차별 진도·점수';

alter table public.anatomy_quiz_progress enable row level security;

-- 직접 쓰기/읽기 권한은 최소화 (관리자 SELECT + RPC 쓰기만)
revoke all on public.anatomy_quiz_progress from anon, authenticated;
grant select on public.anatomy_quiz_progress to authenticated;

drop policy if exists "anatomy_quiz_progress_select_admin" on public.anatomy_quiz_progress;
create policy "anatomy_quiz_progress_select_admin"
  on public.anatomy_quiz_progress for select
  to authenticated
  using (public.is_admin());

-- ─────────────────────────────────────────────────────────────────────────────
-- 1) 수강생 제출용 RPC (anon · authenticated 실행 가능, SELECT 권한 없음)
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.submit_anatomy_quiz_progress(
  p_quiz_key     text,
  p_student_id   text,
  p_student_name text,
  p_day          int,
  p_score        int,
  p_best_score   int,
  p_done         boolean
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_key  text    := coalesce(nullif(trim(p_quiz_key), ''), 'week1');
  v_name text    := left(trim(coalesce(p_student_name, '')), 30);
  v_best int     := greatest(coalesce(p_best_score, 0), coalesce(p_score, 0));
  v_done boolean := coalesce(p_done, false);
begin
  if p_student_id is null or length(trim(p_student_id)) < 8 or length(trim(p_student_id)) > 64 then
    raise exception 'invalid student_id';
  end if;
  if length(v_name) < 1 then
    raise exception 'invalid student_name';
  end if;
  if length(v_key) > 20 then
    raise exception 'invalid quiz_key';
  end if;
  if p_day is null or p_day < 1 or p_day > 7 then
    raise exception 'invalid day';
  end if;
  if p_score is null or p_score < 0 or p_score > 20 or v_best < 0 or v_best > 20 then
    raise exception 'invalid score';
  end if;

  insert into public.anatomy_quiz_progress as t
    (quiz_key, student_id, student_name, day, score, best_score, done, updated_at)
  values
    (v_key, trim(p_student_id), v_name, p_day, p_score,
     v_best, v_done, now())
  on conflict (quiz_key, student_id, day) do update
    set student_name = excluded.student_name,
        score        = excluded.score,
        best_score   = greatest(t.best_score, excluded.best_score),
        done         = (t.done or excluded.done),
        updated_at   = now();
end;
$$;

revoke all on function public.submit_anatomy_quiz_progress(text, text, text, int, int, int, boolean) from public;
grant execute on function public.submit_anatomy_quiz_progress(text, text, text, int, int, int, boolean) to anon, authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2) 운영자 조회용 RPC (관리자만)
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.admin_list_anatomy_quiz_progress(p_quiz_key text default 'week1')
returns table (
  student_id   text,
  student_name text,
  day          int,
  score        int,
  best_score   int,
  done         boolean,
  updated_at   timestamptz
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  return query
    select p.student_id, p.student_name, p.day, p.score, p.best_score, p.done, p.updated_at
    from public.anatomy_quiz_progress p
    where p.quiz_key = coalesce(nullif(trim(p_quiz_key), ''), 'week1')
    order by p.student_name asc, p.day asc;
end;
$$;

revoke all on function public.admin_list_anatomy_quiz_progress(text) from public;
grant execute on function public.admin_list_anatomy_quiz_progress(text) to authenticated;
