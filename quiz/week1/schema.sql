-- =============================================================================
-- 도립 해부학 퀴즈 1~4주차 — 전용 계정·기기 간 진도 동기화 스키마
-- 파일: Dorip/quiz/week1/schema.sql
-- Supabase 프로젝트: Dorip (yarieqkukjtxmhxemkjx)
-- 실행 방법: Supabase 대시보드 → SQL Editor → 이 파일 전체를 붙여넣고 Run (재실행 안전)
-- -----------------------------------------------------------------------------
-- · 예약 사이트의 profiles · auth.users 와 완전히 분리된 퀴즈 전용 계정입니다.
-- · 계정·세션 테이블은 anon/authenticated 직접 접근을 전면 차단하고,
--   모든 읽기·쓰기는 SECURITY DEFINER RPC 로만 합니다.
-- · 진도 테이블(anatomy_quiz_progress)은 기존 1주차 스키마와 호환되며
--   account_id 컬럼을 더해 계정별로 1~4주차 진도를 함께 저장합니다.
-- · 운영자 조회(admin_list_anatomy_quiz_accounts)는 public.is_admin() (도립 웹앱 관리자)만 가능합니다.
-- · 아래 quiz_key 는 anatomy-week1 ~ anatomy-week4 를 씁니다.
--   (예전 1주차 키 'week1' 로 쌓인 기록은 이 스크립트가 anatomy-week1 으로 옮깁니다.)
-- · 기존 submit_anatomy_quiz_progress / admin_list_anatomy_quiz_progress 는
--   하위 호환용으로 그대로 남겨 둡니다.
-- =============================================================================

create extension if not exists pgcrypto;

-- ─────────────────────────────────────────────────────────────────────────────
-- 1) 계정
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists public.anatomy_quiz_accounts (
  id            uuid        primary key default gen_random_uuid(),
  login_id      text        not null,
  display_name  text        not null,
  password_hash text        not null,
  created_at    timestamptz not null default now(),
  last_login_at timestamptz not null default now()
);

comment on table public.anatomy_quiz_accounts is '도립 해부학 퀴즈 1~4주차 전용 계정 (예약 사이트 profiles·auth.users와 분리)';

create unique index if not exists anatomy_quiz_accounts_login_id_lower_uidx
  on public.anatomy_quiz_accounts (lower(login_id));

-- ─────────────────────────────────────────────────────────────────────────────
-- 2) 로그인 세션 (90일)
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists public.anatomy_quiz_sessions (
  token      text        primary key,
  account_id uuid        not null references public.anatomy_quiz_accounts(id) on delete cascade,
  expires_at timestamptz not null default (now() + interval '90 days'),
  created_at timestamptz not null default now()
);

comment on table public.anatomy_quiz_sessions is '도립 해부학 퀴즈 로그인 세션 — 토큰은 24바이트 난수 hex, 90일 유효';

create index if not exists anatomy_quiz_sessions_account_idx
  on public.anatomy_quiz_sessions (account_id);

-- ─────────────────────────────────────────────────────────────────────────────
-- 3) 일차별 진도 (기존 구조 호환 + account_id)
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists public.anatomy_quiz_progress (
  quiz_key     text        not null default 'anatomy-week1',
  student_id   text        not null,
  account_id   uuid        references public.anatomy_quiz_accounts(id) on delete cascade,
  student_name text        not null,
  day          int         not null check (day between 1 and 7),
  score        int         not null check (score between 0 and 20),
  best_score   int         not null check (best_score between 0 and 20),
  done         boolean     not null default false,
  updated_at   timestamptz not null default now(),
  primary key (quiz_key, student_id, day)
);

-- 기존 1주차 때 만들어진 테이블에도 account_id 를 더한다 (재실행 안전)
alter table public.anatomy_quiz_progress
  add column if not exists account_id uuid references public.anatomy_quiz_accounts(id) on delete cascade;

alter table public.anatomy_quiz_progress alter column done set default false;
alter table public.anatomy_quiz_progress alter column quiz_key set default 'anatomy-week1';

create index if not exists anatomy_quiz_progress_account_idx
  on public.anatomy_quiz_progress (account_id);

comment on table public.anatomy_quiz_progress is '도립 해부학 퀴즈 1~4주차 수강생 일차별 진도·점수 (계정 기반이면 account_id = student_id)';

-- 예전 1주차 키('week1')로 쌓인 기록을 'anatomy-week1' 으로 옮긴다 (충돌 시 점수·완료 합치기)
do $$
declare
  r record;
