/* =============================================================================
 * 도립 해부학 챌린지 — 1~4주차 공용 계정 · 기기 간 진도 동기화 모듈
 * 파일: Dorip/quiz/auth.js
 * 사용: quiz/index.html (허브) 과 quiz/week1~4/index.html 에서 <script src> 로 불러 쓴다.
 * -----------------------------------------------------------------------------
 * · 공용 localStorage 키
 *     aw.session_token : 90일 로그인 세션 토큰 (1~4주차 공용 — 한 번 로그인하면 전 주차 로그인)
 *     aw.account       : { account_id, login_id, display_name } 캐시
 *     aw1.admin_session / aw1.admin_saved_email : 운영자 세션 (1~4주차 공용, week3 포함)
 *     aw1~aw4.day1~7   : 주차별 일차 진도 (기존 페이지가 읽는 형식 그대로 씀)
 * · 서버: Supabase 프로젝트 Dorip (yarieqkukjtxmhxemkjx) 의 SECURITY DEFINER RPC
 *     quiz_register / quiz_login / quiz_me / quiz_logout / quiz_save_progress
 *     admin_list_anatomy_quiz_accounts (운영자 수강생 현황)
 * · 서버 스키마(Dorip/quiz/week1/schema.sql)가 아직 실행되지 않았거나 네트워크가
 *   끊겨도 로컬 풀이는 그대로 진행되도록 모든 서버 호출은 조용히 실패한다.
 * ============================================================================= */
