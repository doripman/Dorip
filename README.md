# 도립 물구나무 훈련소 — 웹사이트 · 회원 예약 앱

정적 사이트입니다. 빌드 과정이 없고, 파일을 그대로 올리면 GitHub Pages에서 바로 열립니다.
Supabase로 로그인 · 회원 승인 · **수강권 · 수업 예약** · 가이드북 영상을 관리합니다.

주소: https://doripman.github.io/Dorip/

## 파일 구성

| 파일 | 역할 |
| --- | --- |
| `index.html` | 화면 뼈대 (소개 / 로그인 / 내 예약 / 가이드북 / 관리자) |
| `styles.css` | 디자인 (모바일 우선, 라이트·다크 지원, 앰버 포인트) |
| `app.js` | 로그인 · 예약 · 수강권 · 관리자 기능 |
| `config.js` | **사람이 고치는 유일한 파일.** Supabase 키, 주소, 문의 링크 |
| `supabase-setup.sql` | Supabase에서 한 번 실행하는 DB 설정 (표·보안 규칙·예약 규칙·예약 알림·캘린더 연동) |
| `supabase/functions/send-reservation-push/` | 예약·취소를 웹 푸시로 보내는 Supabase Edge Function 소스 |
| `supabase/apps-script/Code.gs` | 예약을 구글 캘린더에 등록·삭제하는 Apps Script 웹앱 소스 (비밀값은 해시만) |
| `supabase/2026-12-08-admin-activity-logs.sql` | 관리자 활동 알림 표·트리거·조회 함수만 따로 실행하는 파일(이미 적용됨) |
| `supabase/2026-12-08-calendar-session-index.sql` | 캘린더 일정 제목의 회차 계산(사용 회차 + 예약 회차)을 고친 `sync_reservation_calendar()` 함수만 따로 실행하는 파일(이미 적용됨) |
| `supabase/2026-12-08-app-session-index.sql` | 앱 화면(`내 예약` 카드·관리 하루 화면)의 회차 표시 계산을 캘린더와 같게 맞춘 `get_my_overview()`·`admin_day_schedule()` 함수만 따로 실행하는 파일(이미 적용됨) |
| `supabase/2026-12-08-admin-free-pass.sql` | 관리자 본인 예약은 수강권 없이 가능하게 고친 `book_slot()`·`cancel_my_reservation()`·`get_my_overview()`·`sync_reservation_calendar()` 함수만 따로 실행하는 파일(이미 적용됨) |
| `supabase/2026-12-08-admin-delete-member.sql` | 관리자 회원 삭제 RPC `admin_delete_member()`와 활동 로그 유형 `member_deleted`만 따로 실행하는 파일(이미 적용됨) |
| `supabase/2026-12-08-admin-delete-pass.sql` | 관리자 수강권 삭제 RPC `admin_delete_pass()`와 활동 로그 유형 `pass_deleted`만 따로 실행하는 파일(이미 적용됨) |
| `supabase/2026-12-09-private-1on1.sql` | 1:1 수업(프로그램 `private`, 정원 1명)·`admin_book_private()`·그 시간을 다른 회원에게 마감으로 처리하는 함수(`get_booking_schedule()`·`book_slot()`·`admin_day_schedule()`·`sync_reservation_calendar()`)만 따로 실행하는 파일(이미 적용됨) |
| `supabase/2026-12-09-member-car-number.sql` | 회원 차량번호(`profiles.car_number`)·저장 RPC(`save_my_car_number()`·`admin_save_car_number()`)·캘린더 메모에만 차량번호를 넣는 `calendar_event_fields()`·`sync_reservation_calendar()`·`refresh_member_calendar()`만 따로 실행하는 파일(이미 적용됨) |
| `manifest.webmanifest` · `sw.js` · `icons/` | 홈 화면에 앱처럼 설치하기(PWA) |
| `README.md` | 이 문서 |

## 1. Supabase 준비 (한 번만)

1. https://supabase.com → `Continue with GitHub` 로 가입
2. `New project` → 이름 `dolib-studio`, Region **Northeast Asia (Seoul)**
3. 좌측 메뉴 **SQL Editor** → `supabase-setup.sql` **전체**를 붙여넣고 **Run**
   - 여러 번 실행해도 안전합니다. 이미 있는 표는 그대로 두고 함수·보안 규칙만 새로 만듭니다.
   - **이미 예전 버전을 실행한 프로젝트라면, 이번에 다시 한 번 실행해야** 예약 기능(표·함수)이 생깁니다.