begin
  for r in select * from public.anatomy_quiz_progress where quiz_key = 'week1' loop
    insert into public.anatomy_quiz_progress as t
      (quiz_key, student_id, account_id, student_name, day, score, best_score, done, updated_at)
    values
      ('anatomy-week1', r.student_id, r.account_id, r.student_name, r.day, r.score, r.best_score, r.done, r.updated_at)
    on conflict (quiz_key, student_id, day) do update
      set student_name = excluded.student_name,
          account_id   = coalesce(t.account_id, excluded.account_id),
          best_score   = greatest(t.best_score, excluded.best_score),
          done         = (t.done or excluded.done),
          updated_at   = greatest(t.updated_at, excluded.updated_at);
    delete from public.anatomy_quiz_progress
      where quiz_key = 'week1' and student_id = r.student_id and day = r.day;
  end loop;
end $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4) RLS · 직접 접근 차단 (모든 조작은 아래 SECURITY DEFINER RPC 로만)
-- ─────────────────────────────────────────────────────────────────────────────
alter table public.anatomy_quiz_accounts enable row level security;
alter table public.anatomy_quiz_sessions enable row level security;
alter table public.anatomy_quiz_progress enable row level security;

revoke all on public.anatomy_quiz_accounts from anon, authenticated;
revoke all on public.anatomy_quiz_sessions from anon, authenticated;

-- 진도 테이블은 예전과 같이 authenticated(관리자) SELECT 만 허용
revoke all on public.anatomy_quiz_progress from anon, authenticated;
grant select on public.anatomy_quiz_progress to authenticated;

drop policy if exists "anatomy_quiz_progress_select_admin" on public.anatomy_quiz_progress;
create policy "anatomy_quiz_progress_select_admin"
  on public.anatomy_quiz_progress for select
  to authenticated
  using (public.is_admin());

-- ─────────────────────────────────────────────────────────────────────────────
-- 5) 회원가입 — 이메일 인증 없이 아이디·이름·비밀번호만으로 바로 가입 + 90일 세션 발급
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.quiz_register(
  p_login_id     text,
  p_display_name text,
  p_password     text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_login text := trim(coalesce(p_login_id, ''));
  v_name  text := regexp_replace(trim(coalesce(p_display_name, '')), '\s+', ' ', 'g');
  v_pw    text := coalesce(p_password, '');
  v_id    uuid;
  v_token text;
begin
  if length(v_login) < 3 or length(v_login) > 30 or v_login !~ '^[A-Za-z0-9._-]+$' then
    raise exception '아이디는 영문, 숫자, 점(.), 밑줄(_), 하이픈(-)만 써서 3~30자로 정해 주세요.';
  end if;
  if length(v_name) < 1 or length(v_name) > 30 then
    raise exception '이름은 1~30자로 적어 주세요.';
  end if;
  if length(v_pw) < 4 then
    raise exception '비밀번호는 4자 이상으로 정해 주세요.';
  end if;
  if length(v_pw) > 200 then
    raise exception '비밀번호가 너무 깁니다.';
  end if;

  if exists (select 1 from public.anatomy_quiz_accounts where lower(login_id) = lower(v_login)) then
    raise exception '이미 사용 중인 아이디입니다.' using errcode = '23505';
  end if;

  begin
    insert into public.anatomy_quiz_accounts (login_id, display_name, password_hash)
    values (v_login, v_name, crypt(v_pw, gen_salt('bf')))
    returning id into v_id;
  exception when unique_violation then
    raise exception '이미 사용 중인 아이디입니다.' using errcode = '23505';
  end;

  v_token := encode(gen_random_bytes(24), 'hex');
  insert into public.anatomy_quiz_sessions (token, account_id)
  values (v_token, v_id);

  return jsonb_build_object(
    'ok', true,
    'token', v_token,
    'account_id', v_id,
    'login_id', v_login,
    'display_name', v_name,
    'progress', '[]'::jsonb
  );
end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 6) 로그인 — 90일 세션 발급 + 1~4주차 전체 진도 반환
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.quiz_login(
  p_login_id text,
  p_password text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_login    text := trim(coalesce(p_login_id, ''));
  v_pw       text := coalesce(p_password, '');
  v_acc      public.anatomy_quiz_accounts%rowtype;
  v_token    text;
  v_progress jsonb;
begin
  if v_login = '' or v_pw = '' then
    raise exception '아이디와 비밀번호를 모두 입력해 주세요.';
  end if;

  select * into v_acc
  from public.anatomy_quiz_accounts
  where lower(login_id) = lower(v_login)
  limit 1;

  if v_acc.id is null or v_acc.password_hash <> crypt(v_pw, v_acc.password_hash) then
    raise exception '아이디 또는 비밀번호가 올바르지 않습니다.' using errcode = '28P01';
  end if;

  update public.anatomy_quiz_accounts set last_login_at = now() where id = v_acc.id;

  v_token := encode(gen_random_bytes(24), 'hex');
  insert into public.anatomy_quiz_sessions (token, account_id)
  values (v_token, v_acc.id);

  select coalesce(jsonb_agg(jsonb_build_object(
      'quiz_key', p.quiz_key,
      'day', p.day,
      'score', p.score,
      'best_score', p.best_score,
      'done', p.done,
      'updated_at', p.updated_at
    ) order by p.quiz_key, p.day), '[]'::jsonb)
  into v_progress
  from public.anatomy_quiz_progress p
  where p.account_id = v_acc.id;

  return jsonb_build_object(
    'ok', true,
    'token', v_token,
    'account_id', v_acc.id,
    'login_id', v_acc.login_id,
    'display_name', v_acc.display_name,
    'progress', v_progress
  );
end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 7) 세션 확인 — 페이지를 열 때마다 토큰으로 계정·진도 복원
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.quiz_me(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_tok      text := trim(coalesce(p_token, ''));
  v_acc      public.anatomy_quiz_accounts%rowtype;
  v_progress jsonb;
begin
  if v_tok = '' then
    return jsonb_build_object('ok', false);
  end if;

  select a.* into v_acc
  from public.anatomy_quiz_sessions s
  join public.anatomy_quiz_accounts a on a.id = s.account_id
  where s.token = v_tok and s.expires_at > now()
  limit 1;

  if v_acc.id is null then
    return jsonb_build_object('ok', false);
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
      'quiz_key', p.quiz_key,
      'day', p.day,
      'score', p.score,
      'best_score', p.best_score,
      'done', p.done,
      'updated_at', p.updated_at
    ) order by p.quiz_key, p.day), '[]'::jsonb)
  into v_progress
  from public.anatomy_quiz_progress p
  where p.account_id = v_acc.id;

  return jsonb_build_object(
    'ok', true,
    'account_id', v_acc.id,
    'login_id', v_acc.login_id,
    'display_name', v_acc.display_name,
    'progress', v_progress
  );
