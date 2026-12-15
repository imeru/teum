# 틈 (TEUM)

> **모든 틈을 의미 있는 진전으로. — Turn every gap into meaningful progress.**

GTD · 타임블로킹 · 뽀모도로 · 캘린더를 결합해, "지금 가진 틈으로 무엇을 해낼 수 있는가"를 돕는 **의도적 시간관리 PWA**입니다.
빌드 도구·프레임워크 없는 바닐라 JS 단일 페이지 앱으로, 하나의 코드가 **윈도우 · 맥 · 모바일** 브라우저에서 동작하고 앱처럼 설치됩니다.

**▶ 바로 써보기: https://imeru.github.io/teum/**

---

## 핵심 기능

- **할 일 / GTD** — 제목·메모·마감(일/시간)·태그·우선순위(P1~P4)·예상 소요시간. Inbox → 다음 행동 / 대기 중 / 언젠가 / 완료 분류, 프로젝트·태그(컨텍스트)
- **타임박스** — 미니 월달력 + TOP3 + 할 일 풀 + 정기 일정 / 주간 스트립 + 일간 시간표(06~24시, 10분 스냅). 할 일을 끌어다 시간 블록으로 배치, 블록 이동·길이 조절
- **스마트 추천** — "지금 이 틈"에 가용 시간·우선순위·소요시간 기준으로 할 일 제안
- **뽀모도로** — 집중/휴식 타이머(뷰 전환에도 유지), 세션 기록
- **일일 리뷰** — 완료/남은 일 정리
- **다이어리**에서 월간, 주간, 일간 계획을 보고 목표와 메모를 기록합니다. iPad에서는 양쪽 지면에 펜으로 필기하거나 스티커를 붙일 수 있습니다.
- **정기 일정** — 주/월 반복, 격주·격월, 매월 n번째 요일, 종료일/횟수, 공휴일 제외
- **클라우드 동기화**는 Google 계정별로 할 일, 일정, 다이어리 목표와 텍스트 메모를 저장합니다. 손글씨와 스티커의 동기화 여부는 각 기기에서 선택합니다.
- **오프라인 지원** — 서비스워커 캐시로 인터넷 없이도 실행 (최초 로그인은 온라인 필요)

설계 철학·기능 우선순위·디자인 원칙은 [`docs/`](docs/) 문서 세트를 참고하세요.

### 다이어리 사용법

- 월간 달력이나 주간 페이지에서 날짜를 누르면 일간 시간표가 열립니다. 일간에서 빈 시간대를 누르면 그 시각으로 일정이나 할 일을 추가할 수 있습니다. 날짜 옆 **일정**을 누르면 종일 일정과 시간표 밖의 일정도 보입니다.
- **목표 추가**에서 새 할 일을 만들거나 기존 할 일을 선택합니다. 주간에는 해당 월 목표가, 일간에는 해당 주 목표가 먼저 표시됩니다. 같은 할 일을 연결하면 완료 상태가 함께 바뀝니다. ×는 목표와의 연결만 해제합니다.
- 일간 목표는 타임박스의 **TOP 3**와 같습니다. 우선순위가 3이나 4인 할 일은 2로 바뀝니다. 마감일이 비어 있으면 선택한 날짜를 지정합니다.
- 펜이나 형광펜을 고르고 필기하세요. 색상 버튼에서 굵기와 손가락 필기 여부를 고릅니다. 두 손가락을 벌려 지면을 최대 300%까지 확대하고 함께 움직여 이동합니다. 하단의 −와 ＋로도 확대와 축소가 가능합니다. 배율을 누르면 100%로 돌아갑니다.
- 지우개를 누르고 **획 지우기**나 **일부 지우기**를 선택하세요. 전자는 닿은 획이나 스티커를 지웁니다. 후자는 필기에서 지우개가 지나간 부분만 지웁니다. 두 모드 모두 손가락으로 지울 수 있으며 한 번에 실행 취소할 수 있습니다.
- 스티커 24종과 이모티콘 96종 중 하나를 고르고 원하는 위치를 누르세요. **스티커 → 내 사진 추가**로 20MB 이하의 PNG, JPG, WebP 파일도 붙일 수 있습니다. 긴 변이 최대 320픽셀인 PNG로 줄여 저장합니다. 투명 배경은 유지합니다.
- 붙인 직후 또는 **선택** 도구에서 스티커를 한 손가락으로 옮기세요. 스티커를 두 손가락 사이에 두고 벌리거나 오므리면 크기가 바뀝니다. 두 손가락을 비틀면 동시에 회전합니다. 빈 곳에서는 지면이 확대됩니다. 터치 입력이 없는 기기에서는 편집창의 버튼과 막대를 사용하세요.
- **다이어리 → ⋯ → PDF 저장**으로 보고 있는 월, 주 또는 하루의 양쪽 지면을 A4 가로 문서로 내려받습니다. 필기와 회전한 스티커도 포함됩니다. 한 장에 들어가지 않는 내용은 다음 장에 이어집니다. PDF는 기기에서 생성되며 이미지로 저장되어 글자 검색은 지원하지 않습니다.
- 필기와 스티커는 우선 브라우저에 저장합니다. 같은 계정으로 사용하는 **각 기기**에서 **다이어리 → ⋯ → 필기 동기화 설정**을 열고 자동 동기화를 켜면 기존 필기와 사진 스티커의 축소본도 합칩니다. 오프라인에서 변경한 내용은 다시 연결되면 전송됩니다. 동기화를 꺼도 서버 사본은 유지됩니다.
- 필기와 스티커는 일반 JSON 파일이나 서버 스냅샷에 포함되지 않습니다. **설정 → 필기 내보내기**로 따로 백업하세요. **필기 가져오기**는 기존 항목을 유지하고 백업에만 있는 항목을 추가합니다. 삭제했던 항목도 복원할 수 있습니다.