4. 좌측 **Project Settings → API** 에서 두 값을 복사
   - `Project URL` → `config.js` 의 `SUPABASE_URL`
   - `anon public`(또는 `publishable`) 키 → `config.js` 의 `SUPABASE_ANON_KEY`
5. **Authentication → Providers → Email**
   - 회원가입을 간단히 하려면 `Confirm email` 을 **끄는 것을 권장**합니다.
   - **Authentication → URL Configuration → Site URL** 에 `https://doripman.github.io/Dorip/` 를 넣습니다.

> `anon public` 키는 공개되어도 되는 키입니다. 실제 보호는 `supabase-setup.sql` 의 RLS(행 수준 보안)가 합니다.
> **`service_role` 키는 절대 `config.js` 에 넣지 마세요.**

## 2. 관리자(도립맨님) 계정 만들기

1. 배포된 사이트 → `로그인` → `회원가입` 으로 본인 이메일 가입
2. Supabase **SQL Editor** 에서 아래 한 줄 실행 (이메일만 본인 것으로)

```sql
update public.profiles
   set approved = true,
       role     = 'admin'
 where email = 'jasonasa3172@gmail.com';
```

3. 다시 로그인하면 상단·하단에 **관리자** 탭이 생깁니다.

## 3. 회원이 쓰는 화면

- **내 예약**: 수강권(프로그램·총 회차·사용/남은 회차·만료일), **차량번호**(한 번 적으면 예약마다 그대로), 2주 안의 날짜별 예약, 다가오는 예약, 훈련 기록
- **차량번호(주차)**(2026-12-09 추가): `내 예약`의 `차량번호` 칸에 한 번 적어 `저장`하면, 이후 예약마다 따로 적지 않아도 이어집니다. 예약할 때 주차 여부를 체크하는 칸은 없습니다. 주차하지 않으면 칸을 비우고 `저장`(저장된 번호가 있으면 `비우기` 버튼)하면 지워집니다. 번호는 구글 캘린더 일정의 **메모(설명)에만** 들어가고 제목에는 들어가지 않습니다.
- **가이드북**: 승인된 회원만 챕터별 영상 열람
- 예약은 **오늘부터 14일(2주)** 안의 날짜만, **수업 2시간 전까지** 취소할 수 있습니다.
- 정원이 찼는지·누가 예약했는지는 회원 화면에 **보이지 않습니다**. (DB 함수가 개수·이름을 돌려주지 않습니다)

## 4. 관리자 화면

