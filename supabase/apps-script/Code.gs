/**
 * 도립 물구나무 훈련소 — 웹앱 예약 ↔ 구글 캘린더 실시간 연동
 * ------------------------------------------------------------------
 * Supabase 의 public.sync_reservation_calendar() 트리거가 pg_net 으로
 * 이 웹앱(doPost)을 호출합니다.
 *
 * 요청 본문(JSON)
 *   { secret, action: 'create' | 'delete' | 'ping',
 *     reservation_id, title, start, end, slot_date, description }
 *   · start / end : RFC3339 (예: 2026-12-09T11:00:00+09:00)
 *
 * 응답: { ok: true/false, ... }
 *
 * 비밀값은 코드에 두지 않습니다. Supabase private_config 의
 * calendar_webhook_secret 값의 SHA-256 해시만 아래 SECRET_SHA256 에 둡니다.
 * (해시로는 원래 비밀값을 되돌릴 수 없습니다)
 */

var CAL_ID = 'jasonasa3172@gmail.com';
var SECRET_SHA256 = '646b288b95a62addb772a1316ffd5e796836bb13a86308a130af1a2fab1b9f72';
var TAG_KEY = 'doripReservationId';

function doGet(e) {
  return jsonOut({ ok: true, service: 'dorip-calendar-sync', version: 1 });
}

function doPost(e) {
  try {
    var body = (e && e.postData && e.postData.contents)
      ? JSON.parse(e.postData.contents) : {};
    if (sha256Hex(String(body.secret || '')) !== SECRET_SHA256) {
      return jsonOut({ ok: false, error: 'unauthorized' });
    }
    var action = String(body.action || '');
    if (action === 'ping') return jsonOut(ping_());
    if (action === 'create') return jsonOut(createEvent_(body));
    if (action === 'delete') return jsonOut(deleteEvent_(body));
    return jsonOut({ ok: false, error: 'unknown_action' });
  } catch (err) {
    return jsonOut({ ok: false, error: String((err && err.message) || err) });
  }
}

function ping_() {
  var cal = getCalendar_();
  return {
    ok: true,
    action: 'ping',
    calendar: cal.getName(),
    timezone: cal.getTimeZone(),
    now: new Date().toISOString()
  };
}

function createEvent_(body) {
  var rid = String(body.reservation_id || '');
  if (!rid) return { ok: false, error: 'resi_id_missing' };
  var start = new Date(String(body.start || ''));
  var end = new Date(String(body.end || ''));
  if (isNaN(start.getTime()) || isNaN(end.getTime()) || end <= start) {
    return { ok: false, error: 'time_invalid' };
  }
  var cal = getCalendar_();

  // 같은 예약으로 이미 만든 일정이 있으면 지우고 새로 만듭니다(재시도 대비).
  var removed = 0;
  var existing = cal.getEvents(shiftHours_(start, -36), shiftHours_(end, 36));
  for (var i = 0; i < existing.length; i++) {
    if (existing[i].getTag(TAG_KEY) === rid) {
      existing[i].deleteEvent();
      removed++;
    }
  }

  var ev = cal.createEvent(
    String(body.title || '도립 수업'),
    start,
    end,
    { description: String(body.description || '') }
  );
  ev.setTag(TAG_KEY, rid);

  return {
    ok: true,
    action: 'create',
    event_id: ev.getId(),
    title: ev.getTitle(),
    removed_duplicates: removed
  };
}

function deleteEvent_(body) {
  var rid = String(body.reservation_id || '');
  if (!rid) return { ok: false, error: 'resi_id_missing' };

  var anchor = body.start ? new Date(String(body.start || ''))
    : (body.slot_date ? new Date(String(body.slot_date) + 'T12:00:00+09:00') : new Date());
  if (isNaN(anchor.getTime())) return { ok: false, error: 'time_invalid' };

  var cal = getCalendar_();
  var list = cal.getEvents(shiftHours_(anchor, -36), shiftHours_(anchor, 36));
  var deleted = 0;
  var ids = [];
  for (var i = 0; i < list.length; i++) {
    if (list[i].getTag(TAG_KEY) === rid) {
      ids.push(list[i].getId());
      list[i].deleteEvent();
      deleted++;
    }
  }
  return { ok: true, action: 'delete', deleted: deleted, event_ids: ids };
}

/* ---------------------------------------------------------------- 도우미 */

function getCalendar_() {
  var cal = CalendarApp.getCalendarById(CAL_ID);
  if (!cal) cal = CalendarApp.getDefaultCalendar();
  if (!cal) throw new Error('calendar_not_found');
  return cal;
}

function shiftHours_(d, hours) {
  return new Date(d.getTime() + hours * 3600 * 1000);
}

function sha256Hex(text) {
  var bytes = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8);
  var out = '';
  for (var i = 0; i < bytes.length; i++) {
    var v = (bytes[i] & 0xff).toString(16);
    if (v.length === 1) v = '0' + v;
    out += v;
  }
  return out;
}

function jsonOut(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
