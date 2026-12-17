/* 틈(TEUM) 공용 상수 — app.js보다 먼저 로드 (전역 스코프 공유, 무빌드) */
// 프로젝트 식별 색 — 채도를 낮춘 차분한 톤(전체 디자인 언어와 일관). 의미색(초록/파랑/앰버/빨강)과 구분되는 정체성 색.
const PROJECT_COLORS = ['#4f6da3','#5b9e7e','#c2705a','#c79a4a','#8a6ea8','#4f93a0','#b06a86','#6b7689'];
const DOW = '일월화수목금토';
// 메모 색상(차분한 톤, 첫 항목 ''=색 없음). 장식 최소화 — 좌측 얇은 강조선에만 사용.
const MEMO_COLORS = ['', '#83bfa7', '#5f93a6', '#b8924a', '#c97a16'];
// 타임박스 시간표 상수 (CAL_START는 뷰/펼침에 따라 바뀌므로 app.js의 가변 let으로 유지)
const CAL_END = 24, SNAP_MIN = 10, PX_PER_MIN = 1; // 06~24시, 10분 스냅, 1분=1px

// 일정·할 일 제목 글꼴 (로컬 번들 — CSP font-src 'self' 및 오프라인 캐시 호환)
const CONTENT_FONTS = [
  { id:'pretendard', label:'기본체', desc:'차분하고 또렷한 고딕', family:'"Pretendard Variable",-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Apple SD Gothic Neo","Noto Sans KR",sans-serif', pdfFamily:'"Pretendard Variable", sans-serif', pdfScale:1 },
  { id:'neat', label:'반듯한 손글씨', desc:'단정하게 적은 펜 글씨', family:'"Poor Story","Pretendard Variable",-apple-system,sans-serif', pdfFamily:'"Poor Story", "Pretendard Variable", sans-serif', pdfScale:1.03 },
  { id:'soft', label:'부드러운 손글씨', desc:'가볍고 자연스러운 손글씨', family:'"Hi Melody","Pretendard Variable",-apple-system,sans-serif', pdfFamily:'"Hi Melody", "Pretendard Variable", sans-serif', pdfScale:1.15 },
];
const FONT_PREVIEW_SAMPLE = '오후 3시 연구실 미팅 · 논문 초록 정리 30분';

// 한국 공휴일(대체공휴일·설·추석·부처님오신날 포함). 테이블에 없는 해는 양력 고정일로 폴백.
const KR_HOLIDAYS = {
  2026: ['2026-01-01','2026-02-16','2026-02-17','2026-02-18','2026-03-01','2026-03-02',
         '2026-05-05','2026-05-24','2026-05-25','2026-06-06','2026-08-15',
         '2026-09-24','2026-09-25','2026-09-26','2026-10-03','2026-10-09','2026-12-25'],
};
const KR_HOLIDAYS_FIXED = ['01-01','03-01','05-05','06-06','08-15','10-03','10-09','12-25'];
// 날짜 → 공휴일/명절 이름 (달력 표시용). 사용자가 직접 추가한 날짜는 이름 없이 '휴일' 처리.
const KR_HOLIDAY_NAMES = {
  '2026-01-01':'신정','2026-02-16':'설날 연휴','2026-02-17':'설날','2026-02-18':'설날 연휴',
  '2026-03-01':'삼일절','2026-03-02':'대체공휴일','2026-05-05':'어린이날',
  '2026-05-24':'부처님오신날','2026-05-25':'대체공휴일','2026-06-06':'현충일','2026-08-15':'광복절',
  '2026-09-24':'추석 연휴','2026-09-25':'추석','2026-09-26':'추석 연휴',
  '2026-10-03':'개천절','2026-10-09':'한글날','2026-12-25':'성탄절',
  // 매년 고정(연도 무관) 폴백 이름
  '01-01':'신정','03-01':'삼일절','05-05':'어린이날','06-06':'현충일','08-15':'광복절','10-03':'개천절','10-09':'한글날','12-25':'성탄절',
};