- **예약 현황**: 날짜를 골라 타임별 `5 / 7명` 인원과 예약자 명단 확인, `출석` · `노쇼(차감)` · `취소(복구)` · `+ 예약`(대신 예약)
- **1:1 수업**(2026-12-09 추가): 예약 현황 위의 `1:1 수업 넣기`를 누르면 회원·날짜·시작 시간·길이(1시간/2시간)를 골라 1:1 수업을 넣습니다. 90분 1:1 요가는 `2시간`으로 넣으면 두 칸이 모두 막힙니다. 회원에게 `1:1 수업` 수강권이 있으면 만료가 가까운 수강권에서 한 회차를 자동으로 사용하고, 없으면 `수강권 없이` 등록됩니다(회원 화면에 `수강권 없이 예약`). 그 시간은 다른 회원 화면에서 `마감`으로 보이고, 이미 예약이 있는 시간에는 넣지 않습니다. 하루 화면에는 `1:1` 배지가 붙은 `1:1 수업` 칸으로 따로 보이고 출석·노쇼·취소·전체 출석, 구글 캘린더 자동 연동은 기존 수업과 같습니다.
- **예약 차단**: 날짜 칩이나 날짜 입력으로 날을 고른 뒤 `이 날 종일 차단`, 또는 타임마다 `예약 차단`. 회원 화면에서는 그 시간이 `예약 불가`로 보이고 예약되지 않습니다. 이미 잡힌 예약은 그대로 둡니다.
- **특정 날·시간 예약 차단**: 날짜·시간(종일 또는 09:00~21:00)·사유를 넣어 `차단`. 아래 목록에서 `해제`할 수 있습니다. (예: 2027-01-30 10:00·11:00 해부학 오프라인 수업)
- **회원·수강권**: 가입 승인/취소, 회원별 수강권 추가·수정(프로그램·총 회차·사용 회차·시작일·만료일·정지), 수강권 삭제, 회원 삭제
- **회원 차량번호**(2026-12-09 추가): 회원 목록의 각 회원 아래에 `차량 12가 3456`(없으면 `차량번호 없음`)이 보이고, `차량번호` 버튼으로 넣거나 고치거나 비울 수 있습니다. 저장하면 그 회원의 **앞으로의 예약** 구글 캘린더 일정 메모도 바로 새 값으로 맞춰집니다. 하루 예약 현황의 예약자 줄에도 `· 차량 12가 3456`이 함께 보입니다.
- **회원 삭제**(2026-12-08 추가): 회원 목록의 `삭제`를 누르면 확인창이 두 번 뜨고(두 번째는 `정말 제거하시겠습니까?`), 두 번 모두 확인해야 지워집니다. `auth.users` 계정을 지워 프로필·수강권·예약·푸시 구독이 함께 정리되고, 예약 중 `예약됨` 건은 구글 캘린더 일정도 지운 뒤 정리합니다. 같은 이메일로 다시 가입할 수 있고, 관리자 계정은 삭제할 수 없습니다. 삭제 이력은 활동 알림에 `삭제`로 남습니다.
- **수강권 삭제**(2026-12-08 추가): 회원 목록의 `수강권`을 눌러 연 시트에서 수강권마다 `수강권 삭제` 버튼이 있습니다. 확인창이 두 번 뜨고 두 번 모두 확인해야 지워지며, 지난 출석·노쇼·취소 예약 기록은 남고 수강권 연결만 끊깁니다. 그 수강권으로 잡힌 `예약됨` 수업이 남아 있으면 지우지 않고 몇 건인지 안내합니다 — 회원 수업과 구글 캘린더 일정을 말없이 지우지 않기 위해서이니, 예약을 먼저 취소한 뒤 삭제해 주세요. 삭제 이력은 활동 알림에 `수강권`으로 남습니다.
- **영상**: 가이드북 영상 추가·수정·삭제 (기존과 동일)
- **알림**(2026-12-08 추가): 누가 언제 가입 신청·승인·예약·대리 예약·취소·출석·노쇼·차단·차단 해제를 했는지 알림 창처럼 최신순으로 보여 줍니다. `전체`·`가입·승인`·`예약·취소`·`예약 차단` 필터, 유형별 배지, `12.08 09:12` + `12분 전` 같은 시각, `더 보기`(한 번에 40건), 마지막으로 본 뒤 새 알림이 있으면 탭에 주황 점이 붙습니다. 기록은 DB 트리거가 자동으로 남기고(`public.admin_activity_logs`), 관리자만 읽을 수 있습니다. 기존 가입·예약 이력은 `supabase/2026-12-08-admin-activity-logs.sql`을 실행할 때 한 번 채워집니다.

회원·관리자 예약 화면의 날짜 칩은 **일요일·법정공휴일·대체공휴일**(2026~2028년)을 빨간색으로 표시합니다. 2027년 1월 30일 10시·11시는 처음부터 차단해 두었습니다(`blocked_slots`). 기존 DB에는 `supabase/2026-12-07-blocked-slots.sql`을 실행하면 같은 내용이 반영됩니다.

### 예약 규칙 (DB에서 강제)

| 규칙 | 내용 |
| --- | --- |
| 정원 | `60분`·`120분`은 **한 시간 기준 7명**을 함께 씁니다 |
| 120분 | 120분 수업은 **두 시간이 연속으로 열려 있고, 두 시간 모두 자리가 있어야** 예약됩니다 |
| 도립 요가 | 정원 10명, 요가 수강권만 예약 가능 |
| 자율 훈련 | 정원 7명, 자율 훈련 수강권만 예약 가능 |
| 1:1 수업 | 정원 1명. 고정 시간표 없이 관리자가 `1:1 수업 넣기`로 날짜·시작 시간·길이(1·2시간)를 정해 넣습니다. 그 시간은 다른 회원 화면에서 `마감`으로 보이고 `book_slot`에서도 거절되며, 이미 다른 예약이 있는 시간에는 넣을 수 없습니다. 회원에게 1:1 수업 수강권이 있으면 한 회차 자동 사용, 없으면 수강권 없이 등록 |
| 예약 기간 | 회원은 오늘부터 14일 안 (관리자는 그 이후 날짜도 대신 예약 가능) |
| 관리자 본인 | 관리자 계정이 본인 명의로 예약하면(대리 예약이 아니면) 수강권 없이, 프로그램·횟수·기간 제한 없이 예약됩니다. 취소도 2시간 전 제한을 받지 않습니다 |
| 취소 | 수업 2시간 전까지. 취소해도 회차는 차감되지 않습니다 |
| 노쇼 | 관리자가 `노쇼`로 표시하면 **회차 1회 차감**, 회원 기록에 `노쇼 차감`으로 표시 |
| 회차 | 수강권 남은 회차 = 총 회차 − 사용(출석·노쇼) − 예약된 회차 |