---

## 써보기 (사용자)

설치나 설정이 필요 없습니다.

1. **https://imeru.github.io/teum/** 접속
2. **"Google로 시작하기"** 클릭 → 로그인
3. 이후 같은 Google 계정으로 로그인하면 데이터가 자동 동기화됩니다. 필기와 스티커의 동기화는 기기마다 따로 켭니다.

브라우저 메뉴에서 **"홈 화면에 추가 / 앱 설치"** 를 누르면 독립 앱(PWA)으로 설치됩니다.

### 빠른 추가 문법

입력창에서 한 줄로 작성:

| 표기 | 의미 | 예 |
|------|------|----|
| `!1`~`!4` | 우선순위 | `보고서 !1` |
| `@태그` | 태그(컨텍스트) | `@연구 @집` |
| `#이름` | 프로젝트(맨 뒤, 기존 프로젝트명과 일치 시) | `#논문 투고` |
| `오늘`/`내일` | 마감일 | `미팅 준비 내일` |

예) `학회 초록 작성 !2 @연구 #논문 투고 오늘`

---

## 직접 배포하기 (개발자 / 셀프 호스팅)

이 저장소를 포크해 **본인 백엔드**로 운영하려는 경우의 안내입니다. 일반 사용자는 위 "써보기"만 보면 됩니다.

### 1) 정적 호스팅

빌드가 없으므로 파일을 그대로 HTTPS에 올리면 됩니다.

- **GitHub Pages** — 저장소 → Settings → Pages → Branch `main` / `root` 지정 → `https://<계정>.github.io/<저장소>/`
- **Netlify / Vercel** — 폴더를 드래그&드롭하면 즉시 HTTPS 주소 발급

> `index.html`을 파일로 직접 열어도(로컬 저장) 동작하지만, **PWA 설치·서비스워커·로그인은 HTTPS 호스팅에서만** 됩니다(`file://`에서는 OAuth 리디렉션 불가).

### 2) Supabase 백엔드