end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 8) 로그아웃 — 세션 삭제 (+ 만료 세션 정리)
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.quiz_logout(p_token text)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  if p_token is null or trim(p_token) = '' then
    return;
  end if;
  delete from public.anatomy_quiz_sessions where token = trim(p_token);
  delete from public.anatomy_quiz_sessions where expires_at < now();
end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 9) 진도 저장 — 세션의 계정으로 upsert (best_score 는 더 높은 값, done 은 OR 보존)
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.quiz_save_progress(
  p_token      text,
  p_quiz_key   text,
  p_day        int,
  p_score      int,
  p_best_score int,
  p_done       boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_tok      text := trim(coalesce(p_token, ''));
  v_key      text := trim(coalesce(p_quiz_key, ''));
  v_acc      public.anatomy_quiz_accounts%rowtype;
  v_score    int  := least(greatest(coalesce(p_score, 0), 0), 20);
  v_best     int;
  v_new_best int;
  v_new_done boolean;
begin
  if v_key = 'week1' then
    v_key := 'anatomy-week1';
  end if;
  if v_key not in ('anatomy-week1', 'anatomy-week2', 'anatomy-week3', 'anatomy-week4') then
    raise exception 'invalid quiz_key';
  end if;
  if p_day is null or p_day < 1 or p_day > 7 then
    raise exception 'invalid day';
  end if;

  v_best := greatest(least(coalesce(p_best_score, 0), 20), v_score, 0);

  select a.* into v_acc
  from public.anatomy_quiz_sessions s
  join public.anatomy_quiz_accounts a on a.id = s.account_id
  where s.token = v_tok and s.expires_at > now()
  limit 1;

  if v_acc.id is null then
    return jsonb_build_object('ok', false, 'error', 'invalid_session');
  end if;

  insert into public.anatomy_quiz_progress as t
    (quiz_key, student_id, account_id, student_name, day, score, best_score, done, updated_at)
  values
    (v_key, v_acc.id::text, v_acc.id, v_acc.display_name, p_day, v_score, v_best, coalesce(p_done, false), now())
  on conflict (quiz_key, student_id, day) do update
    set account_id   = excluded.account_id,
        student_name = excluded.student_name,
        score        = excluded.score,
        best_score   = greatest(t.best_score, excluded.best_score),
        done         = (t.done or excluded.done),
        updated_at   = now()
  returning t.best_score, t.done into v_new_best, v_new_done;

  return jsonb_build_object(
    'ok', true,
    'quiz_key', v_key,
    'day', p_day,
    'score', v_score,
    'best_score', v_new_best,
    'done', v_new_done,
    'updated_at', now()
  );
end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 10) 운영자 수강생 현황 — 가입자 전체(아직 1일차도 안 푼 가입자 포함) + 진도
--     p_quiz_key 가 null 이면 1~4주차 전체 진도를 함께 돌려준다.
--     관리자(public.is_admin())가 아니면 403(42501) 오류.
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public.admin_list_anatomy_quiz_accounts(p_quiz_key text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, extensions
as $$
declare
  v_key text := nullif(trim(coalesce(p_quiz_key, '')), '');
  v_out jsonb;
begin
  if not public.is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;

  if v_key = 'week1' then
    v_key := 'anatomy-week1';
  end if;

  select jsonb_build_object(
      'ok', true,
      'quiz_key', v_key,
      'total', count(*),
      'accounts', coalesce(jsonb_agg(jsonb_build_object(
          'account_id', x.id,
          'login_id', x.login_id,
          'display_name', x.display_name,
          'created_at', x.created_at,
          'last_login_at', x.last_login_at,
          'progress', x.progress
        ) order by x.created_at desc), '[]'::jsonb)
    )
  into v_out
  from (
    select a.id, a.login_id, a.display_name, a.created_at, a.last_login_at,
      coalesce((
        select jsonb_agg(jsonb_build_object(
            'quiz_key', p.quiz_key,
            'day', p.day,
            'score', p.score,
            'best_score', p.best_score,
            'done', p.done,
            'updated_at', p.updated_at
          ) order by p.quiz_key, p.day)
        from public.anatomy_quiz_progress p
        where p.account_id = a.id
          and (v_key is null or p.quiz_key = v_key)
      ), '[]'::jsonb) as progress
    from public.anatomy_quiz_accounts a
  ) x;

  return v_out;
end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 11) 하위 호환 — 예전 익명(이름만 등록) 제출 RPC 와 운영자 진도 조회 RPC
--     (새 화면은 위 계정 RPC 만 쓰지만, 예전 기록·호출이 에러 없이 이어지도록 남겨 둔다)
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
  v_key  text    := coalesce(nullif(trim(p_quiz_key), ''), 'anatomy-week1');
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

