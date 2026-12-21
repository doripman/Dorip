/* ==========================================================================
   도립 물구나무 훈련소 — 예약·취소 웹 푸시 알림 (Supabase Edge Function)
   --------------------------------------------------------------------------
   호출 경로 두 가지
     1) DB 트리거 (pg_net)  : 헤더 x-dorip-secret 이 맞아야 통과
        본문 { event: 'booked'|'canceled', name, slot_date, start_hour,
               start_minute, duration_hours, duration_minutes, program, car_number }
             { event: 'signup', name, email }   ← 회원이 회원가입을 신청했을 때
        · car_number 는 회원이 적어 둔 경우에만 본문 뒤에 ' · 차량 12가 3456' 로 붙습니다 (2026-12-09)
     2) 관리자 앱의 '테스트 알림' 버튼 : 로그인한 관리자의 JWT 로 호출
        본문 { test: true }

   쓰는 환경 변수 (Supabase → Edge Functions → Secrets)
     VAPID_PUBLIC_KEY   : 공개키 (base64url, 65바이트 비압축점)
     VAPID_PRIVATE_KEY  : 비밀키 (base64url, 32바이트)
     VAPID_SUBJECT      : mailto:... 또는 https://... 연락처
     PUSH_WEBHOOK_SECRET: DB 트리거와 맞춘 비밀 문자열
   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY 는 Supabase 가 자동으로 넣어 줍니다.

   Web Push 암호화: RFC 8291 (aes128gcm), 인증: RFC 8292 (VAPID / ES256)
   ========================================================================== */

const enc = new TextEncoder();

const SUPABASE_URL = (Deno.env.get('SUPABASE_URL') || '').replace(/\/+$/, '');
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
const VAPID_PUBLIC = Deno.env.get('VAPID_PUBLIC_KEY') || '';
const VAPID_PRIVATE = Deno.env.get('VAPID_PRIVATE_KEY') || '';
const VAPID_SUBJECT = Deno.env.get('VAPID_SUBJECT') || 'mailto:admin@example.com';
const WEBHOOK_SECRET = Deno.env.get('PUSH_WEBHOOK_SECRET') || '';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-dorip-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

const WEEKDAY_KO = ['일', '월', '화', '수', '목', '금', '토'];

/* ---------------------------------------------------------------- 도우미 */
function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8' }
  });
}

function b64urlToBytes(input: string): Uint8Array {
  const s = String(input || '').replace(/-/g, '+').replace(/_/g, '/');
  const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4));
  const bin = atob(s + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToB64url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}

async function hmacSha256(keyBytes: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, data));
}

/* RFC 5869 HKDF-SHA256 (extract + expand). WebCrypto 의 HKDF 대신 직접 계산합니다. */
async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array> {
  const prk = await hmacSha256(salt && salt.length ? salt : new Uint8Array(32), ikm);
  const out = new Uint8Array(length);
  let block = new Uint8Array(0);
  let pos = 0;
  let counter = 1;
  while (pos < length) {
    block = await hmacSha256(prk, concat(block, info, new Uint8Array([counter & 0xff])));
    const take = Math.min(block.length, length - pos);
    out.set(block.subarray(0, take), pos);
    pos += take;
    counter += 1;
  }
  return out;
}

/* ---------------------------------------------------------------- VAPID JWT */
async function vapidJwt(audience: string): Promise<string> {
  const pub = b64urlToBytes(VAPID_PUBLIC);
  if (pub.length !== 65) throw new Error('VAPID 공개키가 올바르지 않습니다.');
  const jwk = {
    kty: 'EC',
    crv: 'P-256',
    x: bytesToB64url(pub.slice(1, 33)),
    y: bytesToB64url(pub.slice(33, 65)),
    d: VAPID_PRIVATE,
    ext: true
  };
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const header = bytesToB64url(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const now = Math.floor(Date.now() / 1000);
  const claims = bytesToB64url(enc.encode(JSON.stringify({
    aud: audience,
    exp: now + 12 * 3600,
    sub: VAPID_SUBJECT
  })));
  const signingInput = `${header}.${claims}`;
  const sig = new Uint8Array(await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    enc.encode(signingInput)
  ));
  return `${signingInput}.${bytesToB64url(sig)}`;
}

/* ------------------------------------------------- RFC 8291 암호화 + 요청 만들기 */
type Subscription = { endpoint: string; p256dh: string; auth: string };