1. [supabase.com](https://supabase.com) 무료 프로젝트 생성
2. **SQL Editor**에서 테이블 + 보안 정책 생성. 정책은 **로그인 사용자가 자기 행(`u_<본인ID>`)만** 읽고 쓰도록 잠급니다:

```sql
create table if not exists flowdo (   -- 테이블명은 레거시로 flowdo 유지
  id text primary key,
  data jsonb,
  updated_at timestamptz
);
alter table flowdo enable row level security;

create policy "own row" on flowdo
  for all to authenticated
  using ( id = 'u_' || auth.uid()::text )
  with check ( id = 'u_' || auth.uid()::text );
```

**자동 스냅샷(`u_<본인ID>:snap:날짜`), 보관함(`u_<본인ID>:arc`), 다이어리 필기(`u_<본인ID>:ink:지면키`)** 행까지 쓰려면 정책을 아래로 **대체**하세요. 사진 스티커는 구버전과의 호환을 위해 `u_<본인ID>:ink:photo:지면키`에 따로 저장합니다. 이미 아래 정책을 사용한다면 변경할 필요가 없습니다.

```sql
drop policy if exists "own row" on flowdo;

create policy "own rows" on flowdo
  for all to authenticated
  using ( id = 'u_' || auth.uid()::text or id like 'u_' || auth.uid()::text || ':%' )
  with check ( id = 'u_' || auth.uid()::text or id like 'u_' || auth.uid()::text || ':%' );
```

3. **Settings → API**에서 **Project URL**과 **publishable(anon) key**를 복사해 [`app.js`](app.js)의 `DEFAULT_CLOUD`에 입력:

```js
const DEFAULT_CLOUD = {
  url: 'https://<프로젝트ID>.supabase.co',
  key: 'sb_publishable_...'   // anon/publishable 키 — 클라이언트 공개용. 보안은 위 RLS가 담당
};
```

> publishable(anon) 키는 **클라이언트에 공개되도록 설계된 키**라 저장소에 포함해도 안전합니다. 실제 데이터 보호는 RLS 정책이 합니다. (`service_role`/secret 키는 절대 넣지 마세요.)

### 3) Google 로그인 (OAuth)

1. **Supabase → Authentication → Sign In / Providers → Google** 활성화. 화면의 **Callback URL**(`https://<프로젝트ID>.supabase.co/auth/v1/callback`)을 복사
2. **Google Cloud Console → Google Auth Platform**
   - **Branding / Audience**: 외부(External)로 구성, 앱 게시(Publish)하면 누구나 로그인 가능(미게시 시 테스트 사용자만)
   - **Clients → Create client (Web application)**:
     - **승인된 자바스크립트 원본**: 앱 호스팅 도메인 (예: `https://imeru.github.io`)
     - **승인된 리디렉션 URI**: 위 Supabase Callback URL
   - 발급된 **Client ID / Secret**을 Supabase Google provider에 입력 → 저장
3. **Supabase → Authentication → URL Configuration**: **Site URL**과 **Redirect URLs**에 앱 주소(예: `https://imeru.github.io/teum/`) 등록

앱의 로그인 리디렉션 주소는 `location.origin + location.pathname` 입니다(서브경로 포함). Supabase Redirect URLs에 정확히 일치하는 주소를 넣어야 로그인 후 앱으로 돌아옵니다.

---

## 파일 구성

```
index.html         UI 마크업 + 전체 CSS + 로그인 게이트 + 모달
app.js             앱 로직(IIFE) — 상태·렌더·드래그·동기화·추천·리뷰·정기일정
manifest.json      PWA 설치 정보
service-worker.js  오프라인 캐시
icons/             앱 아이콘 · 로고(symbol / horizontal)
docs/              제품 설계 문서 세트(브랜드·원칙·기능·디자인·로드맵·페르소나)
CLAUDE.md          기여 가이드 · 데이터 모델 · 컨벤션
```

데이터 모델(localStorage 키 `flowdo.state.v1`)과 코드 컨벤션은 [CLAUDE.md](CLAUDE.md)에 정리되어 있습니다.

---

## 다음 후보 (로드맵)

- 주간 리뷰(GTD weekly review) 화면
- Supabase 클라이언트 라이브러리 번들(CDN 의존 제거 → 완전 오프라인 지원 강화)
- 블록 겹침 나란히 배치, 알림
- 블록 시작 시각 미세 이동

자세한 방향은 [`docs/PRODUCT_ROADMAP.md`](docs/PRODUCT_ROADMAP.md) 참고.
