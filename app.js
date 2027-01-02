/* ==========================================================================
   도립 물구나무 훈련소 — app.js
   정적 페이지 + Supabase (로그인 · 회원 승인 · 예약 · 수강권 · 가이드북)
   ========================================================================== */
(function () {
  'use strict';

  /* ---------------------------------------------------------------- 설정 */
  const cfg = window.DOLIB_CONFIG || {};
  const studio = cfg.studio || {};
  const links = cfg.links || {};
  const ui = cfg.ui || {};

  const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
  const STATUS_LABEL = {
    booked: '예약됨',
    attended: '출석 완료',
    noshow: '노쇼 차감',
    canceled: '취소됨'
  };
  const STATUS_BADGE = {
    booked: 'is-accent',
    attended: 'is-ok',
    noshow: 'is-warn',
    canceled: ''
  };
  const KIND_PROGRAMS = {
    hb: ['60', '120'],
    yoga: ['yoga'],
    free: ['free'],
    private: []            // 1:1 수업은 고정 시간표 칸이 없고 관리 화면에서만 넣습니다
  };
  /* 프로그램 길이(시간) — 자율 훈련은 2시간(120분) 단위로 예약합니다 (2026-12-10) */
  const PROGRAM_HOURS = { '60': 1, '120': 2, yoga: 1, free: 2, private: 1 };
  const PROGRAM_LABEL = {
    '60': '60분 훈련',
    '120': '120분 훈련',
    yoga: '도립 요가',
    free: '자율 훈련',
    private: '1:1 수업'
  };

  /* 관리 회원 필터 버튼 요약에 쓰는 짧은 이름 */
  const MEMBER_STATUS_LABEL = { all: '전체', pending: '승인 대기', active: '활성', ended: '종료', none: '수강권 없음' };
  const MEMBER_PROGRAM_LABEL = { all: '전체', '60': '60분', '120': '120분', yoga: '요가', private: '1:1', free: '자율' };

  /* 희망 수업 요일·시간대 설문 (2027-01) — 회원 선택 슬롯은 '요일-시각'(예: tue-19) 형식 */
  const SURVEY_DAYS = [
    { code: 'mon', label: '월' }, { code: 'tue', label: '화' }, { code: 'wed', label: '수' },
    { code: 'thu', label: '목' }, { code: 'fri', label: '금' }, { code: 'sat', label: '토' },
    { code: 'sun', label: '일' }
  ];
  const SURVEY_HOURS = ['09', '10', '11', '12', '13', '14', '15', '16', '17', '18', '19', '20', '21', '22'];
  const SURVEY_FREQ_LABEL = { '1': '주 1회', '2': '주 2회', flex: '유동적' };
  const SURVEY_FREQ_ORDER = ['2', '1', 'flex'];
  const SURVEY_CHECK_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="#FFF6E9" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4.5 12.8 5 5L19.5 6.8"/></svg>';
  /* 응답 마감 — 2027년 1월 11일(월). 기간이 지나면 자동으로 닫지는 않고 표기만 합니다. */
  const SURVEY_DEADLINE_SHORT = '~1/11';
  const SURVEY_DEADLINE_BADGE = '~1/11(월)';

  /* 훈련 기록 — 한 페이지에 5개씩, 기본은 접힌 채로 */
  const HISTORY_PAGE_SIZE = 5;

  /* 퀴즈 전용 테스트 계정 — 회원 목록·대기 목록·활동 알림에서 숨깁니다 (2026-12-31) */
  const HIDDEN_QUIZ_TESTER_EMAIL = 'quiz-tester@dorip.local';
  function isHiddenAccount(m) {
    return !!m && String(m.email || '').trim().toLowerCase() === HIDDEN_QUIZ_TESTER_EMAIL;
  }

  /* ---- 한국 달력 빨간날 (일요일 + 법정공휴일·대체공휴일) ----
    2026~2028년. 2026년부터 노동절(5/1)·제헌절(7/17)도 공휴일입니다.
    값은 [달력에 보이는 짧은 이름, 전체 이름] 입니다. */
  const KR_HOLIDAYS = {
    '2026-12-25': ['성탄절', '성탄절'],
    '2027-01-01': ['신정', '신정'],
    '2027-02-06': ['설날', '설날 연큰'],
    '2027-02-07': ['설날', '설날'],
    '2027-02-08': ['설날', '설날 연큰'],
    '2027-02-09': ['설날', '설날 대체공휴일'],
    '2027-03-01': ['삼일절', '삼일절'],
    '2027-05-01': ['노동절', '노동절'],
    '2027-05-03': ['노동절', '노동절 대체공휴일'],
    '2027-05-05': ['어린이날', '어린이날'],
    '2027-05-13': ['부처님', '부처님오신날'],
    '2027-06-06': ['현충일', '현충일'],
    '2027-07-17': ['제헌절', '제헌절'],
    '2027-07-19': ['제헌절', '제헌절 대체공휴일'],
    '2027-08-15': ['광복절', '광복절'],
    '2027-08-16': ['광복절', '광복절 대체공휴일'],
    '2027-09-14': ['추석', '추석 연큰'],
    '2027-09-15': ['추석', '추석'],
    '2027-09-16': ['추석', '추석 연큰'],
    '2027-10-03': ['개천절', '개천절'],
    '2027-10-04': ['개천절', '개천절 대체공휴일'],
    '2027-10-09': ['한글날', '한글날'],
    '2027-10-11': ['한글날', '한글날 대체공휴일'],
    '2027-12-25': ['성탄절', '성탄절'],
    '2027-12-27': ['성탄절', '성탄절 대체공휴일'],
    '2028-01-01': ['신정', '신정'],
    '2028-01-26': ['설날', '설날 연큰'],
    '2028-01-27': ['설날', '설날'],
    '2028-01-28': ['설날', '설날 연큰'],
    '2028-03-01': ['삼일절', '삼일절'],
    '2028-04-12': ['선거일', '국회의원선거일'],
    '2028-05-01': ['노동절', '노동절'],
    '2028-05-02': ['부처님', '부처님오신날'],
    '2028-05-05': ['어린이날', '어린이날'],
    '2028-06-06': ['현충일', '현충일'],
    '2028-07-17': ['제헌절', '제헌절']
  };

  function koreanHoliday(dateIso) {
    const hit = KR_HOLIDAYS[String(dateIso || '').slice(0, 10)];
    return hit ? { label: hit[0], name: hit[1] } : null;
  }

  /* 일요일이거나 법정공휴일·대체공휴일이면 true */
  function isKoreanRedDay(dateIso) {
    return weekdayOf(dateIso) === 0 || !!koreanHoliday(dateIso);
  }

  const state = {
    sb: null,
    configured: false,
    authChecked: false,
    session: null,
    user: null,
    profile: null,
    profileState: 'idle',      // idle | loading | ready | missing | error
    profileError: '',
    route: 'home',
    myError: '',

    videos: [],
    activeChapter: '__all',
    editingVideoId: null,

    overview: null,
    schedule: null,
    selDate: null,
    myLoading: false,
    myLoadedAt: 0,
    bookingBusy: false,
    pendingCancel: null,
    historyOpen: false,
    carOpen: false,
    historyPage: 1,
    historyPast: [],
    historyBusy: false,

    adminTab: 'schedule',
    adminDate: null,
    adminFocus: null,      // 알림 딥링크로 찾아온 예약자/가입 신청자 강조 대상
    adminStripCentered: false,       // 관리 날짜 칩 — 화면에 들어와 오늘을 가운데에 맞췄는지
    adminStripCenterPending: false,  // '오늘' 버튼 — 오늘 칩을 가운데로 맞출 차례인지
    adminStripReveal: false,         // ‹ › · 날짜 입력으로 옮겼을 때 선택 칩을 최소한만 보이게 할지
    adminDay: null,
    adminLoading: false,
    adminMembers: null,
    hiddenAccountIds: null,    // 숨긴 계정(퀴즈 테스터)의 profile id 목록
    adminPasses: null,
    adminBooked: null,
    adminBlocks: null,
    memberStatusFilter: 'all',
    memberProgramFilter: 'all',
    memberFilterOpen: false,
    myTried: false,
    adminError: '',
    activity: [],
    activityTotal: 0,
    activityOffset: 0,
    activityHasMore: false,
    activityFilter: 'all',
    activityLoading: false,
    activityError: '',
    activitySeenBefore: '',
    activityUnread: 0,
    activityHiddenTotal: 0,
    passCtx: null,
    passDoneOpen: false,
    nameCtx: null,
    nameSaving: false,
    carCtx: null,
    carSaving: false,
    manualCtx: null,

    survey: { status: 'idle', row: null, userId: '', attemptAt: 0 },
    surveyDraft: null,
    surveySaving: false,
    adminSurvey: null,
    adminSurveyLoading: false
  };

  /* ---------------------------------------------------------------- 유틸 */
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  let toastTimer = null;
  function toast(message) {
    const el = $('#toast');
    if (!el) return;
    el.textContent = message;
    el.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('is-visible'), 3400);
  }

  function setMsg(el, text, ok) {
    if (!el) return;
    el.textContent = text || '';
    el.classList.toggle('is-ok', !!ok);
  }

  /* ---- 날짜 ---- */
  function parseIso(iso) {
    if (!iso) return null;
    const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number);
    if (!y || !m || !d) return null;
    return new Date(y, m - 1, d);
  }
  function toIso(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + d;
  }
  function addDaysIso(iso, n) {
    const d = parseIso(iso);
    if (!d) return iso;
    d.setDate(d.getDate() + n);
    return toIso(d);
  }
  /* 두 날짜 사이 일수 (만료일 - 시작일) */
  function daysBetweenIso(a, b) {
    const d1 = parseIso(a), d2 = parseIso(b);
    if (!d1 || !d2) return 0;
    return Math.max(0, Math.round((d2 - d1) / 86400000));
  }
  function weekdayOf(iso) {
    const d = parseIso(iso);
    return d ? d.getDay() : 0;
  }
  function fmtDot(iso) {
    const d = parseIso(iso);
    if (!d) return '';
    return d.getMonth() + 1 + '.' + String(d.getDate()).padStart(2, '0');
  }
  function fmtLong(iso) {
    const d = parseIso(iso);
    if (!d) return '';
    return d.getMonth() + 1 + '월 ' + d.getDate() + '일 (' + WEEKDAYS[d.getDay()] + ')';
  }
  function hh(hour) {
    return String(hour).padStart(2, '0') + ':00';
  }
  function rangeLabel(startHour, duration) {
    return hh(startHour) + ' – ' + hh(startHour + (duration || 1));
  }
  /* 분 단위 시각 표시 — 1:1 수업(10:30)용 */
  function mmText(totalMinutes) {
    const t = Math.max(0, Math.round(Number(totalMinutes) || 0));
    return String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0');
  }
  function resStartMin(r) {
    return (Number(r.start_hour) || 0) * 60 + (Number(r.start_minute) || 0);
  }
  function resDurationMin(r) {
    return Number(r.duration_minutes) || (Number(r.duration_hours) || 1) * 60;
  }
  function resEndMin(r) {
    return resStartMin(r) + resDurationMin(r);
  }
  /* 예약 하나의 구간 — 일반 수업은 '10:00 – 11:00', 1:1은 '10:30 – 12:00' */
  function resRange(r) {
    return mmText(resStartMin(r)) + ' – ' + mmText(resEndMin(r));
  }
  function dday(iso, today) {
    if (!iso || !today) return '';
    const a = parseIso(iso), b = parseIso(today);
    if (!a || !b) return '';
    const diff = Math.round((a - b) / 86400000);
    if (diff === 0) return '오늘까지';
    if (diff > 0) return 'D-' + diff;
    return '만료';
  }

  /* ---- Supabase 호출 ---- */
  async function rpc(fn, args) {
    const { data, error } = await state.sb.rpc(fn, args || {});
    if (error) throw error;
    return data;
  }
  async function query(builder) {
    const { data, error } = await builder;
    if (error) throw error;
    return data;
  }

  function authErrorText(err) {
    const msg = (err && err.message) || '';
    const code = (err && err.code) || '';
    if (/Invalid login credentials/i.test(msg) || code === 'invalid_credentials') {
      return '이메일 또는 비밀번호가 올바르지 않습니다.';
    }
    if (/Email not confirmed/i.test(msg)) {
      return '이메일 인증이 아직 완료되지 않았습니다. 가입 확인 메일의 링크를 눌러 주세요.';
    }
    if (/User already registered/i.test(msg)) {
      return '이미 가입된 이메일입니다. 로그인해 주세요.';
    }
    if (/Password should be at least/i.test(msg)) {
      return '비밀번호는 6자 이상이어야 합니다.';
    }
    if (/rate limit|too many/i.test(msg)) {
      return '요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.';
    }
    if (/Failed to fetch|NetworkError|network/i.test(msg)) {
      return '네트워크 연결을 확인한 뒤 다시 시도해 주세요.';
    }
    if (/Could not find the function|schema cache/i.test(msg)) {
      return '예약 기능이 아직 Supabase에 설치되지 않았습니다. supabase-setup.sql을 Supabase SQL Editor에서 실행해 주세요.';
    }
    return msg || '알 수 없는 오류가 발생했습니다.';
  }

  /* ---------------------------------------------------------------- 테마 */
  const THEME_KEY = 'dorip-theme';

  function applyTheme(theme) {
    const root = document.documentElement;
    if (theme === 'light' || theme === 'dark') {
      root.setAttribute('data-theme', theme);
    } else {
      root.removeAttribute('data-theme');
    }
    const dark = theme === 'dark' || (!theme && window.matchMedia('(prefers-color-scheme: dark)').matches);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', dark ? '#0d0f11' : '#f7f4ef');
  }

  function initTheme() {
    let saved = null;
    try { saved = localStorage.getItem(THEME_KEY); } catch (e) { saved = null; }
    applyTheme(saved);
    const btn = $('#themeToggle');
    if (btn) {
      btn.addEventListener('click', () => {
        const current = document.documentElement.getAttribute('data-theme');
        const isDark = current ? current === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;
        const next = isDark ? 'light' : 'dark';
        applyTheme(next);
        try { localStorage.setItem(THEME_KEY, next); } catch (e) { /* 저장 못 해도 무시 */ }
      });
    }
  }

  /* ---------------------------------------------------------------- 영상 주소 */
  function youtubeStart(params) {
    const raw = params.get('t') || params.get('start') || '';
    if (!raw) return '';
    if (/^\d+$/.test(raw)) return raw;
    const m = raw.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
    if (!m) return '';
    const sec = (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0);
    return sec ? String(sec) : '';
  }

  function youtubeInfo(id, start) {
    id = String(id || '');
    if (!/^[A-Za-z0-9_-]{6,}$/.test(id)) return null;
    let src = 'https://www.youtube-nocookie.com/embed/' + id + '?rel=0&modestbranding=1&playsinline=1';
    if (start) src += '&start=' + encodeURIComponent(start);
    return { kind: 'youtube', embed: src, thumb: 'https://i.ytimg.com/vi/' + id + '/hqdefault.jpg' };
  }

  function parseVideoUrl(raw) {
    const value = String(raw || '').trim();
    if (!value) return null;
    if (/^[\w-]{11}$/.test(value)) return youtubeInfo(value, '');

    let url;
    try { url = new URL(value); } catch (e) { return null; }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;

    const host = url.hostname.replace(/^www\./, '').toLowerCase();
    let parts, id;

    if (host === 'youtu.be') {
      id = url.pathname.split('/').filter(Boolean)[0];
      return youtubeInfo(id, youtubeStart(url.searchParams));
    }
    if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com' || host === 'youtube-nocookie.com') {
      if (url.pathname === '/watch') {
        return youtubeInfo(url.searchParams.get('v'), youtubeStart(url.searchParams));
      }
      parts = url.pathname.split('/').filter(Boolean);
      if (parts.length >= 2 && /^(embed|shorts|live|v|e)$/.test(parts[0])) {
        return youtubeInfo(parts[1], youtubeStart(url.searchParams));
      }
      return null;
    }
    if (host === 'vimeo.com' || host === 'player.vimeo.com') {
      parts = url.pathname.split('/').filter(Boolean);
      for (let i = parts.length - 1; i >= 0; i--) {
        if (/^\d{6,}$/.test(parts[i])) {
          return { kind: 'vimeo', embed: 'https://player.vimeo.com/video/' + parts[i] + '?dnt=1', thumb: '' };
        }
      }
      return null;
    }
    if (/\.(mp4|webm|ogv|ogg|m4v|mov)(\?|#|$)/i.test(url.pathname + url.search)) {
      return { kind: 'file', embed: url.href, thumb: '' };
    }
    return null;
  }

  function videoMarkup(info, title) {
    if (info.kind === 'file') {
      return '<div class="video-frame"><video controls playsinline preload="metadata" src="' +
        escapeHtml(info.embed) + '"></video></div>';
    }
    return '<div class="video-frame"><iframe src="' + escapeHtml(info.embed) +
      '" title="' + escapeHtml(title || '훈련 영상') +
      '" loading="lazy" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe></div>';
  }

  /* ---------------------------------------------------------------- 라우팅 */
  const VALID_ROUTES = { home: 1, login: 1, signup: 1, my: 1, guide: 1, admin: 1 };

  function routeFromHash(hashValue) {
    const h = (hashValue == null ? (location.hash || '') : String(hashValue))
      .replace(/^[^#]*/, '').replace(/^#\/?/, '').split('?')[0];
    if (h.indexOf('pricing') === 0) return 'home';
    /* #/signup 은 같은 인증 화면을 회원가입 탭으로 엽니다. */
    if (h === 'signup') return 'login';
    return VALID_ROUTES[h] ? h : 'home';
  }

  /* 주소가 #/signup 이면 회원가입 탭으로 엽니다. */
  function hashWantsSignup() {
    return /^#\/?signup$/.test((location.hash || '').split('?')[0]);
  }

  /* ---------------------------------------------------------------- 알림 딥링크 */
  /* 웹 푸시 알림에 담긴 주소의 ? 뒤 값을 읽어, 알림을 누르면 그 항목 화면으로 바로 엽니다.
       예약    : #/admin?tab=schedule&date=2026-12-22&hour=10&minute=0&name=장혜경&event=booked
       가입신청: #/admin?tab=members&filter=pending&name=김신청&email=new@example.com */
  function hashQueryParams(hashValue) {
    const raw = hashValue == null ? (location.hash || '') : String(hashValue);
    const at = raw.indexOf('?');
    const out = {};
    if (at === -1) return out;
    try {
      new URLSearchParams(raw.slice(at + 1)).forEach((v, k) => { out[k] = v; });
    } catch (err) { /* 무시 */ }
    return out;
  }

  function safeIsoDate(value) {
    const s = String(value || '').trim().slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(s) && parseIso(s) ? s : '';
  }

  function parseAdminDeepLink(hashValue) {
    const p = hashQueryParams(hashValue);
    const link = {
      tab: ['schedule', 'members', 'videos', 'survey'].indexOf(p.tab) !== -1 ? p.tab : '',
      date: safeIsoDate(p.date),
      pending: p.filter === 'pending',
      allMembers: p.filter === 'all',
      name: String(p.name || '').trim(),
      email: String(p.email || '').trim(),
      hour: null,
      minute: null,
      event: String(p.event || '')
    };
    if (p.hour != null && p.hour !== '' && isFinite(Number(p.hour))) link.hour = Number(p.hour);
    if (p.minute != null && p.minute !== '' && isFinite(Number(p.minute))) link.minute = Number(p.minute);
    if (link.pending || link.allMembers) link.tab = 'members';
    if (!link.tab && link.date) link.tab = 'schedule';
    return link;
  }

  /* 지금 주소(#/admin?...)에 딥링크 값이 있으면 관리자 화면 상태에 반영합니다. */
  function applyAdminHashParams() {
    if (routeFromHash() !== 'admin') return false;
    const link = parseAdminDeepLink();
    const has = !!(link.tab || link.date || link.pending || link.allMembers || link.name || link.email || link.hour !== null);
    if (!has) return false;
    if (link.date) {
      state.adminDate = link.date;
      const input = $('#adminDate');
      if (input) input.value = link.date;
      const blockDate = $('#blockDate');
      if (blockDate) blockDate.value = link.date;
      state.adminStripReveal = true;
    }
    if (link.tab) state.adminTab = link.tab;
    if (link.pending) {
      state.memberStatusFilter = 'pending';
      state.memberProgramFilter = 'all';
      state.memberFilterOpen = true;
    } else if (link.allMembers) {
      state.memberStatusFilter = 'all';
      state.memberProgramFilter = 'all';
    }
    state.adminFocus = {
      date: link.date || state.adminDate || '',
      name: link.name,
      email: link.email,
      hour: link.hour,
      minute: link.minute,
      pending: link.pending,
      member: link.tab === 'members' || link.pending
    };
    return true;
  }

  /* 서비스 워커(notificationclick)가 알려 준 알림 목적지 주소로 화면을 옮깁니다. */
  function openNotificationRoute(url) {
    let target;
    try { target = new URL(String(url || ''), location.href); } catch (err) { return; }
    const hash = target.hash && target.hash.length > 1 ? target.hash : '#/admin';
    if (location.hash !== hash) {
      location.hash = hash;   /* hashchange 에서 화면을 옮기고 딥링크를 반영합니다 */
      return;
    }
    /* 주소가 이미 같으면 hashchange 가 없으므로 여기서 바로 반영합니다. */
    const route = routeFromHash(hash);
    if (route === 'admin') {
      applyAdminHashParams();
      if (state.route === 'admin') renderAdmin();
      else navigate('admin');
      return;
    }
    if (route !== state.route) navigate(route);
    else if (route === 'my') navigate('my');   /* 이미 내 예약 화면이면 맨 위로 다시 보여 줍니다 */
  }

  function navigate(route, opts) {
    state.route = route;
    ['home', 'login', 'my', 'guide', 'admin'].forEach((name) => {
      const view = document.getElementById('view-' + name);
      if (view) view.hidden = name !== route;
    });
    $$('[data-tab]').forEach((el) => {
      el.classList.toggle('is-active', el.getAttribute('data-tab') === route);
    });
    if (!opts || opts.scroll !== false) window.scrollTo({ top: 0, behavior: 'auto' });

    if (route === 'login') {
      setAuthTab(hashWantsSignup() ? 'signup' : 'login');
      renderLogin();
    }
    if (route === 'my') renderMy();
    if (route === 'guide') renderGuide();
    if (route === 'admin') {
      /* 관리 화면에 새로 들어오면 날짜 칩을 오늘 가운데로 한 번 맞춘 뒤 시작합니다. */
      state.adminStripCentered = false;
      state.adminStripCenterPending = false;
      state.adminStripReveal = false;
      /* 알림에서 온 주소(#/admin?tab=...&date=...)면 탭·날짜·필터를 먼저 맞춘 뒤 그립니다. */
      applyAdminHashParams();
      renderAdmin();
    }
    if (route === 'home' && location.hash.indexOf('pricing') !== -1) {
      const target = document.getElementById('pricing');
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    /* 화면을 옮길 때마다 종 배지도 최신으로 (관리자·회원 모두) */
    if (state.user && state.profile && canUse(state.profile)) refreshActivityBadge();
    renderSurveyBanner();
  }

  function initRouter() {
    /* 하단 탭바: 지금 보고 있는 탭을 한 번 더 누르면(혹은 두 번 연속 누르면)
       페이지 맨 위로 부드럽게 올라갑니다. 다른 탭은 평소처럼 그 탭으로 이동합니다. */
    $$('.bottom-nav a[data-tab]').forEach((link) => {
      link.addEventListener('click', (event) => {
        const href = link.getAttribute('href') || '';
        if (routeFromHash(href) !== state.route) return;
        event.preventDefault();
        /* '#pricing' 같은 서브 해시로 들어와 있던 경우 '#/'로 되돌려 둡니다.
           (그래야 뒤이어 그 해시 링크를 다시 눌렀을 때 그 자리로 내려갈 수 있습니다.) */
        if (href && href !== location.hash) {
          try {
            history.replaceState(null, '', href);
          } catch (err) { /* 주소를 못 바꿔도 스크롤은 합니다 */ }
        }
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    });

    window.addEventListener('hashchange', () => {
      const route = routeFromHash();
      if (route === state.route) {
        /* 이미 인증 화면에 있어도 #/login ↔ #/signup 으로 탭은 바꿉니다. */
        if (route === 'login') setAuthTab(hashWantsSignup() ? 'signup' : 'login');
        /* 같은 관리 화면이라도 주소의 딥링크 값(탭·날짜·필터)이 바뀌면 그 화면으로 옮깁니다. */
        if (route === 'admin' && applyAdminHashParams()) {
          renderAdmin();
          return;
        }
        if (location.hash.indexOf('pricing') !== -1) {
          const target = document.getElementById('pricing');
          if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
        return;
      }
      navigate(route);
    });
    navigate(routeFromHash(), { scroll: false });
  }

  function go(route) {
    if (('#' + '/' + route) === location.hash) {
      navigate(route);
      return;
    }
    location.hash = '#/' + route;
  }

  /* ---------------------------------------------------------------- 사이트 문구 */
  function initSiteCopy() {
    if (studio.address) {
      const addr = $('#studioAddress');
      if (addr) addr.textContent = studio.address;
      const faddr = $('#footerAddress');
      if (faddr) faddr.textContent = studio.address;
    }
    const mapQ = studio.mapQuery || studio.name || '도립';
    const mapLink = $('#mapLink');
    if (mapLink) mapLink.href = studio.mapUrl || ('https://map.naver.com/p/search/' + encodeURIComponent(mapQ));

    if (ui.guideIntro) {
      const lede = $('#guideIntro');
      if (lede) lede.textContent = ui.guideIntro;
    }
    if (ui.contactNote) {
      const note = $('#contactNote');
      if (note) note.textContent = ui.contactNote;
    }

    const year = $('#year');
    if (year) year.textContent = String(new Date().getFullYear());

    $$('.js-contact').forEach((el) => {
      const key = el.getAttribute('data-contact');
      const url = key === 'booking' ? (links.booking || links.instagram || links.kakao) : links[key];
      if (url) {
        el.href = url;
        el.target = '_blank';
        el.rel = 'noopener';
      } else {
        el.href = '#';
        el.setAttribute('data-missing', '1');
      }
    });
  }

  function initContactGuard() {
    document.addEventListener('click', (ev) => {
      const el = ev.target.closest ? ev.target.closest('.js-contact') : null;
      if (!el) return;
      if (el.getAttribute('data-missing') === '1') {
        ev.preventDefault();
        toast('아직 연결되지 않은 링크입니다. 훈련소로 문의해 주세요.');
      }
    });
  }

  /* ---------------------------------------------------------------- Supabase 초기화 */
  function readConfig() {
    const url = String(cfg.SUPABASE_URL || '').trim().replace(/\/+$/, '');
    const key = String(cfg.SUPABASE_ANON_KEY || '').trim();
    return {
      url: url,
      key: key,
      ok: /^https:\/\/[a-z0-9-]+\.supabase\.(co|in)$/i.test(url) && key.length > 20 && !/YOUR-/i.test(key)
    };
  }

  /* ---- 로그인 토큰 저장소: localStorage + IndexedDB 복사본 ----
     아이폰(사파리·홈 화면 앱)은 오래 쓰지 않으면 사이트 저장소를 비웁니다. 그때도 로그인이
     풀리지 않도록 Supabase 로그인 토큰을 두 곳에 함께 저장하고, localStorage 가 비어 있으면
     IndexedDB 복사본을 되살려 씁니다. Supabase JS v2 는 storage 의 getItem·setItem·
     removeItem 을 await 하므로 async 메서드여도 됩니다. */
  const AUTH_DB = 'dorip-auth-backup';
  const AUTH_STORE = 'auth';
  let authDbPromise = null;

  function openAuthDb() {
    if (authDbPromise) return authDbPromise;
    authDbPromise = new Promise((resolve) => {
      if (!window.indexedDB) { resolve(null); return; }
      let done = false;
      const finish = (db) => { if (done) return; done = true; resolve(db); };
      try {
        const req = window.indexedDB.open(AUTH_DB, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(AUTH_STORE)) db.createObjectStore(AUTH_STORE);
        };
        req.onsuccess = () => finish(req.result);
        req.onerror = () => finish(null);
        req.onblocked = () => finish(null);
        /* 사생활 보호 모드처럼 DB 가 열리지 않는 경우 로그인 확인이 늦어지지 않게 1.5초까지만 기다립니다. */
        setTimeout(() => {
          if (done) return;
          finish(null);
          authDbPromise = null;     // 다음 호출에서 다시 시도
        }, 1500);
      } catch (err) {
        finish(null);
      }
    });
    return authDbPromise;
  }

  function authDbRun(mode, run) {
    return openAuthDb().then((db) => new Promise((resolve) => {
      if (!db) { resolve(null); return; }
      let done = false;
      const finish = (value) => { if (done) return; done = true; resolve(value === undefined ? null : value); };
      try {
        const req = run(db.transaction(AUTH_STORE, mode).objectStore(AUTH_STORE));
        req.onsuccess = () => finish(req.result);
        req.onerror = () => finish(null);
      } catch (err) {
        finish(null);
      }
    })).catch(() => null);
  }

  const authBackup = {
    get: (key) => authDbRun('readonly', (store) => store.get(key)),
    set: (key, value) => authDbRun('readwrite', (store) => store.put(value, key)),
    del: (key) => authDbRun('readwrite', (store) => store.delete(key))
  };

  const authStorage = {
    async getItem(key) {
      let value = null;
      try { value = window.localStorage.getItem(key); } catch (err) { value = null; }
      if (value) return value;
      /* localStorage 가 비었습니다 — IndexedDB 복사본에서 되살립니다. */
      const backup = await authBackup.get(key);
      if (typeof backup !== 'string' || !backup) return null;
      try { window.localStorage.setItem(key, backup); } catch (err) { /* 공간이 없어도 이번 로그인은 유지 */ }
      return backup;
    },
    async setItem(key, value) {
      try { window.localStorage.setItem(key, value); } catch (err) { /* IndexedDB 에만 남깁니다 */ }
      await authBackup.set(key, value);
    },
    async removeItem(key) {
      try { window.localStorage.removeItem(key); } catch (err) { /* 무시 */ }
      await authBackup.del(key);
    }
  };

  function initSupabase() {
    const conf = readConfig();
    state.configured = conf.ok;
    if (!conf.ok) {
      const notice = $('#configNotice');
      if (notice) notice.hidden = false;
      return;
    }

    if (!window.supabase || typeof window.supabase.createClient !== 'function') {
      state.configured = false;
      const notice = $('#configNotice');
      if (notice) {
        notice.hidden = false;
        notice.querySelector('span').textContent =
          '인증 라이브러리를 불러오지 못했습니다. 네트워크 연결을 확인한 뒤 새로고침해 주세요.';
      }
      return;
    }

    state.sb = window.supabase.createClient(conf.url, conf.key, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        storage: authStorage       // localStorage + IndexedDB 두 곳에 저장·복원
      }
    });

    state.sb.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT') {
        resetSession();
        return;
      }
      state.authChecked = true;
      if (session && (!state.session || state.session.user.id !== session.user.id)) {
        state.session = session;
        state.user = session.user;
        loadProfile();
      } else if (!session && !state.session) {
        renderAll();
      }
    });

    state.sb.auth.getSession().then((res) => {
      const session = res && res.data && res.data.session;
      state.authChecked = true;
      if (session) {
        if (state.session && state.session.user && state.session.user.id === session.user.id) {
          renderAll();
          return;
        }
        state.session = session;
        state.user = session.user;
        loadProfile();
      } else {
        renderAll();
      }
    }, () => {
      state.authChecked = true;
      renderAll();
    });
  }

  /* ---------------------------------------------------------------- 로그인 유지 (앱으로 돌아올 때) */
  /* 아이폰은 앱을 백그라운드에 두면 타이머가 멈춰 토큰 자동 갱신도 멈춥니다. 화면에 다시
     돌아온 순간 한 번 확인해, 만료된 토큰이면 새로 받아 로그인이 풀리지 않게 합니다.
     저장소에 토큰이 남아 있는데 화면만 로그인 전으로 돌아간 경우에는 그대로 되살립니다. */
  let sessionWakeAt = 0;

  async function wakeSession() {
    if (!state.sb || document.visibilityState !== 'visible') return;
    const now = Date.now();
    if (now - sessionWakeAt < 1000) return;   // 짧은 사이에 여러 번 불리면 한 번만
    sessionWakeAt = now;

    try {
      if (typeof state.sb.auth.startAutoRefresh === 'function') state.sb.auth.startAutoRefresh();
    } catch (err) { /* 무시 */ }

    let session = null;
    try {
      const res = await state.sb.auth.getSession();
      session = (res && res.data && res.data.session) || null;
    } catch (err) { session = null; }

    /* 만료됐거나 30초 안에 만료되면 미리 새로 받아 둡니다 (실패해도 화면은 그대로). */
    const expiresAt = session && session.expires_at ? session.expires_at * 1000 : 0;
    if (session && expiresAt && expiresAt - Date.now() < 30000) {
      try {
        const refreshed = await state.sb.auth.refreshSession();
        const fresh = refreshed && refreshed.data && refreshed.data.session;
        if (fresh) session = fresh;
      } catch (err) { /* 무시 */ }
    }

    if (!session) {
      if (!state.session) renderAll();
      return;
    }
    if (state.session && state.user && state.session.user && state.session.user.id === session.user.id) {
      state.session = session;
      state.user = session.user;
      return;
    }
    state.authChecked = true;
    state.session = session;
    state.user = session.user;
    /* 다른 계정으로 바뀌었을 수 있으니 회원 정보는 다시 불러옵니다. */
    state.profile = null;
    state.profileState = 'idle';
    loadProfile();
  }

  function initSessionKeepAlive() {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        wakeSession();
        return;
      }
      /* 화면이 가려져 있는 동안에는 자동 갱신을 멈춥니다 (Supabase 권장 패턴).
         다시 보일 때 wakeSession 이 startAutoRefresh 로 되살립니다. */
      try {
        if (state.sb && typeof state.sb.auth.stopAutoRefresh === 'function') state.sb.auth.stopAutoRefresh();
      } catch (err) { /* 무시 */ }
    });

    /* 뒤로 가기로 되살아난 화면(bfcache)은 타이머가 멈춰 있었으므로 다시 확인합니다. */
    window.addEventListener('pageshow', (ev) => {
      if (ev && ev.persisted) wakeSession();
    });
  }

  function resetSession() {
    state.session = null;
    state.user = null;
    state.profile = null;
    state.profileState = 'idle';
    state.overview = null;
    state.schedule = null;
    state.selDate = null;
    state.videos = [];
    state.adminMembers = null;
    state.hiddenAccountIds = null;
    state.adminPasses = null;
    state.adminBooked = null;
    state.adminDay = null;
    state.myTried = false;
    state.myError = '';
    state.survey = { status: 'idle', row: null, userId: '', attemptAt: 0 };
    state.surveyDraft = null;
    state.surveySaving = false;
    state.adminSurvey = null;
    state.adminSurveyLoading = false;
    const surveyDlg = document.getElementById('surveySheet');
    if (surveyDlg && surveyDlg.open) surveyDlg.close();
    /* 로그아웃 뒤에는 저장해 둔 이메일을 다시 채워 넣습니다. */
    savedEmailLoaded = false;
    renderAll();
  }

  /* ---------------------------------------------------------------- 프로필 */
  const isAdmin = (p) => !!p && p.role === 'admin';
  const canUse = (p) => !!p && (p.approved === true || p.role === 'admin');

  async function loadProfile() {
    if (!state.sb || !state.user) { renderAll(); return; }
    state.profileState = 'loading';
    state.profileError = '';
    renderAll();

    try {
      const rows = await query(
        state.sb.from('profiles')
          .select('id,name,email,approved,role,created_at,car_number')
          .eq('id', state.user.id)
          .maybeSingle()
      );
      if (!rows) {
        state.profileState = 'missing';
      } else {
        state.profile = rows;
        state.profileState = 'ready';
      }
    } catch (err) {
      state.profileState = 'error';
      state.profileError = err.message || '프로필을 불러오지 못했습니다.';
    }
    renderAll();

    if (state.profileState === 'ready') {
      if (canUse(state.profile)) {
        if (state.route === 'login') go('my');
        else if (state.route === 'my') loadMyData();
      }
      if (isAdmin(state.profile) && state.route === 'admin') loadAdminDay();
      if (canUse(state.profile)) refreshActivityBadge();
      if (canUse(state.profile)) maybeLoadSurvey();
      syncPushForDevice();
    }
  }

  function displayName() {
    const p = state.profile;
    if (p && p.name) return p.name;
    if (state.user && state.user.user_metadata && state.user.user_metadata.name) return state.user.user_metadata.name;
    if (state.user && state.user.email) return state.user.email.split('@')[0];
    return '회원';
  }

  function renderAccount() {
    const box = $('#accountBox');
    if (!box) return;
    const p = state.profile;
    const user = state.user;

    if (!user) {
      box.innerHTML = '<a class="account-link" href="#/signup">회원가입</a>';
    } else {
      const name = displayName();
      const initial = String(name).trim().charAt(0) || '회';
      box.innerHTML = '<a class="account-chip" href="#/my" title="내 예약" aria-label="' +
        escapeHtml(name) + ' 님, 내 예약 열기">' +
        '<span class="avatar">' + escapeHtml(initial) + '</span>' +
        '<span class="who">' + escapeHtml(name) + '</span></a>';
    }

    const admin = isAdmin(p);
    ['adminTab', 'adminBottomTab'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.hidden = !admin;
    });
    const bell = $('#activityBell');
    const bellOn = !!user && (admin || canUse(p));
    if (bell) bell.hidden = !bellOn;
    const nav = $('.bottom-nav');
    if (nav) nav.classList.toggle('is-admin', admin);
    if (!bellOn) {
      const dlg = $('#activitySheet');
      if (dlg && dlg.open) dlg.close();
    }
  }

  /* 홈 히어로 [수업 예약]: 비로그인이면 인증 화면(#/login)으로 바로,
     로그인 상태면 기존처럼 내 예약(#/my)으로 갑니다. */
  function syncHeroBook() {
    const links = $$('[data-hero-book]');
    for (let i = 0; i < links.length; i += 1) {
      links[i].setAttribute('href', state.user ? '#/my' : '#/login');
    }
  }

  /* ---------------------------------------------------------------- 로그인 화면 */
  function renderLogin() {
    if (state.route !== 'login') return;
    const authPanel = $('#authPanel');
    const statePanel = $('#loginStatePanel');
    const loadPanel = $('#loginLoadingPanel');
    const setupPanel = $('#loginSetupPanel');
    const show = (which) => {
      [authPanel, statePanel, loadPanel, setupPanel].forEach((el) => {
        if (el) el.hidden = el !== which;
      });
    };

    if (!state.configured) {
      show(setupPanel);
      $('#loginSetupBody').textContent = 'Supabase 연결 정보가 아직 입력되지 않았습니다. config.js의 SUPABASE_URL과 SUPABASE_ANON_KEY를 채우면 로그인과 예약이 켜집니다.';
      return;
    }
    if (!state.authChecked) { show(loadPanel); return; }
    if (!state.user) { prefillSavedEmail(); show(authPanel); return; }

    if (state.profileState === 'loading' || state.profileState === 'idle') { show(loadPanel); return; }
    if (state.profileState === 'error') {
      show(setupPanel);
      $('#loginSetupBody').textContent = '회원 정보를 불러오지 못했습니다. (' + state.profileError + ') 새로고침 후에도 계속되면 훈련소로 문의해 주세요.';
      return;
    }
    if (state.profileState === 'missing') {
      show(statePanel);
      $('#loginStateTitle').textContent = '프로필 준비 중';
      $('#loginStateBody').textContent = '가입은 완료되었지만 회원 정보가 아직 만들어지지 않았습니다. 잠시 후 새로고침을 눌러 주세요. 계속되면 훈련소로 문의해 주세요.';
      $('#loginStateUser').textContent = state.user.email || '';
      return;
    }
    if (!canUse(state.profile)) {
      show(statePanel);
      $('#loginStateTitle').textContent = ui.pendingTitle || '승인 대기 중';
      $('#loginStateBody').textContent = ui.pendingBody || '';
      $('#loginStateUser').textContent = displayName() + ' · ' + (state.user.email || '');
      return;
    }

    show(statePanel);
    $('#loginStateTitle').textContent = displayName() + '님, 로그인되어 있습니다';
    $('#loginStateBody').textContent = '수강권을 확인하고 수업을 예약할 수 있습니다.';
    $('#loginStateUser').textContent = state.user.email || '';
  }

  /* ---------------------------------------------------------------- 내 예약 */
  function myGate(title, body, actions) {
    const gate = $('#myGate');
    const bodyEl = $('#myBody');
    if (!gate || !bodyEl) return;
    gate.hidden = false;
    bodyEl.hidden = true;
    $('#myGateTitle').textContent = title;
    $('#myGateBody').textContent = body || '';
    if (actions) $('#myGateActions').innerHTML = actions;
  }

  function renderMy() {
    if (state.route !== 'my') return;
    const bodyEl = $('#myBody');

    if (!state.configured) {
      myGate('연결 설정이 필요합니다', 'config.js의 Supabase 연결 정보를 채우면 예약 기능이 켜집니다.',
        '<a class="btn btn-ghost" href="#/">홈으로 가기</a>');
      return;
    }
    if (!state.authChecked) { myGate('확인 중입니다', '로그인 상태를 확인하고 있습니다.'); return; }
    if (!state.user) {
      myGate('로그인이 필요합니다', '로그인하면 내 수강권과 사용 회차를 확인하고 2주 안의 수업을 예약할 수 있습니다.',
        '<a class="btn btn-primary" href="#/login">로그인</a>');
      return;
    }
    if (state.profileState === 'loading' || state.profileState === 'idle') {
      myGate('확인 중입니다', '회원 정보를 불러오고 있습니다.');
      return;
    }
    if (state.profileState === 'error') {
      myGate('회원 정보를 불러오지 못했습니다', state.profileError,
        '<button class="btn btn-ghost" type="button" data-refresh-profile>다시 시도</button>');
      return;
    }
    if (state.profileState === 'missing' || !canUse(state.profile)) {
      myGate('승인 대기 중', ui.pendingBody || '가입 신청이 접수되었습니다. 승인 후 예약할 수 있습니다.',
        '<a class="btn btn-ghost" href="#/login">확인</a><button class="btn btn-quiet" type="button" data-logout>로그아웃</button>');
      return;
    }
    if (state.myError && !state.overview) {
      myGate('예약 정보를 불러오지 못했습니다', state.myError,
        '<button class="btn btn-primary" type="button" data-retry-my>다시 시도</button>');
      return;
    }

    myGate('', '');
    $('#myGate').hidden = true;
    bodyEl.hidden = false;

    maybeLoadSurvey();
    renderSurveyBanner();
    renderCarBlock();

    $('#myHello').textContent = displayName() + '님';
    $('#mySub').textContent = state.overview
      ? '오늘 ' + fmtLong(state.overview.today) + ' · 예약은 2주 앞까지 가능합니다.'
      : '수강권과 예약을 불러오고 있습니다.';

    renderPasses();
    renderDateStrip();
    renderSlots();
    renderBookings();

    const stale = state.overview && (Date.now() - state.myLoadedAt > 60000);
    if (!state.myLoading && (stale || (!state.overview && !state.myTried))) {
      state.myTried = true;
      loadMyData();
    }
  }

  async function loadMyData() {
    if (!state.sb || !state.user || !canUse(state.profile)) return;
    if (state.myLoading) return;
    state.myLoading = true;
    state.myError = '';
    try {
      const [overview, schedule] = await Promise.all([
        rpc('get_my_overview'),
        rpc('get_booking_schedule', { p_start_date: null, p_days: 14 })
      ]);
      if (overview && overview.ok) {
        state.overview = overview;
        if (!state.selDate) state.selDate = overview.today;
        if (state.selDate < overview.today) state.selDate = overview.today;
      }
      if (schedule && schedule.ok) state.schedule = schedule;
      if (overview && overview.ok) state.myLoadedAt = Date.now();
      if (state.route === 'my') {
        const bodyEl = $('#myBody');
        if (bodyEl) bodyEl.hidden = false;
        $('#myGate').hidden = true;
        $('#mySub').textContent = state.overview
          ? '오늘 ' + fmtLong(state.overview.today) + ' · 예약은 2주 앞까지 가능합니다.'
          : '';
      }
    } catch (err) {
      state.myError = authErrorText(err);
    } finally {
      state.myLoading = false;
    }
    renderPasses();
    renderCarBlock();
    renderDateStrip();
    renderSlots();
    renderBookings();
    if (state.myError) toast(state.myError);
  }

  /* ---- 차량번호(주차) ---- */
  /*  예약할 때마다 체크하는 칸은 없습니다. 여기에 한 번 적어 두면
      예약마다 그대로 이어지고, 구글 캘린더 일정 메모에만 함께 표시됩니다. */
  function renderCarBlock() {
    const form = $('#myCarForm');
    if (!form) return;
    const input = form.elements.car_number;
    if (!input) return;
    const car = (state.profile && state.profile.car_number) || '';
    // 다른 값을 입력하는 중이면 건드리지 않습니다.
    if (document.activeElement !== input) input.value = car;
    const note = $('#carStateNote');
    if (note) note.textContent = car ? car + ' · 저장됨' : '';
    const clearBtn = $('#myCarClearBtn');
    if (clearBtn) clearBtn.hidden = !car;
  }

  async function submitMyCar(form) {
    const input = form.elements.car_number;
    const msg = form.querySelector('[data-msg]');
    const btn = form.querySelector('button[type="submit"]');
    if (!state.sb || !state.user) { setMsg(msg, '로그인이 필요합니다.'); return; }
    if (btn) { btn.disabled = true; btn.textContent = '저장 중…'; }
    setMsg(msg, '');
    try {
      const res = await rpc('save_my_car_number', { p_car_number: input ? input.value.trim() : '' });
      if (!res || !res.ok) {
        setMsg(msg, (res && res.message) || '차량번호를 저장하지 못했습니다.');
        return;
      }
      if (state.profile) state.profile.car_number = res.car_number;
      if (state.overview && state.overview.profile) state.overview.profile.car_number = res.car_number;
      if (input) input.value = res.car_number || '';
      renderCarBlock();
      toast(res.message || '차량번호를 저장했습니다.');
    } catch (err) {
      setMsg(msg, authErrorText(err));
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '저장'; }
    }
  }

  function renderPasses() {
    const grid = $('#passGrid');
    const empty = $('#passEmpty');
    const note = $('#passNote');
    const adminNote = $('#passAdminNote');
    if (!grid) return;

    // 관리자 본인은 수강권 없이 모든 수업을 예약할 수 있습니다.
    const adminFree = isAdmin(state.profile);

    const passes = (state.overview && state.overview.passes) || [];
    if (note) note.textContent = passes.length ? passes.length + '개' : '';

    if (!passes.length) {
      grid.innerHTML = '';
      // 수강권이 없을 때는 아래 빈 칸 문구가 같은 안내를 하므로 관리자 안내 줄은 숨깁니다.
      if (adminNote) adminNote.hidden = true;
      if (empty) {
        empty.hidden = false;
        empty.textContent = adminFree
          ? '관리자 계정은 수강권 없이 모든 수업을 바로 예약할 수 있습니다.'
          : '등록된 수강권이 없습니다. 수강권 등록을 문의해 주세요.';
      }
      return;
    }
    if (empty) empty.hidden = true;
    if (adminNote) adminNote.hidden = !adminFree;

    grid.innerHTML = passes.map((p) => {
      const total = Number(p.total) || 0;
      const used = Number(p.used) || 0;
      const remaining = Number(p.remaining) || 0;
      const pct = total ? Math.min(100, Math.round(((used + (Number(p.booked) || 0)) / total) * 100)) : 0;
      /* 아직 한 번도 차감되지 않은 '첫 수업 시 시작' 수강권 — 기간은 첫 출석일에 잡힙니다 (2026-12-15) */
      const notStarted = used === 0 && p.start_on_first_use === true;
      const durationDays = Number(p.duration_days) || 0;
      const stateText = !p.active ? '정지'
        : (notStarted && remaining > 0) ? '첫 수업 시 시작'
        : p.expired ? '기간 만료'
        : remaining > 0 ? dday(p.expires_on, state.overview.today)
        : '사용 완료';
      const badgeClass = (p.usable ? 'is-ok' : 'is-warn');
      const metaBits = [];
      if (Number(p.booked)) metaBits.push('예약 ' + p.booked + '회');
      if (Number(p.noshow)) metaBits.push('노쇼 ' + p.noshow + '회 차감');
      const metaText = metaBits.join(' · ');
      return '<article class="pass-card ' + (p.usable ? 'is-accent' : 'is-off') + '">' +
        '<div class="pass-top">' +
          '<span class="pass-label">' + escapeHtml(p.label) + '</span>' +
          '<span class="badge ' + badgeClass + '">' + escapeHtml(stateText) + '</span>' +
        '</div>' +
        '<div class="pass-count"><b>' + used + '</b><span>회 사용 · 총 ' + total + '회</span></div>' +
        '<div class="pass-bar"><i style="width:' + pct + '%"></i></div>' +
        '<div class="pass-meta">' +
          '<span>' + metaText + '</span>' +
          '<span>' + (notStarted
            ? '첫 수업 출석 시 시작' + (durationDays ? ' · ' + durationDays + '일권' : '')
            : escapeHtml(fmtDot(p.expires_on)) + '까지') + '</span>' +
        '</div>' +
        (p.note ? '<div class="pass-meta"><span>' + escapeHtml(p.note) + '</span></div>' : '') +
      '</article>';
    }).join('');
  }

  function renderDateStrip() {
    const strip = $('#dateStrip');
    if (!strip) return;
    const today = (state.overview && state.overview.today) || (state.schedule && state.schedule.today);
    if (!today) { strip.innerHTML = ''; return; }

    const bookedDates = {};
    ((state.overview && state.overview.reservations) || []).forEach((r) => {
      if (r.status === 'booked') bookedDates[r.slot_date] = true;
    });

    let html = '';
    for (let i = 0; i < 14; i++) {
      const iso = addDaysIso(today, i);
      const dow = weekdayOf(iso);
      const holiday = koreanHoliday(iso);
      const red = isKoreanRedDay(iso);
      const active = state.selDate === iso;
      const label = i === 0 ? '오늘' : (holiday ? holiday.label : WEEKDAYS[dow]);
      const title = fmtLong(iso) + (holiday ? ' · ' + holiday.name : '');
      html += '<button class="date-chip' + (active ? ' is-active' : '') + (bookedDates[iso] ? ' has' : '') +
        (red ? ' is-red-day' : '') +
        '" type="button" role="tab" aria-selected="' + (active ? 'true' : 'false') +
        '" title="' + escapeHtml(title) + '" data-date="' + iso + '">' +
        '<b>' + label + '</b><strong>' + parseIso(iso).getDate() + '</strong></button>';
    }
    strip.innerHTML = html;

    const activeChip = strip.querySelector('.date-chip.is-active');
    if (activeChip && activeChip.scrollIntoView) {
      activeChip.scrollIntoView({ block: 'nearest', inline: 'center' });
    }
  }

  /* 관리자 날짜 칩 — 오늘을 기준으로 앞뒤로 넉넉한 날짜(오늘 -21일 ~ +60일)를 한 벌만 그려 두고,
     날짜를 눌러도 칩 줄을 다시 그리거나 가운데로 옮기지 않습니다(사용자가 자유롭게 스크롤).
     · 관리 화면에 처음 들어올 때 한 번, 오늘 칩을 가로 가운데에 맞춥니다.
     · '오늘' 버튼을 누르면 오늘로 선택하고 오늘 칩을 가로 가운데에 맞춥니다.
     · ‹ › · 날짜 입력으로 옮긴 날짜가 화면 밖이면 그 칩이 보이는 만큼만 최소한으로 움직입니다. */
  const ADMIN_STRIP_BACK_DAYS = 21;
  const ADMIN_STRIP_FWD_DAYS = 60;

  function adminStripChip(strip, iso) {
    if (!strip) return null;
    const chips = strip.querySelectorAll('.date-chip');
    for (let i = 0; i < chips.length; i++) {
      if (chips[i].getAttribute('data-admin-date') === iso) return chips[i];
    }
    return null;
  }

  /* 칩 하나를 가로 스크롤 안 가운데에 맞춥니다 (세로 스크롤은 건드리지 않음) */
  function centerAdminStripChip(strip, chip, smooth) {
    if (!strip || !chip || !strip.clientWidth) return false;
    const stripRect = strip.getBoundingClientRect();
    const chipRect = chip.getBoundingClientRect();
    const max = Math.max(0, strip.scrollWidth - strip.clientWidth);
    const left = Math.max(0, Math.min(max,
      strip.scrollLeft + (chipRect.left + chipRect.width / 2) - (stripRect.left + stripRect.width / 2)));
    if (smooth && strip.scrollTo) {
      try { strip.scrollTo({ left: left, behavior: 'smooth' }); return true; } catch (err) { /* 바로 이동 */ }
    }
    strip.scrollLeft = left;
    return true;
  }

  /* 선택 칩이 가로 스크롤 밖으로 완전히 벗어났을 때만 보이는 자리까지 최소한으로 움직입니다 */
  function revealAdminStripChip(strip, chip) {
    if (!strip || !chip || !strip.clientWidth) return;
    const stripRect = strip.getBoundingClientRect();
    const chipRect = chip.getBoundingClientRect();
    const pad = 8;
    if (chipRect.left < stripRect.left) strip.scrollLeft -= (stripRect.left - chipRect.left) + pad;
    else if (chipRect.right > stripRect.right) strip.scrollLeft += (chipRect.right - stripRect.right) + pad;
  }

  function renderAdminDateStrip() {
    const strip = $('#adminDateStrip');
    if (!strip) return;
    const today = (state.overview && state.overview.today) || toIso(new Date());
    const base = state.adminDate || today;
    const offset = Math.round((parseIso(base) - parseIso(today)) / 86400000) || 0;
    const sameAnchor = strip.getAttribute('data-anchor') === today && !!strip.children.length;
    let minOff = sameAnchor ? Number(strip.getAttribute('data-min-off')) : -ADMIN_STRIP_BACK_DAYS;
    let maxOff = sameAnchor ? Number(strip.getAttribute('data-max-off')) : ADMIN_STRIP_FWD_DAYS;
    if (!isFinite(minOff)) minOff = -ADMIN_STRIP_BACK_DAYS;
    if (!isFinite(maxOff)) maxOff = ADMIN_STRIP_FWD_DAYS;
    /* 날짜 입력으로 이 범위 밖(예: 한 달 전)을 고르면 그 날까지 칩을 넓힙니다. */
    let expanded = false;
    if (offset < minOff) { minOff = offset - 7; expanded = true; }
    if (offset > maxOff) { maxOff = offset + 21; expanded = true; }
    const needsBuild = !sameAnchor || expanded;

    if (needsBuild) {
      let html = '';
      for (let i = minOff; i <= maxOff; i++) {
        const iso = addDaysIso(today, i);
        const dow = weekdayOf(iso);
        const holiday = koreanHoliday(iso);
        const red = isKoreanRedDay(iso);
        const label = iso === today ? '오늘' : (holiday ? holiday.label : WEEKDAYS[dow]);
        const title = fmtLong(iso) + (holiday ? ' · ' + holiday.name : '');
        html += '<button class="date-chip' + (red ? ' is-red-day' : '') +
          '" type="button" role="tab" aria-selected="false"' +
          '" title="' + escapeHtml(title) + '" data-admin-date="' + iso + '">' +
          '<b>' + label + '</b><strong>' + parseIso(iso).getDate() + '</strong></button>';
      }
      strip.innerHTML = html;
      strip.setAttribute('data-anchor', today);
      strip.setAttribute('data-min-off', String(minOff));
      strip.setAttribute('data-max-off', String(maxOff));
    }

    /* 활성 표시만 바꿉니다 — innerHTML 을 다시 쓰지 않아 스크롤 위치가 그대로입니다. */
    const chips = strip.querySelectorAll('.date-chip');
    for (let i = 0; i < chips.length; i++) {
      const active = chips[i].getAttribute('data-admin-date') === base;
      chips[i].classList.toggle('is-active', active);
      chips[i].setAttribute('aria-selected', active ? 'true' : 'false');
    }

    const activeChip = adminStripChip(strip, base);
    const todayChip = adminStripChip(strip, today);

    if (!state.adminStripCentered) {
      /* 화면에 처음 들어올 때 — 오늘을 가운데에 두고 시작 (한 번만) */
      if (todayChip && centerAdminStripChip(strip, todayChip, false)) {
        state.adminStripCentered = true;
        if (window.requestAnimationFrame) {
          requestAnimationFrame(() => {
            if (state.adminStripCentered && !state.adminStripCenterPending) {
              centerAdminStripChip(strip, todayChip, false);
            }
          });
        }
      }
      return;
    }
    if (state.adminStripCenterPending) {
      /* '오늘' 버튼 — 오늘 칩을 가운데로 */
      state.adminStripReveal = false;
      if (todayChip && centerAdminStripChip(strip, todayChip, true)) state.adminStripCenterPending = false;
      return;
    }
    if (activeChip && (needsBuild || state.adminStripReveal)) {
      state.adminStripReveal = false;
      revealAdminStripChip(strip, activeChip);
    }
  }

  function slotsFor(dateIso) {
    if (!state.schedule || !Array.isArray(state.schedule.slots)) return [];
    return state.schedule.slots.filter((s) => String(s.slot_date).slice(0, 10) === dateIso);
  }

  /* 2027년 1월부터 각 요일 첫 수업(그날 시간표의 가장 이른 시작 시각)은 전날 밤 10시 마감입니다. */
  function isFirstClassSlot(slot) {
    const dateIso = String(slot.slot_date).slice(0, 10);
    if (dateIso < '2027-01-01') return false;
    const hours = slotsFor(dateIso).map((s) => Number(s.start_hour));
    if (!hours.length) return false;
    return Number(slot.start_hour) === Math.min.apply(null, hours);
  }

  function usablePass(program) {
    const passes = (state.overview && state.overview.passes) || [];
    return passes.find((p) => p.program_type === program && p.usable) || null;
  }

  /* 내가 그 시간 칸에 걸쳐 잡아 둔 예약 (자율 훈련 2시간 표시에 씁니다) */
  function myReservedAt(slot) {
    const list = (state.overview && state.overview.reservations) || [];
    const date = String(slot.slot_date).slice(0, 10);
    const hourMin = (Number(slot.start_hour) || 0) * 60;
    return list.find((r) => String(r.slot_date).slice(0, 10) === date &&
      resStartMin(r) <= hourMin && hourMin < resStartMin(r) + resDurationMin(r)) || null;
  }

  function renderSlots() {
    const list = $('#slotList');
    const empty = $('#slotEmpty');
    if (!list) return;
    const date = state.selDate;
    if (!date) { list.innerHTML = ''; if (empty) empty.hidden = true; return; }

    const slots = slotsFor(date);
    if (!slots.length) {
      list.innerHTML = '';
      if (empty) { empty.hidden = false; empty.textContent = '이 날은 수업이 없습니다.'; }
      return;
    }
    if (empty) empty.hidden = true;

    list.innerHTML = slots.map((s) => {
      const mine = s.my_status;
      const programs = KIND_PROGRAMS[s.slot_kind] || ['60'];
      /* 한 칸에 프로그램이 하나뿐이고 두 시간짜리(자율 훈련)이면, 두 시간이 이어서 열린
         시작 시간에서만 '17:00 – 19:00' 으로 보여 줍니다. 그렇지 않은 시간은 그 시간
         칸(18:00 – 19:00)만 보여 주고 '2시간 시작 불가'로 안내합니다. */
      const span = programs.length === 1 ? (PROGRAM_HOURS[programs[0]] || 1) : 1;
      const myRes = mine ? myReservedAt(s) : null;
      const startsHere = !myRes || resStartMin(myRes) === (Number(s.start_hour) || 0) * 60;
      const twoHourStart = span === 2 && startsHere && (!!s.open_120 || !!myRes);
      const hasPass = isAdmin(state.profile) || programs.some((p) => usablePass(p));
      let right;
      if (mine === 'booked') {
        right = '<span class="slot-state is-mine">예약됨</span>';
      } else if (mine === 'attended') {
        right = '<span class="slot-state">출석 완료</span>';
      } else if (mine === 'noshow') {
        right = '<span class="slot-state">노쇼</span>';
      } else if (s.past) {
        right = '<span class="slot-state">지난 시간</span>';
      } else if (s.blocked) {
        right = '<span class="slot-state is-blocked">예약 불가</span>';
      } else if (!s.open) {
        right = '<span class="slot-state">' + (s.cutoff ? '예약 마감' : '마감') + '</span>';
      } else if (span === 2 && !s.open_120) {
        right = '<span class="slot-state">2시간 시작 불가</span>';
      } else if (!hasPass) {
        right = '<span class="slot-state">수강권 없음</span>';
      } else {
        right = '<button class="slot-cta" type="button" data-book-hour="' + s.start_hour + '">예약</button>';
      }
      const off = (s.past || !s.open || s.blocked || (span === 2 && !s.open_120 && !mine)) && !mine ? ' is-off' : '';
      const mineClass = mine === 'booked' ? ' is-mine' : '';
      return '<div class="slot-row' + off + (s.blocked ? ' is-blocked' : '') + mineClass + '">' +
        '<div class="slot-time">' + hh(s.start_hour) + '<span>– ' + hh(s.start_hour + (twoHourStart ? 2 : 1)) + '</span></div>' +
        '<div class="slot-prog">' + escapeHtml(s.label) + '</div>' +
        right +
      '</div>';
    }).join('');
  }

  function renderBookings() {
    const upcoming = $('#upcomingList');
    const upcomingEmpty = $('#upcomingEmpty');
    const upcomingNote = $('#upcomingNote');
    const history = $('#historyList');
    const historyEmpty = $('#historyEmpty');
    if (!upcoming || !history) return;

    const today = (state.overview && state.overview.today) || null;
    /* 회원의 '내 예약' 목록에는 수강권이 연결된 예약만 보여 줍니다.
       관리자가 수강권 없이 임의로 넣은 예약(pass_id null)은 회원 화면에 띄우지 않습니다. */
    const res = ((state.overview && state.overview.reservations) || []).filter((r) => !!r.pass_id);

    const up = res.filter((r) => r.status === 'booked' && (!today || r.slot_date >= today))
      .sort((a, b) => (a.slot_date + a.start_hour).localeCompare(b.slot_date + b.start_hour));
    const past = res.filter((r) => !(r.status === 'booked' && (!today || r.slot_date >= today)))
      .sort((a, b) => (b.slot_date + b.start_hour).localeCompare(a.slot_date + a.start_hour));

    if (upcomingNote) upcomingNote.textContent = up.length ? up.length + '건' : '';

    if (!up.length) {
      upcoming.innerHTML = '';
      if (upcomingEmpty) upcomingEmpty.hidden = false;
    } else {
      if (upcomingEmpty) upcomingEmpty.hidden = true;
      upcoming.innerHTML = up.map((r) => reservationCard(r, true)).join('');
    }

    if (!past.length) {
      if (historyEmpty) historyEmpty.hidden = false;
    } else {
      if (historyEmpty) historyEmpty.hidden = true;
    }

    state.historyPast = past;
    renderHistory();
  }

  /* ---- 훈련 기록 — 접기/펼치기 · 5개씩 페이지 · 삭제 ---- */
  function setHistoryOpen(open) {
    state.historyOpen = !!open;
    const body = $('#historyBody');
    const head = $('#historyToggle');
    if (body) body.hidden = !state.historyOpen;
    if (head) head.setAttribute('aria-expanded', state.historyOpen ? 'true' : 'false');
  }

  /* ---- 차량번호 — 접기/펼치기 (기본 접힘, 2026-12-31) ---- */
  function setCarOpen(open) {
    state.carOpen = !!open;
    const body = $('#carBody');
    const head = $('#carToggle');
    if (body) body.hidden = !state.carOpen;
    if (head) head.setAttribute('aria-expanded', state.carOpen ? 'true' : 'false');
  }

  function renderHistory() {
    const list = $('#historyList');
    const empty = $('#historyEmpty');
    const pager = $('#historyPager');
    const label = $('#historyPageLabel');
    const prev = $('#historyPrev');
    const next = $('#historyNext');
    const count = $('#historyCount');
    if (!list) return;

    const items = state.historyPast || [];
    if (count) count.textContent = items.length ? items.length + '건' : '0건';

    const pages = Math.max(1, Math.ceil(items.length / HISTORY_PAGE_SIZE));
    if (state.historyPage > pages) state.historyPage = pages;
    if (state.historyPage < 1) state.historyPage = 1;

    const start = (state.historyPage - 1) * HISTORY_PAGE_SIZE;
    const pageItems = items.slice(start, start + HISTORY_PAGE_SIZE);

    if (!items.length) {
      list.innerHTML = '';
      if (empty) empty.hidden = false;
    } else {
      if (empty) empty.hidden = true;
      list.innerHTML = pageItems.map((r) => reservationCard(r, false)).join('');
    }

    if (pager) pager.hidden = pages <= 1;
    if (label) label.textContent = state.historyPage + ' / ' + pages;
    if (prev) prev.disabled = state.historyPage <= 1;
    if (next) next.disabled = state.historyPage >= pages;
  }

  function shiftHistoryPage(delta) {
    const pages = Math.max(1, Math.ceil((state.historyPast || []).length / HISTORY_PAGE_SIZE));
    const nextPage = Math.min(pages, Math.max(1, state.historyPage + Number(delta || 0)));
    if (nextPage === state.historyPage) return;
    state.historyPage = nextPage;
    renderHistory();
  }

  async function hideHistoryItem(id) {
    if (!id || state.historyBusy) return;
    if (!window.confirm('이 훈련 기록을 삭제할까요?')) return;
    state.historyBusy = true;
    try {
      const res = await rpc('member_hide_reservation_history', { p_reservation_id: id });
      if (!res || !res.ok) {
        toast((res && res.message) || '삭제하지 못했습니다.');
        return;
      }
      const list = (state.overview && state.overview.reservations) || [];
      if (state.overview) {
        state.overview.reservations = list.filter((r) => String(r.id) !== String(id));
      }
      state.historyPast = (state.historyPast || []).filter((r) => String(r.id) !== String(id));
      toast((res && res.message) || '훈련 기록을 삭제했습니다.');
      renderBookings();
    } catch (err) {
      toast(authErrorText(err));
    } finally {
      state.historyBusy = false;
    }
  }

  function reservationCard(r, withCancel) {
    const sessionText = r.session_index && r.pass_total
      ? '총 ' + r.pass_total + '회 중 ' + r.session_index + '회째'
      : '';
    let action = '';
    if (withCancel) {
      action = r.can_cancel
        ? '<button class="btn-mini is-danger" type="button" data-cancel-res="' + escapeHtml(r.id) + '">취소</button>'
        : '<span class="badge">취소 불가</span>';
    } else {
      action = '<span class="badge ' + (STATUS_BADGE[r.status] || '') + '">' + escapeHtml(STATUS_LABEL[r.status] || r.status) + '</span>' +
        '<button class="btn-mini bk-del" type="button" data-hide-res="' + escapeHtml(r.id) + '">삭제</button>';
    }
    return '<div class="bk-card">' +
      '<div class="bk-date"><b>' + fmtDot(r.slot_date) + '</b><span>' + WEEKDAYS[r.weekday] + '</span></div>' +
      '<div class="bk-main">' +
        '<span class="bk-title">' + escapeHtml(r.label) + ' · ' + resRange(r) + '</span>' +
        (sessionText ? '<span class="bk-sub">' + escapeHtml(sessionText) + '</span>' : '') +
      '</div>' +
      '<div class="bk-actions">' + action + '</div>' +
    '</div>';
  }

  /* ---- 예약 대화상자 ---- */
  function openBookSheet(slot) {
    const sheet = $('#bookSheet');
    if (!sheet) return;
    state.bookingBusy = false;
    $('#bookSheetDate').textContent = fmtLong(slot.slot_date);
    $('#bookSheetTitle').textContent = hh(slot.start_hour) + ' 수업';
    setMsg($('#bookSheetMsg'), '');

    const programs = KIND_PROGRAMS[slot.slot_kind] || ['60'];
    const adminFree = isAdmin(state.profile);
    let html = '';
    let any = false;

    programs.forEach((program) => {
      const pass = usablePass(program);
      /* 자율 훈련은 2시간(120분) 단위입니다 — 두 시간이 이어서 열려 있어야 예약됩니다. */
      const duration = PROGRAM_HOURS[program] || 1;
      const isTwo = duration === 2;
      const roomOk = isTwo ? !!slot.open_120 : !!slot.open;
      const label = PROGRAM_LABEL[program];

      let reason = '';
      if (!pass && !adminFree) reason = '사용할 수 있는 수강권이 없습니다';
      else if (slot.blocked) reason = '예약이 차단된 시간입니다. 훈련소로 연락해 주세요';
      else if (slot.cutoff) reason = isFirstClassSlot(slot)
        ? '각 요일 첫 수업은 전날 밤 10시에 예약이 마감됩니다'
        : '수업 1시간 전이라 예약이 마감되었습니다';
      else if (!roomOk) reason = isTwo ? '두 시간 중 한 시간이 마감이거나 열려 있지 않습니다' : '정원이 찼습니다';
      const disabled = !!reason;
      if (!disabled) any = true;

      const passText = adminFree
        ? '수강권 없이 예약 (관리자)'
        : (pass ? '총 ' + pass.total + '회 중 ' + pass.used + '회 사용' + (Number(pass.booked) ? ' · 예약 ' + pass.booked + '회' : '') : '');

      html += '<button class="option-btn" type="button" ' + (disabled ? 'disabled' : '') +
        ' data-book-program="' + program + '" data-book-hour="' + slot.start_hour + '">' +
        '<strong>' + escapeHtml(label) + ' · ' + rangeLabel(slot.start_hour, duration) + '</strong>' +
        '<span>' + (reason ? escapeHtml(reason) : passText) + '</span>' +
      '</button>';
    });

    if (!any) {
      html += '<p class="sheet-note sheet-note-quiet">' +
        (adminFree ? '그 시간에는 자리가 없습니다.' : '수강권이 없거나 그 시간에 자리가 없습니다. 훈련소로 문의해 주세요.') +
        '</p>';
    }

    $('#bookSheetBody').innerHTML = html;
    openDialog(sheet);
  }

  async function bookSlot(program, startHour) {
    if (state.bookingBusy) return;
    const slot = slotsFor(state.selDate).find((s) => Number(s.start_hour) === Number(startHour));
    if (!slot) return;
    state.bookingBusy = true;
    const msg = $('#bookSheetMsg');
    setMsg(msg, '예약하는 중입니다…', true);

    try {
      const res = await rpc('book_slot', {
        p_date: slot.slot_date,
        p_start_hour: Number(startHour),
        p_program_type: program,
        p_pass_id: null,
        p_user_id: null
      });
      if (!res || !res.ok) {
        setMsg(msg, (res && res.message) || '예약하지 못했습니다.');
        state.bookingBusy = false;
        return;
      }
      $('#bookSheet').close();
      toast((res && res.message) || '예약했습니다.');
      await loadMyData();
      refreshActivityBadge();
    } catch (err) {
      setMsg(msg, authErrorText(err));
    } finally {
      state.bookingBusy = false;
    }
  }

  /* ---- 예약 취소 ---- */
  function openCancelSheet(id) {
    const r = ((state.overview && state.overview.reservations) || []).find((x) => String(x.id) === String(id));
    if (!r) return;
    state.pendingCancel = id;
    $('#cancelSheetTitle').textContent = fmtLong(r.slot_date) + ' ' + resRange(r);
    $('#cancelSheetBody').textContent = r.label + ' 예약을 취소합니다. 회차는 차감되지 않습니다.';
    openDialog($('#cancelSheet'));
  }

  async function confirmCancel() {
    const id = state.pendingCancel;
    if (!id) return;
    const btn = $('#cancelConfirmBtn');
    btn.disabled = true;
    try {
      const res = await rpc('cancel_my_reservation', { p_reservation_id: id });
      $('#cancelSheet').close();
      if (res && res.ok) {
        toast('예약을 취소했습니다.');
        await loadMyData();
        refreshActivityBadge();
      } else {
        toast((res && res.message) || '취소하지 못했습니다.');
      }
    } catch (err) {
      toast(authErrorText(err));
    } finally {
      btn.disabled = false;
      state.pendingCancel = null;
    }
  }

  /* ---------------------------------------------------------------- 가이드북 */
  function renderGuide() {
    if (state.route !== 'guide') return;
    const gate = $('#guideGate');
    const panel = $('#videosPanel');
    if (!gate || !panel) return;

    if (!state.configured) {
      gate.hidden = false; panel.hidden = true;
      $('#guideGateTitle').textContent = '연결 설정이 필요합니다';
      $('#guideGateBody').textContent = 'config.js의 Supabase 연결 정보를 채우면 가이드북이 열립니다.';
      return;
    }
    if (!state.authChecked) {
      gate.hidden = false; panel.hidden = true;
      $('#guideGateTitle').textContent = '확인 중입니다';
      $('#guideGateBody').textContent = '로그인 상태를 확인하고 있습니다.';
      return;
    }
    if (!state.user) {
      gate.hidden = false; panel.hidden = true;
      $('#guideGateTitle').textContent = '로그인이 필요합니다';
      $('#guideGateBody').textContent = '로그인하면 챕터별 훈련 영상을 볼 수 있습니다.';
      return;
    }
    if (state.profileState === 'loading' || state.profileState === 'idle') {
      gate.hidden = false; panel.hidden = true;
      $('#guideGateTitle').textContent = '확인 중입니다';
      $('#guideGateBody').textContent = '회원 정보를 불러오고 있습니다.';
      return;
    }
    if (!canUse(state.profile)) {
      gate.hidden = false; panel.hidden = true;
      $('#guideGateTitle').textContent = ui.pendingTitle || '승인 대기 중';
      $('#guideGateBody').textContent = ui.pendingBody || '';
      return;
    }

    gate.hidden = true;
    panel.hidden = false;
    $('#guideHello').innerHTML = '<strong>' + escapeHtml(displayName()) + '</strong>님, 오늘도 안전하게 훈련하세요.';
    if (!state.videos.length) loadVideos();
  }

  async function loadVideos() {
    if (!state.sb) return;
    try {
      const rows = await query(
        state.sb.from('videos')
          .select('id,chapter,title,description,video_url,sort_order,created_at')
          .order('sort_order', { ascending: true })
          .order('created_at', { ascending: true })
      );
      state.videos = rows || [];
    } catch (err) {
      state.videos = [];
      const empty = $('#videoEmpty');
      if (empty) {
        empty.hidden = false;
        empty.textContent = '영상을 불러오지 못했습니다. (' + err.message + ')';
      }
    }
    renderChapterChips();
    renderVideos();
    if (state.route === 'admin' && isAdmin(state.profile)) renderAdminVideos();
  }

  function renderChapterChips() {
    const box = $('#chapterChips');
    if (!box) return;
    const chapters = [];
    state.videos.forEach((v) => {
      const c = (v.chapter || '기타').trim();
      if (chapters.indexOf(c) === -1) chapters.push(c);
    });
    if (state.activeChapter !== '__all' && chapters.indexOf(state.activeChapter) === -1) {
      state.activeChapter = '__all';
    }
    let html = '<button class="chip' + (state.activeChapter === '__all' ? ' is-active' : '') +
      '" type="button" data-chapter="__all" role="tab">전체</button>';
    chapters.forEach((c) => {
      html += '<button class="chip' + (state.activeChapter === c ? ' is-active' : '') +
        '" type="button" data-chapter="' + escapeHtml(c) + '" role="tab">' + escapeHtml(c) + '</button>';
    });
    box.innerHTML = html;
  }

  function renderVideos() {
    const list = $('#videoList');
    const empty = $('#videoEmpty');
    if (!list) return;
    const items = state.videos.filter((v) => state.activeChapter === '__all' || ((v.chapter || '기타').trim() === state.activeChapter));

    if (!items.length) {
      list.innerHTML = '';
      if (empty) {
        empty.hidden = false;
        empty.textContent = state.videos.length
          ? '이 챕터에는 아직 영상이 없습니다.'
          : '아직 등록된 영상이 없습니다.';
      }
      return;
    }
    if (empty) empty.hidden = true;

    list.innerHTML = items.map((v) => {
      const info = parseVideoUrl(v.video_url);
      const thumb = info && info.thumb
        ? '<img src="' + escapeHtml(info.thumb) + '" alt="" loading="lazy" />'
        : '';
      const chapter = (v.chapter || '기타').trim();
      return '<article class="video-card" data-id="' + escapeHtml(v.id) + '">' +
        '<button class="video-head" type="button" aria-expanded="false">' +
          '<span class="video-thumb">' + thumb + '<span class="play" aria-hidden="true">▶</span></span>' +
          '<span class="video-meta">' +
            '<span class="video-chapter">' + escapeHtml(chapter) + '</span>' +
            '<span class="video-title">' + escapeHtml(v.title || '') + '</span>' +
            (v.description ? '<span class="video-desc">' + escapeHtml(v.description) + '</span>' : '') +
          '</span>' +
          '<span class="video-chevron" aria-hidden="true">▼</span>' +
        '</button>' +
        '<div class="video-body"></div>' +
      '</article>';
    }).join('');
  }

  function toggleVideoCard(card) {
    if (!card) return;
    const body = card.querySelector('.video-body');
    const head = card.querySelector('.video-head');
    const open = !card.classList.contains('is-open');

    $$('.video-card.is-open').forEach((other) => {
      if (other === card) return;
      other.classList.remove('is-open');
      const b = other.querySelector('.video-body');
      if (b) b.innerHTML = '';
      const h = other.querySelector('.video-head');
      if (h) h.setAttribute('aria-expanded', 'false');
    });

    card.classList.toggle('is-open', open);
    if (head) head.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (!open) { body.innerHTML = ''; return; }

    const id = card.getAttribute('data-id');
    const video = state.videos.find((v) => String(v.id) === String(id));
    if (!video) { body.innerHTML = ''; return; }
    const info = parseVideoUrl(video.video_url);
    if (!info) {
      body.innerHTML = '<p class="video-note">영상 주소를 재생할 수 없습니다. 훈련소로 문의해 주세요.</p>';
      return;
    }
    body.innerHTML = videoMarkup(info, video.title);
  }

  /* ---------------------------------------------------------------- 희망 수업 시간 설문 */
  /* 회원이 원하는 요일·시간대를 골라 제출하면 schedule_surveys 에 1인 1행으로 저장됩니다.
     테이블이 아직 Supabase에 없어도(PGRST205 · 42P01 · 404) 일반 예약 화면과 관리자 화면은
     그대로 동작하고, 설문 배너와 설문 결과 탭만 조용히 '준비 안 됨' 상태로 남습니다. */
  const SV_ICON_USERS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8.4" r="3.3"/><path d="M2.8 20c.5-3.6 3-5.6 6.2-5.6s5.7 2 6.2 5.6"/><circle cx="17.2" cy="9.4" r="2.5"/><path d="M16.4 14.7c2.4.3 4.2 1.9 4.8 4.7"/></svg>';
  const SV_ICON_CLOCK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.6"/><path d="M12 7.2V12l3.2 2"/></svg>';
  const SV_ICON_SWAP = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9.5h15l-3.4-3.4"/><path d="M20 14.5H5l3.4 3.4"/></svg>';

  function isMissingTableError(err) {
    if (!err) return false;
    const code = String(err.code || '');
    const msg = String(err.message || '');
    const status = Number(err.status || err.statusCode || 0);
    return code === 'PGRST205' || code === '42P01' || status === 404 ||
      /could not find the table|relation .* does not exist|schema cache/i.test(msg);
  }

  function surveyDayLabel(code) {
    const hit = SURVEY_DAYS.find((d) => d.code === code);
    return hit ? hit.label : '';
  }

  /* 저장된 슬롯을 정리 — 아는 요일·시각만 남기고 요일(월→일)·시각 순으로 정렬하며 중복을 뺍니다. */
  function normalizeSurveySlots(raw) {
    let list = raw;
    if (typeof list === 'string') {
      try { list = JSON.parse(list); } catch (err) { list = []; }
    }
    if (!Array.isArray(list)) return [];
    const seen = {};
    list.forEach((item) => {
      const m = String(item || '').trim().match(/^(mon|tue|wed|thu|fri|sat|sun)-(\d{2})$/);
      if (!m || SURVEY_HOURS.indexOf(m[2]) === -1) return;
      seen[m[1] + '-' + m[2]] = true;
    });
    const out = [];
    SURVEY_DAYS.forEach((d) => {
      SURVEY_HOURS.forEach((h) => {
        if (seen[d.code + '-' + h]) out.push(d.code + '-' + h);
      });
    });
    return out;
  }

  /* 선택한 시간대 요약 — 예) 화/목 19~21시 · 수 20시, 일 11시 (연속된 시각은 끝 다음 시로 표기) */
  function surveySlotsSummary(raw) {
    const slots = normalizeSurveySlots(raw);
    if (!slots.length) return '선택 없음';
    const byDay = {};
    slots.forEach((s) => {
      const parts = s.split('-');
      (byDay[parts[0]] = byDay[parts[0]] || []).push(Number(parts[1]));
    });
    const runs = [];
    const runMap = {};
    SURVEY_DAYS.forEach((d, di) => {
      const hours = byDay[d.code] || [];
      if (!hours.length) return;
      let i = 0;
      while (i < hours.length) {
        let j = i;
        while (j + 1 < hours.length && hours[j + 1] === hours[j] + 1) j += 1;
        const from = hours[i];
        const to = hours[j];
        const text = from === to ? from + '시' : from + '~' + (to + 1) + '시';
        if (!runMap[text]) {
          runMap[text] = { text: text, days: [], order: di * 1000 + from };
          runs.push(runMap[text]);
        }
        if (runMap[text].days.indexOf(d.label) === -1) runMap[text].days.push(d.label);
        i = j + 1;
      }
    });
    runs.sort((a, b) => a.order - b.order);
    return runs.map((r) => r.days.join('/') + ' ' + r.text).join(', ');
  }

  /* 가장 많이 선택된 시간대 문구 — 같은 시각이 여러 요일이면 "화·목 19시" */
  function topSlotText(topSlots) {
    const byHour = {};
    topSlots.forEach((s) => {
      const parts = s.split('-');
      (byHour[parts[1]] = byHour[parts[1]] || []).push(parts[0]);
    });
    const hours = Object.keys(byHour).sort();
    if (hours.length === 1) {
      const h = hours[0];
      const days = byHour[h].slice().sort((a, b) => {
        const ia = SURVEY_DAYS.findIndex((d) => d.code === a);
        const ib = SURVEY_DAYS.findIndex((d) => d.code === b);
        return ia - ib;
      }).map(surveyDayLabel);
      return days.join('·') + ' ' + Number(h) + '시';
    }
    return topSlots.map((s) => {
      const parts = s.split('-');
      return surveyDayLabel(parts[0]) + ' ' + Number(parts[1]) + '시';
    }).join(', ');
  }

  /* 한국 시간 기준 YYYY.MM.DD HH:mm */
  function surveyStamp(iso) {
    const d = new Date(iso);
    if (!d || isNaN(d.getTime())) return '';
    const k = new Date(d.getTime() + 9 * 3600 * 1000);
    const p = (n) => String(n).padStart(2, '0');
    return k.getUTCFullYear() + '.' + p(k.getUTCMonth() + 1) + '.' + p(k.getUTCDate()) +
      ' ' + p(k.getUTCHours()) + ':' + p(k.getUTCMinutes());
  }

  function surveyMonthText() {
    const k = new Date(Date.now() + 9 * 3600 * 1000);
    return k.getUTCFullYear() + '년 ' + (k.getUTCMonth() + 1) + '월';
  }

  /* ---- 회원: 배너 · 내 응답 불러오기 ---- */
  function ensureSurveyOwner() {
    const uid = (state.user && state.user.id) || '';
    if (state.survey.userId === uid) return;
    state.survey = { status: 'idle', row: null, userId: uid, attemptAt: 0 };
    state.surveyDraft = null;
  }

  function maybeLoadSurvey() {
    if (!state.sb || !state.user || !canUse(state.profile)) return;
    ensureSurveyOwner();
    const st = state.survey.status;
    if (st === 'loading' || st === 'missing') return;
    if ((st === 'ready' || st === 'error') && Date.now() - state.survey.attemptAt < 60000) return;
    loadSurvey();
  }

  async function loadSurvey() {
    if (!state.sb || !state.user) return;
    ensureSurveyOwner();
    const uid = state.user.id;
    state.survey.status = 'loading';
    state.survey.attemptAt = Date.now();
    let res;
    try {
      res = await state.sb.from('schedule_surveys')
        .select('user_id,member_name,slots,weekly_freq,note,updated_at')
        .eq('user_id', uid)
        .maybeSingle();
    } catch (err) {
      res = { error: err };
    }
    if (!state.user || state.user.id !== uid) return;
    const err = res && res.error;
    if (err) {
      state.survey.status = isMissingTableError(err) ? 'missing' : 'error';
      state.survey.row = null;
    } else {
      state.survey.status = 'ready';
      state.survey.row = (res && res.data) || null;
    }
    renderSurveyBanner();
  }

  function renderSurveyBanner() {
    const bar = $('#surveyBanner');
    if (!bar) return;
    const show = state.route === 'my' && !!state.user && state.profileState === 'ready' &&
      canUse(state.profile) && state.survey.status === 'ready';
    bar.hidden = !show;
    const view = $('#view-my');
    if (view) view.classList.toggle('has-survey', show);
    if (!show) return;
    const done = !!state.survey.row;
    bar.classList.toggle('is-done', done);
    const textEl = $('#surveyBannerText');
    const ctaEl = $('#surveyBannerCtaText');
    const btn = $('#surveyBannerBtn');
    if (textEl) textEl.textContent = done ? '설문 응답 완료' : '희망 수업 요일·시간대 설문 (' + SURVEY_DEADLINE_SHORT + ')';
    if (ctaEl) ctaEl.textContent = done ? '수정하기' : '참여하기';
    if (btn) btn.setAttribute('aria-label', done ? '희망 수업 시간 설문 응답 수정하기' : '희망 수업 시간 설문 참여하기');
  }

  /* ---- 회원: 설문 시트 ---- */
  function surveyGridHtml(selected) {
    const set = {};
    (selected || []).forEach((s) => { set[s] = true; });
    let html = '<span class="sv-grid-corner" aria-hidden="true"></span>';
    SURVEY_DAYS.forEach((d) => {
      const cls = 'sv-grid-day' + (d.code === 'sat' ? ' is-sat' : '') + (d.code === 'sun' ? ' is-sun' : '');
      html += '<span class="' + cls + '" data-day-head="' + d.code + '">' + d.label + '</span>';
    });
    SURVEY_HOURS.forEach((h) => {
      html += '<span class="sv-grid-time" aria-hidden="true">' + h + ':00</span>';
      SURVEY_DAYS.forEach((d) => {
        const key = d.code + '-' + h;
        const on = !!set[key];
        html += '<button class="sv-cell' + (on ? ' is-on' : '') + '" type="button" data-slot="' + key +
          '" aria-pressed="' + (on ? 'true' : 'false') + '" aria-label="' + d.label + '요일 ' + h + '시">' +
          SURVEY_CHECK_SVG + '</button>';
      });
    });
    return html;
  }

  function updateSurveySelectionUI() {
    const draft = state.surveyDraft;
    if (!draft) return;
    const set = {};
    draft.slots.forEach((s) => { set[s] = true; });
    $$('#surveyGrid .sv-cell').forEach((cell) => {
      const on = !!set[cell.getAttribute('data-slot')];
      cell.classList.toggle('is-on', on);
      cell.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    const dayHas = {};
    draft.slots.forEach((s) => { dayHas[s.split('-')[0]] = true; });
    $$('#surveyGrid .sv-grid-day').forEach((el) => {
      el.classList.toggle('has', !!dayHas[el.getAttribute('data-day-head')]);
    });
    const count = $('#surveySelCount');
    if (count) count.textContent = draft.slots.length + '칸 선택됨';
    $$('#surveyFreq .sv-fchip').forEach((chip) => {
      const on = chip.getAttribute('data-freq') === draft.freq;
      chip.classList.toggle('is-on', on);
      chip.setAttribute('aria-checked', on ? 'true' : 'false');
    });
  }

  function renderSurveySheet() {
    const grid = $('#surveyGrid');
    const draft = state.surveyDraft;
    if (!grid || !draft) return;
    grid.innerHTML = surveyGridHtml(draft.slots);
    const note = $('#surveyNote');
    if (note) note.value = draft.note || '';
    const submit = $('#surveySubmitBtn');
    if (submit) submit.textContent = state.survey.row ? '수정 저장하기' : '설문 제출하기';
    setMsg($('#surveyMsg'), '');
    updateSurveySelectionUI();
  }

  function toggleSurveySlot(slot) {
    const draft = state.surveyDraft;
    if (!draft) return;
    const idx = draft.slots.indexOf(slot);
    if (idx === -1) draft.slots.push(slot);
    else draft.slots.splice(idx, 1);
    setMsg($('#surveyMsg'), '');
    updateSurveySelectionUI();
  }

  function setSurveyFreq(freq) {
    const draft = state.surveyDraft;
    if (!draft || !SURVEY_FREQ_LABEL[freq]) return;
    draft.freq = freq;
    setMsg($('#surveyMsg'), '');
    updateSurveySelectionUI();
  }

  function openSurveySheet() {
    const dlg = $('#surveySheet');
    if (!dlg || !state.user) return;
    const row = state.survey.row;
    state.surveyDraft = {
      slots: row ? normalizeSurveySlots(row.slots) : [],
      freq: row && SURVEY_FREQ_LABEL[row.weekly_freq] ? row.weekly_freq : '',
      note: row && row.note ? String(row.note) : ''
    };
    renderSurveySheet();
    openDialog(dlg);
  }

  /* ---- 회원: 설문 시트 드래그-다운으로 닫기 ----
     상단 그립 바·헤더(닫기 버튼 제외)를 잡고 내리거나, 내부가 맨 위(scrollTop <= 0)일 때
     내용을 아래로 당기면 시트가 손가락을 따라 내려옵니다.
     90px 넘게 내리거나 빠르게 아래로 스와이프하면 닫히고, 짧으면 제자리로 돌아옵니다. */
  let resetSurveySheetDrag = null;

  function closeSurveySheet() {
    const dlg = $('#surveySheet');
    if (!dlg) return;
    if (resetSurveySheetDrag) resetSurveySheetDrag();
    if (dlg.open) dlg.close();
  }

  function initSurveySheetDrag() {
    const dlg = $('#surveySheet');
    if (!dlg) return;
    const inner = dlg.querySelector('.sheet-inner');
    if (!inner) return;

    const CLOSE_DIST = 90;      /* 이만큼 내리면 닫힘 (px) */
    const CLOSE_VEL = 0.5;      /* 이보다 빠른 아래 스와이프면 짧아도 닫힘 (px/ms) */
    const CLOSE_VEL_MIN = 24;   /* 빠른 스와이프로 인정할 최소 이동 (px) */
    const SLOP = 6;             /* 드래그로 인정하기 전 흔들림 (px) */
    const CLOSE_MS = 240;
    const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let drag = null;      /* { type, id, x, y, dy, active, handle, samples } */
    let settleTimer = 0;
    let dragSeq = 0;
    let closing = false;
    let lastDragEnd = 0;

    function inHandle(target) {
      return !!(target && target.closest && target.closest('.sv-grab, .sv-sheet-head'));
    }

    function clearVisual() {
      window.clearTimeout(settleTimer);
      dlg.classList.remove('is-dragging');
      dlg.style.transition = '';
      dlg.style.transform = '';
      dlg.style.removeProperty('--sv-dismiss');
    }

    if (resetSurveySheetDrag === null) {
      resetSurveySheetDrag = () => {
        drag = null;
        closing = false;
        dragSeq += 1;
        clearVisual();
      };
    }

    /* 짧은 드래그: 제자리로 부드럽게 복귀 */
    function settleBack() {
      dragSeq += 1;
      const seq = dragSeq;
      if (reducedMotion) { clearVisual(); return; }
      dlg.style.transition = 'transform .3s cubic-bezier(.22, 1, .36, 1)';
      dlg.style.transform = 'translate3d(0, 0, 0)';
      dlg.style.setProperty('--sv-dismiss', '0');
      settleTimer = window.setTimeout(() => {
        if (seq !== dragSeq || closing) return;
        clearVisual();
      }, 330);
    }

    /* 충분히 내렸거나 빠르게 스와이프: 아래로 흘려보내고 닫음 */
    function animateClose() {
      if (closing) return;
      closing = true;
      dragSeq += 1;
      const seq = dragSeq;
      if (reducedMotion) { closeSurveySheet(); return; }
      dlg.classList.remove('is-dragging');
      dlg.classList.add('is-closing');
      dlg.style.transition = 'transform ' + CLOSE_MS + 'ms cubic-bezier(.4, 0, .7, .2)';
      dlg.style.transform = 'translate3d(0, 110%, 0)';
      dlg.style.setProperty('--sv-dismiss', '1');
      settleTimer = window.setTimeout(() => {
        if (seq !== dragSeq) return;
        closeSurveySheet();
      }, CLOSE_MS);
    }

    function canStart(target) {
      if (closing || !dlg.open) return false;
      if (target && target.closest && target.closest('.sheet-close')) return false;
      if (target && target.closest && target.closest('textarea, input, select')) return false;
      return inHandle(target) || inner.scrollTop <= 0;
    }

    function begin(type, id, x, y, target) {
      if (!canStart(target)) { drag = null; return; }
      window.clearTimeout(settleTimer);
      dragSeq += 1;
      dlg.style.transition = 'none';
      drag = {
        type: type, id: id, x: x, y: y, dy: 0, active: false,
        handle: inHandle(target),
        startTop: inner.scrollTop,
        samples: [{ y: y, t: performance.now() }]
      };
    }

    function move(id, x, y, ev) {
      if (!drag || drag.id !== id) return;
      const dy = y - drag.y;
      const dx = x - drag.x;
      if (!drag.active) {
        /* 가로로 더 움직였거나 위로 밀면 이번 제스처는 드래그가 아닙니다 */
        if (Math.abs(dx) > SLOP && Math.abs(dx) > Math.abs(dy)) { drag = null; return; }
        if (dy < -SLOP) { drag = null; return; }
        if (dy <= SLOP) return;
        /* 내부가 스크롤된 상태에서 내용을 잡았다면 평소 스크롤에 맡깁니다 */
        if (!drag.handle && drag.startTop > 0) { drag = null; return; }
        drag.active = true;
        dlg.classList.add('is-dragging');
        dlg.style.transition = 'none';
      }
      if (ev && ev.cancelable) ev.preventDefault();
      const now = performance.now();
      drag.dy = Math.max(0, dy);
      drag.samples.push({ y: y, t: now });
      while (drag.samples.length > 1 && now - drag.samples[0].t > 120) drag.samples.shift();
      dlg.style.transform = 'translate3d(0, ' + drag.dy.toFixed(1) + 'px, 0)';
      dlg.style.setProperty('--sv-dismiss', String(Math.min(1, drag.dy / 320).toFixed(3)));
    }

    function end(id) {
      if (!drag || drag.id !== id) return;
      const d = drag;
      drag = null;
      if (!d.active) { dlg.style.transition = ''; return; }
      lastDragEnd = performance.now();
      const s = d.samples;
      let vel = 0;
      if (s.length >= 2) {
        const dt = s[s.length - 1].t - s[0].t;
        if (dt > 0) vel = (s[s.length - 1].y - s[0].y) / dt;
      }
      const shouldClose = d.dy > CLOSE_DIST || (vel >= CLOSE_VEL && d.dy >= CLOSE_VEL_MIN);
      if (shouldClose) animateClose();
      else settleBack();
    }

    /* 터치 — 그립 바·헤더는 touch-action: none, 내용은 맨 위에서 아래로 당길 때만 가로챕니다 */
    dlg.addEventListener('touchstart', (ev) => {
      if (!ev.touches || ev.touches.length !== 1) {
        if (drag && drag.active) { drag = null; settleBack(); } else { drag = null; }
        return;
      }
      const t = ev.touches[0];
      begin('touch', t.identifier, t.clientX, t.clientY, ev.target);
    }, { passive: true });
    dlg.addEventListener('touchmove', (ev) => {
      if (!drag || drag.type !== 'touch' || !ev.touches) return;
      let t = null;
      for (let i = 0; i < ev.touches.length; i++) {
        if (ev.touches[i].identifier === drag.id) { t = ev.touches[i]; break; }
      }
      if (!t) { drag = null; return; }
      move(drag.id, t.clientX, t.clientY, ev);
    }, { passive: false });
    dlg.addEventListener('touchend', (ev) => {
      if (!drag || drag.type !== 'touch' || !ev.changedTouches) return;
      for (let i = 0; i < ev.changedTouches.length; i++) {
        if (ev.changedTouches[i].identifier === drag.id) { end(drag.id); return; }
      }
    }, { passive: true });
    dlg.addEventListener('touchcancel', () => { if (drag && drag.type === 'touch') end(drag.id); }, { passive: true });

    /* 마우스 — 포인터로도 같은 드래그를 할 수 있습니다 */
    dlg.addEventListener('pointerdown', (ev) => {
      if (ev.pointerType !== 'mouse' || ev.button !== 0) return;
      begin('mouse', ev.pointerId, ev.clientX, ev.clientY, ev.target);
    });
    window.addEventListener('pointermove', (ev) => {
      if (!drag || drag.type !== 'mouse' || drag.id !== ev.pointerId) return;
      move(drag.id, ev.clientX, ev.clientY, ev);
    });
    window.addEventListener('pointerup', (ev) => {
      if (drag && drag.type === 'mouse' && drag.id === ev.pointerId) end(drag.id);
    });
    window.addEventListener('pointercancel', (ev) => {
      if (drag && drag.type === 'mouse' && drag.id === ev.pointerId) end(drag.id);
    });

    /* 드래그 끝에 따라오는 클릭으로 칸이 선택되지 않게 막습니다 */
    dlg.addEventListener('click', (ev) => {
      if (performance.now() - lastDragEnd < 350) {
        ev.preventDefault();
        ev.stopPropagation();
      }
    }, true);

    /* 닫기 버튼·바깥 탭 등 다른 경로로 닫혀도 흔적을 남기지 않습니다 */
    dlg.addEventListener('close', () => {
      drag = null;
      closing = false;
      dlg.classList.remove('is-closing');
      dragSeq += 1;
      clearVisual();
    });
  }

  async function submitSurvey() {
    if (state.surveySaving) return;
    const draft = state.surveyDraft;
    if (!draft || !state.sb || !state.user) return;
    const msg = $('#surveyMsg');
    if (!draft.slots.length) { setMsg(msg, '가능한 시간대를 한 칸 이상 선택해 주세요.'); return; }
    if (!draft.freq) { setMsg(msg, '희망 주 횟수를 골라 주세요.'); return; }

    const editing = !!state.survey.row;
    const noteEl = $('#surveyNote');
    const payload = {
      user_id: state.user.id,
      member_name: displayName(),
      slots: normalizeSurveySlots(draft.slots),
      weekly_freq: draft.freq,
      note: noteEl ? String(noteEl.value || '').trim().slice(0, 300) : '',
      updated_at: new Date().toISOString()
    };
    state.surveySaving = true;
    const btn = $('#surveySubmitBtn');
    if (btn) { btn.disabled = true; btn.textContent = '저장 중…'; }
    setMsg(msg, '');
    try {
      const res = await state.sb.from('schedule_surveys')
        .upsert(payload, { onConflict: 'user_id' })
        .select('user_id,member_name,slots,weekly_freq,note,updated_at')
        .maybeSingle();
      if (res && res.error) throw res.error;
      state.survey.status = 'ready';
      state.survey.attemptAt = Date.now();
      state.survey.row = (res && res.data) || payload;
      renderSurveyBanner();
      const dlg = $('#surveySheet');
      if (dlg && dlg.open) dlg.close();
      toast(editing ? '설문 응답을 수정했습니다.' : '설문 응답을 저장했습니다.');
    } catch (err) {
      if (isMissingTableError(err)) setMsg(msg, '설문 기능이 아직 준비되지 않았습니다. 잠시 후 다시 시도해 주세요.');
      else setMsg(msg, authErrorText(err));
    } finally {
      state.surveySaving = false;
      if (btn) { btn.disabled = false; btn.textContent = state.survey.row ? '수정 저장하기' : '설문 제출하기'; }
    }
  }

  /* ---- 관리자: 설문 결과 ---- */
  function surveyMemberList() {
    return (state.adminMembers || []).filter((m) => !isAdmin(m) && !isHiddenAccount(m));
  }

  function surveyRows() {
    const hidden = state.hiddenAccountIds || [];
    return ((state.adminSurvey && state.adminSurvey.rows) || []).filter((r) => {
      if (!r) return false;
      const id = String(r.user_id || '');
      if (id && hidden.indexOf(id) !== -1) return false;
      return true;
    });
  }

  function surveyNameOf(row) {
    const p = (state.adminMembers || []).find((m) => String(m.id) === String(row.user_id));
    const name = String((p && p.name) || row.member_name || '').trim();
    return name || '이름 없음';
  }

  async function loadAdminSurvey() {
    if (!state.sb || !isAdmin(state.profile)) return;
    if (state.adminSurveyLoading) return;
    state.adminSurveyLoading = true;
    if (!state.adminSurvey || state.adminSurvey.status !== 'ready') {
      state.adminSurvey = { status: 'loading', rows: [] };
    }
    renderAdminSurvey();
    try {
      await ensureAdminMembers(false);
      const res = await state.sb.from('schedule_surveys')
        .select('user_id,member_name,slots,weekly_freq,note,updated_at')
        .order('updated_at', { ascending: false });
      if (res && res.error) throw res.error;
      state.adminSurvey = { status: 'ready', rows: (res && res.data) || [] };
    } catch (err) {
      if (isMissingTableError(err)) state.adminSurvey = { status: 'missing', rows: [] };
      else state.adminSurvey = { status: 'error', rows: [], error: authErrorText(err) };
    } finally {
      state.adminSurveyLoading = false;
    }
    renderAdminSurvey();
  }

  function renderAdminSurvey() {
    if (state.route !== 'admin' || !isAdmin(state.profile)) return;
    const wrap = $('#adminSurvey');
    if (!wrap) return;
    const loadingEl = $('#surveyLoading');
    const setupEl = $('#surveySetup');
    const resultEl = $('#surveyResult');
    const csvBtn = $('#surveyCsvBtn');
    const period = $('#surveyPeriod');
    if (period) period.textContent = surveyMonthText() + ' · ' + SURVEY_DEADLINE_BADGE + ' 응답 받는 중';

    const s = state.adminSurvey;
    const status = s ? s.status : 'loading';
    const showSetup = status === 'missing' || status === 'error';
    const showResult = status === 'ready';
    if (loadingEl) loadingEl.hidden = status !== 'loading';
    if (setupEl) setupEl.hidden = !showSetup;
    if (resultEl) resultEl.hidden = !showResult;
    if (csvBtn) csvBtn.disabled = !showResult || surveyRows().length === 0;

    if (showSetup) {
      const title = $('#surveySetupTitle');
      const body = $('#surveySetupBody');
      if (status === 'missing') {
        if (title) title.textContent = '설문 테이블이 아직 없습니다';
        if (body) body.innerHTML = 'Supabase SQL Editor에서 <code>survey_schema.sql</code>을 실행해 주세요.';
      } else {
        if (title) title.textContent = '설문 결과를 불러오지 못했습니다';
        if (body) body.textContent = (s && s.error) || '잠시 후 다시 시도해 주세요.';
      }
      return;
    }
    if (!showResult) return;
    renderAdminSurveyBody();
  }

  function renderAdminSurveyBody() {
    const rows = surveyRows();
    const total = rows.length;
    const members = surveyMemberList();
    const memberCount = state.adminMembers ? members.length : null;

    /* 요일·시간대별 선택 인원 */
    const counts = {};
    SURVEY_DAYS.forEach((d) => SURVEY_HOURS.forEach((h) => { counts[d.code + '-' + h] = 0; }));
    rows.forEach((r) => {
      normalizeSurveySlots(r.slots).forEach((s) => { if (counts[s] != null) counts[s] += 1; });
    });
    let maxCount = 0;
    Object.keys(counts).forEach((k) => { if (counts[k] > maxCount) maxCount = counts[k]; });
    const topSlots = [];
    if (maxCount > 0) {
      SURVEY_DAYS.forEach((d) => SURVEY_HOURS.forEach((h) => {
        const k = d.code + '-' + h;
        if (counts[k] === maxCount) topSlots.push(k);
      }));
    }

    /* 희망 주 횟수 */
    const freqCounts = { '1': 0, '2': 0, flex: 0 };
    rows.forEach((r) => {
      const f = String(r.weekly_freq || '');
      if (freqCounts[f] != null) freqCounts[f] += 1;
    });
    let topFreq = '';
    let topFreqCount = 0;
    SURVEY_FREQ_ORDER.forEach((f) => {
      if (freqCounts[f] > topFreqCount) { topFreq = f; topFreqCount = freqCounts[f]; }
    });

    /* 요약 카드 3개 */
    const cardsEl = $('#surveyCards');
    if (cardsEl) {
      const pctOf = (n) => (total ? Math.round(n / total * 100) : 0);
      const freqPct = total ? Math.round(topFreqCount / total * 100) : 0;
      const stack = total ? (
        '<div class="sv-stack" aria-hidden="true">' +
          '<i class="s1" style="width:' + pctOf(freqCounts['1']) + '%"></i>' +
          '<i class="s2" style="width:' + pctOf(freqCounts['2']) + '%"></i>' +
          '<i class="s3" style="width:' + pctOf(freqCounts.flex) + '%"></i>' +
        '</div>' +
        '<div class="sv-legend-inline">' +
          '<span><i style="background:var(--sv-mustard)"></i>주 1회 ' + freqCounts['1'] + '</span>' +
          '<span><i style="background:var(--sv-terra)"></i>주 2회 ' + freqCounts['2'] + '</span>' +
          '<span><i style="background:var(--sv-stack-3)"></i>유동적 ' + freqCounts.flex + '</span>' +
        '</div>'
      ) : '';

      cardsEl.innerHTML =
        '<div class="sv-stat">' +
          '<span class="sv-ic is-must" aria-hidden="true">' + SV_ICON_USERS + '</span>' +
          '<p class="sv-lbl">참여 응답</p>' +
          '<p class="sv-val">응답 <span class="sv-em">' + total + '명</span></p>' +
          '<p class="sv-sub">' + (memberCount == null ? '전체 회원 수를 불러오지 못했습니다' : '전체 회원 ' + memberCount + '명 중') + '</p>' +
        '</div>' +
        '<div class="sv-stat">' +
          '<span class="sv-ic is-terr" aria-hidden="true">' + SV_ICON_CLOCK + '</span>' +
          '<p class="sv-lbl">최다 희망 시간</p>' +
          '<p class="sv-val">' + (topSlots.length
            ? '<span class="sv-em">' + escapeHtml(topSlotText(topSlots)) + '</span> <small>(' + maxCount + '명)</small>'
            : '—') + '</p>' +
          '<p class="sv-sub">' + (topSlots.length
            ? total + '명 중 ' + maxCount + '명이 선택'
            : '아직 응답이 없습니다') + '</p>' +
        '</div>' +
        '<div class="sv-stat">' +
          '<span class="sv-ic is-must" aria-hidden="true">' + SV_ICON_SWAP + '</span>' +
          '<p class="sv-lbl">희망 주 횟수</p>' +
          '<p class="sv-val">' + (topFreq
            ? SURVEY_FREQ_LABEL[topFreq] + ' <span class="sv-em">' + freqPct + '%</span>'
            : '—') + '</p>' +
          stack +
        '</div>';
    }

    /* 수요 히트맵 */
    const heatNote = $('#surveyHeatNote');
    if (heatNote) heatNote.textContent = total ? '응답 ' + total + '명 합계' : '응답 없음';
    const legend = $('#surveyLegend');
    if (legend) {
      legend.innerHTML = '<span>0</span><i class="lg1"></i><i class="lg2"></i><i class="lg3"></i>' +
        '<i class="lg4"></i><i class="lg5"></i><span>' + maxCount + '명</span>';
    }
    const heat = $('#surveyHeatmap');
    if (heat) {
      const rowMax = {};
      topSlots.forEach((s) => { rowMax[s.split('-')[1]] = true; });
      let html = '<span class="sv-hcorner" aria-hidden="true"></span>';
      SURVEY_DAYS.forEach((d) => {
        const cls = 'sv-hh' + (d.code === 'sat' ? ' is-sat' : '') + (d.code === 'sun' ? ' is-sun' : '');
        html += '<span class="' + cls + '" role="columnheader">' + d.label + '</span>';
      });
      SURVEY_HOURS.forEach((h) => {
        html += '<span class="sv-ht' + (rowMax[h] ? ' is-hot' : '') + '" role="rowheader">' + h + ':00</span>';
        SURVEY_DAYS.forEach((d) => {
          const n = counts[d.code + '-' + h] || 0;
          const ratio = maxCount ? n / maxCount : 0;
          const cls = ['sv-hc'];
          if (!n) {
            cls.push('is-zero');
          } else {
            cls.push('is-on');
            if (ratio >= 0.7) cls.push('is-hot');
            if (n === maxCount) cls.push('is-max');
          }
          const style = n ? ' style="--hm:' + Math.round(ratio * 100) + '%"' : '';
          html += '<span class="' + cls.join(' ') + '"' + style + ' role="cell" aria-label="' +
            d.label + '요일 ' + h + '시 ' + n + '명">' + n + '</span>';
        });
      });
      heat.innerHTML = html;
    }

    /* 회원별 응답 내역 */
    const listEl = $('#surveyRespList');
    const emptyEl = $('#surveyRespEmpty');
    const countEl = $('#surveyRespCount');
    if (countEl) countEl.textContent = '총 ' + total + '명';
    if (listEl) {
      if (!rows.length) {
        listEl.innerHTML = '';
        if (emptyEl) emptyEl.hidden = false;
      } else {
        if (emptyEl) emptyEl.hidden = true;
        listEl.innerHTML = rows.map((r) => {
          const name = surveyNameOf(r);
          const initial = String(name).trim().charAt(0) || '회';
          const freq = String(r.weekly_freq || '');
          const freqCls = freq === '1' ? 'p1' : (freq === '2' ? 'p2' : 'pf');
          const slots = normalizeSurveySlots(r.slots);
          const note = String(r.note || '').trim();
          return '<div class="sv-rrow">' +
            '<div class="sv-rmain">' +
              '<span class="sv-rav" aria-hidden="true">' + escapeHtml(initial) + '</span>' +
              '<span class="sv-rname">' + escapeHtml(name) + '</span>' +
              '<span class="sv-rdot" aria-hidden="true">·</span>' +
              '<span class="sv-rpill ' + freqCls + '">' + escapeHtml(SURVEY_FREQ_LABEL[freq] || '미선택') + '</span>' +
              '<span class="sv-rdot" aria-hidden="true">·</span>' +
              '<span class="sv-rtime">' + escapeHtml(surveySlotsSummary(slots)) + '</span>' +
              '<span class="sv-rcount">' + slots.length + '칸 선택</span>' +
            '</div>' +
            (note ? '<p class="sv-rnote"><b>요청사항</b> ' + escapeHtml(note) + '</p>' : '') +
            '<p class="sv-rdate">수정 ' + escapeHtml(surveyStamp(r.updated_at)) + '</p>' +
          '</div>';
        }).join('');
      }
    }
  }

  /* CSV 내보내기 — 엑셀에서 한글이 깨지지 않게 UTF-8 BOM 을 붙입니다. */
  function surveyCsvCell(value) {
    let s = String(value == null ? '' : value);
    if (/[",\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function exportSurveyCsv() {
    const rows = surveyRows();
    if (!rows.length) { toast('내보낼 설문 응답이 없습니다.'); return; }
    const header = ['이름', '희망 주 횟수', '선택 칸 수', '선택 시간대', '기타 요청사항', '수정일시'];
    const lines = [header.map(surveyCsvCell).join(',')];
    rows.forEach((r) => {
      const slots = normalizeSurveySlots(r.slots);
      lines.push([
        surveyNameOf(r),
        SURVEY_FREQ_LABEL[String(r.weekly_freq || '')] || '',
        String(slots.length),
        surveySlotsSummary(slots),
        String(r.note || '').replace(/\r?\n/g, ' ').trim(),
        surveyStamp(r.updated_at)
      ].map(surveyCsvCell).join(','));
    });
    const csv = '\uFEFF' + lines.join('\r\n') + '\r\n';
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const k = new Date(Date.now() + 9 * 3600 * 1000);
    const p = (n) => String(n).padStart(2, '0');
    const stamp = k.getUTCFullYear() + '-' + p(k.getUTCMonth() + 1) + '-' + p(k.getUTCDate());
    const a = document.createElement('a');
    a.href = url;
    a.download = '도립_희망수업시간_설문_' + stamp + '.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => { try { URL.revokeObjectURL(url); } catch (err) { /* 무시 */ } }, 1500);
    toast('CSV 파일을 내려받았습니다.');
  }

  /* ---------------------------------------------------------------- 관리자 */
  function renderAdmin() {
    if (state.route !== 'admin') return;
    const gate = $('#adminGate');
    const body = $('#adminBody');
    if (!gate || !body) return;

    const showGate = (title, text) => {
      gate.hidden = false;
      body.hidden = true;
      gate.querySelector('h3').textContent = title;
      gate.querySelector('p').textContent = text;
    };

    if (!state.user) { showGate('로그인이 필요합니다', '관리자 계정으로 로그인해 주세요.'); return; }
    if (state.profileState === 'loading' || state.profileState === 'idle') {
      showGate('확인 중입니다', '회원 정보를 불러오는 중입니다.'); return;
    }
    if (!isAdmin(state.profile)) { showGate('관리자 전용입니다', '관리자 계정으로 로그인해 주세요.'); return; }

    gate.hidden = true;
    body.hidden = false;
    if (state.adminTab === 'schedule') renderAdminDateStrip();
    switchAdminTab(state.adminTab);
    refreshPush();
    refreshActivityBadge();
  }

  function switchAdminTab(tab) {
    state.adminTab = ['schedule', 'members', 'videos', 'survey'].indexOf(tab) === -1 ? 'schedule' : tab;
    $$('[data-admin-tab]').forEach((el) => {
      const active = el.getAttribute('data-admin-tab') === state.adminTab;
      el.classList.toggle('is-active', active);
      el.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    const map = { schedule: '#adminSchedule', members: '#adminMembers', videos: '#adminVideos', survey: '#adminSurvey' };
    Object.keys(map).forEach((key) => {
      const el = $(map[key]);
      if (el) el.hidden = key !== state.adminTab;
    });

    if (state.adminTab === 'schedule') {
      if (!state.adminDate) state.adminDate = (state.overview && state.overview.today) || toIso(new Date());
      const input = $('#adminDate');
      if (input && input.value !== state.adminDate) input.value = state.adminDate;
      loadAdminDay();
    }
    if (state.adminTab === 'members') loadAdminMembers();
    if (state.adminTab === 'videos') { loadVideos(); renderAdminVideos(); }
    if (state.adminTab === 'survey') loadAdminSurvey();
  }

  async function loadAdminDay() {
    if (!state.sb || !isAdmin(state.profile)) return;
    if (state.adminLoading) return;
    if (!state.adminDate) state.adminDate = toIso(new Date());
    state.adminLoading = true;
    state.adminError = '';
    const list = $('#adminSlotList');
    if (list) list.innerHTML = '<p class="empty">불러오는 중입니다…</p>';

    try {
      const today = (state.overview && state.overview.today) || toIso(new Date());
      const [day, blocks] = await Promise.all([
        rpc('admin_day_schedule', { p_date: state.adminDate }),
        rpc('admin_list_blocked_slots', { p_from: today }).catch(() => null)
      ]);
      if (day && day.ok) state.adminDay = day;
      else state.adminDay = null;
      if (Array.isArray(blocks)) state.adminBlocks = blocks;
    } catch (err) {
      state.adminError = authErrorText(err);
    } finally {
      state.adminLoading = false;
    }
    renderAdminDateStrip();
    renderAdminDay();
    renderBlockedList();
    if (state.adminError) toast(state.adminError);
  }

  /* 브레이크 타임 13:00~17:00 — 예약 현황을 오전·오후로 나누는 기준 시(hour) */
  const BREAK_START_HOUR = 13;

  /* 하루치 슬롯에서 실제 예약만 모읍니다(취소 제외).
     120분 수업·연속 시간 칸처럼 같은 예약이 여러 슬롯에 걸쳐 있어도 한 번만 셉니다. */
  function dayActiveReservations(slots) {
    const seen = {};
    const list = [];
    (slots || []).forEach((s) => {
      ((s && s.reservations) || []).forEach((r) => {
        if (!r || r.status === 'canceled' || r.status === 'cancelled') return;
        const id = String(r.id);
        if (seen[id]) return;
        seen[id] = true;
        list.push(r);
      });
    });
    return list;
  }

  function renderAdminDay() {
    const list = $('#adminSlotList');
    const empty = $('#adminSlotEmpty');
    if (!list) return;

    const day = state.adminDay;
    const dayBlockBtn = $('#adminBlockDayBtn');
    const blockNote = $('#adminBlockNote');
    if (!day) {
      list.innerHTML = '';
      if (empty) { empty.hidden = false; empty.textContent = '현황을 불러오지 못했습니다.'; }
      if (dayBlockBtn) dayBlockBtn.disabled = true;
      if (blockNote) blockNote.textContent = '';
      return;
    }

    const slots = day.slots || [];
    const blockedAll = !!day.blocked_all_day;
    if (dayBlockBtn) {
      dayBlockBtn.disabled = false;
      dayBlockBtn.textContent = blockedAll ? '전체 차단 해제' : '이 날 전체 차단';
      dayBlockBtn.classList.toggle('btn-danger', blockedAll);
    }
    if (blockNote) {
      blockNote.textContent = blockedAll ? '전체 예약이 차단되어 있습니다.' : '';
    }
    const dayRes = dayActiveReservations(slots);
    const morningRes = dayRes.filter((r) => (Number(r.start_hour) || 0) < BREAK_START_HOUR);
    const afternoonRes = dayRes.filter((r) => (Number(r.start_hour) || 0) >= BREAK_START_HOUR);
    const totalCount = dayRes.length;
    /* 아직 「예약됨」인 예약만(여러 시간 칸에 걸친 같은 예약은 한 번만) —
       오전·오후 전체 출석 버튼을 보여 줄지 정합니다. 기준 시각(BREAK_START_HOUR)은
       바로 위 '오전 X · 오후 Y' 숫자와 같은 기준입니다. */
    const bookedDayRes = dayRes.filter((r) => r.status === 'booked');
    const bookedAm = bookedDayRes.filter((r) => (Number(r.start_hour) || 0) < BREAK_START_HOUR);
    const bookedPm = bookedDayRes.filter((r) => (Number(r.start_hour) || 0) >= BREAK_START_HOUR);

    if (!slots.length) {
      list.innerHTML = '';
      if (empty) { empty.hidden = false; empty.textContent = '이 날은 수업이 없습니다.'; }
      return;
    }
    if (empty) empty.hidden = true;

    /* 그 날 1:1 예약(취소 제외) — private 칸의 reservations 에서 한 번만 모읍니다.
       일반 시간표 칸의 '1:1 수업 있음 (~13:30)' 종료 시각을 읽는 데 씁니다. */
    const privateResList = [];
    const privateResSeen = {};
    slots.forEach((s) => {
      if (!s || s.slot_kind !== 'private') return;
      ((s.reservations) || []).forEach((r) => {
        if (!r || r.status === 'canceled' || r.status === 'cancelled') return;
        const id = String(r.id);
        if (privateResSeen[id]) return;
        privateResSeen[id] = true;
        privateResList.push(r);
      });
    });
    const privateEndsForHour = (hour) => {
      const hourStart = (Number(hour) || 0) * 60;
      const hourEnd = hourStart + 60;
      const ends = [];
      privateResList.forEach((r) => {
        if (resStartMin(r) < hourEnd && hourStart < resEndMin(r)) {
          const t = mmText(resEndMin(r));
          if (ends.indexOf(t) === -1) ends.push(t);
        }
      });
      return ends;
    };

    const slotCardHtml = (s) => {
      const people = (s.reservations || []).map((r) => {
        // 1:1 수업은 10:30처럼 분 단위로 시작할 수 있습니다.
        const rStart = resStartMin(r);
        const slotStart = (Number(s.start_hour) || 0) * 60 + (Number(s.start_minute) || 0);
        const isStart = rStart >= slotStart && rStart < slotStart + 60;
        const isPrivateRes = r.program_type === 'private';
        const sessionText = r.session_index && r.pass_total
          ? r.session_index + '/' + r.pass_total + '회'
          : (r.pass_total == null ? '수강권 없이' : '');
        const carText = r.car_number ? ' · 차량 ' + escapeHtml(r.car_number) : '';
        const actions = statusActions(r);
        const timeMeta = isPrivateRes
          ? (isStart ? ' · ' + resRange(r) : ' · 계속 (~' + mmText(resEndMin(r)) + ')')
          : (isStart
              ? (resDurationMin(r) > 60 ? ' · ' + resRange(r) : '')   /* 자율 훈련·120분은 '17:00 – 19:00' */
              : ' · ' + hh(r.start_hour) + '부터' + (resDurationMin(r) > 60 ? ' (~' + mmText(resEndMin(r)) + ')' : ''));
        return '<div class="aperson">' +
          '<div class="ap-line">' +
            '<button class="ap-name ap-name-btn" type="button" data-member-pass="' + escapeHtml(r.user_id) + '"' +
              ' aria-label="' + escapeHtml(r.name) + ' 님 수강권 열기">' +
              '<span class="ap-name-text">' + escapeHtml(r.name) + '</span>' +
              '<span class="ap-name-go" aria-hidden="true">›</span>' +
            '</button>' +
            '<span class="badge ' + (STATUS_BADGE[r.status] || '') + '">' + escapeHtml(STATUS_LABEL[r.status] || r.status) + '</span>' +
            '<span class="ap-meta">' + escapeHtml(r.label) + timeMeta + '</span>' +
          '</div>' +
          '<div class="ap-line ap-line-foot">' +
            '<span class="ap-meta">' + escapeHtml(sessionText) + carText + '</span>' +
            '<div class="ap-actions">' + actions + '</div>' +
          '</div>' +
        '</div>';
      }).join('');

      const full = Number(s.load) >= Number(s.capacity);
      const blocked = !!s.blocked;
      const isPrivate = s.slot_kind === 'private';
      const privateTaken = !isPrivate && !!s.private_blocked;
      const bookedIds = bookedIdsOfSlot(s);
      const attendAll = bookedIds.length
        ? '<button class="btn-mini is-ok" type="button" data-attend-all-slot="' + escapeHtml(slotKeyOf(s)) + '">전체 출석</button>'
        : '';
      const blockBtn = isPrivate ? '' :
        '<button class="btn-mini' + (blocked ? ' is-warn' : '') + '" type="button"' +
        ' data-block-hour="' + s.start_hour + '"' +
        (blocked && s.blocked_reason ? ' title="' + escapeHtml(s.blocked_reason) + '"' : '') + '>' +
        (blocked ? '차단 해제' : '예약 차단') + '</button>';
      const manualBtn = (isPrivate || privateTaken) ? '' :
        '<button class="btn-mini" type="button" data-manual-hour="' + s.start_hour + '">+ 예약</button>';
      const privateEnds = privateTaken ? privateEndsForHour(s.start_hour) : [];
      const progNote = (blocked ? ' · 차단' : '') +
        (privateTaken ? ' · 1:1 수업 있음' + (privateEnds.length ? ' (~' + privateEnds.join(', ~') + ')' : '') : '');
      return '<div class="aslot' + (people ? '' : ' is-empty') + (blocked ? ' is-blocked' : '') +
          (isPrivate ? ' is-private' : '') + '">' +
        '<div class="aslot-head">' +
          '<span class="aslot-time">' + mmText((Number(s.start_hour) || 0) * 60 + (Number(s.start_minute) || 0)) + '</span>' +
          '<span class="aslot-prog' + (blocked ? ' is-blocked' : '') + (isPrivate ? ' is-private' : '') + '">' +
            escapeHtml(s.label) + progNote + '</span>' +
          '<span class="aslot-count' + (full ? ' is-full' : '') + '"><b>' + s.load + '</b> / ' + s.capacity + '명</span>' +
          '<div class="aslot-actions">' + attendAll + blockBtn + manualBtn +
          '</div>' +
        '</div>' + people +
      '</div>';
    };

    const morningSlots = slots.filter((s) => (Number(s.start_hour) || 0) < BREAK_START_HOUR);
    const afternoonSlots = slots.filter((s) => (Number(s.start_hour) || 0) >= BREAK_START_HOUR);
    /* 구역 머리글 한 줄(구역 이름 + 오른쪽 끝의 작은 전체 출석 버튼) —
       '오전 · N명' 줄과 '오후 · N명' 줄이 같은 모양을 씁니다. */
    const periodBtn = (key, label, count) => count
      ? '<button class="attend-all-period" type="button" data-attend-all-period="' + key + '">' +
          label + ' 전체 출석 <b>(' + count + ')</b></button>'
      : '';
    const sectionHead = (titleHtml, tailHtml) =>
      '<div class="slot-section-head">' +
        '<span class="slot-section-title">' + titleHtml + '</span>' +
        (tailHtml || '') +
      '</div>';
    /* 맨 위 요약 줄 — '총 예약 N명'은 그대로 두고, 오전·오후 인원은 옆에 괄호 속에
       작게 씁니다(.slot-summary-sub). 이 줄에는 버튼을 두지 않습니다.
       '오전 전체 출석' 버튼은 바로 아래 '오전 · X명' 머리글 오른쪽 끝에 붙습니다
       (브레이크 타임 아래 '오후 · Y명' 줄과 같은 모양). */
    const totalHead =
      '<div class="slot-summary">' +
        '<span class="slot-summary-title">총 예약 <b>' + totalCount + '</b>명</span>' +
        '<span class="slot-summary-sub">(오전 ' + morningRes.length + ' · 오후 ' + afternoonRes.length + ')</span>' +
      '</div>';
    const parts = [];
    if (slots.length) parts.push(totalHead);
    if (morningSlots.length || bookedAm.length) {
      parts.push(sectionHead('오전 · <b>' + morningRes.length + '</b>명', periodBtn('am', '오전', bookedAm.length)));
    }
    if (morningSlots.length) {
      parts.push(morningSlots.map(slotCardHtml).join(''));
    }
    if (morningSlots.length && afternoonSlots.length) {
      parts.push('<div class="slot-break" role="separator" aria-label="브레이크 타임 13시부터 17시">' +
        '<span>브레이크 타임 (13:00~17:00)</span></div>');
    }
    if (afternoonSlots.length || bookedPm.length) {
      parts.push(sectionHead('오후 · <b>' + afternoonRes.length + '</b>명', periodBtn('pm', '오후', bookedPm.length)));
      if (afternoonSlots.length) parts.push(afternoonSlots.map(slotCardHtml).join(''));
    }
    list.innerHTML = parts.join('');
    applyAdminDayFocus(list);
  }

  /* 예약 알림에서 온 경우 — 그 회원의 예약 행(취소 등으로 없으면 그 시간대 칸)을
     강조하고 그 자리로 스크롤합니다. */
  function applyAdminDayFocus(root) {
    const f = state.adminFocus;
    if (!f || f.member || !root) return;
    if (f.date && state.adminDate !== f.date) return;
    let target = null;
    if (f.name) {
      target = $$('.aperson', root).find((row) => {
        const nameEl = row.querySelector('.ap-name-text');
        return nameEl && nameEl.textContent.trim() === f.name;
      }) || null;
    }
    if (!target && f.hour !== null) {
      const want = [mmText(f.hour * 60 + (f.minute || 0)), mmText(f.hour * 60)];
      target = $$('.aslot', root).find((slot) => {
        const timeEl = slot.querySelector('.aslot-time');
        return timeEl && want.indexOf(timeEl.textContent.trim()) !== -1;
      }) || null;
    }
    if (!target) return;
    state.adminFocus = null;
    target.classList.add('is-focus');
    if (target.scrollIntoView) {
      try { target.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (err) { /* 무시 */ }
    }
  }

  /* ---- 예약 차단 ---- */
  function adminBlocks() {
    return Array.isArray(state.adminBlocks) ? state.adminBlocks : [];
  }

  function blockTimeText(hour) {
    return (hour === null || hour === undefined || hour === '') ? '종일' : hh(hour);
  }

  function blockDayText(iso) {
    return String(iso).slice(0, 10).replace(/-/g, '.') + ' (' + WEEKDAYS[weekdayOf(iso)] + ')';
  }

  function renderBlockedList() {
    const list = $('#blockedList');
    const empty = $('#blockedEmpty');
    const count = $('#blockCount');
    if (!list) return;
    const rows = adminBlocks();
    if (count) count.textContent = rows.length ? rows.length + '건' : '';

    if (!rows.length) {
      list.innerHTML = '';
      if (empty) empty.hidden = false;
      return;
    }
    if (empty) empty.hidden = true;

    list.innerHTML = rows.map((b) => {
      const allDay = b.hour === null || b.hour === undefined;
      return '<div class="block-row' + (allDay ? ' is-allday' : '') + '">' +
        '<div class="block-main">' +
          '<b>' + escapeHtml(blockDayText(b.block_date)) + ' · ' + blockTimeText(b.hour) + '</b>' +
          (b.reason ? '<span>' + escapeHtml(b.reason) + '</span>' : '') +
        '</div>' +
        '<button class="btn-mini is-danger" type="button" data-unblock-date="' + escapeHtml(String(b.block_date).slice(0, 10)) + '"' +
          ' data-unblock-hour="' + (allDay ? '' : b.hour) + '">해제</button>' +
      '</div>';
    }).join('');
  }

  async function setAdminBlock(dateIso, hour, blocked, reason) {
    if (!dateIso) return false;
    try {
      const res = await rpc('admin_set_block_slot', {
        p_date: String(dateIso).slice(0, 10),
        p_hour: (hour === '' || hour === null || hour === undefined) ? null : Number(hour),
        p_blocked: !!blocked,
        p_reason: reason || null
      });
      if (!res || !res.ok) {
        toast((res && res.message) || '바꾸지 못했습니다.');
        return false;
      }
      toast(res.message || (blocked ? '예약을 차단했습니다.' : '차단을 해제했습니다.'));
      return true;
    } catch (err) {
      toast(authErrorText(err));
      return false;
    }
  }

  async function toggleSlotBlock(slot) {
    if (!slot) return;
    const dateIso = slot.slot_date || state.adminDate;
    if (slot.blocked) {
      if (await setAdminBlock(dateIso, slot.start_hour, false, null)) await loadAdminDay();
      return;
    }
    const people = Number(slot.load) || 0;
    if (people > 0) {
      const ok = await askConfirm({
        eyebrow: '예약 차단',
        title: hh(slot.start_hour) + ' 시간을 차단할까요?',
        body: '이미 예약 ' + people + '명이 있습니다. 예약은 그대로 두고 새 예약만 차단합니다.',
        okText: '차단',
        danger: true
      });
      if (!ok) return;
    }
    if (await setAdminBlock(dateIso, slot.start_hour, true, slot.blocked_reason || null)) await loadAdminDay();
  }

  async function toggleDayBlock() {
    const day = state.adminDay;
    const dateIso = state.adminDate || (day && day.date);
    if (!dateIso) return;
    if (day && day.blocked_all_day) {
      if (await setAdminBlock(dateIso, null, false, null)) await loadAdminDay();
      return;
    }
    const total = ((day && day.slots) || []).reduce((n, s) => n + (Number(s.load) || 0), 0);
    if (total > 0) {
      const ok = await askConfirm({
        eyebrow: '예약 차단',
        title: fmtLong(dateIso) + '을 전체 차단할까요?',
        body: '이미 예약 ' + total + '명이 있습니다. 예약은 그대로 두고 그 날의 새 예약만 차단합니다.',
        okText: '전체 차단',
        danger: true
      });
      if (!ok) return;
    }
    if (await setAdminBlock(dateIso, null, true, null)) await loadAdminDay();
  }

  async function submitBlockPanel() {
    const dateEl = $('#blockDate');
    const hourEl = $('#blockHour');
    const reasonEl = $('#blockReason');
    const msg = $('#blockMsg');
    const btn = $('#blockAddBtn');
    const dateIso = dateEl ? dateEl.value : '';
    if (!dateIso) { setMsg(msg, '날짜를 골라 주세요.'); return; }
    if (btn) btn.disabled = true;
    setMsg(msg, '저장하는 중입니다…', true);
    try {
      const ok = await setAdminBlock(dateIso, hourEl ? hourEl.value : '', true, reasonEl ? reasonEl.value.trim() : '');
      if (ok) {
        setMsg(msg, '');
        if (reasonEl) reasonEl.value = '';
        state.adminDate = dateIso;
        const input = $('#adminDate');
        if (input) input.value = dateIso;
        await loadAdminDay();
      } else {
        setMsg(msg, '차단하지 못했습니다. 다시 시도해 주세요.');
      }
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function initBlockPanel() {
    const hourSel = $('#blockHour');
    if (hourSel && !hourSel.options.length) {
      let html = '<option value="">종일</option>';
      for (let h = 9; h <= 21; h++) html += '<option value="' + h + '">' + hh(h) + '</option>';
      hourSel.innerHTML = html;
    }
    const dateEl = $('#blockDate');
    if (dateEl && !dateEl.value) dateEl.value = toIso(new Date());
  }

  /* 시간 칸 하나를 가리키는 열쇠 — 같은 시(時)에 일반 칸과 1:1 칸이 함께 있을 수 있어
     (10:00 일반 + 10:30 1:1, 11:00 일반 + 11:00 1:1 계속) 시·분·종류까지로 구분합니다. */
  function slotKeyOf(slot) {
    return (Number(slot && slot.start_hour) || 0) + ':' +
      (Number(slot && slot.start_minute) || 0) + ':' + ((slot && slot.slot_kind) || '');
  }

  function findAdminSlot(key) {
    const slots = (state.adminDay && state.adminDay.slots) || [];
    return slots.find((s) => slotKeyOf(s) === key) || null;
  }

  /* 시간대 안에서 아직 「예약」 상태인 예약 id (중복 제거) */
  function bookedIdsOfSlot(slot) {
    const ids = [];
    ((slot && slot.reservations) || []).forEach((r) => {
      if (!r || r.status !== 'booked') return;
      const id = String(r.id);
      if (ids.indexOf(id) === -1) ids.push(id);
    });
    return ids;
  }

  function statusActions(r) {
    const buttons = [];
    if (r.status === 'booked') {
      buttons.push('<button class="btn-mini is-ok" type="button" data-status="attended" data-res="' + escapeHtml(r.id) + '">출석</button>');
      buttons.push('<button class="btn-mini is-warn" type="button" data-status="noshow" data-res="' + escapeHtml(r.id) + '">노쇼</button>');
      buttons.push('<button class="btn-mini is-danger" type="button" data-status="canceled" data-res="' + escapeHtml(r.id) + '">취소</button>');
    } else if (r.status === 'attended') {
      buttons.push('<button class="btn-mini" type="button" data-status="booked" data-res="' + escapeHtml(r.id) + '">복구</button>');
      buttons.push('<button class="btn-mini is-warn" type="button" data-status="noshow" data-res="' + escapeHtml(r.id) + '">노쇼</button>');
      buttons.push('<button class="btn-mini is-danger" type="button" data-status="canceled" data-res="' + escapeHtml(r.id) + '">취소</button>');
    } else if (r.status === 'noshow') {
      buttons.push('<button class="btn-mini" type="button" data-status="booked" data-res="' + escapeHtml(r.id) + '">복구</button>');
      buttons.push('<button class="btn-mini is-ok" type="button" data-status="attended" data-res="' + escapeHtml(r.id) + '">출석</button>');
      buttons.push('<button class="btn-mini is-danger" type="button" data-status="canceled" data-res="' + escapeHtml(r.id) + '">취소</button>');
    }
    return buttons.join('');
  }

  async function setReservationStatus(id, status) {
    const label = STATUS_LABEL[status] || status;
    const ok = await askConfirm({
      eyebrow: '예약 처리',
      title: status === 'canceled' ? '예약을 취소할까요?' : (status === 'noshow' ? '노쇼로 차감할까요?' : label + '으로 바꿀까요?'),
      body: status === 'noshow'
        ? '노쇼는 회차 1회가 차감됩니다. 수강권 사용 회차가 1회 늘어납니다.'
        : (status === 'booked' ? '차감했던 회차를 되돌리고 예약 상태로 되돌립니다.' : '예약자에게 따로 알려 주세요.'),
      okText: label,
      danger: status === 'canceled' || status === 'noshow'
    });
    if (!ok) return;

    try {
      const res = await rpc('admin_set_reservation_status', { p_reservation_id: id, p_status: status });
      if (res && res.ok) {
        toast('상태를 「' + label + '」로 바꿨습니다.');
        await loadAdminDay();
        if (state.adminMembers) loadAdminMembers(true);
      } else {
        toast((res && res.message) || '바꾸지 못했습니다.');
      }
    } catch (err) {
      toast(authErrorText(err));
    }
  }

  /* ---- 시간대 전체 출석 ---- */
  async function attendAllInSlot(slotKey) {
    const day = state.adminDay;
    if (!day) return;
    const slot = findAdminSlot(slotKey);
    if (!slot) return;

    const ids = bookedIdsOfSlot(slot);
    if (!ids.length) {
      toast('출석 처리할 예약이 없습니다.');
      return;
    }

    const slotLabel = mmText((Number(slot.start_hour) || 0) * 60 + (Number(slot.start_minute) || 0));
    const ok = await askConfirm({
      eyebrow: '전체 출석',
      title: slotLabel + ' 예약 ' + ids.length + '명을 모두 출석 처리할까요?',
      body: '아직 오지 않은 회원이 있으면 처리 후 「노쇼」로 따로 바꿔 주세요. 잘못 처리했을 때는 회원별로 「복구」를 눌러 되돌릴 수 있습니다.',
      okText: '전체 출석'
    });
    if (!ok) return;

    let done = 0;
    const failed = [];
    for (const id of ids) {
      try {
        const res = await rpc('admin_set_reservation_status', { p_reservation_id: id, p_status: 'attended' });
        if (res && res.ok) done += 1;
        else failed.push((res && res.message) || '알 수 없는 오류');
      } catch (err) {
        failed.push(authErrorText(err));
      }
    }

    if (!failed.length) {
      toast(done + '명을 출석으로 처리했습니다.');
    } else if (done) {
      toast(done + '명을 출석으로 처리했고, ' + failed.length + '명은 바꾸지 못했습니다. (' + failed[0] + ')');
    } else {
      toast('출석으로 바꾸지 못했습니다. ' + failed[0]);
    }

    await loadAdminDay();
    if (state.adminMembers) loadAdminMembers(true);
  }

  /* ---- 오전/오후 전체 출석 ---- */
  async function attendAllInPeriod(period) {
    const day = state.adminDay;
    if (!day) return;
    const isAm = period !== 'pm';
    const periodLabel = isAm ? '오전' : '오후';

    /* 그 날 모든 시간 칸(일반·1:1·계속 칸 포함)에서 아직 「예약됨」인 예약을 한 번씩만 모읍니다.
       여러 시간에 걸친 예약(예: 10:30~13:30 1:1 수업)은 시작 시각(start_hour)으로만
       오전·오후를 가르므로 오전에 한 번만 들어가고 오후에는 들어가지 않습니다. */
    const ids = dayActiveReservations(day.slots || [])
      .filter((r) => r.status === 'booked')
      .filter((r) => isAm
        ? (Number(r.start_hour) || 0) < BREAK_START_HOUR
        : (Number(r.start_hour) || 0) >= BREAK_START_HOUR)
      .map((r) => String(r.id));
    if (!ids.length) {
      toast('출석 처리할 예약이 없습니다.');
      return;
    }

    const today = (state.overview && state.overview.today) || toIso(new Date());
    const dayIso = String(day.date || state.adminDate || '').slice(0, 10);
    const d = parseIso(dayIso);
    const isToday = dayIso === today;
    const dayLabel = isToday
      ? '오늘'
      : (d ? (d.getMonth() + 1) + '/' + String(d.getDate()).padStart(2, '0') : '');

    const ok = await askConfirm({
      eyebrow: periodLabel + ' 전체 출석',
      title: dayLabel + ' ' + periodLabel + ' 예약 ' + ids.length + '명을 모두 출석 처리할까요?',
      body: '아직 오지 않은 회원이 있으면 처리 후 「노쇼」로 따로 바꿔 주세요. 잘못 처리했을 때는 회원별로 「복구」를 눌러 되돌릴 수 있습니다.',
      okText: periodLabel + ' 전체 출석'
    });
    if (!ok) return;

    let done = 0;
    const failed = [];
    for (const id of ids) {
      try {
        const res = await rpc('admin_set_reservation_status', { p_reservation_id: id, p_status: 'attended' });
        if (res && res.ok) done += 1;
        else failed.push((res && res.message) || '알 수 없는 오류');
      } catch (err) {
        failed.push(authErrorText(err));
      }
    }

    if (!failed.length) {
      toast(periodLabel + ' ' + done + '명을 출석으로 처리했습니다.');
    } else if (done) {
      toast(periodLabel + ' ' + done + '명을 출석으로 처리했고, ' + failed.length + '명은 바꾸지 못했습니다. (' + failed[0] + ')');
    } else {
      toast(periodLabel + ' 출석으로 바꾸지 못했습니다. ' + failed[0]);
    }

    await loadAdminDay();
    if (state.adminMembers) loadAdminMembers(true);
  }

  /* ---- 수동 예약 ---- */
  async function openManualSheet(startHour) {
    const day = state.adminDay;
    if (!day) return;
    const slot = (day.slots || []).find((s) => Number(s.start_hour) === Number(startHour));
    if (!slot) return;
    state.manualCtx = slot;

    $('#manualSheetDate').textContent = fmtLong(day.date) + ' ' + hh(slot.start_hour);
    $('#manualSheetTitle').textContent = slot.label + ' · ' + slot.load + ' / ' + slot.capacity + '명';
    setMsg($('#manualSheetMsg'), '');

    const programs = KIND_PROGRAMS[slot.slot_kind] || ['60'];
    $('#manualSheetBody').innerHTML =
      '<label class="field"><span>회원</span><select id="manualMember"><option value="">회원을 골라 주세요</option></select></label>' +
      '<label class="field"><span>프로그램</span><select id="manualProgram">' +
        programs.map((p) => '<option value="' + p + '">' + escapeHtml(PROGRAM_LABEL[p]) + '</option>').join('') +
      '</select></label>' +
      '<p class="sheet-note sheet-note-quiet">회원의 수강권으로 한 회차를 사용합니다. 사용할 수 있는 수강권이 없으면 예약되지 않습니다. 관리자 본인을 고르면 수강권 없이 예약됩니다.</p>';

    openDialog($('#manualSheet'));
    await ensureAdminMembers();

    const members = (state.adminMembers || []).filter((m) => m.approved || m.role === 'admin');
    const sel = $('#manualMember');
    if (sel) {
      sel.innerHTML = '<option value="">회원을 골라 주세요</option>' + members.map((m) => {
        const ps = passesOf(m.id);
        const summary = ps.length
          ? ps.map((p) => (PROGRAM_LABEL[p.program_type] || p.program_type) + ' 사용 ' + (Number(p.used_sessions) || 0) + '/' + p.total_sessions + '회').join(' / ')
          : '수강권 없음';
        return '<option value="' + escapeHtml(m.id) + '">' + escapeHtml((m.name || m.email || '회원') + ' · ' + summary) + '</option>';
      }).join('');
    }
  }

  async function confirmManualBook() {
    const slot = state.manualCtx;
    const memberId = $('#manualMember') ? $('#manualMember').value : '';
    const program = $('#manualProgram') ? $('#manualProgram').value : '';
    const msg = $('#manualSheetMsg');
    if (!slot) return;
    if (!memberId) { setMsg(msg, '회원을 골라 주세요.'); return; }
    if (!program) { setMsg(msg, '프로그램을 골라 주세요.'); return; }

    const btn = $('#manualConfirmBtn');
    btn.disabled = true;
    setMsg(msg, '예약하는 중입니다…', true);
    try {
      const res = await rpc('book_slot', {
        p_date: slot.slot_date || state.adminDate,
        p_start_hour: Number(slot.start_hour),
        p_program_type: program,
        p_pass_id: null,
        p_user_id: memberId
      });
      if (!res || !res.ok) {
        setMsg(msg, (res && res.message) || '예약하지 못했습니다.');
        return;
      }
      $('#manualSheet').close();
      toast('예약을 추가했습니다.');
      await loadAdminDay();
      loadAdminMembers(true);
    } catch (err) {
      setMsg(msg, authErrorText(err));
    } finally {
      btn.disabled = false;
    }
  }

  /* ---- 1:1 수업 추가 (관리자) ---- */
  // 30분 단위 시작 시각 — 09:00, 09:30, 10:00 … 22:30
  function privateTimeOptions(selected) {
    let keep = '10:00';
    if (selected !== null && selected !== undefined && selected !== '') {
      const s = String(selected);
      keep = s.indexOf(':') >= 0 ? s : mmText((Number(s) || 0) * 60);
    }
    let html = '';
    for (let m = 9 * 60; m <= 22 * 60 + 30; m += 30) {
      const value = mmText(m);
      html += '<option value="' + value + '"' + (value === keep ? ' selected' : '') + '>' + mmText(m) + '</option>';
    }
    return html;
  }

  function privatePassOf(memberId) {
    const today = (state.overview && state.overview.today) || toIso(new Date());
    return passesOf(memberId)
      .filter((p) => p.program_type === 'private' && p.active && String(p.expires_on) >= today
        && (Number(p.total_sessions) - Number(p.used_sessions) - passBooked(p)) > 0)
      .sort((a, b) => String(a.expires_on).localeCompare(String(b.expires_on)))[0] || null;
  }

  function fillPrivateMembers() {
    const sel = $('#privateMember');
    if (!sel) return;
    const keep = sel.value;
    const members = (state.adminMembers || []).filter((m) => m.approved || m.role === 'admin');
    sel.innerHTML = '<option value="">회원을 골라 주세요</option>' + members.map((m) => {
      const priv = passesOf(m.id).filter((p) => p.program_type === 'private');
      const summary = priv.length
        ? '1:1 ' + priv.map((p) => (Number(p.used_sessions) || 0) + '/' + p.total_sessions + '회').join(', ')
        : '1:1 수강권 없음';
      return '<option value="' + escapeHtml(m.id) + '">' +
        escapeHtml((m.name || m.email || '회원') + ' · ' + summary) + '</option>';
    }).join('');
    if (keep) sel.value = keep;
  }

  function updatePrivateNote() {
    const note = $('#privatePassNote');
    const sel = $('#privateMember');
    if (!note) return;
    const memberId = sel ? sel.value : '';
    if (!memberId) {
      note.textContent = '회원에게 1:1 수업 수강권이 있으면 한 회차를 자동으로 사용하고, 없으면 수강권 없이 등록합니다. 그 시간은 다른 회원 화면에서 마감으로 보입니다.';
      return;
    }
    const pass = privatePassOf(memberId);
    note.textContent = pass
      ? '1:1 수업 수강권 ' + pass.total_sessions + '회 중 ' + (Number(pass.used_sessions) || 0) + '회 사용 · 이번 예약으로 한 회차를 사용합니다.'
      : '쓸 수 있는 1:1 수업 수강권이 없어 수강권 없이 등록합니다. 그 시간은 다른 회원 화면에서 마감으로 보입니다.';
  }

  function openPrivateSheet(startHour) {
    if (!isAdmin(state.profile)) return;
    const dlg = $('#privateSheet');
    if (!dlg) return;
    const dateIso = state.adminDate || (state.overview && state.overview.today) || toIso(new Date());
    state.adminDate = dateIso;
    setMsg($('#privateSheetMsg'), '');
    const btn = $('#privateConfirmBtn');
    if (btn) { btn.disabled = false; btn.textContent = '1:1 수업 추가'; }

    $('#privateSheetBody').innerHTML =
      '<label class="field"><span>회원</span><select id="privateMember"><option value="">회원을 골라 주세요</option></select></label>' +
      '<div class="form-row">' +
        '<label class="field"><span>날짜</span><input type="date" id="privateDate" value="' + escapeHtml(dateIso) + '" /></label>' +
        '<label class="field"><span>시작 시간</span><select id="privateHour">' + privateTimeOptions(startHour) + '</select></label>' +
      '</div>' +
      '<label class="field"><span>길이</span><select id="privateDuration">' +
        '<option value="90" selected>90분 (1:1 기본)</option>' +
        '<option value="60">60분</option>' +
        '<option value="120">120분</option>' +
        '<option value="180">180분</option>' +
      '</select></label>' +
      '<p class="sheet-note sheet-note-quiet" id="privatePassNote">회원에게 1:1 수업 수강권이 있으면 한 회차를 자동으로 사용하고, 없으면 수강권 없이 등록합니다. 그 수업 시간과 겹치는 시간표 칸은 다른 회원 화면에서 마감으로 보입니다.</p>';

    openDialog(dlg);
    fillPrivateMembers();
    ensureAdminMembers().then(() => {
      fillPrivateMembers();
      updatePrivateNote();
    });
  }

  async function confirmPrivateBook() {
    const memberId = $('#privateMember') ? $('#privateMember').value : '';
    const dateIso = $('#privateDate') ? $('#privateDate').value : '';
    const timeValue = $('#privateHour') ? $('#privateHour').value : '';
    const duration = $('#privateDuration') ? $('#privateDuration').value : '90';
    const msg = $('#privateSheetMsg');
    if (!memberId) { setMsg(msg, '회원을 골라 주세요.'); return; }
    if (!dateIso) { setMsg(msg, '날짜를 골라 주세요.'); return; }
    const parts = String(timeValue).split(':');
    const hour = Number(parts[0]);
    const minute = Number(parts[1] || 0);

    const btn = $('#privateConfirmBtn');
    if (btn) btn.disabled = true;
    setMsg(msg, '넣는 중입니다…', true);
    try {
      const res = await rpc('admin_book_private', {
        p_user_id: memberId,
        p_date: dateIso,
        p_start_hour: hour,
        p_start_minute: minute,
        p_duration_minutes: Number(duration),
        p_pass_id: null
      });
      if (!res || !res.ok) {
        setMsg(msg, (res && res.message) || '1:1 수업을 넣지 못했습니다.');
        return;
      }
      $('#privateSheet').close();
      toast((res && res.message) || '1:1 수업을 넣었습니다.');
      state.adminDate = dateIso;
      const input = $('#adminDate');
      if (input) input.value = dateIso;
      await loadAdminDay();
      loadAdminMembers(true);
    } catch (err) {
      setMsg(msg, authErrorText(err));
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  /* ---- 회원 · 수강권 ---- */
  function passesOf(memberId) {
    return (state.adminPasses || []).filter((p) => String(p.user_id) === String(memberId));
  }
  function passBooked(p) {
    return (state.adminBooked && state.adminBooked[p.id]) || 0;
  }

  /* 수강권이 지금 쓸 수 있는 상태인지 — 사용 중(정지 아님) + 만료 전 + 회차 남음
     미사용 '첫 수업 시 시작' 수강권은 만료일이 아직 확정되지 않았으므로 만료로 보지 않습니다 (2026-12-15). */
  function passNotStarted(p) {
    return !!p && (Number(p.used_sessions) || 0) === 0 && p.start_on_first_use !== false;
  }
  function isPassActive(p, today) {
    if (!p || p.active !== true) return false;
    const expires = p.expires_on ? String(p.expires_on) : '';
    if (!passNotStarted(p) && (!expires || expires < today)) return false;
    return (Number(p.used_sessions) || 0) < (Number(p.total_sessions) || 0);
  }

  /* 수강권 칩 모양 — 활성(강조색) / 다 쓴 수강권(완료·취소선) / 만료 / 정지 */
  function passChipState(p, today) {
    if (isPassActive(p, today)) return { cls: 'is-accent', suffix: '' };
    const used = Number(p.used_sessions) || 0;
    const total = Number(p.total_sessions) || 0;
    const exhausted = total > 0 && used >= total;
    if (String(p.expires_on) < today) return { cls: '', suffix: ' · 만료' };
    if (p.active !== true) return { cls: '', suffix: ' · 정지' };
    if (exhausted) return { cls: 'is-done', suffix: ' · 완료' };
    return { cls: '', suffix: '' };
  }

  /* 수강권 편집 시트의 상태 배지 — 사용 중 / 사용 완료 / 기간 만료 / 비활성 */
  function passStateOf(p, today) {
    const used = Number(p.used_sessions) || 0;
    const total = Number(p.total_sessions) || 0;
    const expires = p.expires_on ? String(p.expires_on) : '';
    if (isPassActive(p, today)) return { key: 'active', label: '사용 중', cls: 'is-accent' };
    if (total > 0 && used >= total) return { key: 'done', label: '사용 완료', cls: 'is-done' };
    if (!passNotStarted(p) && (!expires || expires < today)) return { key: 'expired', label: '기간 만료', cls: 'is-warn' };
    return { key: 'inactive', label: '비활성', cls: '' };
  }

  function memberPassesFor(memberId, program) {
    const ps = passesOf(memberId);
    return program === 'all' ? ps : ps.filter((p) => p.program_type === program);
  }

  /* 훈련 분류 × 수강권 상태 교차 필터
     활성 = 쓸 수 있는 수강권이 1개 이상 / 종료 = 수강권은 있으나 쓸 수 있는 것이 없음 /
     수강권 없음 = 등록된 수강권이 0건(전체 분류일 때만 해당, 훈련 분류를 고르면 0명) */
  function memberMatchesFilters(member, status, program, today) {
    if (isAdmin(member)) return false;
    const ps = memberPassesFor(member.id, program);
    const anyActive = ps.some((p) => isPassActive(p, today));
    /* 승인 대기 — 회원가입 알림을 누르면 이 필터로 미승인 회원만 보여 줍니다 */
    if (status === 'pending') return !member.approved && (program === 'all' || ps.length > 0);
    if (program === 'all') {
      if (status === 'active') return anyActive;
      if (status === 'ended') return ps.length > 0 && !anyActive;
      if (status === 'none') return ps.length === 0;
      return true;
    }
    if (status === 'none') return false;
    if (status === 'all') return ps.length > 0;
    if (status === 'active') return anyActive;
    if (status === 'ended') return ps.length > 0 && !anyActive;
    return true;
  }

  function paintMemberFilterButtons(members, today) {
    const status = state.memberStatusFilter;
    const program = state.memberProgramFilter;
    $$('[data-member-status]').forEach((el) => {
      const value = el.getAttribute('data-member-status');
      const n = members.filter((m) => memberMatchesFilters(m, value, program, today)).length;
      const slot = el.querySelector('.chip-n');
      if (slot) slot.textContent = String(n);
      const on = value === status;
      el.classList.toggle('is-active', on);
      el.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    $$('[data-member-program]').forEach((el) => {
      const value = el.getAttribute('data-member-program');
      const n = members.filter((m) => memberMatchesFilters(m, status, value, today)).length;
      const slot = el.querySelector('.chip-n');
      if (slot) slot.textContent = String(n);
      const on = value === program;
      el.classList.toggle('is-active', on);
      el.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  function setMemberFilter(kind, value) {
    state.adminFocus = null;
    if (kind === 'status') {
      state.memberStatusFilter = ['all', 'pending', 'active', 'ended', 'none'].indexOf(value) === -1 ? 'all' : value;
    } else {
      state.memberProgramFilter = ['all', '60', '120', 'yoga', 'private', 'free'].indexOf(value) === -1 ? 'all' : value;
    }
    renderMembers();
  }

  /* 필터 창은 기본이 접힘 — 버튼에 지금 고른 조건을 한 줄로 요약합니다 */
  function memberFilterSummary() {
    const parts = [];
    if (state.memberStatusFilter !== 'all') parts.push(MEMBER_STATUS_LABEL[state.memberStatusFilter] || '');
    if (state.memberProgramFilter !== 'all') parts.push(MEMBER_PROGRAM_LABEL[state.memberProgramFilter] || '');
    return parts.filter(Boolean);
  }

  function paintMemberFilterToggle(hideToggle) {
    const btn = $('#memberFilterToggle');
    const bar = $('#memberFilter');
    const open = !!state.memberFilterOpen;
    if (bar) bar.hidden = !open;
    if (!btn) return;
    if (typeof hideToggle === 'boolean') btn.hidden = hideToggle;
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    btn.classList.toggle('is-open', open);
    const parts = memberFilterSummary();
    const label = btn.querySelector('.filter-label');
    if (label) label.textContent = parts.length ? '필터 · ' + parts.join(' · ') : '필터';
    btn.classList.toggle('is-active', parts.length > 0);
    btn.setAttribute('title', parts.length
      ? '선택한 조건: ' + parts.join(' · ')
      : '수강권 상태·훈련 분류로 회원을 골라 봅니다');
  }

  function toggleMemberFilter() {
    state.memberFilterOpen = !state.memberFilterOpen;
    paintMemberFilterToggle();
  }

  async function ensureAdminMembers(force) {
    if (state.adminMembers && state.adminPasses && !force) return;
    if (!state.sb || !isAdmin(state.profile)) return;
    try {
      const [profiles, passes, booked] = await Promise.all([
        query(state.sb.from('profiles').select('id,name,email,approved,role,created_at,car_number').order('created_at', { ascending: false })),
        query(state.sb.from('passes').select('id,user_id,program_type,total_sessions,used_sessions,started_on,expires_on,duration_days,start_on_first_use,active,note').order('expires_on', { ascending: false })),
        query(state.sb.from('reservations').select('pass_id').eq('status', 'booked'))
      ]);
      const allProfiles = profiles || [];
      state.hiddenAccountIds = allProfiles.filter(isHiddenAccount).map((m) => String(m.id));
      state.adminMembers = allProfiles.filter((m) => !isHiddenAccount(m));
      state.adminPasses = passes || [];
      const counted = {};
      (booked || []).forEach((r) => {
        if (!r.pass_id) return;
        counted[r.pass_id] = (counted[r.pass_id] || 0) + 1;
      });
      state.adminBooked = counted;
    } catch (err) {
      toast(authErrorText(err));
    }
  }

  async function loadAdminMembers(force) {
    const list = $('#memberList');
    const empty = $('#memberEmpty');
    if (list && (!state.adminMembers || force)) list.innerHTML = '<p class="empty">불러오는 중입니다…</p>';
    await ensureAdminMembers(force);
    renderMembers();
    void empty;
  }

  function renderMembers() {
    const list = $('#memberList');
    const empty = $('#memberEmpty');
    const filterEmpty = $('#memberFilterEmpty');
    if (!list) return;
    /* 관리자 계정은 회원 목록·카운트에서 뺍니다 (다른 관리자 기능은 state.adminMembers 전체를 그대로 씁니다) */
    const members = (state.adminMembers || []).filter((m) => !isAdmin(m));
    const count = $('#memberCount');

    if (!members.length) {
      list.innerHTML = '';
      state.memberFilterOpen = false;
      paintMemberFilterToggle(true);
      if (empty) empty.hidden = false;
      if (filterEmpty) filterEmpty.hidden = true;
      if (count) count.textContent = '';
      return;
    }
    if (empty) empty.hidden = true;
    paintMemberFilterToggle(false);

    const today = (state.overview && state.overview.today) || toIso(new Date());
    if (['all', 'pending', 'active', 'ended', 'none'].indexOf(state.memberStatusFilter) === -1) state.memberStatusFilter = 'all';
    if (['all', '60', '120', 'yoga', 'private', 'free'].indexOf(state.memberProgramFilter) === -1) state.memberProgramFilter = 'all';
    const status = state.memberStatusFilter;
    const program = state.memberProgramFilter;

    paintMemberFilterButtons(members, today);

    const shown = members.filter((m) => memberMatchesFilters(m, status, program, today));
    if (count) count.textContent = String(members.length);
    if (filterEmpty) filterEmpty.hidden = shown.length > 0;
    if (!shown.length) {
      list.innerHTML = '';
      return;
    }

    list.innerHTML = shown.map((m) => {
      const name = m.name || (m.email || '').split('@')[0] || '이름 없음';
      const badges = [];
      if (m.role === 'admin') badges.push('<span class="badge is-admin">관리자</span>');
      badges.push(m.approved
        ? '<span class="badge is-ok">승인됨</span>'
        : '<span class="badge">대기</span>');

      const ps = passesOf(m.id).sort((a, b) => String(b.expires_on).localeCompare(String(a.expires_on)));
      const passChips = ps.length
        ? ps.map((p) => {
            const st = passChipState(p, today);
            const booked = passBooked(p);
            return '<span class="badge ' + st.cls + '">' + escapeHtml(PROGRAM_LABEL[p.program_type] || p.program_type) +
              ' 사용 ' + (Number(p.used_sessions) || 0) + '/' + p.total_sessions + '회' +
              (booked ? ' · 예약 ' + booked : '') +
              st.suffix + '</span>';
          }).join('')
        : '<span class="badge">수강권 없음</span>';

      /* 카드 오른쪽 — 핵심 버튼 1개 + ••• 더보기 (나머지 메뉴는 시트에서) */
      const primaryBtn = (!m.approved && m.role !== 'admin')
        ? '<button class="btn btn-primary btn-sm" type="button" data-approve="' + escapeHtml(m.id) + '" data-next="true">승인</button>'
        : '<button class="btn btn-ghost btn-sm" type="button" data-member-pass="' + escapeHtml(m.id) + '">수강권</button>';
      const moreBtn = '<button class="btn btn-ghost btn-sm member-more" type="button" data-member-more="' + escapeHtml(m.id) +
        '" aria-haspopup="dialog" aria-label="' + escapeHtml(name) + ' 님 더보기">•••</button>';

      const car = String(m.car_number || '').trim();
      const carLine = '<span class="member-car' + (car ? ' is-set' : '') + '">' +
        (car ? '차량 ' + escapeHtml(car) : '차량번호 없음') + '</span>';

      return '<div class="member-row" data-id="' + escapeHtml(m.id) + '">' +
          '<div class="member-main">' +
            '<span class="member-name">' + escapeHtml(name) + badges.join('') + '</span>' +
            '<span class="member-email">' + escapeHtml(m.email || '') + '</span>' +
            '<span class="member-date">가입 ' + escapeHtml(String(m.created_at || '').slice(0, 10).replace(/-/g, '.')) + '</span>' +
            carLine +
            '<div class="member-passes">' + passChips + '</div>' +
          '</div>' +
          '<div class="member-actions">' + primaryBtn + moreBtn + '</div>' +
        '</div>';
    }).join('');
    applyMemberFocus(list);
  }

  /* 회원가입 알림에서 온 경우 — 그 신청자의 카드를 강조하고 그 자리로 스크롤합니다 */
  function applyMemberFocus(root) {
    const f = state.adminFocus;
    if (!f || !f.member || !root) return;
    const rows = $$('.member-row', root);
    if (!rows.length) return;
    let target = null;
    if (f.email) {
      target = rows.find((row) => {
        const em = row.querySelector('.member-email');
        return em && em.textContent.trim() === f.email;
      }) || null;
    }
    if (!target && f.name) {
      target = rows.find((row) => {
        const nm = row.querySelector('.member-name');
        return nm && nm.textContent.indexOf(f.name) === 0;
      }) || null;
    }
    if (!target && f.pending && rows.length === 1) target = rows[0];
    if (!target) return;
    state.adminFocus = null;
    target.classList.add('is-focus');
    if (target.scrollIntoView) {
      try { target.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (err) { /* 무시 */ }
    }
  }

  /* 회원 카드 ••• 더보기 — 나머지 관리 메뉴를 시트로 엽니다 */
  function openMemberMenu(button) {
    const id = button.getAttribute('data-member-more');
    const member = (state.adminMembers || []).find((m) => String(m.id) === String(id));
    const sheet = $('#memberMenuSheet');
    const list = $('#memberMenuList');
    if (!member || !sheet || !list) return;

    const isAdminRow = member.role === 'admin';
    const name = member.name || (member.email || '').split('@')[0] || '회원';
    const title = $('#memberMenuTitle');
    if (title) title.textContent = name + ' 님';

    const mid = escapeHtml(member.id);
    const car = String(member.car_number || '').trim();
    const rows = [];
    rows.push('<button class="member-menu-item" type="button" data-member-car="' + mid + '">' +
      '<span>차량번호</span><em>' + (car ? escapeHtml(car) : '등록 안 됨') + '</em></button>');
    rows.push('<button class="member-menu-item" type="button" data-member-name="' + mid + '">' +
      '<span>이름 변경</span></button>');
    if (!isAdminRow) {
      rows.push('<button class="member-menu-item" type="button" data-approve="' + mid + '" data-next="' +
        (member.approved ? 'false' : 'true') + '"><span>' + (member.approved ? '승인 취소' : '승인') + '</span></button>');
      rows.push('<button class="member-menu-item is-danger" type="button" data-member-delete="' + mid + '">' +
        '<span>삭제</span></button>');
    }
    list.innerHTML = rows.join('');
    if (!sheet.open) sheet.showModal();
  }

  async function toggleApprove(button) {
    const id = button.getAttribute('data-approve');
    const next = button.getAttribute('data-next') === 'true';
    const member = (state.adminMembers || []).find((m) => String(m.id) === String(id));
    if (!member) return;
    const name = member.name || member.email || '이 회원';
    if (!next && !window.confirm(name + ' 님의 승인을 취소할까요? 취소하면 다시 승인할 때까지 예약과 영상을 쓸 수 없습니다.')) return;

    button.disabled = true;
    button.textContent = '처리 중…';
    try {
      await query(state.sb.from('profiles').update({ approved: next }).eq('id', id).select('id,approved'));
      member.approved = next;
      renderMembers();
      toast(next ? name + ' 님을 승인했습니다.' : name + ' 님의 승인을 취소했습니다.');
    } catch (err) {
      button.disabled = false;
      button.textContent = next ? '승인' : '승인 취소';
      toast('변경하지 못했습니다. ' + err.message);
    }
  }

  /* ---- 회원 삭제 (두 번 확인 후 실행) ---- */
  async function deleteMember(id, button) {
    const member = (state.adminMembers || []).find((m) => String(m.id) === String(id));
    if (!member) return;
    if (member.role === 'admin') {
      toast('관리자 계정은 삭제할 수 없습니다.');
      return;
    }

    const name = member.name || (member.email || '').split('@')[0] || '회원';
    const email = member.email || '';
    const label = email ? name + '(' + email + ')' : name;

    /* 1차 확인 */
    if (!window.confirm(label + ' 회원을 삭제할까요? 보유 수강권과 예약 기록도 함께 삭제되며 되돌릴 수 없습니다.')) return;

    /* 2차 확인 — 정말 제거할지 한 번 더 묻고, 확인을 눌렀을 때만 삭제합니다. */
    if (!window.confirm('마지막 확인입니다.\n\n' + label +
      ' 회원을 정말 제거하시겠습니까? 보유 수강권과 예약 내역이 모두 삭제되며 되돌릴 수 없습니다.')) return;

    if (button) { button.disabled = true; button.textContent = '삭제 중…'; }
    try {
      const res = await rpc('admin_delete_member', { p_user_id: id });
      if (!res || !res.ok) {
        toast((res && res.message) || '회원을 삭제하지 못했습니다.');
        if (button) { button.disabled = false; button.textContent = '삭제'; }
        return;
      }
      state.adminMembers = (state.adminMembers || []).filter((m) => String(m.id) !== String(id));
      renderMembers();
      toast((res.name || name) + ' 님을 삭제했습니다.');
      loadAdminMembers(true);
      if (state.adminDay) loadAdminDay();
    } catch (err) {
      toast(authErrorText(err));
      if (button) { button.disabled = false; button.textContent = '삭제'; }
    }
  }

  /* ---- 회원 이름 변경 시트 ---- */
  function openNameSheet(memberId) {
    const member = (state.adminMembers || []).find((m) => String(m.id) === String(memberId));
    if (!member) return;
    state.nameCtx = memberId;
    state.nameSaving = false;
    const current = member.name || '';
    const dlg = $('#nameSheet');
    const title = $('#nameSheetTitle');
    if (title) title.textContent = (current || member.email || '회원') + ' 님 이름 변경';
    const form = $('#nameForm');
    const input = form ? form.elements.name : null;
    if (input) {
      input.value = current;
      input.disabled = false;
    }
    if (form) {
      const btn = form.querySelector('button[type="submit"]');
      if (btn) { btn.disabled = false; btn.textContent = '저장'; }
      setMsg(form.querySelector('[data-msg]'), '');
    }
    openDialog(dlg);
    if (input) {
      try { input.focus(); input.select(); } catch (err) { /* 무시 */ }
    }
  }

  function applyMemberName(id, name) {
    (state.adminMembers || []).forEach((m) => {
      if (String(m.id) === String(id)) m.name = name;
    });
    if (state.profile && String(state.profile.id) === String(id)) state.profile.name = name;
    renderMembers();

    let dayChanged = false;
    ((state.adminDay && state.adminDay.slots) || []).forEach((s) => {
      (s.reservations || []).forEach((r) => {
        if (String(r.user_id) === String(id)) { r.name = name; dayChanged = true; }
      });
    });
    if (dayChanged) renderAdminDay();
  }

  async function submitNameForm(form) {
    const id = state.nameCtx;
    const input = form.elements.name;
    const msg = form.querySelector('[data-msg]');
    const member = (state.adminMembers || []).find((m) => String(m.id) === String(id));
    if (!member || state.nameSaving) return;

    const nextName = (input && input.value ? input.value : '').trim();
    if (!nextName) {
      setMsg(msg, '이름을 넣어 주세요.');
      if (input) input.focus();
      return;
    }
    if (nextName === (member.name || '')) { form.closest('dialog').close(); return; }

    const btn = form.querySelector('button[type="submit"]');
    state.nameSaving = true;
    if (btn) { btn.disabled = true; btn.textContent = '저장 중…'; }
    setMsg(msg, '');
    try {
      const rows = await query(
        state.sb.from('profiles').update({ name: nextName }).eq('id', id).select('id,name')
      );
      if (!rows || !rows.length) {
        setMsg(msg, '이름을 저장하지 못했습니다. 잠시 뒤 다시 해 주세요.');
        return;
      }
      applyMemberName(id, nextName);
      form.closest('dialog').close();
      toast(nextName + ' 님으로 이름을 바꿨습니다.');
    } catch (err) {
      setMsg(msg, authErrorText(err));
    } finally {
      state.nameSaving = false;
      if (btn) { btn.disabled = false; btn.textContent = '저장'; }
    }
  }

  /* ---- 차량번호 시트 (관리자) ---- */
  function openCarSheet(memberId) {
    const member = (state.adminMembers || []).find((m) => String(m.id) === String(memberId));
    if (!member) return;
    state.carCtx = memberId;
    state.carSaving = false;
    const car = String(member.car_number || '').trim();
    const name = member.name || (member.email || '').split('@')[0] || '회원';
    const title = $('#carSheetTitle');
    if (title) title.textContent = name + ' 님 차량번호';
    const form = $('#carForm');
    const input = form ? form.elements.car_number : null;
    if (input) {
      input.value = car;
      input.disabled = false;
    }
    const clearBtn = $('#carClearBtn');
    if (clearBtn) clearBtn.hidden = !car;
    if (form) {
      const btn = form.querySelector('button[type="submit"]');
      if (btn) { btn.disabled = false; btn.textContent = '저장'; }
      setMsg(form.querySelector('[data-msg]'), '');
    }
    openDialog($('#carSheet'));
    if (input) {
      try { input.focus(); input.select(); } catch (err) { /* 무시 */ }
    }
  }

  function applyMemberCar(id, car) {
    (state.adminMembers || []).forEach((m) => {
      if (String(m.id) === String(id)) m.car_number = car;
    });
    if (state.profile && String(state.profile.id) === String(id)) state.profile.car_number = car;
    renderMembers();

    let dayChanged = false;
    ((state.adminDay && state.adminDay.slots) || []).forEach((s) => {
      (s.reservations || []).forEach((r) => {
        if (String(r.user_id) === String(id)) { r.car_number = car; dayChanged = true; }
      });
    });
    if (dayChanged) renderAdminDay();
  }

  async function submitCarForm(form) {
    const id = state.carCtx;
    const input = form.elements.car_number;
    const msg = form.querySelector('[data-msg]');
    const member = (state.adminMembers || []).find((m) => String(m.id) === String(id));
    if (!member || state.carSaving) return;

    const next = (input && input.value ? input.value : '').trim();
    if (next === String(member.car_number || '').trim()) { form.closest('dialog').close(); return; }

    const btn = form.querySelector('button[type="submit"]');
    state.carSaving = true;
    if (btn) { btn.disabled = true; btn.textContent = '저장 중…'; }
    setMsg(msg, '');
    try {
      const res = await rpc('admin_save_car_number', { p_user_id: id, p_car_number: next });
      if (!res || !res.ok) {
        setMsg(msg, (res && res.message) || '차량번호를 저장하지 못했습니다.');
        return;
      }
      applyMemberCar(id, res.car_number);
      form.closest('dialog').close();
      toast(res.car_number
        ? (res.name || member.name || '회원') + ' 님 차량번호를 저장했습니다.'
        : (res.name || member.name || '회원') + ' 님 차량번호를 비웠습니다.');
    } catch (err) {
      setMsg(msg, authErrorText(err));
    } finally {
      state.carSaving = false;
      if (btn) { btn.disabled = false; btn.textContent = '저장'; }
    }
  }

  /* ---- 수강권 편집 시트 ---- */
  const PASS_DAYS = {
    '60': { 1: 30, 5: 30, 10: 90, 20: 150 },
    '120': { 1: 30, 5: 60, 10: 120, 20: 180 },
    yoga: { 1: 30, 5: 30, 10: 90, 20: 150 },
    free: { 1: 90, 5: 90, 10: 180, 20: 180 },
    private: { 1: 30, 5: 60, 10: 120, 20: 180 }
  };
  function defaultDays(program, total) {
    const table = PASS_DAYS[program] || PASS_DAYS['60'];
    return table[Number(total)] || table[5] || 30;
  }

  function passEditorHtml(pass, memberId) {
    const p = pass || {
      id: '', program_type: '60', total_sessions: 5, used_sessions: 0,
      started_on: (state.overview && state.overview.today) || toIso(new Date()),
      expires_on: addDaysIso((state.overview && state.overview.today) || toIso(new Date()), 30),
      active: true, note: ''
    };
    const isNew = !pass;
    const started = p.started_on || toIso(new Date());
    const today = (state.overview && state.overview.today) || toIso(new Date());
    const st = isNew ? null : passStateOf(p, today);
    /* 미사용 '첫 수업 시 시작' 수강권 — 첫 출석일에 시작일·만료일이 확정됩니다 (2026-12-15) */
    const startOnFirstUse = p.start_on_first_use !== false;
    const hintDays = Number(p.duration_days) || daysBetweenIso(started, p.expires_on);
    const hint = (startOnFirstUse && (Number(p.used_sessions) || 0) === 0)
      ? '<p class="sheet-note sheet-note-quiet pass-edit-hint">첫 수업 출석 시 시작' +
          (hintDays ? ' · 유효기간 ' + hintDays + '일' : '') +
          ' — 미사용인 동안은 첫 출석일에 시작일·만료일이 확정됩니다.</p>'
      : '';
    return '<form class="pass-edit' + (isNew ? '' : ' is-' + st.key) + '" data-pass-form="' + (isNew ? 'new' : escapeHtml(p.id)) + '" data-member="' + escapeHtml(memberId) + '">' +
      '<div class="pass-edit-head">' +
        '<span class="pass-edit-title">' + (isNew ? '새 수강권' : '수강권') + '</span>' +
        (isNew ? '' : '<span class="pass-edit-badges">' +
          '<span class="badge">' + escapeHtml(PROGRAM_LABEL[p.program_type] || p.program_type) + '</span>' +
          '<span class="badge ' + st.cls + '">' + escapeHtml(st.label) + '</span>' +
        '</span>') +
      '</div>' +
      '<div class="pass-edit-grid">' +
        '<label class="field"><span>프로그램</span><select name="program_type">' +
          ['60', '120', 'yoga', 'free', 'private'].map((k) =>
            '<option value="' + k + '"' + (p.program_type === k ? ' selected' : '') + '>' + escapeHtml(PROGRAM_LABEL[k]) + '</option>'
          ).join('') +
        '</select></label>' +
        '<label class="field"><span>총 회차</span><input type="number" name="total_sessions" min="1" step="1" inputmode="numeric" value="' + escapeHtml(p.total_sessions) + '" /></label>' +
        '<label class="field"><span>사용 회차</span><input type="number" name="used_sessions" min="0" step="1" inputmode="numeric" value="' + escapeHtml(p.used_sessions) + '" /></label>' +
        '<label class="field"><span>시작일 (1회차 시작일)</span><input type="date" name="started_on" value="' + escapeHtml(started) + '" /></label>' +
        '<label class="field"><span>만료일</span><input type="date" name="expires_on" value="' + escapeHtml(p.expires_on) + '" /></label>' +
        '<label class="field"><span>메모</span><input type="text" name="note" maxlength="60" placeholder="예: 5회권" value="' + escapeHtml(p.note || '') + '" /></label>' +
      '</div>' +
      hint +
      '<div class="pass-edit-foot">' +
        '<label class="check-line"><input type="checkbox" name="active"' + (p.active ? ' checked' : '') + ' /> 사용 중</label>' +
        '<div class="pass-edit-actions">' +
          (isNew ? '' :
            '<button class="btn btn-ghost btn-sm pass-delete" type="button" data-pass-delete="' + escapeHtml(p.id) +
              '" data-member="' + escapeHtml(memberId) + '">수강권 삭제</button>') +
          '<button class="btn btn-primary btn-sm" type="submit">' + (isNew ? '추가하기' : '저장') + '</button>' +
        '</div>' +
      '</div>' +
      '<p class="form-msg" data-msg role="alert"></p>' +
    '</form>';
  }

  /* 끝난(사용 완료·기간 만료·비활성) 수강권 — 한 줄 요약 카드 */
  function passDoneRowHtml(p, memberId, today) {
    const st = passStateOf(p, today);
    const used = Number(p.used_sessions) || 0;
    const total = Number(p.total_sessions) || 0;
    const program = PROGRAM_LABEL[p.program_type] || p.program_type;
    const range = (p.started_on ? String(p.started_on) : '—') + ' ~ ' + (p.expires_on ? String(p.expires_on) : '—');
    const id = escapeHtml(p.id);
    return '<div class="pass-done-item">' +
        '<div class="pass-done-row">' +
          '<span class="pass-done-main">' +
            '<span class="pass-done-line">' + escapeHtml(program) + ' · ' + used + '/' + total + '회</span>' +
            '<span class="pass-done-range">' + escapeHtml(range) + '</span>' +
          '</span>' +
          '<span class="badge ' + st.cls + '">' + escapeHtml(st.label) + '</span>' +
          '<button class="btn btn-ghost btn-sm pass-done-edit-btn" type="button" data-pass-more="' + id +
            '" aria-expanded="false" aria-controls="passDoneForm-' + id + '">수정</button>' +
        '</div>' +
        '<div class="pass-done-form" id="passDoneForm-' + id + '" data-pass-form-wrap="' + id + '" hidden>' +
          passEditorHtml(p, memberId) +
        '</div>' +
      '</div>';
  }

  function openPassSheet(memberId) {
    if (!state.adminMembers) return ensureAdminMembers(true).then(() => openPassSheet(memberId));
    const member = (state.adminMembers || []).find((m) => String(m.id) === String(memberId));
    if (!member) { toast('회원 정보를 불러오지 못했습니다. 잠시 뒤 다시 시도해 주세요.'); return; }
    if (String(state.passCtx) !== String(memberId)) state.passDoneOpen = false;
    state.passCtx = memberId;
    setMsg($('#passSheetMsg'), '');
    $('#passSheetTitle').textContent = (member.name || member.email || '회원') + ' 님 수강권';

    const today = (state.overview && state.overview.today) || toIso(new Date());
    const all = passesOf(memberId);
    const live = all.filter((p) => isPassActive(p, today))
      .sort((a, b) => String(b.expires_on).localeCompare(String(a.expires_on)));
    const finished = all.filter((p) => !isPassActive(p, today))
      .sort((a, b) => String(b.expires_on).localeCompare(String(a.expires_on)));
    const openDone = !!state.passDoneOpen && finished.length > 0;

    const doneBlock = finished.length
      ? '<button class="pass-done-toggle' + (openDone ? ' is-open' : '') + '" type="button"' +
          ' data-pass-done-toggle data-count="' + finished.length + '" aria-expanded="' + (openDone ? 'true' : 'false') + '"' +
          ' aria-controls="passDoneList">' +
          '<span class="pass-done-label">' + (openDone ? '접기' : '끝난 수강권 ' + finished.length + '건') + '</span>' +
          '<span class="pass-done-caret" aria-hidden="true">' + (openDone ? '▾' : '▸') + '</span>' +
        '</button>' +
        '<div class="pass-done-list" id="passDoneList"' + (openDone ? '' : ' hidden') + '>' +
          finished.map((p) => passDoneRowHtml(p, memberId, today)).join('') +
        '</div>'
      : '';

    $('#passSheetBody').innerHTML =
      '<p class="sheet-section-title">등록된 수강권</p>' +
      (!all.length
        ? '<p class="sheet-note sheet-note-quiet">등록된 수강권이 없습니다. 아래에서 추가해 주세요.</p>'
        : '') +
      (all.length && !live.length
        ? '<p class="sheet-note sheet-note-quiet">지금 쓸 수 있는 수강권이 없습니다. 아래에서 새 수강권을 추가해 주세요.</p>'
        : '') +
      live.map((p) => passEditorHtml(p, memberId)).join('') +
      doneBlock +
      '<p class="sheet-section-title">수강권 추가</p>' +
      '<p class="sheet-note sheet-note-quiet">시작일은 결제일이 아니라 첫 수업(1회차)을 시작한 날로 넣어 주세요. 만료일은 시작일 기준으로 자동 계산됩니다. 미사용 수강권은 첫 출석일에 시작일·만료일이 확정됩니다.</p>' +
      passEditorHtml(null, memberId);
    openDialog($('#passSheet'));
  }

  /* '끝난 수강권 N건 ▸ / 접기 ▾' — 목록을 접고 편다 */
  function togglePassDone(btn) {
    const list = $('#passDoneList');
    if (!list) return;
    const open = list.hidden;
    list.hidden = !open;
    state.passDoneOpen = open;
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    btn.classList.toggle('is-open', open);
    const label = btn.querySelector('.pass-done-label');
    if (label) label.textContent = open ? '접기' : '끝난 수강권 ' + (btn.getAttribute('data-count') || '0') + '건';
    const caret = btn.querySelector('.pass-done-caret');
    if (caret) caret.textContent = open ? '▾' : '▸';
  }

  /* 끝난 수강권 요약 줄의 [수정] — 그 카드의 편집 폼을 열고 닫는다 */
  function togglePassDoneForm(btn) {
    const id = btn.getAttribute('data-pass-more');
    const wrap = $$('[data-pass-form-wrap]').find((el) => el.getAttribute('data-pass-form-wrap') === id);
    if (!wrap) return;
    const open = wrap.hidden;
    wrap.hidden = !open;
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    btn.textContent = open ? '접기' : '수정';
  }

  async function submitPassForm(form) {
    const memberId = form.getAttribute('data-member');
    const passId = form.getAttribute('data-pass-form');
    const msg = form.querySelector('[data-msg]');
    const values = {
      program_type: form.elements.program_type.value,
      total_sessions: parseInt(form.elements.total_sessions.value, 10),
      used_sessions: parseInt(form.elements.used_sessions.value, 10),
      started_on: form.elements.started_on.value,
      expires_on: form.elements.expires_on.value,
      note: form.elements.note.value.trim(),
      active: form.elements.active.checked
    };

    if (!values.total_sessions || values.total_sessions < 1) { setMsg(msg, '총 회차를 1 이상으로 넣어 주세요.'); return; }
    if (isNaN(values.used_sessions) || values.used_sessions < 0) values.used_sessions = 0;
    if (!values.expires_on) { setMsg(msg, '만료일을 넣어 주세요.'); return; }
    if (!values.started_on) { setMsg(msg, '시작일(1회차 시작일)을 넣어 주세요.'); return; }

    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true;
    setMsg(msg, '');
    try {
      const res = await rpc('admin_save_pass', {
        p_pass_id: passId === 'new' ? null : passId,
        p_user_id: memberId,
        p_program_type: values.program_type,
        p_total: values.total_sessions,
        p_used: values.used_sessions,
        p_started_on: values.started_on,
        p_expires_on: values.expires_on,
        p_active: values.active,
        p_note: values.note || null
      });
      if (!res || !res.ok) {
        setMsg(msg, (res && res.message) || '저장하지 못했습니다.');
        return;
      }
      toast('수강권을 저장했습니다.');
      await ensureAdminMembers(true);
      renderMembers();
      openPassSheet(memberId);
      if (state.adminTab === 'schedule') loadAdminDay();
    } catch (err) {
      setMsg(msg, authErrorText(err));
    } finally {
      btn.disabled = false;
    }
  }

  /* ---- 수강권 삭제 (두 번 확인 후 실행) ---- */
  async function deletePass(passId, button) {
    const pass = (state.adminPasses || []).find((p) => String(p.id) === String(passId));
    if (!pass) return;

    const member = (state.adminMembers || []).find((m) => String(m.id) === String(pass.user_id)) || {};
    const memberName = member.name || (member.email || '').split('@')[0] || '회원';
    const program = PROGRAM_LABEL[pass.program_type] || pass.program_type;
    const label = memberName + ' 님의 ' + program + ' 수강권 (사용 ' +
      (Number(pass.used_sessions) || 0) + '/' + pass.total_sessions + '회)';

    /* 이 수강권으로 잡힌 예약이 남아 있으면 삭제하지 않습니다. */
    const booked = passBooked(pass);
    if (booked) {
      passSheetWarn('이 수강권으로 잡힌 예약이 ' + booked +
        '건 있습니다. 예약을 먼저 취소한 뒤 삭제해 주세요.');
      return;
    }

    /* 1차 확인 */
    if (!window.confirm(label + '을 삭제할까요? 수강권 기록이 지워지며 되돌릴 수 없습니다.')) return;

    /* 2차 확인 — 정말 지울지 한 번 더 묻고, 확인을 눌렀을 때만 삭제합니다. */
    if (!window.confirm('마지막 확인입니다.\n\n' + label +
      '을 정말 삭제하시겠습니까? 지난 출석·노쇼·취소 예약 기록은 남고 수강권 연결만 끊깁니다.')) return;

    if (button) { button.disabled = true; button.textContent = '삭제 중…'; }
    setMsg($('#passSheetMsg'), '');
    try {
      const res = await rpc('admin_delete_pass', { p_pass_id: passId });
      if (!res || !res.ok) {
        passSheetWarn((res && res.message) || '수강권을 삭제하지 못했습니다.');
        if (button) { button.disabled = false; button.textContent = '수강권 삭제'; }
        return;
      }
      toast('수강권을 삭제했습니다.');
      await ensureAdminMembers(true);
      renderMembers();
      openPassSheet(pass.user_id);
      if (state.adminTab === 'schedule') loadAdminDay();
    } catch (err) {
      passSheetWarn(authErrorText(err));
      if (button) { button.disabled = false; button.textContent = '수강권 삭제'; }
    }
  }

  /* 수강권 시트 안내 문구 — 시트 아래쪽에 있어도 보이게 스크롤합니다. */
  function passSheetWarn(text) {
    const el = $('#passSheetMsg');
    setMsg(el, text);
    if (!el || !el.scrollIntoView) return;
    try { el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (err) { /* 무시 */ }
  }

  /* ---- 활동 알림 (관리자는 전체 기록, 회원은 본인 예약 3종) ---- */
  const ACTIVITY_SEEN_KEY = 'dorip-activity-seen';
  const ACTIVITY_EVENTS = {
    signup:                      { label: '가입',     tone: 'member' },
    member_approved:             { label: '승인',     tone: 'approve' },
    member_unapproved:           { label: '승인해제', tone: 'warn' },
    member_deleted:              { label: '삭제',     tone: 'cancel' },
    pass_deleted:                { label: '수강권',   tone: 'cancel' },
    reservation_created:         { label: '예약',     tone: 'book' },
    reservation_proxy_created:   { label: '대리예약', tone: 'proxy' },
    reservation_canceled:        { label: '취소',     tone: 'cancel' },
    reservation_proxy_canceled:  { label: '취소',     tone: 'cancel' },
    reservation_status:          { label: '출결',     tone: 'status' },
    slot_blocked:                { label: '차단',     tone: 'block' },
    slot_unblocked:              { label: '해제',     tone: 'unblock' }
  };

  /* 회원 알림은 DB 가 건네준 kind 세 가지뿐입니다. (확정·취소·수업 완료) */
  const MEMBER_ACTIVITY_EVENTS = {
    confirmed: { label: '확정', tone: 'ok' },
    canceled:  { label: '취소', tone: 'cancel' },
    attended:  { label: '완료', tone: 'ok' }
  };

  function activityIsMember() {
    return !isAdmin(state.profile);
  }

  /* 숨긴 계정(퀴즈 테스터)의 profile id 목록 — 회원 목록을 안 불렀어도 활동 알림을 거르기 위해 한 번만 받아 둡니다 */
  async function ensureHiddenAccountIds() {
    if (state.hiddenAccountIds) return state.hiddenAccountIds;
    if (!state.sb || !isAdmin(state.profile)) return [];
    try {
      const rows = await query(state.sb.from('profiles').select('id,email').ilike('email', HIDDEN_QUIZ_TESTER_EMAIL));
      state.hiddenAccountIds = (rows || []).filter(isHiddenAccount).map((m) => String(m.id));
    } catch (err) {
      /* 못 불러오면 다음에 다시 시도합니다 */
    }
    return state.hiddenAccountIds || [];
  }

  /* 숨긴 계정이 대상이거나 행위자인 활동 기록인지 */
  function isHiddenActivityItem(item) {
    if (!item) return false;
    const ids = state.hiddenAccountIds || [];
    const actor = item.actor_id == null ? '' : String(item.actor_id);
    const target = item.target_user_id == null ? '' : String(item.target_user_id);
    if ((actor && ids.indexOf(actor) !== -1) || (target && ids.indexOf(target) !== -1)) return true;
    const detail = String(item.detail || '').trim().toLowerCase();
    if (detail === HIDDEN_QUIZ_TESTER_EMAIL) return true;
    const meta = (item.metadata && typeof item.metadata === 'object') ? item.metadata : {};
    if (String(meta.email || '').trim().toLowerCase() === HIDDEN_QUIZ_TESTER_EMAIL) return true;
    if (String(item.summary || '').toLowerCase().indexOf(HIDDEN_QUIZ_TESTER_EMAIL) !== -1) return true;
    return false;
  }

  function activityEventOf(item) {
    if (item && item.kind) {
      return MEMBER_ACTIVITY_EVENTS[item.kind] || { label: '알림', tone: 'member' };
    }
    const base = ACTIVITY_EVENTS[item && item.event_type] || { label: '기록', tone: 'member' };
    if (item && item.event_type === 'reservation_status') {
      const st = (item.metadata && item.metadata.status) || '';
      if (st === 'attended') return { label: '출석', tone: 'ok' };
      if (st === 'noshow') return { label: '노쇼', tone: 'warn' };
      if (st === 'booked') return { label: '복구', tone: 'book' };
    }
    return base;
  }

  /* 활동 알림 항목을 눌렀을 때 이동할 주소.
     관리자 로그(event_type)에 따라 그 날짜의 예약 현황 / 회원 탭 / 차단 날짜로 보내고,
     회원 '내 알림'(kind)은 내 예약 화면으로 보냅니다. */
  function activityRouteOf(item) {
    if (!item) return '';
    if (item.kind) return './#/my';
    const ev = String(item.event_type || '');
    const m = (item.metadata && typeof item.metadata === 'object') ? item.metadata : {};
    const q = new URLSearchParams();
    const add = (key, value) => {
      if (value === null || value === undefined || value === '') return;
      q.set(key, String(value));
    };
    const num = (value) => {
      if (value === null || value === undefined || value === '') return '';
      return isFinite(Number(value)) ? Number(value) : '';
    };
    const emailIn = (value) => {
      const s = String(value || '').trim();
      return s.indexOf('@') !== -1 ? s : '';
    };

    /* 예약·대리예약·취소·출결·복구 — 그 날짜 예약 현황에서 예약자(없으면 시간대) 강조 */
    if (ev.indexOf('reservation_') === 0) {
      add('tab', 'schedule');
      add('date', safeIsoDate(m.slot_date));
      add('hour', num(m.start_hour));
      add('minute', num(m.start_minute));
      add('name', item.target_name || '');
      add('event', m.status === 'canceled' ? 'canceled' : (m.status || ''));
      return './#/admin?' + q.toString();
    }

    /* 회원가입 신청 — 회원 탭 승인 대기 필터에서 신청자 강조 */
    if (ev === 'signup') {
      add('tab', 'members');
      add('filter', 'pending');
      add('name', item.target_name || '');
      add('email', emailIn(item.detail));
      return './#/admin?' + q.toString();
    }

    /* 승인·승인해제·회원삭제·수강권삭제 — 회원 탭 전체 목록에서 해당 회원 강조 */
    if (ev === 'member_approved' || ev === 'member_unapproved' || ev === 'member_deleted' || ev === 'pass_deleted') {
      add('tab', 'members');
      add('filter', 'all');
      add('name', item.target_name || '');
      add('email', ev === 'member_deleted' ? emailIn(m.email) : emailIn(item.detail));
      return './#/admin?' + q.toString();
    }

    /* 예약 차단·해제 — 그 날짜의 예약 현황(시간 지정 차단이면 그 시간대 칸) */
    if (ev === 'slot_blocked' || ev === 'slot_unblocked') {
      add('tab', 'schedule');
      add('date', safeIsoDate(m.block_date));
      add('hour', num(m.hour));
      return './#/admin?' + q.toString();
    }

    return './#/admin';
  }

  /* 활동 알림 목록의 항목을 눌렀을 때 — 시트를 닫고 해당 화면으로 바로 이동합니다. */
  function openActivityItem(id) {
    const item = (state.activity || []).find((it) => String(it.id) === String(id));
    if (!item) return;
    const route = activityRouteOf(item);
    if (!route) return;
    const dlg = $('#activitySheet');
    if (dlg && dlg.open) dlg.close();
    openNotificationRoute(route);
  }

  /* 한국 시간 기준 MM.DD HH:mm */
  function activityStamp(iso) {
    const d = new Date(iso);
    if (!d || isNaN(d.getTime())) return '';
    const k = new Date(d.getTime() + 9 * 3600 * 1000);
    const p = (n) => String(n).padStart(2, '0');
    return p(k.getUTCMonth() + 1) + '.' + p(k.getUTCDate()) + ' ' + p(k.getUTCHours()) + ':' + p(k.getUTCMinutes());
  }

  /* 방금 전 / 12분 전 / 3시간 전 / 2일 전 */
  function activityAgo(iso) {
    const d = new Date(iso);
    if (!d || isNaN(d.getTime())) return '';
    const diff = Math.floor((Date.now() - d.getTime()) / 1000);
    if (diff < 0) return '방금 전';
    if (diff < 60) return '방금 전';
    if (diff < 3600) return Math.floor(diff / 60) + '분 전';
    if (diff < 86400) return Math.floor(diff / 3600) + '시간 전';
    if (diff < 86400 * 7) return Math.floor(diff / 86400) + '일 전';
    return '';
  }

  function activitySeenAt() {
    try { return localStorage.getItem(ACTIVITY_SEEN_KEY) || ''; } catch (e) { return ''; }
  }

  function paintActivityDot(count) {
    const dot = $('#activityDot');
    if (!dot) return;
    dot.hidden = !count;
    dot.textContent = '';
    const bell = dot.closest('#activityBell');
    if (bell) {
      bell.classList.toggle('has-new', !!count);
      bell.setAttribute('aria-label', count ? '활동 알림, 새 알림 ' + count + '개' : '활동 알림');
    }
    const tab = dot.closest('[data-admin-tab]');
    if (tab) {
      tab.setAttribute('aria-label', count ? '알림, 새 알림 ' + count + '개' : '알림');
    }
  }

  function renderActivityUnread() {
    const el = $('#activityUnread');
    if (!el) return;
    const n = state.activityUnread || 0;
    el.textContent = n ? '새 알림 ' + n + '개' : '';
    el.hidden = !n;
  }

  async function refreshActivityBadge() {
    if (!state.sb || !state.user || !state.profile) return;
    if (!isAdmin(state.profile) && !canUse(state.profile)) return;
    try {
      if (activityIsMember()) {
        const res = await rpc('member_list_activity_logs', { p_limit: 1, p_offset: 0 });
        state.activityUnread = (res && res.unread) || 0;
        paintActivityDot(state.activityUnread);
        if (state.activityUnread) renderActivityUnread();
        return;
      }
      await ensureHiddenAccountIds();
      const res = await rpc('admin_list_activity_logs', { p_category: null, p_limit: 60, p_offset: 0 });
      const items = ((res && res.items) || []).filter((it) => !isHiddenActivityItem(it));
      const seen = activitySeenAt();
      const seenMs = seen ? new Date(seen).getTime() : 0;
      state.activityUnread = seenMs
        ? items.filter((it) => new Date(it.created_at).getTime() > seenMs).length
        : items.length;
      paintActivityDot(state.activityUnread);
      if (state.activityUnread) renderActivityUnread();
    } catch (err) {
      /* 알림 배지는 조용히 넘어갑니다 */
    }
  }

  function setActivityFilter(value) {
    state.activityFilter = ['all', 'member', 'reservation', 'block'].indexOf(value) === -1 ? 'all' : value;
    $$('[data-activity-filter]').forEach((el) => {
      const active = el.getAttribute('data-activity-filter') === state.activityFilter;
      el.classList.toggle('is-active', active);
      el.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    loadActivity(true);
  }

  async function loadActivity(reset) {
    if (!state.sb || !state.user || !state.profile) return;
    if (!isAdmin(state.profile) && !canUse(state.profile)) return;
    if (state.activityLoading) return;
    const member = activityIsMember();
    state.activityLoading = true;
    const pageSize = 40;
    const list = $('#activityList');
    const empty = $('#activityEmpty');
    if (reset) {
      state.activity = [];
      state.activityOffset = 0;
      state.activityHiddenTotal = 0;
      state.activityError = '';
      state.activitySeenBefore = member ? '' : activitySeenAt();
      if (list) list.innerHTML = '<li class="activity-loading">불러오는 중입니다…</li>';
      if (empty) empty.hidden = true;
    }

    try {
      let res;
      const reqOffset = reset ? 0 : state.activityOffset;
      if (member) {
        res = await rpc('member_list_activity_logs', {
          p_limit: pageSize,
          p_offset: reqOffset
        });
      } else {
        await ensureHiddenAccountIds();
        const category = state.activityFilter === 'all' ? null : state.activityFilter;
        res = await rpc('admin_list_activity_logs', {
          p_category: category,
          p_limit: pageSize,
          p_offset: reqOffset
        });
      }
      const rawItems = (res && res.items) || [];
      const items = member ? rawItems : rawItems.filter((it) => !isHiddenActivityItem(it));
      if (!member && items.length !== rawItems.length) {
        state.activityHiddenTotal = (state.activityHiddenTotal || 0) + (rawItems.length - items.length);
      }
      state.activityTotal = Math.max(0, ((res && res.total) || 0) - (member ? 0 : (state.activityHiddenTotal || 0)));
      state.activityHasMore = !!(res && res.has_more);
      state.activity = reset ? items : state.activity.concat(items);
      state.activityOffset = reqOffset + rawItems.length;
      if (member) {
        state.activitySeenBefore = (res && res.seen_at) || '';
        state.activityUnread = (res && res.unread) || 0;
      }
    } catch (err) {
      state.activityError = authErrorText(err);
      if (list && reset) list.innerHTML = '';
      if (empty) {
        empty.hidden = false;
        empty.textContent = state.activityError;
      }
    } finally {
      state.activityLoading = false;
    }

    renderActivity();
    if (activitySheetOpen()) markActivitySeen();
  }

  function renderActivity() {
    const list = $('#activityList');
    const empty = $('#activityEmpty');
    const more = $('#activityMoreBtn');
    const count = $('#activityCount');
    if (!list) return;

    const items = state.activity || [];
    if (count) count.textContent = state.activityTotal ? String(state.activityTotal) : '';

    if (!items.length) {
      list.innerHTML = '';
      if (empty) {
        empty.hidden = false;
        if (!state.activityError) {
          empty.textContent = activityIsMember() ? '아직 알림이 없습니다.' : '아직 기록이 없습니다.';
        }
      }
      if (more) more.hidden = true;
      return;
    }

    if (empty) empty.hidden = true;
    const seenMs = state.activitySeenBefore ? new Date(state.activitySeenBefore).getTime() : 0;

    list.innerHTML = items.map((item) => {
      const ev = activityEventOf(item);
      const isNew = !seenMs || new Date(item.created_at).getTime() > seenMs;
      const rel = activityAgo(item.created_at);
      const route = activityRouteOf(item);
      const id = item && item.id != null ? String(item.id) : '';
      const inner =
          '<span class="activity-badge is-' + ev.tone + '">' + escapeHtml(ev.label) + '</span>' +
          '<span class="activity-body">' +
            '<span class="activity-summary">' + escapeHtml(item.summary || '') + '</span>' +
            (item.detail ? '<span class="activity-detail">' + escapeHtml(item.detail) + '</span>' : '') +
            '<span class="activity-time"><span class="activity-abs">' + escapeHtml(activityStamp(item.created_at)) + '</span>' +
              (rel ? '<span class="activity-rel">' + escapeHtml(rel) + '</span>' : '') +
            '</span>' +
          '</span>';
      const cls = 'activity-item is-' + ev.tone + (isNew ? ' is-new' : '');
      if (!route || !id) return '<li class="' + cls + '">' + inner + '</li>';
      return '<li class="' + cls + ' is-clickable">' +
          '<button class="activity-hit" type="button" data-activity-id="' + escapeHtml(id) + '">' +
            inner +
            '<span class="activity-go" aria-hidden="true">›</span>' +
          '</button>' +
        '</li>';
    }).join('');

    if (more) more.hidden = !state.activityHasMore;
  }

  function markActivitySeen() {
    if (activityIsMember()) {
      markMemberActivitySeen();
      return;
    }
    const items = state.activity || [];
    if (!items.length) return;
    const newest = items[0].created_at;
    const seen = activitySeenAt();
    if (!seen || new Date(newest).getTime() > new Date(seen).getTime()) {
      try { localStorage.setItem(ACTIVITY_SEEN_KEY, newest); } catch (e) { /* 저장 못 하면 넘어갑니다 */ }
    }
    state.activityUnread = 0;
    renderActivityUnread();
    paintActivityDot(0);
  }

  /* 회원: 여는 순간의 시각을 DB(profiles.activity_seen_at)에 남깁니다. */
  async function markMemberActivitySeen() {
    state.activityUnread = 0;
    renderActivityUnread();
    paintActivityDot(0);
    if (!state.sb) return;
    try {
      await rpc('member_mark_activity_seen', {});
    } catch (err) {
      /* 읽음 표시는 조용히 넘어갑니다 */
    }
  }

  function activitySheetOpen() {
    const dlg = $('#activitySheet');
    return !!(dlg && dlg.open);
  }

  function openActivitySheet() {
    const dlg = $('#activitySheet');
    if (!dlg) return;
    prepareActivitySheet();
    openDialog(dlg);
    loadActivity(true);
  }

  /* 관리자와 회원이 같은 시트를 씁니다. 회원에게는 관리자용 필터를 보이지 않습니다. */
  function prepareActivitySheet() {
    const member = activityIsMember();
    const eyebrow = $('#activityEyebrow');
    if (eyebrow) eyebrow.textContent = member ? '알림' : 'Admin';
    const title = $('#activitySheetTitle');
    if (title) title.textContent = member ? '내 알림' : '활동 알림';
    const filters = $('#activityFilters');
    if (filters) filters.hidden = member;
    const more = $('#activityMoreBtn');
    if (more) more.hidden = true;
  }

  /* ---- 영상 관리 ---- */
  function renderAdminVideos() {
    const list = $('#adminVideoList');
    const empty = $('#adminVideoEmpty');
    if (!list) return;
    const videos = state.videos;
    const count = $('#videoCount');
    if (count) count.textContent = videos.length ? String(videos.length) : '';

    const chapters = [];
    videos.forEach((v) => {
      const c = (v.chapter || '기타').trim();
      if (chapters.indexOf(c) === -1) chapters.push(c);
    });
    const opts = $('#chapterOptions');
    if (opts) opts.innerHTML = chapters.map((c) => '<option value="' + escapeHtml(c) + '"></option>').join('');

    if (!videos.length) {
      list.innerHTML = '';
      if (empty) empty.hidden = false;
      return;
    }
    if (empty) empty.hidden = true;

    list.innerHTML = videos.map((v) => {
      const info = parseVideoUrl(v.video_url);
      const kind = info ? (info.kind === 'youtube' ? 'YouTube' : info.kind === 'vimeo' ? 'Vimeo' : '파일') : '확인 필요';
      return '<div class="admin-video-row" data-id="' + escapeHtml(v.id) + '">' +
          '<div>' +
            '<span class="video-title">' + escapeHtml(v.title || '') + '</span>' +
            '<div class="meta">' +
              '<span>' + escapeHtml(v.chapter || '기타') + '</span>' +
              '<span>순서 ' + escapeHtml(v.sort_order == null ? 0 : v.sort_order) + '</span>' +
              '<span>' + kind + '</span>' +
            '</div>' +
          '</div>' +
          '<div class="admin-video-actions">' +
            '<button class="btn btn-ghost btn-sm" type="button" data-edit="' + escapeHtml(v.id) + '">수정</button>' +
            '<button class="btn btn-danger btn-sm" type="button" data-delete="' + escapeHtml(v.id) + '">삭제</button>' +
          '</div>' +
        '</div>';
    }).join('');
  }

  function resetVideoForm(keepOpen) {
    const form = $('#videoForm');
    if (!form) return;
    form.reset();
    form.elements.sort_order.value = '0';
    state.editingVideoId = null;
    $('#videoFormTitle').textContent = '영상 추가';
    $('#videoSubmitBtn').textContent = '추가하기';
    setMsg(form.querySelector('[data-msg]'), '');
    if (!keepOpen) form.hidden = true;
  }

  function fillVideoForm(video) {
    const form = $('#videoForm');
    if (!form) return;
    state.editingVideoId = video.id;
    form.hidden = false;
    form.elements.chapter.value = video.chapter || '';
    form.elements.title.value = video.title || '';
    form.elements.description.value = video.description || '';
    form.elements.video_url.value = video.video_url || '';
    form.elements.sort_order.value = video.sort_order == null ? 0 : video.sort_order;
    $('#videoFormTitle').textContent = '영상 수정';
    $('#videoSubmitBtn').textContent = '수정 저장';
    setMsg(form.querySelector('[data-msg]'), '');
    form.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  async function submitVideoForm(form) {
    const msg = form.querySelector('[data-msg]');
    const chapter = form.elements.chapter.value.trim();
    const title = form.elements.title.value.trim();
    const description = form.elements.description.value.trim();
    const url = form.elements.video_url.value.trim();
    let sortOrder = parseInt(form.elements.sort_order.value, 10);

    if (!chapter) { setMsg(msg, '챕터를 입력해 주세요.'); form.elements.chapter.focus(); return; }
    if (!title) { setMsg(msg, '제목을 입력해 주세요.'); form.elements.title.focus(); return; }
    if (!url) { setMsg(msg, '영상 주소를 입력해 주세요.'); form.elements.video_url.focus(); return; }
    if (!parseVideoUrl(url)) {
      setMsg(msg, '재생할 수 없는 주소입니다. 유튜브·비메오 주소 또는 .mp4 파일 주소를 넣어 주세요.');
      form.elements.video_url.focus();
      return;
    }
    if (isNaN(sortOrder)) sortOrder = 0;

    const payload = { chapter, title, description: description || null, video_url: url, sort_order: sortOrder };
    const btn = $('#videoSubmitBtn');
    btn.disabled = true;
    const editing = state.editingVideoId;

    try {
      if (editing) {
        await query(state.sb.from('videos').update(payload).eq('id', editing));
      } else {
        await query(state.sb.from('videos').insert(payload));
      }
      toast(editing ? '영상을 수정했습니다.' : '영상을 추가했습니다.');
      resetVideoForm();
      await loadVideos();
      renderAdminVideos();
    } catch (err) {
      setMsg(msg, '저장하지 못했습니다. ' + err.message);
    } finally {
      btn.disabled = false;
    }
  }

  async function deleteVideo(id) {
    const video = state.videos.find((v) => String(v.id) === String(id));
    const title = video ? video.title : '이 영상';
    const ok = await askConfirm({
      eyebrow: '영상 삭제',
      title: '영상을 삭제할까요?',
      body: '「' + title + '」을(를) 삭제하면 회원 화면에서도 사라집니다.',
      okText: '삭제',
      danger: true
    });
    if (!ok) return;
    try {
      await query(state.sb.from('videos').delete().eq('id', id));
      state.videos = state.videos.filter((v) => String(v.id) !== String(id));
      if (state.editingVideoId === id) resetVideoForm();
      renderAdminVideos();
      renderChapterChips();
      renderVideos();
      toast('영상을 삭제했습니다.');
    } catch (err) {
      toast('삭제하지 못했습니다. ' + err.message);
    }
  }

  /* ---------------------------------------------------------------- 확인 대화상자 */
  let confirmResolve = null;

  function askConfirm(opts) {
    const dlg = $('#confirmSheet');
    if (!dlg) return Promise.resolve(window.confirm(opts.title));
    $('#confirmEyebrow').textContent = opts.eyebrow || '확인';
    $('#confirmTitle').textContent = opts.title || '진행할까요?';
    $('#confirmBody').textContent = opts.body || '';
    const okBtn = $('#confirmOkBtn');
    okBtn.textContent = opts.okText || '확인';
    okBtn.className = 'btn ' + (opts.danger ? 'btn-danger' : 'btn-primary');
    openDialog(dlg);
    return new Promise((resolve) => { confirmResolve = resolve; });
  }

  function openDialog(dlg) {
    if (!dlg) return;
    if (dlg.open) return;
    dlg.showModal();
  }

  function initConfirm() {
    const dlg = $('#confirmSheet');
    if (!dlg) return;
    $('#confirmOkBtn').addEventListener('click', () => {
      const resolve = confirmResolve;
      confirmResolve = null;
      dlg.close();
      if (resolve) resolve(true);
    });
    dlg.addEventListener('close', () => {
      const resolve = confirmResolve;
      confirmResolve = null;
      if (resolve) resolve(false);
    });
    dlg.addEventListener('click', (ev) => {
      if (ev.target === dlg) dlg.close();
    });
  }

  function initSheets() {
    ['bookSheet', 'cancelSheet', 'manualSheet', 'privateSheet', 'passSheet', 'nameSheet', 'carSheet', 'activitySheet', 'memberMenuSheet', 'surveySheet'].forEach((id) => {
      const dlg = document.getElementById(id);
      if (!dlg) return;
      dlg.addEventListener('click', (ev) => {
        if (ev.target === dlg) dlg.close();
      });
    });
    document.addEventListener('click', (ev) => {
      const btn = ev.target.closest ? ev.target.closest('[data-close-sheet]') : null;
      if (!btn) return;
      const dlg = btn.closest('dialog');
      if (dlg) dlg.close();
    });
    const cancelBtn = $('#cancelConfirmBtn');
    if (cancelBtn) cancelBtn.addEventListener('click', confirmCancel);
    const manualBtn = $('#manualConfirmBtn');
    if (manualBtn) manualBtn.addEventListener('click', confirmManualBook);
    const privateBtn = $('#privateConfirmBtn');
    if (privateBtn) privateBtn.addEventListener('click', confirmPrivateBook);
  }

  /* ---------------------------------------------------------------- 인증 폼 */
  /* ---- 인증 화면 탭 (로그인 · 회원가입) ----
     주소(#/login · #/signup)와 화면 탭을 같이 맞춥니다. */
  let authTab = 'login';

  function setAuthTab(target) {
    authTab = target === 'signup' ? 'signup' : 'login';
    $$('[data-auth-tab]').forEach((t) => {
      const active = t.getAttribute('data-auth-tab') === authTab;
      t.classList.toggle('is-active', active);
      t.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    const loginForm = $('#loginForm');
    const signupForm = $('#signupForm');
    if (loginForm) {
      loginForm.hidden = authTab !== 'login';
      setMsg(loginForm.querySelector('[data-msg]'), '');
    }
    if (signupForm) {
      signupForm.hidden = authTab !== 'signup';
      setMsg(signupForm.querySelector('[data-msg]'), '');
    }
  }

  /* ---- 로그인 이메일 저장 (localStorage + IndexedDB 복사본) ----
     체크해 두면 다음에 로그인 화면을 열었을 때 이메일이 채워져 있습니다. */
  const SAVED_EMAIL_KEY = 'dorip-login-email';
  let savedEmailLoaded = false;

  async function prefillSavedEmail() {
    if (savedEmailLoaded) return;
    savedEmailLoaded = true;
    const form = $('#loginForm');
    if (!form) return;
    let email = '';
    try { email = (await authStorage.getItem(SAVED_EMAIL_KEY)) || ''; } catch (err) { email = ''; }
    email = String(email).trim();
    if (!email) return;
    const input = form.elements.email;
    const box = form.querySelector('[name="saveEmail"]');
    if (input && !input.value) input.value = email;   // 사용자가 이미 적은 값은 건드리지 않습니다
    if (box) box.checked = true;
  }

  async function storeLoginEmail(form) {
    if (!form) return;
    const box = form.querySelector('[name="saveEmail"]');
    const email = String((form.elements.email && form.elements.email.value) || '').trim();
    try {
      if (box && box.checked && email) await authStorage.setItem(SAVED_EMAIL_KEY, email);
      else if (box && !box.checked) await authStorage.removeItem(SAVED_EMAIL_KEY);
    } catch (err) { /* 저장·삭제에 실패해도 로그인은 그대로 */ }
  }

  function initAuthForms() {
    $$('[data-auth-tab]').forEach((tab) => {
      tab.addEventListener('click', () => {
        const target = tab.getAttribute('data-auth-tab');
        setAuthTab(target);
        /* 주소도 같이 바꿔 두어 새로고침해도 같은 탭이 열리게 합니다. */
        try {
          history.replaceState(null, '', target === 'signup' ? '#/signup' : '#/login');
        } catch (err) { /* 주소를 못 바꿔도 탭은 바뀝니다 */ }
      });
    });

    /* 로그인 화면을 처음 열 때 저장해 둔 이메일을 채워 넣습니다. */
    prefillSavedEmail();
    const saveEmailBox = $('#loginForm [name="saveEmail"]');
    if (saveEmailBox) {
      saveEmailBox.addEventListener('change', () => {
        /* 체크를 풀면 바로 지웁니다. */
        if (saveEmailBox.checked) return;
        authStorage.removeItem(SAVED_EMAIL_KEY).catch(() => { /* 무시 */ });
      });
    }

    const loginForm = $('#loginForm');
    if (loginForm) {
      loginForm.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const form = ev.currentTarget;
        const msg = form.querySelector('[data-msg]');
        const email = form.elements.email.value.trim();
        const password = form.elements.password.value;
        if (!email || !password) { setMsg(msg, '이메일과 비밀번호를 입력해 주세요.'); return; }
        if (!state.sb) { setMsg(msg, '연결 설정을 먼저 확인해 주세요.'); return; }

        /* [이메일 저장] 체크 상태대로 저장하거나 지웁니다. */
        await storeLoginEmail(form);

        const btn = form.querySelector('button[type="submit"]');
        btn.disabled = true;
        setMsg(msg, '');
        try {
          const res = await state.sb.auth.signInWithPassword({ email, password });
          if (res.error) {
            const text = authErrorText(res.error);
            setMsg(msg, text);
            return;
          }
          form.reset();
          toast('로그인했습니다.');
        } catch (err) {
          setMsg(msg, authErrorText(err));
        } finally {
          btn.disabled = false;
        }
      });
    }

    const signupForm = $('#signupForm');
    if (signupForm) {
      signupForm.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const form = ev.currentTarget;
        const msg = form.querySelector('[data-msg]');
        const name = form.elements.name.value.trim();
        const email = form.elements.email.value.trim();
        const password = form.elements.password.value;

        if (!name) { setMsg(msg, '이름을 입력해 주세요.'); form.elements.name.focus(); return; }
        if (!email) { setMsg(msg, '이메일을 입력해 주세요.'); form.elements.email.focus(); return; }
        if (!password || password.length < 6) { setMsg(msg, '비밀번호는 6자 이상으로 정해 주세요.'); form.elements.password.focus(); return; }
        if (!state.sb) { setMsg(msg, '연결 설정을 먼저 확인해 주세요.'); return; }

        const btn = form.querySelector('button[type="submit"]');
        btn.disabled = true;
        setMsg(msg, '');
        try {
          const res = await state.sb.auth.signUp({
            email, password, options: { data: { name } }
          });
          if (res.error) { setMsg(msg, authErrorText(res.error)); return; }

          const user = res.data && res.data.user;
          if (user && Array.isArray(user.identities) && user.identities.length === 0) {
            setMsg(msg, '이미 가입된 이메일입니다. 로그인해 주세요.');
            return;
          }
          form.reset();
          if (res.data && res.data.session) {
            toast('가입이 완료되었습니다. 승인을 기다려 주세요.');
            state.session = res.data.session;
            state.user = res.data.user;
            loadProfile();
          } else {
            setMsg(msg, '가입 신청이 접수되었습니다. 받은 메일의 인증 링크를 누른 뒤 로그인해 주세요.', true);
            toast('가입 확인 메일을 보냈습니다.');
          }
        } catch (err) {
          setMsg(msg, authErrorText(err));
        } finally {
          btn.disabled = false;
        }
      });
    }

    const refresh = $('#refreshProfileBtn');
    if (refresh) {
      refresh.addEventListener('click', () => {
        if (!state.user) { renderLogin(); return; }
        toast('승인 상태를 다시 확인합니다.');
        loadProfile();
      });
    }
  }

  /* ---------------------------------------------------------------- 이벤트 */
  function initEvents() {
    document.addEventListener('click', (ev) => {
      const t = ev.target;
      if (!t || !t.closest) return;

      const logout = t.closest('[data-logout]');
      if (logout) {
        if (!state.sb) return;
        state.sb.auth.signOut().then(() => {
          toast('로그아웃했습니다.');
          if (state.route === 'admin' || state.route === 'my') go('home');
        });
        return;
      }

      const refreshProfile = t.closest('[data-refresh-profile]');
      if (refreshProfile) { loadProfile(); return; }

      const retryMy = t.closest('[data-retry-my]');
      if (retryMy) {
        state.myError = '';
        state.myTried = true;
        loadMyData();
        return;
      }

      /* 희망 수업 시간 설문 — 배너 · 칸 선택 · 주 횟수 · 제출 · 관리자 CSV */
      if (t.closest('#surveyBannerBtn')) { openSurveySheet(); return; }
      const surveyCell = t.closest('#surveyGrid [data-slot]');
      if (surveyCell) { toggleSurveySlot(surveyCell.getAttribute('data-slot')); return; }
      const surveyFchip = t.closest('#surveyFreq [data-freq]');
      if (surveyFchip) { setSurveyFreq(surveyFchip.getAttribute('data-freq')); return; }
      if (t.closest('#surveySubmitBtn')) { submitSurvey(); return; }
      if (t.closest('#surveyCsvBtn')) { exportSurveyCsv(); return; }
      if (t.closest('#surveyReloadBtn')) { loadAdminSurvey(); return; }

      /* 로그인 전에 [수업 예약]을 누르면 중간 안내 없이 인증 화면으로 */
      const heroBook = t.closest('[data-hero-book]');
      if (heroBook && !state.user) {
        ev.preventDefault();
        go('login');
        return;
      }

      const seg = t.closest('[data-admin-tab]');
      if (seg) { state.adminFocus = null; switchAdminTab(seg.getAttribute('data-admin-tab')); return; }

      const actFilter = t.closest('[data-activity-filter]');
      if (actFilter) { setActivityFilter(actFilter.getAttribute('data-activity-filter')); return; }

      const actItem = t.closest('[data-activity-id]');
      if (actItem) { openActivityItem(actItem.getAttribute('data-activity-id')); return; }

      const memberStatusChip = t.closest('[data-member-status]');
      if (memberStatusChip) { setMemberFilter('status', memberStatusChip.getAttribute('data-member-status')); return; }

      const memberProgramChip = t.closest('[data-member-program]');
      if (memberProgramChip) { setMemberFilter('program', memberProgramChip.getAttribute('data-member-program')); return; }

      const chip = t.closest('[data-chapter]');
      if (chip) {
        state.activeChapter = chip.getAttribute('data-chapter');
        renderChapterChips();
        renderVideos();
        return;
      }

      const head = t.closest('.video-head');
      if (head) { toggleVideoCard(head.closest('.video-card')); return; }

      const dateChip = t.closest('[data-date]');
      if (dateChip) {
        state.selDate = dateChip.getAttribute('data-date');
        renderDateStrip();
        renderSlots();
        return;
      }

      const adminChip = t.closest('[data-admin-date]');
      if (adminChip) {
        state.adminFocus = null;
        state.adminDate = adminChip.getAttribute('data-admin-date');
        const input = $('#adminDate');
        if (input) input.value = state.adminDate;
        const blockDate = $('#blockDate');
        if (blockDate) blockDate.value = state.adminDate;
        /* 누른 칩만 활성으로 바꿉니다 — 칩 줄은 다시 그리지 않고 스크롤 위치도 그대로 둡니다. */
        renderAdminDateStrip();
        loadAdminDay();
        return;
      }

      const blockHourBtn = t.closest('[data-block-hour]');
      if (blockHourBtn) {
        const slot = ((state.adminDay && state.adminDay.slots) || [])
          .find((s) => Number(s.start_hour) === Number(blockHourBtn.getAttribute('data-block-hour')));
        if (slot) toggleSlotBlock(slot);
        return;
      }

      const unblockBtn = t.closest('[data-unblock-date]');
      if (unblockBtn) {
        const hour = unblockBtn.getAttribute('data-unblock-hour');
        setAdminBlock(unblockBtn.getAttribute('data-unblock-date'), hour === '' ? null : hour, false, null)
          .then((ok) => { if (ok) loadAdminDay(); });
        return;
      }

      const bookBtn = t.closest('[data-book-hour][data-book-program]');
      if (bookBtn) {
        if (bookBtn.disabled) return;
        bookSlot(bookBtn.getAttribute('data-book-program'), bookBtn.getAttribute('data-book-hour'));
        return;
      }

      const bookOpen = t.closest('[data-book-hour]');
      if (bookOpen) {
        const slot = slotsFor(state.selDate).find((s) => Number(s.start_hour) === Number(bookOpen.getAttribute('data-book-hour')));
        if (slot) openBookSheet(slot);
        return;
      }

      const cancelRes = t.closest('[data-cancel-res]');
      if (cancelRes) { openCancelSheet(cancelRes.getAttribute('data-cancel-res')); return; }

      /* 훈련 기록 — 접기/펼치기 · 페이지 이동 · 삭제 */
      if (t.closest('#historyToggle')) { setHistoryOpen(!state.historyOpen); return; }
      /* 차량번호 — 접기/펼치기 */
      if (t.closest('#carToggle')) { setCarOpen(!state.carOpen); return; }
      if (t.closest('#historyPrev')) { shiftHistoryPage(-1); return; }
      if (t.closest('#historyNext')) { shiftHistoryPage(1); return; }
      const hideRes = t.closest('[data-hide-res]');
      if (hideRes) { hideHistoryItem(hideRes.getAttribute('data-hide-res')); return; }

      const memberMore = t.closest('[data-member-more]');
      if (memberMore) { openMemberMenu(memberMore); return; }

      /* 더보기 시트의 항목 — 먼저 시트를 닫고 아래 기존 처리로 넘깁니다 */
      if (t.closest('#memberMenuList')) {
        const menuSheet = $('#memberMenuSheet');
        if (menuSheet && menuSheet.open) menuSheet.close();
      }

      const approve = t.closest('[data-approve]');
      if (approve) { toggleApprove(approve); return; }

      const memberName = t.closest('[data-member-name]');
      if (memberName) { openNameSheet(memberName.getAttribute('data-member-name')); return; }

      const memberCar = t.closest('[data-member-car]');
      if (memberCar) { openCarSheet(memberCar.getAttribute('data-member-car')); return; }

      const myCarClear = t.closest('#myCarClearBtn');
      if (myCarClear) {
        const carForm = $('#myCarForm');
        if (carForm && carForm.elements.car_number) {
          carForm.elements.car_number.value = '';
          submitMyCar(carForm);
        }
        return;
      }

      const carClear = t.closest('#carClearBtn');
      if (carClear) {
        const carForm = $('#carForm');
        if (carForm && carForm.elements.car_number) {
          carForm.elements.car_number.value = '';
          submitCarForm(carForm);
        }
        return;
      }

      const passDoneToggle = t.closest('[data-pass-done-toggle]');
      if (passDoneToggle) { togglePassDone(passDoneToggle); return; }

      const passMore = t.closest('[data-pass-more]');
      if (passMore) { togglePassDoneForm(passMore); return; }

      const memberPass = t.closest('[data-member-pass]');
      if (memberPass) { openPassSheet(memberPass.getAttribute('data-member-pass')); return; }

      const memberDelete = t.closest('[data-member-delete]');
      if (memberDelete) {
        deleteMember(memberDelete.getAttribute('data-member-delete'), memberDelete);
        return;
      }

      const passDelete = t.closest('[data-pass-delete]');
      if (passDelete) {
        deletePass(passDelete.getAttribute('data-pass-delete'), passDelete);
        return;
      }

      const manual = t.closest('[data-manual-hour]');
      if (manual) { openManualSheet(manual.getAttribute('data-manual-hour')); return; }

      const attendAllPeriod = t.closest('[data-attend-all-period]');
      if (attendAllPeriod) { attendAllInPeriod(attendAllPeriod.getAttribute('data-attend-all-period')); return; }

      const attendAll = t.closest('[data-attend-all-slot]');
      if (attendAll) { attendAllInSlot(attendAll.getAttribute('data-attend-all-slot')); return; }

      const status = t.closest('[data-status][data-res]');
      if (status) {
        setReservationStatus(status.getAttribute('data-res'), status.getAttribute('data-status'));
        return;
      }

      const edit = t.closest('[data-edit]');
      if (edit) {
        const vid = state.videos.find((v) => String(v.id) === String(edit.getAttribute('data-edit')));
        if (vid) fillVideoForm(vid);
        return;
      }

      const del = t.closest('[data-delete]');
      if (del) { deleteVideo(del.getAttribute('data-delete')); return; }

      const prev = t.closest('#adminPrevDay');
      if (prev) { state.adminFocus = null; shiftAdminDay(-1); return; }
      const next = t.closest('#adminNextDay');
      if (next) { state.adminFocus = null; shiftAdminDay(1); return; }
      const todayBtn = t.closest('#adminTodayBtn');
      if (todayBtn) {
        state.adminFocus = null;
        state.adminDate = (state.overview && state.overview.today) || toIso(new Date());
        const input = $('#adminDate');
        if (input) input.value = state.adminDate;
        const blockDate = $('#blockDate');
        if (blockDate) blockDate.value = state.adminDate;
        /* 오늘로 선택하고 오늘 칩을 가로 가운데에 맞춥니다. */
        state.adminStripCenterPending = true;
        renderAdminDateStrip();
        loadAdminDay();
        return;
      }
    });

    document.addEventListener('input', (ev) => {
      if (ev.target && ev.target.id === 'surveyNote') setMsg($('#surveyMsg'), '');
    });

    document.addEventListener('change', (ev) => {
      if (ev.target && ev.target.id === 'privateMember') { updatePrivateNote(); return; }
      const form = ev.target.closest ? ev.target.closest('.pass-edit') : null;
      if (!form) return;
      const name = ev.target.name;
      if (name !== 'program_type' && name !== 'total_sessions' && name !== 'started_on') return;
      const program = form.elements.program_type.value;
      const total = parseInt(form.elements.total_sessions.value, 10) || 5;
      const started = form.elements.started_on.value || toIso(new Date());
      form.elements.expires_on.value = addDaysIso(started, defaultDays(program, total));
    });

    document.addEventListener('submit', (ev) => {
      const form = ev.target;
      if (form.id === 'videoForm') { ev.preventDefault(); submitVideoForm(form); return; }
      if (form.id === 'nameForm') { ev.preventDefault(); submitNameForm(form); return; }
      if (form.id === 'carForm') { ev.preventDefault(); submitCarForm(form); return; }
      if (form.id === 'myCarForm') { ev.preventDefault(); submitMyCar(form); return; }
      if (form.matches && form.matches('.pass-edit')) { ev.preventDefault(); submitPassForm(form); return; }
    });

    const videoCancel = $('#videoCancelBtn');
    if (videoCancel) videoCancel.addEventListener('click', () => resetVideoForm(false));

    const showForm = $('#showVideoFormBtn');
    if (showForm) {
      showForm.addEventListener('click', () => {
        const form = $('#videoForm');
        resetVideoForm(true);
        form.hidden = false;
        form.elements.chapter.focus();
        form.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    }

    const refreshMembers = $('#refreshMembersBtn');
    if (refreshMembers) refreshMembers.addEventListener('click', () => loadAdminMembers(true));

    const memberFilterToggle = $('#memberFilterToggle');
    if (memberFilterToggle) memberFilterToggle.addEventListener('click', toggleMemberFilter);

    const pushToggle = $('#pushToggle');
    if (pushToggle) pushToggle.addEventListener('click', () => setPushExpanded(!PUSH.open));

    const refreshActivity = $('#refreshActivityBtn');
    if (refreshActivity) refreshActivity.addEventListener('click', () => { loadActivity(true); });

    const activityBell = $('#activityBell');
    if (activityBell) activityBell.addEventListener('click', openActivitySheet);

    const activityMore = $('#activityMoreBtn');
    if (activityMore) activityMore.addEventListener('click', () => { loadActivity(false); });

    const dateInput = $('#adminDate');
    if (dateInput) {
      dateInput.addEventListener('change', () => {
        const v = dateInput.value;
        if (!v) return;
        state.adminFocus = null;
        state.adminDate = v;
        const blockDate = $('#blockDate');
        if (blockDate) blockDate.value = v;
        state.adminStripReveal = true;
        loadAdminDay();
      });
    }

    const blockDayBtn = $('#adminBlockDayBtn');
    if (blockDayBtn) blockDayBtn.addEventListener('click', toggleDayBlock);

    const privateOpenBtn = $('#adminPrivateBtn');
    if (privateOpenBtn) privateOpenBtn.addEventListener('click', () => openPrivateSheet(null));

    const blockAddBtn = $('#blockAddBtn');
    if (blockAddBtn) blockAddBtn.addEventListener('click', submitBlockPanel);
  }

  function shiftAdminDay(delta) {
    if (!state.adminDate) state.adminDate = toIso(new Date());
    state.adminDate = addDaysIso(state.adminDate, delta);
    const input = $('#adminDate');
    if (input) input.value = state.adminDate;
    const blockDate = $('#blockDate');
    if (blockDate) blockDate.value = state.adminDate;
    state.adminStripReveal = true;
    loadAdminDay();
  }

  /* ---------------------------------------------------------------- 예약 알림 (웹 푸시) */
  const PUSH_LABEL = {
    checking: '확인 중',
    on: '켜짐',
    off: '꺼짐',
    'need-install': '설치 필요',
    blocked: '차단됨',
    unsupported: '지원 안 됨',
    error: '오류'
  };
  const PUSH_BADGE = {
    checking: '',
    on: 'is-ok',
    off: '',
    'need-install': 'is-warn',
    blocked: 'is-warn',
    unsupported: '',
    error: 'is-danger'
  };

  const PUSH = { state: 'checking', busy: false, error: '', open: false };
  let savedPushEndpoint = '';

  function pushSupported() {
    return ('serviceWorker' in navigator) && ('PushManager' in window) && ('Notification' in window);
  }
  function isIosDevice() {
    const ua = navigator.userAgent || '';
    if (/iphone|ipad|ipod/i.test(ua)) return true;
    return navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1;
  }
  function isStandaloneApp() {
    if (navigator.standalone === true) return true;
    return !!(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
  }
  function urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    const raw = atob(base64);
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
    return out;
  }
  function vapidPublicKey() {
    const p = cfg.push || {};
    return String(p.vapidPublicKey || '').trim();
  }

  function paintPush() {
    const card = $('#pushCard');
    if (!card) return;
    const badge = $('#pushBadge');
    const hint = $('#pushHint');
    const label = $('#pushStateLabel');
    const onBtn = $('#pushOnBtn');
    const offBtn = $('#pushOffBtn');
    const testBtn = $('#pushTestBtn');

    const s = PUSH.state;
    card.classList.remove('is-on', 'is-off', 'is-blocked');
    card.classList.add(s === 'on' ? 'is-on' : (s === 'blocked' || s === 'need-install') ? 'is-blocked' : 'is-off');

    const hints = {
      checking: '알림 상태를 확인하는 중입니다.',
      on: '이 기기로 새 예약·취소 알림이 옵니다. 알림을 누르면 이 화면이 열립니다.',
      off: '알림을 켜면 회원이 예약하거나 취소할 때 바로 알려 드립니다.',
      'need-install': "'홈 화면에 추가' 후 열어야 알림을 켤 수 있습니다. 사파리 아래 공유 버튼 → '홈 화면에 추가'를 누른 뒤, 홈 화면의 도립 앱으로 열어 주세요.",
      blocked: '알림이 차단되어 있습니다. 아이폰 설정 > 알림 > 도립 에서 [알림 허용]을 켜 주세요.',
      unsupported: '이 브라우저는 알림을 지원하지 않습니다. 아이폰은 홈 화면에 추가한 앱에서 열어 주세요.',
      error: PUSH.error || '알림 상태를 확인하지 못했습니다.'
    };

    if (label) label.textContent = '예약 알림';
    if (badge) {
      badge.textContent = PUSH_LABEL[s] || '';
      badge.className = 'badge ' + (PUSH_BADGE[s] || '');
    }
    if (hint) hint.textContent = hints[s] || hints.off;

    const canTurnOn = s === 'off' || s === 'error';
    if (onBtn) {
      onBtn.hidden = !(canTurnOn || s === 'blocked' || s === 'need-install');
      onBtn.disabled = PUSH.busy;
      onBtn.textContent = s === 'blocked' ? '다시 시도' : '알림 켜기';
    }
    if (offBtn) offBtn.hidden = s !== 'on';
    if (testBtn) testBtn.hidden = s !== 'on';
  }

  /* 예약 알림 카드도 기본은 접힘 — 헤더를 누르면 설명과 버튼이 펼쳐집니다 */
  function setPushExpanded(open) {
    PUSH.open = !!open;
    const head = $('#pushToggle');
    const body = $('#pushBody');
    if (head) head.setAttribute('aria-expanded', PUSH.open ? 'true' : 'false');
    if (body) body.hidden = !PUSH.open;
  }

  async function currentPushSubscription() {
    if (!pushSupported()) return null;
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      if (!reg) return null;
      return await reg.pushManager.getSubscription();
    } catch (err) {
      return null;
    }
  }

  async function savePushSubscription(sub, force) {
    if (!sub || !state.sb || !state.user) return;
    if (!force && savedPushEndpoint === sub.endpoint) return;
    const json = (typeof sub.toJSON === 'function') ? sub.toJSON() : {};
    const keys = (json && json.keys) || {};
    if (!keys.p256dh || !keys.auth) return;
    const { error } = await state.sb.from('push_subscriptions').upsert({
      user_id: state.user.id,
      endpoint: sub.endpoint,
      p256dh: keys.p256dh,
      auth: keys.auth,
      user_agent: (navigator.userAgent || '').slice(0, 300)
    }, { onConflict: 'endpoint' });
    if (error) throw error;
    savedPushEndpoint = sub.endpoint;
  }

  async function refreshPush(opts) {
    const save = !opts || opts.save !== false;
    if (!pushSupported()) { PUSH.state = 'unsupported'; paintPush(); return; }
    if (isIosDevice() && !isStandaloneApp()) { PUSH.state = 'need-install'; paintPush(); return; }
    const before = PUSH.state;
    if (before === 'checking') paintPush();
    const sub = await currentPushSubscription();
    if (Notification.permission === 'denied') {
      PUSH.state = 'blocked';
    } else if (sub) {
      PUSH.state = 'on';
      if (save) savePushSubscription(sub, false).catch(() => { /* 저장 실패는 화면만 유지 */ });
    } else {
      PUSH.state = 'off';
    }
    paintPush();
  }

  /* ---- 로그인 직후 구독 자동 동기화 ----
     관리 탭을 열지 않아도, 프로필을 불러온 김에 이 기기의 푸시 구독을 DB에 최신으로 맞춥니다.
     (아이폰에서 구독 주소가 바뀌거나 기기를 새로 홈 화면에 추가했을 때 알림이 끊기지 않게) */
  let pushSyncedUser = '';
  let pushSyncedAt = 0;

  function syncPushForDevice() {
    if (!state.sb || !state.user) return;
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    if (pushSyncedUser === state.user.id && Date.now() - pushSyncedAt < 60000) return;
    pushSyncedUser = state.user.id;
    pushSyncedAt = Date.now();
    /* push_subscriptions 는 관리자만 읽고 쓸 수 있어(RLS), 관리자 기기만 DB에 기록하고
       회원 기기는 알림 상태 표시만 맞춥니다. */
    refreshPush({ save: isAdmin(state.profile) }).catch(() => { /* 조용히 무시 */ });
  }

  async function enablePush() {
    if (PUSH.busy) return;
    if (!pushSupported()) {
      toast('이 브라우저에서는 알림을 켤 수 없습니다.');
      return;
    }
    if (isIosDevice() && !isStandaloneApp()) {
      toast("'홈 화면에 추가' 후 열어야 알림을 켤 수 있습니다.");
      PUSH.state = 'need-install';
      paintPush();
      return;
    }
    const key = vapidPublicKey();
    if (!key) { toast('알림 공개키가 설정되지 않았습니다.'); return; }

    PUSH.busy = true;
    paintPush();
    try {
      // 아이폰 사파리는 '누른 순간'에 권한을 물어야 합니다. 먼저 묻습니다.
      let permission = Notification.permission;
      if (permission !== 'granted') permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        await refreshPush();
        toast(permission === 'denied'
          ? '알림이 차단되어 있습니다. 아이폰 설정 > 알림 > 도립 에서 허용해 주세요.'
          : '알림 권한을 허용해야 켤 수 있습니다.');
        return;
      }

      if (!('serviceWorker' in navigator)) throw new Error('서비스 워커를 쓸 수 없습니다.');
      let reg = await navigator.serviceWorker.getRegistration();
      if (!reg) {
        await navigator.serviceWorker.register('sw.js');
      }
      reg = await navigator.serviceWorker.ready;

      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(key)
        });
      }
      await savePushSubscription(sub, true);
      PUSH.state = 'on';
      paintPush();
      toast('예약 알림을 켰습니다. 테스트 알림으로 확인해 보세요.');
    } catch (err) {
      PUSH.error = '알림을 켜지 못했습니다. ' + ((err && err.message) || '잠시 후 다시 시도해 주세요.');
      PUSH.state = 'error';
      paintPush();
      toast(PUSH.error);
    } finally {
      PUSH.busy = false;
      paintPush();
    }
  }

  async function disablePush() {
    if (PUSH.busy) return;
    PUSH.busy = true;
    paintPush();
    try {
      const sub = await currentPushSubscription();
      if (sub) {
        const endpoint = sub.endpoint;
        try { await sub.unsubscribe(); } catch (err) { /* 이미 해제됨 */ }
        if (state.sb && state.user) {
          await state.sb.from('push_subscriptions').delete().eq('endpoint', endpoint);
        }
        savedPushEndpoint = '';
      }
      PUSH.state = 'off';
      toast('예약 알림을 껐습니다.');
    } catch (err) {
      toast('알림을 끄지 못했습니다. ' + ((err && err.message) || ''));
    } finally {
      PUSH.busy = false;
      await refreshPush();
    }
  }

  async function sendTestPush() {
    if (!state.sb) return;
    const btn = $('#pushTestBtn');
    if (btn) { btn.disabled = true; btn.textContent = '보내는 중…'; }
    try {
      const { data, error } = await state.sb.functions.invoke('send-reservation-push', { body: { test: true } });
      if (error) throw error;
      if (data && data.ok && data.sent > 0) {
        toast('테스트 알림을 보냈습니다. 잠시 후 도착합니다.');
      } else if (data && data.ok) {
        toast('보낼 구독이 없습니다. 알림을 먼저 켜 주세요.');
      } else {
        toast('테스트 알림을 보내지 못했습니다. ' + ((data && data.error) || ''));
      }
    } catch (err) {
      toast('테스트 알림 실패: ' + ((err && err.message) || '잠시 후 다시 시도해 주세요.'));
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '테스트 알림'; }
    }
  }

  async function resubscribePush() {
    if (!pushSupported() || Notification.permission !== 'granted') return;
    const sub = await currentPushSubscription();
    if (!sub) return;
    try {
      await savePushSubscription(sub, true);
      PUSH.state = 'on';
    } catch (err) { /* 조용히 무시 */ }
    paintPush();
  }

  function initPush() {
    const onBtn = $('#pushOnBtn');
    if (onBtn) onBtn.addEventListener('click', enablePush);
    const offBtn = $('#pushOffBtn');
    if (offBtn) offBtn.addEventListener('click', disablePush);
    const testBtn = $('#pushTestBtn');
    if (testBtn) testBtn.addEventListener('click', sendTestPush);
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', (ev) => {
        if (!ev.data) return;
        if (ev.data.type === 'dorip:push-resubscribe') resubscribePush();
        /* 알림을 눌렀을 때 서비스 워커가 알려 주는 목적지 주소로 화면을 옮깁니다. */
        if (ev.data.type === 'dorip:notification-route') openNotificationRoute(ev.data.url);
      });
    }
  }

  /* ------------------------------------------------------------ 앱 아이콘 배지 */
  /* 홈 화면 앱 아이콘의 알림 배지를 지웁니다. 앱을 열었을 때·화면으로 돌아왔을 때·
     창이 다시 활성화됐을 때 실행합니다. 서비스 워커에도 알려 누적 수를 0으로 맞춥니다. */
  function clearAppBadge() {
    try {
      if ('clearAppBadge' in navigator) Promise.resolve(navigator.clearAppBadge()).catch(() => {});
    } catch (err) { /* 배지 미지원 */ }
    try {
      const send = (sw) => { if (sw) sw.postMessage({ type: 'CLEAR_BADGE' }); };
      if (navigator.serviceWorker) {
        if (navigator.serviceWorker.controller) send(navigator.serviceWorker.controller);
        else navigator.serviceWorker.ready.then((reg) => send(reg.active)).catch(() => {});
      }
    } catch (err) { /* 무시 */ }
  }

  function initAppBadge() {
    if (!('clearAppBadge' in navigator) && !('serviceWorker' in navigator)) return;
    clearAppBadge();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') clearAppBadge();
    });
    window.addEventListener('focus', clearAppBadge);
  }

  /* ---------------------------------------------------------------- 모바일 키보드 */
  /* 아이폰(사파리·홈 화면 앱)은 가상 키보드가 올라와도 레이아웃 화면 높이가 줄지 않습니다.
     그래서 화면 아래에 고정된 하단 시트(.sheet)가 키보드 뒤로 깔려 보이지 않습니다.
     visualViewport 로 키보드 높이를 재서 --kb-offset 만큼 시트를 올리고,
     보이는 높이(--vvh) 안에 들어오게 맞춥니다. (styles.css 의 .sheet 규칙) */
  function keyboardOffsetPx() {
    const vv = window.visualViewport;
    if (!vv) return 0;
    const layoutH = Math.max(window.innerHeight || 0, document.documentElement.clientHeight || 0);
    const gap = Math.round(layoutH - vv.height - (vv.offsetTop || 0));
    /* 사파리 주소창이 접히고 펴지는 정도(수십 px)는 키보드로 보지 않습니다. */
    return gap > 100 ? gap : 0;
  }

  function syncSheetViewport() {
    const root = document.documentElement;
    const vv = window.visualViewport;
    const kb = keyboardOffsetPx();
    root.style.setProperty('--kb-offset', kb + 'px');
    root.style.setProperty('--vvh', Math.round((vv ? vv.height : window.innerHeight) || 0) + 'px');
    return kb;
  }

  /* 입력칸을 누르면 올라오는 가상 키보드가 하단 탭바·하단 시트에 입력칸을 가리는 문제를 막습니다.
     입력 중에는 body 에 kbd-open 을 붙여 탭바를 감추고, 입력칸을 화면 안으로 옮깁니다. */
  function initKeyboardAware() {
    const FIELD_TYPES = ['text', 'email', 'password', 'search', 'tel', 'url', 'number',
      'date', 'datetime-local', 'month', 'week', 'time'];

    function isTypeField(el) {
      if (!el || !el.tagName) return false;
      const tag = el.tagName;
      if (tag === 'TEXTAREA') return !el.disabled && !el.readOnly;
      if (tag === 'SELECT') return !el.disabled;
      if (tag !== 'INPUT') return false;
      if (el.disabled || el.readOnly) return false;
      return FIELD_TYPES.indexOf(String(el.type || 'text').toLowerCase()) !== -1;
    }

    let closeTimer = 0;
    let scrollTimer = 0;
    let settleTimer = 0;

    function setOpen(open) {
      if (document.body.classList.contains('kbd-open') === open) return;
      document.body.classList.toggle('kbd-open', open);
    }

    function viewBox() {
      const vv = window.visualViewport;
      if (!vv) return { top: 0, height: window.innerHeight };
      return { top: vv.offsetTop || 0, height: vv.height };
    }

    function inSheet(el) {
      return !!(el && el.closest && el.closest('dialog.sheet'));
    }

    function keepInView(el) {
      if (!el || !el.getBoundingClientRect) return;

      /* 하단 시트 안의 입력칸: 시트 자체가 키보드 위로 올라오므로
         시트 안에서만 조금 스크롤해 보이게 합니다. */
      if (inSheet(el)) {
        try {
          el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        } catch (err) {
          try { el.scrollIntoView(); } catch (err2) { /* 무시 */ }
        }
        return;
      }

      const box = el.getBoundingClientRect();
      const view = viewBox();
      const header = $('.site-header');
      const headH = header ? header.offsetHeight : 58;
      const topLimit = view.top + headH + 12;
      const bottomLimit = view.top + view.height - 16;
      if (box.top >= topLimit && box.bottom <= bottomLimit) return;
      try {
        el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      } catch (err) {
        el.scrollIntoView();
      }
    }

    /* 키보드가 올라오거나 내려갈 때: 시트 위치를 다시 맞추고 입력칸을 보이게 */
    function onViewportChange() {
      const kb = syncSheetViewport();
      setOpen(kb > 0 || isTypeField(document.activeElement));
      window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(() => {
        const el = document.activeElement;
        if (inSheet(el)) keepInView(el);
      }, 140);
    }

    document.addEventListener('focusin', (ev) => {
      const el = ev.target;
      if (!isTypeField(el)) return;
      window.clearTimeout(closeTimer);
      setOpen(true);
      syncSheetViewport();
      /* 키보드가 다 올라온 뒤에 위치를 보정합니다 */
      window.clearTimeout(scrollTimer);
      scrollTimer = window.setTimeout(() => {
        if (document.activeElement === el) {
          syncSheetViewport();
          keepInView(el);
        }
      }, 260);
    }, true);

    document.addEventListener('focusout', () => {
      window.clearTimeout(closeTimer);
      closeTimer = window.setTimeout(() => {
        if (!isTypeField(document.activeElement)) {
          setOpen(false);
          syncSheetViewport();
        }
      }, 140);
    }, true);

    /* iOS 는 visualViewport 높이가 줄어드는 것으로만 키보드를 알 수 있습니다.
       (안드로이드는 화면 높이 자체가 줄어들어 비율이 그대로라 입력 포커스로 판단합니다.) */
    const vv = window.visualViewport;
    if (vv) {
      vv.addEventListener('resize', onViewportChange);
      vv.addEventListener('scroll', syncSheetViewport);
    }
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('orientationchange', onViewportChange);
    syncSheetViewport();

    /* 화면을 옮기면 입력 상태를 풀어 탭바를 되돌립니다 */
    window.addEventListener('hashchange', () => {
      const el = document.activeElement;
      if (isTypeField(el) && el.blur) el.blur();
      setOpen(false);
      syncSheetViewport();
    });
  }

  /* ---------------------------------------------------------------- 당겨서 새로고침 */
  /* 홈 화면 앱(PWA)·모바일 사파리에서 화면 맨 위를 손가락으로 충분히 당기면
     페이지를 새로고침합니다. 살짝 스치는 제스처로 발동하지 않도록
     인디케이터가 88px(손가락 이동 약 160px) 이상 내려왔을 때만 발동합니다. */
  function initPullToRefresh() {
    const ind = $('#ptrIndicator');
    if (!ind) return;
    const icon = $('#ptrIcon');
    const label = $('#ptrLabel');
    const header = $('.site-header');
    /* 당기는 동안 헤더·안내 배너·본문·푸터를 통째로 그만큼 내려,
       인디케이터가 화면 최상단 빈자리에 자연스럽게 내려오게 합니다 */
    const shiftEls = [header]
      .concat(Array.prototype.slice.call(document.querySelectorAll('.notice')))
      .concat([$('#main'), $('.site-footer')])
      .filter(Boolean);

    const THRESHOLD = 88;   /* 발동 기준 표시 거리(px) */
    const MAX_PULL = 120;   /* 최대 표시 당김(px) */
    const DAMPING = 0.55;   /* 손가락 이동 대비 표시 비율 — 충분히 당겨야 발동 */
    const HOLD_Y = 58;      /* 새로고침 중 인디케이터가 머무는 위치(px) */

    let tracking = false;   /* 손가락을 누르고 추적 중 */
    let pulling = false;    /* 최상단에서 아래로 당김 확정 */
    let refreshing = false;
    let startX = 0;
    let startY = 0;
    let pull = 0;
    let armed = false;

    function atTop() {
      return (window.scrollY || window.pageYOffset || 0) <= 0 &&
        (document.documentElement.scrollTop || 0) <= 0 &&
        (document.body.scrollTop || 0) <= 0;
    }

    /* 모달·하단 시트·키보드 입력 중에는 동작하지 않습니다 */
    function blocked() {
      if (document.querySelector('dialog[open]')) return true;
      if (document.body.classList.contains('kbd-open')) return true;
      return false;
    }

    function inEditable(target) {
      return !!(target && target.closest &&
        target.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]'));
    }

    /* 손가락이 닿은 곳 위쪽에 이미 내려가 있는 내부 스크롤 상자가 있으면 막습니다 */
    function inScrolledBox(target) {
      let el = target && target.nodeType === 1 ? target : (target && target.parentElement);
      while (el && el !== document.body && el !== document.documentElement) {
        if (el.scrollHeight > el.clientHeight + 2 && el.scrollTop > 0) {
          const oy = window.getComputedStyle(el).overflowY;
          if (oy === 'auto' || oy === 'scroll' || oy === 'overlay') return true;
        }
        el = el.parentElement;
      }
      return false;
    }

    function setArmedState(on) {
      armed = on;
      ind.classList.toggle('is-armed', on);
      if (icon) icon.textContent = on ? '↻' : '↓';
      if (label) label.textContent = on ? '놓으면 새로고침' : '당겨서 새로고침';
    }

    /* 당기는 동안 헤더를 그만큼 내려, 인디케이터가 헤더 글씨를 덮지 않고
       그 위 빈자리에 자연스럽게 내려오게 합니다 */
    function setHeaderShift(px, animate) {
      const tr = 'translate3d(0, ' + px.toFixed(1) + 'px, 0)';
      const trans = animate ? 'transform .24s cubic-bezier(.22, .8, .3, 1)' : 'none';
      for (let i = 0; i < shiftEls.length; i++) {
        const el = shiftEls[i];
        if (px === 0 && animate && el.dataset.ptrShifted !== '1') continue;
        el.style.transition = trans;
        el.style.transform = tr;
        if (px === 0) delete el.dataset.ptrShifted;
        else el.dataset.ptrShifted = '1';
      }
    }

    function render() {
      const p = Math.max(0, Math.min(MAX_PULL, pull));
      ind.style.setProperty('--ptr-pull', p.toFixed(1) + 'px');
      /* 40px 정도 당기면 인디케이터가 또렷하게 보입니다 */
      ind.style.opacity = refreshing ? '1' : String(Math.min(1, p / 40));
      if (!refreshing) {
        setArmedState(p >= THRESHOLD);
        setHeaderShift(p, false);
      }
    }

    function reset(animate) {
      ind.classList.toggle('is-animating', animate !== false);
      ind.classList.remove('is-armed', 'is-refreshing');
      armed = false;
      pull = 0;
      if (icon) icon.textContent = '↓';
      if (label) label.textContent = '당겨서 새로고침';
      ind.style.setProperty('--ptr-pull', '0px');
      ind.style.opacity = '0';
      setHeaderShift(0, animate !== false);
    }

    function startRefresh() {
      if (refreshing) return;
      refreshing = true;
      armed = false;
      pull = HOLD_Y;
      ind.classList.remove('is-armed');
      ind.classList.add('is-animating', 'is-refreshing');
      if (icon) icon.textContent = '↻';
      if (label) label.textContent = '새로고침 중…';
      ind.style.setProperty('--ptr-pull', HOLD_Y + 'px');
      ind.style.opacity = '1';
      setHeaderShift(HOLD_Y, true);
      /* 문구가 보이도록 잠시 머문 뒤 새로고침합니다 */
      window.setTimeout(() => {
        window.location.reload();
      }, 360);
    }

    function onStart(ev) {
      if (refreshing) return;
      if (!ev.touches || ev.touches.length !== 1) { tracking = false; pulling = false; return; }
      if (!atTop() || blocked() || inEditable(ev.target) || inScrolledBox(ev.target)) {
        tracking = false;
        pulling = false;
        return;
      }
      tracking = true;
      pulling = false;
      armed = false;
      startX = ev.touches[0].clientX;
      startY = ev.touches[0].clientY;
      pull = 0;
    }

    function onMove(ev) {
      if (!tracking || refreshing) return;
      if (ev.touches && ev.touches.length > 1) {
        tracking = false;
        pulling = false;
        reset(true);
        return;
      }
      const t = ev.touches && ev.touches[0];
      if (!t) return;
      const dx = t.clientX - startX;
      const dy = t.clientY - startY;

      if (!pulling) {
        /* 가로로 더 움직이면(칩 가로 스크롤 등) 당겨서 새로고침을 포기합니다 */
        if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy)) { tracking = false; return; }
        if (dy < -6) { tracking = false; return; }   /* 위로 밀면 평소처럼 스크롤 */
        if (dy < 8) return;                          /* 아직 방향이 정해지지 않음 */
        if (!atTop() || blocked()) { tracking = false; return; }
        pulling = true;
        ind.classList.remove('is-animating');
        if (ev.cancelable) ev.preventDefault();
      }

      if (!atTop()) {
        tracking = false;
        pulling = false;
        reset(true);
        return;
      }
      if (dy <= 0) {
        pull = 0;
        render();
        if (dy < -6) { tracking = false; pulling = false; reset(true); }
        return;
      }
      pull = Math.min(MAX_PULL, dy * DAMPING);
      if (ev.cancelable) ev.preventDefault();
      render();
    }

    function onEnd() {
      if (!tracking && !pulling) return;
      const wasPulling = pulling;
      const reached = pull >= THRESHOLD;
      tracking = false;
      pulling = false;
      if (!wasPulling) return;
      if (reached) startRefresh();
      else reset(true);
    }

    window.addEventListener('touchstart', onStart, { passive: true });
    window.addEventListener('touchmove', onMove, { passive: false });
    window.addEventListener('touchend', onEnd, { passive: true });
    window.addEventListener('touchcancel', onEnd, { passive: true });
  }

  /* ---------------------------------------------------------------- 시작 */
  function renderAll() {
    syncHeroBook();
    renderAccount();
    if (state.route === 'login') renderLogin();
    if (state.route === 'my') renderMy();
    if (state.route === 'guide') renderGuide();
    if (state.route === 'admin') renderAdmin();
    renderSurveyBanner();
  }

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    if (location.protocol !== 'https:') return;
    navigator.serviceWorker.register('sw.js').catch(() => { /* 설치만 안 되고 사이트는 정상 */ });
  }

  function start() {
    initTheme();
    initSiteCopy();
    initContactGuard();
    initKeyboardAware();
    initPullToRefresh();
    initConfirm();
    initSheets();
    initSurveySheetDrag();
    initAuthForms();
    initEvents();
    initPush();
    initAppBadge();
    initSessionKeepAlive();
    initBlockPanel();
    initSupabase();
    initRouter();
    renderAll();
    registerServiceWorker();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