async function buildPushRequest(sub: Subscription, payload: unknown) {
  const uaPublic = b64urlToBytes(sub.p256dh);
  const authSecret = b64urlToBytes(sub.auth);
  if (uaPublic.length !== 65) throw new Error('p256dh 키가 올바르지 않습니다.');
  if (authSecret.length !== 16) throw new Error('auth 값이 올바르지 않습니다.');

  const asKeys = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  ) as CryptoKeyPair;
  const uaKey = await crypto.subtle.importKey(
    'raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []
  );
  const sharedSecret = new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'ECDH', public: uaKey }, asKeys.privateKey, 256
  ));
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', asKeys.publicKey));

  const authInfo = concat(enc.encode('WebPush: info\u0000'), uaPublic, asPublic);
  const ikm = await hkdf(authSecret, sharedSecret, authInfo, 32);

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\u0000'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\u0000'), 12);

  const plaintext = concat(enc.encode(JSON.stringify(payload)), new Uint8Array([2])); // 0x02 = 마지막 레코드
  const cekKey = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);
  const cipher = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce, tagLength: 128 }, cekKey, plaintext
  ));

  const rs = new Uint8Array(4);
  new DataView(rs.buffer).setUint32(0, 4096);
  const body = concat(salt, rs, new Uint8Array([asPublic.length]), asPublic, cipher);

  const jwt = await vapidJwt(new URL(sub.endpoint).origin);

  return {
    endpoint: sub.endpoint,
    body,
    headers: {
      'Authorization': `vapid t=${jwt}, k=${VAPID_PUBLIC}`,
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      'TTL': '86400',
      'Urgency': 'high'
    } as Record<string, string>
  };
}

async function sendToSubscription(sub: Subscription, payload: unknown) {
  const req = await buildPushRequest(sub, payload);
  const res = await fetch(req.endpoint, {
    method: 'POST',
    headers: req.headers,
    body: req.body
  });
  let text = '';
  try { text = (await res.text()).slice(0, 300); } catch { text = ''; }
  return { endpoint: sub.endpoint, status: res.status, ok: res.ok, body: text };
}

/* ---------------------------------------------------------------- Supabase */
function serviceHeaders(extra: Record<string, string> = {}) {
  return {
    apikey: SERVICE_ROLE,
    Authorization: `Bearer ${SERVICE_ROLE}`,
    'Content-Type': 'application/json',
    ...extra
  };
}

async function loadSubscriptions(): Promise<Subscription[]> {
  const url = `${SUPABASE_URL}/rest/v1/push_subscriptions?select=endpoint,p256dh,auth`;
  const res = await fetch(url, { headers: serviceHeaders() });
  if (!res.ok) throw new Error(`구독 목록을 읽지 못했습니다 (${res.status})`);
  const rows = await res.json();
  return Array.isArray(rows) ? rows : [];
}

async function dropSubscription(endpoint: string) {
  const url = `${SUPABASE_URL}/rest/v1/push_subscriptions?endpoint=eq.${encodeURIComponent(endpoint)}`;
  try { await fetch(url, { method: 'DELETE', headers: serviceHeaders() }); } catch { /* 무시 */ }
}

async function callerIsAdmin(req: Request): Promise<boolean> {
  const auth = req.headers.get('authorization') || '';
  const m = auth.match(/^Bearer\s+(.+)$/i);
  if (!m) return false;
  const token = m[1].trim();
  if (!token) return false;

  // 토큰 검증은 Supabase Auth 에 맡깁니다 (서명이 위조된 토큰은 401).
  const userRes = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: SERVICE_ROLE, Authorization: `Bearer ${token}` }
  });
  if (!userRes.ok) return false;
  const user = await userRes.json().catch(() => null);
  const uid = user && user.id ? String(user.id) : '';
  if (!uid) return false;

  const url = `${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(uid)}&role=eq.admin&select=id`;
  const res = await fetch(url, { headers: serviceHeaders() });
  if (!res.ok) return false;
  const rows = await res.json().catch(() => []);
  return Array.isArray(rows) && rows.length > 0;
}

/* ---------------------------------------------------------------- 알림 문구 */
function kstParts(slotDate: string, hour: number) {
  const [y, m, d] = String(slotDate || '').split('-').map(Number);
  if (!y || !m || !d) return { dateLabel: String(slotDate || ''), weekday: '' };
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return { dateLabel: `${m}월 ${d}일`, weekday: WEEKDAY_KO[wd] || '' };
}

function hhmmMin(totalMinutes: number) {
  const t = Math.max(0, Math.round(Number(totalMinutes) || 0));
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
}

/* 관리자 화면 딥링크 — 알림을 누르면 열 주소입니다.
     예) ./#/admin?tab=schedule&date=2026-12-22&hour=10&minute=0&name=장혜경&event=booked
          ./#/admin?tab=members&filter=pending&name=김신청&email=new@example.com
   앱(app.js)이 이 주소의 ? 뒤 값을 읽어 그 탭·날짜·필터로 바로 엽니다. */
function adminDeepLink(params: Record<string, unknown>) {
  const parts: string[] = [];
  for (const key of Object.keys(params)) {
    const value = params[key];
    if (value === null || value === undefined || value === '') continue;
    parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
  }
  return `./#/admin${parts.length ? '?' + parts.join('&') : ''}`;
}