## 5. 시간표 바꾸기

시간표는 `supabase-setup.sql` 안에 있습니다. **날짜에 따라 자동으로** 그 날의 시간표를 씁니다.

- `2026-12-01` 버전 = 2026년 12월 표 (월~토, 10:00~13:00 · 17:00~22:00)
- `2027-01-01` 버전 = 2027년 1월~ 표 (목 휴무, 09:00 시작)

바꾸는 방법: SQL Editor에서 아래 형식으로 넣으면 그 날짜부터 새 표가 적용됩니다.

```sql
-- 2027년 3월부터 새 시간표 (예시)
insert into public.schedule_versions (effective_from, label)
values ('2027-03-01', '2027년 3월~')
on conflict (effective_from) do update set label = excluded.label;

-- 요일(0=일 1=월 … 6=토), 시작 시각, 칸 종류('hb'=60·120분 / 'yoga'=도립 요가 / 'free'=자율 훈련)
insert into public.schedule_slots (version_id, weekday, start_hour, slot_kind)
select v.id, d.dow, d.hour, d.kind
  from public.schedule_versions v
  cross join (values
    (1, 19, 'hb'), (1, 20, 'hb'), (1, 21, 'hb')
  ) as d(dow, hour, kind)
 where v.effective_from = '2027-03-01'
on conflict (version_id, weekday, start_hour) do update set slot_kind = excluded.slot_kind;
```

정원은 `public.slot_kinds` 의 `capacity` 값입니다(기본 7 / 10 / 7). 바꾸고 싶으면 그 표의 숫자만 고치면 됩니다.

## 6. 홈 화면에 앱처럼 설치

- **iPhone(사파리)**: 공유 → `홈 화면에 추가`
- **안드로이드(크롬)**: 오른쪽 위 ⋮ → `앱 설치` / `홈 화면에 추가`

## 7. 운영 — 영상 올리기

1. 유튜브에 영상을 **일부 공개(Unlisted)** 로 올립니다.
2. 사이트 → 관리자 → **영상** → `영상 추가` → 챕터·제목·설명·주소 입력 → `추가하기`
3. 주소는 아래 형식을 모두 알아서 처리합니다.
   - `https://youtu.be/영상ID` · `https://www.youtube.com/watch?v=영상ID&t=90` · `https://www.youtube.com/shorts/영상ID`
   - `https://vimeo.com/123456789` · `https://.../video.mp4`

## 8. 자주 고치는 곳

| 바꾸고 싶은 것 | 위치 |
| --- | --- |
| 수강권 가격·환불 규정 | `index.html` 의 `#pricing` 섹션 |
| 소개 문구 | `index.html` 의 `#philosophy`, `#program` |
| 주소·지도 검색어 | `config.js` 의 `studio` |
| 문의 버튼 링크 | `config.js` 의 `links` |
| 승인 대기 안내 문구 | `config.js` 의 `ui` |
| 시간표·정원 | `supabase-setup.sql` (위 5번) |

## 9. 관리자 예약 알림 (웹 푸시)

회원이 **새로 예약**하거나 **예약을 취소**하면 도립맨님 아이폰으로 알림이 옵니다. (알림을 누르면 관리자 화면이 열립니다)
회원이 **회원가입을 신청**해도 같은 기기로 `도립 · 새 회원가입 신청` 알림이 옵니다. (누르면 관리자 화면)

**아이폰에서 켜는 순서**

1. 사파리에서 https://doripman.github.io/Dorip/ 를 연 뒤 공유 → **홈 화면에 추가**
2. 홈 화면의 **도립** 앱으로 열어서 관리자 계정으로 **로그인**
3. 하단 **관리자** 탭 → 맨 위 **알림 카드**에서 `알림 켜기` → `허용`
4. `테스트 알림` 을 눌러 도착하는지 확인