create or replace function public.admin_list_anatomy_quiz_progress(p_quiz_key text default 'anatomy-week1')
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
    where p.quiz_key = coalesce(nullif(trim(p_quiz_key), ''), 'anatomy-week1')
    order by p.student_name asc, p.day asc;
end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 12) 실행 권한
-- ─────────────────────────────────────────────────────────────────────────────
revoke all on function public.quiz_register(text, text, text) from public;
grant execute on function public.quiz_register(text, text, text) to anon, authenticated;

revoke all on function public.quiz_login(text, text) from public;
grant execute on function public.quiz_login(text, text) to anon, authenticated;

revoke all on function public.quiz_me(text) from public;
grant execute on function public.quiz_me(text) to anon, authenticated;

revoke all on function public.quiz_logout(text) from public;
grant execute on function public.quiz_logout(text) to anon, authenticated;

revoke all on function public.quiz_save_progress(text, text, int, int, int, boolean) from public;
grant execute on function public.quiz_save_progress(text, text, int, int, int, boolean) to anon, authenticated;

revoke all on function public.admin_list_anatomy_quiz_accounts(text) from public;
grant execute on function public.admin_list_anatomy_quiz_accounts(text) to authenticated;

revoke all on function public.submit_anatomy_quiz_progress(text, text, text, int, int, int, boolean) from public;
grant execute on function public.submit_anatomy_quiz_progress(text, text, text, int, int, int, boolean) to anon, authenticated;

revoke all on function public.admin_list_anatomy_quiz_progress(text) from public;
grant execute on function public.admin_list_anatomy_quiz_progress(text) to authenticated;