(function(){
'use strict';

var SUPABASE_URL = 'https://yarieqkukjtxmhxemkjx.supabase.co';
var SUPABASE_KEY = 'sb_publishable_HxIyc9fNO8Jrxvif3s7vJA_vpXoTF_S';
var LS_TOKEN = 'aw.session_token';
var LS_ACCOUNT = 'aw.account';
var ADMIN_SESSION_KEY = 'aw1.admin_session';

/* 서버 quiz_key → 이 기기의 localStorage 접두사 (1~4주차 공용 진도) */
var QUIZ_TO_PREFIX = {
  'anatomy-week1': 'aw1', 'week1': 'aw1',
  'anatomy-week2': 'aw2',
  'anatomy-week3': 'aw3',
  'anatomy-week4': 'aw4'
};
var PREFIX_TO_QUIZ = { aw1: 'anatomy-week1', aw2: 'anatomy-week2', aw3: 'anatomy-week3', aw4: 'anatomy-week4' };
var WEEK_LIST = [
  { key: 'anatomy-week1', prefix: 'aw1', label: '1주차', max: 70 },
  { key: 'anatomy-week2', prefix: 'aw2', label: '2주차', max: 69 },
  { key: 'anatomy-week3', prefix: 'aw3', label: '3주차', max: 70 },
  { key: 'anatomy-week4', prefix: 'aw4', label: '4주차', max: 70 }
];

var state = {
  token: null,
  account: null,
  modal: null,       /* 로그인/회원가입 모달 상태 */
  students: null,    /* 운영자 수강생 현황 모달 상태 */
  opts: {}
};
var opts = state.opts;
var barEl = null;
var modalEl = null;
var bound = false;
var syncing = null;

/* ───────── 기본 도우미 ───────── */
function esc(s){
  return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){ return { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]; });
}
function rpcHeaders(){
  return { 'apikey': SUPABASE_KEY, 'Authorization': 'Bearer ' + SUPABASE_KEY, 'Content-Type': 'application/json' };
}
function showToast(msg){
  try{ if(typeof window.toast === 'function'){ window.toast(msg); return; } }catch(e){}
  var el = document.getElementById('qa-toast');
  if(!el){
    el = document.createElement('div');
    el.id = 'qa-toast';
    el.setAttribute('role', 'status');
    el.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:#2b211a;color:#f6f0e4;font-size:14px;font-weight:600;border-radius:99px;padding:11px 18px;z-index:95;white-space:nowrap;box-shadow:0 8px 22px -8px rgba(0,0,0,.4);transition:opacity .2s;font-family:inherit';
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.style.opacity = '1';
  clearTimeout(el._qaTimer);
  el._qaTimer = setTimeout(function(){ el.style.opacity = '0'; }, 2400);
}
function readToken(){
  try{ return String(localStorage.getItem(LS_TOKEN) || '').trim() || null; }catch(e){ return null; }
}
function readAccount(){
  try{
    var raw = localStorage.getItem(LS_ACCOUNT);
    if(!raw) return null;
    var a = JSON.parse(raw);
    if(!a || !a.account_id || !a.login_id) return null;
    return { account_id: String(a.account_id), login_id: String(a.login_id), display_name: String(a.display_name || a.login_id) };
  }catch(e){ return null; }
}
/* 운영자·테스트 미리보기 로그인 여부 (aw1.admin_session — 1~4주차 공용) */
function hasAdminSession(){
  try{
    var raw = localStorage.getItem(ADMIN_SESSION_KEY);
    if(!raw){ try{ raw = sessionStorage.getItem(ADMIN_SESSION_KEY); }catch(e){} }
    if(!raw) return false;
    var s = JSON.parse(raw);
    if(!s || !s.token || !s.user) return false;
    var preview = !!(s.user.user_metadata && s.user.user_metadata.quiz_preview === true);
    if(s.user.role !== 'admin' && !preview) return false;
    if(!(Number(s.expires_at) > Date.now()) && !s.refresh_token) return false;
    return true;
  }catch(e){ return false; }
}
function isSignedIn(){ return !!state.token || hasAdminSession(); }

/* ───────── 서버 RPC ───────── */
function cleanRpcError(msg, status){
  var m = String(msg || '');
  if(/이미 사용 중인 아이디입니다/.test(m)) return '이미 사용 중인 아이디입니다.';
  if(/아이디 또는 비밀번호가 올바르지 않습니다/.test(m)) return '아이디 또는 비밀번호가 올바르지 않습니다.';
  if(/아이디는 영문|이름은 1~30자|이름은 30자|비밀번호는 4자|비밀번호가 너무|모두 입력해/.test(m)) return m;
  if(status === 404 || /could not find the function|schema cache|PGRST202|does not exist/i.test(m)){
    return '계정 서버가 아직 준비되지 않았습니다. 잠시 뒤 다시 시도해 주세요.';
  }
  if(status === 400 && m) return m;
  return '요청을 처리하지 못했습니다. 잠시 뒤 다시 시도해 주세요.';
}
function rpc(name, body){
  return fetch(SUPABASE_URL + '/rest/v1/rpc/' + name, {
    method: 'POST',
    headers: rpcHeaders(),
    body: JSON.stringify(body || {})
  }).then(function(r){
    return r.json().catch(function(){ return null; }).then(function(data){
      if(!r.ok){
        var msg = (data && (data.message || data.error_description || data.msg || data.hint || data.error)) || '';
        throw new Error(cleanRpcError(msg, r.status));
      }
      return data;
    });
  }, function(){
    throw new Error('네트워크에 연결하지 못했습니다. 연결을 확인하고 다시 시도해 주세요.');
  });
}

/* ───────── 진도 동기화 (서버 → 이 기기 localStorage) ───────── */
function applyProgress(list){
  if(!Array.isArray(list)) return 0;
  var changed = 0;
  for(var i = 0; i < list.length; i++){
    var row = list[i];
    if(!row) continue;
    var prefix = QUIZ_TO_PREFIX[row.quiz_key];
    if(!prefix) continue;
    var day = Number(row.day);
    if(!(day >= 1 && day <= 7)) continue;
    var key = prefix + '.day' + day;
    var remoteBest = Math.max(0, Math.min(20, Number(row.best_score) || 0));
    if(Number(row.score) > remoteBest) remoteBest = Math.min(20, Number(row.score) || 0);
    var remoteScore = Math.max(0, Math.min(20, Number(row.score) || remoteBest));
    var remoteDone = !!row.done;
    var local = null;
    try{
      var raw = localStorage.getItem(key);
      if(raw) local = JSON.parse(raw);
    }catch(e){}
    if(local && typeof local === 'object'){
      var best = Math.max(Number(local.best) || 0, remoteBest);
      var done = !!(local.done || remoteDone);
      if(best !== Number(local.best) || done !== !!local.done){
        local.best = best;
        local.done = done;
        try{ localStorage.setItem(key, JSON.stringify(local)); changed++; }catch(e){}
      }
    }else{
      var rec = {
        best: remoteBest,
        last: null,
        order: [],
        choiceMaps: [],
        score: remoteScore,
        done: remoteDone,
        at: Date.parse(row.updated_at) || Date.now(),
        synced: true
      };
      try{ localStorage.setItem(key, JSON.stringify(rec)); changed++; }catch(e){}
    }
  }
  return changed;
}
function applySession(data){
  if(!data || data.ok !== true || !data.token) throw new Error('로그인 응답이 올바르지 않습니다. 다시 시도해 주세요.');
  state.token = data.token;
  state.account = {
    account_id: String(data.account_id || ''),
    login_id: String(data.login_id || ''),
    display_name: String(data.display_name || data.login_id || '')
  };
  try{
    localStorage.setItem(LS_TOKEN, state.token);
    localStorage.setItem(LS_ACCOUNT, JSON.stringify(state.account));
  }catch(e){}
  if(opts.nameKey && state.account.display_name){
    try{ localStorage.setItem(opts.nameKey, state.account.display_name); }catch(e){}
  }
  applyProgress(data.progress || []);
}
function clearLocalSession(prevAccount){
  state.token = null;
  state.account = null;
  try{ localStorage.removeItem(LS_TOKEN); localStorage.removeItem(LS_ACCOUNT); }catch(e){}
  if(opts.nameKey && prevAccount && prevAccount.display_name){
    try{ if(localStorage.getItem(opts.nameKey) === prevAccount.display_name) localStorage.removeItem(opts.nameKey); }catch(e){}
  }
}
function syncMe(){
  if(!state.token) return Promise.resolve(false);
  if(syncing) return syncing;
  var token = state.token;
  syncing = rpc('quiz_me', { p_token: token }).then(function(data){
    syncing = null;
    if(!state.token || state.token !== token) return false;
    if(!data || data.ok !== true){
      var prev = state.account;
      clearLocalSession(prev);
      renderBar();
      if(opts.onAccountChange){ try{ opts.onAccountChange(null); }catch(e){} }
      return false;
    }
    state.account = {
      account_id: String(data.account_id || ''),
      login_id: String(data.login_id || ''),
      display_name: String(data.display_name || data.login_id || '')
    };
    try{ localStorage.setItem(LS_ACCOUNT, JSON.stringify(state.account)); }catch(e){}
    if(opts.nameKey && state.account.display_name){
      try{ localStorage.setItem(opts.nameKey, state.account.display_name); }catch(e){}
    }
    applyProgress(data.progress || []);
    renderBar();
    if(opts.onSync){ try{ opts.onSync(api.account()); }catch(e){} }
    return true;
  }, function(){
    syncing = null;
    return false;   /* 네트워크·스키마 미실행: 저장된 세션은 지우지 않는다 */
  });
  return syncing;
}
function saveProgress(quizKey, day, score, bestScore, done){
  if(!state.token) return Promise.resolve(null);
  var body = {
    p_token: state.token,
    p_quiz_key: quizKey,
    p_day: day,
    p_score: score,
    p_best_score: bestScore,
    p_done: !!done
  };
  try{
    return fetch(SUPABASE_URL + '/rest/v1/rpc/quiz_save_progress', {
      method: 'POST', headers: rpcHeaders(), body: JSON.stringify(body), keepalive: true
    }).then(function(r){ return r.json().catch(function(){ return null; }); }).then(function(data){
      if(data && data.ok === false && data.error === 'invalid_session'){
        var prev = state.account;
        clearLocalSession(prev);
        renderBar();
        if(opts.onAccountChange){ try{ opts.onAccountChange(null); }catch(e){} }
      }
      return data;
    }).catch(function(){ return null; });
  }catch(e){ return Promise.resolve(null); }
}

/* ───────── 상단 계정 바 ───────── */
function ensureContainers(){
  if(!barEl){
    barEl = document.createElement('div');
    barEl.id = 'qa-bar';
    document.body.insertBefore(barEl, document.body.firstChild);
  }
  if(!modalEl){
    modalEl = document.createElement('div');
    modalEl.id = 'qa-modal';
    document.body.appendChild(modalEl);
  }
}
function barHtml(){
  /* 게스트에게만 보여 주는 상단 로그인 안내 바.
     수강생 로그인(aw.session_token) 또는 운영자·미리보기 로그인(aw1.admin_session) 상태면
     renderBar()가 이 바 자체를 숨긴다. */
  return '<div class="qa-bar-wrap"><div class="qa-bar qa-out" role="status">' +
    '<span class="qa-bar-txt"><b>로그인</b>하면 1~4주차 진도가 다른 기기에서도 이어져요</span>' +
    '<button class="qa-bar-btn" type="button" data-qa-act="open-login">로그인 · 회원가입</button>' +
    '</div></div>';
}
function renderBar(){
  if(!barEl) return;
  var show = !isSignedIn();
  try{ document.body.classList.toggle('qa-bar-on', show); }catch(e){}
  if(!show){
    if(barEl.style.display !== 'none') barEl.style.display = 'none';
    if(barEl.innerHTML !== '') barEl.innerHTML = '';
    return;
  }
  barEl.style.display = '';
  if(barEl.getAttribute('data-qabar') !== 'guest'){
    barEl.setAttribute('data-qabar', 'guest');
    barEl.innerHTML = barHtml();
  }
}

/* ───────── 로그인 / 회원가입 모달 ───────── */
function openModal(tab){
  injectCss();
  ensureContainers();
  state.students = null;
  var t = tab === 'register' ? 'register' : 'login';
  state.modal = {
    tab: t, error: '', busy: false,
    draft: { loginId: '', loginPw: '', regId: '', displayName: '', regPw: '', regPw2: '' },
    focus: t === 'register' ? 'qaRegId' : 'qaLoginId'
  };
  renderModal();
  try{ window.scrollTo(0, 0); }catch(e){}
}
function closeModal(){
  if(!state.modal || state.modal.busy) return;
  state.modal = null;
  renderModal();
  if(opts.onModalClose){ try{ opts.onModalClose(); }catch(e){} }
}
function captureDraft(){
  if(!state.modal) return;
  var d = state.modal.draft || (state.modal.draft = {});
  function val(id){ var el = document.getElementById(id); return el ? el.value : undefined; }
  var v;
  v = val('qaLoginId'); if(v !== undefined) d.loginId = v;
  v = val('qaLoginPw'); if(v !== undefined) d.loginPw = v;
  v = val('qaRegId'); if(v !== undefined){ d.regId = v; d.loginId = v; }
  v = val('qaRegName'); if(v !== undefined) d.displayName = v;
  v = val('qaRegPw'); if(v !== undefined) d.regPw = v;
  v = val('qaRegPw2'); if(v !== undefined) d.regPw2 = v;
}
function switchTab(tab){
  if(!state.modal || state.modal.busy) return;
  captureDraft();
  state.modal.tab = tab === 'register' ? 'register' : 'login';
  state.modal.error = '';
  state.modal.focus = state.modal.tab === 'register' ? 'qaRegId' : 'qaLoginId';
  renderModal();
}
function fld(id, label, inputHtml, hint){
  return '<label class="qa-field" for="' + id + '"><span>' + label + '</span>' + inputHtml +
    (hint ? '<small class="qa-hint">' + hint + '</small>' : '') + '</label>';
}
function authModalHtml(){
  var m = state.modal;
  var isReg = m.tab === 'register';
  var d = m.draft || {};
  var tabs = '<div class="qa-tabs" role="tablist" aria-label="로그인 또는 회원가입">' +
    '<button class="qa-tab' + (isReg ? '' : ' on') + '" type="button" role="tab" aria-selected="' + (isReg ? 'false' : 'true') + '" data-qa-act="tab" data-tab="login">로그인</button>' +
    '<button class="qa-tab' + (isReg ? ' on' : '') + '" type="button" role="tab" aria-selected="' + (isReg ? 'true' : 'false') + '" data-qa-act="tab" data-tab="register">회원가입</button>' +
  '</div>';
  var body;
  if(isReg){
    var regIdVal = d.regId != null ? d.regId : (d.loginId || '');
    body = '<form id="qaRegisterForm" class="qa-form" autocomplete="off" novalidate>' +
      fld('qaRegId', '아이디', '<input id="qaRegId" name="login_id" type="text" maxlength="30" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="예) hong90" value="' + esc(regIdVal) + '">', '영문·숫자·점(.)·밑줄(_)·하이픈(-) 3~30자') +
      fld('qaRegName', '이름', '<input id="qaRegName" name="display_name" type="text" maxlength="30" autocomplete="name" placeholder="진도에 표시될 이름" value="' + esc(d.displayName || '') + '">') +
      fld('qaRegPw', '비밀번호', '<input id="qaRegPw" name="password" type="password" maxlength="100" autocomplete="new-password" placeholder="4자 이상" value="' + esc(d.regPw || '') + '">') +
      fld('qaRegPw2', '비밀번호 확인', '<input id="qaRegPw2" name="password_confirm" type="password" maxlength="100" autocomplete="new-password" placeholder="한 번 더 입력" value="' + esc(d.regPw2 || '') + '">') +
      '<p class="qa-err" role="alert">' + esc(m.error || '') + '</p>' +
      '<div class="qa-stack">' +
        '<button class="qa-btn primary" type="submit"' + (m.busy ? ' disabled' : '') + '>' + (m.busy ? '가입하는 중…' : '가입하고 바로 시작하기') + '</button>' +
        '<button class="qa-btn secondary" type="button" data-qa-act="close">닫기</button>' +
      '</div>' +
    '</form>';
  }else{
    body = '<form id="qaLoginForm" class="qa-form" autocomplete="off" novalidate>' +
      fld('qaLoginId', '아이디', '<input id="qaLoginId" name="login_id" type="text" maxlength="30" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="아이디" value="' + esc(d.loginId || d.regId || '') + '">') +
      fld('qaLoginPw', '비밀번호', '<input id="qaLoginPw" name="password" type="password" maxlength="100" autocomplete="current-password" placeholder="비밀번호" value="' + esc(d.loginPw || '') + '">') +
      '<p class="qa-err" role="alert">' + esc(m.error || '') + '</p>' +
      '<div class="qa-stack">' +
        '<button class="qa-btn primary" type="submit"' + (m.busy ? ' disabled' : '') + '>' + (m.busy ? '확인하는 중…' : '로그인') + '</button>' +
        '<button class="qa-btn secondary" type="button" data-qa-act="close">닫기</button>' +
      '</div>' +
    '</form>';
  }
  return '<div class="qa-back" data-qa-act="backdrop">' +
    '<section class="qa-sheet" role="dialog" aria-modal="true" aria-label="해부학 챌린지 계정">' +
      '<div class="qa-head"><h2 class="qa-title">해부학 챌린지 계정</h2>' +
        '<button class="qa-x" type="button" data-qa-act="close" aria-label="닫기">×</button></div>' +
      '<p class="qa-desc">1~4주차 진도를 한 계정에 저장해요. 이메일 인증 없이 아이디와 비밀번호만으로 바로 가입되고, 다른 기기에서 로그인해도 완료한 날짜와 점수가 그대로 이어집니다.</p>' +
      tabs + body +
    '</section></div>';
}
function finishAuth(data, verb){
  try{
    applySession(data);
  }catch(e){
    if(state.modal){ state.modal.busy = false; state.modal.error = (e && e.message) || '로그인하지 못했습니다.'; renderModal(); }
    return;
  }
  state.modal = null;
  renderModal();
  renderBar();
  showToast((data.display_name || '') + '님, ' + verb);
  if(opts.onAccountChange){ try{ opts.onAccountChange(api.account()); }catch(e){} }
  if(opts.onAuth){ try{ opts.onAuth(api.account()); }catch(e){} }
}
function submitLogin(){
  var m = state.modal;
  if(!m || m.busy) return;
  captureDraft();
  var id = String(m.draft.loginId || '').trim();
  var pw = String(m.draft.loginPw || '');
  if(!id || !pw){
    m.error = '아이디와 비밀번호를 모두 입력해 주세요.';
    m.focus = !id ? 'qaLoginId' : 'qaLoginPw';
    renderModal();
    return;
  }
  m.busy = true; m.error = ''; renderModal();
  rpc('quiz_login', { p_login_id: id, p_password: pw }).then(function(data){
    finishAuth(data, '로그인되었습니다.');
  }, function(err){
    m.busy = false;
    m.error = (err && err.message) || '로그인하지 못했습니다.';
    renderModal();
  });
}
function submitRegister(){
  var m = state.modal;
  if(!m || m.busy) return;
  captureDraft();
  var id = String(m.draft.regId || '').trim();
  var name = String(m.draft.displayName || '').replace(/\s+/g, ' ').trim();
  var pw = String(m.draft.regPw || '');
  var pw2 = String(m.draft.regPw2 || '');
  if(!id){ m.error = '아이디를 입력해 주세요.'; m.focus = 'qaRegId'; renderModal(); return; }
  if(!/^[A-Za-z0-9._-]{3,30}$/.test(id)){ m.error = '아이디는 영문, 숫자, 점(.), 밑줄(_), 하이픈(-)만 써서 3~30자로 정해 주세요.'; m.focus = 'qaRegId'; renderModal(); return; }
  if(!name){ m.error = '이름을 입력해 주세요.'; m.focus = 'qaRegName'; renderModal(); return; }
  if(name.length > 30){ m.error = '이름은 30자 이내로 적어 주세요.'; m.focus = 'qaRegName'; renderModal(); return; }
  if(pw.length < 4){ m.error = '비밀번호는 4자 이상으로 정해 주세요.'; m.focus = 'qaRegPw'; renderModal(); return; }
  if(pw !== pw2){ m.error = '비밀번호가 서로 달라요. 다시 확인해 주세요.'; m.focus = 'qaRegPw2'; renderModal(); return; }
  m.busy = true; m.error = ''; renderModal();
  rpc('quiz_register', { p_login_id: id, p_display_name: name, p_password: pw }).then(function(data){
    finishAuth(data, '환영합니다.');
  }, function(err){
    m.busy = false;
    m.error = (err && err.message) || '가입하지 못했습니다.';
    renderModal();
  });
}
function doLogout(){
  var token = state.token;
  var prev = state.account;
  clearLocalSession(prev);
  state.modal = null;
  state.students = null;
  renderBar();
  renderModal();
  showToast('로그아웃했습니다.');
  if(opts.onAccountChange){ try{ opts.onAccountChange(null); }catch(e){} }
  if(token){
    try{
      fetch(SUPABASE_URL + '/rest/v1/rpc/quiz_logout', {
        method: 'POST', headers: rpcHeaders(), body: JSON.stringify({ p_token: token }), keepalive: true
      }).catch(function(){});
    }catch(e){}
  }
}

/* ───────── 운영자 수강생 현황 (admin_list_anatomy_quiz_accounts) ───────── */
function defaultAdminFetch(url, init){
  var s = null;
  try{ s = JSON.parse(localStorage.getItem(ADMIN_SESSION_KEY) || 'null'); }catch(e){}
  if(!s || !s.token || !s.user || s.user.role !== 'admin'){
    return Promise.reject(Object.assign(new Error('ADMIN_ONLY'), { detail: '' }));
  }
  return fetch(url, Object.assign({}, init, {
    headers: { 'apikey': SUPABASE_KEY, 'Authorization': 'Bearer ' + s.token, 'Content-Type': 'application/json' }
  }));
}
function kstParts(iso){
  var t = Date.parse(iso);
  if(!isFinite(t)) return null;
  var d = new Date(t + 9 * 3600000);
  function p(n){ return (n < 10 ? '0' : '') + n; }
  return { y: d.getUTCFullYear(), m: p(d.getUTCMonth() + 1), d: p(d.getUTCDate()), h: p(d.getUTCHours()), mi: p(d.getUTCMinutes()) };
}
function fmtDate(iso){
  var p = kstParts(iso);
  return p ? (p.y + '.' + p.m + '.' + p.d) : '–';
}
function fmtDateTime(iso){
  var p = kstParts(iso);
  return p ? (p.y + '.' + p.m + '.' + p.d + ' ' + p.h + ':' + p.mi) : '–';
}
function accountCardHtml(a, st){
  var prog = Array.isArray(a.progress) ? a.progress : [];
  var head = '<div class="qa-st-top"><b class="qa-st-name">' + esc(a.display_name || a.login_id || '이름 없음') + '</b>' +
    '<span class="qa-st-id">@' + esc(a.login_id || '') + '</span></div>' +
    '<div class="qa-st-dates"><span>가입 ' + fmtDate(a.created_at) + '</span><span>마지막 접속 ' + fmtDateTime(a.last_login_at) + '</span></div>';
  if(st.quizKey){
    var byDay = {};
    for(var i = 0; i < prog.length; i++){
      var p = prog[i];
      if(p && p.quiz_key === st.quizKey) byDay[Number(p.day)] = p;
    }
    var qn = st.opts.qn || function(){ return 10; };
    var cells = '', dn = 0, tot = 0, any = false;
    for(var d = 1; d <= 7; d++){
      var row = byDay[d];
      if(row){
        any = true;
        if(row.done) dn++;
        tot += Number(row.best_score) || 0;
      }
      var cls = 'qa-st-day' + (row ? (row.done ? ' done' : ' attempt') : '');
      cells += '<span class="' + cls + '"><small>' + d + '일차</small><b>' + (row ? ((Number(row.best_score) || 0) + '/' + qn(d)) : '–') + '</b></span>';
    }
    return '<article class="qa-st-card">' + head +
      '<div class="qa-st-meta">완료 ' + dn + ' / 7일' + (any ? (' · 최고 점수 합 ' + tot) : ' · 아직 푼 기록 없음') + '</div>' +
      '<div class="qa-st-days">' + cells + '</div></article>';
  }
  /* 허브: 1~4주차 전체 */
  var byWeek = {};
  for(var j = 0; j < prog.length; j++){
    var r = prog[j];
    if(!r) continue;
    var pref = QUIZ_TO_PREFIX[r.quiz_key];
    var wk = pref ? PREFIX_TO_QUIZ[pref] : null;
    if(!wk) continue;
    (byWeek[wk] = byWeek[wk] || []).push(r);
  }
  var chips = '', details = '';
  for(var w = 0; w < WEEK_LIST.length; w++){
    var wl = WEEK_LIST[w];
    var rows = byWeek[wl.key] || [];
    var wdn = 0, wtot = 0, parts = [];
    rows.sort(function(x, y){ return Number(x.day) - Number(y.day); });
    for(var k = 0; k < rows.length; k++){
      var rw = rows[k];
      var bs = Number(rw.best_score) || 0;
      if(rw.done) wdn++;
      wtot += bs;
      if(rw.done) parts.push(rw.day + '일차 ' + bs + '점');
      else parts.push(rw.day + '일차 ' + bs + '점(완주 전)');
    }
    chips += '<span class="qa-wk' + (rows.length ? ' on' : '') + '"><i>' + wl.label + '</i><b>' + wdn + '/7일</b><em>' + (rows.length ? (wtot + '/' + wl.max + '점') : '–') + '</em></span>';
    if(parts.length) details += '<div class="qa-wk-detail"><b>' + wl.label + '</b>' + esc(parts.join(' · ')) + '</div>';
  }
  return '<article class="qa-st-card">' + head +
    '<div class="qa-wk-grid">' + chips + '</div>' + details + '</article>';
}
function studentsModalHtml(){
  var st = state.students;
  if(!st) return '';
  var o = st.opts || {};
  var title = (o.qn ? (o.title ? o.title + ' · ' : '') : '') + '수강생 현황';
  var desc = '';
  var body = '';
  if(st.busy){
    body = '<div class="qa-st-loading">불러오는 중…</div>';
  }else if(st.error){
    body = '<div class="qa-st-err"><b>' + esc(st.error) + '</b>' + (st.detail ? '<p>' + esc(st.detail) + '</p>' : '') + '</div>';
  }else if(st.data){
    var accs = st.data.accounts || [];
    var total = accs.length;
    desc = '<p class="qa-st-count">가입자 총 <b>' + total + '</b>명</p>' +
      '<p class="qa-desc">' + (st.quizKey
        ? (esc(o.title || '') + ' · 일차별 최고 점수 (일차 문항 수 만점)')
        : '1~4주차 전체 · 주차별 완료 일수와 최고 점수 합') + '</p>';
    if(!accs.length){
      body = '<div class="qa-st-empty">아직 가입한 수강생이 없습니다.<br>수강생이 회원가입하면 여기에 표시돼요.</div>';
    }else{
      body = '<div class="qa-st-list">' + accs.map(function(a){ return accountCardHtml(a, st); }).join('') + '</div>';
    }
  }
  return '<div class="qa-back" data-qa-act="backdrop">' +
    '<section class="qa-sheet qa-sheet-wide" role="dialog" aria-modal="true" aria-label="수강생 현황">' +
      '<div class="qa-head"><h2 class="qa-title">수강생 현황</h2>' +
        '<button class="qa-x" type="button" data-qa-act="close-students" aria-label="닫기">×</button></div>' +
      desc + body +
      '<div class="qa-stack"><button class="qa-btn secondary" type="button" data-qa-act="students-refresh"' + (st.busy ? ' disabled' : '') + '>새로고침</button></div>' +
    '</section></div>';
}
function loadStudents(st){
  st.busy = true; st.error = ''; st.detail = ''; st.data = null;
  renderModal();
  var o = st.opts || {};
  var fetcher = o.adminFetch || defaultAdminFetch;
  Promise.resolve().then(function(){
    return fetcher(SUPABASE_URL + '/rest/v1/rpc/admin_list_anatomy_quiz_accounts', {
      method: 'POST',
      body: JSON.stringify({ p_quiz_key: st.quizKey || null })
    });
  }).then(function(r){
    return r.json().catch(function(){ return null; }).then(function(json){
      if(!r.ok){
        var msg = (json && (json.message || json.hint || json.error_description || json.msg)) || '';
        if(r.status === 401 || r.status === 403 || /admin only/i.test(msg)) throw Object.assign(new Error('ADMIN_ONLY'), { detail: msg });
        if(r.status === 404 || /could not find the function|schema cache|does not exist/i.test(msg)) throw Object.assign(new Error('SCHEMA_MISSING'), { detail: msg });
        throw Object.assign(new Error('LOAD_FAIL'), { detail: msg || ('HTTP ' + r.status) });
      }
      if(!json || json.ok !== true || !Array.isArray(json.accounts)) throw Object.assign(new Error('BAD_RESPONSE'), { detail: '' });
      return json;
    });
  }).then(function(json){
    st.data = json; st.busy = false;
    renderModal();
  }, function(err){
    st.busy = false;
    var code = err && err.message;
    if(code === 'SCHEMA_MISSING'){
      st.error = '수강생 현황 저장소가 아직 준비되지 않았습니다.';
      st.detail = 'Supabase SQL Editor에서 Dorip/quiz/week1/schema.sql을 실행하면 켜집니다.';
    }else if(code === 'ADMIN_ONLY' || /운영자 로그인/.test(code || '')){
      st.error = '운영자 로그인이 필요합니다.';
      st.detail = '도립 웹앱 운영자 계정(dorip1003@naver.com)으로 로그인해 주세요.';
    }else if(code === 'LOAD_FAIL' || code === 'BAD_RESPONSE'){
      st.error = '수강생 현황을 불러오지 못했습니다.';
      st.detail = (err && err.detail) || '';
    }else{
      st.error = '수강생 현황을 불러오지 못했습니다.';
      st.detail = (err && err.detail) || (err && err.message) || '';
    }
    renderModal();
  });
}
function openStudents(quizKey, options){
  injectCss();
  ensureContainers();
  state.modal = null;
  var st = { open: true, quizKey: quizKey || null, opts: options || {}, busy: true, error: '', detail: '', data: null };
  state.students = st;
  renderModal();
  loadStudents(st);
  try{ window.scrollTo(0, 0); }catch(e){}
}
function closeStudents(){
  if(!state.students) return;
  state.students = null;
  renderModal();
}

/* ───────── 모달 렌더 ───────── */
function renderModal(){
  if(!modalEl) return;
  var html = '';
  if(state.students) html += studentsModalHtml();
  if(state.modal) html += authModalHtml();
  modalEl.innerHTML = html;
  if(state.modal && state.modal.focus){
    var fid = state.modal.focus;
    state.modal.focus = null;
    setTimeout(function(){ try{ var el = document.getElementById(fid); if(el) el.focus(); }catch(e){} }, 30);
  }
}

/* ───────── 스타일 주입 (도립 톤: 크림 #F6F1E7 · 브라운 #2B211A · 테라코타 #C45C3E · 머스터드 #C89B3C) ───────── */
var CSS = [
'.qa-bar-wrap{max-width:560px;margin:0 auto;padding:10px 16px 0}',
'@media (min-width:820px){.qa-bar-wrap{max-width:920px}}',
/* 모바일: 아이폰 상태바·다이내믹 아일랜드 아래로 확실히 내린다 */
'@media (max-width:640px){.qa-bar-wrap{padding-top:max(calc(env(safe-area-inset-top, 0px) + 48px), 56px)}}',
'.qa-bar,.qa-bar *,.qa-sheet,.qa-sheet *{box-sizing:border-box}',
'.qa-bar{display:flex;align-items:center;gap:8px;background:var(--paper,#fffaf1);border:1.5px solid var(--line,#dbcbb2);border-radius:16px;padding:7px 8px 7px 12px;box-shadow:0 1px 0 rgba(43,33,26,.05),0 6px 18px -12px rgba(43,33,26,.25);font-size:12.5px;line-height:1.4;color:var(--muted,#6b594a);font-family:\'Pretendard Variable\',\'Pretendard\',-apple-system,BlinkMacSystemFont,\'Apple SD Gothic Neo\',\'Malgun Gothic\',sans-serif}',
'.qa-bar-txt{flex:1;min-width:0;word-break:keep-all}',
'.qa-bar-txt b{color:var(--ink,#2b211a);font-weight:700}',
'.qa-bar-btn{flex:none;display:inline-flex;align-items:center;justify-content:center;min-height:38px;padding:8px 14px;border-radius:99px;background:var(--terra,#c45c3e);color:#fff8ea;font-weight:700;font-size:12.5px;white-space:nowrap;border:0;cursor:pointer;font-family:inherit}',
'.qa-bar-btn:active{transform:scale(.97)}',
'.qa-who{flex:1;min-width:0;display:flex;align-items:center;gap:8px}',
'.qa-avatar{flex:none;width:30px;height:30px;border-radius:50%;background:var(--mustard,#c89b3c);color:#2b211a;font-weight:800;font-size:14px;display:flex;align-items:center;justify-content:center;font-family:\'Hahmlet\',\'Pretendard Variable\',serif}',
'.qa-who-txt{min-width:0;display:flex;flex-direction:column;line-height:1.3}',
'.qa-name{color:var(--ink,#2b211a);font-weight:700;font-size:13px}',
'.qa-id{color:var(--muted,#6b594a);font-size:11.5px;font-weight:600}',
'.qa-sub{font-size:11px;color:var(--muted,#6b594a);opacity:.85;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
'.qa-link{flex:none;min-height:38px;padding:6px 8px;font-size:12.5px;font-weight:700;color:var(--terra-ink,#7a2f18);text-decoration:underline;text-underline-offset:3px;background:none;border:0;cursor:pointer;font-family:inherit}',
'@media (max-width:440px){.qa-sub{display:none}}',
'.qa-back{position:fixed;left:0;right:0;top:var(--vvt,0px);height:var(--vvh,100dvh);z-index:80;display:flex;align-items:flex-start;justify-content:center;padding:max(20px,calc(env(safe-area-inset-top) + 16px)) 16px 24px;overflow-y:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;background:rgba(24,17,12,.55);font-family:\'Pretendard Variable\',\'Pretendard\',-apple-system,BlinkMacSystemFont,\'Apple SD Gothic Neo\',\'Malgun Gothic\',sans-serif;color:var(--ink,#2b211a);text-align:left;font-size:16px;line-height:1.5}',
'.qa-sheet{position:relative;flex:0 0 auto;width:min(100%,460px);max-height:calc(var(--vvh,100dvh) - max(20px,calc(env(safe-area-inset-top) + 16px)) - 24px);overflow-y:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;background:var(--paper,#fffaf1);color:var(--ink,#2b211a);border-radius:24px;border:1.5px solid var(--line,#dbcbb2);padding:18px 18px 20px;box-shadow:0 18px 40px -20px rgba(0,0,0,.5)}',
'.qa-sheet-wide{width:min(100%,560px)}',
'.qa-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:6px}',
'.qa-title{margin:0;font-family:\'Hahmlet\',\'Pretendard Variable\',serif;font-size:20px;font-weight:700;line-height:1.3;color:var(--ink,#2b211a)}',
'.qa-x{flex:none;display:inline-flex;align-items:center;justify-content:center;width:36px;height:36px;padding:0;margin:0;border-radius:12px;border:1.5px solid var(--line,#dbcbb2);background:var(--paper,#fffaf1);font-size:20px;line-height:1;color:var(--muted,#6b594a);cursor:pointer;-webkit-appearance:none;appearance:none;font-family:inherit}',
'.qa-desc{margin:0 0 14px;font-size:13px;line-height:1.55;color:var(--muted,#6b594a);word-break:keep-all}',
'.qa-tabs{display:grid;grid-template-columns:1fr 1fr;gap:4px;padding:4px;margin-bottom:14px;border-radius:99px;background:var(--paper-2,#efe6d3)}',
'.qa-tab{display:flex;align-items:center;justify-content:center;min-height:42px;padding:6px 10px;border-radius:99px;font-family:inherit;font-size:14px;font-weight:700;color:var(--muted,#6b594a);background:transparent;border:0;cursor:pointer;text-align:center}',
'.qa-tab.on{background:var(--terra,#c45c3e);color:#fff8ea;box-shadow:0 2px 8px -4px rgba(43,33,26,.5)}',
'.qa-form{display:flex;flex-direction:column;gap:12px;margin:0}',
'.qa-field{display:flex;flex-direction:column;gap:6px;font-size:13px;font-weight:700;color:var(--muted,#6b594a)}',
'.qa-field input{width:100%;min-height:48px;border-radius:13px;border:1.5px solid var(--line-strong,#c3ae90);background:var(--paper,#fffaf1);padding:10px 13px;font:inherit;font-size:16px;font-weight:600;color:var(--ink,#2b211a);margin:0}',
'.qa-field input:focus{outline:none;border-color:var(--terra,#c45c3e);box-shadow:0 0 0 3px var(--terra-pale,#f7dbd0)}',
'.qa-hint{font-size:11.5px;font-weight:500;color:var(--muted,#6b594a);line-height:1.4}',
'.qa-err{margin:0;font-size:13px;font-weight:600;color:var(--bad-ink,#8a2a2e);line-height:1.45}',
'.qa-err:empty{display:none}',
'.qa-stack{display:flex;flex-direction:column;gap:10px;margin-top:2px}',
'.qa-btn{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;min-height:50px;border-radius:15px;font-family:inherit;font-weight:700;font-size:16px;border:1.5px solid transparent;padding:8px 16px;cursor:pointer;text-align:center;word-break:keep-all}',
'.qa-btn.primary{background:var(--ink,#2b211a);color:var(--ink-btn,#f6f0e4)}',
'.qa-btn.secondary{background:var(--paper,#fffaf1);border-color:var(--line-strong,#c3ae90);color:var(--ink,#2b211a)}',
'.qa-btn:disabled{opacity:.55;cursor:default}',
'.qa-st-count{display:inline-flex;align-items:baseline;gap:6px;margin:2px 0 10px;padding:7px 13px;border-radius:99px;background:var(--terra-pale,#f7dbd0);color:var(--terra-ink,#7a2f18);font-size:13px;font-weight:700}',
'.qa-st-count b{font-size:17px}',
'.qa-st-loading{padding:26px 0;text-align:center;color:var(--muted,#6b594a);font-size:14px}',
'.qa-st-err{background:var(--bad-pale,#f8e0db);border:1.5px solid var(--bad,#a8383b);border-radius:14px;padding:12px 14px;font-size:13.5px;line-height:1.5;color:var(--bad-ink,#8a2a2e);margin-bottom:12px;word-break:keep-all}',
'.qa-st-err p{margin:4px 0 0;font-weight:500;opacity:.85}',
'.qa-st-list{display:flex;flex-direction:column;gap:10px;margin-bottom:14px}',
'.qa-st-card{border:1.5px solid var(--line,#dbcbb2);border-radius:16px;padding:12px 13px;background:var(--paper-2,#efe6d3)}',
'.qa-st-top{display:flex;align-items:baseline;justify-content:space-between;gap:8px;flex-wrap:wrap}',
'.qa-st-name{font-family:\'Hahmlet\',\'Pretendard Variable\',serif;font-size:17px;font-weight:700;color:var(--ink,#2b211a)}',
'.qa-st-id{font-size:12px;font-weight:700;color:var(--terra-ink,#7a2f18)}',
'.qa-st-dates{display:flex;flex-wrap:wrap;gap:4px 10px;margin:4px 0 8px;font-size:11.5px;font-weight:600;color:var(--muted,#6b594a)}',
'.qa-st-meta{margin:0 0 8px;font-size:12px;font-weight:600;color:var(--muted,#6b594a)}',
'.qa-st-days{display:grid;grid-template-columns:repeat(7,1fr);gap:4px}',
'.qa-st-day{display:flex;flex-direction:column;align-items:center;gap:2px;border-radius:9px;background:var(--paper,#fffaf1);border:1px solid var(--line,#dbcbb2);padding:5px 2px;line-height:1.15}',
'.qa-st-day small{font-size:9.5px;color:var(--muted,#6b594a);font-weight:600}',
'.qa-st-day b{font-family:\'Bodoni Moda\',Impact,serif;font-size:13px;font-weight:600;color:var(--line-strong,#c3ae90)}',
'.qa-st-day.attempt b{color:var(--ink,#2b211a)}',
'.qa-st-day.done{background:var(--mustard-pale,#f8e7b6);border-color:var(--mustard,#d49a2a)}',
'.qa-st-day.done b{color:var(--ink,#2b211a)}',
'.qa-wk-grid{display:grid;grid-template-columns:1fr 1fr;gap:5px}',
'.qa-wk{display:flex;align-items:baseline;gap:5px;border-radius:10px;background:var(--paper,#fffaf1);border:1px solid var(--line,#dbcbb2);padding:6px 8px;font-size:11.5px;line-height:1.3;color:var(--muted,#6b594a);min-width:0}',
'.qa-wk i{font-style:normal;font-weight:700;flex:none}',
'.qa-wk b{font-weight:700;color:var(--ink,#2b211a)}',
'.qa-wk em{font-style:normal;font-weight:600;margin-left:auto;white-space:nowrap}',
'.qa-wk.on{border-color:var(--mustard,#d49a2a);background:var(--mustard-pale,#f8e7b6)}',
'.qa-wk-detail{margin-top:6px;font-size:11.5px;font-weight:600;color:var(--muted,#6b594a);line-height:1.5;word-break:keep-all}',
'.qa-wk-detail b{color:var(--terra-ink,#7a2f18);margin-right:4px}',
'.qa-st-empty{text-align:center;padding:24px 12px;border:1.5px dashed var(--line-strong,#c3ae90);border-radius:16px;color:var(--muted,#6b594a);font-size:14px;line-height:1.6;margin-bottom:12px}',
'@media (max-height:560px){',
'.qa-back{padding:max(12px,calc(env(safe-area-inset-top) + 8px)) 12px 12px}',
'.qa-sheet{max-height:calc(var(--vvh,100dvh) - max(12px,calc(env(safe-area-inset-top) + 8px)) - 12px);padding:14px 16px}',
'.qa-head{margin-bottom:2px}',
'.qa-desc{font-size:12.5px;line-height:1.45;margin-bottom:8px}',
'.qa-tabs{margin-bottom:10px}',
'.qa-form{gap:8px}',
'.qa-field{gap:4px;font-size:12.5px}',
'.qa-field input{min-height:44px;padding:8px 12px}',
'.qa-btn{min-height:44px;font-size:15px;border-radius:13px}',
'.qa-stack{gap:8px}',
'}'
].join('\n');
function injectCss(){
  if(document.getElementById('qa-style')) return;
  var st = document.createElement('style');
  st.id = 'qa-style';
  st.textContent = CSS;
  document.head.appendChild(st);
}

/* ───────── 이벤트 연결 ───────── */
function bindEvents(){
  if(bound) return;
  bound = true;
  document.addEventListener('click', function(ev){
    var el = ev.target && ev.target.closest ? ev.target.closest('[data-qa-act]') : null;
    if(!el) return;
    var act = el.getAttribute('data-qa-act');
    if(act === 'open-login'){ openModal('login'); }
    else if(act === 'logout'){ doLogout(); }
    else if(act === 'close'){ closeModal(); }
    else if(act === 'close-students'){ closeStudents(); }
    else if(act === 'backdrop'){
      if(ev.target !== el) return;
      if(state.students && state.students.open) closeStudents();
      else if(state.modal) closeModal();
    }
    else if(act === 'tab'){ switchTab(el.getAttribute('data-tab')); }
    else if(act === 'students-refresh'){ if(state.students) loadStudents(state.students); }
  });
  document.addEventListener('input', function(ev){
    if(!state.modal) return;
    var t = ev.target;
    if(t && t.closest && t.closest('#qa-modal')) captureDraft();
  });
  document.addEventListener('submit', function(ev){
    var f = ev.target;
    if(!f || !f.id) return;
    if(f.id === 'qaLoginForm'){ ev.preventDefault(); submitLogin(); }
    else if(f.id === 'qaRegisterForm'){ ev.preventDefault(); submitRegister(); }
  });
  document.addEventListener('keydown', function(ev){
    if(ev.key !== 'Escape') return;
    if(state.students && state.students.open){ closeStudents(); return; }
    if(state.modal && !state.modal.busy){ closeModal(); }
  });
  /* 다른 탭·운영자 로그인 변화·화면 복귀 시 상단 바 표시를 다시 맞춘다 */
  window.addEventListener('storage', function(ev){
    if(ev && ev.key !== null && ev.key !== ADMIN_SESSION_KEY && ev.key !== LS_TOKEN && ev.key !== LS_ACCOUNT) return;
    renderBar();
  });
  window.addEventListener('pageshow', renderBar);
  document.addEventListener('visibilitychange', function(){
    if(document.visibilityState === 'visible') renderBar();
  });
}

/* ───────── 초기화 · 공개 API ───────── */
function init(options){
  opts = state.opts = options || {};
  injectCss();
  ensureContainers();
  bindEvents();
  state.token = readToken();
  state.account = readAccount();
  renderBar();
  if(state.token){
    syncMe();
  }
  return api;
}
var api = {
  init: init,
  isLoggedIn: function(){ return !!state.token; },
  account: function(){
    var a = state.account;
    return a ? { account_id: a.account_id, login_id: a.login_id, display_name: a.display_name } : null;
  },
  token: function(){ return state.token || null; },
  openModal: openModal,
  closeModal: closeModal,
  logout: doLogout,
  sync: syncMe,
  refreshBar: renderBar,
  saveProgress: saveProgress,
  applyProgress: applyProgress,
  openStudents: openStudents,
  studentsRpcUrl: SUPABASE_URL + '/rest/v1/rpc/admin_list_anatomy_quiz_accounts',
  supabaseUrl: SUPABASE_URL,
  supabaseKey: SUPABASE_KEY
};
window.QuizAuth = api;
})();