> 홈 화면에 추가하지 않은 상태에서 누르면 “홈 화면에 추가 후 열어야…” 안내가 나옵니다. (iOS 16.4 이상)

**구성**

| 조각 | 위치 |
| --- | --- |
| 구독 저장 | `push_subscriptions` 표 (관리자 본인만 읽고 쓰기) |
| 이벤트 감지 | `reservations` 트리거 `reservations_push_notify` (INSERT / 취소 UPDATE / DELETE), `profiles` 트리거 `trg_notify_signup_push` (회원가입 INSERT) |
| 발송 | Edge Function `send-reservation-push` (RFC 8291 aes128gcm + VAPID) |
| 공개키 | `config.js` 의 `push.vapidPublicKey` |
| 비밀키·웹훅 비밀값 | Supabase → Edge Functions → Secrets (`VAPID_PRIVATE_KEY`, `PUSH_WEBHOOK_SECRET` 등) |

> 웹훅 비밀값은 `private_config` 표에 DB가 무작위로 만들어 두고, 같은 값을 Edge Function 시크릿에 넣어 둡니다. 저장소에는 남지 않습니다.

## 10. 예약 → 구글 캘린더 자동 등록

회원이 앱에서 예약하면 `jasonasa3172@gmail.com` 의 기본 구글 캘린더에 일정이 바로 생기고,
예약을 취소하면 그 일정이 바로 지워집니다. (제목: `전민규님 60 2/10`, `이은택님 120 10/10`, `윤희서님 도립요가 1/1`)

- DB: `reservations` 트리거 `reservations_calendar_sync` → `pg_net` → Apps Script 웹앱
- 차량번호(2026-12-09): 일정 **제목에는 넣지 않고**, 회원이 차량번호를 적어 둔 경우에만 **메모(설명)에** `차량번호: 12가 3456` 한 줄을 더합니다(기본 메모 `도립 물구나무 훈련소 · 웹앱 예약 자동 등록` 아래). 차량번호를 새로 적거나 지우면 그 회원의 앞으로의 예약 일정 메모도 다시 맞춥니다(`refresh_member_calendar()`).
- 캘린더 작업: Apps Script `supabase/apps-script/Code.gs` (`CalendarApp`), 일정에는 `doripReservationId` 태그를 남겨 취소할 때 찾아 지웁니다.
- 회차 계산: `passes.used_sessions`(출석·노쇼로 차감된 회차, 웹앱 도입 전 수기 차감 포함) + 같은 수강권에서 이 예약까지 남아 있는 `booked` 예약 수. 그래서 수기로 회차를 써 온 회원도 `10/10` 처럼 이어서 표시됩니다.
- 앱 화면의 회차도 같은 식입니다: `greatest(0, used_sessions − 같은 수강권의 출석·노쇼 예약 수)` + 같은 수강권에서 이 예약까지의 `canceled` 아닌 예약 수. `내 예약` 카드의 `총 N회 중 M회째`와 관리 하루 화면의 `M/N회`가 캘린더 제목과 같은 숫자로 나오고, 예약이 출석으로 바뀌어도 숫자가 흔들리지 않습니다.
- 비밀값: Apps Script 코드에는 비밀값의 SHA-256 해시만 있고, 실제 값은 Supabase `private_config` 에만 있습니다.
- 배포: Apps Script 편집기에서 `배포 → 새 배포 → 웹앱`, 실행 계정 **나**, 액세스 권한 **모든 사용자**.
- 확인: `select id, status_code, left(content, 300) from net._http_response order by id desc limit 5;`

## 11. 참고

- 회원 비밀번호는 Supabase가 암호화해 보관하며, 사이트에는 저장되지 않습니다.
- 예약 확정·수업 전 알림은 사이트 안에서 확인하는 방식이고, **관리자에게 오는 예약·취소 알림만** 웹 푸시로 발송합니다.
  (회원에게 보내는 카카오 알림톡은 별도 발송 서비스가 필요합니다.)
- 영상의 화면 녹화·링크 복사를 완전히 막는 것은 유료 DRM 영역입니다.
  이 사이트는 **승인된 회원만 목록을 볼 수 있게** 하는 수준까지 보호합니다.