function eventPayload(body: Record<string, unknown>) {
  const event = String(body.event || '');
  const name = String(body.name || '회원');

  // 회원가입 신청 — 관리자 화면의 회원 탭, '승인 대기' 필터로 바로 갑니다.
  if (event === 'signup') {
    const email = String(body.email || '').trim();
    return {
      type: 'member.signup',
      title: '도립 · 새 회원가입 신청',
      body: `${name}님이 회원가입을 신청했습니다.${email ? ` (${email})` : ''}`,
      url: adminDeepLink({ tab: 'members', filter: 'pending', name, email }),
      tag: 'dorip-signup',
      ts: Date.now()
    };
  }

  const program = String(body.program || '수업');
  const startHour = Number(body.start_hour);
  const startMinute = Number(body.start_minute) || 0;
  // 길이는 분(duration_minutes)을 우선 보고, 없으면 시간(duration_hours)으로 셉니다.
  const durationMin = Number(body.duration_minutes) || (Number(body.duration_hours) || 1) * 60;
  // 차량번호 — 회원이 적어 둔 경우에만 본문 뒤에 참고로 붙입니다.
  const carNumber = String(body.car_number || '').trim();
  const slotDate = String(body.slot_date || '').slice(0, 10);
  const isoDate = /^\d{4}-\d{2}-\d{2}$/.test(slotDate) ? slotDate : '';
  const { dateLabel, weekday } = kstParts(String(body.slot_date || ''), startHour);
  // 1:1 수업은 10:30~12:00처럼 분 단위로 정확히 적습니다.
  const startTotal = startHour * 60 + startMinute;
  const timeLabel = `${hhmmMin(startTotal)}–${hhmmMin(startTotal + durationMin)}`;
  const when = `${dateLabel}${weekday ? ` (${weekday})` : ''} ${timeLabel}`;
  const canceled = event === 'canceled';

  return {
    type: canceled ? 'reservation.canceled' : 'reservation.booked',
    title: canceled ? `예약 취소 · ${name}` : `새 예약 · ${name}`,
    body: `${when} · ${program}${carNumber ? ` · 차량 ${carNumber}` : ''}`,
    // 누르면 그 예약 날짜의 예약 현황이 열리고, 그 회원(또는 그 시간대)이 강조됩니다.
    url: adminDeepLink({
      tab: 'schedule',
      date: isoDate,
      hour: Number.isFinite(startHour) ? startHour : '',
      minute: Number.isFinite(startHour) ? startMinute : '',
      name,
      event: canceled ? 'canceled' : 'booked'
    }),
    tag: 'dorip-reservation',
    ts: Date.now()
  };
}

function testPayload() {
  return {
    type: 'test',
    title: '도립 알림 테스트',
    body: '예약·취소 알림이 이 기기로 잘 도착합니다.',
    url: './#/admin',
    tag: 'dorip-test',
    ts: Date.now()
  };
}

/* ---------------------------------------------------------------- 핸들러 */
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json(405, { ok: false, error: 'method' });

  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    body = {};
  }

  const secretHeader = req.headers.get('x-dorip-secret') || '';
  const fromWebhook = !!WEBHOOK_SECRET && secretHeader === WEBHOOK_SECRET;
  const isTest = body.test === true;

  if (!fromWebhook) {
    // 트리거가 아니면 관리자 본인만 (테스트 버튼)
    const admin = await callerIsAdmin(req);
    if (!admin) return json(401, { ok: false, error: 'unauthorized' });
    if (!isTest) return json(400, { ok: false, error: 'test_only' });
  }

  if (!VAPID_PUBLIC || !VAPID_PRIVATE) {
    return json(500, { ok: false, error: 'vapid_missing' });
  }

  const payload = isTest ? testPayload() : eventPayload(body);

  let subs: Subscription[] = [];
  try {
    subs = await loadSubscriptions();
  } catch (err) {
    return json(500, { ok: false, error: (err as Error).message });
  }

  // 검증용: 실제로 보내지 않고 암호화된 요청만 돌려줍니다.
  if (body.dry_run === true) {
    const target: Subscription = (body.subscription as Subscription) || subs[0];
    if (!target) return json(200, { ok: true, dry_run: true, sent: 0, payload });
    try {
      const req2 = await buildPushRequest(target, payload);
      return json(200, {
        ok: true,
        dry_run: true,
        payload,
        endpoint: req2.endpoint,
        headers: req2.headers,
        body: bytesToB64url(req2.body)
      });
    } catch (err) {
      return json(500, {
        ok: false,
        error: (err as Error).message,
        stack: String((err as Error).stack || '').split('\n').slice(0, 4).join(' | ')
      });
    }
  }

  const results = [];
  for (const sub of subs) {
    try {
      const r = await sendToSubscription(sub, payload);
      results.push(r);
      // 404 / 410 = 만료된 구독 → 정리
      if (r.status === 404 || r.status === 410) await dropSubscription(sub.endpoint);
    } catch (err) {
      results.push({ endpoint: sub.endpoint, ok: false, status: 0, error: (err as Error).message });
    }
  }

  const sent = results.filter((r) => r.ok).length;
  return json(200, {
    ok: true,
    sent,
    total: subs.length,
    payload,
    results: results.map((r) => ({ status: r.status, ok: r.ok }))
  });
});
