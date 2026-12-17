// 틈(TEUM) 헤드리스 회귀 테스트 — jsdom으로 index.html+app.js를 평가해 DOM 동작을 검증.
// 실행: npm test  (사전: npm install)
import { JSDOM } from 'jsdom';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import siteFiles from '../scripts/pages.cjs';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(DIR, '..');
const HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
// 로드 순서대로 평가 (constants → helpers → app)
const JS = ['constants.js', 'helpers.js', 'vendor/perfect-freehand.js', 'logic.js', 'app.js'].map(f => fs.readFileSync(path.join(ROOT, f), 'utf8')).join('\n;\n');
const QUILL = fs.readFileSync(path.join(ROOT, 'vendor/quill.js'), 'utf8');

const pad = n => String(n).padStart(2, '0');
const fmt = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = new Date();
const todayDS = fmt(today);
const plusDays = n => fmt(new Date(today.getFullYear(), today.getMonth(), today.getDate() + n));

// 앱 부팅 헬퍼. opts.notify=true면 Notification/serviceWorker 스텁 주입(발송 기록).
function boot(state, opts = {}) {
  const dom = new JSDOM(opts.html || HTML, { runScripts: 'outside-only', pretendToBeVisual: true, url: opts.url || 'https://imeru.github.io/teum/' });
  const { window } = dom;
  if (opts.beforeBoot) opts.beforeBoot(window);
  if(opts.ipad) Object.defineProperties(window.navigator,{
    userAgent:{value:'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/605.1.15 Safari/605.1.15'},
    maxTouchPoints:{value:5}
  });
  global.window = window; global.document = window.document; global.localStorage = window.localStorage;
  const fired = [];
  if (opts.notify) {
    class FakeNotification { constructor(t, o) { fired.push({ title: t, ...(o || {}) }); } static permission = 'granted'; static requestPermission() { return Promise.resolve('granted'); } }
    window.Notification = FakeNotification;
    const reg = { showNotification: (t, o) => { fired.push({ title: t, ...(o || {}) }); return Promise.resolve(); } };
    Object.defineProperty(window.navigator, 'serviceWorker', { value: { register: () => Promise.resolve(reg), ready: Promise.resolve(reg) }, configurable: true });
  }
  window.alert = () => {};
  if (state) window.localStorage.setItem('flowdo.state.v1', JSON.stringify(state));
  if (opts.planview) window.localStorage.setItem('flowdo.planview', opts.planview);
  if (opts.lastview) window.localStorage.setItem('flowdo.lastview', opts.lastview);
  for(const [key,value] of Object.entries(opts.penSettings||{})) window.localStorage.setItem('flowdo.diary.'+key,value);
  if (!opts.firstRun) window.localStorage.setItem('flowdo.guideSeen', '1'); // 기본은 가이드 본 상태
  if (opts.lastAuth) window.localStorage.setItem('flowdo.lastAuth', JSON.stringify(opts.lastAuth)); // 오프라인 그레이스용 이전 로그인 기록
  if (opts.supabase) window.supabase = opts.supabase; // Supabase 스텁 — 세션 확인 경로(만료·거부·무응답) 검증용
  let err = null;
  window.addEventListener('error', e => { err = e.error || e.message; });
  try {
    if(opts.quill){
      // jsdom에는 레이아웃이 없다. 선택과 스크롤의 기하 API만 고정하고 실제 Quill 번들을 평가한다.
      window.Range.prototype.getBoundingClientRect = () => new window.DOMRect(0,0,0,0);
      window.Range.prototype.getClientRects = () => [];
      window.eval(QUILL);
    }
    window.eval(JS);
  } catch (e) { err = e; }
  const $ = s => window.document.querySelector(s);
  const $$ = s => [...window.document.querySelectorAll(s)];
  return { window, $, $$, fired, getErr: () => err };
}

const baseState = (over = {}) => Object.assign({
  tasks: [], projects: [], sessions: [],
  settings: { focus: 25, short: 5, long: 15, longEvery: 4 },
  top3: {}, events: [], holidays: [], updatedAt: 1
}, over);

const results = [];
let curSection = '';
function section(n) { curSection = n; }
function ck(name, cond) { results.push([curSection, name, !!cond]); }
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ───────────────────────── 1) 뷰 렌더 + 일/주/월 캘린더 ─────────────────────────
{
  section('뷰·캘린더');
  const { $, $$, getErr } = boot(baseState({
    tasks: [
      { id: 'a', title: '주간 블록 작업', status: 'next', priority: 1, due: todayDS, block: { date: todayDS, start: 9 * 60, duration: 60 }, tags: [], createdAt: 1, updatedAt: 1 },
      { id: 'b', title: '오늘 마감 할일', status: 'next', priority: 2, due: todayDS, tags: [], createdAt: 1, updatedAt: 1 },
    ],
    events: [{ id: 'e1', title: '정기회의', start: 14 * 60, duration: 60, color: '#0d9488', freq: 'weekly', interval: 1, days: [today.getDay()], startDate: todayDS, endMode: 'never' }],
  }), { planview: 'day' });
  ck('런타임 에러 없음', !getErr());
  $('.nav[data-view="plan"]').click();
  ck('일/주/월 토글 3개', $$('.seg button').length === 3);
  ck('일간 그리드 존재', $('#calGrid'));
  $$('.seg button').find(b => b.dataset.v === 'week').click();
  ck('주간 7열', $$('.wk-col').length === 7);
  ck('주간 블록 카드', $$('.wk-blk .n').some(n => n.textContent.includes('주간 블록')));
  ck('주간 정기일정', $$('.wk-ev .n').some(n => n.textContent.includes('정기회의')));
  $$('.seg button').find(b => b.dataset.v === 'month').click();
  ck('월간 6주 행', $$('.mo-week').length === 6);
  ck('월간 보기 저장됨', $('html') && localStorage.getItem('flowdo.planview') === 'month');
}

// ───────────────────────── 2) 새벽 접기 + 주간 블록 리사이즈 ─────────────────────────
{
  section('시간접기·리사이즈');
  const { $, $$, getErr } = boot(baseState({
    tasks: [{ id: 'a', title: '새벽작업', status: 'next', priority: 1, due: todayDS, block: { date: todayDS, start: 3 * 60, duration: 60 }, tags: [], createdAt: 1, updatedAt: 1 }]
  }), { planview: 'day' });
  $('.nav[data-view="plan"]').click();
  const labels = () => $$('.cal-hour-label').map(e => e.textContent);
  ck('런타임 에러 없음', !getErr());
  ck('일간 기본 08:00 시작', labels()[0] === '08:00');
  ck('새벽 토글 존재', $('.early-toggle'));
  $('.early-toggle').click();
  ck('펼치면 00:00', labels()[0] === '00:00');
  ck('펼치면 그리드 1440px', $('#calGrid').style.height === '1440px');
  $$('.seg button').find(b => b.dataset.v === 'week').click();
  ck('주간 블록 리사이즈 핸들', $$('.wk-blk').some(b => b.querySelector('.block-resize')));
}

// ───────────────────────── 3) 일정: 종일/기간 연속 배너 + 지난 일정 숨김 ─────────────────────────
{
  section('일정·배너·지난숨김');
  const wkStart = todayDS, wkEnd = plusDays(2), past0 = plusDays(-10), past1 = plusDays(-8);
  const { $, $$, getErr } = boot(baseState({
    events: [
      { id: 'span', title: '워크숍', freq: 'once', allDay: true, startDate: wkStart, endDate: wkEnd, color: '#e5484d' },
      { id: 'one', title: '생일', freq: 'once', allDay: true, startDate: todayDS, endDate: todayDS, color: '#0091ff' },
      { id: 'old', title: '지난행사', freq: 'once', allDay: true, startDate: past0, endDate: past1, color: '#9333ea' },
    ]
  }), { planview: 'week' });
  $('.nav[data-view="plan"]').click();
  ck('런타임 에러 없음', !getErr());
  ck('주간 배너 ≥2', $$('.wk-ad-banners .ev-banner').length >= 2);
  ck('워크숍 단일 spanning 배너', $$('.wk-ad-banners .ev-banner').filter(b => b.textContent.includes('워크숍')).length === 1);
  $$('.seg button').find(b => b.dataset.v === 'month').click();
  ck('월간 배너 워크숍', $$('.mo-banners .ev-banner').some(b => b.textContent.includes('워크숍')));
  const rows = () => $$('#eventList .event-row').map(r => r.textContent);
  ck('목록: 지난행사 기본 숨김', !rows().some(x => x.includes('지난행사')));
  ck('목록: 진행 일정 표시', rows().some(x => x.includes('워크숍') || x.includes('생일')));
  const toggle = $$('#eventList button').find(b => b.textContent.includes('지난 일정'));
  ck('지난 일정 토글 존재', toggle);
  toggle && toggle.click();
  ck('토글 후 지난행사 표시', rows().some(x => x.includes('지난행사')));
  ck('일정 유형에 일반 옵션', [...$('#ev-freq').options].some(o => o.textContent.includes('일반')));
}

// ───────────────────────── 4) 체크리스트(세부 항목) + 진행 배지 ─────────────────────────
{
  section('체크리스트');
  const { $, $$, getErr } = boot(baseState({
    tasks: [
      { id: 'a', title: 'B45 모델링', status: 'next', priority: 4, due: todayDS, tags: [], createdAt: 1, updatedAt: 1, subtasks: [{ id: 's1', title: '레퍼런스', done: true }, { id: 's2', title: '벽체', done: true }, { id: 's3', title: '창호', done: false }] },
      { id: 'b', title: '서브없음', status: 'next', priority: 4, due: todayDS, tags: [], createdAt: 1, updatedAt: 1 },
    ]
  }));
  $('.nav[data-view="today"]').click();
  ck('런타임 에러 없음', !getErr());
  const aRow = $$('.task-title').find(x => x.textContent.includes('B45'));
  ck('배지 2/3 표시', aRow && aRow.querySelector('.sub-badge') && aRow.querySelector('.sub-badge').textContent.includes('2/3'));
  ck('세부없으면 배지 없음', $$('.task-title').find(x => x.textContent.includes('서브없음')) && !$$('.task-title').find(x => x.textContent.includes('서브없음')).querySelector('.sub-badge'));
  $$('.task').find(n => n.textContent.includes('B45')).querySelector('[data-act="edit"]').click();
  ck('편집 모달 3행', $$('#f-checklist .cl-row').length === 3);
  ck('모달 카운트 2/3', $('#f-checklist-count').textContent === '2/3');
  $('#f-add-sub').click();
  ck('항목 추가 → 4행', $$('#f-checklist .cl-row').length === 4);
  {
    const w = $('#f-checklist').ownerDocument.defaultView;
    const key = (o) => $$('#f-checklist .cl-input')[0].dispatchEvent(new w.KeyboardEvent('keydown', Object.assign({ key: 'Enter', bubbles: true }, o)));
    key({ isComposing: true });
    key({ keyCode: 229 });
    ck('한글 조합 중 Enter → 행 추가 안 함', $$('#f-checklist .cl-row').length === 4);
    key({});
    ck('조합 끝난 Enter → 행 추가', $$('#f-checklist .cl-row').length === 5);
  }
  $('#taskSaveBtn').click();
  const ta = JSON.parse(localStorage.getItem('flowdo.state.v1')).tasks.find(x => x.id === 'a');
  ck('빈 항목 저장 제외(3개 유지)', ta.subtasks.length === 3);
}

// ───────────────────────── 5) '지금 이 틈' 추천 점수 ─────────────────────────
{
  section('추천 점수');
  const { $, $$, getErr } = boot(baseState({
    tasks: [
      { id: 'big', title: '큰일55분', status: 'next', priority: 3, estimate: 55, due: plusDays(10), tags: [], createdAt: 1, updatedAt: 1 },
      { id: 'small', title: '작은일5분', status: 'next', priority: 3, estimate: 5, due: plusDays(10), tags: [], createdAt: 2, updatedAt: 1 },
      { id: 'over', title: '지난마감', status: 'next', priority: 4, estimate: 10, due: plusDays(-2), tags: [], createdAt: 5, updatedAt: 1 },
      { id: 'huge', title: '안맞는2시간', status: 'next', priority: 1, estimate: 120, due: todayDS, tags: [], createdAt: 6, updatedAt: 1 },
      { id: 'sd', title: '언젠가', status: 'someday', priority: 1, estimate: 5, tags: [], createdAt: 7, updatedAt: 1 },
      { id: 'ib', title: '수집함추천', status: 'inbox', priority: 1, estimate: 5, due: plusDays(-1), tags: [], createdAt: 8, updatedAt: 1 },
    ]
  }));
  $('.nav[data-view="suggest"]').click();
  ck('런타임 에러 없음', !getErr());
  let titles = $$('.sg-title').map(x => x.textContent);
  ck('15분: 소요>틈/언젠가 제외', !titles.includes('큰일55분') && !titles.includes('안맞는2시간') && !titles.includes('언젠가'));
  ck('15분: Inbox 제외(다음 할일만)', !titles.includes('수집함추천'));
  ck('15분: 지난마감 1위', $$('.sg-card')[0].textContent.includes('지난마감'));
  ck('추천 이유 칩 노출', $('.chip.why'));
  $$('#gapChips button').find(b => b.textContent === '60분').click();
  titles = $$('.sg-title').map(x => x.textContent);
  ck('60분: 큰일55분 포함', titles.includes('큰일55분'));
  ck('60분: 큰일(fit↑)이 작은일보다 상위', titles.indexOf('큰일55분') >= 0 && titles.indexOf('큰일55분') < titles.indexOf('작은일5분'));
}

// ───────────────────────── 6) 알림(포그라운드) ─────────────────────────
{
  section('알림');
  const nm = today.getHours() * 60 + today.getMinutes();
  const { $, fired, getErr } = boot(baseState({
    tasks: [
      { id: 'a', title: '블록작업', status: 'next', priority: 3, block: { date: todayDS, start: nm, duration: 30 }, tags: [], createdAt: 1, updatedAt: 1 },
      { id: 'b', title: '먼블록', status: 'next', priority: 3, block: { date: todayDS, start: (nm + 120) % 1440, duration: 30 }, tags: [], createdAt: 2, updatedAt: 1 },
      { id: 'c', title: '완료블록', status: 'done', completedAt: 1, block: { date: todayDS, start: nm, duration: 30 }, tags: [], createdAt: 3, updatedAt: 1 },
    ],
    settings: { focus: 25, short: 5, long: 15, longEvery: 4, notify: true, notifyLead: 0 },
  }), { notify: true });
  await sleep(40);
  ck('런타임 에러 없음', !getErr());
  ck('현재 블록 알림 발송', fired.some(f => f.title.includes('블록작업')));
  ck('먼 블록 미발송', !fired.some(f => f.title.includes('먼블록')));
  ck('완료 블록 미발송', !fired.some(f => f.title.includes('완료블록')));
}

// ───────────────────────── 7) PWA 설치 버튼 ─────────────────────────
{
  section('PWA 설치');
  const { window, $, getErr } = boot(baseState());
  $('.nav[data-view="settings"]').click();
  ck('런타임 에러 없음', !getErr());
  ck('설치 영역 존재', $('#install-area'));
  ck('프롬프트 없으면 안내 버튼', $('#install-area button') && $('#install-area button').textContent.includes('설치 방법'));
  let prompted = false;
  const ev = new window.Event('beforeinstallprompt');
  ev.prompt = () => { prompted = true; }; ev.userChoice = Promise.resolve({ outcome: 'accepted' });
  window.dispatchEvent(ev);
  ck('프롬프트 캡처 후 설치 버튼', $('#install-area button') && $('#install-area button').textContent.includes('앱 설치'));
  $('#install-area button').click();
  await sleep(10);
  ck('설치 버튼이 prompt() 호출', prompted);
}

// ───────────────────────── 8) 가져오기 시 migrate 적용 ─────────────────────────
{
  section('import migrate');
  const { window, $, getErr } = boot(baseState());
  $('.nav[data-view="settings"]').click();
  const old = { tasks: [{ id: 'x', title: '옛할일', status: 'next', priority: 2, due: '2026-01-01' }], projects: [], sessions: [], settings: { focus: 25, short: 5, long: 15, longEvery: 4 }, top3: {}, updatedAt: 5 };
  const file = new window.File([JSON.stringify(old)], 'old.json', { type: 'application/json' });
  const input = $('#impFile');
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  input.dispatchEvent(new window.Event('change'));
  await sleep(40);
  ck('런타임 에러 없음', !getErr());
  const st = JSON.parse(localStorage.getItem('flowdo.state.v1'));
  ck('subtasks 보강', Array.isArray(st.tasks[0].subtasks));
  ck('events 보강', Array.isArray(st.events));
  ck('memos 보강', Array.isArray(st.memos));
  ck('settings.notify 보강', st.settings.notify === false);
  ck('데이터 반영', st.tasks[0].title === '옛할일');
}

// ───────────────────────── 9) 주간 리뷰 ─────────────────────────
{
  section('주간 리뷰');
  const noonTs = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 12, 0, 0).getTime();
  const { window, $, $$, getErr } = boot(baseState({
    projects: [{ id: 'p1', name: '논문', color: '#16a34a' }],
    tasks: [
      { id: 'd1', title: '주간완료A', status: 'done', completedAt: noonTs, projectId: 'p1', priority: 2, tags: [], createdAt: 1, updatedAt: 1 },
      { id: 'd2', title: '주간완료B', status: 'done', completedAt: noonTs, priority: 3, tags: [], createdAt: 1, updatedAt: 1 },
      { id: 'lo', title: '남은일', status: 'next', due: todayDS, priority: 2, tags: [], createdAt: 1, updatedAt: 1 },
    ],
    sessions: [{ id: 's1', taskId: 'd1', date: todayDS, duration: 25, at: noonTs }],
  }));
  $('.nav[data-view="weekreview"]').click();
  ck('런타임 에러 없음', !getErr());
  ck('주간 리뷰 렌더', $('.review') && $('#viewTitle').textContent === '주간 리뷰');
  ck('완료 수 통계 2', $$('.rv-stat .n')[0].textContent === '2');
  ck('요일 막대 7개', $$('.wr-bar').length === 7);
  ck('오늘 막대에 완료 수 표시', $$('.wr-bar.today .wr-bar-n')[0] && $$('.wr-bar.today .wr-bar-n')[0].textContent === '2');
  ck('프로젝트별: 논문 표시', $('#wrProj').textContent.includes('논문'));
  ck('남은 일: 남은일 표시', $('#wrLeft').textContent.includes('남은일'));
  // 회고 메모 저장
  const ta = $('#wrNote'); ta.value = '이번 주 좋았다'; ta.dispatchEvent(new window.Event('change'));
  const wn = JSON.parse(localStorage.getItem('flowdo.state.v1')).weekNotes;
  ck('회고 메모 저장됨', Object.values(wn).some(v => v === '이번 주 좋았다'));
  // 다음 주로 이월
  $$('#wrLeft button').find(b => b.textContent.includes('다음 주로')).click();
  const lo = JSON.parse(localStorage.getItem('flowdo.state.v1')).tasks.find(t => t.id === 'lo');
  ck('이월 후 마감일이 다음 주 이후', lo.due > todayDS);
}

// ───────────────────────── 10) 홈(기본 진입) — 마지막 본 화면 기억 ─────────────────────────
{
  section('홈/마지막화면');
  // 첫 실행(저장된 화면 없음) → 오늘
  const a = boot(baseState());
  ck('첫 실행 홈=오늘', a.$('#viewTitle').textContent === '오늘 할 일');
  // 마지막 본 화면이 타임박스면 그걸로 복원
  const b = boot(baseState(), { lastview: 'plan' });
  ck('마지막=타임박스면 복원', b.$('#viewTitle').textContent === '타임박스');
  // 화면 이동 시 lastview 저장 (필터 뷰 제외)
  a.$('.nav[data-view="weekreview"]').click();
  ck('이동 시 lastview 저장', a.window.localStorage.getItem('flowdo.lastview') === 'weekreview');
}

// ───────────────────────── 11) 빈 태그 섹션 숨김 ─────────────────────────
{
  section('태그 섹션');
  const noTags = boot(baseState({ tasks: [{ id: 'a', title: '태그없음', status: 'next', priority: 4, tags: [], createdAt: 1, updatedAt: 1 }] }));
  ck('태그 0개면 섹션 숨김', noTags.$('#tagSection').style.display === 'none');
  const withTags = boot(baseState({ tasks: [{ id: 'a', title: '태그있음', status: 'next', priority: 4, tags: ['@연구'], createdAt: 1, updatedAt: 1 }] }));
  ck('태그 있으면 섹션 표시', withTags.$('#tagSection').style.display !== 'none');
  ck('태그 버튼 렌더', withTags.$$('#tagNav .nav').some(b => b.textContent.includes('@연구')));
}

// ───────────────────────── 12) GTD 보드 (칸반) ─────────────────────────
{
  section('GTD 보드');
  const { window, $, $$, getErr } = boot(baseState({
    tasks: [
      { id: 'i1', title: '수집함일', status: 'inbox', priority: 4, tags: [], createdAt: 1, updatedAt: 1 },
      { id: 'n1', title: '다음행동일', status: 'next', priority: 2, due: todayDS, tags: [], createdAt: 2, updatedAt: 1 },
      { id: 'w1', title: '대기일', status: 'waiting', priority: 3, due: plusDays(2), tags: [], createdAt: 3, updatedAt: 1 },
      { id: 's1', title: '언젠가일', status: 'someday', priority: 4, tags: [], createdAt: 4, updatedAt: 1 },
      { id: 'dn', title: '완료일', status: 'done', completedAt: 1, priority: 4, tags: [], createdAt: 5, updatedAt: 1 },
    ]
  }), { lastview: 'gtdboard' });
  ck('런타임 에러 없음', !getErr());
  ck('GTD 보드 진입(lastview)', $('#viewTitle').textContent === 'GTD 보드');
  ck('4개 열', $$('.gtdb-col').length === 4);
  const cols = $$('.gtdb-col');
  ck('Inbox 열에 수집함일', cols[0].textContent.includes('수집함일'));
  ck('다음행동 열에 다음행동일', cols[1].textContent.includes('다음행동일'));
  ck('완료는 보드에 없음', !$('.gtdb').textContent.includes('완료일'));
  // 원탭 '오늘 할 일로'는 다음 할일 열로 이동하고, 같은 버튼을 다시 누르면 원래 열과 마감일을 복원한다.
  const waitingCard=[...$$('.gtdb-card')].find(c=>c.textContent.includes('대기일'));
  const beforeDue=plusDays(2);
  waitingCard.querySelector('.gc-today').click();
  let stored=JSON.parse(localStorage.getItem('flowdo.state.v1')).tasks.find(t=>t.id==='w1');
  ck('오늘 클릭 → due 오늘', stored.due===todayDS);
  ck('오늘 클릭 → next 승격', stored.status==='next');
  ck('오늘 클릭 → 이전 값 보존', stored._todayPrev && stored._todayPrev.due===beforeDue && stored._todayPrev.status==='waiting' && stored._todayPrev.setOn===todayDS);
  const movedCard=[...$$('.gtdb-card')].find(c=>c.textContent.includes('대기일'));
  const undoBtn=movedCard.querySelector('.gc-today');
  ck('이동 후 같은 자리에 취소 버튼', undoBtn && undoBtn.getAttribute('aria-label')==='오늘 할 일 취소' && undoBtn.getAttribute('aria-pressed')==='true');
  undoBtn.click();
  stored=JSON.parse(localStorage.getItem('flowdo.state.v1')).tasks.find(t=>t.id==='w1');
  ck('다시 클릭 → 원래 마감일 복원', stored.due===beforeDue);
  ck('다시 클릭 → 원래 GTD 열 복원', stored.status==='waiting');
  ck('복원 후 임시 값 제거', !stored._todayPrev);
  const restoredCard=[...$$('.gtdb-card')].find(c=>c.textContent.includes('대기일'));
  ck('복원 후 버튼은 오늘 할 일로', restoredCard.querySelector('.gc-today').getAttribute('aria-label')==='오늘 할 일로');
  ck('기존부터 오늘인 일에는 취소 버튼 없음', ![...$$('.gtdb-card')].find(c=>c.textContent.includes('다음행동일')).querySelector('.gc-today'));
  // 빠른 추가 (Inbox 열)
  const inp = cols[0].querySelector('.gtdb-add input'); inp.value = '새수집';
  inp.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  ck('열 빠른추가 → inbox 생성', JSON.parse(localStorage.getItem('flowdo.state.v1')).tasks.some(t => t.title === '새수집' && t.status === 'inbox'));
  // 드래그 드롭으로 상태 변경: 수집함일(i1)을 '다음 행동' 열로
  const dt = { getData: () => 'i1', setData: () => {} };
  const drop = new window.Event('drop', { bubbles: true }); drop.preventDefault = () => {}; drop.dataTransfer = dt;
  $$('.gtdb-col')[1].dispatchEvent(drop);
  ck('드롭 → 상태 next로 변경', JSON.parse(localStorage.getItem('flowdo.state.v1')).tasks.find(t => t.id === 'i1').status === 'next');
  // 사이드바: GTD 보드 단일 메뉴, 개별 메뉴 제거
  ck('사이드바 GTD 보드 메뉴 존재', !!$('.nav[data-view="gtdboard"]'));
  ck('개별 inbox 메뉴 제거됨', !$('.nav[data-view="inbox"]'));
  ck('완료 메뉴 유지', !!$('.nav[data-view="done"]'));
}

// ───────────────────────── 13) 사용 가이드 ─────────────────────────
{
  section('사용 가이드');
  // 첫 실행이면 가이드 자동 표시
  const first = boot(baseState(), { firstRun: true });
  ck('런타임 에러 없음', !first.getErr());
  ck('첫 실행 → 가이드 자동 표시', first.$('#viewTitle').textContent === '사용 가이드');
  ck('가이드 본 표시 저장', first.window.localStorage.getItem('flowdo.guideSeen') === '1');
  // 사이드바에 가이드 메뉴
  ck('사이드바 가이드 메뉴', !!first.$('.nav[data-view="guide"]'));
  ck('워크플로 8단계 렌더', first.$$('.guide-step').length === 8);
  ck('바로가기 버튼 존재', first.$$('.guide-step .btn').length >= 1);
  // 두 번째 실행(guideSeen 있음)은 가이드 자동 표시 안 함 → 오늘
  const second = boot(baseState());
  ck('두 번째 실행은 오늘', second.$('#viewTitle').textContent === '오늘 할 일');
  // 가이드는 lastview로 저장되지 않음(전환해도 reload 시 작업화면 복귀)
  second.$('.nav[data-view="guide"]').click();
  ck('가이드는 lastview 미저장', second.window.localStorage.getItem('flowdo.lastview') !== 'guide');
}

// ───────────────────────── 14) 타임박스 풀 = 다음 할일만 ─────────────────────────
{
  section('타임박스 풀');
  const { window, $, $$, getErr } = boot(baseState({
    tasks: [
      { id: 'nx', title: '다음할일카드', status: 'next', priority: 3, tags: [], createdAt: 1, updatedAt: 1 },
      { id: 'ib', title: '수집함카드', status: 'inbox', priority: 3, tags: [], createdAt: 2, updatedAt: 1 },
      { id: 'wt', title: '대기카드', status: 'waiting', priority: 3, tags: [], createdAt: 3, updatedAt: 1 },
    ]
  }), { planview: 'day' });
  $('.nav[data-view="plan"]').click();
  const poolText = () => $('#pool').textContent;
  ck('런타임 에러 없음', !getErr());
  ck('풀에 다음할일 노출', poolText().includes('다음할일카드'));
  ck('풀에 Inbox 미노출', !poolText().includes('수집함카드'));
  ck('풀에 대기 미노출', !poolText().includes('대기카드'));
  // 타임박스 빠른추가 → next 상태로 생성
  const pq = $('#poolQuick'); pq.value = '타임박스추가';
  pq.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  const t = JSON.parse(localStorage.getItem('flowdo.state.v1')).tasks.find(x => x.title === '타임박스추가');
  ck('타임박스 추가 → 다음할일(next)', t && t.status === 'next');
}

// ───────────────────────── 15) 완료 뷰엔 빠른 추가 없음 ─────────────────────────
{
  section('완료 뷰');
  const { $, getErr } = boot(baseState({
    tasks: [
      { id: 'd', title: '완료된일', status: 'done', completedAt: 1, priority: 4, tags: [], createdAt: 1, updatedAt: 1 },
      { id: 'n', title: '다음일', status: 'next', priority: 4, tags: [], createdAt: 2, updatedAt: 1 },
    ]
  }));
  $('.nav[data-view="done"]').click();
  ck('런타임 에러 없음', !getErr());
  ck('완료 뷰에 빠른추가 없음', !$('#quickInput'));
  // 다른 목록 뷰엔 빠른추가 있음
  $('.nav[data-view="today"]').click();
  ck('오늘 뷰엔 빠른추가 있음', !!$('#quickInput'));
}

// ───────────────────────── 14) 휴무일 / 공휴일 자동 처리 ─────────────────────────
{
  section('휴무일/공휴일');
  // 국경일은 자동(KR_HOLIDAY_NAMES) → 칩 숨김. 사용자 추가 휴무일만 표시.
  const { $, $$, window, getErr } = boot(baseState({ holidays: ['2026-08-15', '2026-07-20'] }));
  $('.nav[data-view="settings"]').click();
  ck('런타임 에러 없음', !getErr());
  ck('한국 공휴일 일괄추가 버튼 제거됨', !$('#hol-kr'));
  const chips = $$('#hol-list .chip').map(c => c.textContent);
  ck('국경일(08-15)은 칩에서 숨김(자동 처리)', !chips.some(t => t.includes('2026-08-15')));
  ck('사용자 휴무일(07-20)은 칩 표시', chips.some(t => t.includes('2026-07-20')));
  // 휴무일 직접 추가
  $('#hol-date').value = '2026-11-11';
  $('#hol-add').click();
  const hs = JSON.parse(window.localStorage.getItem('flowdo.state.v1')).holidays;
  ck('휴무일 추가 저장', hs.includes('2026-11-11'));
  ck('추가 후 칩 표시', $$('#hol-list .chip').some(c => c.textContent.includes('2026-11-11')));
}

// ───────────────────────── 15) 동기화 병합 (mergeStates) ─────────────────────────
{
  section('동기화 병합');
  const { window: w, getErr } = boot(baseState());
  const M = w.mergeStates;
  ck('런타임 에러 없음', !getErr());
  ck('mergeStates 전역 노출', typeof M === 'function');
  let m = M({ tasks: [{ id: 'L', title: '로컬', updatedAt: 5 }], updatedAt: 10 },
            { tasks: [{ id: 'R', title: '원격', updatedAt: 5 }], updatedAt: 20 });
  ck('양쪽 고유 태스크 보존', m.tasks.some(t => t.id === 'L') && m.tasks.some(t => t.id === 'R'));
  m = M({ tasks: [{ id: 'X', title: '로컬최신', updatedAt: 100 }], updatedAt: 100 },
        { tasks: [{ id: 'X', title: '원격구', updatedAt: 50 }], updatedAt: 200 });
  ck('충돌 시 updatedAt 최신 우선', m.tasks.find(t => t.id === 'X').title === '로컬최신');
  m = M({ tasks: [], deletions: { D: 100 }, updatedAt: 100 },
        { tasks: [{ id: 'D', updatedAt: 50 }], updatedAt: 200 });
  ck('tombstone로 삭제 보존', !m.tasks.some(t => t.id === 'D'));
  m = M({ tasks: [], deletions: { D: 100 }, updatedAt: 100 },
        { tasks: [{ id: 'D', title: '삭제후편집', updatedAt: 150 }], updatedAt: 200 });
  ck('삭제보다 최신 편집은 유지(부활)', m.tasks.some(t => t.id === 'D'));
  m = M({ sessions: [{ id: 's1' }], updatedAt: 10 }, { sessions: [{ id: 's2' }], updatedAt: 20 });
  ck('sessions 합집합', m.sessions.length === 2);
  m = M({ projects: [{ id: 'p1' }], updatedAt: 10 }, { projects: [{ id: 'p2' }], updatedAt: 20 });
  ck('projects 합집합', m.projects.length === 2);
  m = M({ settings: { focus: 99 }, updatedAt: 10 }, { settings: { focus: 25 }, updatedAt: 20 });
  ck('settings는 최신(원격) 채택', m.settings.focus === 25);
  ck('deletions 합집합 유지', M({ deletions: { a: 1 }, updatedAt: 1 }, { deletions: { b: 2 }, updatedAt: 2 }).deletions.a === 1);
}

// ───────────────────────── 16) 요일·공휴일 색상 + 이름 (월간) ─────────────────────────
{
  section('요일·공휴일 색상');
  // 2026년이면 공휴일 테이블이 있어 이름 표시 검증 가능
  const { $, $$, getErr } = boot(baseState({ holidays: ['2026-09-25'] }), { planview: 'month', lastview: 'plan' });
  $('.nav[data-view="plan"]').click();
  // planDate를 2026-09로 이동해야 추석이 보임 → 미니달력 대신 9월로 nav (월간 기준 현재월). today가 6월이므로 9월로 3번 다음
  $$('.seg button').find(b => b.dataset.v === 'month').click();
  ck('런타임 에러 없음', !getErr());
  // 일요일 dow 헤더는 sun 색 클래스
  ck('월간 일요일 헤더 sun', $$('.mo-dn')[0].classList.contains('sun'));
  ck('월간 토요일 헤더 sat', $$('.mo-dn')[6].classList.contains('sat'));
  // 토요일 셀은 d-sat, 일요일/공휴일 셀은 d-sun
  const satCells = $$('.mo-cell.d-sat'), sunCells = $$('.mo-cell.d-sun');
  ck('토요일 셀 d-sat 존재', satCells.length >= 4);
  ck('일/공휴일 셀 d-sun 존재', sunCells.length >= 4);
  // 실행 시점의 달과 무관하게 결정적으로: 목표 연·월까지 계산해서 이동 (하드코딩 클릭 수 금지 — 월 바뀌면 flaky)
  let curY = today.getFullYear(), curM = today.getMonth() + 1; // 월간 뷰는 현재 월에서 시작
  const gotoMonth = (y, m) => {
    let diff = (y - curY) * 12 + (m - curM);
    while (diff > 0) { $('#cal-next').click(); diff--; }
    while (diff < 0) { $('#cal-prev').click(); diff++; }
    curY = y; curM = m;
  };
  // 2026-09 추석 이름 표시 (KR_HOLIDAY_NAMES 테이블 기준)
  gotoMonth(2026, 9);
  const hasChuseok = $$('.mo-hol').some(e => e.textContent.includes('추석'));
  ck('월간에 공휴일 이름(추석) 표시', hasChuseok);
  // 대체공휴일도 날짜 글씨 빨강(d-sun) — state.holidays에 없어도 테이블 기준 (2026-03)
  gotoMonth(2026, 3);
  const subCell = $$('.mo-cell').find(c => { const h = c.querySelector('.mo-hol'); return h && h.textContent.includes('대체공휴일'); });
  ck('대체공휴일 셀 존재', !!subCell);
  ck('대체공휴일 날짜 빨강(d-sun)', subCell && subCell.classList.contains('d-sun'));
  // 다년: 내년 1월 → 신정(매년 고정 양력 폴백)이 자동 표시·빨강
  gotoMonth(today.getFullYear() + 1, 1);
  const ny = $$('.mo-cell').find(c => { const h = c.querySelector('.mo-hol'); return h && h.textContent.includes('신정'); });
  ck('내년 신정 자동 표시', !!ny);
  ck('내년 신정 날짜 빨강(d-sun)', ny && ny.classList.contains('d-sun'));
}

// ───────────────────────── 17) 개인정보 동의 / 처리방침 ─────────────────────────
{
  section('개인정보 동의');
  const { $, getErr } = boot(baseState());
  ck('런타임 에러 없음', !getErr());
  // 로그인 게이트에 동의 체크박스 + 처리방침 링크
  ck('동의 체크박스 존재', !!$('#gate-consent'));
  ck('게이트에 처리방침 링크', !![...document.querySelectorAll('.auth-login a')].find(a => a.getAttribute('href') === 'privacy.html'));
  // 기본은 미동의 → 로그인 버튼 비활성화
  ck('미동의 시 로그인 버튼 disabled', $('#gate-google').disabled === true);
  // 체크하면 활성화
  $('#gate-consent').checked = true; $('#gate-consent').dispatchEvent(new window.Event('change'));
  ck('동의 시 로그인 버튼 활성화', $('#gate-google').disabled === false);
  // privacy.html 파일 존재 + 필수 항목 포함
  const priv = fs.readFileSync(path.join(ROOT, 'privacy.html'), 'utf8');
  ck('privacy.html 존재', priv.length > 0);
  ck('처리방침 필수 항목 포함', ['처리 목적', '보유', '위탁', '보호책임자', '권리'].every(k => priv.includes(k)));
  // 동의 모달이 마크업에 존재(기존 세션 대비)
  ck('기존 세션 동의 모달 존재', !!$('#consentOverlay'));
}

// ───────────────────────── 18) 접근성(a11y) ─────────────────────────
{
  section('접근성');
  const { $, $$, getErr } = boot(baseState({
    tasks: [{ id: 'a', title: '마감있음', status: 'next', priority: 2, due: todayDS, tags: [], createdAt: 1, updatedAt: 1 }]
  }));
  ck('런타임 에러 없음', !getErr());
  // 아이콘 전용 메뉴 버튼에 접근명(aria-label)
  ck('메뉴 버튼 aria-label', !!$('#menuBtn') && !!$('#menuBtn').getAttribute('aria-label'));
  // 모달 dialog 역할
  ck('할일 모달 role=dialog', $('#taskOverlay').getAttribute('role') === 'dialog');
  ck('할일 모달 aria-modal', $('#taskOverlay').getAttribute('aria-modal') === 'true');
  ck('일정 모달 aria-labelledby', $('#eventOverlay').getAttribute('aria-labelledby') === 'eventModalTitle');
  ck('동의 모달 role=dialog', $('#consentOverlay').getAttribute('role') === 'dialog');
  // 장식 아이콘은 aria-hidden (오늘 뷰의 마감 칩 cic)
  $('.nav[data-view="today"]').click();
  ck('장식 칩 아이콘 aria-hidden', $$('.chip svg[aria-hidden="true"]').length >= 1);
}

// ───────────────────────── 19) 순수 로직 유닛 (DOM 비의존, 견고) ─────────────────────────
{
  section('순수 로직 유닛');
  const w = boot(baseState()).window;
  // 날짜/시간 헬퍼
  ck('pad', w.pad(3) === '03');
  ck('minToHHMM', w.minToHHMM(90) === '01:30');
  ck('hhmmToMin 왕복', w.hhmmToMin(w.minToHHMM(615)) === 615);
  ck('addDaysDS 월경계', w.addDaysDS('2026-06-28', 3) === '2026-07-01');
  ck('startOfWeekDS(일요일)', w.startOfWeekDS('2026-06-28') === '2026-06-28');
  ck('isOverdue 과거=true', w.isOverdue('2020-01-01') === true);
  ck('isOverdue 오늘=false', w.isOverdue(w.todayStr()) === false);
  ck('fmtDue 오늘', w.fmtDue(w.todayStr()) === '오늘');
  ck('isDone', w.isDone({ status: 'done' }) === true && w.isDone({ status: 'next' }) === false);
  // 월 n번째 요일 / 월간 발생일
  const fs1 = w.nthWeekday(2026, 2, 0, 1); // 2026 3월 첫 일요일 = 3/1(일)
  ck('nthWeekday 첫 일요일=3/1', fs1 && fs1.getDate() === 1 && fs1.getDay() === 0);
  const mo = w.monthlyOccDate({ monthMode: 'date', startDate: '2026-01-15' }, 2026, 5); // 6월
  ck('monthlyOccDate 매월 15일', mo && mo.getDate() === 15 && mo.getMonth() === 5);
  // 추천 점수
  ck('prioScore P1=1', w.prioScore({ priority: 1 }) === 1);
  ck('fitScore 비율', w.fitScore({ estimate: 30 }, 60) === 0.5);
  ck('fitScore 미입력=0.45', w.fitScore({}, 60) === 0.45);
  ck('daysUntil null', w.daysUntil(null) === null);
  ck('suggestScore 지난마감 사유', w.suggestScore({ priority: 4, due: '2020-01-01' }, 30).reason === '지난 마감');
  // 일정 설명
  ck('describeEvent 주간', /매주/.test(w.describeEvent({ freq: 'weekly', interval: 1, days: [1, 3], start: 540, duration: 60 })));
  ck('describeEvent 매월 날짜', /매월/.test(w.describeEvent({ freq: 'monthly', monthMode: 'date', startDate: '2026-06-10', interval: 1, start: 600, duration: 30 })));
  ck('describeEvent 종일', /종일/.test(w.describeEvent({ freq: 'once', allDay: true, startDate: '2026-07-01', endDate: '2026-07-03' })));
  ck('isPastEvent 과거 once', w.isPastEvent({ freq: 'once', startDate: '2020-01-01', endDate: '2020-01-02' }) === true);
  ck('isPastEvent 미래 once', w.isPastEvent({ freq: 'once', startDate: '2099-01-01', endDate: '2099-01-02' }) === false);
  // 정렬: 완료는 뒤, 지남/우선순위 우선
  const sorted = w.sortTasks([
    { id: 'done', status: 'done', priority: 1, completedAt: 5 },
    { id: 'p4', status: 'next', priority: 4, due: null, createdAt: 2 },
    { id: 'over', status: 'next', priority: 4, due: '2020-01-01', createdAt: 1 },
    { id: 'p1', status: 'next', priority: 1, due: null, createdAt: 3 },
  ]);
  ck('sortTasks: 완료 맨 뒤', sorted[sorted.length - 1].id === 'done');
  ck('sortTasks: 지난 항목 최상위', sorted[0].id === 'over');
  // mergeStates: settings/top3/holidays 키별 병합 — 한쪽 변경 유실 방지(가재코드 합의 검증 버그)
  const mLocal = { settings:{focus:99,short:9,long:15,longEvery:4}, top3:{'2026-06-01':['a']}, holidays:['2026-01-01'], weekNotes:{}, updatedAt: 10 };
  const mRemote = { settings:{focus:25,long:15,longEvery:4}, top3:{'2026-06-02':['b']}, holidays:['2026-03-01'], weekNotes:{}, updatedAt: 20 };
  const merged = w.mergeStates(mLocal, mRemote);
  ck('merge settings: newer 필드 우선(focus=25)', merged.settings.focus === 25);
  ck('merge settings: newer에 없는 older 필드 보존(short=9)', merged.settings.short === 9);
  ck('merge top3: 양쪽 날짜 보존', merged.top3['2026-06-01'] && merged.top3['2026-06-02']);
  ck('merge holidays: 합집합', merged.holidays.includes('2026-01-01') && merged.holidays.includes('2026-03-01'));
  // 타임박스 좌표 수학(순수, 파라미터화)
  ck('tbSnap 10분 스냅', w.tbSnap(67, 10) === 70);
  ck('tbMinToTop(09:00, start08)', w.tbMinToTop(540, 8, 1) === 60);
  ck('tbClampMin 상한', w.tbClampMin(2000, 8, 24, 10) === 1430);
  ck('tbClampMin 하한', w.tbClampMin(100, 8, 24, 10) === 480);
  ck('tbYToMin 변환+스냅+클램프', w.tbYToMin(67, 8, 24, 10, 1, 0) === 550);
}

// ───────────────────────── 20) 메모 (참고용 노트) ─────────────────────────
{
  section('메모');
  const { window, $, $$, getErr } = boot(baseState({
    memos: [
      { id: 'm1', title: '참고자료', body: '링크 모음\n2번째 줄', color: '', createdAt: 1, updatedAt: 10 },
      { id: 'm2', title: '', body: '제목없는 메모 본문', color: '#83bfa7', createdAt: 2, updatedAt: 20 },
    ]
  }), { lastview: 'memo' });
  ck('런타임 에러 없음', !getErr());
  ck('사이드바 메모 메뉴 존재', !!$('.nav[data-view="memo"]'));
  ck('메모 뷰 진입(lastview)', $('#viewTitle').textContent === '메모');
  ck('메모 카드 2개', $$('.memo-card').length === 2);
  ck('제목 없으면 본문 첫 줄 표시', $$('.memo-card .memo-title').some(e => e.textContent.includes('제목없는 메모 본문')));
  ck('색상 메모 좌측 강조선', $$('.memo-card').some(c => c.style.borderLeft && c.style.borderLeft.includes('3px')));
  // 컨트롤 배치: 폴더는 제목 옆(.memo-title-row), 우측 액션은 고정·휴지통만(select 없음)
  ck('폴더 칩이 제목 행에 위치', !!$('.memo-card .memo-title-row .memo-move'));
  ck('우측 액션에 폴더 select 없음', !$('.memo-card .memo-actions .memo-move') && $$('.memo-card .memo-actions [data-act]').length >= 1);
  // 새 메모 추가 → 에디터 열림
  $('#memoAdd').click();
  ck('새 메모 추가 → state 3개', JSON.parse(localStorage.getItem('flowdo.state.v1')).memos.length === 3);
  ck('추가 후 편집 에디터 표시', !!$('#memoBody') && !!$('#memoTitle'));
  ck('리치 에디터 본문 contenteditable', $('#memoBody').getAttribute('contenteditable') === 'true');
  ck('서식 툴바 버튼 존재(B·I·목록·체크·그림)', $$('.memo-tool[data-cmd]').length >= 5);
  ck('글꼴·글자크기 셀렉트 존재', !!$('#memoFont') && !!$('#memoSize'));
  ck('생성·편집 일시 입력 존재', !!$('#memoCreated') && !!$('#memoUpdated'));
  ck('저장됨 표시 존재', !!$('#memoSaved'));
  ck('에디터 진입 시 저장됨 상태', $('#memoSaved').classList.contains('saved'));
  // 편집: 제목/본문 입력 (input 이벤트로 즉시 저장)
  $('#memoTitle').value = '회의 메모'; $('#memoTitle').dispatchEvent(new window.Event('input'));
  $('#memoBody').innerHTML = '결정사항 정리'; $('#memoBody').dispatchEvent(new window.Event('input'));
  const saved = JSON.parse(localStorage.getItem('flowdo.state.v1')).memos.find(m => m.title === '회의 메모');
  ck('편집 내용 저장', saved && saved.body === '결정사항 정리');
  ck('편집 직후 저장 중 표시', $('#memoSaved').textContent.includes('저장') && $('#memoSaved').classList.contains('saving'));
  ck('본문 html 저장', typeof saved.html === 'string' && saved.html.includes('결정사항'));
  // 리치 본문 → 평문(body) 변환: 줄바꿈·체크박스
  $('#memoBody').innerHTML = '첫줄<br>둘째줄<label class="memo-chk"><input type="checkbox" checked> 완료항목</label>';
  $('#memoBody').dispatchEvent(new window.Event('input'));
  const rich = JSON.parse(localStorage.getItem('flowdo.state.v1')).memos.find(m => m.id === saved.id);
  ck('평문 변환: 줄바꿈 보존', rich.body.includes('첫줄') && rich.body.includes('둘째줄'));
  ck('평문 변환: 체크 표시', rich.body.includes('[x]'));
  // 새 체크박스 구조: 박스만 클릭해 토글(텍스트는 편집 보존), 체크 시 취소선 클래스
  $('#memoBody').innerHTML = '<div class="memo-chk"><span class="memo-chk-box" contenteditable="false"></span><span class="memo-chk-t">할일항목</span></div>';
  $('#memoBody').dispatchEvent(new window.Event('input'));
  const box = $('#memoBody .memo-chk-box');
  ck('체크박스 박스 요소 존재', !!box);
  box.click();
  ck('박스 클릭 → checked 클래스', $('#memoBody .memo-chk').classList.contains('checked'));
  ck('체크 시 평문 [x]', JSON.parse(localStorage.getItem('flowdo.state.v1')).memos.find(m => m.id === saved.id).body.includes('[x]'));
  box.click();
  ck('박스 재클릭 → checked 해제', !$('#memoBody .memo-chk').classList.contains('checked'));
  ck('해제 시 평문 [ ]', JSON.parse(localStorage.getItem('flowdo.state.v1')).memos.find(m => m.id === saved.id).body.includes('[ ]'));
  // 텍스트 영역 클릭은 토글하지 않음(편집 보존)
  $('#memoBody .memo-chk').classList.add('checked');
  $('#memoBody .memo-chk-t').click();
  ck('텍스트 클릭은 토글 안 함', $('#memoBody .memo-chk').classList.contains('checked'));
  // 체크리스트 Enter: 다음 줄 생성 + 커서 앵커(iOS 튕김 방지), 저장물엔 앵커 없음
  const ZW = '​';
  const putCaretEnd = span => { const tn = span.lastChild || span; const r = window.document.createRange(); r.setStart(tn, tn.nodeType === 3 ? tn.nodeValue.length : 0); r.collapse(true); const s = window.getSelection(); s.removeAllRanges(); s.addRange(r); };
  const enter = () => $('#memoBody').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  $('#memoBody').innerHTML = '<div class="memo-chk"><span class="memo-chk-box" contenteditable="false"></span><span class="memo-chk-t">첫항목</span></div>';
  $('#memoBody').dispatchEvent(new window.Event('input'));
  putCaretEnd($('#memoBody .memo-chk-t'));
  enter();
  ck('Enter → 체크 줄 2개', $$('#memoBody .memo-chk').length === 2);
  const newT = $$('#memoBody .memo-chk-t')[1];
  ck('새 줄 텍스트 스팬에 커서 앵커(텍스트 노드)', !!newT && newT.firstChild && newT.firstChild.nodeType === 3);
  ck('저장 HTML에 앵커 문자 없음', !(JSON.parse(localStorage.getItem('flowdo.state.v1')).memos.find(m => m.id === saved.id).html || '').includes(ZW));
  // 빈(앵커만) 체크 줄에서 Enter → 체크리스트 빠져나감
  putCaretEnd(newT);
  enter();
  ck('빈 줄 Enter → 체크 줄 1개로(빠져나감)', $$('#memoBody .memo-chk').length === 1);
  ck('Enter 처리 무에러', !getErr());
  // 일시 직접 수정
  const cIn = $('#memoCreated'); cIn.value = '2020-01-02T03:04'; cIn.dispatchEvent(new window.Event('change'));
  const edited = JSON.parse(localStorage.getItem('flowdo.state.v1')).memos.find(m => m.id === saved.id);
  ck('생성일시 직접 수정 반영', new Date(edited.createdAt).getFullYear() === 2020);
  // 서식 버튼 클릭 시 런타임 에러 없음(execCommand 미구현 환경 안전)
  $$('.memo-tool[data-cmd]').find(b => b.dataset.cmd === 'bold').click();
  ck('서식 버튼 클릭 무에러', !getErr());
  // 색상 선택
  $$('#memoColors .memo-color').find(b => !b.classList.contains('none')).click();
  ck('색상 선택 저장', !!JSON.parse(localStorage.getItem('flowdo.state.v1')).memos.find(m => m.title === '회의 메모').color);
  // 목록으로 돌아가기
  $('#memoBack').click();
  ck('목록 복귀 → 카드 3개', $$('.memo-card').length === 3);
  // 기존 메모 클릭 → 편집 열림
  $$('.memo-card .memo-card-body').find(e => e.textContent.includes('참고자료')).click();
  ck('카드 클릭 → 편집 열림', $('#memoTitle').value === '참고자료');
  $('#memoBack').click();
  // 삭제 = 휴지통 이동(보관)
  const before = JSON.parse(localStorage.getItem('flowdo.state.v1')).memos.length;
  $$('.memo-card').find(c => c.textContent.includes('참고자료')).querySelector('[data-act="del"]').click();
  let st1 = JSON.parse(localStorage.getItem('flowdo.state.v1'));
  ck('삭제 → 메모 보존(휴지통 이동)', st1.memos.length === before);
  ck('삭제 → trashedAt 기록', st1.memos.find(m => m.id === 'm1').trashedAt > 0);
  ck('삭제 → 목록에서 숨김', !$$('.memo-card .memo-title').some(e => e.textContent.includes('참고자료')));
  // 휴지통 뷰 + 복원
  $('.memo-folder.trash').click();
  ck('휴지통 뷰', $('.memo-folder.trash').classList.contains('sel') && $$('.memo-card').length === 1);
  $$('.memo-card')[0].querySelector('[data-act="restore"]').click();
  ck('복원 → trashedAt 해제', JSON.parse(localStorage.getItem('flowdo.state.v1')).memos.find(m => m.id === 'm1').trashedAt === 0);
  // 다시 삭제 → 완전 삭제(purge)
  $('.memo-folder[data-fid="all"]').click();
  $$('.memo-card').find(c => c.textContent.includes('참고자료')).querySelector('[data-act="del"]').click();
  $('.memo-folder.trash').click();
  window.confirm = () => true;
  $$('.memo-card')[0].querySelector('[data-act="purge"]').click();
  let st2 = JSON.parse(localStorage.getItem('flowdo.state.v1'));
  ck('완전 삭제 → 메모 제거', !st2.memos.some(m => m.id === 'm1'));
  ck('완전 삭제 → tombstone 기록', !!(st2.deletions && st2.deletions['m1']));
  // 폴더 생성 / 자동 선택
  $('.memo-folder[data-fid="all"]').click();
  $('#memoAddFolder').click();
  let st3 = JSON.parse(localStorage.getItem('flowdo.state.v1'));
  ck('폴더 추가', st3.folders.length === 1);
  const fid = st3.folders[0].id;
  ck('새 폴더 자동 선택', !!$(`.memo-folder[data-fid="${fid}"]`) && $(`.memo-folder[data-fid="${fid}"]`).classList.contains('sel'));
  // 폴더에서 새 메모 추가 → 해당 폴더 소속
  $('#memoAdd').click(); $('#memoBack').click();
  ck('폴더에서 추가한 메모는 폴더 소속', JSON.parse(localStorage.getItem('flowdo.state.v1')).memos.some(m => m.folderId === fid));
  ck('폴더 뷰에 1개', $$('.memo-card').length === 1);
  // 전체에서 메모를 폴더로 이동
  $('.memo-folder[data-fid="all"]').click();
  const mv = $$('.memo-card .memo-move').find(s => s.closest('.memo-card').dataset.id);
  const mvId = mv.closest('.memo-card').dataset.id;
  mv.value = fid; mv.dispatchEvent(new window.Event('change'));
  ck('폴더 이동 반영', JSON.parse(localStorage.getItem('flowdo.state.v1')).memos.find(m => m.id === mvId).folderId === fid);
  // 고정 토글 + 상단 정렬
  $('.memo-folder[data-fid="all"]').click();
  const pc = $$('.memo-card')[0]; const pid = pc.dataset.id;
  pc.querySelector('[data-act="pin"]').click();
  ck('고정 → pinned=true', JSON.parse(localStorage.getItem('flowdo.state.v1')).memos.find(m => m.id === pid).pinned === true);
  ck('고정 메모 최상단', $$('.memo-card')[0].dataset.id === pid);
  // 폴더 삭제 → 메모는 전체로 이동
  $(`.memo-folder[data-fid="${fid}"]`).click();
  $('#memoDeleteFolder').click();
  let st5 = JSON.parse(localStorage.getItem('flowdo.state.v1'));
  ck('폴더 삭제', st5.folders.length === 0);
  ck('폴더 삭제 → 메모 folderId 비움', st5.memos.filter(m => m.folderId === fid).length === 0);
  // 드래그 앤 드롭으로 폴더 이동
  $('.memo-folder[data-fid="all"]').click();
  const dcard = $$('.memo-card')[0]; const did = dcard.dataset.id;
  ck('카드 draggable 속성', dcard.getAttribute('draggable') === 'true');
  dcard.dispatchEvent(new window.Event('dragstart'));
  $('.memo-folder.trash').dispatchEvent(new window.Event('drop'));
  ck('드롭(휴지통) → trashedAt 설정', JSON.parse(localStorage.getItem('flowdo.state.v1')).memos.find(m => m.id === did).trashedAt > 0);
  // 복원 후 새 폴더로 드롭 이동
  $('.memo-folder.trash').click();
  $$('.memo-card').find(c => c.dataset.id === did).querySelector('[data-act="restore"]').click();
  $('.memo-folder[data-fid="all"]').click();
  $('#memoAddFolder').click();
  const fid2 = JSON.parse(localStorage.getItem('flowdo.state.v1')).folders[0].id;
  $('.memo-folder[data-fid="all"]').click();
  const dcard2 = $$('.memo-card').find(c => c.dataset.id === did);
  dcard2.dispatchEvent(new window.Event('dragstart'));
  $(`.memo-folder[data-fid="${fid2}"]`).dispatchEvent(new window.Event('drop'));
  ck('드롭(폴더) → folderId 이동', JSON.parse(localStorage.getItem('flowdo.state.v1')).memos.find(m => m.id === did).folderId === fid2);
  // mergeStates: memos 병합 (tasks와 동일 규칙)
  const M = window.mergeStates;
  let mg = M({ memos: [{ id: 'ML', title: '로컬메모', updatedAt: 5 }], updatedAt: 10 },
             { memos: [{ id: 'MR', title: '원격메모', updatedAt: 5 }], updatedAt: 20 });
  ck('merge memos: 양쪽 보존', mg.memos.some(x => x.id === 'ML') && mg.memos.some(x => x.id === 'MR'));
  mg = M({ memos: [{ id: 'MX', title: '로컬최신', updatedAt: 100 }], updatedAt: 100 },
         { memos: [{ id: 'MX', title: '원격구', updatedAt: 50 }], updatedAt: 200 });
  ck('merge memos: 충돌 updatedAt 최신 우선', mg.memos.find(x => x.id === 'MX').title === '로컬최신');
  mg = M({ memos: [], deletions: { MD: 100 }, updatedAt: 100 },
         { memos: [{ id: 'MD', updatedAt: 50 }], updatedAt: 200 });
  ck('merge memos: tombstone 삭제 보존', !mg.memos.some(x => x.id === 'MD'));
  mg = M({ memos: [], deletions: { MD: 100 }, updatedAt: 100 },
         { memos: [{ id: 'MD', title: '삭제후편집', updatedAt: 150 }], updatedAt: 200 });
  ck('merge memos: 삭제보다 최신 편집은 부활', mg.memos.some(x => x.id === 'MD'));
  // mergeStates: folders 병합 (memos와 동일 규칙)
  mg = M({ folders: [{ id: 'FL', name: '로컬폴더', updatedAt: 5 }], updatedAt: 10 },
         { folders: [{ id: 'FR', name: '원격폴더', updatedAt: 5 }], updatedAt: 20 });
  ck('merge folders: 양쪽 보존', mg.folders.some(x => x.id === 'FL') && mg.folders.some(x => x.id === 'FR'));
  mg = M({ folders: [], deletions: { FD: 100 }, updatedAt: 100 },
         { folders: [{ id: 'FD', name: '삭제폴더', updatedAt: 50 }], updatedAt: 200 });
  ck('merge folders: tombstone 삭제 보존', !mg.folders.some(x => x.id === 'FD'));
  // mergeStates: events/projects 항목별 병합 (다른 기기 일정 편집 손실 방지)
  mg = M({ events: [{ id: 'EL', updatedAt: 5 }], updatedAt: 10 },
         { events: [{ id: 'ER', updatedAt: 5 }], updatedAt: 20 });
  ck('merge events: 양쪽 보존', mg.events.some(x => x.id === 'EL') && mg.events.some(x => x.id === 'ER'));
  // 최상위 updatedAt은 원격이 크지만, 항목 updatedAt이 로컬이 최신 → 로컬 편집 유지(예전 union이면 유실)
  mg = M({ events: [{ id: 'EX', title: '로컬최신', updatedAt: 100 }], updatedAt: 100 },
         { events: [{ id: 'EX', title: '원격구', updatedAt: 50 }], updatedAt: 200 });
  ck('merge events: 충돌 시 항목 updatedAt 최신 우선', mg.events.find(x => x.id === 'EX').title === '로컬최신');
  mg = M({ events: [], deletions: { ED: 100 }, updatedAt: 100 },
         { events: [{ id: 'ED', updatedAt: 50 }], updatedAt: 200 });
  ck('merge events: tombstone 삭제 보존', !mg.events.some(x => x.id === 'ED'));
  mg = M({ projects: [{ id: 'PX', name: '로컬', updatedAt: 100 }], updatedAt: 100 },
         { projects: [{ id: 'PX', name: '원격', updatedAt: 50 }], updatedAt: 200 });
  ck('merge projects: 충돌 시 항목 updatedAt 최신 우선', mg.projects.find(x => x.id === 'PX').name === '로컬');
}

// ───────────────────────── 검색 (할 일 + 메모) ─────────────────────────
{
  section('검색');
  const { $, $$, getErr } = boot(baseState({
    tasks: [
      { id: 't1', title: '캠핑 예약 전화', status: 'next', priority: 3, notes: '', tags: ['@개인'], createdAt: 1, updatedAt: 1 },
      { id: 't2', title: '논문 초록', status: 'next', priority: 2, notes: '', tags: [], createdAt: 2, updatedAt: 1 },
    ],
    memos: [
      { id: 'm1', title: '캠핑 준비물', body: '프로판 가스 2개\n맥주', color: '', createdAt: 1, updatedAt: 5 },
      { id: 'm2', title: '독서 메모', body: '몰입에 관하여', color: '', createdAt: 2, updatedAt: 6 },
    ],
  }));
  ck('런타임 에러 없음', !getErr());
  ck('사이드바 검색 메뉴', !!$('.nav[data-view="search"]'));
  $('.nav[data-view="search"]').click();
  ck('검색 입력창 존재', !!$('#searchInput'));
  const type = v => { const i = $('#searchInput'); i.value = v; i.dispatchEvent(new (i.ownerDocument.defaultView).Event('input', { bubbles: true })); };
  type('캠핑');
  let txt = $('#searchResults').textContent;
  ck('할 일 매칭(캠핑 예약 전화)', txt.includes('캠핑 예약 전화'));
  ck('메모 매칭(캠핑 준비물)', txt.includes('캠핑 준비물'));
  ck('비매칭 제외(논문/독서)', !txt.includes('논문 초록') && !txt.includes('독서 메모'));
  // 본문 텍스트로도 검색
  type('프로판');
  ck('메모 본문 검색', $('#searchResults').textContent.includes('캠핑 준비물'));
  // 결과 없음
  type('존재하지않는검색어zzz');
  ck('결과 없음 안내', /결과가 없습니다/.test($('#searchResults').textContent));
  // 메모 결과 클릭 → 메모 편집으로 이동
  type('독서');
  $('.search-memo').click();
  ck('메모 결과 클릭 → 메모 뷰', $('#viewTitle').textContent === '메모');
}

// ───────────────────────── 중복 정리 ─────────────────────────
{
  section('중복 정리');
  const { $, getErr } = boot(baseState({
    tasks: [
      { id: 'a1', title: '연구 미팅 자료 정리', status: 'next', priority: 2, notes: '', tags: ['@연구'], due: null, createdAt: 100, updatedAt: 1 },
      { id: 'a2', title: '연구 미팅 자료 정리', status: 'next', priority: 2, notes: '', tags: ['@연구'], due: null, createdAt: 200, updatedAt: 1 },
      { id: 'a3', title: '고유 할일', status: 'next', priority: 3, notes: '', tags: [], due: null, createdAt: 300, updatedAt: 1 },
    ],
    projects: [
      { id: 'p1', name: '논문 투고', color: '#4f46e5', createdAt: 100 },
      { id: 'p2', name: '논문 투고', color: '#4f46e5', createdAt: 200 },
    ],
    memos: [
      { id: 'mm1', title: '캠핑', body: '가스', color: '', createdAt: 100, updatedAt: 1 },
      { id: 'mm2', title: '캠핑', body: '가스', color: '', createdAt: 200, updatedAt: 1 },
    ],
    events: [
      { id: 'ev1', title: '캠핑', allDay: true, freq: 'once', startDate: '2026-06-29', endDate: '2026-07-03', createdAt: 100, updatedAt: 1 },
      { id: 'ev2', title: '캠핑', allDay: true, freq: 'once', startDate: '2026-06-29', endDate: '2026-07-03', createdAt: 200, updatedAt: 1 },
      { id: 'ev3', title: '주간 회의', start: 600, duration: 60, freq: 'weekly', days: [1], startDate: '2026-06-01', createdAt: 300, updatedAt: 1 },
      { id: 'ev4', title: '주간 회의', start: 600, duration: 60, freq: 'weekly', days: [2], startDate: '2026-06-01', createdAt: 400, updatedAt: 1 },
    ],
  }));
  // p2를 가리키는 할 일이 있다고 가정하고 재매핑 확인용으로 a3에 p2 부여
  const st0 = JSON.parse(localStorage.getItem('flowdo.state.v1')); st0.tasks[2].projectId = 'p2'; localStorage.setItem('flowdo.state.v1', JSON.stringify(st0));
  $('.nav[data-view="settings"]').click();
  $('#dedup').click();
  const st = JSON.parse(localStorage.getItem('flowdo.state.v1'));
  ck('런타임 에러 없음', !getErr());
  ck('할 일 중복 제거(2→1 + 고유1 = 2)', st.tasks.length === 2);
  ck('프로젝트 중복 제거(2→1)', st.projects.length === 1);
  ck('메모 중복 제거(2→1)', st.memos.length === 1);
  ck('제거 항목 tombstone 기록', !!(st.deletions && (st.deletions.a2 || st.deletions.p2 || st.deletions.mm2)));
  ck('제거된 프로젝트 참조 재매핑', !st.tasks.some(t => t.projectId === 'p2'));
  ck('일정 중복 제거(같은 내용 2→1)', st.events.filter(e => e.title === '캠핑').length === 1 && !!st.deletions.ev2);
  ck('요일 다른 정기 일정은 유지', st.events.filter(e => e.title === '주간 회의').length === 2);
}

// ───────────────────────── 에너지/집중도 기반 추천 ─────────────────────────
{
  section('에너지·집중도 추천');
  const { window: w, getErr } = boot(baseState());
  ck('런타임 에러 없음', !getErr());
  // energyFit 매핑
  ck('energyFit 모드없음=0.6', w.energyFit('light', null) === 0.6 && w.energyFit('focus', undefined) === 0.6 && w.energyFit(null, null) === 0.6);
  ck('energyFit light모드', w.energyFit('light', 'light') === 1.0 && w.energyFit('focus', 'light') === 0.2 && w.energyFit(null, 'light') === 0.6);
  ck('energyFit focus모드', w.energyFit('focus', 'focus') === 1.0 && w.energyFit('light', 'focus') === 0.2 && w.energyFit(null, 'focus') === 0.6);
  // 정규화 가중 합=1 (모든 항 1.0 → 점수 1.0)
  const full = w.suggestScore({ priority: 1, due: plusDays(-1), estimate: 60, weight: 'focus' }, 30, { energyMode: 'focus' });
  ck('정규화 가중 합=1 (점수 1.0)', Math.abs(full.score - 1) < 1e-9);
  // 불변식: energyMode 미설정이면 new=0.85*old+0.09 아핀변환
  const cases = [
    { id: 'o1', priority: 1, due: plusDays(-2), estimate: 30, weight: 'focus' },
    { id: 'o2', priority: 3, due: plusDays(1), estimate: 10, weight: 'light' },
    { id: 'o3', priority: 4, due: null, estimate: null, weight: null },
    { id: 'o4', priority: 2, due: plusDays(5), estimate: 25, weight: 'focus' },
    { id: 'o5', priority: 3, due: plusDays(0), estimate: 60, weight: null },
  ];
  const oldScore = t => 0.38 * w.prioScore(t) + 0.37 * w.urgencyScore(t) + 0.25 * w.fitScore(t, 30);
  const affineOk = cases.every(t => Math.abs(w.suggestScore(t, 30).score - (0.85 * oldScore(t) + 0.09)) < 1e-9);
  ck('아핀변환 new=0.85*old+0.09', affineOk);
  const orderNew = cases.slice().sort((a, b) => w.suggestScore(b, 30).score - w.suggestScore(a, 30).score).map(t => t.id).join(',');
  const orderOld = cases.slice().sort((a, b) => oldScore(b) - oldScore(a)).map(t => t.id).join(',');
  ck('energyMode 미설정 정렬 기존과 동일', orderNew === orderOld);
  // reason: 에너지 사유는 마감/우선순위 사유가 없을 때만
  ck('reason 가벼운 일', w.suggestScore({ priority: 4, due: null, weight: 'light' }, 30, { energyMode: 'light' }).reason === '가벼운 일');
  ck('reason 집중할 일', w.suggestScore({ priority: 4, due: null, weight: 'focus' }, 30, { energyMode: 'focus' }).reason === '집중할 일');
  ck('reason 마감 우선(에너지 무시)', w.suggestScore({ priority: 4, due: plusDays(-1), weight: 'light' }, 30, { energyMode: 'light' }).reason === '지난 마감');
  ck('reason 모드 불일치는 틈에 적합', w.suggestScore({ priority: 4, due: null, weight: 'focus' }, 30, { energyMode: 'light' }).reason === '틈에 적합');
  // timeOfDayMode 경계
  ck('timeOfDayMode 오전 focus', w.timeOfDayMode(6) === 'focus' && w.timeOfDayMode(9) === 'focus' && w.timeOfDayMode(11) === 'focus');
  ck('timeOfDayMode 오후 light', w.timeOfDayMode(13) === 'light' && w.timeOfDayMode(16) === 'light');
  ck('timeOfDayMode 저녁 light', w.timeOfDayMode(21) === 'light' && w.timeOfDayMode(23) === 'light');
  ck('timeOfDayMode 그 외 null', w.timeOfDayMode(5) === null && w.timeOfDayMode(12) === null && w.timeOfDayMode(18) === null && w.timeOfDayMode(0) === null);
  // mergeStates 무영향: weight는 id별 최신 task 객체를 따라감
  let mg = w.mergeStates(
    { tasks: [{ id: 'T', title: 'x', weight: 'focus', updatedAt: 5 }], updatedAt: 10 },
    { tasks: [{ id: 'T', title: 'x', weight: 'light', updatedAt: 9 }], updatedAt: 20 });
  ck('mergeStates: weight 최신 task 따라감', mg.tasks.find(t => t.id === 'T').weight === 'light');
}

// migrate: weight 정규화 (가져오기 경로로 저장까지 검증)
{
  section('에너지 migrate');
  const { window: w, $, getErr } = boot(baseState());
  $('.nav[data-view="settings"]').click();
  const old = {
    tasks: [
      { id: 'nw', title: '무가중', status: 'next', priority: 2 },
      { id: 'bad', title: '잘못된값', status: 'next', priority: 2, weight: 'heavy' },
      { id: 'ok', title: '집중', status: 'next', priority: 2, weight: 'focus' },
    ], projects: [], sessions: [], settings: { focus: 25, short: 5, long: 15, longEvery: 4 }, top3: {}, updatedAt: 5,
  };
  const file = new w.File([JSON.stringify(old)], 'wt.json', { type: 'application/json' });
  const input = $('#impFile');
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  input.dispatchEvent(new w.Event('change'));
  await sleep(40);
  ck('런타임 에러 없음', !getErr());
  const st = JSON.parse(w.localStorage.getItem('flowdo.state.v1'));
  ck('migrate: weight 미설정→null', st.tasks.find(t => t.id === 'nw').weight === null);
  ck('migrate: 잘못된 weight→null', st.tasks.find(t => t.id === 'bad').weight === null);
  ck('migrate: 유효 weight 보존', st.tasks.find(t => t.id === 'ok').weight === 'focus');
}

// UI 스모크: weightPick 모달 + energyChips 게이트
{
  section('에너지 UI');
  // 1) 모달 weightPick 저장/해제
  const r3 = boot(baseState());
  r3.$('#newTaskBtn').click();
  ck('weightPick 2버튼', r3.$$('#weightPick button').length === 2);
  r3.$('#f-title').value = '가중치 테스트';
  r3.$('#weightPick button[data-w="focus"]').click();
  ck('weightPick 클릭 선택', r3.$('#weightPick button[data-w="focus"]').classList.contains('sel'));
  r3.$('#taskSaveBtn').click();
  const st3 = JSON.parse(r3.window.localStorage.getItem('flowdo.state.v1'));
  ck('saveTask: weight 저장', st3.tasks.find(t => t.title === '가중치 테스트').weight === 'focus');
  r3.$('#newTaskBtn').click();
  r3.$('#weightPick button[data-w="light"]').click();
  r3.$('#weightPick button[data-w="light"]').click();
  ck('weightPick 재클릭 해제(null)', !r3.$('#weightPick button[data-w="light"]').classList.contains('sel'));
  // 2) openTask: 기존 weight 로드
  const r4 = boot(baseState({ tasks: [{ id: 'wt', title: '집중작업', status: 'next', priority: 2, weight: 'focus', due: todayDS, tags: [], createdAt: 1, updatedAt: 1 }] }));
  r4.$('.nav[data-view="today"]').click();
  r4.$('.task-title').click();
  ck('openTask: 기존 weight 로드', r4.$('#weightPick button[data-w="focus"]').classList.contains('sel'));
  ck('런타임 에러 없음(modal)', !r4.getErr());
  // 3) cold-start 게이트: 가중 task 없으면 energyChips 비노출
  const cold = boot(baseState({ tasks: [
    { id: 'a', title: 't1', status: 'next', priority: 3, tags: [], createdAt: 1, updatedAt: 1 },
    { id: 'b', title: 't2', status: 'next', priority: 3, tags: [], createdAt: 2, updatedAt: 1 },
    { id: 'c', title: 't3', status: 'next', priority: 3, tags: [], createdAt: 3, updatedAt: 1 },
  ] }));
  cold.$('.nav[data-view="suggest"]').click();
  ck('cold-start: energyChips 비노출', !cold.$('#energyChips'));
  // 4) 가중 task 충분 → energyChips 노출 + 상호작용 + reason 칩
  const warm = boot(baseState({ tasks: [
    { id: 'a', title: '가벼움a', status: 'next', priority: 3, weight: 'light', tags: [], createdAt: 1, updatedAt: 1 },
    { id: 'b', title: '집중b', status: 'next', priority: 3, weight: 'focus', tags: [], createdAt: 2, updatedAt: 1 },
    { id: 'c', title: '중립c', status: 'next', priority: 3, tags: [], createdAt: 3, updatedAt: 1 },
  ] }));
  warm.$('.nav[data-view="suggest"]').click();
  ck('energyChips 노출', !!warm.$('#energyChips'));
  ck('energyChips 2버튼', warm.$$('#energyChips button').length === 2);
  // 시각 무관 결정성: timeOfDayMode가 이미 focus를 기본 선택했으면(예: 오전) 먼저 light로 옮긴 뒤 focus를 '진짜로' 선택.
  if (warm.$('#energyChips button[data-w="focus"]').classList.contains('sel')) warm.$('#energyChips button[data-w="light"]').click();
  warm.$('#energyChips button[data-w="focus"]').click();
  ck('energyChips 클릭 선택', warm.$('#energyChips button[data-w="focus"]').classList.contains('sel'));
  ck('reason 칩 에너지 사유', warm.$$('#sgList .chip.why').some(c => c.textContent.includes('집중할 일')));
  ck('카드 점수 비노출', !/0\.\d{2,}/.test(warm.$('#sgList').textContent));
  ck('런타임 에러 없음(suggest)', !warm.getErr());
}

// ───────────────────────── 20) 프로젝트: 인라인 생성·사용자 색상·삭제 ─────────────────────────
{
  section('프로젝트 관리');
  // (1) 할 일 편집 모달에서 '+ 새 프로젝트…'로 인라인 생성
  {
    const { $, $$, window, getErr } = boot(baseState({
      tasks: [{ id: 't1', title: '할일1', status: 'next', priority: 3, due: todayDS, tags: [], createdAt: 1, updatedAt: 1 }]
    }));
    $('.nav[data-view="today"]').click();
    $$('.task').find(n => n.textContent.includes('할일1')).querySelector('[data-act="edit"]').click();
    const sel = $('#f-project');
    ck('새 프로젝트 옵션 존재', $$('#f-project option').some(o => o.value === '__new__'));
    window.prompt = () => '인라인프로젝트';
    sel.value = '__new__';
    sel.dispatchEvent(new window.Event('change'));
    const st = JSON.parse(window.localStorage.getItem('flowdo.state.v1'));
    const np = st.projects.find(p => p.name === '인라인프로젝트');
    ck('프롬프트 이름으로 프로젝트 생성', !!np);
    ck('생성된 프로젝트가 선택됨', sel.value === (np && np.id));
    ck('차분한 팔레트 색 적용', !!np && /^#[0-9a-f]{6}$/i.test(np.color));
    ck('런타임 에러 없음(인라인)', !getErr());
  }
  // (2) 새 프로젝트 모달 — 사용자 지정 색상
  {
    const { $, window, getErr } = boot(baseState());
    $('#addProjectBtn').click();
    ck('사용자 색상 입력 존재', !!$('#p-customColor'));
    $('#p-customColor').value = '#123456';
    $('#p-customColor').dispatchEvent(new window.Event('input'));
    $('#p-name').value = '커스텀색';
    $('#projSaveBtn').click();
    const st = JSON.parse(window.localStorage.getItem('flowdo.state.v1'));
    const p = st.projects.find(x => x.name === '커스텀색');
    ck('사용자 지정 색상 저장', !!p && p.color === '#123456');
    ck('런타임 에러 없음(색상)', !getErr());
  }
  // (2b) 기존 프로젝트 편집 — 제목·색상 수정
  {
    const { $, $$, window, getErr } = boot(baseState({
      projects: [{ id: 'p1', name: '옛이름', color: '#4f6da3', updatedAt: 1 }]
    }));
    window.confirm = () => true;
    $$('#projectNav .nav')[0].click();        // 프로젝트 뷰 진입
    ck('프로젝트 수정 버튼 노출', !!$('#projEditBtn'));
    $('#projEditBtn').click();
    ck('편집 모달에 기존 이름 채움', $('#p-name').value === '옛이름');
    ck('편집 모드 제목', $('#projHead').textContent === '프로젝트 편집');
    $('#p-name').value = '새이름';
    $('#p-customColor').value = '#abcdef';
    $('#p-customColor').dispatchEvent(new window.Event('input'));
    $('#projSaveBtn').click();
    const st = JSON.parse(window.localStorage.getItem('flowdo.state.v1'));
    ck('이름 수정 반영', st.projects.find(p => p.id === 'p1').name === '새이름');
    ck('색상 수정 반영', st.projects.find(p => p.id === 'p1').color === '#abcdef');
    ck('새 프로젝트가 추가되지 않음(편집)', st.projects.length === 1);
    ck('런타임 에러 없음(편집)', !getErr());
  }
  // (3) 프로젝트 삭제 — 할 일은 보존(연결 해제)+tombstone
  {
    const { $, $$, window, getErr } = boot(baseState({
      projects: [{ id: 'p1', name: '지울프로젝트', color: '#4f6da3', updatedAt: 1 }],
      tasks: [{ id: 't1', title: '연결된할일', status: 'next', priority: 3, projectId: 'p1', tags: [], createdAt: 1, updatedAt: 1 }]
    }));
    window.confirm = () => true;
    $$('#projectNav .nav')[0].click();        // 프로젝트 뷰 진입
    ck('프로젝트 삭제 버튼 노출', !!$('#projDelBtn'));
    $('#projDelBtn').click();
    const st = JSON.parse(window.localStorage.getItem('flowdo.state.v1'));
    ck('프로젝트 제거됨', !st.projects.some(p => p.id === 'p1'));
    ck('할 일은 보존(연결만 해제)', st.tasks.some(t => t.id === 't1' && !t.projectId));
    ck('tombstone 기록(동기화 부활 방지)', !!(st.deletions && st.deletions.p1));
    ck('런타임 에러 없음(삭제)', !getErr());
  }
}

// ───────────────────────── 21) 개인 집중 프로파일 (6블록 순위) ─────────────────────────
{
  const ORDER = ['morn','dawn','lunch','noon','eve','night']; // rank0=morn(9-12) … rank5=night(21-24)
  const { window: W, $, $$, getErr } = boot(baseState());
  const { focusLevel, profileMode, hourToBlock, timeOfDayMode, mergeStates, isValidFocusOrder } = W;

  section('집중 프로필 매핑');
  ck('hourToBlock 후반 경계', hourToBlock(9)==='morn' && hourToBlock(12)==='lunch' && hourToBlock(14)==='noon' && hourToBlock(21)==='night');
  ck('hourToBlock 시작 경계', hourToBlock(6)==='dawn' && hourToBlock(23)==='night');
  ck('hourToBlock 미커버', hourToBlock(5)===null && hourToBlock(24)===null && hourToBlock(-1)===null);
  ck('focusLevel rank 선형', focusLevel(10,ORDER)===1.0 && focusLevel(22,ORDER)===0.0);
  ck('focusLevel 미설정→null', focusLevel(10,null)===null && focusLevel(10,['a'])===null);
  ck('profileMode 2/2/2', profileMode(10,ORDER)==='focus' && profileMode(22,ORDER)==='light' && profileMode(13,ORDER)===null);
  ck('isValidFocusOrder 순열만 인정', isValidFocusOrder(ORDER) && !isValidFocusOrder(['morn','morn','dawn','noon','eve','night']));

  section('프로필 손상 내성');
  ck('foreign-keys len6 → null', focusLevel(10,['x','x','x','x','x','x'])===null);
  ck('dup-keys len6 → null', focusLevel(10,['dawn','dawn','morn','noon','eve','night'])===null);
  ck('foreign+missing len6 → null', focusLevel(10,['dawn','morn','lunch','noon','eve','ZZZ'])===null);
  ck('손상 프로필 → profileMode 폴백', profileMode(10,['x','x','x','x','x','x'])===timeOfDayMode(10));

  section('추천 불변식(프로파일)');
  const hrs = Array.from({length:24},(_,h)=>h);
  ck('미설정 → 전 시각 폴백 동일', hrs.every(h=>profileMode(h,null)===timeOfDayMode(h)));
  ck('무효 → 전 시각 폴백 동일', hrs.every(h=>profileMode(h,['a','b'])===timeOfDayMode(h)));
  ck('정규화 가중 합=1', Math.abs((0.323+0.3145+0.2125+0.15)-1) < 1e-9);

  section('프로필 동기화 병합');
  ck('한쪽만 focusOrder → 보존', JSON.stringify(mergeStates({settings:{focusOrder:ORDER},updatedAt:20},{settings:{},updatedAt:10}).settings.focusOrder)===JSON.stringify(ORDER));
  // [durability] 미설정(null)이 더 최신이어도 유효 프로파일을 덮지 않는다 — 기기별 초기화 버그 방지
  ck('null(newer)이 유효 프로파일 못 덮음', JSON.stringify(mergeStates({settings:{focusOrder:ORDER},updatedAt:10},{settings:{focusOrder:null},updatedAt:20}).settings.focusOrder)===JSON.stringify(ORDER));
  ck('무효(newer)도 유효 프로파일 못 덮음', JSON.stringify(mergeStates({settings:{focusOrder:ORDER},updatedAt:10},{settings:{focusOrder:['x','x']},updatedAt:20}).settings.focusOrder)===JSON.stringify(ORDER));
  ck('설정 기기가 더 오래돼도 프로파일 유지(양방향)', JSON.stringify(mergeStates({settings:{focusOrder:null},updatedAt:30},{settings:{focusOrder:ORDER},updatedAt:5}).settings.focusOrder)===JSON.stringify(ORDER));
  ck('둘 다 null → null(추천 불변)', mergeStates({settings:{focusOrder:null},updatedAt:10},{settings:{focusOrder:null},updatedAt:20}).settings.focusOrder===null);
  ck('둘 다 유효면 newer 승(정상 충돌)', JSON.stringify(mergeStates({settings:{focusOrder:['night','eve','noon','lunch','dawn','morn']},updatedAt:10},{settings:{focusOrder:ORDER},updatedAt:20}).settings.focusOrder)===JSON.stringify(ORDER));

  section('집중 순서 UI');
  // baseState는 focusOrder 없음 → migrate가 null로 정규화(미설정) 검증
  $('.nav[data-view="settings"]').click();
  ck('설정에 6블록 컨트롤', $$('#focus-order [data-focusblock]').length===6);
  ck('미설정 시 효과 라벨 없음', $$('.focus-eff').length===0);
  ck('미설정 부팅 무에러', !getErr());
  // 첫 행을 아래로 → 프로파일 확립(순열 저장)
  $$('#focus-order .focus-row')[0].querySelector('[data-act="down"]').click();
  const saved = JSON.parse(W.localStorage.getItem('flowdo.state.v1')).settings.focusOrder;
  ck('재정렬 → focusOrder 순열 저장', Array.isArray(saved) && saved.length===6 && saved[0]==='morn' && saved[1]==='dawn');
  ck('설정 후 효과 라벨 표시', $$('.focus-eff').length===6 && $$('.focus-eff')[0].textContent==='집중');
  // 기본값으로 초기화
  $('#focus-reset').click();
  ck('초기화 → null', JSON.parse(W.localStorage.getItem('flowdo.state.v1')).settings.focusOrder===null);
}

// ───────────────────────── 22) 마감 칩 강조 (dueLevel) ─────────────────────────
{
  section('마감 칩 강조');
  const { window: W, $, $$, getErr } = boot(baseState());
  const { dueLevel, addDaysDS } = W;
  const td = todayDS;
  ck('지남 → over', dueLevel(addDaysDS(td,-1))==='over' && dueLevel(addDaysDS(td,-30))==='over');
  ck('오늘 → d0', dueLevel(td)==='d0');
  ck('내일 → d1', dueLevel(addDaysDS(td,1))==='d1');
  ck('2~3일 → soon', dueLevel(addDaysDS(td,2))==='soon' && dueLevel(addDaysDS(td,3))==='soon');
  ck('4~7일 → week', dueLevel(addDaysDS(td,4))==='week' && dueLevel(addDaysDS(td,7))==='week');
  ck('먼 미래 → far', dueLevel(addDaysDS(td,8))==='far' && dueLevel(addDaysDS(td,100))==='far');
  ck('마감 없음 → null', dueLevel(null)===null);
  // 렌더된 칩에 단계 클래스가 실제로 붙는지(오늘 마감 태스크)
  const w2 = boot(baseState({ tasks:[{ id:'x', title:'오늘마감', status:'next', priority:3, due:td, tags:[], createdAt:1, updatedAt:1 }] }));
  w2.$('.nav[data-view="today"]').click();
  const chip = w2.$$('.chip.due')[0];
  ck('렌더 칩에 due-d0 클래스', !!chip && chip.classList.contains('due-d0'));
  ck('런타임 에러 없음(마감 칩)', !getErr() && !w2.getErr());
}

// ───────────────────────── 23) 캘린더 완료 체크(캔슬아웃) ─────────────────────────
{
  section('캘린더 완료 체크');
  // 타임박스 블록: 체크 → 완료 + 취소선(done) 유지
  {
    const b = boot(baseState({ tasks:[{ id:'tb', title:'블록작업', status:'next', priority:3, block:{date:todayDS,start:480,duration:30}, tags:[], createdAt:1, updatedAt:1 }] }), { planview:'day' });
    b.$('.nav[data-view="plan"]').click();
    const blk = b.$('.block-card');
    ck('타임박스 블록 렌더', !!blk);
    ck('블록에 완료 체크 버튼', !!(blk && blk.querySelector('.bc-check')));
    blk.querySelector('.bc-check').click();
    const st = JSON.parse(b.window.localStorage.getItem('flowdo.state.v1'));
    ck('블록 체크 → 완료', st.tasks.find(x=>x.id==='tb').status==='done');
    ck('완료 블록 취소선 유지(.done)', !!b.$('.block-card.done'));
    ck('런타임 에러 없음(블록)', !b.getErr());
  }
  // '오늘 할 일' 풀: 체크 → 완료 + 취소선으로 남아 캘린더와 연동
  {
    const p = boot(baseState({ tasks:[{ id:'pt', title:'오늘마감일', status:'next', priority:2, due:todayDS, tags:[], createdAt:1, updatedAt:1 }] }), { planview:'day' });
    p.$('.nav[data-view="plan"]').click();
    const card = p.$$('.pool-task').find(c=>c.textContent.includes('오늘마감일'));
    ck('풀에 오늘 할 일 노출', !!card);
    ck('풀 항목 완료 체크 버튼', !!(card && card.querySelector('.pt-check')));
    card.querySelector('.pt-check').click();
    const st = JSON.parse(p.window.localStorage.getItem('flowdo.state.v1'));
    ck('풀 체크 → 완료', st.tasks.find(x=>x.id==='pt').status==='done');
    ck('완료해도 풀에 취소선 유지', !!p.$$('.pool-task.done').find(c=>c.textContent.includes('오늘마감일')));
    ck('런타임 에러 없음(풀)', !p.getErr());
  }
}

// ───────────────────────── 24) 오프라인 그레이스 (PWA 오프라인 사용) ─────────────────────────
{
  section('오프라인 그레이스');
  // 세션 확인 불가(테스트 환경 = supabase 라이브러리 로드 실패와 동일 경로) + 이전 로그인 기록 → 게이트 통과
  {
    const g = boot(baseState(), { lastAuth: { id: 'u-123', email: 'me@example.com', at: 1 } });
    const gate = g.$('#authGate');
    ck('이전 로그인 기록 → 게이트 통과', !!gate && !gate.classList.contains('show'));
    ck('확인중 상태 해제', !gate.classList.contains('checking'));
    ck('배지 = 오프라인', g.$('#syncBadge').textContent === '오프라인');
    ck('런타임 에러 없음(그레이스)', !g.getErr());
    // 명시적 로그아웃 → 기록 제거 + 게이트 복귀
    g.$('.nav[data-view="settings"]').click();
    const out = g.$('#cf-logout');
    ck('설정에 로그아웃 버튼', !!out);
    out.click();
    ck('로그아웃 → lastAuth 제거', g.window.localStorage.getItem('flowdo.lastAuth') === null);
    ck('로그아웃 → 게이트 다시 표시', gate.classList.contains('show'));
  }
  // 기록 없으면 기존대로 로그인 게이트 유지(그레이스 미적용)
  {
    const n = boot(baseState());
    ck('기록 없음 → 게이트 유지', n.$('#authGate').classList.contains('show'));
    ck('기록 없음 → 배지 로컬', n.$('#syncBadge').textContent !== '오프라인');
    ck('런타임 에러 없음(게이트)', !n.getErr());
  }
}

// ───────────────────────── 24-1) 세션 확인 실패도 그레이스 (온라인 표시인데 서버 도달 불가) ─────────────────────────
{
  section('세션 확인 실패 그레이스');
  // Supabase 스텁: getSession 동작만 주입하고 나머지는 무해한 껍데기.
  const stub = (getSession) => ({
    createClient: () => ({
      auth: {
        getSession,
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
        signOut: () => Promise.resolve({}),
        signInWithOAuth: () => Promise.resolve({}),
      },
      from: () => ({
        select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }), like: () => Promise.resolve({ data: [] }) }),
        upsert: row => ({select:()=>({maybeSingle:async()=>({data:{updated_at:row.updated_at},error:null})})}),
        delete: () => ({ in: () => Promise.resolve({}) }),
      }),
      channel: () => ({ on() { return this; }, subscribe() { return this; } }),
      removeChannel() {},
    }),
  });
  const la = { id: 'u-77', email: 'me@example.com', at: 1 };

  // 1) 토큰 만료 + 갱신 실패 → session:null. jsdom은 navigator.onLine=true라 예전 조건이면 막혔다.
  {
    const g = boot(baseState(), { lastAuth: la, supabase: stub(() => Promise.resolve({ data: { session: null }, error: { message: 'network' } })) });
    await sleep(30);
    ck('onLine=true 확인', g.window.navigator.onLine === true);
    ck('세션 없음 → 게이트 통과', !g.$('#authGate').classList.contains('show'));
    ck('배지 = 오프라인', g.$('#syncBadge').textContent === '오프라인');
    ck('런타임 에러 없음(만료)', !g.getErr());
  }
  // 2) getSession 자체가 거부 → 통과
  {
    const g = boot(baseState(), { lastAuth: la, supabase: stub(() => Promise.reject(new Error('failed to fetch'))) });
    await sleep(30);
    ck('거부 → 게이트 통과', !g.$('#authGate').classList.contains('show'));
    ck('런타임 에러 없음(거부)', !g.getErr());
  }
  // 3) 기록이 없으면 예전대로 게이트 유지 — 그레이스는 이 기기에서 로그인했던 계정에만 적용
  {
    const n = boot(baseState(), { supabase: stub(() => Promise.resolve({ data: { session: null }, error: null })) });
    await sleep(30);
    ck('기록 없음 → 게이트 유지', n.$('#authGate').classList.contains('show'));
    ck('기록 없음 → 확인중 해제', !n.$('#authGate').classList.contains('checking'));
  }
  // 4) 유효 세션이면 그레이스가 아니라 정상 로그인
  {
    const g = boot(baseState(), { lastAuth: la, supabase: stub(() => Promise.resolve({ data: { session: { user: { id: 'u-77', email: 'me@example.com' } } }, error: null })) });
    await sleep(30);
    ck('유효 세션 → 게이트 통과', !g.$('#authGate').classList.contains('show'));
    ck('유효 세션 → 배지 Google', g.$('#syncBadge').textContent === 'Google');
  }
  // 5) 응답이 영영 없어도(무한 대기) 타임아웃 후 통과 — 스피너에 갇히지 않는다
  {
    const g = boot(baseState(), { lastAuth: la, supabase: stub(() => new Promise(() => {})) });
    await sleep(100);
    ck('대기 중에는 확인중 유지', g.$('#authGate').classList.contains('checking'));
    await sleep(3200);
    ck('타임아웃 → 게이트 통과', !g.$('#authGate').classList.contains('show'));
    ck('타임아웃 → 배지 오프라인', g.$('#syncBadge').textContent === '오프라인');
  }
  // 6) 연결이 돌아오면 그레이스에서 자동 복구 ('online' 이벤트)
  {
    let n = 0;
    const g = boot(baseState(), { lastAuth: la, supabase: stub(() => {
      n++;
      return n === 1 ? Promise.resolve({ data: { session: null }, error: { message: 'x' } })
                     : Promise.resolve({ data: { session: { user: { id: 'u-77', email: 'me@example.com' } } }, error: null });
    }) });
    await sleep(30);
    ck('복구 전 배지 오프라인', g.$('#syncBadge').textContent === '오프라인');
    g.window.dispatchEvent(new g.window.Event('online'));
    await sleep(40);
    ck('online 복귀 → 배지 Google', g.$('#syncBadge').textContent === 'Google');
    ck('런타임 에러 없음(복구)', !g.getErr());
  }
  // 6) 그레이스 상태의 설정 화면: 다시 로그인·로그아웃 둘 다 제공
  {
    const g = boot(baseState(), { lastAuth: la, supabase: stub(() => Promise.resolve({ data: { session: null }, error: { message: 'x' } })) });
    await sleep(30);
    g.$('.nav[data-view="settings"]').click();
    ck('다시 로그인 버튼', !!g.$('#cf-google'));
    ck('로그아웃 버튼', !!g.$('#cf-logout'));
    g.$('#cf-logout').click();
    await sleep(20); // signOut()이 비동기라 게이트 갱신은 다음 틱
    ck('로그아웃 → 게이트 복귀', g.$('#authGate').classList.contains('show'));
    ck('로그아웃 → lastAuth 제거(스텁)', g.window.localStorage.getItem('flowdo.lastAuth') === null);
  }
}

// ───────────────────────── 25) 반복 할 일 ─────────────────────────
{
  section('반복 할 일');
  const { window: W } = boot(baseState());
  const N = W.nextRepeatDate;
  ck('매일 +1일', N('daily','2026-07-03')==='2026-07-04');
  ck('매주 +7일', N('weekly','2026-07-03')==='2026-07-10');
  ck('매월 +1개월', N('monthly','2026-07-03')==='2026-08-03');
  ck('매월 말일 클램프(1/31→2/28)', N('monthly','2026-01-31')==='2026-02-28');
  ck('매월 말일 클램프(3/31→4/30)', N('monthly','2026-03-31')==='2026-04-30');
  ck('반복 없음 → null', N(null,'2026-07-03')===null && N('bogus','2026-07-03')===null);
  // migrate 정규화는 동작으로 검증: 잘못된 repeat는 완료해도 다음 회차가 생기지 않아야 함
  const m = boot(baseState({ tasks:[{ id:'r', title:'루틴', status:'next', priority:3, repeat:'bogus', due:todayDS, tags:[], createdAt:1, updatedAt:1 }] }));
  m.$('.nav[data-view="today"]').click();
  m.$('.task .check').click();
  ck('migrate: 잘못된 repeat → 다음 회차 없음', JSON.parse(m.window.localStorage.getItem('flowdo.state.v1')).tasks.length===1);
  // 완료 → 다음 회차 자동 생성 + 실행 취소로 회수
  const w = boot(baseState({ tasks:[{ id:'w1', title:'주간보고', status:'next', priority:2, repeat:'weekly', due:todayDS,
    subtasks:[{id:'s1',title:'초안',done:true}], tags:[], createdAt:1, updatedAt:1 }] }));
  w.$('.nav[data-view="today"]').click();
  ck('편집 모달 반복 선택 존재', !!w.$('#f-repeat'));
  w.$('.task .check').click();
  let st = JSON.parse(w.window.localStorage.getItem('flowdo.state.v1'));
  const next = st.tasks.find(t=>t.id!=='w1');
  ck('완료 → 원본 done 유지', st.tasks.find(t=>t.id==='w1').status==='done');
  ck('다음 회차 생성(next)', !!next && next.status==='next');
  ck('다음 회차 마감 = +7일', next && next.due===w.window.addDaysDS(todayDS,7));
  ck('다음 회차 체크리스트 초기화', next && next.subtasks[0].done===false);
  ck('다음 회차도 반복 유지', next && next.repeat==='weekly');
  w.$('.toast-undo').click();
  st = JSON.parse(w.window.localStorage.getItem('flowdo.state.v1'));
  ck('실행 취소 → 미완료 복원', st.tasks.find(t=>t.id==='w1').status==='next');
  ck('실행 취소 → 생성 회차 회수+tombstone', st.tasks.length===1 && !!st.deletions[next.id]);
  ck('런타임 에러 없음(반복)', !w.getErr());
}

// ───────────────────────── 26) 블록 겹침 나란히 배치 ─────────────────────────
{
  section('블록 겹침 레인');
  const { window: W } = boot(baseState());
  const A = W.assignLanes;
  let r = A([{start:0,end:60},{start:60,end:120}]);
  ck('안 겹치면 lanes=1', r[0].lanes===1 && r[1].lanes===1);
  r = A([{start:0,end:60},{start:30,end:90}]);
  ck('겹치면 lanes=2·레인 상이', r[0].lanes===2 && r[1].lanes===2 && r[0].lane!==r[1].lane);
  r = A([{start:0,end:60},{start:30,end:90},{start:60,end:120}]);
  ck('체인 겹침 = 한 클러스터·레인 재사용', r.every(x=>x.lanes===2) && r[2].lane===0);
  const d = boot(baseState({ tasks:[
    { id:'b1', title:'블록1', status:'next', priority:3, block:{date:todayDS,start:540,duration:60}, tags:[], createdAt:1, updatedAt:1 },
    { id:'b2', title:'블록2', status:'next', priority:3, block:{date:todayDS,start:570,duration:60}, tags:[], createdAt:2, updatedAt:1 },
  ] }), { planview:'day' });
  d.$('.nav[data-view="plan"]').click();
  const cards = d.$$('.block-card');
  ck('겹친 블록 → lanes=2', cards.length===2 && cards.every(c=>c.dataset.lanes==='2'));
  ck('서로 다른 레인', cards[0].dataset.lane!==cards[1].dataset.lane);
  ck('너비 균등 분할(.laned + --lanes)', cards[0].classList.contains('laned') && cards[0].style.getPropertyValue('--lanes')==='2');
  const x = boot(baseState({
    tasks:[{ id:'b', title:'작업', status:'next', priority:3, block:{date:todayDS,start:600,duration:60}, tags:[], createdAt:1, updatedAt:1 }],
    events:[{ id:'e', title:'회의', start:570, duration:60, freq:'once', startDate:todayDS, endDate:todayDS, color:'#0d9488' }]
  }), { planview:'day' });
  x.$('.nav[data-view="plan"]').click();
  ck('일정+블록도 나란히', x.$('.event-card').dataset.lanes==='2' && x.$('.block-card').dataset.lanes==='2');
  ck('런타임 에러 없음(레인)', !d.getErr() && !x.getErr());
}

// ───────────────────────── 27) 실행 취소 토스트 ─────────────────────────
{
  section('실행 취소');
  const { $, window: W, getErr } = boot(baseState({ tasks:[{ id:'d1', title:'지울일', status:'next', priority:3, due:todayDS, tags:[], createdAt:1, updatedAt:1 }] }));
  $('.nav[data-view="today"]').click();
  $('.task [data-act="del"]').click();
  let st = JSON.parse(W.localStorage.getItem('flowdo.state.v1'));
  ck('삭제 + tombstone', st.tasks.length===0 && !!st.deletions.d1);
  ck('실행 취소 버튼 표시', !!$('.toast-undo'));
  $('.toast-undo').click();
  st = JSON.parse(W.localStorage.getItem('flowdo.state.v1'));
  ck('복원 + tombstone 해제', st.tasks.length===1 && !st.deletions.d1);
  $('.task .check').click();
  ck('완료도 실행 취소 표시', !!$('.toast-undo'));
  $('.toast-undo').click();
  st = JSON.parse(W.localStorage.getItem('flowdo.state.v1'));
  ck('완료 실행 취소 → next 복원', st.tasks[0].status==='next' && !st.tasks[0].completedAt);
  ck('런타임 에러 없음(undo)', !getErr());
}

// ───────────────────────── 28) 데이터 다이어트(보관) + 스냅샷 UI ─────────────────────────
{
  section('데이터 다이어트');
  const { window: W } = boot(baseState());
  const cutoff = W.parseDS(W.addMonthsDS(todayDS, -6)).getTime();
  const oldMs = W.parseDS(W.addMonthsDS(todayDS, -7)).getTime();
  // 순수함수 단위
  let sp = W.splitArchive(
    [ { id:'o', status:'done', completedAt:oldMs, updatedAt:1 },
      { id:'r', status:'done', completedAt:Date.now()-1000, updatedAt:1 },
      { id:'a', status:'next', updatedAt:1 } ],
    [ { id:'so', at:oldMs }, { id:'sd', date:W.addMonthsDS(todayDS,-8) }, { id:'sr', at:Date.now()-1000 } ],
    cutoff);
  ck('오래된 완료 → 보관 대상', sp.arcTasks.length===1 && sp.arcTasks[0].id==='o');
  ck('최근 완료·미완료는 유지', sp.keepTasks.length===2 && sp.keepTasks.every(t=>t.id!=='o'));
  ck('세션 at·date 기준 분리', sp.arcSessions.map(s=>s.id).sort().join()==='sd,so' && sp.keepSessions[0].id==='sr');
  ck('미완료는 아무리 오래돼도 보관 안 함', W.splitArchive([{id:'x',status:'next',updatedAt:1}],[],cutoff).arcTasks.length===0);
  const pt = W.pruneTombstones({ old: Date.now()-400*86400000, recent: Date.now()-1000 }, Date.now()-365*86400000);
  ck('오래된 tombstone 정리', !pt.old && !!pt.recent);
  // 일정 축(5년): 확정 종료된 것만, 종료 후 5년 지나면 보관
  const evCut = W.addMonthsDS(todayDS, -60);
  ck('eventEndDS: once=endDate, 무기한 정기=null',
    W.eventEndDS({freq:'once',startDate:'2020-01-01',endDate:'2020-01-02'})==='2020-01-02' &&
    W.eventEndDS({freq:'weekly',endMode:'date',endDate:'2020-06-01'})==='2020-06-01' &&
    W.eventEndDS({freq:'weekly',endMode:'never'})===null && W.eventEndDS({freq:'weekly',endMode:'count',count:10})===null);
  const spe = W.splitArchive([],[],cutoff,[
    { id:'e6y', title:'옛행사', freq:'once', startDate:W.addMonthsDS(todayDS,-72), endDate:W.addMonthsDS(todayDS,-72) },
    { id:'e1y', title:'작년행사', freq:'once', startDate:W.addMonthsDS(todayDS,-12), endDate:W.addMonthsDS(todayDS,-12) },
    { id:'inf', title:'무기한정기', freq:'weekly', days:[1], endMode:'never', startDate:'2018-01-01' },
    { id:'d6y', title:'옛정기', freq:'weekly', days:[1], endMode:'date', startDate:'2019-01-01', endDate:W.addMonthsDS(todayDS,-70) },
  ], evCut);
  ck('종료 5년 지난 일정만 보관', spe.arcEvents.map(e=>e.id).sort().join()==='d6y,e6y');
  ck('최근·무기한 일정 유지', spe.keepEvents.map(e=>e.id).sort().join()==='e1y,inf');
  // 통합: 부팅 스윕 → 본문에서 제거 + tombstone + 로컬 보관함 저장
  const b = boot(baseState({
    tasks: [
      { id:'oldDone', title:'옛완료', status:'done', priority:3, completedAt:oldMs, tags:[], createdAt:1, updatedAt:1 },
      { id:'newDone', title:'새완료', status:'done', priority:3, completedAt:Date.now()-1000, tags:[], createdAt:2, updatedAt:1 },
      { id:'act', title:'진행중', status:'next', priority:3, tags:[], createdAt:3, updatedAt:1 },
    ],
    sessions: [ { id:'sOld', taskId:'oldDone', date:'2025-01-01', duration:25, at:oldMs } ],
    events: [
      { id:'evOld', title:'옛행사', freq:'once', start:600, duration:60, startDate:'2019-03-01', endDate:'2019-03-01' },
      { id:'evNew', title:'작년행사', freq:'once', start:600, duration:60, startDate:W.addMonthsDS(todayDS,-12), endDate:W.addMonthsDS(todayDS,-12) },
      { id:'evInf', title:'무기한정기', freq:'weekly', days:[1], start:540, duration:60, endMode:'never', startDate:'2018-01-01' },
    ],
  }));
  const st = JSON.parse(b.window.localStorage.getItem('flowdo.state.v1'));
  ck('부팅 스윕: 오래된 완료 본문 제거', !st.tasks.some(t=>t.id==='oldDone'));
  ck('부팅 스윕: 최근 완료·진행중 유지', st.tasks.length===2);
  ck('부팅 스윕: 오래된 세션 제거', st.sessions.length===0);
  ck('부팅 스윕: 5년 지난 일정 제거·나머지 유지', !st.events.some(e=>e.id==='evOld') && st.events.length===2);
  ck('tombstone 기록(타 기기 전파)', !!st.deletions.oldDone && !!st.deletions.sOld && !!st.deletions.evOld);
  const arc = JSON.parse(b.window.localStorage.getItem('flowdo.archive.v1'));
  ck('로컬 보관함에 보존', arc.tasks[0].id==='oldDone' && arc.sessions[0].id==='sOld' && arc.events[0].id==='evOld' && arc.pendingSync===true);
  ck('런타임 에러 없음(스윕)', !b.getErr());
  // 끄기(keepMonths=0) → 정리 안 함
  const off = boot(baseState({
    settings: { focus:25, short:5, long:15, longEvery:4, keepMonths:0 },
    tasks: [ { id:'oldDone', title:'옛완료', status:'done', priority:3, completedAt:oldMs, tags:[], createdAt:1, updatedAt:1 } ],
  }));
  ck('끄기 → 보관 안 함', JSON.parse(off.window.localStorage.getItem('flowdo.state.v1')).tasks.length===1);
  // 설정 UI
  b.$('.nav[data-view="settings"]').click();
  ck('보관 기준 선택 존재', !!b.$('#dd-keep') && b.$('#dd-keep').value==='6');
  ck('보관함 다운로드 버튼', !!b.$('#dd-arc-dl'));
  ck('보관 현황 표시', b.$('#dd-status').textContent.includes('할 일 1개'));
  ck('스냅샷 안내 표시', b.$('#snap-box').textContent.includes('스냅샷'));
  b.$('#dd-keep').value='12'; b.$('#dd-keep').dispatchEvent(new b.window.Event('change'));
  ck('보관 기준 변경 저장', JSON.parse(b.window.localStorage.getItem('flowdo.state.v1')).settings.keepMonths===12);
  ck('런타임 에러 없음(설정)', !b.getErr());
}

// ───────────────────────── 29) GTD 카드 원탭 '오늘' (모바일 대안) ─────────────────────────
{
  section('GTD 오늘 버튼');
  const { $, $$, window: W, getErr } = boot(baseState({ tasks: [
    { id:'w', title:'대기일', status:'waiting', priority:3, tags:[], createdAt:1, updatedAt:1 },
    { id:'t', title:'이미오늘', status:'next', priority:3, due:todayDS, tags:[], createdAt:2, updatedAt:1 },
  ] }), { lastview: 'gtdboard' });
  const cardOf = title => $$('.gtdb-card').find(c=>c.textContent.includes(title));
  ck('카드에 오늘 버튼', !!cardOf('대기일').querySelector('.gc-today'));
  ck('이미 오늘이면 버튼 숨김', !cardOf('이미오늘').querySelector('.gc-today'));
  cardOf('대기일').querySelector('.gc-today').click();
  const st = JSON.parse(W.localStorage.getItem('flowdo.state.v1'));
  ck('탭 → 마감 오늘 + next 승격', st.tasks.find(x=>x.id==='w').due===todayDS && st.tasks.find(x=>x.id==='w').status==='next');
  ck('처리 후 버튼은 취소 동작', cardOf('대기일').querySelector('.gc-today').getAttribute('aria-label')==='오늘 할 일 취소');
  ck('런타임 에러 없음(GTD 오늘)', !getErr());
}

// ───────────────────────── 30) 완료 뷰 날짜별 그룹 ─────────────────────────
{
  section('완료 그룹');
  const now = Date.now();
  const { $, $$, getErr } = boot(baseState({
    tasks: [
      { id: 'd2', title: '사흘전 완료한 일', status: 'done', priority: 3, completedAt: now - 3 * 86400000, tags: [], createdAt: 1, updatedAt: 1 },
      { id: 'd1', title: '오늘 완료한 일', status: 'done', priority: 3, completedAt: now, tags: [], createdAt: 1, updatedAt: 1 },
    ],
  }));
  $('.nav[data-view="done"]').click();
  ck('런타임 에러 없음', !getErr());
  const heads = $$('.list-group-title');
  ck('그룹 헤더 2개', heads.length === 2);
  ck('첫 헤더 = 오늘', heads[0] && heads[0].textContent.includes('오늘'));
  ck('둘째 헤더 = M월 D일 형식', heads[1] && /\d{1,2}월 \d{1,2}일/.test(heads[1].textContent));
  ck('헤더에 완료 개수 표시', heads[0] && heads[0].querySelector('.lg-count') && heads[0].querySelector('.lg-count').textContent === '1');
  const titles = $$('.task-title').map(e => e.textContent);
  ck('오늘 완료 카드 존재', titles.some(t => t.includes('오늘 완료한 일')));
  ck('사흘전 완료 카드 존재', titles.some(t => t.includes('사흘전 완료한 일')));
  // 최신순: 오늘 그룹이 이전 날짜 그룹보다 먼저
  const html = $('#content').innerHTML;
  ck('오늘 그룹이 먼저(최신순)', html.indexOf('오늘 완료한 일') !== -1 && html.indexOf('오늘 완료한 일') < html.indexOf('사흘전 완료한 일'));
}

// ───────────────────────── 31) 검색 범위 칩 (전체|할 일|메모) ─────────────────────────
{
  section('검색 범위 칩');
  const { $, $$, getErr } = boot(baseState({
    tasks: [{ id: 't1', title: '회의 준비', status: 'next', priority: 3, notes: '', tags: [], createdAt: 1, updatedAt: 1 }],
    memos: [{ id: 'm1', title: '회의록', body: '논의 내용 정리', html: '', color: '', folderId: null, pinned: false, trashedAt: null, createdAt: 1, updatedAt: 1 }],
  }));
  $('.nav[data-view="search"]').click();
  ck('범위 칩 3개', $$('#searchScope button').length === 3);
  ck('기본 선택 = 전체', $('#searchScope button.sel') && $('#searchScope button.sel').dataset.s === 'all');
  const type = v => { const i = $('#searchInput'); i.value = v; i.dispatchEvent(new (i.ownerDocument.defaultView).Event('input', { bubbles: true })); };
  const txt = () => $('#searchResults').textContent;
  const chip = s => $$('#searchScope button').find(b => b.dataset.s === s);
  type('회의');
  ck('전체: 할 일 그룹 표시', $$('.search-group').some(g => g.textContent.includes('할 일')) && txt().includes('회의 준비'));
  ck('전체: 메모 그룹 표시', $$('.search-group').some(g => g.textContent.includes('메모')) && txt().includes('회의록'));
  chip('memo').click();
  ck('메모 선택: 할 일 그룹 숨김', !$$('.search-group').some(g => g.textContent.includes('할 일')) && !txt().includes('회의 준비'));
  ck('메모 선택: 메모 그룹 표시', $$('.search-group').some(g => g.textContent.includes('메모')) && txt().includes('회의록'));
  chip('task').click();
  ck('할 일 선택: 메모 숨김·할 일 표시', !txt().includes('회의록') && txt().includes('회의 준비'));
  chip('all').click();
  ck('전체 복귀: 둘 다 표시', txt().includes('회의 준비') && txt().includes('회의록'));
  ck('런타임 에러 없음', !getErr());
}

// ───────────────────────── 32) 풀 완료 노출 규칙 + 그룹 개수 분리 ─────────────────────────
{
  section('풀 완료 노출');
  const yMs = Date.now() - 86400000; // 어제 완료
  const { $, $$, getErr } = boot(baseState({ tasks: [
    { id:'yd', title:'어제완료한밀린일', status:'done', priority:3, due:fmt(new Date(yMs)), completedAt:yMs, tags:[], createdAt:1, updatedAt:1 },
    { id:'td', title:'오늘완료한일', status:'done', priority:3, due:todayDS, completedAt:Date.now(), tags:[], createdAt:2, updatedAt:1 },
    { id:'nx', title:'미완료다음일', status:'next', priority:3, tags:[], createdAt:3, updatedAt:1 },
  ] }), { planview:'day' });
  $('.nav[data-view="plan"]').click();
  const poolText = $('#pool').textContent;
  ck('어제 완료분은 오늘 풀에 없음', !poolText.includes('어제완료한밀린일'));
  ck('오늘 완료분은 취소선으로 남음', !!$$('.pool-task.done').find(c=>c.textContent.includes('오늘완료한일')));
  ck('그룹 개수 분리(.pg-count)', $$('.pool-group-title .pg-count').length>=1);
  // 그룹 개수는 미완료만 — '오늘 할 일'(완료 1개뿐)은 빈 카운트, '다음 할 일 (GTD)'는 1
  const headOf = label => $$('.pool-group-title').find(h=>h.textContent.includes(label));
  ck('전부 완료된 그룹은 숫자 숨김', headOf('오늘 할 일') && headOf('오늘 할 일').querySelector('.pg-count').textContent==='');
  ck('미완료 그룹은 남은 수 표시', headOf('다음 할 일') && headOf('다음 할 일').querySelector('.pg-count').textContent==='1');
  ck('런타임 에러 없음(풀 노출)', !getErr());
}

// ───────────────────────── 33) 짧은 블록 compact/tiny 레이아웃 ─────────────────────────
{
  section('짧은 블록 레이아웃');
  const { $, $$, getErr } = boot(baseState({
    tasks: [
      { id:'b60', title:'한시간블록', status:'next', priority:3, block:{date:todayDS,start:540,duration:60}, tags:[], createdAt:1, updatedAt:1 },
      { id:'b30', title:'삼십분블록', status:'next', priority:3, block:{date:todayDS,start:660,duration:30}, tags:[], createdAt:2, updatedAt:1 },
      { id:'b10', title:'아주짧은블록', status:'next', priority:3, block:{date:todayDS,start:780,duration:10}, tags:[], createdAt:3, updatedAt:1 },
    ],
    events: [ { id:'e30', title:'삼십분일정', start:900, duration:30, color:'#0d9488', freq:'once', startDate:todayDS, endMode:'never', days:[], interval:1 } ],
  }), { planview:'day' });
  $('.nav[data-view="plan"]').click();
  const blkOf = t => $$('.block-card').find(c=>c.textContent.includes(t));
  ck('60분 블록은 기본(두 줄)', blkOf('한시간블록') && !blkOf('한시간블록').classList.contains('compact'));
  ck('30분 블록 = compact', blkOf('삼십분블록') && blkOf('삼십분블록').classList.contains('compact') && !blkOf('삼십분블록').classList.contains('tiny'));
  ck('10분 블록 = tiny(제목만)', blkOf('아주짧은블록') && blkOf('아주짧은블록').classList.contains('tiny'));
  const ev = $$('.event-card').find(c=>c.textContent.includes('삼십분일정'));
  ck('30분 일정도 compact', !!ev && ev.classList.contains('compact'));
  ck('블록 title 툴팁(전문 확인)', blkOf('삼십분블록').title === '삼십분블록');
  ck('런타임 에러 없음(compact)', !getErr());
}

// ───────────────────────── 34) 사이드바 '오늘 할 일' 드롭 → next 승격 ─────────────────────────
{
  section('오늘 드롭 승격');
  const { $, window: W, getErr } = boot(baseState({ tasks: [
    { id:'ib1', title:'수집함카드', status:'inbox', priority:3, tags:[], createdAt:1, updatedAt:1 },
  ] }));
  const dt = { getData: () => 'ib1', setData: () => {} };
  const drop = new W.Event('drop', { bubbles: true }); drop.preventDefault = () => {}; drop.dataTransfer = dt;
  $('.nav[data-view="today"]').dispatchEvent(drop);
  const t = JSON.parse(W.localStorage.getItem('flowdo.state.v1')).tasks.find(x=>x.id==='ib1');
  ck('Inbox 드롭 → 다음 할일 승격', t.status==='next');
  ck('Inbox 드롭 → 마감 오늘', t.due===todayDS);
  ck('런타임 에러 없음(오늘 드롭)', !getErr());
}

// ───────────────────────── 35) 자동 규칙 순수함수(matchAutoRule) ─────────────────────────
{
  section('자동규칙 순수');
  const { window, getErr } = boot(baseState());
  const m = window.matchAutoRule;
  ck('런타임 에러 없음', !getErr());
  // 단일 매칭 값 반환
  const a = m('논문 리뷰 준비', [{ id:'r1', kw:'논문 리뷰', estimate:60, priority:2, weight:'focus' }]);
  ck('단일 매칭 estimate', a.estimate === 60);
  ck('단일 매칭 priority', a.priority === 2);
  ck('단일 매칭 weight', a.weight === 'focus');
  // 규칙 없음/매칭 없음 → {}
  ck('규칙 배열 아님 → {}', Object.keys(m('제목', null)).length === 0);
  ck('매칭 없음 → {}', Object.keys(m('그냥 할 일', [{ id:'r', kw:'회의', estimate:30 }])).length === 0);
  // 빈 kw 무시
  ck('빈 kw 무시', Object.keys(m('아무거나', [{ id:'r', kw:'   ', estimate:30 }])).length === 0);
  // 긴 키워드 우선(같은 필드 충돌)
  const b = m('논문 리뷰 준비', [
    { id:'s', kw:'논문', estimate:15 },
    { id:'l', kw:'논문 리뷰', estimate:60 },
  ]);
  ck('긴 키워드 우선', b.estimate === 60);
  // 필드별 병합(A는 estimate만, B는 priority만)
  const c = m('논문 리뷰 준비', [
    { id:'A', kw:'논문 리뷰', estimate:45 },
    { id:'B', kw:'준비', priority:1 },
  ]);
  ck('필드 병합 estimate', c.estimate === 45);
  ck('필드 병합 priority', c.priority === 1);
  // 무효값 무시
  const d = m('테스트', [{ id:'x', kw:'테스트', priority:9, estimate:'x', weight:'foo' }]);
  ck('무효 priority 무시', d.priority === undefined);
  ck('무효 estimate 무시', d.estimate === undefined);
  ck('무효 weight 무시', d.weight === undefined);
  // 대소문자 무시(영문)
  const e = m('Weekly REPORT', [{ id:'e', kw:'weekly report', priority:3 }]);
  ck('대소문자 무시 매칭', e.priority === 3);
}

// ───────────────────────── 36) 자동 규칙 빠른추가 통합 ─────────────────────────
{
  section('자동규칙 빠른추가');
  const rules = [{ id:'r1', kw:'논문 리뷰', estimate:60, priority:2, weight:'focus' }];
  const findTask = (win, title) => JSON.parse(win.localStorage.getItem('flowdo.state.v1')).tasks.find(x => x.title === title);
  const qa = (win, val) => {
    const inp = win.document.querySelector('#quickInput'); inp.value = val;
    inp.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  };
  // 기본 적용
  {
    const { window: w, getErr } = boot(baseState({ settings: { focus:25, short:5, long:15, longEvery:4, autoRules: rules } }));
    w.document.querySelector('.nav[data-view="today"]').click();
    qa(w, '논문 리뷰 준비');
    const t = findTask(w, '논문 리뷰 준비');
    ck('규칙 estimate 적용', t && t.estimate === 60);
    ck('규칙 priority 적용', t && t.priority === 2);
    ck('규칙 weight 적용', t && t.weight === 'focus');
    ck('런타임 에러 없음(기본)', !getErr());
  }
  // 비파괴: 사용자가 !1 지정 → priority 유지, 나머지 적용
  {
    const { window: w } = boot(baseState({ settings: { focus:25, short:5, long:15, longEvery:4, autoRules: rules } }));
    w.document.querySelector('.nav[data-view="today"]').click();
    qa(w, '논문 리뷰 !1');
    const t = findTask(w, '논문 리뷰');
    ck('사용자 priority 유지(!1)', t && t.priority === 1);
    ck('비파괴에도 estimate 적용', t && t.estimate === 60);
    ck('비파괴에도 weight 적용', t && t.weight === 'focus');
  }
  // 미매칭 → 기본값(priority 4, estimate null, weight null)
  {
    const { window: w } = boot(baseState({ settings: { focus:25, short:5, long:15, longEvery:4, autoRules: rules } }));
    w.document.querySelector('.nav[data-view="today"]').click();
    qa(w, '자료 정리');
    const t = findTask(w, '자료 정리');
    ck('미매칭 priority 4', t && t.priority === 4);
    ck('미매칭 estimate null', t && t.estimate === null);
    ck('미매칭 weight null', t && t.weight === null);
  }
  // autoRules 빈 배열 → 기존과 동일
  {
    const { window: w } = boot(baseState());
    w.document.querySelector('.nav[data-view="today"]').click();
    qa(w, '논문 리뷰 준비');
    const t = findTask(w, '논문 리뷰 준비');
    ck('규칙 없으면 priority 4', t && t.priority === 4);
    ck('규칙 없으면 estimate null', t && t.estimate === null);
    ck('규칙 없으면 weight null', t && t.weight === null);
  }
}

// ───────────────────────── 37) 자동 규칙 설정 UI ─────────────────────────
{
  section('자동규칙 설정UI');
  const { $, $$, window: w, getErr } = boot(baseState());
  $('.nav[data-view="settings"]').click();
  ck('런타임 에러 없음', !getErr());
  const card = $$('.task strong').find(s => s.textContent.includes('자동 규칙'));
  ck('자동 규칙 카드 존재', !!card);
  // 규칙 추가
  $('#rule-add').click();
  const st = () => JSON.parse(w.localStorage.getItem('flowdo.state.v1')).settings.autoRules;
  ck('규칙 추가 → 1개', st().length === 1);
  ck('빈 규칙 안내 사라짐', $('#rules-list .rule-row'));
  // 키워드 입력 (매 타자 저장 — input 이벤트)
  const kw = $('.rule-row .r-kw'); kw.value = '회의록'; kw.dispatchEvent(new w.Event('input', { bubbles: true }));
  ck('키워드 저장', st()[0].kw === '회의록');
  // 소요 입력
  const est = $('.rule-row .r-est'); est.value = '25'; est.dispatchEvent(new w.Event('input', { bubbles: true }));
  ck('소요 저장', st()[0].estimate === 25);
  // 우선순위 입력
  const pri = $('.rule-row .r-pri'); pri.value = '2'; pri.dispatchEvent(new w.Event('change', { bubbles: true }));
  ck('우선순위 저장', st()[0].priority === 2);
  // 에너지 입력
  const wt = $('.rule-row .r-wt'); wt.value = 'focus'; wt.dispatchEvent(new w.Event('change', { bubbles: true }));
  ck('에너지 저장', st()[0].weight === 'focus');
  // 빈 문자열/없음 → null
  est.value = ''; est.dispatchEvent(new w.Event('input', { bubbles: true }));
  ck('빈 소요 → null', st()[0].estimate === null);
  pri.value = ''; pri.dispatchEvent(new w.Event('change', { bubbles: true }));
  ck('없음 우선순위 → null', st()[0].priority === null);
  // [회귀] 편집 중이던 값이 '규칙 추가'로 목록 재렌더돼도 유지 (input 저장 덕분)
  const kw2 = $('.rule-row .r-kw'); kw2.value = '주간보고'; kw2.dispatchEvent(new w.Event('input', { bubbles: true }));
  const est2 = $('.rule-row .r-est'); est2.value = '40'; est2.dispatchEvent(new w.Event('input', { bubbles: true }));
  $('#rule-add').click(); // 목록 다시 그림
  ck('추가해도 기존 키워드 유지', st()[0].kw === '주간보고');
  ck('추가해도 기존 소요 유지', st()[0].estimate === 40);
  ck('추가해도 DOM에 값 유지', $$('.rule-row .r-kw')[0].value === '주간보고');
  ck('규칙 2개', st().length === 2);
  // 삭제(둘 다)
  $$('.rule-row .r-del')[1].click(); $('.rule-row .r-del').click();
  ck('규칙 삭제 반영', st().length === 0);
  ck('삭제 후 안내 문구', $('#rules-list').textContent.includes('등록된 규칙이 없습니다'));
  ck('런타임 에러 없음(끝)', !getErr());
  // [회귀] 입력 포커스 중엔 동기화 보류(render로 입력칸 파괴 방지) — 키워드 저장 유실의 근본 원인
  $('#rule-add').click();
  const kwIn = $('.rule-row .r-kw');
  ck('포커스 없을 때 sync 가능', w.syncBusy() === false);
  kwIn.focus();
  ck('입력칸 포커스 중 syncBusy=true', w.syncBusy() === true);
  kwIn.blur();
  ck('포커스 해제 시 sync 재개', w.syncBusy() === false);
}

// ───────────────────────── 38) 자동 규칙 다중 키워드 + durability ─────────────────────────
{
  section('자동규칙 다중키워드');
  const { window } = boot(baseState());
  const m = window.matchAutoRule, MS = window.mergeStates;
  const rule = [{ id:'r', kw:'논문 리뷰, Paper review, PaperReview', estimate:60, priority:2, weight:'focus' }];
  ck('한글 키워드 매칭', m('논문 리뷰 준비', rule).estimate === 60);
  ck('영문(공백 포함) 매칭', m('do Paper Review today', rule).priority === 2);
  ck('영문(붙여쓰기) 매칭', m('PAPERREVIEW 마감', rule).weight === 'focus');
  ck('여러 키워드 중 하나만 걸려도 됨', m('오늘 paper review', rule).estimate === 60);
  ck('아무 키워드도 없으면 미매칭', Object.keys(m('회의 준비', rule)).length === 0);
  // 매칭된 키워드가 더 긴 규칙 우선(다중 키워드 기준)
  const two = [{ id:'a', kw:'리뷰', estimate:15 }, { id:'b', kw:'x, 논문 리뷰', estimate:60 }];
  ck('매칭 키워드 길이로 우선', m('논문 리뷰 준비', two).estimate === 60);
  // durability: 규칙 없는(빈) 기기가 더 최신이어도 규칙 목록을 덮지 않음
  const withRules = { settings: { autoRules: rule }, updatedAt: 10 };
  const empty = { settings: { autoRules: [] }, updatedAt: 20 };
  ck('빈 규칙(newer)이 규칙 못 덮음', MS(withRules, empty).settings.autoRules.length === 1);
  ck('규칙 없는 기기가 오래돼도 유지', MS(empty, withRules).settings.autoRules.length === 1);
  const other = { settings: { autoRules: [{ id:'z', kw:'다른', estimate:5 }] }, updatedAt: 20 };
  ck('양쪽 규칙 있으면 newer 승', MS(withRules, other).settings.autoRules[0].kw === '다른');
}

// ───────────────────────── 뽀모도로: 백그라운드 정확도 + 조기 완료 ─────────────────────────
{
  section('뽀모도로 타이머');
  const { window: w, $, $$, getErr } = boot(baseState({}));
  ck('런타임 에러 없음', !getErr());
  const baseTitle = w.document.title;
  $('.nav[data-view="pomodoro"]').click();
  ck('PiP 미지원 환경엔 작은 창 버튼 없음', !$('#pomoPip'));
  ck('시작 전 완료 버튼 비활성', $('#pomoDone') && $('#pomoDone').disabled);

  $('#pomoToggle').click();
  ck('시작하면 만료 시각이 잡힌다', typeof w.__pomo.endAt === 'number');
  ck('진행 중 제목에 남은 시간', /집중/.test(w.document.title) && /\d\d:\d\d/.test(w.document.title));

  // 창을 내려 setInterval이 밀린 상황: 시계상 만료됐으면 다음 tick 한 번으로 따라잡아야 한다
  w.__pomo.endAt = Date.now() - 10;
  w.__pomoTick();
  const st = () => JSON.parse(w.localStorage.getItem('flowdo.state.v1'));
  ck('밀린 만큼 한 번에 완료 처리', w.__pomo.running === false && w.__pomo.mode === 'short');
  ck('세션 25분 기록', st().sessions.length === 1 && st().sessions[0].duration === 25);
  ck('멈추면 제목 복원', w.document.title === baseTitle);
  ck('휴식 모드엔 완료 버튼 없음', !$('#pomoDone'));
  ck('사이클 증가', w.__pomo.cycle === 1);
}
{
  section('뽀모도로 조기 완료');
  const { window: w, $, getErr } = boot(baseState({}));
  $('.nav[data-view="pomodoro"]').click();
  $('#pomoToggle').click();
  w.__pomo.endAt = Date.now() + (25 - 7) * 60 * 1000; // 7분 경과 지점
  w.__pomoTick();
  ck('경과가 생기면 완료 버튼 활성', !$('#pomoDone').disabled);
  $('#pomoDone').click();
  const st = JSON.parse(w.localStorage.getItem('flowdo.state.v1'));
  ck('실제 집중한 7분만 기록', st.sessions.length === 1 && st.sessions[0].duration === 7);
  ck('휴식으로 전환', w.__pomo.mode === 'short');
  ck('타이머 정지·만료시각 해제', w.__pomo.running === false && w.__pomo.endAt === null);
  ck('휴식 시간으로 리셋', w.__pomo.remaining === 5 * 60);
  ck('런타임 에러 없음', !getErr());
}
{
  section('뽀모도로 정지·복원');
  const { window: w, $ } = boot(baseState({}));
  $('.nav[data-view="pomodoro"]').click();
  const baseTitle = w.document.title;
  $('#pomoToggle').click();
  $('#pomoToggle').click(); // 일시정지
  ck('정지하면 만료시각 해제', w.__pomo.endAt === null);
  ck('정지하면 제목 복원', w.document.title === baseTitle);
  w.__pomo.remaining = 10 * 60;
  $('#pomoReset').click();
  const st = JSON.parse(w.localStorage.getItem('flowdo.state.v1'));
  ck('초기화는 세션을 남기지 않음', !st.sessions.length);
  ck('초기화 후 완료 버튼 비활성', $('#pomoDone').disabled);
}

// ───────────────────────── iOS 메모 Enter 판정(plainEnterLine) ─────────────────────────
// iOS 한글 키보드는 Quill이 가로챈 Enter를 모른 채 직전 음절을 계속 조합해 새 줄을 지운다(가나다⏎ㄹ → 가나다달).
// 일반 문단 Enter만 기본 동작에 맡기고, 블록 서식 줄과 수식키·조합 중 Enter는 Quill 처리를 유지하는지 고정한다.
{
  section('iOS 메모 Enter 판정');
  const { window, getErr } = boot(baseState());
  const p = window.plainEnterLine;
  ck('런타임 에러 없음', !getErr());
  ck('일반 문단 Enter → 기본 동작', p({ key:'Enter' }, {}) === true);
  ck('서식 없음(undefined) → 기본 동작', p({ key:'Enter' }, undefined) === true);
  ck('인라인 서식(굵게) 줄 → 기본 동작', p({ key:'Enter' }, { bold:true }) === true);
  ck('내용 있는 체크리스트 항목 → 기본 동작', p({ key:'Enter' }, { list:'unchecked' }, false) === true);
  ck('내용 있는 체크된 항목 → 기본 동작', p({ key:'Enter' }, { list:'checked' }, false) === true);
  ck('내용 있는 글머리 항목 → 기본 동작', p({ key:'Enter' }, { list:'bullet' }, false) === true);
  ck('빈 체크리스트 항목 → Quill 처리(목록 해제)', p({ key:'Enter' }, { list:'unchecked' }, true) === false);
  ck('빈 글머리 항목 → Quill 처리(목록 해제)', p({ key:'Enter' }, { list:'bullet' }, true) === false);
  ck('빈 일반 문단 → 기본 동작', p({ key:'Enter' }, {}, true) === true);
  ck('제목 줄 → Quill 처리', p({ key:'Enter' }, { header:1 }) === false);
  ck('들여쓴 항목 → 기본 동작', p({ key:'Enter' }, { list:'unchecked', indent:1 }, false) === true);
  ck('Shift+Enter → Quill 처리', p({ key:'Enter', shiftKey:true }, {}) === false);
  ck('조합 중 Enter → Quill 처리', p({ key:'Enter', isComposing:true }, {}) === false);
  ck('Enter 외 키 → 해당 없음', p({ key:'a' }, {}) === false);
  ck('이벤트 없음 → 해당 없음', p(null, {}) === false);
}

// ───────────────────────── 메모 주소 붙여넣기 ─────────────────────────
{
  const fixture=()=>baseState({memos:[{id:'paste-memo',title:'주소 기록',body:'앞교체뒤',html:'<p>앞교체뒤</p>',createdAt:1,updatedAt:1}]});
  const paste=(w,root,text,html='',items=[],files=[])=>{
    const e=new w.Event('paste',{bubbles:true,cancelable:true});
    Object.defineProperty(e,'clipboardData',{value:{items,files,getData:type=>type==='text/plain'?text:type==='text/html'?html:''}});
    root.dispatchEvent(e); return e;
  };
  const select=(w,node,start,end=start)=>{
    const range=w.document.createRange(); range.setStart(node,start); range.setEnd(node,end);
    const s=w.getSelection(); s.removeAllRanges(); s.addRange(range);
  };
  for(const quill of [false,true]){
    section(quill?'메모 링크 실제 Quill':'메모 링크 기본 에디터');
    const {window:w,$,getErr}=boot(fixture(),{lastview:'memo',quill});
    $('.memo-card-body').click();
    const q=quill?w.Quill.find($('.memo-quill')):null;
    const root=quill?$('.ql-editor'):$('#memoBody');
    ck('실제 요청한 에디터로 부팅', !!root && (!quill || (q && !$('#memoBody'))));
    const stored=()=>JSON.parse(w.localStorage.getItem('flowdo.state.v1')).memos.find(m=>m.id==='paste-memo');
    const reset=(value='앞교체뒤',attrs)=>{
      if(q){ q.setContents([{insert:value,attributes:attrs},{insert:'\n'}]); q.history.clear(); q.setSelection(1,2,'silent'); }
      else { root.innerHTML='<p>'+w.esc(value)+'</p>'; select(w,root.firstChild.firstChild,1,3); }
    };
    const url='https://example.test/read?a=1&b=2';
    reset();
    let updates=0, defaults=0, atBubble=false;
    if(q){
      const update=q.updateContents.bind(q), defaultPaste=q.clipboard.onPaste.bind(q.clipboard);
      q.updateContents=(...args)=>{ updates++; return update(...args); };
      q.clipboard.onPaste=(...args)=>{ defaults++; return defaultPaste(...args); };
    }
    root.addEventListener('paste',e=>{ atBubble=e.defaultPrevented; });
    const e=paste(w,root,url);
    ck('주소 paste 기본 동작 취소', e.defaultPrevented);
    ck('선택한 두 글자만 주소로 대체', root.textContent==='앞'+url+'뒤');
    ck('링크 하나와 정확한 목적지', root.querySelectorAll('a').length===1 && root.querySelector('a').getAttribute('href')===url);
    ck('링크 표시 텍스트 보존', root.querySelector('a').textContent===url);
    ck('새 탭 링크 안전 속성', root.querySelector('a').target==='_blank' && root.querySelector('a').rel==='noopener noreferrer');
    ck('HTML과 검색용 평문 함께 저장', stored().html.includes('<a ') && stored().body==='앞'+url+'뒤');
    if(q){
      ck('캡처 이후 버블에서 취소 확인, 중복 삽입 없음', atBubble && updates===1 && defaults===0);
      ck('선택 대체 후 커서는 주소 바로 뒤', q.getSelection().index===1+url.length && q.getSelection().length===0);
      q.history.undo(); ck('한 번 실행 취소로 원문 복원', q.getText()==='앞교체뒤\n');
    } else {
      const r=w.getSelection().getRangeAt(0), a=root.querySelector('a');
      ck('Range 폴백 커서가 링크 뒤로 이동', r.collapsed && r.startContainer===a.parentNode && r.startOffset===2);
      // execCommand 지원 브라우저에서 네이티브 삽입 경로를 택하는지도 고정한다.
      let cmd='';
      w.document.execCommand=(name,unused,html)=>{
        if(name!=='insertHTML') return false; cmd=name;
        const range=w.getSelection().getRangeAt(0), frag=range.createContextualFragment(html), last=frag.lastChild;
        range.deleteContents(); range.insertNode(frag); range.setStartAfter(last); range.collapse(true); return true;
      };
      reset(); paste(w,root,url);
      ck('네이티브 insertHTML 경로도 한 번 삽입', cmd==='insertHTML' && root.textContent==='앞'+url+'뒤' && root.querySelectorAll('a').length===1);
      delete w.document.execCommand;
    }
    reset(); paste(w,root,'www.example.test/docs');
    ck('www 주소는 HTTPS 링크', root.querySelector('a').getAttribute('href')==='https://www.example.test/docs' && root.querySelector('a').textContent==='www.example.test/docs');
    reset(); paste(w,root,'http://example.test/docs');
    ck('HTTP 주소도 링크', root.querySelector('a').getAttribute('href')==='http://example.test/docs');
    reset(); paste(w,root,'  '+url+'  ');
    ck('주변 공백은 보존하고 주소 문자만 링크', root.textContent==='앞  '+url+'  뒤' && root.querySelector('a').textContent===url);
    const hostile='https://example.test/?q="\'><img/src=x/onerror=1>&v=2';
    reset(); paste(w,root,hostile);
    ck('따옴표와 꺾쇠는 표시 텍스트, HTML 실행 없음', root.querySelector('a').textContent===hostile && !root.querySelector('img,script,[onerror]'));
    ck('특수문자 목적지는 URL 정규화값', root.querySelector('a').getAttribute('href')===new w.URL(hostile).href);
    for(const value of ['그냥 붙여넣는 글','참고 '+url,url+'\n'+url,'javascript:alert(1)','data:text/html,<script>alert(1)</script>','https://','https://example.test@evil.test','https://example.test/\tpath']){
      reset(); const before=root.innerHTML, n=defaults;
      const ev=paste(w,root,value);
      ck('비대상 기존 경로 유지: '+value.replace(/\s/g,' '), q ? defaults===n+1 && !root.querySelector('a') : !ev.defaultPrevented && root.innerHTML===before);
    }
    reset();
    const rich='<p><strong>서식 있는 글</strong> <em>유지</em></p>';
    const richEvent=paste(w,root,'서식 있는 글 유지',rich);
    ck('일반 HTML 붙여넣기 처리 유지', q ? !!root.querySelector('strong') && !!root.querySelector('em') : !richEvent.defaultPrevented);
    if(q){
      reset('앞교체뒤',{bold:true,italic:true}); paste(w,root,url);
      const f=q.getFormat(1,url.length);
      ck('Delta.compose가 기존 굵게와 기울임 유지', f.bold===true && f.italic===true && f.link===url);
      reset(); paste(w,root,url,'<p><strong>'+w.esc(url)+'</strong></p>');
      ck('주소 HTML 서식 보존하면서 링크 한 번 삽입', root.querySelectorAll('a').length===1 && !!root.querySelector('strong') && q.getText()==='앞'+url+'뒤\n');
      reset(); paste(w,root,url,'<h1>'+w.esc(url)+'</h1>');
      ck('HTML 끝 개행 없이 문장 중간에 삽입', q.getText()==='앞'+url+'뒤\n');
      ck('문서 끝 개행에는 링크 속성 없음', q.getContents().ops.some(op=>op.insert.includes('\n') && !op.attributes?.link));
      reset(); paste(w,root,url,'<p><span style="font-weight: bold; font-style: italic">'+w.esc(url)+'</span></p>');
      const spanFormat=q.getFormat(1,url.length);
      ck('장식 span의 인라인 서식과 링크 보존', spanFormat.bold===true && spanFormat.italic===true && spanFormat.link===url && q.getText()==='앞'+url+'뒤\n');
      reset(); paste(w,root,url,'<p>평문과 다른 HTML <strong>내용</strong></p>');
      ck('HTML과 평문 충돌 시 단독 주소만 한 번 삽입', q.getText()==='앞'+url+'뒤\n' && root.querySelectorAll('a').length===1);
      q.setContents([{insert:'앞교체뒤\n',attributes:{'code-block':true}}]); q.setSelection(1,2,'silent');
      const n=defaults; paste(w,root,url);
      ck('코드 블록은 기존 paste 유지', defaults===n+1 && !root.querySelector('a'));
      reset(); q.disable(); const before=q.getText(); const disabled=paste(w,root,url);
      ck('비활성 Quill에는 삽입하지 않음', !disabled.defaultPrevented && q.getText()===before); q.enable();
    }
    // 이미지와 주소가 공존해도 기존 이미지 처리만 실행한다. 파일 판독과 로딩만 결정적으로 대체한다.
    reset(); let reads=0;
    w.FileReader=class {readAsDataURL(){reads++;this.result='data:image/png;base64,AA==';this.onload();}};
    w.Image=class {set src(value){this.onerror();}};
    if(!q) w.document.execCommand=(name,unused,html)=>{if(name==='insertHTML'){const range=w.getSelection().getRangeAt(0);range.insertNode(range.createContextualFragment(html));return true;}return false;};
    const file=new w.File(['image'],'paste.png',{type:'image/png'});
    const imageEvent=paste(w,root,url,'',[{type:'image/png',getAsFile:()=>file}],[file]);
    ck('이미지와 주소 공존 시 이미지 우선', imageEvent.defaultPrevented && reads===1 && !!root.querySelector('img') && !root.querySelector('a'));
    if(!q) delete w.document.execCommand;
    reset(); paste(w,root,url);
    const savedState=JSON.parse(w.localStorage.getItem('flowdo.state.v1'));
    const again=boot(savedState,{lastview:'memo',quill}); again.$('.memo-card-body').click();
    const restored=again.$(quill?'.ql-editor a':'#memoBody a');
    ck('저장 후 재열기에도 링크와 안전 속성 유지', !!restored && restored.getAttribute('href')===url && restored.rel==='noopener noreferrer' && restored.target==='_blank');
    if(quill) await sleep(0); // 두 창의 MutationObserver가 문서 종료 전에 실행되도록 기다린다.
    ck('전체 paste와 재열기 런타임 에러 없음', !getErr() && !again.getErr());
    w.close(); again.window.close();
  }
  section('붙여넣는 웹 주소 판정');
  const {window:w}=boot(baseState());
  for(const value of ['',null,'example.test','ftp://example.test','mailto:a@example.test','//example.test','https://user:pass@example.test','https://example.test\n']) ck('안전한 단독 웹 주소만: '+String(value), w.pastedWebHref(value)===null);
  ck('대문자 HTTPS 허용과 목적지 정규화', w.pastedWebHref('HTTPS://EXAMPLE.TEST/docs')==='https://example.test/docs');
  w.close();
}

// ───────────────────────── 주간 다이어리 순수 로직 회귀 ─────────────────────────
{
  section('주간 다이어리 순수 로직');
  const w = boot(baseState()).window;

  // 주간 범위는 일요일 시작이며 월/연도 경계의 표기를 고정한다.
  const sameMonth = w.diaryRange('2026-06-07');
  ck('diaryRange 같은 달 일요일 시작', sameMonth.year === '2026' && sameMonth.label === '6월 7일 – 13일');
  const crossYear = w.diaryRange('2026-12-27');
  ck('diaryRange 연도 경계', crossYear.year === '2026 – 2027' && crossYear.label === '12월 27일 – 1월 2일');

  // 마감, TOP 3, 타임박스가 동시에 해당해도 같은 할 일은 한 행만 만든다.
  const agenda = w.diaryAgenda('2026-06-07', [
    { id: 'e1', title: '오후 일정', start: 600 },
    { id: 'e2', title: '종일 일정', allDay: true },
  ], [
    { id: 'both', title: '중복 조건', status: 'next', priority: 2, due: '2026-06-07', dueTime: '09:00', block: { date: '2026-06-07', start: 480 }, createdAt: 1 },
    { id: 'top', title: 'TOP 항목', status: 'next', priority: 3, createdAt: 2 },
    { id: 'other', title: '다른 날짜', status: 'next', priority: 1, due: '2026-06-08', createdAt: 3 },
  ], ['both', 'top']);
  ck('diaryAgenda 날짜 밖 할 일 제외', !agenda.some(row => row.task?.id === 'other'));
  ck('diaryAgenda 중복 조건은 한 행', agenda.filter(row => row.task?.id === 'both').length === 1);
  ck('diaryAgenda 마감/블록 겹침은 블록 시각 사용', agenda.find(row => row.task?.id === 'both')?.time === '08:00');
  ck('diaryAgenda 종일은 최우선, 다음 분 순 정렬', agenda[0]?.title === '종일 일정' && agenda[1]?.title === '중복 조건' && agenda[2]?.title === '오후 일정');
  ck('diaryAgenda TOP 항목은 빈 시각으로 끝에 배치', agenda.at(-1)?.task?.id === 'top' && agenda.at(-1)?.time === '');

  // 좌표는 각 지면의 고정 크기에 맞추고 영역 밖 입력은 가장자리로 제한한다.
  ck('diaryPoint 좌상단 원점', JSON.stringify(w.diaryPoint({ left: 10, top: 20, width: 100, height: 200 }, 10, 20)) === '[0,0]');
  ck('diaryPoint 우하단 고정 크기', JSON.stringify(w.diaryPoint({ left: 10, top: 20, width: 100, height: 200 }, 110, 220)) === '[724,912]');
  ck('diaryPoint 소수 첫째 자리 반올림', JSON.stringify(w.diaryPoint({ left: 0, top: 0, width: 3, height: 4 }, 1, 1)) === '[241.3,228]');
  ck('diaryPoint 영역 밖 좌표 클램프', JSON.stringify(w.diaryPoint({ left: 10, top: 20, width: 100, height: 200 }, -5, 250)) === '[0,912]');

  // 경로는 단일 점의 퇴화 방지와 중간점의 2차 곡선 처리를 보장한다.
  ck('diaryPath 단일 획 점에 최소 선분 추가', w.diaryPath([[4, 8]]) === 'M4,8l.01 0');
  ck('diaryPath 두 점은 직선', w.diaryPath([[1, 2], [5, 6]]) === 'M1,2L5,6');
  ck('diaryPath 세 점은 중간 제어점과 중점 곡선', w.diaryPath([[0, 0], [4, 8], [8, 0]]) === 'M0,0Q4 8 6 4L8,0');

  // 일기 자료는 ID별 최신 항목을 택하고 삭제 시각이 항목 변경보다 같거나 늦으면 제거한다.
  const mergedDiary = w.mergeStates(
    { updatedAt: 10, weeklyGoals: [{ id: 'g1', text: '옛 목표', updatedAt: 1 }, { id: 'g2', text: '유지 목표', updatedAt: 2 }], diaryNotes: [{ id: 'n1', text: '로컬 메모', updatedAt: 3 }, { id: 'n2', text: '삭제 대상', updatedAt: 4 }] },
    { updatedAt: 20, weeklyGoals: [{ id: 'g1', text: '새 목표', updatedAt: 5 }, { id: 'g3', text: '원격 목표', updatedAt: 6 }], diaryNotes: [{ id: 'n1', text: '원격 메모', updatedAt: 7 }, { id: 'n3', text: '추가 메모', updatedAt: 8 }], deletions: { n2: 4 } }
  );
  ck('weeklyGoals ID 중복은 최신 updatedAt 선택', mergedDiary.weeklyGoals.find(x => x.id === 'g1')?.text === '새 목표' && mergedDiary.weeklyGoals.filter(x => x.id === 'g1').length === 1);
  ck('weeklyGoals 양쪽 고유 항목 보존', mergedDiary.weeklyGoals.some(x => x.id === 'g2') && mergedDiary.weeklyGoals.some(x => x.id === 'g3'));
  ck('diaryNotes 충돌 최신 항목과 양쪽 고유 항목 병합', mergedDiary.diaryNotes.find(x => x.id === 'n1')?.text === '원격 메모' && mergedDiary.diaryNotes.some(x => x.id === 'n3'));
  ck('diaryNotes tombstone 시각과 같은 항목 제거', !mergedDiary.diaryNotes.some(x => x.id === 'n2'));
  w.close();
}

// ───────────────────────── 주간 다이어리 UI ─────────────────────────
{
  section('주간 다이어리');
  const task = { id:'wg-task', title:'기존 목표 할 일', status:'next', priority:2, due:null, tags:[], createdAt:1, updatedAt:1 };
  const { $, $$, window:w, getErr } = boot(baseState({
    tasks:[task], weeklyGoals:[], diaryNotes:[],
    events:[{id:'wg-event',title:'주간 다이어리 일정',start:600,duration:60,color:'#0d9488',freq:'once',startDate:todayDS,endDate:todayDS}],
  }), { lastview:'diary' });
  const week = w.startOfWeekDS(todayDS);
  ck('주간 다이어리 화면으로 시작', !!$('.diary') && $('.diary').getAttribute('aria-label')==='주간 다이어리');
  ck('이번 주 7일 표시', $$('.diary-day').length===7);

  $('.diary-add').click();
  let popup=$('.goal-picker'), input=popup.querySelector('input');
  input.value='기존 목표'; input.dispatchEvent(new w.Event('input',{bubbles:true}));
  ck('기존 할 일 검색 결과 표시', $$('.diary-choices button').some(b=>b.textContent.includes('기존 목표 할 일')));
  $$('.diary-choices button')[0].click();
  let saved=JSON.parse(w.localStorage.getItem('flowdo.state.v1'));
  ck('기존 할 일을 목표에 연결', saved.weeklyGoals.some(g=>g.taskId==='wg-task'&&g.week===week));
  ck('목표를 연결해도 기존 마감일과 우선순위 유지',saved.tasks.some(t=>t.id==='wg-task' && t.due===null && t.priority===2));
  $('.diary-add').click(); popup=$('.goal-picker'); input=popup.querySelector('input');
  input.value='기존 목표 할 일'; input.dispatchEvent(new w.Event('input',{bubbles:true}));
  ck('이미 연결된 할 일은 검색 선택지에서 제외', !$$('.diary-choices button').length);
  input.value='기존 목표 할 일'; popup.querySelector('.diary-new button').click();
  saved=JSON.parse(w.localStorage.getItem('flowdo.state.v1'));
  ck('동일 할 일 재추가로 중복 연결되지 않음', saved.weeklyGoals.filter(g=>g.taskId==='wg-task'&&g.week===week).length===1);

  const goalCheck=$('.diary-goal .diary-check'); goalCheck.click();
  saved=JSON.parse(w.localStorage.getItem('flowdo.state.v1'));
  ck('목표 체크로 연결된 할 일 완료 처리', saved.tasks.find(t=>t.id==='wg-task').status==='done');
  $('.diary-goal .diary-check').click();
  saved=JSON.parse(w.localStorage.getItem('flowdo.state.v1'));
  ck('체크 해제로 연결된 할 일 미완료 복원', saved.tasks.find(t=>t.id==='wg-task').status!=='done');
  $('.diary-unlink').click();
  saved=JSON.parse(w.localStorage.getItem('flowdo.state.v1'));
  ck('목표 빼기는 연결만 해제', !saved.weeklyGoals.some(g=>g.taskId==='wg-task') && saved.tasks.some(t=>t.id==='wg-task'));
  ck('목표 연결 해제에 실행 취소 제공', !!$('.toast-undo'));
  $('.toast-undo').click();
  saved=JSON.parse(w.localStorage.getItem('flowdo.state.v1'));
  ck('실행 취소로 목표 연결 복원', saved.weeklyGoals.some(g=>g.taskId==='wg-task'&&g.week===week));

  $('.diary-add').click(); popup=$('.goal-picker'); input=popup.querySelector('input');
  const composingInput=input;
  input.dispatchEvent(new w.CompositionEvent('compositionstart',{bubbles:true}));
  input.value='새 주간 목표'; input.dispatchEvent(new w.Event('input',{bubbles:true}));
  ck('IME 조합 입력 요소 유지', $('.goal-picker input')===composingInput);
  const enter=opts=>input.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Enter',bubbles:true,...opts}));
  enter({isComposing:true}); enter({keyCode:229});
  ck('한글 조합 Enter와 Safari 229 모두 추가하지 않음', $('.goal-picker input')===input && $$('.diary-goal').length===1);
  input.dispatchEvent(new w.CompositionEvent('compositionend',{bubbles:true}));
  enter({});
  saved=JSON.parse(w.localStorage.getItem('flowdo.state.v1'));
  ck('새 목표 추가 시 할 일과 주간 연결 생성', saved.weeklyGoals.some(g=>saved.tasks.some(t=>t.id===g.taskId&&t.title==='새 주간 목표')));

  const note=$('#diaryNote'); note.value='이번 주 기록'; note.dispatchEvent(new w.Event('input',{bubbles:true}));
  saved=JSON.parse(w.localStorage.getItem('flowdo.state.v1'));
  ck('주간 리뷰 메모와 다이어리 분리',!saved.weekNotes[week]);
  ck('주간 메모 저장', saved.diaryNotes.some(n=>n.id==='dn:'+week&&n.text==='이번 주 기록'));
  $('#diaryNext').click();
  ck('다른 주에는 이번 주 목표 없음', !$('.diary-goal'));
  ck('주간 메모가 주별로 분리됨', $('#diaryNote').value==='');
  $('#diaryNote').value='다음 주 기록'; $('#diaryNote').dispatchEvent(new w.Event('input',{bubbles:true}));
  $('#diaryPrev').click();
  ck('이전 주 이동 및 해당 주 메모 복원', !!$(`.diary-day[data-date="${week}"]`) && $('#diaryNote').value==='이번 주 기록');
  $('#diaryMore').click();
  $$('.diary-menu button').find(b=>b.textContent.includes('타임박스')).click();
  ck('주간 시간표 이동 후 다이어리 화면 종료', !$('.diary') && $$('.wk-col').length===7);
  $('.nav[data-view="diary"]').click();
  ck('다른 화면에서 다이어리로 재진입', !!$('.diary'));
  const eventButton=$$('.diary-entry-title').find(b=>b.textContent.includes('주간 다이어리 일정'));
  eventButton.click();
  ck('다이어리 일정 선택 시 이벤트 편집 모달 표시', $('#eventOverlay').classList.contains('show'));
  $('#evCancelBtn').click();
  ck('이벤트 모달 닫은 뒤 다이어리로 복귀', !$('#eventOverlay').classList.contains('show') && !!$('.diary'));
  ck('주간 다이어리 UI 런타임 에러 없음', !getErr());
  w.close();
}

{
  section('다이어리 지우개와 잘린 획');
  const { window:w, $, $$, getErr }=boot(baseState(),{lastview:'diary'});
  const cut=w.cutDiaryLine([[0,0],[100,0]],100,0,2,1,10);
  ck('샘플 사이의 교점은 화면 배율로 계산',JSON.stringify(cut)==='[[[0,0],[45,0]],[[55,0],[100,0]]]');
  ck('같은 자리를 다시 지워도 점이 생기지 않음',cut.every(points=>w.cutDiaryLine(points,100,0,2,1,10)===null));
  const repeatCut=p=>w.cutDiaryLine(p,440.315,1,1.796,1,10.00125);
  ck('소수 배율에서 같은 곳을 두 번 지워도 양쪽 조각을 보존',repeatCut([[0,1],[270,1]]).every(p=>repeatCut(p)===null));
  ck('한 점짜리 획과 멀리 떨어진 획 구별',w.cutDiaryLine([[50,20]],50,20,1,1,10).length===0 && !w.cutDiaryLine([[30,20]],50,20,1,1,10));
  const layer=$('.diary-ink');
  layer.getBoundingClientRect=()=>new w.DOMRect(0,0,724,912);
  const pointer=(type,x,y,kind='touch',id=1)=>{
    const e=new w.MouseEvent('pointer'+type,{bubbles:true,cancelable:true,button:0,clientX:x,clientY:y});
    Object.defineProperties(e,{pointerId:{value:id},pointerType:{value:kind}});
    layer.dispatchEvent(e);
  };
  const paths=()=>$$('.diary-ink path').map(n=>n.getAttribute('d'));
  $('[data-tool=pen]').click();
  pointer('down',100,150,'pen'); pointer('up',500,150,'pen');
  const original=paths()[0];
  $('[data-tool=eraser]').click();
  ck('두 지우개 모드와 필기 한 번에 지우기 표시',$('#diaryClearLabel').textContent==='필기 한 번에 지우기' &&
    $$('.diary-eraser button').map(b=>b.textContent).join('/')==='완료/획 지우기/일부 지우기/주간 일정/목표와 메모/전체');
  const panel=$('.diary-eraser');
  for(const mode of ['part','stroke','part']){
    panel.querySelector('[data-erase='+mode+']').click();
    ck(mode+' 선택 후 같은 지우개 창에서 설정 계속',panel.isConnected && $('.diary-eraser')===panel &&
      $$('.diary-erase-modes [aria-pressed=true]').length===1 &&
      $('.diary-erase-modes [aria-pressed=true]').dataset.erase===mode && $('button[data-tool=eraser]').dataset.erase===mode);
  }
  panel.querySelector('.diary-tool-done').click();
  ck('완료하면 일부 지우기 상태로 창만 닫힘',!$('.diary-popup') && $('.diary').dataset.tool==='eraser' && !w.syncBusy());
  pointer('down',300,150); pointer('up',300,150);
  const split=paths();
  ck('손가락 일부 지우기로 가운데만 지움',split.length===2 && split[0].startsWith('M100,150L28') && split[1].startsWith('M31') && split[1].endsWith('L500,150'));
  $('[data-tool=undo]').click();
  ck('일부 지우기 취소 한 번에 원본 복구',paths().length===1 && paths()[0]===original);
  $('[data-tool=redo]').click();
  ck('다시 실행 시 두 조각만 유지',JSON.stringify(paths())===JSON.stringify(split));
  $('button[data-tool=eraser]').click(); $('.diary-eraser [data-erase=stroke]').click();
  pointer('down',150,154); pointer('cancel',150,154);
  ck('지우는 중 포인터 취소 시 획 유지',paths().length===2 && !$('.diary-ink path').style.opacity);
  pointer('down',150,100);pointer('up',150,220);
  ck('한 번에 선을 건너뛰는 빠른 지우기는 닿은 조각만 삭제',paths().length===1 && paths()[0]===split[1]);
  pointer('down',380,154,'pen');pointer('up',380,154,'pen');
  ck('펜촉이 얇은 선에서 4px 떨어져도 지움',paths().length===0);
  $('[data-tool=undo]').click();
  $('.diary-scroll').getBoundingClientRect=()=>new w.DOMRect(0,0,724,130);
  pointer('down',390,70);pointer('up',390,190);
  ck('확대한 지면 밖 도구 모음으로 드래그해도 가려진 획은 유지',paths().length===1);
  const edge=w.diaryStrokeLine({points:[[724,0],[724,700],[724,710]]},2,2);
  ck('경계에서 일부 지우기 후에도 모든 보간 좌표가 지면 안에 있음',edge.length>3&&edge.every(([x,y])=>x<=724&&y<=912));
  ck('두 지우개 런타임 오류 없음',!getErr());
  w.close();
}

{
  section('다이어리 필기 한 번에 지우기');
  const ds='2026-06-17', key='flowdo.diary.ink.v1:local:day:'+ds;
  const pen={id:'pen',side:0,at:1,width:2,marker:false,color:'#173864',points:[[20,30],[40,50]]};
  const marker={...pen,id:'highlighter',side:1,at:2,width:12,marker:true};
  const star={id:'star',side:0,at:3,emoji:'⭐',size:50,x:50,y:80,angle:45};
  const {window:w,$,$$,getErr}=boot(baseState({diaryNotes:[{id:'dn:day:'+ds,text:'남겨 둘 메모'}]}),{lastview:'diary'});
  w.localStorage.setItem(key,JSON.stringify([pen,marker,star]));
  w.localStorage.setItem('flowdo.diary.ink.v1:local:day:2026-06-18',JSON.stringify([pen]));
  $('.diary-range').click(); $('.date-picker input').value=ds;
  $('.date-picker input').dispatchEvent(new w.Event('change')); $('[data-mode=day]').click();
  const tool=t=>$('button[data-tool='+t+']').click(), saved=()=>JSON.parse(w.localStorage.getItem(key));
  const clear=side=>$('[data-clear-ink="'+side+'"]');
  const paths=()=>$$('.diary-ink path').map(n=>n.outerHTML).join('');
  const before=paths();
  tool('eraser'); $('[data-erase=part]').click(); $('.diary-tool-done').click(); tool('eraser');
  ck('지우개를 다시 열면 일부 지우기가 선택됨',$('.diary-erase-modes [aria-pressed=true]').dataset.erase==='part');
  let allPrompt;
  w.confirm=msg=>{ allPrompt=msg; return false; };
  clear('all').click();
  ck('전체 지우기는 현재 두 영역을 명시',allPrompt.startsWith('현재 보기의 두 영역에서'));
  ck('취소 시 양쪽 필기와 취소 기록 유지',paths()===before && saved().length===3 && $('[data-tool=undo]').disabled);
  w.confirm=()=>true;
  clear('all').click();
  ck('펜과 형광펜만 지우고 스티커와 메모 유지',!paths() && JSON.stringify(saved())===JSON.stringify([star]) &&
    $('.diary-ink text').textContent===star.emoji && $('#diaryNote').value==='남겨 둘 메모');
  ck('선택한 지우개 모드 유지',!$('.diary-eraser') && $('button[data-tool=eraser]').dataset.erase==='part');
  tool('eraser');
  ck('스티커만 남았을 때 세 범위 모두 비활성화',$$('[data-clear-ink]:disabled').length===3);
  $('.toast-undo').click();
  ck('알림의 실행 취소 한 번으로 원래 두 획과 순서 복원',paths()===before && $$('.diary-ink path').length===2 &&
    $('.diary-left .diary-ink').lastElementChild.dataset.id===star.id && $('[data-tool=undo]').disabled);
  tool('redo');
  ck('다시 실행 시 필기만 삭제',!paths() && saved().length===1);
  tool('undo');
  ck('도구 모음에서도 한 번에 복원',paths()===before);
  for(const [side,name] of ['시간표','목표, 할 일, 메모'].entries()){
    const other=1-side, keep=[pen,marker][other];
    tool('eraser');
    let prompt;
    w.confirm=msg=>{ prompt=msg; return false; };
    clear(side).click();
    ck(name+'만 확인하고 취소하면 양쪽 필기 유지',clear(side).textContent===name && prompt.startsWith(name+' 영역') && paths()===before);
    w.confirm=()=>true;
    clear(side).click();
    ck(name+'만 지우면 반대쪽 획과 스티커 유지',saved().length===2 && saved().some(item=>item.id===keep.id) &&
      saved().some(item=>item.id===star.id) && $$('.diary-ink path').length===1 && $('.diary-ink path').dataset.id===keep.id);
    tool('eraser');
    ck(name+'에 필기가 없으면 해당 버튼만 비활성화',clear(side).disabled && !clear(other).disabled && !clear('all').disabled);
    tool('undo');
    ck(name+' 지우기 한 번에 복원',paths()===before && $('[data-tool=undo]').disabled);
    tool('redo');
    ck(name+' 다시 실행도 같은 범위만 삭제',saved().length===2 && $('.diary-ink path').dataset.id===keep.id);
    tool('undo');
  }
  tool('eraser'); clear('all').click();
  $('#diaryNext').click();
  $('.toast-undo').click();
  ck('이전 알림으로 다른 날짜의 필기가 바뀌지 않음',$$('.diary-ink path').length===1 && !$('.toast-undo'));
  $('#diaryPrev').click();
  ck('다시 연 날짜에는 스티커만 남음',!paths() && $('.diary-ink text').textContent===star.emoji && !getErr());
  tool('select'); $('[data-mode=month]').click(); tool('eraser');
  ck('월간 지우기 범위는 달력과 목표 및 메모',clear(0).textContent==='월간 달력' && clear(1).textContent==='목표와 메모');
  w.close();
}

{
  section('지우개 크기와 실제 삭제 범위');
  const {window:w,$,$$,getErr}=boot(baseState(),{lastview:'diary',penSettings:{eraserSize:0}});
  let now=1000;
  w.performance.now=()=>now;
  const layer=$('.diary-ink'), tool=t=>$('button[data-tool='+t+']').click();
  layer.getBoundingClientRect=()=>new w.DOMRect(0,0,724,912);
  const point=(type,x,y,kind='pen')=>{
    const e=new w.MouseEvent('pointer'+type,{bubbles:true,cancelable:true,clientX:x,clientY:y});
    Object.defineProperties(e,{pointerId:{value:1},pointerType:{value:kind}});
    layer.dispatchEvent(e);
  };
  const size=n=>{
    const slider=$('[data-eraser-size]');
    slider.value=n;
    slider.dispatchEvent(new w.Event('input'));
  };
  const ink=()=>$$('.diary-ink path').map(n=>n.getAttribute('d'));
  tool('pen'); point('down',100,200); point('up',500,200);
  const original=ink()[0];
  tool('eraser');
  ck('범위 밖 지우개 설정은 기본 지름 20px로 복구',$('[data-eraser-size]').value==='20');
  size(6);
  ck('슬라이더와 미리보기 크기가 함께 변경',$('.diary-eraser-preview i').style.width==='6px' &&
    $('.diary-eraser output').textContent==='6px');
  point('down',300,210);point('up',300,210);
  ck('작은 획 지우개는 근처의 선을 지우지 않음',ink()[0]===original);
  tool('eraser');size(40);point('down',300,210);
  ck('실제 지우개 표시와 설정 지름 일치',$('.diary-eraser-ring').style.width==='40px' &&
    $('.diary-eraser-ring').style.height==='40px');
  point('up',300,210);
  ck('같은 위치에서 큰 획 지우개는 선 삭제',ink().length===0 && $('.diary-eraser-ring').hidden);
  tool('undo');tool('eraser');
  ck('다시 열면 선택한 크기 유지',$('[data-eraser-size]').value==='40' &&
    w.localStorage.getItem('flowdo.diary.eraserSize')==='40');
  $('.diary-eraser [data-erase=part]').click();
  now+=300; // 펜을 뗀 직후의 손바닥 차단 시간이 지난 뒤 의도적으로 터치한다.
  point('down',300,200,'touch');point('up',300,200,'touch');
  ck('손가락 일부 지우기도 설정한 반지름과 펜 굵기에 맞춰 자름',
    ink().join()==='M100,200L278.75,200,M321.25,200L500,200');
  tool('undo');
  ck('지우개 크기 변경 후에도 원본 복원',ink()[0]===original && !getErr());
  w.close();
}

{
  section('올가미로 손글씨 선택, 색 변경과 이동');
  const ds='2026-06-17', key='flowdo.diary.ink.v1:local:day:'+ds;
  const {window:w,$,$$,getErr}=boot(baseState(),{lastview:'diary',ipad:true,penSettings:{colors:'["#af7123"]'}});
  const pen={id:'pen',side:0,at:1,width:2,marker:false,linear:true,color:'#173864',points:[[100,100],[120,110]],pressures:[.4,.7]};
  const dot={...pen,id:'dot',at:2,points:[[105,120]],pressures:[.3],engine:'perfect-freehand'};
  const high={id:'high',side:0,at:3,width:12,marker:true,color:'#f8d439',points:[[100,130],[120,130]]};
  const across={...pen,id:'across',at:4,points:[[110,90],[170,90]]};
  const sticker={id:'star',side:0,at:5,emoji:'⭐',x:110,y:110,size:38,angle:0};
  const right={...pen,id:'other',at:6,side:1};
  const initial=[pen,dot,high,across,sticker,right];
  ck('면적 없는 대각선은 위의 점을 선택하지 않음',
    !w.diaryLassoIds(initial,0,[[85,100],[105,120],[125,140]]).length);
  const notch=[[50,50],[100,50],[100,100],[130,100],[130,50],[200,50],[200,180],[50,180]];
  ck('오목한 올가미 밖을 가로지르는 선과 빈 구역의 점 제외',
    w.diaryLassoIds([{...pen,points:[[70,80],[170,80]]},{...dot,points:[[115,70]]},high],0,notch).join()==='high');
  w.localStorage.setItem(key,JSON.stringify(initial));
  $('.diary-range').click(); $('.date-picker input').value=ds;
  $('.date-picker input').dispatchEvent(new w.Event('change')); $('[data-mode=day]').click();
  const tool=t=>$('button[data-tool='+t+']').click(), saved=()=>JSON.parse(w.localStorage.getItem(key));
  const layers=$$('.diary-ink');
  layers.forEach((layer,i)=>layer.getBoundingClientRect=()=>new w.DOMRect(i*724,0,724,912));
  const trace=(points,side=0,kind='pen',end='up')=>points.forEach(([x,y],i)=>{
    const type=i===0?'down':i===points.length-1?end:'move';
    const e=new w.MouseEvent('pointer'+type,{bubbles:true,cancelable:true,clientX:x,clientY:y});
    Object.defineProperties(e,{pointerId:{value:2},pointerType:{value:kind}});
    layers[side].dispatchEvent(e);
  });
  const loop=[[80,75],[140,75],[140,145],[80,145],[80,75]];
  tool('lasso');
  trace(loop,0,'touch'); trace(loop,0,'pen','cancel');
  ck('펜 전용에서 손 터치와 취소된 올가미 무시',!$('.diary-lasso') && !w.syncBusy() && $('[data-tool=undo]').disabled);
  trace(loop);
  ck('같은 지면에서 완전히 둘러싼 펜, 점, 형광펜만 선택',
    $$('.diary-ink .chosen').map(n=>n.dataset.id).join()==='pen,dot,high' && $('.diary-lasso-info').textContent==='3획 선택');
  ck('선택만으로 저장과 실행 취소 기록을 변경하지 않음',JSON.stringify(saved())===JSON.stringify(initial) && $('[data-tool=undo]').disabled);
  tool('color');
  ck('선택 색상은 기본색, 저장한 색, 직접 선택을 제공하고 굵기는 유지',
    $$('.diary-popup [data-color]').length===13 && $('.diary-popup input[type=color]') && !$('[data-width]') &&
    $('.diary-tool-done').textContent==='닫기' && !$('.diary-colors [aria-pressed=true]'));
  $('[data-color="#af7123"]').click(); $('.diary-tool-done').click();
  ck('선택한 세 획의 색을 함께 변경하며 필압과 형광펜 투명도 유지',saved().slice(0,3).every(v=>v.color==='#af7123') &&
    $('[data-id=pen]').getAttribute('fill')==='#af7123' && $('[data-id=high]').getAttribute('opacity')==='0.45' &&
    !w.localStorage.getItem('flowdo.diary.penColor') && JSON.stringify(saved().slice(3))===JSON.stringify(initial.slice(3)));
  const colored=JSON.stringify(saved()), originalSvg=layers.map(n=>n.innerHTML);
  trace([[110,110],[190,150],[200,160]],0,'pen','cancel');
  ck('이동 취소 시 미리보기 제거, 원본과 선택 유지',JSON.stringify(saved())===colored &&
    layers.every((n,i)=>n.innerHTML===originalSvg[i]) && $('.diary.has-lasso'));
  trace([[110,110],[190,150],[200,160]]);
  const moved=saved();
  ck('묶음 이동 후 간격, 점과 필압 정보 유지',JSON.stringify(moved[0].points)==='[[190,150],[210,160]]' &&
    moved[1].points[0].join()==='195,170' && moved[1].engine===dot.engine && moved[0].pressures.join()===pen.pressures.join() &&
    JSON.stringify(moved.slice(3))===JSON.stringify(initial.slice(3)));
  trace([[200,160],[924,160]]);
  ck('좌우 페이지 사이에서 선택한 획만 이동',saved().slice(0,3).every(v=>v.side===1) && $$('.diary-right .chosen').length===3 &&
    $('.diary-left .diary-ink text') && $('.diary-right rect.diary-lasso'));
  tool('undo'); tool('undo');
  ck('드래그마다 한 번에 복원',saved().slice(0,3).every((v,i)=>v.side===0 && v.color==='#af7123' &&
    JSON.stringify(v.points)===JSON.stringify(initial[i].points)) && !$('.diary-lasso'));
  tool('undo');
  ck('색 변경 한 번 취소하면 원래의 각 색 복원',saved()[0].color===pen.color && saved()[2].color===high.color && $('[data-tool=undo]').disabled);
  tool('redo');tool('redo');tool('redo');
  ck('다시 실행 후 선택한 펜과 형광펜만 반대 지면에 복원',saved().slice(0,3).every(v=>v.color==='#af7123'&&v.side===1));
  trace([[890,130],[960,130],[960,200],[890,200],[890,130]],1);
  trace([[924,160],[1450,920]],1);
  ck('가장자리에 닿아도 묶음을 찌그러뜨리지 않고 백업 가능',saved()[0].points[1][0]-saved()[0].points[0][0]===20 &&
    w.diaryBackupRows({format:'teum.diary.ink.v1',rows:saved().map(value=>({key:'day:'+ds,value}))},['⭐'])?.length===6);
  $('.diary-lasso-done').click();
  ck('완료로 선택을 풀면 필기 도구 복원',!$('.diary-lasso,.diary-ink .chosen,.diary.has-lasso') &&
    $('[data-tool=color]').title==='색상과 굵기' && !w.syncBusy() && !getErr());
  w.close();
}

{
  section('올가미 복사와 붙여넣기, 선택 삭제');
  const {window:w,$,$$,getErr}=boot(baseState(),{lastview:'diary',ipad:true});
  const ds='2026-06-17', key='flowdo.diary.ink.v1:local:day:';
  const pen={id:'pen',side:0,at:2,width:2,marker:false,linear:true,color:'#173864',points:[[100,100],[120,110]],pressures:[.4,.7]};
  const dot={...pen,id:'dot',at:3,engine:'perfect-freehand',points:[[105,120]],pressures:[.3]};
  const high={id:'high',side:0,at:1,width:12,marker:true,color:'#f8d439',points:[[100,130],[120,130]]};
  const other={...pen,id:'other',at:4,points:[[110,90],[180,90]]};
  const star={id:'star',side:0,at:5,emoji:'⭐',size:38,x:105,y:120,angle:15};
  const initial=[pen,dot,high,other,star];
  w.localStorage.setItem(key+ds,JSON.stringify(initial));
  $('.diary-range').click(); $('.date-picker input').value=ds;
  $('.date-picker input').dispatchEvent(new w.Event('change')); $('[data-mode=day]').click();
  const saved=(day=ds)=>JSON.parse(w.localStorage.getItem(key+day)||'[]');
  const tool=t=>$('button[data-tool='+t+']').click();
  const action=t=>$('.diary-lasso-'+t).click();
  const trace=(side,pts,end='up',kind='pen')=>{
    const layer=$$('.diary-ink')[side];
    const scale=+$('.diary-scroll').dataset.scale;
    layer.getBoundingClientRect=()=>new w.DOMRect(0,0,724*scale,912*scale);
    pts.forEach(([x,y],i)=>{
      const type=i===0?'down':i===pts.length-1?end:'move';
      const e=new w.MouseEvent('pointer'+type,{bubbles:true,cancelable:true,clientX:x,clientY:y});
      Object.defineProperties(e,{pointerId:{value:1},pointerType:{value:kind}});
      layer.dispatchEvent(e);
    });
  };
  tool('lasso');
  trace(0,[[80,70],[140,70],[140,150],[80,150]]);
  ck('복사 전 붙여넣기 비활성화',$('.diary-lasso-paste').disabled);
  action('copy');
  ck('복사만 하면 원본과 선택, 취소 기록 유지',JSON.stringify(saved())===JSON.stringify(initial) &&
    $$('.diary-ink .chosen').length===3 && $('[data-tool=undo]').disabled && !$('.diary-lasso-paste').disabled);
  tool('color'); $('[data-color="#37785a"]').click(); $('.diary-tool-done').click();
  action('paste'); action('paste');
  ck('붙여넣기 대기 해제 시 원래 선택 유지',$('.diary-lasso-paste').getAttribute('aria-pressed')==='false' && $('.diary.has-lasso'));
  action('paste'); trace(1,[[310,320],[310,320]],'up','touch');
  ck('펜 전용에서 손바닥 접촉은 붙여넣지 않음',saved().length===5 && $('.diary-lasso-paste').getAttribute('aria-pressed')==='true');
  trace(1,[[310,320],[310,320]],'cancel');
  ck('입력 취소 시 복사본을 만들지 않음',saved().length===5 && !w.syncBusy());
  action('paste'); trace(1,[[310,320],[310,320]]);
  const [h,p,d]=saved().slice(5);
  ck('붙여넣은 획만 새 ID로 선택하고 그린 순서 보존',saved().length===8 && new Set(saved().map(s=>s.id)).size===8 &&
    $$('.diary-right .chosen').map(n=>n.dataset.id).join()===[h.id,p.id,d.id].join() && h.at<p.at && p.at<d.at);
  ck('복사 당시의 색과 굵기, 필압, 기존 펜 형식 보존',h.marker && h.color===high.color && h.width===high.width &&
    p.color===pen.color && p.pressures.join()===pen.pressures.join() && d.engine===dot.engine &&
    p.points[1][0]-p.points[0][0]===20 && saved()[0].color==='#37785a');
  action('delete');
  ck('복사본만 삭제하고 원래 글씨와 스티커 보존',saved().length===5 && !$('.diary.has-lasso') &&
    saved().every((v,i)=>v.id===initial[i].id) && $('.toast-undo'));
  $('.toast-undo').click();
  ck('삭제 취소 한 번으로 세 획 복구',saved().length===8 && $$('.diary-right path').length===3);
  tool('undo');
  ck('붙여넣기 취소 한 번으로 세 획 제거',saved().length===5 && !$('.diary-right path'));
  tool('redo');tool('redo');
  ck('붙여넣기와 삭제를 순서대로 다시 실행',saved().length===5 && $('[data-tool=redo]').disabled);
  trace(0,[[80,70],[140,70],[140,150],[80,150]]);
  action('delete');
  ck('선택한 원본 삭제 후에도 경계를 넘은 획과 스티커 유지',JSON.stringify(saved())===JSON.stringify([other,star]));
  tool('select');
  $('#diaryNext').click();
  ck('화살표로 날짜를 바꿔도 붙여넣기 가능',!$('.diary-lasso-paste').hidden && !$('.diary-lasso-paste').disabled);
  for(let i=0;i<8;i++) $('.diary-zoom-in').click();
  action('paste'); trace(0,[[2,3],[2,3]]);
  const next=saved('2026-06-18');
  ck('다른 날짜 300% 확대 화면에 붙여도 크기와 지면 경계 유지',next.length===3 &&
    next[1].points[1][0]-next[1].points[0][0]===20 && next.every(v=>v.side===0) &&
    w.diaryBackupRows({format:'teum.diary.ink.v1',rows:next.map(value=>({key:'day:2026-06-18',value}))},[])?.length===3);
  action('paste'); trace(0,[[900,900],[900,900]]);
  ck('같은 복사본을 반복해서 붙여도 모두 독립된 획',new Set(saved('2026-06-18').map(s=>s.id)).size===6 && saved().length===2 && !getErr());
  const move=w.diaryPasteMove({box:{left:0,right:724,top:0,bottom:100},width:900,height:912},{width:450,height:912},[362,300]);
  ck('페이지보다 넓은 글씨는 가로세로 비율을 유지하며 맞춤',move.sx===1 && move.sy===.5 && move.dx===0);
  w.close();
}

{
  section('올가미 두 손가락 확대, 축소와 회전');
  const {window:w,$,$$,getErr}=boot(baseState(),{lastview:'diary',ipad:true});
  const ds='2026-06-17', key='flowdo.diary.ink.v1:local:day:'+ds;
  const pen={id:'pen',side:0,at:1,width:2,marker:false,linear:true,color:'#173864',points:[[200,200],[240,200]],pressures:[.4,.7]};
  const dot={...pen,id:'dot',at:2,width:2,engine:'perfect-freehand',points:[[200,220]],pressures:[.3]};
  const high={id:'high',side:0,at:3,width:20,marker:true,linear:true,color:'#f8d439',points:[[200,240],[240,240]]};
  const outside={...pen,id:'out',at:4,points:[[400,600],[440,600]]};
  const star={id:'star',side:0,at:5,emoji:'⭐',size:38,x:220,y:220,angle:0};
  const initial=[pen,dot,high,outside,star];
  // 비대칭 지면(가로 2배)에서 90도 회전과 2배 확대가 화면 비율을 유지하는지 순수 함수로 검증한다.
  const pair=w.diaryFingerPair;
  const wideRect=new w.DOMRect(0,0,1448,912);
  const wideStroke={id:'w',side:0,at:1,width:4,marker:false,linear:true,color:'#173864',points:[[100,300],[150,300]]};
  const tWide=w.pinchDiaryLasso([wideStroke],wideRect,pair([200,300],[300,300]),pair([200,300],[200,500]));
  const afterWide=w.diaryTransformedStroke(wideStroke,tWide);
  ck('비대칭 지면에서도 화면 좌표 기준으로 2배 확대와 90도 회전',
    JSON.stringify(afterWide.points)==='[[100,300],[100,500]]' && afterWide.width===8);
  const tall={id:'tall',side:0,at:1,width:24,marker:true,linear:true,color:'#f8d439',points:[[362,31],[362,881]]};
  const tTall=w.pinchDiaryLasso([tall],new w.DOMRect(0,0,724,912),pair([362,400],[362,500]),pair([362,400],[162,400]));
  const afterTall=w.diaryTransformedStroke(tall,tTall);
  ck('긴 세로 획을 옆으로 돌려도 지면 폭 안에 맞추고 굵기 범위와 백업 규격 유지',
    afterTall.points[0][0]>=0 && afterTall.points[0][0]<=724 && afterTall.points[1][0]>=0 && afterTall.points[1][0]<=724 &&
    Math.abs(Math.abs(afterTall.points[1][0]-afterTall.points[0][0])-724)<.1 && afterTall.width<=32 &&
    w.diaryBackupRows({format:'teum.diary.ink.v1',rows:[{key:'day:'+ds,value:afterTall}]},[])?.length===1);
  const tiny={id:'tiny',side:0,at:1,width:1.5,marker:false,linear:true,color:'#173864',points:[[200,200],[300,200]]};
  const shrunk=w.diaryTransformedStroke(tiny,w.pinchDiaryLasso([tiny],new w.DOMRect(0,0,724,912),pair([200,200],[300,200]),pair([200,200],[205,200])));
  ck('최소 축소 한계와 최소 선 굵기(1) 보장',shrunk.points[1][0]-shrunk.points[0][0]===20 && shrunk.width===1);
  const hitBox={left:200,right:240,top:200,bottom:240}, unitRect=new w.DOMRect(0,0,724,912);
  ck('두 손가락 선분이 점선 상자를 지나면 선택 영역으로 판별',
    w.touchesDiaryLasso(hitBox,unitRect,[160,220],[280,220]) &&
    w.touchesDiaryLasso(hitBox,unitRect,[220,220],[400,220]) &&
    !w.touchesDiaryLasso(hitBox,unitRect,[480,680],[580,680]));

  w.localStorage.setItem(key,JSON.stringify(initial));
  let now=1000;
  w.performance.now=()=>now;
  $('.diary-range').click(); $('.date-picker input').value=ds;
  $('.date-picker input').dispatchEvent(new w.Event('change')); $('[data-mode=day]').click();
  const layers=$$('.diary-ink');
  layers.forEach((layer,i)=>layer.getBoundingClientRect=()=>new w.DOMRect(i*724,0,724,912));
  const saved=()=>JSON.parse(w.localStorage.getItem(key));
  const zoom=()=>$('.diary-zoom-reset').textContent;
  const ptr=(id,type,x,y,kind='touch',side=0,width=6)=>{
    const e=new w.MouseEvent('pointer'+type,{bubbles:true,cancelable:true,button:0,clientX:x,clientY:y});
    Object.defineProperties(e,{pointerId:{value:id},pointerType:{value:kind},width:{value:width},height:{value:6}});
    layers[side].dispatchEvent(e);
  };
  const trace=(pts,side=0,kind='pen')=>pts.forEach(([x,y],i)=>ptr(9,i===0?'down':i===pts.length-1?'up':'move',x,y,kind,side));
  $('button[data-tool=lasso]').click();
  trace([[180,180],[260,180],[260,260],[180,260],[180,180]]);
  // 펜을 뗀 직후(360ms 이내)의 손 접촉은 기존 손바닥 방지 규칙을 유지한다.
  ptr(1,'down',200,220); ptr(2,'down',240,220); ptr(2,'move',280,220); ptr(1,'up',200,220); ptr(2,'up',280,220);
  ck('펜 종료 직후의 접촉은 펜 전용 손바닥 방지로 무시',JSON.stringify(saved())===JSON.stringify(initial) && $('.diary.has-lasso'));
  now+=500;
  // 펜 전용에서는 한 손가락 터치나 빈 곳 두 손가락으로 선택을 풀거나 지면을 확대하지 않는다.
  ptr(1,'down',500,500); ptr(1,'up',500,500);
  ptr(1,'down',500,600); ptr(2,'down',600,600); ptr(2,'move',700,600); ptr(1,'up',500,600); ptr(2,'up',700,600);
  ck('펜 전용에서 한 손가락 터치와 빈 곳 두 손가락은 선택 유지 및 확대 차단',
    $('.diary.has-lasso') && zoom()==='100%' && JSON.stringify(saved())===JSON.stringify(initial));
  // 두 손가락으로 2배 확대하면서 시계 방향 90도 회전 (200,200 고정, 두 번째 손가락 240,200 → 200,280).
  ptr(1,'down',200,200); ptr(2,'down',240,200); ptr(2,'move',200,280);
  ck('두 손가락 조절 중 미리보기 변환을 표시하고 저장 전에는 원본 유지',
    $('[data-id=pen]').getAttribute('transform')?.startsWith('matrix(') &&
    $('.diary-lasso').getAttribute('transform')?.startsWith('matrix(') &&
    w.syncBusy() && zoom()==='100%' && JSON.stringify(saved())===JSON.stringify(initial));
  // 조절 중 손바닥처럼 넓은 접촉이 되면 즉시 취소한다.
  ptr(2,'move',200,300,'touch',0,48); ptr(1,'up',200,200); ptr(2,'up',200,300);
  ck('조절 중 접촉 면적이 커지면 원본으로 되돌리고 저장하지 않음',
    !$('[data-id=pen]').hasAttribute('transform') && !w.syncBusy() && JSON.stringify(saved())===JSON.stringify(initial));
  // 정상적인 두 손가락 2배 확대 + 90도 회전.
  ptr(1,'down',200,200); ptr(2,'down',240,200); ptr(2,'move',200,280);
  ptr(1,'up',200,200); ptr(2,'move',350,450); ptr(2,'up',350,450);
  const scaled=saved();
  ck('손을 떼면 회전·확대된 좌표와 굵기를 저장하고 나머지 손가락 이동 무시',
    JSON.stringify(scaled[0].points)==='[[200,200],[200,280]]' && scaled[0].width===4 &&
    scaled[0].pressures.join()===pen.pressures.join() &&
    JSON.stringify(scaled[1].points)==='[[160,200]]' && scaled[1].width===4 && scaled[1].engine===dot.engine &&
    JSON.stringify(scaled[2].points)==='[[120,200],[120,280]]' && scaled[2].width===32 && scaled[2].marker &&
    JSON.stringify(scaled.slice(3))===JSON.stringify(initial.slice(3)) &&
    zoom()==='100%' && !$('.diary.zooming') && $('.diary.has-lasso') &&
    w.diaryBackupRows({format:'teum.diary.ink.v1',rows:scaled.map(value=>({key:'day:'+ds,value}))},['⭐'])?.length===5);
  // 취소된 포인터에서는 저장하지 않는다.
  const beforeCancel=JSON.stringify(saved());
  ptr(1,'down',200,200); ptr(2,'down',200,280); ptr(2,'move',200,240);
  ptr(2,'cancel',200,240); ptr(1,'up',200,200);
  ck('포인터 취소 시 미리보기 제거, 원본과 선택 유지',
    JSON.stringify(saved())===beforeCancel && !$('[data-id=pen]').hasAttribute('transform') &&
    !w.syncBusy() && $('.diary.has-lasso'));
  // 붙여넣기 대기 중에는 두 손가락 조절을 시작하지 않는다.
  $('.diary-lasso-copy').click(); $('.diary-lasso-paste').click();
  ptr(1,'down',200,200); ptr(2,'down',200,280); ptr(2,'move',200,360); ptr(1,'up',200,200); ptr(2,'up',200,360);
  ck('붙여넣기 대기 중에는 두 손가락 변형을 막고 복사본은 회전·확대된 크기 유지',
    JSON.stringify(saved())===beforeCancel && $('.diary-lasso-paste').getAttribute('aria-pressed')==='true');
  trace([[950,450],[950,450]],1);
  const pastedPen=saved().find(s=>s.side===1 && !s.marker && s.points.length===2);
  ck('확대·회전 후 복사한 글씨를 붙이면 변환된 모양과 굵기를 그대로 복제',
    pastedPen && pastedPen.width===4 && Math.abs((pastedPen.points[1][1]-pastedPen.points[0][1])-80)<.1 &&
    Math.abs(pastedPen.points[1][0]-pastedPen.points[0][0])<.1);
  $('[data-tool=undo]').click(); // 붙여넣기 취소
  $('[data-tool=undo]').click(); // 회전·확대 취소
  ck('실행 취소 한 번으로 회전과 확대한 세 획의 좌표와 굵기 원복',
    JSON.stringify(saved().map(({updatedAt,...rest})=>rest))===JSON.stringify(initial));
  $('[data-tool=redo]').click();
  ck('다시 실행으로 회전·확대 복원',
    JSON.stringify(saved()[0].points)==='[[200,200],[200,280]]' && saved()[0].width===4 && saved()[2].width===32);
  w.close();

  // 펜 전용이 꺼진 터치 환경: 한 손가락 이동 → 두 손가락 회전·확대, 작은 글씨 양옆 잡기, 빈 곳 지면 확대
  const t=boot(baseState(),{lastview:'diary',ipad:false});
  const tSaved=()=>JSON.parse(t.window.localStorage.getItem(key));
  t.window.localStorage.setItem(key,JSON.stringify(initial));
  t.$('.diary-range').click(); t.$('.date-picker input').value=ds;
  t.$('.date-picker input').dispatchEvent(new t.window.Event('change')); t.$('[data-mode=day]').click();
  const tLayers=t.$$('.diary-ink');
  tLayers.forEach((layer,i)=>layer.getBoundingClientRect=()=>new t.window.DOMRect(i*724,0,724,912));
  const tPtr=(id,type,x,y,side=0)=>{
    const e=new t.window.MouseEvent('pointer'+type,{bubbles:true,cancelable:true,button:0,clientX:x,clientY:y});
    Object.defineProperties(e,{pointerId:{value:id},pointerType:{value:'touch'}});
    tLayers[side].dispatchEvent(e);
  };
  t.$('button[data-tool=lasso]').click();
  [[180,180],[260,180],[260,260],[180,260],[180,180]].forEach(([x,y],i)=>tPtr(1,i===0?'down':i===4?'up':'move',x,y));
  // 한 손가락으로 (+30,+20) 이동한 뒤 두 번째 손가락을 더해 2배 확대 + 90도 회전.
  tPtr(1,'down',200,200); tPtr(1,'move',230,220);
  tPtr(2,'down',270,220); tPtr(2,'move',230,300);
  tPtr(1,'up',230,220); tPtr(2,'up',230,300);
  ck('한 손가락 이동에서 이어진 두 손가락 확대·회전 반영',
    JSON.stringify(tSaved()[0].points)==='[[230,220],[230,300]]' && tSaved()[0].width===4 && t.$('.diary.has-lasso'));
  t.$('[data-tool=undo]').click();
  ck('이동에서 이어진 확대·회전을 한 번에 실행 취소',
    JSON.stringify(tSaved()[0].points)==='[[200,200],[240,200]]' && tSaved()[0].width===2);
  // 다시 선택하고 두 손가락 모두 상자 바깥 양옆에 둬도 선택이 풀리지 않고 확대된다.
  [[180,180],[260,180],[260,260],[180,260],[180,180]].forEach(([x,y],i)=>tPtr(1,i===0?'down':i===4?'up':'move',x,y));
  tPtr(1,'down',150,220); tPtr(2,'down',290,220); tPtr(2,'move',430,220);
  tPtr(1,'up',150,220); tPtr(2,'up',430,220);
  ck('두 손가락이 모두 점선 바깥 양옆에 닿아도 선택을 유지하며 2배 확대',
    tSaved()[0].width===4 && Math.abs((tSaved()[0].points[1][0]-tSaved()[0].points[0][0])-80)<.1 &&
    t.$('.diary-zoom-reset').textContent==='100%' && t.$('.diary.has-lasso'));
  // 반대쪽 페이지로 한 손가락 드래그 후 두 손가락 회전·확대 → 취소 시 원래 페이지 복원, 완료 시 한 번에 취소.
  const beforeCross=JSON.stringify(tSaved());
  tPtr(1,'down',250,220); tPtr(1,'move',924,220);
  tPtr(2,'down',964,220); tPtr(2,'move',924,260);
  tPtr(2,'cancel',924,260); tPtr(1,'up',924,220);
  ck('반대 페이지로 넘긴 뒤 두 손가락 취소 시 원래 페이지와 선택 복원',
    JSON.stringify(tSaved())===beforeCross && t.$$('.diary-left .chosen').length===3 && !t.$('.diary-right .chosen'));
  tPtr(1,'down',250,220); tPtr(1,'move',924,220);
  tPtr(2,'down',964,220); tPtr(2,'move',924,300);
  tPtr(1,'up',924,220); tPtr(2,'up',924,300);
  ck('반대 페이지로 넘기며 이어진 두 손가락 확대·회전 저장',
    tSaved().slice(0,3).every(v=>v.side===1) && tSaved()[0].width===8 && t.$$('.diary-right .chosen').length===3);
  t.$('[data-tool=undo]').click();
  ck('페이지 이동과 회전·확대를 한 번에 원복',
    tSaved().slice(0,3).every(v=>v.side===0) && tSaved()[0].width===4);
  // 다시 선택하고 빈 곳에서 두 손가락 확대하면 선택을 유지한 채 지면만 확대된다.
  [[200,150],[450,150],[450,300],[200,300],[200,150]].forEach(([x,y],i)=>tPtr(1,i===0?'down':i===4?'up':'move',x,y));
  tPtr(1,'down',520,700); tPtr(2,'down',620,700); tPtr(2,'move',720,700);
  tPtr(1,'up',520,700); tPtr(2,'up',720,700);
  ck('올가미 선택 중에도 빈 곳에서는 선택을 유지한 채 지면만 확대',
    t.$('.diary-zoom-reset').textContent==='200%' && t.$('.diary.has-lasso') && !t.getErr() && !getErr());
  t.window.close();
}

{
  section('다이어리 필기 도구 위치');
  for(const [ipad,toolsTop,top] of [[true,undefined,true],[false,undefined,false],[true,'0',false],[false,'1',true]]){
    const {window:w,$,getErr}=boot(baseState(),{lastview:'diary',ipad,penSettings:toolsTop==null?{}:{toolsTop}});
    const label=(ipad?'iPad':'데스크톱')+(toolsTop==null?' 기본 위치':' 저장 위치');
    $('button[data-tool=pen]').click();
    $('.diary-zoom-in').click();
    $('#diaryMore').click();
    ck(label,!!$('.diary.tools-top')===top && $('#diaryMoveTools').textContent.includes(top?'아래로':'위로'));
    $('#diaryMoveTools').click();
    ck(label+' 전환 후 선택 도구와 확대 유지',!!$('.diary.tools-top')!==top && $('.diary.writing').dataset.tool==='pen' &&
      $('.diary-zoom-reset').textContent==='125%' && w.localStorage.getItem('flowdo.diary.toolsTop')===(top?'0':'1') && !getErr());
    w.close();
  }
}

{
  section('확대 필기의 좌표 정밀도');
  const {window:w,$,getErr}=boot(baseState(),{lastview:'diary',ipad:true});
  for(let i=0;i<8;i++) $('.diary-zoom-in').click();
  const layer=$('.diary-ink'),spread=$('.diary-spread');
  ck('필기 레이어는 텍스트 배율 변환 밖에서 300% 크기로 표시',!layer.closest('.diary-paper') &&
    !spread.style.transform && spread.style.getPropertyValue('--diary-scale')==='3');
  layer.getBoundingClientRect=()=>new w.DOMRect(0,0,724*3,912*3);
  $('button[data-tool=pen]').click();
  for(const [type,x] of [['down',301],['up',335]]){
    const e=new w.MouseEvent('pointer'+type,{bubbles:true,cancelable:true,clientX:x,clientY:601});
    Object.defineProperties(e,{pointerId:{value:3},pointerType:{value:'pen'}});
    layer.dispatchEvent(e);
  }
  const key=w.startOfWeekDS(todayDS);
  const [value]=JSON.parse(w.localStorage.getItem('flowdo.diary.ink.v1:local:'+key)||'[]');
  ck('펜의 시작과 끝 좌표를 소수 둘째 자리까지 보관',JSON.stringify(value?.points)==='[[100.33,200.33],[111.67,200.33]]');
  $('.diary-zoom-reset').click();
  const rows=w.diaryBackupRows({format:'teum.diary.ink.v1',rows:[{key,value}]},[]);
  ck('100% 복원 후 화면과 백업의 펜 좌표 일치',rows && w.diaryInkPath(rows[0].value)===$('.diary-ink path').getAttribute('d') && !getErr());
  w.close();
}

{
  section('필기 도구 설정 닫기');
  const {window:w,$,$$,getErr}=boot(baseState(),{lastview:'diary',ipad:true});
  const tool=t=>$('button[data-tool='+t+']').click();
  for(const t of ['pen','marker','color','eraser','sticker']){
    if(t==='pen'||t==='marker') tool(t);
    tool(t);
    const active=$('.diary').dataset.tool;
    ck(t+' 설정창에 완료 버튼 표시',$('.diary-popup .diary-tool-done')?.textContent==='완료' && w.syncBusy());
    tool(t);
    ck(t+' 다시 누르면 창만 닫힘',!$('.diary-popup') && $('.diary').dataset.tool===active && !w.syncBusy());
    tool(t);
    $('.diary-popup .diary-tool-done').click();
    ck(t+' 완료해도 도구 유지',!$('.diary-popup') && $('.diary').dataset.tool===active && !w.syncBusy());
  }
  tool('pen'); tool('pen');
  $('[data-color="#37785a"]').click();
  $('.diary-tool-done').click();
  ck('완료 후 설정과 펜 전용 모드 유지, 불필요한 획 없음',w.localStorage.getItem('flowdo.diary.penColor')==='#37785a' &&
    $('.diary.writing.pen-only') && $('[data-tool=undo]').disabled);
  tool('pen'); tool('eraser');
  ck('다른 도구를 누르면 새 창만 표시',$$('.diary-popup').length===1 && $('.diary-eraser'));
  w.document.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape'}));
  ck('Esc로 닫고 선택 도구로 돌아갈 수 있음',!$('.diary-popup') && $('.diary').dataset.tool==='eraser');
  tool('select');
  ck('선택으로 돌아오면 편집 허용',!$('#diaryNote').closest('[inert]') && !getErr());
  w.close();
}

{
  section('다이어리 기본 색과 저장한 색');
  const penSettings={penColor:'invalid',markerColor:'#88BBEF',colors:'["#00BBAA","#00bbaa","bad",null,42]',eraserSize:40};
  const {window:w,$,$$,getErr}=boot(baseState(),{lastview:'diary',ipad:true,penSettings});
  const layer=$('.diary-ink'), tool=t=>$('button[data-tool='+t+']').click();
  layer.getBoundingClientRect=()=>new w.DOMRect(0,0,724,912);
  const picker=()=>$('.diary-custom-color input');
  const save=()=>$('[data-save-color]').click();
  const colors=()=>$$('.diary-saved-colors [data-color]').map(b=>b.dataset.color);
  const draw=x=>{
    for(const type of ['pointerdown','pointerup']){
      const e=new w.MouseEvent(type,{bubbles:true,cancelable:true,clientX:x,clientY:100});
      Object.defineProperties(e,{pointerId:{value:2},pointerType:{value:'pen'}});
      layer.dispatchEvent(e);
    }
  };
  tool('pen');tool('color');
  ck('기본 색 12개와 남색 초기값, 유효한 저장 색만 표시',$$('.diary-pen-options > .diary-colors button').length===12 &&
    picker().type==='color' && picker().value==='#173864' && colors().join()==='#00bbaa');
  $('[data-color="#264dbe"] i').click();
  ck('기본 색 선택도 색상 선택기와 도구에 반영',picker().value==='#264dbe' &&
    $('[data-tool=color] i').style.background===$('[data-color="#264dbe"] i').style.background);
  draw(50);tool('pen');
  picker().value='#e97912';
  picker().dispatchEvent(new w.Event('input'));
  save();
  ck('직접 선택한 색 저장과 현재 펜 색 유지',colors().join()==='#e97912,#00bbaa' &&
    $('[data-save-color]').textContent==='저장 해제' && w.localStorage.getItem('flowdo.diary.penColor')==='#e97912');
  draw(100);tool('marker');tool('color');
  ck('형광펜은 색을 따로 기억하고 저장 목록은 공유',picker().value==='#88bbef' && colors().length===2);
  $('[data-color="#00bbaa"]').click();
  draw(150);
  const key=w.startOfWeekDS(todayDS);
  const strokes=JSON.parse(w.localStorage.getItem('flowdo.diary.ink.v1:local:'+key));
  ck('색 변경은 다음 획에만 반영하고 백업에 유지',strokes.map(s=>s.color).join()==='#264dbe,#e97912,#00bbaa' &&
    w.diaryBackupRows({format:'teum.diary.ink.v1',rows:strokes.map(value=>({key,value}))},[])[1].value.color==='#e97912');
  tool('pen');tool('color');save();
  ck('목록에서만 해제하고 현재 펜 색 유지',colors().join()==='#00bbaa' && picker().value==='#e97912' &&
    $('[data-save-color]').textContent==='색상 저장');
  const stored=Object.fromEntries(Object.keys(penSettings).map(k=>[k,w.localStorage.getItem('flowdo.diary.'+k)]));
  ck('색 저장 중 런타임 오류 없음',!getErr());
  w.close();
  const r=boot(baseState(),{lastview:'diary',penSettings:stored});
  r.$('button[data-tool=color]').click();
  ck('재시작 후 펜 색과 저장 목록 복원',r.$('.diary-custom-color input').value==='#e97912' &&
    r.$$('.diary-saved-colors button').length===1);
  r.$('button[data-tool=marker]').click();r.$('button[data-tool=color]').click();
  ck('형광펜 색 독립 복원',r.$('.diary-custom-color input').value==='#00bbaa');
  r.$('button[data-tool=eraser]').click();
  ck('지우개 크기도 복원',r.$('[data-eraser-size]').value==='40' && !r.getErr());
  r.window.close();
}

{
  section('다이어리 확대와 두 손가락 제스처');
  const { window:w, $, $$, getErr } = boot(baseState(), { lastview:'diary' });
  const zoom = () => $('.diary-zoom-reset')?.textContent;
  const step = dir => $('.diary-zoom-' + dir)?.click();
  ck('기본 배율 100%', zoom()==='100%');
  for (const [dir, start, delta] of [['in',100,25], ['out',300,-25]]) {
    for (let i=1; i<=9; i++) {
      step(dir);
      const expected = start + Math.min(i,8)*delta;
      ck(`${dir} ${i}회 후 ${expected}%`, zoom()===expected+'%');
    }
  }
  step('in');
  const book = $('.diary');
  $('#diaryToday').click();
  ck('같은 페이지를 다시 그려도 125% 유지', $('.diary')!==book && $('.diary').dataset.period===book.dataset.period && zoom()==='125%');
  step('reset');
  ck('배율 버튼으로 100% 복원', zoom()==='100%');

  $('button[data-tool=pen]').click();
  $('button[data-tool=pen]').click(); // 두 번째 클릭으로 펜 설정 열기
  const finger = $('.diary-palette [data-finger]');
  if (!finger.checked) finger.click();
  ck('손가락 필기 활성화', finger.checked);
  const layers = $$('.diary-ink');
  layers.forEach((layer,i) => { layer.getBoundingClientRect = () => new w.DOMRect(10+724*i,20,724,912); });
  const touch = (id,type,x) => {
    const e = new w.MouseEvent('pointer'+type,{bubbles:true,cancelable:true,button:0,buttons:type==='up'?0:1,clientX:x,clientY:220});
    Object.defineProperties(e,{pointerId:{value:id},pointerType:{value:'touch'},isPrimary:{value:id===1}});
    layers[id-1].dispatchEvent(e);
  };
  touch(1,'down',634); touch(2,'down',834);
  touch(1,'move',534); touch(2,'move',934);
  touch(2,'up',934); touch(1,'up',534);
  ck('좌우 필기 영역에서 손가락 간격을 두 배로 벌리면 200%', zoom()==='200%');
  const inkKeys = Object.keys(w.localStorage).filter(k=>k.startsWith('flowdo.diary.ink.v1:'));
  ck('핀치 후 획이나 실행 취소 기록 없음', !$('.diary-ink path') && $('[data-tool=undo]').disabled && inkKeys.every(k=>JSON.parse(w.localStorage.getItem(k)).length===0));
  ck('핀치 종료 후 동기화 잠금 해제', !w.syncBusy());
  step('in');
  $('#diaryNext').click();
  ck('다음 페이지는 100%로 시작', $('.diary').dataset.period!==book.dataset.period && zoom()==='100%');
  ck('다이어리 확대 중 런타임 오류 없음', !getErr());
  w.close();
}

{
  section('펜 우선 필기, 팜리젝션과 획 보존');
  const {window:w,$,$$,getErr}=boot(baseState(),{lastview:'diary'});
  const layer=$('.diary-ink');
  layer.getBoundingClientRect=()=>new w.DOMRect(0,0,724,912);
  const saved=()=>JSON.parse(w.localStorage.getItem('flowdo.diary.ink.v1:local:'+w.startOfWeekDS(todayDS))||'[]');
  const send=(kind,id,type,x,y,data={})=>{
    const e=new w.MouseEvent(type,{bubbles:true,cancelable:true,button:0,clientX:x,clientY:y});
    for(const [key,value] of Object.entries({pointerType:kind,pointerId:id,...data})) Object.defineProperty(e,key,{value});
    layer.dispatchEvent(e);
  };
  const pen=(type,x,y,opts)=>send('pen',8,type,x,y,opts);
  const touch=(id,type,x,opts)=>send('touch',id,'pointer'+type,x,400,opts);
  const frames=new Map(); let frame=0,now=1000;
  w.requestAnimationFrame=fn=>{frames.set(++frame,fn);return frame;};
  w.cancelAnimationFrame=id=>frames.delete(id);
  const tick=()=>{const callbacks=[...frames.values()];frames.clear();callbacks.forEach(fn=>fn());};
  w.performance.now=()=>now;
  $('[data-tool=pen]').click();
  touch(1,'down',300);touch(2,'down',400);touch(2,'move',500);
  ck('두 손가락 확대가 시작된 상태',$('.diary-zoom-reset').textContent==='200%');
  pen('pointerdown',100,100);
  touch(1,'move',200);touch(2,'up',500);touch(1,'up',200);
  touch(3,'down',200);touch(4,'down',400);touch(3,'move',100);touch(3,'up',100);touch(4,'up',400);
  ck('펜이 들어오면 직전의 손바닥 확대와 남은 접촉을 무시',$('.diary-zoom-reset').textContent==='100%'&&!$('.diary.zooming'));
  pen('pointermove',140,140,{getCoalescedEvents:()=>[{clientX:140,clientY:100},{clientX:140,clientY:100.2}]});
  pen('pointermove',140,140);
  ck('연속 입력은 한 프레임으로 합치며 저장을 보류',frames.size===1 && saved().length===0);
  tick();
  ck('중간의 짧은 꺾임과 병합 목록에 없는 끝점 유지',$('.diary-ink g path').getAttribute('d')==='M100,100L140,100L140,100.2L140,140');
  pen('pointercancel',0,0);pen('lostpointercapture',0,0);
  ck('펜 취소와 캡처 해제가 이어져도 실제 좌표만 한 번 저장',saved().length===1 &&
    JSON.stringify(saved()[0].points)==='[[100,100],[140,100],[140,100.2],[140,140]]' && !saved()[0].pressures && !w.syncBusy());
  touch(3,'down',100);touch(4,'down',200);touch(4,'move',300);touch(3,'up',100);touch(4,'up',300);
  ck('펜을 뗀 직후 두 접촉은 확대하지 않음',$('.diary-zoom-reset').textContent==='100%');
  now+=300;
  touch(3,'down',100);touch(4,'down',200);touch(4,'move',300);touch(3,'up',100);touch(4,'up',300);
  ck('펜을 뗀 뒤 일반 확대 복구',$('.diary-zoom-reset').textContent==='200%');
  $('.diary-zoom-reset').click();
  pen('pointerdown',100,200);pen('pointermove',110,200);pen('pointermove',120,200,{
    getPredictedEvents:()=>[{clientX:170,clientY:200,timeStamp:0}]});
  tick();
  ck('예측선은 6px 이내 한 프레임 미리보기에만 표시',$('.diary-ink g path').getAttribute('d').endsWith('L126,200'));
  tick();
  ck('새 표본이 없어도 예상 좌표 제거',$('.diary-ink g path').getAttribute('d').endsWith('L120,200'));
  pen('pointermove',120,240);pen('lostpointercapture',0,0);
  ck('빠른 꺾임에서 예측점 없이 직각 유지',saved().length===2 && JSON.stringify(saved()[1].points)==='[[100,200],[110,200],[120,200],[120,240]]' && frames.size===0);
  pen('pointerdown',120,240);pen('pointercancel',0,0);
  ck('취소된 점은 저장하지 않음',saved().length===2);
  $('[data-tool=color]').click(); $('[data-finger]').click();
  now+=300;
  touch(1,'down',200,{width:65,height:38});touch(1,'move',250);touch(1,'up',250);
  ck('손가락 필기를 켜도 큰 접촉은 무시',saved().length===2);
  touch(1,'down',200);touch(1,'move',250);
  pen('pointerdown',100,250);pen('pointerup',110,250);touch(1,'up',350);
  ck('터치 획 작성 도중 펜 입력이 우선되고 손 자국은 폐기',saved().length===3 && saved()[2].points[0][1]===250);
  pen('pointerdown',100,300);
  for(let i=1;i<=160;i++) pen('pointermove',100+i,300);
  tick();
  ck('긴 획은 미리보기에서 앞부분을 구간별로 고정',$$('.diary-ink g path').length===3);
  w.dispatchEvent(new w.Event('pagehide'));
  ck('화면이 닫힐 때 전체 필기를 한 획으로 보존',saved()[3].points.length===161&&!$('.diary-ink g')&&!w.syncBusy());
  $('[data-tool=undo]').click();
  ck('긴 획도 취소 한 번으로 복원',saved().length===3);
  ck('펜 우선 필기 런타임 오류 없음',!getErr());
  w.close();
}

{
  section('필압 선택과 부분 지우기');
  const {window:w,$,$$,getErr}=boot(baseState(),{lastview:'diary'});
  const layer=$('.diary-ink');
  layer.getBoundingClientRect=()=>new w.DOMRect(0,0,724,912);
  const key=w.startOfWeekDS(todayDS);
  const saved=()=>JSON.parse(w.localStorage.getItem('flowdo.diary.ink.v1:local:'+key)||'[]');
  const pen=(type,x,pressure)=>{
    const e=new w.MouseEvent('pointer'+type,{bubbles:true,cancelable:true,button:0,clientX:x,clientY:150});
    Object.defineProperties(e,{pointerId:{value:1},pointerType:{value:'pen'},pressure:{value:pressure}});
    layer.dispatchEvent(e);
  };
  $('[data-tool=pen]').click(); $('[data-tool=color]').click();
  ck('기본은 고정 굵기',!$('[data-pressure]').checked);
  $('[data-pressure]').click();
  pen('down',100,.2);pen('move',220,.4);pen('move',380,.8);pen('up',500,0);
  const original=saved()[0], path=$('.diary-ink path').getAttribute('d');
  ck('필압과 마지막 유효한 굵기 보존',original.pressures.join() === '0.2,0.4,0.8,0.8' && !/NaN|Infinity/.test(path) &&
     path===w.diaryInkPath(original) && $('.diary-ink path').getAttribute('stroke')==='none');
  const parse=value=>w.diaryBackupRows({format:'teum.diary.ink.v1',rows:[{key,value}]},[]);
  ck('백업과 서버 필기에서 필압을 동일하게 복원',w.diaryInkPath(parse(original)[0].value)===path &&
    w.diaryInkPath(w.readDiaryInk(key,{format:'teum.diary.page.v1',items:[original]},[])[0])===path);
  ck('누락, 범위 초과, 비정상 필압 배열 거부',[[.2],[0,0,0,2],[0,0,0,NaN],'oops'].every(pressures=>!parse({...original,pressures})));
  $('[data-tool=eraser]').click(); $('[data-erase=part]').click();
  pen('down',300,.5);pen('up',300,0);
  const pieces=saved().sort((a,b)=>a.points[0][0]-b.points[0][0]);
  ck('잘린 필압 획의 양 끝에서 굵기를 보간',pieces.length===2 &&
    pieces.every(s=>s.pressures.length===s.points.length && !!parse(s)) &&
    pieces[0].pressures.at(-1)>.4 && pieces[0].pressures.at(-1)<.6 && pieces[1].pressures[0]>.6 && pieces[1].pressures[0]<.8);
  ck('필압이 강한 쪽의 반지름만큼 더 지움',pieces[1].points[0][0]-300>300-pieces[0].points.at(-1)[0]);
  const cut=line=>w.cutDiaryLine(line,0,0,1,1,10,4.5);
  const near=[[12,0,.1],[12.2,0,1]], edge=cut(near)[0];
  ck('가까운 두 점 사이에 필압이 급변해도 양방향 절단 위치가 일치',JSON.stringify(cut([...near].reverse())[0].reverse())===JSON.stringify(edge) && cut(edge)===null);
  $('[data-tool=undo]').click();
  ck('취소 시 원래 굵기로 한 획 복원',saved().length===1 && $('.diary-ink path').getAttribute('d')===path);
  $('[data-tool=redo]').click();
  ck('다시 실행 후 두 조각 모두 필압 유지',$$('.diary-ink path[stroke=none]').length===2);
  $('[data-tool=marker]').click();pen('down',100,.1);pen('up',180,.9);
  ck('형광펜은 고정 굵기',saved().some(x=>x.marker&&!x.pressures));
  ck('필압 필기 런타임 오류 없음',!getErr());
  w.close();
}

{
  section('단일 펜과 굵기 슬라이더');
  const {window:w,$,$$,getErr}=boot(baseState(),{lastview:'diary',penSettings:{engine:'perfect-freehand'}});
  const layer=$('.diary-ink'),key=w.startOfWeekDS(todayDS);
  layer.getBoundingClientRect=()=>new w.DOMRect(0,0,724,912);
  const saved=()=>JSON.parse(w.localStorage.getItem('flowdo.diary.ink.v1:local:'+key)||'[]');
  const pen=(type,x,y,pressure=.5)=>{
    const e=new w.MouseEvent('pointer'+type,{bubbles:true,cancelable:true,clientX:x,clientY:y});
    Object.defineProperties(e,{pointerId:{value:3},pointerType:{value:'pen'},pressure:{value:pressure}});
    layer.dispatchEvent(e);
  };
  const width=n=>{
    const slider=$('.diary-width input');
    slider.value=n;
    for(const type of ['input','change']) slider.dispatchEvent(new w.Event(type,{bubbles:true}));
  };
  const palette=()=>$('button[data-tool=pen]').click();
  const preview=()=>$('.diary-pen-preview path').getAttribute('d');
  palette();palette();
  const demo=preview();
  ck('이전 설정에 관계없이 펜 하나와 연속 굵기 제공',!$('[data-engine]') &&
    $$('.diary-pen-preview path').length===1 && demo.startsWith('M') && $('[data-width]').type==='range' && $('[data-width]').step==='0.1');
  pen('down',90,100);pen('move',140,100);pen('up',140,140);
  const first=$('.diary-ink path').getAttribute('d');
  palette();
  ck('방금 쓴 실제 획을 미리보기에 사용',preview()!==demo && preview()===w.diaryPath(w.diaryPenSample(saved()[0]).points,true));
  const prev=preview();
  width('3.7');
  ck('굵기는 미리보기와 설정에 즉시 반영, 원본은 유지',preview()===prev && $('.diary-pen-preview path').getAttribute('stroke-width')==='3.7' &&
    $('.diary-width output').textContent==='3.7' && w.localStorage.getItem('flowdo.diary.penWidth')==='3.7' &&
    saved().length===1 && saved()[0].width===2.5 && !saved()[0].engine && $('.diary-ink path').getAttribute('d')===first);
  pen('down',100,300);pen('move',140,360);pen('move',180,300);pen('up',220,360);
  const zigzag=saved()[1];
  ck('연속 급회전은 꼭짓점을 보존하고 끝까지 연결',zigzag.width===3.7 && !zigzag.engine &&
    !zigzag.pressures && JSON.stringify(zigzag.points)==='[[100,300],[140,360],[180,300],[220,360]]' &&
    $$('.diary-ink path')[1].getAttribute('d')===w.diaryInkPath(zigzag));
  const legacy={...zigzag,engine:'perfect-freehand'};
  const oldInk=w.diaryInkPath(legacy);
  ck('과거 perfect-freehand 획은 구간별 외곽선과 백업 복원 유지',oldInk.split('Z').length===4 &&
    w.diaryInkPath(w.diaryBackupRows({format:'teum.diary.ink.v1',rows:[{key,value:legacy}]},[])[0].value)===oldInk);
  const valid=points=>/^M.+Z$/.test(w.diaryInkPath({...legacy,points})) && !/NaN|Infinity/.test(w.diaryInkPath({...legacy,points}));
  ck('점과 매우 짧은 획, 되돌아오는 획도 유효한 경로',valid([[0,0]])&&valid([[5,5],[5,5.1]])&&valid([[5,5],[5,6],[5,5]]));
  palette();$('[data-pressure]').click();
  let frame;
  w.requestAnimationFrame=fn=>{frame=fn;return 1;};
  pen('down',100,500,.1);
  for(let i=1;i<=160;i++) pen('move',100+i*2,500,.8);
  frame();
  ck('긴 획의 미리보기 세 구간에 필압과 유효한 외곽선 적용',$$('.diary-ink g path').length===3 &&
    $$('.diary-ink g path').every(p=>p.getAttribute('d').endsWith('Z')&&!/NaN|Infinity/.test(p.getAttribute('d'))));
  pen('up',420,500,0);
  const line=saved()[2], oldPath=w.diaryInkPath(line);
  const backup=w.diaryBackupRows({format:'teum.diary.ink.v1',rows:[{key,value:line}]},[])[0].value;
  const restored=w.readDiaryInk(key,{format:'teum.diary.page.v1',items:[line]},[])[0];
  ck('직선의 좌표와 백업 및 서버 복원 결과 동일',line.points.length===161 && line.pressures.length===161 &&
    line.points[1][0]===102 && line.points.at(-1)[0]===420 && w.diaryInkPath(backup)===oldPath && w.diaryInkPath(restored)===oldPath);
  $('button[data-tool=eraser]').click();$('.diary-eraser [data-erase=part]').click();
  pen('down',300,500);pen('up',300,500);
  const pieces=saved().filter(row=>row.pressures);
  ck('일부 지우기 후 두 조각의 굵기와 필압 유지',pieces.length===2 && pieces.every(p=>
    !p.engine && p.width===3.7 && p.pressures.length===p.points.length && w.diaryInkPath(p).endsWith('Z')));
  $('[data-tool=undo]').click();
  ck('실행 취소 시 외곽선까지 일치',saved().length===3 && w.diaryInkPath(saved().find(p=>p.pressures))===oldPath);
  $('[data-tool=redo]').click();
  ck('다시 실행 시 필압 두 조각과 고정 굵기 두 획 유지',$$('.diary-ink path[stroke=none]').length===2 &&
    $$('.diary-ink path[fill=none]').length===2 && $('.diary-ink path').getAttribute('d')===first);
  $('button[data-tool=marker]').click();$('button[data-tool=marker]').click();
  width('21.5');
  pen('down',140,600);pen('up',250,600);
  const marker=saved().find(p=>p.marker);
  ck('형광펜은 별도 굵기와 고정 필압 사용',marker.width===21.5 && !marker.engine && !marker.pressures &&
    w.localStorage.getItem('flowdo.diary.markerWidth')==='21.5');
  palette();
  pen('down',90,700);pen('up',200,700);
  ck('펜으로 복귀 후 다음 획에 펜 굵기 유지',!saved().at(-1).engine && saved().at(-1).width===3.7 && saved().at(-1).pressures);
  const small=(pts)=>{
    pts.forEach(([x,y],i)=>pen(i?'move':'down',x,y,(i+1)/(pts.length+1)));
    frame();
    const draft=$('.diary-ink g path').getAttribute('d');
    pen('up',...pts.at(-1),0);
    const stroke=saved().at(-1);
    ck('작은 획의 미리보기와 저장 후 모양 일치',draft===w.diaryInkPath(stroke));
    return stroke;
  };
  const tremor=Array.from({length:18},(_,i)=>[100+i,100+i%2]);
  const steady=small(tremor).points;
  const error=ps=>ps.reduce((sum,p)=>sum+Math.abs(p[1]-100.5),0)/ps.length;
  ck('1px 간격의 교대 떨림을 줄이되 시작과 끝은 고정',error(steady)<error(tremor)/3 &&
    steady[0].join()===tremor[0].join() && steady.at(-1).join()===tremor.at(-1).join());
  const corner=[[100,110],[101,110],[102,110],[102,111],[102,112]];
  ck('한 픽셀 간격인 작은 ㄱ의 직각 보존',JSON.stringify(small(corner).points)===JSON.stringify(corner));
  const arc=[[100,150],[104,150],[107,153],[107,157]];
  const rounded=small(arc);
  const sharpest=pts=>Math.max(...pts.slice(1,-1).map(([x,y],i)=>{
    const [a,b]=pts[i], [c,d]=pts[i+2];
    return Math.acos(((x-a)*(c-x)+(y-b)*(d-y))/(Math.hypot(x-a,y-b)*Math.hypot(c-x,d-y)));
  }));
  ck('성긴 곡선의 최대 회전각을 줄이고 필압도 함께 보간',sharpest(rounded.points)<sharpest(arc) &&
    rounded.points.length===rounded.pressures.length && rounded.pressures.every((p,i,a)=>!i||p>=a[i-1]) &&
    rounded.pressures[0]===.2 && rounded.pressures.at(-1)===.8);
  ck('새 곡선은 서버와 백업에서 추가 보정 없이 복원',w.diaryInkPath(rounded)===
    w.diaryInkPath(w.readDiaryInk(key,{format:'teum.diary.page.v1',items:[rounded]},[])[0]));
  const zoomed=w.diaryPenBend([1,6],[11,2],[21,6],null,3,3);
  ck('확대 상태에서도 보정 거리는 화면상 0.56px 이내',Math.hypot(zoomed.mid[0]-11,zoomed.mid[1]-2)*3<=.56);
  ck('가로세로 비율이 다른 지면에서도 화면상의 직각 보존',!w.diaryPenBend([0,0],[8,4],[16,0],null,.5,1));
  ck('필기 도구 전환 런타임 오류 없음',!getErr());
  w.close();
}

{
  section('이전 버전의 두 필기 형식 호환');
  const {window:w,$,$$,getErr}=boot(baseState(),{lastview:'today'});
  const storageKey='flowdo.diary.ink.v1:local:'+w.startOfWeekDS(todayDS);
  const old={id:'old',at:1,side:0,linear:true,width:3.7,color:'#173864',marker:false,points:[[10,10],[20,20]]};
  const outline={...old,id:'outline',at:2,engine:'perfect-freehand',points:[[50,75],[250,75],[450,75]],pressures:[.1,.4,.8]};
  w.localStorage.setItem(storageKey,JSON.stringify([old,outline]));
  $('.nav[data-view=diary]').click();
  const paths=()=>$$('.diary-ink path').map(e=>e.getAttribute('d'));
  const originals=[w.diaryInkPath(old),w.diaryInkPath(outline)];
  ck('기존 펜과 perfect-freehand가 섞인 지면은 추가 보정 없이 표시',JSON.stringify(paths())===JSON.stringify(originals));
  const layer=$('.diary-ink');
  layer.getBoundingClientRect=()=>new w.DOMRect(0,0,724,912);
  $('button[data-tool=eraser]').click();$('.diary-eraser [data-erase=part]').click();
  for(const type of ['pointerdown','pointerup']){
    const e=new w.MouseEvent(type,{bubbles:true,cancelable:true,clientX:250,clientY:75});
    Object.defineProperties(e,{pointerId:{value:1},pointerType:{value:'pen'}});
    layer.dispatchEvent(e);
  }
  const pieces=JSON.parse(w.localStorage.getItem(storageKey)).filter(row=>row.pressures);
  ck('기존 외곽선을 자른 조각도 형식과 필압 보존',pieces.length===2 && pieces.every(item=>
    item.engine==='perfect-freehand' && item.width===3.7 && item.points.length===item.pressures.length && w.diaryInkPath(item).endsWith('Z')));
  $('button[data-tool=undo]').click();
  ck('취소하면 기존 필기와 일치',JSON.stringify(paths())===JSON.stringify(originals) && !getErr());
  w.close();
}

{
  section('iPad 펜 전용 모드와 손바닥 접촉');
  const {window:w,$,getErr}=boot(baseState(),{lastview:'diary',ipad:true});
  const layer=$('.diary-ink'),book=$('.diary'),select=$('button[data-tool=select]');
  layer.getBoundingClientRect=()=>new w.DOMRect(0,0,724,912);
  const saved=()=>JSON.parse(w.localStorage.getItem('flowdo.diary.ink.v1:local:'+w.startOfWeekDS(todayDS))||'[]');
  let now=1000;
  w.performance.now=()=>now;
  const send=(kind,id,type,x,target=layer,width=6,height=6,y=200)=>{
    const e=new w.MouseEvent(type==='click'?type:'pointer'+type,{bubbles:true,cancelable:true,detail:1,clientX:x,clientY:y});
    Object.defineProperties(e,{pointerType:{value:kind},pointerId:{value:id},width:{value:width},height:{value:height}});
    return target.dispatchEvent(e);
  };
  const touch=(...args)=>send('touch',...args);
  const pen=(type,x)=>send('pen',22,type,x);
  const pinch=(width=6)=>{
    touch(1,'down',100,layer,width,width);touch(2,'down',200,layer,width,width);touch(2,'move',300);
    touch(1,'up',100);touch(2,'up',300);
  };
  const scale=()=>$('.diary-zoom-reset').textContent;
  const view=$('.diary-scroll');
  $('button[data-tool=pen]').click();$('[data-tool=color]').click();
  ck('데스크톱으로 표시되는 iPad에서도 기본 펜 전용 모드',$('[data-pen-only]').checked && book.classList.contains('pen-only'));
  ck('필기 방식은 두 항목 중 하나만 선택',book.querySelectorAll('.diary-palm input[type=radio]').length===2 &&
    book.querySelectorAll('.diary-palm :checked').length===1 && !$('[data-finger]').checked);
  pinch(70);
  ck('펜보다 먼저 닿은 넓은 두 접촉은 확대 차단',scale()==='100%'&&!book.classList.contains('zooming'));
  touch(1,'down',100);touch(2,'down',200);touch(2,'move',300);
  touch(4,'down',40,select);
  pen('down',100);touch(5,'down',100);pen('move',300);pen('up',500);
  touch(1,'up',100);touch(2,'up',300);touch(5,'move',50);touch(5,'up',50);
  ck('두 접촉 직후 펜이 닿으면 확대 복원, 펜을 떼도 남은 접촉 무시',scale()==='100%' &&
    view.scrollLeft===0 && saved().length===1 && !w.syncBusy());
  pinch(46);
  ck('펜을 떼자마자 도구 전환 없이 두 손가락 확대',scale()==='200%' && saved().length===1 && book.dataset.tool==='pen');
  const left=view.scrollLeft,top=view.scrollTop;
  touch(1,'down',200);touch(1,'move',197);
  ck('한 손가락의 작은 흔들림 무시',view.scrollLeft===left);
  touch(1,'move',160,layer,46,42,170);
  ck('펜 전용 한 손가락 가로와 세로 이동',view.scrollLeft===left+40 && view.scrollTop===top+30);
  touch(2,'down',260,layer,6,6,170);touch(2,'move',210,layer,6,6,170);
  ck('이동 중 두 번째 손가락을 더해 축소',scale()==='100%');
  touch(2,'move',260,layer,6,6,170);touch(2,'up',260);
  const before=view.scrollLeft;
  touch(1,'move',130,layer,6,6,170);touch(1,'up',130);
  ck('축소와 확대 뒤 남은 손가락으로 이동하고 종료',scale()==='200%' && view.scrollLeft===before+30 && saved().length===1 && !w.syncBusy());
  touch(3,'down',250);touch(3,'move',190);now+=300;touch(3,'move',150,layer,80,70);touch(3,'up',150);
  ck('뒤늦게 손바닥으로 판정한 이동은 원래 위치로 복원',view.scrollLeft===before+30 && scale()==='200%' && !w.syncBusy());
  $('.diary-zoom-reset').click();
  now+=1000;
  touch(4,'up',40,select);touch(4,'click',40,select);
  pinch(70);
  ck('손바닥이 도구에 먼저 닿고 뒤늦게 떨어져도 전환과 확대 방지',book.dataset.tool==='pen' && scale()==='100%' && saved().length===1);
  touch(6,'down',40,select,45);touch(6,'up',40,select);touch(6,'click',40,select);
  ck('넓은 접촉으로 도구를 바꾸지 않음',book.dataset.tool==='pen');
  touch(7,'down',40,select);touch(7,'up',40,select);touch(7,'click',40,select);
  pinch();
  ck('의도적인 도구 전환 후 선택 모드에서 두 손가락 확대 가능',book.dataset.tool==='select' && scale()==='200%');
  $('.diary-zoom-reset').click();
  $('button[data-tool=marker]').click();pinch();
  ck('형광펜도 펜 전용 모드에서 필기 없이 확대',scale()==='200%' && saved().length===1);
  $('.diary-zoom-reset').click();
  $('button[data-tool=eraser]').click();
  ck('지우개 설정에서도 펜 전용 선택 가능',$('.diary-eraser [data-pen-only]').checked);
  $('.diary-eraser [data-erase=stroke]').click();
  touch(8,'down',300);touch(8,'up',300);pinch(70);
  ck('손바닥으로 필기가 지워지거나 지면이 확대되지 않음',saved().length===1 && scale()==='100%');
  pinch();
  ck('지우개에서도 두 손가락으로 지면만 확대',saved().length===1 && scale()==='200%');
  $('.diary-zoom-reset').click();
  pen('down',300);pen('up',300);
  ck('펜 지우개는 정상 동작',saved().length===0);
  $('button[data-tool=pen]').click();$('[data-tool=color]').click();
  $('[data-finger]').click();
  ck('손가락 필기 선택 시 전용 모드 해제 및 저장',!$('[data-pen-only]').checked && !book.classList.contains('pen-only') &&
    w.localStorage.getItem('flowdo.diary.penOnly')==='0');
  touch(9,'down',250);touch(9,'move',310,layer,46);touch(9,'up',360);
  ck('필기 중 접촉 면적이 커지면 터치 획 폐기',saved().length===0 && !w.syncBusy());
  touch(9,'down',250);touch(9,'up',300,layer,70,70);
  ck('손을 뗄 때에만 넓게 감지된 접촉도 저장하지 않음',saved().length===0 && !w.syncBusy());
  touch(10,'down',120);touch(10,'up',300);
  ck('작은 손가락 접촉은 설정대로 필기',saved().length===1);
  pen('down',180);pen('up',240);
  touch(11,'down',120,layer,46,42);touch(11,'move',150,layer,52,46);touch(11,'up',300);
  ck('펜을 뗀 직후 40px를 넘는 둥근 접촉도 획으로 저장',saved().length===3 && saved()[2].points.length===3);
  pinch();
  ck('손가락 필기 중 두 손가락 확대 시 첫 손가락 획 취소',saved().length===3 && scale()==='200%' && !w.syncBusy());
  const restored=boot(baseState(),{lastview:'diary',ipad:true,penSettings:{penOnly:w.localStorage.getItem('flowdo.diary.penOnly')}});
  restored.$('button[data-tool=eraser]').click();
  ck('다시 실행해도 지우개와 펜이 같은 손가락 필기 설정 사용',restored.$('[data-finger]').checked && !restored.$('[data-pen-only]').checked);
  restored.window.close();
  $('[data-tool=color]').click();$('[data-pen-only]').click();
  ck('펜 전용 재선택 시 손가락 필기 해제',!$('[data-finger]').checked && w.localStorage.getItem('flowdo.diary.penOnly')==='1');
  ck('펜 전용 런타임 오류 없음',!getErr());
  w.close();
}

{
  section('다이어리 필기 중 제목 선택과 메모 입력 방지');
  const {window:w,$,getErr}=boot(baseState(),{lastview:'diary',ipad:true});
  const doc=w.document, selection=w.getSelection(), note=$('#diaryNote');
  const tool=name=>$('button[data-tool='+name+']').click();
  const allowed=(target,type)=>target.dispatchEvent(new w.Event(type,{bubbles:true,cancelable:true}));
  const selectText=target=>{
    const range=doc.createRange();
    range.selectNodeContents(target);
    selection.removeAllRanges();
    selection.addRange(range);
    doc.dispatchEvent(new w.Event('selectionchange'));
    return selection.toString();
  };
  const title=$('.diary-goals h2');
  note.value='필기 전 메모';
  note.dispatchEvent(new w.Event('input'));
  note.focus(); note.setSelectionRange(1,4);
  ck('선택 도구에서 제목 선택 가능',selectText(title)===title.textContent && allowed(title,'selectstart'));
  tool('pen');
  ck('펜으로 전환하면 제목과 메모 선택 해제',selection.isCollapsed && note.selectionStart===note.selectionEnd &&
    doc.activeElement!==note && note.value==='필기 전 메모');
  ck('필기 레이어와 도구는 유지하고 양쪽 지면의 내용만 잠금',
    ['.diary-head','.diary-days','.diary-goals','.diary-memo'].every(s=>$(s).hasAttribute('inert')) &&
    !$('.diary-ink').closest('[inert]') && !$('.diary-tools').closest('[inert]'));
  ck('제목 길게 누르기와 도구 모음의 글자 선택 및 이미지 끌기 방지',
    !allowed(title.firstChild,'selectstart') && !allowed($('.diary-ink'),'contextmenu') &&
    !allowed($('.diary-brand img'),'dragstart') && !allowed($('.diary-zoom-reset'),'selectstart'));
  ck('필기 중 뒤늦게 생긴 선택 해제',selectText(title)==='' && selectText($('.diary-range strong'))==='');
  tool('color');
  const popup=$('.diary-popup small');
  ck('필기 설정과 다이어리 밖의 글자 선택 유지',allowed(popup,'selectstart') && selectText(popup)===popup.textContent &&
    selectText($('#viewTitle'))===$('#viewTitle').textContent);
  $('[data-finger]').click();
  tool('marker');
  ck('펜 전용을 꺼도 형광펜 사용 중에는 문자 선택 차단',!$('.diary').classList.contains('pen-only') && !allowed(note,'selectstart'));
  tool('eraser');
  ck('지우개에서 메모 잠금과 설정 조작 유지',note.closest('[inert]') && allowed($('[data-pen-only]'),'contextmenu'));
  tool('select');
  note.focus();
  ck('선택 도구로 돌아오면 메모 편집과 제목 선택 복원',!$('.diary [inert]') && doc.activeElement===note &&
    note.value==='필기 전 메모' && allowed(title,'selectstart') && selectText(title)===title.textContent);
  tool('pen');
  for(const mode of ['month','day','week']){
    $('.diary-tabs [data-mode='+mode+']').click();
    ck(mode+' 화면 전환 후에도 지면 선택 차단',$('.diary-view-'+mode+' #diaryNote').closest('[inert]') &&
      !allowed($('.diary-goals h2'),'selectstart') && (mode!=='day'||$('.diary-todos').hasAttribute('inert')));
  }
  ck('필기 중 선택 처리 오류 없음',!getErr());
  w.close();
}

{
  section('손바닥 접촉 중 짧은 펜 획 복구');
  for(const engine of ['teum','perfect-freehand']){
    const {window:w,$,getErr}=boot(baseState(),{lastview:'diary',ipad:true,penSettings:{engine}});
    const layer=$('.diary-ink'),doc=w.document;
    layer.getBoundingClientRect=()=>new w.DOMRect(0,0,724,912);
    const saved=()=>JSON.parse(w.localStorage.getItem('flowdo.diary.ink.v1:local:'+w.startOfWeekDS(todayDS))||'[]');
    const event=(type,id,x,opts={},target=layer)=>{
      const e=new w.MouseEvent(type,{bubbles:true,cancelable:true,clientX:x,clientY:200});
      for(const [key,value] of Object.entries({pointerType:'pen',pointerId:id,pressure:.4,...opts})) Object.defineProperty(e,key,{value});
      target.dispatchEvent(e);
    };
    const contact=(type,id,x,touchType='stylus',withPalm=true)=>{
      const e=new w.Event('touch'+type,{bubbles:true,cancelable:true});
      const t={identifier:id,target:layer,touchType,force:.4,clientX:x,clientY:200};
      const palm={identifier:8,touchType:'direct',target:layer,clientX:510,clientY:300};
      const touches=withPalm?[palm]:[];
      if(type!=='end'&&type!=='cancel') touches.push(t);
      Object.assign(e,{changedTouches:[t],touches});
      layer.dispatchEvent(e);
      return e.defaultPrevented;
    };
    const pen=(id,x)=>{event('pointerdown',id,x);event('pointerup',id,x+3);};
    const verify=(name,ok)=>ck('이전 설정 '+engine+' '+name,ok);
    $('button[data-tool=pen]').click();$('button[data-tool=color]').click();
    $('[data-pressure]').click();
    event('pointerdown',8,510,{pointerType:'touch',width:45});
    event('pointerdown',1,40);event('pointermove',1,43);
    for(let i=0;i<5;i++) pen(2+i,75+10*i);
    event('pointerup',1,49);
    verify('지연된 종료가 다음 다섯 획을 막지 않음',saved().length===6 && saved().map(p=>p.points[0][0]).join()==='40,75,85,95,105,115');
    event('pointerdown',7,155);event('pointermove',7,158);pen(7,180);
    verify('같은 펜 번호 재사용 시 이전 획과 분리',saved().length===8 && saved().at(-2).points.at(-1)[0]===158 && saved().at(-1).points[0][0]===180);
    event('pointerdown',1,200);event('pointerup',1,204,{},doc);
    verify('영역 밖에서 펜을 떼도 끝점 저장 후 입력 잠금 해제',!w.syncBusy() && saved().at(-1).points.at(-1)[0]===204);
    event('pointerdown',1,215);event('lostpointercapture',1,215,{buttons:1});
    event('pointermove',1,217,{buttons:1},doc);event('pointerup',1,219,{},doc);
    verify('펜이 눌려 있으면 캡처 해제 후에도 실제 이동과 끝점 수집',saved().at(-1).points.length===3 && saved().at(-1).points.at(-1)[0]===219 && !w.syncBusy());
    const before=saved().length;
    event('pointerdown',2,240);event('pointercancel',2,0,{pressure:0});event('lostpointercapture',2,0);
    event('pointerdown',3,260,{pressure:0});event('pointercancel',3,0,{pressure:0});
    event('pointerdown',4,270,{pointerType:'touch'});event('pointercancel',4,0,{pointerType:'touch'});
    verify('실제 필압이 있는 짧은 점만 한 번 보존',saved().length===before+1 && saved().at(-1).points.length===1 &&
      saved().at(-1).points[0][0]===240 && saved().at(-1).pressures[0]===.4);
    const normal=saved().length;
    event('pointerdown',1,300);
    verify('손바닥과 함께 들어온 펜의 기본 입력을 취소하지 않음',!contact('start',9,300));
    contact('move',9,303);event('pointermove',1,303);event('pointerup',1,305);contact('end',9,305);
    verify('포인터와 스타일러스 접촉이 모두 오면 한 획만 저장',saved().length===normal+1 && saved().at(-1).points.length===3);
    contact('start',10,320);contact('move',10,322);contact('end',10,325);
    contact('start',11,340,'direct');contact('end',11,345,'direct');
    contact('start',12,360,'');contact('end',12,364,'');
    verify('포인터가 빠져도 명시적인 펜 접촉만 복구',saved().length===normal+2 && saved().at(-1).points.at(-1)[0]===325);
    contact('start',14,390);event('pointerdown',7,390);contact('move',14,392);event('pointermove',7,392);
    contact('end',14,396);event('pointerup',7,396);
    verify('접촉이 포인터보다 먼저 오는 경우도 중복 없음',saved().length===normal+3 && saved().at(-1).points.at(-1)[0]===396);
    event('pointerdown',3,410);event('pointerup',3,500,{pointerType:'touch'});event('pointerup',3,413);
    verify('손 터치 종료 신호가 펜을 가로채지 않음',saved().at(-1).points.at(-1)[0]===413);
    const recovered=saved().length;
    event('pointerdown',4,431);contact('start',17,431);
    event('pointercancel',4,0,{pressure:0});event('lostpointercapture',4,0);
    contact('move',17,433);contact('end',17,436);
    verify('포인터 취소 직후 남은 실제 펜 이동과 종료 좌표까지 한 획으로 복구',saved().length===recovered+1 &&
      saved().at(-1).points.at(-1)[0]===436 && !w.syncBusy());
    event('pointerdown',5,451);contact('start',18,451);event('pointercancel',5,0,{pressure:0});
    pen(5,460);contact('end',18,455);
    verify('취소 뒤 펜 종료를 기다리는 동안에도 같은 번호로 새 획 시작',saved().length===recovered+3 &&
      saved().at(-1).points.at(-1)[0]===463 && !w.syncBusy());
    event('pointerdown',6,470);contact('start',19,470);contact('cancel',19,470);event('pointercancel',6,0);
    verify('두 종류의 취소가 반대로 와도 점 하나만 보존',saved().length===recovered+4 && !w.syncBusy());
    const undo=$('button[data-tool=undo]');
    event('pointerdown',7,488);event('pointermove',7,490);event('pointerdown',7,490,{},undo);
    undo.click();
    verify('펜 종료가 누락돼도 다음 펜 접촉으로 실행 취소 가능',saved().length===recovered+4 && !w.syncBusy());
    event('pointerdown',7,491,{timeStamp:100});
    event('pointerup',7,320,{timeStamp:98});
    event('pointerup',7,495,{timeStamp:111});
    verify('같은 번호의 뒤늦은 종료가 새 획을 자르지 않음',saved().at(-1).points.at(-1)[0]===495);
    let closeStroke;
    const timeout=w.setTimeout;
    w.setTimeout=fn=>{closeStroke=fn;return 0;};
    event('pointerdown',6,501);contact('start',23,501);event('pointercancel',6,0,{pressure:0});
    w.setTimeout=timeout;
    closeStroke?.();
    verify('보조 입력 종료도 없으면 잠금을 정리하고 점을 보존',!w.syncBusy() && saved().at(-1).points[0][0]===501);
    event('pointerdown',7,580,{button:5});contact('start',16,580);contact('end',16,582);event('pointerup',7,582);
    verify('펜 뒤쪽 지우개를 스타일러스 보조 입력으로 잘못 그리지 않음',saved().length===recovered+6 && !w.syncBusy());
    const beforeFast=saved().length;
    const press={button:-1,buttons:1,pressure:.35};
    event('pointermove',7,600,{...press,buttons:0});
    event('pointermove',7,600,{...press,pressure:0});
    event('pointermove',8,510,{...press,pointerType:'touch'});
    contact('move',8,510,'direct');
    verify('펜 호버와 손바닥 이동으로 획을 시작하지 않음',!w.syncBusy() && saved().length===beforeFast);
    pen(7,600);
    event('pointermove',7,612,{...press,getCoalescedEvents:()=>[
      {clientX:601,clientY:200,pressure:0,buttons:0},
      {clientX:608,clientY:200,pressure:.2},{clientX:610,clientY:200,pressure:.3}]});
    event('pointerup',7,615,{pressure:0});
    verify('다음 획의 시작 신호가 없어도 첫 필압 표본부터 복구',saved().length===beforeFast+2 &&
      saved().at(-1).points[0][0]===608 && saved().at(-1).points.at(-1)[0]===615 &&
      saved().at(-1).pressures[0]===.2 && !w.syncBusy());
    const moved=contact('move',31,624), ended=contact('end',31,628);
    verify('손바닥을 댄 채 스타일러스 이동만으로 다음 획 시작',saved().length===beforeFast+3 &&
      saved().at(-1).points[0][0]===624 && saved().at(-1).points.at(-1)[0]===628 && !w.syncBusy());
    verify('손바닥 접촉 중 펜 이동과 종료의 브라우저 기본 동작 방지',moved && ended);
    event('pointerup',8,510,{pointerType:'touch'});
    const tap=contact('start',32,640,'stylus',false);
    const lift=contact('end',32,640,'stylus',false);
    verify('펜 단독 탭의 기본 동작을 막고 점 하나만 저장',tap && lift && saved().length===beforeFast+4 &&
      saved().at(-1).points.length===1 && !w.syncBusy());
    event('pointerdown',7,650);contact('start',33,650);event('pointerup',7,655);
    contact('move',33,653);contact('end',33,655);
    event('pointerdown',7,660);contact('start',34,660);contact('end',34,665);
    event('pointermove',7,663,press);event('pointerup',7,665);
    verify('한쪽에서 이미 끝난 획의 늦은 이동은 중복 복구하지 않음',saved().length===beforeFast+6 && !w.syncBusy());
    $('button[data-tool=marker]').click();
    event('pointermove',7,670,press);event('pointerup',7,675);
    verify('같은 번호로 바로 이어 쓴 형광펜 획도 복구',saved().length===beforeFast+7 &&
      saved().at(-1).marker && saved().at(-1).points[0][0]===670);
    $('button[data-tool=pen]').click();
    const count=saved().length;
    for(let i=0;i<50;i++) pen(3,30+i*4);
    verify('연속 50획이 새 펜으로 독립 저장됨',saved().length===count+50 && saved().every(row=>!row.engine) && !w.syncBusy() && !getErr());
    $('button[data-tool=select]').click();
    event('pointermove',7,660,press);
    verify('선택 도구에는 펜 이동 복구와 탭 차단 미적용',!contact('start',33,660,'stylus',false) &&
      !contact('end',33,664,'stylus',false) && !w.syncBusy() && saved().length===count+50);
    $('button[data-tool=pen]').click();$('button[data-tool=color]').click();$('[data-finger]').click();
    event('pointerdown',8,410,{pointerType:'touch'});
    contact('start',35,420);contact('end',35,423);
    event('pointerup',8,440,{pointerType:'touch'});
    event('pointerdown',7,450);event('pointercancel',7,0,{pressure:0});
    verify('손가락 필기 모드에서도 먼저 닿은 손을 취소하고 펜 획과 점만 복구',saved().length===count+52 &&
      saved().at(-2).points[0][0]===420 && saved().at(-1).points[0][0]===450 && !w.syncBusy());
    w.close();
  }
}

{
  section('스티커 직접 확대와 회전');
  const {window:w,$,$$,getErr}=boot(baseState(),{lastview:'diary'});
  Object.defineProperty(w.navigator,'maxTouchPoints',{value:5});
  const [layer,right]=$$('.diary-ink');
  layer.getBoundingClientRect=()=>new w.DOMRect(0,0,724,912);
  right.getBoundingClientRect=()=>new w.DOMRect(724,0,724,912);
  const sticker=()=>$('.diary-ink use');
  const key='flowdo.diary.ink.v1:local:'+w.startOfWeekDS(todayDS);
  const saved=()=>JSON.parse(w.localStorage.getItem(key))[0];
  const zoom=()=>$('.diary-zoom-reset').textContent;
  const ptr=(id,type,x,y,target=layer,kind='touch')=>{
    const e=new w.MouseEvent('pointer'+type,{bubbles:true,cancelable:true,button:0,clientX:x,clientY:y});
    Object.defineProperties(e,{pointerId:{value:id},pointerType:{value:kind}});
    target.dispatchEvent(e);
  };
  $('[data-tool=sticker]').click(); $('[data-art=deco-cat]').click();
  for(const type of ['down','up']) ptr(8,type,300,320,layer,'pen');
  ck('터치 기기는 펜으로 붙여도 삭제와 제스처 안내만 표시',
    $('.diary-sticker-edit')?.textContent.includes('두 손가락') && !!$('[data-remove]') &&
    !$('.diary-sticker-edit :is([data-size],[data-turn],input,.diary-angle)'));
  ptr(1,'down',300,320,sticker()); ptr(1,'move',320,340);
  ptr(2,'down',380,340); ptr(2,'move',380,400); ptr(2,'move',320,460);
  ck('한 손가락 이동에서 이어서 크기와 각도를 동시에 미리 표시',sticker().getAttribute('width')==='118' &&
    sticker().getAttribute('transform').endsWith('rotate(90)') && saved().size===59 && saved().angle===0 && w.syncBusy());
  ptr(1,'up',320,340); ptr(2,'move',500,620); ptr(2,'up',500,620);
  ck('나머지 손가락이 움직여도 스티커와 지면이 밀리지 않음',saved().x===320 && saved().y===340 &&
    saved().size===118 && saved().angle===90 && zoom()==='100%' && !$('.diary.zooming'));
  $('[data-tool=undo]').click();
  ck('드래그부터 확대와 회전까지 한 번에 실행 취소',saved().x===300 && saved().y===320 && saved().size===59 && saved().angle===0);
  $('[data-tool=redo]').click();
  ck('다시 실행으로 위치와 크기, 각도 복원',saved().x===320 && saved().y===340 && saved().size===118 && saved().angle===90);
  // 두 손가락이 모두 스티커 밖에 있어도 가운데에 둔 항목이 우선이다.
  ptr(1,'down',220,340); ptr(2,'down',420,340);
  ptr(1,'move',320,390); ptr(2,'move',320,290); ptr(2,'up',320,290); ptr(1,'up',320,390);
  ck('스티커 양옆에서 오므리며 반시계 방향 회전',saved().size===59 && saved().angle===0 && zoom()==='100%');
  const original=saved().updatedAt;
  ptr(1,'down',200,340); ptr(2,'down',320,340,sticker());
  ptr(1,'move',320,460);
  ck('두 번째 손가락으로 직접 짚은 스티커도 회전',sticker().getAttribute('transform').endsWith('rotate(270)'));
  ptr(2,'cancel',320,340); ptr(1,'up',320,460);
  ck('포인터 취소 시 원복하고 저장이나 동기화 잠금 없음',sticker().getAttribute('transform').endsWith('rotate(0)') &&
    saved().updatedAt===original && !w.syncBusy());
  ptr(1,'down',320,340,sticker()); ptr(2,'down',380,340); ptr(3,'down',500,555); ptr(3,'up',500,555);
  ptr(2,'move',520,340); ptr(2,'up',520,340); ptr(1,'up',320,340);
  ck('세 번째 터치는 무시하고 최대 크기에서도 고정한 지점 유지',saved().size===150 && saved().x===320 && saved().y===340);
  ptr(1,'down',450,680); ptr(2,'down',550,680);
  ptr(2,'move',650,680); ptr(2,'up',650,680); ptr(1,'up',450,680);
  ck('선택 중에도 다른 곳에서는 지면만 확대',zoom()==='200%' && saved().size===150 && saved().angle===0);
  const rect=new w.DOMRect(-40,-20,1448,912);
  const pair=w.diaryFingerPair, photo={x:100,y:300,size:128,image:'photo',angle:315};
  const start=pair([160,280],[210,280]);
  const enlarged=w.pinchDiarySticker(photo,rect,start,pair([160,280],[160,410]));
  ck('확대된 비대칭 지면에서 사진 크기 제한과 360도 경계 처리',enlarged.size===240 &&
    enlarged.angle===45 && enlarged.x===100 && enlarged.y===300);
  const small=w.pinchDiarySticker(photo,rect,start,pair([160,280],[160,275]));
  ck('최소 크기에서도 손가락 위치와 기존 회전을 반영',small.size===28 && small.angle===225 && small.x===100 && small.y===300);
  ck('스티커 제스처 런타임 오류 없음',!getErr());
  w.close();
}

// ───────────────────────── 주간 다이어리 필기 회귀 ─────────────────────────
{
  section('주간 다이어리 필기');
  const { window:w, getErr } = boot(baseState({ weeklyGoals:[], diaryNotes:[] }), { lastview:'diary',penSettings:{penOnly:'1'} });
  // jsdom의 레이아웃과 PointerEvent를 고정해 실제 포인터 핸들러를 호출한다.
  const rect={left:10,top:20,width:724,height:912,right:734,bottom:932};
  [...w.document.querySelectorAll('.diary-ink')].forEach((layer,i)=>{ layer.getBoundingClientRect=()=>({...rect,left:10+724*i,right:734+724*i}); });
  const ptr=(target,type,x,y,kind='pen',id=1)=>{
    const e=new w.MouseEvent(type,{bubbles:true,cancelable:true,button:0,clientX:x,clientY:y});
    Object.defineProperties(e,{pointerId:{value:id},pointerType:{value:kind}});
    target.dispatchEvent(e); return e;
  };
  const ink=()=>JSON.parse(w.localStorage.getItem('flowdo.diary.ink.v1:local:'+w.startOfWeekDS(todayDS))||'[]');
  const draw=(layer,id,x1,y1,x2,y2,kind='pen')=>{
    ptr(layer,'pointerdown',x1,y1,kind,id);
    ptr(layer,'pointermove',x2,y2,kind,id);
    ptr(layer,'pointerup',x2,y2,kind,id);
  };
  const layers=[...w.document.querySelectorAll('.diary-ink')];
  ck('좌우 페이지에 필기 레이어 각각 생성',layers.length===2);
  ck('IndexedDB 없는 jsdom에서 필기 준비 완료',!w.document.querySelector('.diary').classList.contains('ink-error') && !![...w.document.querySelectorAll('[data-tool=pen]')][0]);

  w.document.querySelector('[data-tool=pen]').click();
  ptr(layers[0],'pointerdown',80,100,'touch',21); ptr(layers[0],'pointerup',80,100,'touch',21);
  ck('저장한 펜 전용 설정에서 터치 필기 입력 무시',ink().length===0 && w.document.querySelector('[data-tool=undo]').disabled);
  ptr(layers[0],'pointerdown',80,100,'pen',22);
  ck('필기 제스처 중 syncBusy 활성',w.syncBusy()===true);
  ptr(layers[0],'pointermove',130,145,'pen',22); ptr(layers[0],'pointerup',130,145,'pen',22);
  ck('펜 입력이 SVG 획과 주별 저장 데이터 생성',layers[0].querySelector('path')?.getAttribute('d')==='M70,80L120,125' && ink().length===1);
  ck('필기 완료 후 syncBusy 해제',w.syncBusy()===false);
  w.document.querySelector('[data-tool=undo]').click();
  ck('실행 취소로 획 삭제',!layers[0].querySelector('path') && ink().length===0 && w.document.querySelector('[data-tool=redo]').disabled===false);
  w.document.querySelector('[data-tool=redo]').click();
  ck('다시 실행으로 획 복원',!!layers[0].querySelector('path') && ink().length===1);
  w.document.querySelector('[data-tool=undo]').click(); draw(layers[1],23,884,200,914,230);
  ck('새 획 생성 시 다시 실행 기록 제거',w.document.querySelector('[data-tool=redo]').disabled && ink().length===1 && layers[1].querySelectorAll('path').length===1);

  w.document.querySelector('[data-tool=marker]').click(); draw(layers[0],24,220,240,250,270);
  ck('형광펜 도구가 반투명 굵은 획 생성',layers[0].querySelector('path')?.getAttribute('opacity')==='0.45' && +layers[0].querySelector('path')?.getAttribute('stroke-width')>2.5);
  w.document.querySelector('[data-tool=eraser]').click();
  const eraseNode=layers[0].querySelector('path');
  w.document.elementFromPoint=()=>eraseNode;
  ptr(layers[0],'pointerdown',220,240,'pen',25); ptr(layers[0],'pointerup',220,240,'pen',25);
  ck('지우개가 획 제거하고 취소 기록 생성',!eraseNode.isConnected && !w.document.querySelector('[data-tool=undo]').disabled);
  w.document.querySelector('[data-tool=undo]').click();
  ck('지우개 취소로 삭제한 획 복원',!!layers[0].querySelector('path'));

  w.document.querySelector('[data-tool=sticker]').click();
  ck('스티커 도구에서 스티커 선택 팝업 표시',!!w.document.querySelector('.diary-stickers') && w.syncBusy());
  w.document.querySelector('.diary-stickers button').click();
  ptr(layers[1],'pointerdown',1024,350,'pen',26); ptr(layers[1],'pointerup',1024,350,'pen',26);
  let sticker=layers[1].querySelector('text');
  ck('스티커 선택 후 지면에 삽입',!!sticker && ink().some(item=>item.emoji));
  const size0=+sticker.getAttribute('font-size'); w.document.querySelector('.diary-sticker-edit button[aria-label="크게"]').click();
  sticker=layers[1].querySelector('text');
  ck('스티커 선택 팝업에서 크기 조절',+sticker.getAttribute('font-size')===size0+10);
  const angle=w.document.querySelector('.diary-sticker-edit input[type=range]');
  const savedAngle=()=>ink().find(item=>item.emoji)?.angle;
  w.document.querySelector('.diary-sticker-edit [data-turn="-15"]').click();
  ck('왼쪽으로 15도 회전하고 각도 표시',savedAngle()===345 && angle.value==='-15');
  w.document.querySelector('.diary-sticker-edit [data-turn="15"]').click();
  ck('오른쪽으로 15도 돌리면 원위치',savedAngle()===0 && angle.value==='0');
  for(const n of [14,32,-47]){angle.value=n;angle.dispatchEvent(new w.Event('input'));}
  ck('드래그 중에는 각도만 미리 표시하고 저장 보류',savedAngle()===0 && sticker.getAttribute('transform').endsWith('rotate(-47)'));
  angle.dispatchEvent(new w.Event('change'));
  ck('손을 떼면 최종 각도만 저장',savedAngle()===313 && w.document.querySelector('.diary-angle').textContent==='-47°');
  w.document.querySelector('.diary-angle').click();
  ck('각도 숫자를 누르면 회전 초기화',savedAngle()===0);
  w.document.querySelector('[data-tool=undo]').click();
  ck('초기화 취소로 이전 각도 복원',savedAngle()===313);
  w.document.querySelector('[data-tool=undo]').click();
  ck('연속 드래그를 한 번에 취소',savedAngle()===0);
  w.document.querySelector('[data-tool=select]').click();
  w.document.querySelector('button[data-tool=sticker]').click();
  const art=[...w.document.querySelectorAll('.diary-art button')], emojis=[...w.document.querySelectorAll('.diary-stickers button')];
  ck('종이 스티커 24종의 도안과 이모티콘 96종을 중복 없이 제공', new Set(art.map(b=>b.dataset.art)).size===24 &&
    art.every(b=>w.document.getElementById(b.dataset.art)) && new Set(emojis.map(b=>b.textContent)).size===96);
  w.document.querySelector('.diary-emoji-tabs button[data-group="3"]').click();
  ck('자연 분류를 누르면 해당 이모티콘 24종만 표시',w.document.querySelectorAll('.diary-stickers:not([hidden]) button').length===24 && w.document.querySelector('.diary-stickers:not([hidden])').textContent.includes('🐳'));
  w.document.querySelector('button[data-art=deco-cafe]').click();
  ptr(layers[0],'pointerdown',150,150,'pen',28); ptr(layers[0],'pointerup',150,150,'pen',28);
  ck('커피 스티커를 로컬 벡터로 삽입', layers[0].querySelector('use')?.getAttribute('href')==='#deco-cafe' && ink().some(item=>item.emoji==='deco-cafe'));
  w.document.querySelector('.diary-sticker-edit [aria-label="회전"]').click();
  ck('종이 스티커에도 회전 적용',layers[0].querySelector('use').getAttribute('transform').endsWith('rotate(15)'));
  w.document.querySelector('.diary-sticker-edit [aria-label="스티커 삭제"]').click();
  ck('선택한 스티커만 지우고 이모티콘은 남김',!layers[0].querySelector('use') && !!layers[1].querySelector('text'));

  const firstWeek=w.startOfWeekDS(todayDS), firstKey='flowdo.diary.ink.v1:local:'+firstWeek;
  w.document.querySelector('#diaryNext').click();
  ck('다른 주로 이동하면 이전 주 필기가 보이지 않음',[...w.document.querySelectorAll('.diary-ink')].every(layer=>!layer.children.length));
  w.document.querySelector('[data-tool=pen]').click(); const nextLayer=w.document.querySelector('.diary-ink'); nextLayer.getBoundingClientRect=()=>rect; draw(nextLayer,27,100,120,125,140);
  const secondWeek=w.startOfWeekDS(w.addDaysDS(firstWeek,7));
  ck('새 주의 필기가 별도 주별 키로 저장',!!w.localStorage.getItem('flowdo.diary.ink.v1:local:'+secondWeek));
  w.document.querySelector('#diaryPrev').click();
  ck('이전 주 복귀 시 기존 필기 복원',!!w.document.querySelector('[data-tool=select]') && [...w.document.querySelectorAll('.diary-ink')][1].querySelector('text') && JSON.parse(w.localStorage.getItem(firstKey)||'[]').length>0);
  const appState=JSON.parse(w.localStorage.getItem('flowdo.state.v1'));
  ck('획과 스티커가 일반 앱 state 및 동기화 데이터에서 제외',!JSON.stringify(appState).includes('flowdo.diary.ink') && !Object.keys(appState).some(k=>/ink/i.test(k)));
  w.document.querySelector('.diary-stickers')?.remove();
  ck('필기 UI 런타임 에러 없음',!getErr());
  w.close();
}


// ───────────────────────── 월간 다이어리 회귀 ─────────────────────────
{
  section('월간 다이어리 날짜 로직');
  const w = boot(baseState()).window;
  const period = w.diaryPeriod('month', '2024-02-29');
  ck('diaryPeriod 월간 키와 표기', period.key === '2024-02' && period.label === '2월' && period.name === '월간' && period.year === '2024' && period.goal === '이달');
  const feb = w.diaryMonthCells('2024-02-12');
  const four = w.diaryMonthCells('2026-02-01');
  ck('4행 달력과 윤년 5행 달력', four.length === 28 && four[0] === '2026-02-01' && four.at(-1) === '2026-02-28' && feb.length === 35 && feb[0] === '2024-01-28' && feb.at(-1) === '2024-03-02');
  const jun = w.diaryMonthCells('2026-06-01');
  ck('30일 달력 5행 구성', jun.length === 35 && jun[0] === '2026-05-31' && jun.at(-1) === '2026-07-04');
  const aug = w.diaryMonthCells('2026-08-20');
  ck('31일 달력 6행 구성', aug.length === 42 && aug[0] === '2026-07-26' && aug.at(-1) === '2026-09-05');
  ck('월간 이동 윤년 말일 보정', w.diaryShift('month', '2024-01-31', 1) === '2024-02-29' && w.diaryShift('month', '2024-02-29', 1) === '2024-03-29');
  ck('월간 이동 연말 경계', w.diaryShift('month', '2026-12-31', 1) === '2027-01-31' && w.diaryShift('month', '2027-01-31', -1) === '2026-12-31');
  ck('주간과 일간 이동은 월간 이동과 별도', w.diaryShift('week', '2026-12-31', 1) === '2027-01-07' && w.diaryShift('day', '2026-12-31', 1) === '2027-01-01');
  const merged = w.mergeStates(
    { monthlyGoals:[{id:'mg:a',month:'2026-06',taskId:'a',updatedAt:2},{id:'mg:gone',month:'2026-06',taskId:'x',updatedAt:3}], weeklyGoals:[{id:'wg:a',week:'2026-06-07',taskId:'a',updatedAt:4}], diaryNotes:[{id:'dn:2026-06',text:'로컬',updatedAt:5}] },
    { monthlyGoals:[{id:'mg:a',month:'2026-06',taskId:'a',updatedAt:8},{id:'mg:b',month:'2026-07',taskId:'b',updatedAt:6}], weeklyGoals:[{id:'wg:b',week:'2026-06-14',taskId:'b',updatedAt:7}], diaryNotes:[{id:'dn:2026-06',text:'원격',updatedAt:9},{id:'dn:2026-07',text:'7월',updatedAt:10}], deletions:{'mg:gone':3} }
  );
  ck('mergeStates 월간 목표 충돌, 추가, 삭제 병합', merged.monthlyGoals.find(x=>x.id==='mg:a')?.updatedAt===8 && merged.monthlyGoals.filter(x=>x.id==='mg:a').length===1 && merged.monthlyGoals.some(x=>x.id==='mg:b') && !merged.monthlyGoals.some(x=>x.id==='mg:gone'));
  ck('mergeStates 월간 메모 최신 값과 별도 달 보존', merged.diaryNotes.find(x=>x.id==='dn:2026-06')?.text==='원격' && merged.diaryNotes.some(x=>x.id==='dn:2026-07'));
  ck('mergeStates 주간과 월간 목표 독립 보존', merged.weeklyGoals.length===2 && merged.monthlyGoals.length===2);
  w.close();
}

// ───────────────────────── 월간 다이어리 UI 회귀 ─────────────────────────
{
  section('월간 다이어리');
  const task={id:'mg-seed',title:'기존 월간 목표',status:'next',priority:2,due:null,tags:[],createdAt:1,updatedAt:1};
  const { $, $$, window:w, getErr }=boot(baseState({tasks:[task],monthlyGoals:[],weeklyGoals:[{id:'wg-seed',week:'2026-06-07',taskId:'mg-seed',updatedAt:1}],diaryNotes:[]}),{lastview:'diary'});
  $('.diary-tabs [data-mode="month"]').click();
  const month=$('.diary').dataset.period;
  ck('월간 탭 전환과 달력 셀 렌더 및 주간 목표 분리', month.length===7 && $$('.diary-cell[data-date]').length>=28 && !$('.diary-list').textContent.includes('기존 월간 목표'));
  $('.diary-add').click(); let popup=$('.goal-picker'), input=popup.querySelector('input');
  input.value='새 월간 목표'; input.dispatchEvent(new w.Event('input',{bubbles:true})); popup.querySelector('.diary-new button').click();
  let saved=JSON.parse(w.localStorage.getItem('flowdo.state.v1'));
  ck('월간 목표 추가 시 해당 월 키로 연결', saved.monthlyGoals.some(g=>g.month===month && saved.tasks.some(t=>t.id===g.taskId&&t.title==='새 월간 목표')));
  ck('월간 목표 추가가 주간 목표 컬렉션을 건드리지 않음', saved.weeklyGoals.length===1 && saved.weeklyGoals[0].id==='wg-seed');
  $('#diaryNext').click();
  ck('다른 달에 목표가 넘어가지 않음', !$('.diary-goal'));
  $('#diaryPrev').click();
  $('.diary-unlink').click(); saved=JSON.parse(w.localStorage.getItem('flowdo.state.v1'));
  ck('월간 목표 삭제는 연결만 제거', !saved.monthlyGoals.some(g=>g.month===month) && saved.tasks.some(t=>t.title==='새 월간 목표'));
  const note=$('#diaryNote'); note.value='월간 기록'; note.dispatchEvent(new w.Event('input',{bubbles:true}));
  $('#diaryNext').click();
  ck('다른 달 월간 목표와 메모는 분리', $('.diary').dataset.period!==month && !$('.diary-goal') && $('#diaryNote').value==='');
  $('#diaryNote').value='다음 달 기록'; $('#diaryNote').dispatchEvent(new w.Event('input',{bubbles:true}));
  $('#diaryPrev').click();
  ck('이전 달 월간 메모 복원', $('.diary').dataset.period===month && $('#diaryNote').value==='월간 기록');
  $('.diary-cell[data-date]').click();
  ck('날짜 셀은 일간 모드와 날짜 키로 전환', $('.diary').classList.contains('diary-view-day') && $('.diary').dataset.period.startsWith('day:'));
  ck('월간 다이어리 UI 런타임 오류 없음', !getErr());
  w.close();
}


// ───────────────────────── 일간 다이어리 ─────────────────────────
{
  section('일간 다이어리와 TOP 3');
  const ds='2026-12-15', next='2026-12-16';
  const task={title:'과제 회신',id:'dt',status:'next',priority:4,due:ds,tags:[],createdAt:1,updatedAt:1};
  const { $, $$, window:w, getErr }=boot(baseState({
    tasks:[task,{...task,id:'goal',title:'분석 초안',due:null,repeat:'daily'},
      {...task,id:'time',title:'교정',block:{date:ds,start:540,duration:180}},
      {...task,id:'later',title:'자료 취합',due:next,priority:1}],
    top3:{[ds]:['time','없는항목',null]},
    events:[['종일',null,null],['새벽',360,30],['아침',450,60],['동시',550,10],['야간',1330,30]]
      .map(([title,start,duration],i)=>({id:'de'+i,title,start,duration,allDay:start==null,freq:'once',startDate:ds,endDate:ds})),
    settings:{keepMonths:0}
  }),{lastview:'diary'});
  const read=()=>JSON.parse(w.localStorage.getItem('flowdo.state.v1'));
  const clickTitle=(sel,title)=>$$(sel).find(b=>b.textContent.includes(title)).click();
  $('.diary-range').click();
  $('.date-picker input').value=ds;
  $('.date-picker input').dispatchEvent(new w.Event('change'));
  $('.diary-day[data-date="'+ds+'"] .diary-date').click();
  ck('주간 날짜로 해당 일간 열기', $('.diary').dataset.period==='day:'+ds && $('.diary-range').textContent.includes('화요일'));
  ck('시간표는 08시부터 21시까지 14칸', $$('.diary-hour').length===14 && $$('.diary-hour')[0].textContent==='08' && $$('.diary-hour')[13].textContent==='21');
  ck('일간 타임박스와 겹치는 일정은 분리', $$('.diary-block').length===3 && $$('.diary-block').filter(b=>b.style.width==='50%').length===2);
  ck('TOP 3, 마감일, 타임박스가 겹쳐도 목표에만 표시', $$('.diary-goals .diary-goal').length===1 && $$('.diary-todos .diary-goal').length===1 && !$('.diary-todos').textContent.includes('교정'));
  $('.diary-agenda').click();
  ck('종일, 새벽과 야간 일정도 전체 목록에 유지', ['종일','새벽','야간'].every(t=>$('.diary-menu').textContent.includes(t)));
  $('.diary-add').click(); clickTitle('.diary-choices button','분석 초안');
  const goal=read().tasks.find(t=>t.id==='goal');
  ck('기존 목표를 연결할 때 사라진 참조를 빈칸으로 처리', read().top3[ds][1]==='goal' && read().top3UpdatedAt[ds]>0);
  ck('일간 목표는 타임박스와 동일한 우선순위와 날짜 규칙', goal.priority===2 && goal.due===ds);
  $('.diary-add').click(); clickTitle('.diary-choices button','자료 취합');
  const later=read().tasks.find(t=>t.id==='later');
  ck('기존 우선순위 1과 다른 마감일 유지', later.priority===1 && later.due===next);
  ck('일간 목표는 3개까지', !$('.diary-add') && $$('.diary-goals .diary-check').length===3);
  const toggle=()=>$('.diary-goals .diary-check[aria-label="분석 초안 완료"]').click();
  toggle(); toggle(); toggle();
  ck('반복 완료를 해제하고 다시 완료해도 다음 회차 하나만 생성', read().tasks.filter(t=>t.repeatFrom==='goal').length===1);
  clickTitle('.diary-goals .diary-goal-title','분석 초안');
  $('#f-title').value='분석 초안 작성'; $('#taskSaveBtn').click();
  const edited=read().tasks.find(t=>t.id==='goal');
  ck('완료 목표의 제목만 바꾸면 완료일과 상태 유지', edited.title==='분석 초안 작성' && edited.status==='done' && !!edited.completedAt);
  $('.diary-unlink').click();
  ck('TOP 3 해제 후 마감이 있는 할 일은 아래 목록으로 복귀', read().top3[ds][0]===null && $('.diary-todos').textContent.includes('교정'));
  const cleared=read();
  const other={top3:{[ds]:['time',null,null],[next]:['later']},top3UpdatedAt:{[ds]:1,[next]:2},updatedAt:cleared.updatedAt+100};
  for(const [a,b] of [[cleared,other],[other,cleared]]){
    const m=w.mergeStates(a,b);
    ck('다른 날 수정 후 병합해도 날짜별 목표 해제 유지', m.top3[ds][0]===null && m.top3[next][0]==='later' && m.top3UpdatedAt[ds]===cleared.top3UpdatedAt[ds]);
  }
  $('.diary-hour[data-time="17:00"]').click(); clickTitle('.diary-menu button','일정 추가');
  ck('시간표에서 일정을 추가할 때 선택 날짜와 시각 입력', $('#ev-startdate').value===ds && $('#ev-start').value==='17:00');
  $('#ev-title').value='저녁 약속'; $('#evSaveBtn').click();
  ck('일정을 저장하면 일간으로 복귀', $('.diary-blocks').textContent.includes('저녁 약속'));
  $('.diary-hour[data-time="18:00"]').click(); clickTitle('.diary-menu button','할 일 추가');
  ck('시간표에서 할 일 추가 시 선택 시간에 배치', $('#f-blockdate').value===ds && $('#f-blockstart').value==='18:00' && $('#f-due').value===ds);
  $('#f-title').value='정리'; $('#taskSaveBtn').click();
  ck('새 할 일을 시간표와 목록에서 편집 가능', $('.diary-blocks').textContent.includes('정리') && $('.diary-todos').textContent.includes('정리'));
  $('#diaryNote').value='일간 메모'; $('#diaryNote').dispatchEvent(new w.Event('input'));
  $('#diaryNext').click();
  ck('다음 날은 목표와 메모가 독립', $('.diary').dataset.period==='day:'+next && !$('.diary-goals .diary-goal') && !$('#diaryNote').value);
  $('#diaryPrev').click();
  ck('이전 날짜의 메모 복원', $('#diaryNote').value==='일간 메모');
  $('#diaryMore').click(); clickTitle('.diary-menu button','일간 타임박스');
  ck('일간 다이어리와 타임박스가 TOP 3를 공유', $('#top3').textContent.includes('자료 취합') && $('#top3').textContent.includes('분석 초안 작성'));
  ck('일간 런타임 오류 없음', !getErr());
  w.close();
}

{
  section('다이어리 목표와 기존 데이터 정리');
  const ds='2026-12-13', month='2026-12';
  const t={id:'first',title:'같은 제목',status:'next',priority:2,tags:[],due:ds,createdAt:1,updatedAt:1};
  const { $, window:w, getErr }=boot(baseState({
    tasks:[t,{...t,id:'second',createdAt:2}], top3:{[ds]:['second','first',null]},
    weeklyGoals:[{id:'wg:'+ds+':second',week:ds,taskId:'second',updatedAt:10}],
    monthlyGoals:['first','second'].map(taskId=>({id:'mg:'+month+':'+taskId,month,taskId,updatedAt:10})),
    updatedAt:42
  }));
  const read=()=>JSON.parse(w.localStorage.getItem('flowdo.state.v1'));
  ck('부팅 시 보관 대상이 없으면 기존 수정 시각 유지', read().updatedAt===42);
  $('.nav[data-view=settings]').click();
  $('#dedup').click();
  const s=read();
  ck('중복 정리 후 주간 목표가 남은 할 일을 가리킴', s.tasks.length===1 && s.weeklyGoals.length===1 && s.weeklyGoals[0].taskId==='first');
  ck('두 중복 항목을 모두 고른 달에는 기존 목표 한 건 유지', s.monthlyGoals.length===1 && s.monthlyGoals[0].taskId==='first');
  ck('중복 목표 연결의 삭제도 다른 기기에 전달', s.deletions['wg:'+ds+':second'] && s.deletions['mg:'+month+':second']);
  ck('일간 TOP 3에는 같은 원본을 한 번만 표시', s.top3[ds].join(',')==='first,,' && s.top3UpdatedAt[ds]>0);
  ck('중복 정리 런타임 오류 없음', !getErr());
  w.close();
}

{
  section('다이어리 필기 백업');
  const owner='diary-test-owner', key='2026-12';
  const { window:w, $, getErr }=boot(baseState(),{lastAuth:{id:owner}});
  const pen={id:'stroke1',side:0,at:100,width:2.5,marker:false,color:'#173864',points:[[0,0],[724,912]]};
  const sticker={id:'sticker1',side:1,at:101,emoji:'⭐',x:5,y:22,size:60,angle:90};
  const pack=rows=>({format:'teum.diary.ink.v1',rows});
  const parse=(item,ds=key)=>w.diaryBackupRows(pack([{key:ds,value:item}]),['⭐']);
  ck('월간 필기, 일간 스티커 백업 허용', parse(pen)?.length===1 && parse(sticker,'day:2024-02-29')?.length===1);
  ck('잘못된 날짜와 계정이 포함된 키 거부', !parse(pen,'2025-02-29') && !parse(pen,owner+':'+key));
  ck('허용하지 않는 좌표와 링크형 색상 거부', !parse({...pen,points:[[725,2]]}) && !parse({...pen,color:'url(#link)'}));
  const boundary={...pen,linear:true,points:[[724.0000000000001,912.0000000000001]]};
  ck('기존 분할 획에서 경계의 미세 오차만 보정하고 원본은 유지', JSON.stringify(parse(boundary)?.[0].value.points)==='[[724,912]]' && boundary.points[0][0]>724);
  ck('임의 문자열과 비정상 크기의 스티커 거부', !parse({...sticker,emoji:'<svg>'}) && !parse({...sticker,size:500}));
  ck('같은 ID를 여러 번 지정한 백업 거부', !w.diaryBackupRows(pack([{key,value:pen},{key,value:pen}]),['⭐']));
  ck('허용 목록 밖의 속성은 복원하지 않음', parse({...pen,html:'<a>'})[0].value.html===undefined);
  const storageKey='flowdo.diary.ink.v1:'+owner+':'+key;
  w.localStorage.setItem(storageKey,JSON.stringify([pen]));
  w.localStorage.setItem('flowdo.diary.ink.v1:other:'+key,JSON.stringify([sticker]));
  let blob;
  w.URL.createObjectURL=b=>{blob=b; return 'blob:fake';};
  w.HTMLAnchorElement.prototype.click=()=>{};
  $('.nav[data-view=settings]').click(); $('#expInk').click();
  await new Promise(r=>setTimeout(r,0));
  const data=await new Promise(resolve=>{const r=new w.FileReader();r.onload=()=>resolve(JSON.parse(r.result));r.readAsText(blob);});
  ck('현재 계정 필기만 내보내고 계정 id는 제외', data.rows.length===1 && data.rows[0].value.id===pen.id && !JSON.stringify(data).includes(owner));
  const incoming=pack([{key,value:{...pen,width:4.5}},{key,value:sticker}]);
  const file={text:async()=>JSON.stringify(incoming)};
  w.confirm=()=>true;
  for(let i=0;i<2;i++) await $('#inkFile').onchange({target:{files:[file]}});
  const saved=JSON.parse(w.localStorage.getItem(storageKey));
  ck('중복 백업을 복원해도 원본 획과 스티커 각각 하나 유지', saved.length===2 && saved[0].width===2.5 && saved[1].emoji==='⭐');
  const image='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const photo={...sticker,id:'photo1',emoji:'photo',image,angle:315,size:172};
  ck('사진 크기와 회전 정보 보존', w.diaryPhotoSize(image)?.join() === '1,1' && parse(photo)?.[0].value.angle===315);
  ck('사진 대신 원격 링크, 임의 SVG 또는 과대 데이터가 든 백업 거부',
    ['https://example.org/test.png','data:image/svg+xml,<svg/>',image+'a'.repeat(131072)].every(src=>!parse({...photo,image:src})));
  ck('회전한 직사각형의 빈 모서리는 지워지지 않음',!w.touchesDiarySticker(57,-57,160,40,45,10)&&w.touchesDiarySticker(57,57,160,40,45,10));
  const photoFile={text:async()=>JSON.stringify(pack([{key,value:photo}]))};
  await $('#inkFile').onchange({target:{files:[photoFile]}});
  const photoKey='flowdo.diary.ink.v1:'+owner+':photo:'+key;
  ck('사진 복원 시 구버전 필기 저장소와 분리',JSON.parse(w.localStorage.getItem(photoKey))?.[0].image===image &&
    !w.localStorage.getItem(storageKey).includes(image));
  $('#expInk').click();await sleep(0);
  const mixed=await new Promise(resolve=>{const r=new w.FileReader();r.onload=()=>resolve(JSON.parse(r.result));r.readAsText(blob);});
  ck('통합 필기 백업에 실제 지면 키와 사진 축소본 포함',mixed.rows.length===3&&mixed.rows.every(r=>r.key===key)&&!!w.diaryBackupRows(mixed,['⭐']));
  $('.nav[data-view=diary]').click(); $('[data-mode=month]').click();
  $('.diary-range').click();$('.date-picker input').value=key+'-10';$('.date-picker input').dispatchEvent(new w.Event('change'));
  const node=$('.diary-ink image');
  ck('복원한 사진 스티커의 이미지와 각도 표시',node?.getAttribute('href')===image&&node.getAttribute('transform').endsWith('rotate(315)'));
  const layer=node.parentNode;
  layer.getBoundingClientRect=()=>new w.DOMRect(0,0,724,912);
  for(const type of ['pointerdown','pointerup']){
    const ev=new w.MouseEvent(type,{bubbles:true,button:0,clientX:50,clientY:22});
    Object.defineProperties(ev,{pointerId:{value:1},pointerType:{value:'pen'}});
    node.dispatchEvent(ev);
  }
  $('.diary-sticker-edit [data-remove]').click();
  ck('사진 삭제 후 좌표와 이미지 없이 삭제 정보만 보존',JSON.parse(w.localStorage.getItem(photoKey))[0].deleted && !w.localStorage.getItem(photoKey).includes(image));
  $('[data-tool=undo]').click();
  ck('사진 삭제를 취소하면 원본 각도 복원',JSON.parse(w.localStorage.getItem(photoKey))[0].angle===315);
  ck('백업 런타임 오류 없음', !getErr());
  w.close();
}

{
  section('필기 동기화와 삭제 전파');
  const owner='ink-a', key='2026-12', id='u_'+owner+':ink:'+key, local='flowdo.diary.ink.v1:'+owner+':'+key;
  const pen={id:'pen1',side:0,at:100,width:2.5,marker:false,color:'#173864',points:[[100,100],[500,100]]};
  const sticker={id:'cat',side:1,at:101,emoji:'deco-cat',x:50,y:22,size:60,angle:90};
  const pack=items=>({format:'teum.diary.page.v1',items});
  let row=null, fail=false, beforeRead=null, conflict=false, conflicts=0, writes=0, lists=0;
  const ids=[];
  function device(){
    let session;
    const supabase={createClient:()=>({
      auth:{getSession:async()=>({data:{session:{user:{id:owner}}}}),onAuthStateChange:fn=>{session=fn;}},
      channel:()=>({on(){return this;},subscribe(){return this;}}),removeChannel(){},
      from(){
        let op='read', payload, filters={};
        return {
          select(){return this;},order(){return this;},
          like(_,pattern){filters.pattern=pattern;return this;},
          async range(a,b){
            lists++;
            return {data:row && id.startsWith(filters.pattern.slice(0,-1))?[{id,updated_at:row.updated_at}].slice(a,b+1):[]};
          },
          eq(k,v){filters[k]=v;return this;},
          upsert(v,opts){op='create';payload=v;filters.id=v.id;filters.ignore=opts.ignoreDuplicates;return this;},
          update(v){op='update';payload=v;return this;},
          async maybeSingle(){
            if(!filters.id.includes(':ink:')) return {data:{data:baseState(),updated_at:'2026-01-01T00:00:00.000Z'}};
            ids.push(filters.id);
            if(op==='read'){
              if(beforeRead){ const wait=beforeRead; beforeRead=null; await wait(); }
              return {data:structuredClone(row)};
            }
            if(fail) return {error:new Error('전송 차단')};
            if(conflict){
              conflict=false;
              row={data:pack([...row.data.items,{...sticker,id:'newcat'}]),updated_at:'2027-01-01T00:00:00.000Z'};
            }
            if(op==='create'?row&&filters.ignore:filters.updated_at!==row?.updated_at){conflicts++;return {data:null};}
            row=structuredClone(payload);writes++;
            return {data:{updated_at:row.updated_at}};
          }
        };
      }
    })};
    const d=boot(baseState(),{lastview:'diary',lastAuth:{id:owner},supabase});
    d.settings=()=>d.$('.nav[data-view=settings]').click();
    d.sync=async()=>{ d.window.dispatchEvent(new d.window.Event('focus'));await sleep(0); };
    d.switchTo=async id=>{session('SIGNED_IN',{user:{id}});await sleep(0);};
    d.read=()=>JSON.parse(d.window.localStorage.getItem(local)||'[]');
    return d;
  }
  const a=device(),b=device(),w=a.window;
  await sleep(0);
  const gone={id:pen.id,deleted:true,updatedAt:150};
  const merge=(x,y)=>w.mergeDiaryInk(x,y).items;
  ck('동시각 삭제와 편집이 병합 순서에 무관하게 삭제로 수렴', [true,false].every(reverse=>{
    const pair=[[gone],[{...pen,updatedAt:150}]];
    return merge(...(reverse?pair.reverse():pair))[0].deleted;
  }));
  ck('최신 실행 취소는 삭제보다 우선',!merge([gone],[{...pen,updatedAt:151}])[0].deleted);
  const parse=items=>w.readDiaryInk(key,pack(items),['deco-cat']);
  ck('서버의 유효한 분할 획, 삭제, 스티커 복원',parse([{...pen,id:'split',linear:true},gone,sticker]).some(x=>x.linear));
  ck('알 수 없는 모양, 중복 ID, 비정상 삭제 시각 거부',!parse([{...sticker,emoji:'untrusted'}])&&!parse([gone,pen])&&!parse([{...gone,updatedAt:'bad'}]));
  a.window.localStorage.setItem(local,JSON.stringify([pen]));
  a.window.localStorage.setItem('flowdo.diary.ink.v1:other:'+key,JSON.stringify([sticker]));
  b.window.localStorage.setItem(local,JSON.stringify([sticker]));
  a.settings(); b.settings();
  await a.sync();
  ck('동기화를 켜기 전에는 기존 로컬 필기를 조회하거나 전송하지 않음',!a.$('#inkSync').checked && !lists && !ids.length);
  a.$('#inkSync').click();await sleep(0);
  ck('기존 필기를 해당 계정 지면에만 올리고 ISO 시각 사용',row?.data.items.length===1 && row.data.items[0].id===pen.id && Number.isFinite(Date.parse(row.updated_at)) && ids.every(k=>k===id));
  conflict=true; b.$('#inkSync').click();await sleep(0);
  ck('공동 편집 충돌 후 다시 읽어 양쪽 항목 유지',conflicts===1&&row?.data.items.length===3&&b.read().length===3);
  await a.sync();
  ck('다른 기기에서 추가한 스티커 내려받기',a.read().length===3&&a.read().some(x=>x.id==='newcat'));
  const n=writes, reads=ids.length;await a.sync();await b.sync();
  ck('완료된 지면은 좌표를 다시 읽거나 전송하지 않음',n===writes&&reads===ids.length);
  a.$('.nav[data-view=diary]').click();a.$('[data-mode=month]').click();
  a.$('.diary-range').click();a.$('.date-picker input').value=key+'-15';
  a.$('.date-picker input').dispatchEvent(new w.Event('change'));
  const layer=a.$('.diary-ink');
  layer.getBoundingClientRect=()=>new w.DOMRect(0,0,724,912);
  a.$('button[data-tool=lasso]').click();
  for(const [type,x,y] of [['down',80,70],['move',520,70],['move',520,130],['up',80,130]]){
    const ev=new w.MouseEvent('pointer'+type,{bubbles:true,button:0,clientX:x,clientY:y});
    Object.defineProperties(ev,{pointerId:{value:7},pointerType:{value:'pen'}});
    layer.dispatchEvent(ev);
  }
  a.$('.diary-lasso-copy').click();
  a.$('button[data-tool=color]').click();
  const picker=a.$('.diary-popup input[type=color]');
  picker.value='#c65c20'; picker.dispatchEvent(new w.Event('change'));
  a.$('.diary-tool-done').click(); a.$('.diary-lasso-done').click();
  await a.sync();await b.sync();
  ck('올가미로 직접 고른 색이 기존 획 ID로 동기화',b.read().some(x=>x.id===pen.id && x.color==='#c65c20') && b.read().length===3);
  a.$('[data-tool=undo]').click();await a.sync();await b.sync();
  ck('올가미 색 변경 취소도 다른 기기에 반영',b.read().some(x=>x.id===pen.id && x.color===pen.color));
  a.$('[data-tool=eraser]').click();a.$('.diary-eraser [data-erase=stroke]').click();
  for(const type of ['pointerdown','pointerup']){
    const ev=new w.MouseEvent(type,{bubbles:true,button:0,clientX:200,clientY:100});
    Object.defineProperties(ev,{pointerId:{value:1},pointerType:{value:'pen'}});
    layer.dispatchEvent(ev);
  }
  fail=true;await a.sync();
  ck('전송 실패 후에도 로컬 삭제 기록 유지',a.read().some(x=>x.deleted) && !row.data.items.some(x=>x.deleted));
  fail=false;await a.sync();await b.sync();
  ck('연결 복구 후 지운 획이 다른 기기에서 되살아나지 않음',b.read().some(x=>x.deleted&&x.id===pen.id)&&!b.read().some(x=>x.points));
  a.$('[data-tool=undo]').click();await a.sync();await b.sync();
  ck('삭제 취소 후 다른 기기에 원본 획 다시 표시',b.read().some(x=>x.id===pen.id&&x.points?.length===2));
  a.$('button[data-tool=eraser]').click();a.$('.diary-eraser [data-erase=part]').click();
  for(const type of ['pointerdown','pointerup']){
    const ev=new w.MouseEvent(type,{bubbles:true,button:0,clientX:250,clientY:100});
    Object.defineProperties(ev,{pointerId:{value:2},pointerType:{value:'pen'}});
    layer.dispatchEvent(ev);
  }
  await a.sync();
  ck('부분 지우기는 두 조각을 전송하고 취소 한 건으로 보관',row.data.items.filter(x=>x.linear).length===2 && !a.$('[data-tool=undo]').disabled);
  w.confirm=()=>true;
  a.$('button[data-tool=eraser]').click();a.$('[data-clear-ink=all]').click();
  await a.sync();await b.sync();
  ck('다른 기기에도 두 조각의 삭제가 반영되고 스티커 유지',b.read().filter(x=>x.deleted).length===2 &&
    b.read().filter(x=>x.emoji).length===2 && !b.read().some(x=>x.points));
  a.$('[data-tool=undo]').click();await a.sync();await b.sync();
  ck('한 번에 지우기 취소도 다른 기기에 반영',b.read().filter(x=>x.linear).length===2);
  row.data.items=row.data.items.map(x=>x.id===pen.id?{id:x.id,deleted:true,updatedAt:x.updatedAt+1}:x);
  row.updated_at='2029-01-01T00:00:00.000Z';
  await a.sync();
  a.$('[data-tool=undo]').click();
  ck('다른 기기가 한 조각을 지운 뒤 이전 분할 취소로 나머지를 지울 수 없음',a.$('[data-tool=undo]').disabled && a.$$('.diary-ink path').length===1 && a.read().filter(x=>x.points).length===1);
  a.$('button[data-tool=lasso]').click();
  a.$('.diary-lasso-paste').click();
  for(const type of ['pointerdown','pointerup']){
    const ev=new w.MouseEvent(type,{bubbles:true,button:0,clientX:300,clientY:310});
    Object.defineProperties(ev,{pointerId:{value:3},pointerType:{value:'pen'}});
    layer.dispatchEvent(ev);
  }
  const copyId=a.$('.diary-ink .chosen').dataset.id;
  await a.sync();await b.sync();
  ck('복사본만 새 ID로 동기화하고 원래 획의 삭제 기록 보존',copyId!==pen.id && b.read().some(x=>x.id===copyId && x.points?.length===2) &&
    b.read().some(x=>x.id===pen.id && x.deleted));
  const beforePinch=b.read().find(x=>x.id===copyId);
  const [px,py]=beforePinch.points[0];
  const realNow=a.window.performance.now.bind(a.window.performance);
  a.window.performance.now=()=>realNow()+500;
  for(const [id,type,x,y] of [[11,'down',px,py],[12,'down',px+40,py],[12,'move',px,py+80],[11,'up',px,py],[12,'up',px,py+80]]){
    const ev=new w.MouseEvent('pointer'+type,{bubbles:true,cancelable:true,button:0,clientX:x,clientY:y});
    Object.defineProperties(ev,{pointerId:{value:id},pointerType:{value:'touch'}});
    layer.dispatchEvent(ev);
  }
  a.window.performance.now=realNow;
  await a.sync();await b.sync();
  const afterPinch=b.read().find(x=>x.id===copyId);
  ck('올가미 두 손가락 확대·회전이 기존 획 ID로 동기화',afterPinch && afterPinch.width===beforePinch.width*2 &&
    Math.abs((afterPinch.points[1][1]-afterPinch.points[0][1])-(beforePinch.points[1][0]-beforePinch.points[0][0])*2)<.2);
  a.$('[data-tool=undo]').click();await a.sync();await b.sync();
  ck('올가미 확대·회전 취소도 다른 기기에 반영',
    JSON.stringify(b.read().find(x=>x.id===copyId)?.points)===JSON.stringify(beforePinch.points) &&
    b.read().find(x=>x.id===copyId)?.width===beforePinch.width);
  // 취소 후 삭제 테스트를 위해 복사본만 다시 선택한다.
  for(const [type,x,y] of [['down',80,250],['move',520,250],['move',520,370],['up',80,370]]){
    const ev=new w.MouseEvent('pointer'+type,{bubbles:true,button:0,clientX:x,clientY:y});
    Object.defineProperties(ev,{pointerId:{value:8},pointerType:{value:'pen'}});
    layer.dispatchEvent(ev);
  }
  a.$('.diary-lasso-delete').click();await a.sync();await b.sync();
  ck('선택 삭제는 다른 기기에서도 복사본만 지움',b.read().some(x=>x.id===copyId && x.deleted) && b.read().filter(x=>x.points).length===1);
  a.$('.toast-undo').click();await a.sync();await b.sync();
  ck('선택 삭제 취소 후 다른 기기에도 복사본 복원',b.read().some(x=>x.id===copyId && x.points?.length===2));
  row.data=pack([...row.data.items,{...sticker,id:'late'}]);row.updated_at='2030-01-01T00:00:00.000Z';
  let release;
  beforeRead=()=>new Promise(resolve=>{release=resolve;});
  await b.sync(); b.$('#inkSync').click(); release(); await sleep(0);
  ck('꺼진 뒤 도착한 응답 무시',!b.read().some(x=>x.id==='late') && !b.$('#inkSync').checked);
  beforeRead=()=>new Promise(resolve=>{release=resolve;});
  await a.sync();await a.switchTo('ink-b');release();await sleep(0);
  a.$('button[data-tool=lasso]').click();
  ck('계정 전환 시 이전 계정의 임시 복사본은 붙여넣기 불가',a.$('.diary-lasso-paste').hidden && a.$('.diary-lasso-paste').disabled);
  a.settings();
  ck('계정이 바뀌면 최종 응답을 무시하고 새 계정은 동기화 꺼짐',!a.read().some(x=>x.id==='late')&&!a.$('#inkSync').checked&&ids.every(k=>k===id));
  ck('필기 전용 동기화 런타임 오류 없음',!a.getErr()&&!b.getErr());
  a.window.close();b.window.close();
}

{
  section('두 기기의 다이어리 동기화');
  const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const row={id:'u_diary-user',data:baseState(),updated_at:'2026-01-01T00:00:00.000Z'};
  const writes=[], conflicts=[];
  const mock={createClient:()=>({
    auth:{getSession:async()=>({data:{session:{user:{id:'diary-user'}}}}),onAuthStateChange:()=>{}},
    channel:()=>({on(){return this;},subscribe(){return this;}}),
    from:()=>({
      select(){return {eq:()=>({maybeSingle:async()=>({data:structuredClone(row)})})};},
      async upsert(payload){writes.push(payload);Object.assign(row,structuredClone(payload));return {error:null};},
      update(payload){
        const conditions={};
        return {
          eq(k,v){conditions[k]=v;return this;},select(){return this;},
          async maybeSingle(){
            if(conditions.id!==row.id || conditions.updated_at!==row.updated_at){conflicts.push(conditions);return {data:null,error:null};}
            writes.push(payload);Object.assign(row,structuredClone(payload));return {data:{updated_at:row.updated_at},error:null};
          }
        };
      }
    })
  })};
  function device(){
    const g=boot(baseState(),{lastview:'diary',supabase:mock});
    const timer=g.window.setTimeout.bind(g.window);
    let pending;
    g.window.setTimeout=(fn,delay,...args)=>{
      if(delay===1200){ pending=fn; return 0; }
      return timer(fn,delay,...args);
    };
    g.flush=async()=>{const push=pending;pending=null;await push?.();await sleep(0);};
    return g;
  }
  const a=device(), b=device();
  await sleep(0);
  const sig=a.window.stateSignature;
  const original={tasks:[{id:'b',title:'B'},{id:'a',title:'A'}],top3:{day:['a','b']},updatedAt:1};
  const reordered={updatedAt:2,top3:{day:['a','b']},tasks:[{title:'A',id:'a'},{title:'B',id:'b'}]};
  ck('JSONB의 키 순서와 항목 병합 순서가 달라도 같은 내용으로 판단',sig(original)===sig(reordered) && original.tasks[0].id==='b');
  ck('TOP 3의 순서 변경은 저장 대상',sig(original)!==sig({...reordered,top3:{day:['b','a']}}));
  a.$('[data-mode=month]').click();
  a.$('.diary-add').click();
  const input=a.$('.diary-new input');
  input.value='데스크톱 월간 목표';input.dispatchEvent(new a.window.Event('input'));
  a.$('.diary-new button').click();
  const note=b.$('#diaryNote');note.focus();note.value='태블릿 기록';note.dispatchEvent(new b.window.Event('input'));
  await a.flush();await b.flush();
  ck('태블릿 입력 중 원본 textarea와 조합 상태 유지', note===b.$('#diaryNote') && b.window.document.activeElement===note);
  ck('동시에 저장해도 먼저 저장한 다른 기기의 월간 목표 보존', row.data.monthlyGoals?.length===1 && row.data.tasks.some(t=>t.title==='데스크톱 월간 목표'));
  note.value='태블릿 기록 수정';note.dispatchEvent(new b.window.Event('input'));
  note.blur();await sleep(0);
  ck('입력 종료 후 보류한 병합을 폴링 전에 재개',row.data.diaryNotes?.some(n=>n.text==='태블릿 기록 수정'));
  await b.flush();
  ck('다른 기기의 목표와 태블릿 메모가 병합본에 함께 존재', row.data.monthlyGoals?.length===1 && row.data.diaryNotes?.some(n=>n.text==='태블릿 기록 수정'));
  ck('충돌한 기기는 기대 시각을 확인하고 다시 병합',conflicts.length>0 && writes.every(p=>typeof p.updated_at==='string' && Number.isFinite(Date.parse(p.updated_at))));
  a.window.dispatchEvent(new a.window.Event('focus'));await sleep(0);
  a.$('[data-mode=week]').click();
  ck('다른 기기에 주간 메모 도착', a.$('#diaryNote').value==='태블릿 기록 수정');
  const count=writes.length;
  a.window.dispatchEvent(new a.window.Event('focus'));b.window.dispatchEvent(new b.window.Event('focus'));await sleep(0);
  ck('병합 후 내용이 같으면 다시 업로드하지 않음',writes.length===count);
  ck('동기화 UI 런타임 오류 없음', !a.getErr()&&!b.getErr());
  a.window.close();b.window.close();
}

{
  section('월간에서 주간과 일간으로 목표 연결');
  const { $, $$, window:w, getErr }=boot(baseState({
    tasks:['다른 일','이번 달 계획','다음 달 계획'].map((title,i)=>({id:'t'+i,title,priority:i?4:1,status:'next',due:null,createdAt:i,updatedAt:1,tags:[]})),
    monthlyGoals:['2026-12','2027-01'].map((month,i)=>({id:'mg:'+month+':t'+(i+1),month,taskId:'t'+(i+1),updatedAt:1}))
  }),{lastview:'diary'});
  $('.diary-range').click(); $('.date-picker input').value='2026-12-31';
  $('.date-picker input').dispatchEvent(new w.Event('change'));
  ck('월간 목표는 주간에 자동 등록하지 않음', !$('.diary-goal'));
  $('.diary-add').click();
  const buttons=$$('.diary-choices button');
  ck('연말 주에는 두 달 목표를 먼저 표시', buttons.slice(0,2).every(b=>b.textContent.includes('월 목표')) && buttons[2].textContent.includes('다른 일'));
  buttons.find(b=>b.textContent.includes('이번 달 계획')).click();
  $('.diary-day[data-date="2026-12-31"] .diary-date').click();
  $('.diary-add').click();
  ck('일간에서는 선택한 주간 목표가 첫 후보', $('.diary-choices button').textContent.includes('이번 달 계획') && $('.diary-choices button').textContent.includes('주간 목표'));
  $('.diary-choices button').click();
  $('.diary-goals .diary-check').click();
  const data=JSON.parse(w.localStorage.getItem('flowdo.state.v1'));
  ck('월간, 주간, 일간에서 같은 할 일 id 사용',data.tasks.length===3 && data.weeklyGoals[0].taskId==='t1' && data.top3['2026-12-31'][0]==='t1');
  $('[data-mode=week]').click();
  ck('일간 완료가 주간에도 반영', $('.diary-goals .diary-check').getAttribute('aria-checked')==='true');
  $('[data-mode=month]').click();
  ck('일간 완료가 월간에도 반영', $('.diary-goals .diary-check').getAttribute('aria-checked')==='true');
  ck('기간 간 연결 런타임 오류 없음', !getErr());
  w.close();
}

{
  section('같은 브라우저에서 다이어리 계정 전환');
  let onSession, resolveInitial, releaseRead, delayRead=false;
  const initial=new Promise(resolve=>{resolveInitial=resolve;});
  const id='dn:'+bootWeek();
  function bootWeek(){const d=new Date(today); d.setDate(d.getDate()-d.getDay());return fmt(d);}
  const notes=(text,updatedAt)=>baseState({diaryNotes:[{id,text,updatedAt}],updatedAt});
  const remote={u_alpha:notes('A 이전',1),u_beta:notes('B 원본',2)}, writes=[];
  const mock={createClient:()=>({
    auth:{getSession:()=>initial,onAuthStateChange:fn=>{onSession=fn;}},
    channel:()=>({on(){return this;},subscribe(){return this;}}),removeChannel(){},
    from:()=>({
      select:()=>({eq:(field,key)=>({maybeSingle:async()=>{
        if(delayRead){delayRead=false;await new Promise(resolve=>{releaseRead=resolve;});}
        return {data:{data:structuredClone(remote[key]),updated_at:'2026-01-01T00:00:00.000Z'}};
      }})}),
      update(payload){
        const cond={};
        return {eq(k,v){cond[k]=v;return this;},select(){return this;},async maybeSingle(){
          writes.push(cond.id);remote[cond.id]=structuredClone(payload.data);return {data:{updated_at:payload.updated_at}};
        }};
      }
    })
  })};
  const {window:w,$,getErr}=boot(notes('A 최신',3),{lastview:'diary',lastAuth:{id:'alpha'},supabase:mock});
  const switchTo=async id=>{onSession('SIGNED_IN',{user:{id}});await sleep(0);};
  await switchTo('beta');
  ck('A의 최신 로컬 메모를 B의 기존 데이터에 병합하지 않음',$('#diaryNote').value==='B 원본' && remote.u_beta.diaryNotes[0].text==='B 원본' && !writes.includes('u_beta'));
  resolveInitial({data:{session:{user:{id:'alpha'}}}});await sleep(0);
  ck('뒤늦게 도착한 초기 세션이 현재 계정을 바꾸지 않음',$('#diaryNote').value==='B 원본' && JSON.parse(w.localStorage.getItem('flowdo.lastAuth')).id==='beta');
  $('#diaryNote').value='B 수정';$('#diaryNote').dispatchEvent(new w.Event('input'));
  ck('B의 변경을 분리해 저장하고 기존 A의 키와 내용을 유지',JSON.parse(w.localStorage.getItem('flowdo.state.v1')).diaryNotes[0].text==='A 최신' && JSON.parse(w.localStorage.getItem('flowdo.state.v1:u_beta')).diaryNotes[0].text==='B 수정');
  delayRead=true;w.dispatchEvent(new w.Event('focus'));
  await switchTo('alpha');releaseRead();await sleep(0);
  ck('계정 변경 전의 늦은 응답을 무시하고 A의 로컬 변경을 복원',$('#diaryNote').value==='A 최신' && remote.u_alpha.diaryNotes[0].text==='A 최신');
  await switchTo('beta');
  ck('B의 미전송 변경은 B 계정으로만 전송',$('#diaryNote').value==='B 수정' && remote.u_beta.diaryNotes[0].text==='B 수정' && remote.u_alpha.diaryNotes[0].text==='A 최신');
  const left=notes('동시 편집 A',10),right=notes('동시 편집 B',10);
  left.top3={day:['a']};right.top3={day:['b']};left.top3UpdatedAt=right.top3UpdatedAt={day:10};
  const ab=w.mergeStates(left,right), ba=w.mergeStates(right,left);
  ck('동시각에 편집한 같은 메모와 TOP 3가 기기 순서와 무관하게 수렴',ab.diaryNotes[0].text===ba.diaryNotes[0].text && ab.top3.day[0]===ba.top3.day[0]);
  let server=ab;
  for(let i=0;i<12;i++) server=w.mergeStates(i%2?left:right,server);
  ck('동일 시각 편집 후 교대로 12번 병합해도 서버 내용 유지',w.stateSignature(server)===w.stateSignature(ab));
  ck('계정 변경 런타임 오류 없음', !getErr());
  w.close();
}

{
  section('앱 버전과 배포 캐시 분리');
  const files=siteFiles();
  const read=file=>fs.readFileSync(path.join(ROOT,file));
  const pkg=JSON.parse(read('package.json'));
  const changed=(name,data)=>siteFiles(file=>file===name?data:read(file));
  const cache=site=>site.get('service-worker.js').match(/const CACHE = '([^']+)'/)[1];
  const first=cache(files);
  const app=boot(baseState(),{html:files.get('index.html')});
  app.$('.nav[data-view=settings]').click();
  ck('설정에서 배포한 제품 버전만 표시',app.$('#appVersion')?.textContent==='틈 앱 버전 '+pkg.version && !app.getErr());
  app.window.close();
  ck('같은 파일의 재배포는 같은 캐시 사용',/^teum-assets-[a-f0-9]{16}$/.test(first) && cache(siteFiles())===first);
  ck('문서와 테스트, 배포 도구는 앱 캐시와 분리',!files.has('tests/run.mjs') && !files.has('package.json') &&
    cache(changed('README.md','설명 수정'))===first && cache(changed('package.json',JSON.stringify({...pkg,description:'편집'})))===first);
  ck('모든 오프라인 파일과 워커 변경은 버전 숫자를 건드리지 않고 캐시 갱신',
    ['app.js','logic.js','styles.css','index.html','vendor/perfect-freehand.js','icons/icon-192.png','service-worker.js'].every(file=>{
      const edited=changed(file,Buffer.concat([read(file),Buffer.from('\n')]));
      return cache(edited)!==first && edited.get('index.html').includes('content="'+pkg.version+'"');
    }));
  const release=changed('package.json',JSON.stringify({...pkg,version:'8.2.1'}));
  ck('제품 버전만 올려도 설정과 캐시 갱신',release.get('index.html').includes('name="application-version" content="8.2.1"') && cache(release)!==first);
  let failed=false;
  try{changed('package.json','{"version":"v103"}');}catch{failed=true;}
  ck('캐시 번호를 앱 버전으로 잘못 입력하면 배포 중단',failed);
}

{
  section('설정에서 마지막 업데이트와 최신 배포 확인');
  const instant='2026-12-31T18:05:00.000Z';
  const files=siteFiles(undefined,new Date(instant));
  const deployed=JSON.parse(files.get('update.json'));
  const repeated=siteFiles(undefined,new Date('2027-01-02T01:27:00Z'));
  const later=JSON.parse(repeated.get('update.json'));
  ck('배포 시각만 달라지면 캐시와 파일 식별자 유지',later.updatedAt!==deployed.updatedAt && later.build===deployed.build &&
    repeated.get('service-worker.js')===files.get('service-worker.js') && files.get('service-worker.js').includes(deployed.build));
  const {window:w,$,getErr}=boot(baseState(),{html:files.get('index.html')});
  let remote=later, requests=0, url, options;
  w.fetch=async(path,opts)=>{
    requests++;url=path;options=opts;
    if(!remote) throw Error('연결 끊김');
    return {ok:true,json:async()=>remote};
  };
  $('.nav[data-view=settings]').click();
  const status=()=>$('#appUpdateStatus').textContent, button=$('#checkAppUpdate');
  const date=$('#appUpdated').textContent;
  ck('기기 시간대와 관계없이 한국 날짜와 시각으로 표시',date.replace(/\s/g,'')==='2027.01.01.03:05(한국시간)' &&
    $('#appUpdated').dateTime===instant && deployed.updatedAt===instant);
  await sleep(0);
  ck('설정 진입 시 캐시를 우회하고 내용이 같으면 최신으로 판정',requests===1 && url.startsWith('update.json?') &&
    options.cache==='no-store' && status()==='최신 업데이트가 적용되었습니다.' && !button.disabled);
  remote=null;
  await button.onclick();
  ck('연결 실패 시 현재 배포 날짜를 보존하고 재시도 허용',status().includes('확인할 수 없습니다') &&
    $('#appUpdated').textContent===date && !button.disabled);
  Object.defineProperty(w.navigator,'onLine',{value:false,configurable:true});
  await button.onclick();
  ck('오프라인에서는 최신으로 잘못 표시하지 않음',status().includes('오프라인') && $('#appUpdated').textContent===date);
  delete w.navigator.onLine;
  remote={build:'broken'};
  await button.onclick();
  ck('비정상 응답으로 최신 여부를 단정하지 않음',status().includes('확인할 수 없습니다') && button.textContent==='업데이트 확인');
  remote={...deployed,build:'0123456789abcdef'};
  await button.onclick();
  ck('버전과 시각이 같아도 내용이 다르면 적용 버튼 제공',button.textContent==='업데이트 적용' &&
    status().includes('새 업데이트') && !w.sessionStorage.getItem('flowdo.checkUpdate'));
  let updateCount=0;
  Object.defineProperty(w.navigator,'serviceWorker',{value:{getRegistration:async()=>({
    update:async()=>{updateCount++;throw Error('설치 실패');}
  })}});
  await button.onclick();
  ck('설치 실패 시 기존 화면을 유지하고 재시도 가능',updateCount===1 && !button.disabled &&
    status().includes('적용할 수 없습니다') && !w.sessionStorage.getItem('flowdo.checkUpdate') && !getErr());
  w.close();
}

{
  section('다이어리 배포와 서비스 워커 캐시 갱신');
  const scope='https://imeru.github.io/teum/', handlers={}, deleted=[];
  let installed=[], current, claimed=false, activated=false, fail=false, lookup;
  const worker={
    registration:{scope},location:new URL(scope+'service-worker.js'),
    addEventListener(type,fn){handlers[type]=fn;},
    skipWaiting(){activated=true;},
    clients:{claim(){claimed=true;}}
  };
  const cacheStorage={
    async open(key){
      current=key;
      return {async addAll(requests){if(fail) throw Error('연결 끊김');installed=requests;}};
    },
    async keys(){return ['teum-v21','teum-v103','teum-assets-0000000000000000',current,'other-app','teum-backup'];},
    async delete(key){deleted.push(key);},
    async match(request,options){lookup=options.cacheName;return '캐시 응답';}
  };
  const site=siteFiles(),source=site.get('service-worker.js');
  new Function('self','caches',source)(worker,cacheStorage);
  const run=type=>new Promise((resolve,reject)=>handlers[type]({waitUntil:promise=>promise.then(resolve,reject)}));
  fail=true;
  await run('install').catch(()=>{});
  ck('파일 다운로드 실패 시 새 버전을 활성화하지 않음',!activated);
  fail=false;
  await run('install');
  ck('이전 버전 HTTP 캐시를 재사용하지 않고 앱 파일 전체 갱신',activated && installed.length>0 && installed.every(r=>r.cache==='reload' && r.url.startsWith(scope)));
  ck('첫 페이지와 다이어리 스크립트, 폰트를 오프라인으로 설치',['','index.html','logic.js','app.js','styles.css','vendor/PretendardVariable.woff2'].every(p=>installed.some(r=>r.url===scope+p)));
  ck('캐시 대상 전체가 실제 배포본에 포함',installed.every(r=>site.has(r.url.slice(scope.length)||'index.html')));
  await run('activate');
  ck('숫자 캐시와 이전 해시는 삭제하고 현재 캐시와 다른 앱의 캐시는 유지',claimed &&
    deleted.join(',')==='teum-v21,teum-v103,teum-assets-0000000000000000');
  const request=(url,method='GET')=>{
    let response;
    handlers.fetch({request:new Request(url,{method}),respondWith:r=>{response=r;}});
    return response;
  };
  ck('현재 배포의 캐시만 조회',await request(scope+'app.js')==='캐시 응답' && lookup===current);
  let intercepted=false;
  handlers.fetch({request:new Request(scope+'update.json?t=123',{cache:'no-store'}),respondWith:()=>{intercepted=true;}});
  ck('배포 확인용 요청과 응답은 서비스 워커 캐시에서 제외',!intercepted && !installed.some(r=>r.url.includes('update.json')));
  ck('다른 앱, 외부 요청, 쓰기 요청은 가로채지 않음',!request(scope+'../other/') && !request('https://example.org/data') && !request(scope,'POST'));
}

{
  section('설정의 동기화 확인');
  const account='u_sync-check', original=baseState({diaryNotes:[{id:'dn:2026-12',text:'기존 메모',updatedAt:5}]});
  const rows=new Map([[account,{data:original,updated_at:'2026-12-01T00:00:00Z'}]]);
  const writes=[], removed=[];
  let denyInsert=false, failUpdate=false, conflicts=0;
  const mock={createClient:()=>({
    auth:{getSession:async()=>({data:{session:{user:{id:'sync-check'}}}}),onAuthStateChange(){}},
    channel:()=>({on(){return this;},subscribe(){return this;}}),
    from(){
      const conditions={};
      let action='read', payload;
      return {
        select(){return this;},eq(k,v){conditions[k]=v;return this;},
        upsert(data,opts){action='insert';payload=data;conditions.id=data.id;ck('생성 시 동일 키 덮어쓰기 방지',opts?.ignoreDuplicates===true);return this;},
        update(data){action='update';payload=data;return this;},
        delete(){action='delete';return this;},
        async maybeSingle(){
          const id=conditions.id, row=rows.get(id);
          if(action==='read')return {data:structuredClone(row)};
          writes.push(id);
          if(action==='delete'){removed.push(id);rows.delete(id);return {data:{id}};}
          if(action==='insert' && (row || denyInsert))return {data:null};
          if(action==='update' && failUpdate)throw Error('오프라인');
          if(action==='update' && conditions.updated_at!==row.updated_at){conflicts++;return {data:null};}
          rows.set(id,payload);return {data:{updated_at:payload.updated_at}};
        }
      };
    }
  })};
  const {window:w,$,getErr}=boot(null,{supabase:mock});
  await sleep(0);
  $('.nav[data-view=settings]').click();
  const check=async()=>{await $('#cf-check').onclick();return $('#cf-check').parentElement.textContent;};
  ck('사용자가 확인하기 전에는 임시 행을 만들지 않음',writes.length===0);
  ck('정상 저장과 이전 버전 쓰기 거절 후 임시 데이터 삭제',(await check()).includes('임시 메모를 삭제했습니다.') && conflicts===1 && rows.size===1);
  failUpdate=true;
  ck('수정에 실패해도 생성된 행 정리',(await check()).includes('확인하지 못했습니다') && removed.length===2 && rows.size===1);
  denyInsert=true;
  ck('생성이 거부된 행은 삭제하지 않음',(await check()).includes('저장하지 못했습니다') && removed.length===2);
  ck('모든 쓰기와 삭제 범위는 새 임시 키뿐',writes.every(key=>key.startsWith(account+':check:')) && new Set(writes).size===3 && rows.get(account).data===original);
  ck('동기화 확인 후 버튼 활성화와 런타임 오류 없음',!$('#cf-check').disabled && !getErr());
  w.close();
}

{
  section('월간, 주간, 일간 PDF 저장 버튼');
  const ds='2026-12-15';
  const task={id:'early',title:'이른 일정',status:'next',priority:3,tags:[],createdAt:1,updatedAt:1,block:{date:ds,start:360,duration:30}};
  const {window:w,$,getErr}=boot(baseState({tasks:[task]}),{lastview:'diary'});
  const downloads=[],labels=[];
  let current;
  const ctx={measureText:value=>({width:String(value).length*10}),fillText:value=>labels.push(String(value)),
    fillRect(){},scale(){},save(){},restore(){},beginPath(){},rect(){},clip(){},strokeRect(){}};
  w.HTMLCanvasElement.prototype.getContext=()=>ctx;
  w.HTMLCanvasElement.prototype.toBlob=fn=>fn({type:'image/jpeg',arrayBuffer:async()=>new w.Uint8Array([255,216,255,217]).buffer});
  w.URL.createObjectURL=blob=>{ current=blob;return 'blob:diary'; };
  w.HTMLAnchorElement.prototype.click=function(){downloads.push([this.download,current.type]);};
  $('.diary-range').click(); $('.date-picker input').value=ds; $('.date-picker input').dispatchEvent(new w.Event('change'));
  for(const mode of ['month','week','day']){
    $('[data-mode='+mode+']').click();
    $('#diaryNote').value='시작\n'+'첫 장 이후\n'.repeat(36)+'마지막 메모';
    $('#diaryNote').dispatchEvent(new w.Event('input'));
    labels.length=0;
    $('#diaryMore').click(); $('#diaryPdf').click();
    await sleep(0);
    const file=downloads.at(-1);
    ck(mode+' PDF 이름과 형식 확인',file?.[0].startsWith('TEUM-'+mode+'-2026-12') && file[0].endsWith('.pdf')&&file[1]==='application/pdf');
    ck(mode+' 메모의 끝까지 출력',labels.includes('마지막 메모') && labels.includes('이어지는 기록'));
  }
  ck('시간표 밖의 타임박스 시각을 PDF에 포함',labels.includes('06:00 이른 일정'));
  ck('세 지면의 내보내기 중 런타임 오류 없음',downloads.length===3&&!getErr());
  w.close();
}

{
  section('다이어리 PDF 내보내기');
  const w = boot().window;
  const pages = [55, 193].map(n => new w.Uint8Array([255, 216, n, 0, 255, 217]));
  // latin1은 문자 인덱스와 원본 바이트 위치가 일치한다.
  const binary = bytes => Buffer.from(bytes).toString('latin1');
  const expected = pages.map(binary);
  const bytes = w.diaryPdfBytes(pages);
  const pdf = binary(bytes);
  ck('PDF 1.4 바이트 배열 반환', bytes instanceof w.Uint8Array && /^%PDF-1\.4\b/.test(pdf));

  const objects = [...pdf.matchAll(/\b(\d+)\s+(\d+)\s+obj\b([\s\S]*?)\bendobj\b/g)];
  const body = id => objects.find(m => m[1] === id)?.[3] || '';
  const pos = Number(pdf.match(/startxref\s+(\d+)\s+%%EOF\s*$/)?.[1]);
  const table = pdf.slice(pos).match(/^xref\s+0\s+(\d+)\s+([\s\S]*?)\btrailer\b/);
  const rows = [...(table?.[2] || '').matchAll(/(\d+)\s+(\d+)\s+([nf])\b/g)];
  ck('startxref가 교차 참조표를 가리키고 항목 수가 일치함',
    rows.length === Number(table?.[1]) && rows[0]?.[3] === 'f');
  ck('모든 사용 중인 항목이 해당 객체의 첫 바이트를 가리킴',
    objects.length > 0 && rows.filter(r => r[3] === 'n').length === objects.length &&
    objects.every(m => rows[+m[1]]?.[3] === 'n' && +rows[+m[1]][1] === m.index && +rows[+m[1]][2] === +m[2]));

  const tree = objects.find(m => /\/Type\s*\/Pages\b/.test(m[3]))?.[3] || '';
  const kids = tree.match(/\/Kids\s*\[([^\]]*)\]/)?.[1] || '';
  const sheets = [...kids.matchAll(/(\d+)\s+\d+\s+R\b/g)].map(m => body(m[1]));
  ck('페이지 트리에 서로 다른 두 페이지 등록', /\/Count\s+2\b/.test(tree) &&
    new Set(sheets).size === 2 && sheets.length === 2 && sheets.every(s => /\/Type\s*\/Page\b/.test(s)));
  const box = s => s.match(/\/MediaBox\s*\[([^\]]*)\]/)?.[1];
  ck('두 페이지 모두 A4 가로 842 × 595 pt', sheets.length === 2 && sheets.every(s =>
    (box(s) ?? box(tree) ?? '').trim().split(/\s+/).map(Number).join() === '0,0,842,595'));

  const streams = objects.filter(m => /\bstream\b/.test(m[3]));
  const data = s => s.split(/\bstream[ \t]*\r?\n/)[1] || '';
  ck('각 스트림의 선언 길이만큼 읽으면 종료 표시가 나옴', streams.length >= 4 && streams.every(m => {
    const len = Number(m[3].match(/\/Length\s+(\d+)\b/)?.[1]);
    return len > 0 && /^(?:\r?\n)?endstream\b/.test(data(m[3]).slice(len));
  }));
  const images = streams.filter(m => /\/Subtype\s*\/Image\b/.test(m[3]));
  ck('각 페이지가 입력 순서대로 JPEG 한 장씩 참조하고 원본 바이트를 보존함',
    images.length === 2 && sheets.length === 2 && sheets.every((s, i) => {
      const refs = [...s.matchAll(/(\d+)\s+\d+\s+R\b/g)].map(r => r[1]);
      const image = images.filter(m => refs.includes(m[1]));
      const dict = image[0]?.[3] || '';
      return image.length === 1 && /\/Filter\s*\[?\s*\/DCTDecode\b/.test(dict) &&
        Number(dict.match(/\/Length\s+(\d+)/)?.[1]) === expected[i].length && data(dict).startsWith(expected[i]);
    }));
  w.close();
}

// ───────────────────────── Phase 1: P0 버그·단축키·터치·저장 안전성 ─────────────────────────
{
  section('Phase 1: P0 버그 수정과 안정성');
  const { window: w, $, $$, getErr } = boot(baseState({
    projects: [{ id: 'p1', name: '논문 투고', color: '#4f6da3', updatedAt: 1 }],
    tasks: [
      { id: 'done1', title: '끝낸일', status: 'done', completedAt: Date.now(), priority: 2, tags: [], createdAt: 1, updatedAt: 1 },
      { id: 'left1', title: '미완료할일', status: 'next', due: todayDS, priority: 2, tags: [], createdAt: 1, updatedAt: 1 },
    ],
    events: [{ id: 'ev1', title: '정기회의', freq: 'weekly', days: [1], start: 600, duration: 60, startDate: todayDS, endMode: 'never', updatedAt: 1 }],
    memos: [{ id: 'm1', title: '메모1', body: '내용', html: '<p>내용</p>', folderId: '', pinned: false, trashedAt: 0, createdAt: 1, updatedAt: 1 }],
  }), { lastAuth: { id: 'u1', email: 'test@example.com' } });
  // 1) parseQuickAdd: #프로젝트 + 오늘/내일 순서 및 단어 경계
  const p1 = w.parseQuickAdd('보고서 작성 !1 @연구 #논문 투고 오늘', [{ id: 'p1', name: '논문 투고' }], '2026-06-17');
  ck('빠른 추가 #프로젝트 뒤 오늘 표기도 프로젝트·마감일 동시 매칭',
    p1.title === '보고서 작성' && p1.priority === 1 && p1.tags.join() === '@연구' && p1.projectId === 'p1' && p1.due === '2026-06-17');
  const p2 = w.parseQuickAdd('오늘의 일기 쓰기 내일', [], '2026-06-17');
  ck('단어 내부 오늘 유지하고 독립 토큰 내일만 마감일로 해석',
    p2.title === '오늘의 일기 쓰기' && p2.due === '2026-06-18');

  // 2) contenteditable에서 n 입력 시 할 일 모달 미호출, Ctrl+K/슬래시 검색, Esc 닫기
  const ce = w.document.createElement('div');
  ce.contentEditable = 'true';
  ce.tabIndex = 0;
  w.document.body.appendChild(ce);
  Object.defineProperty(ce, 'isContentEditable', { value: true });
  ce.focus();
  w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'n', bubbles: true }));
  ck('contenteditable 편집 중 n 입력이 새 할 일 모달을 열지 않음', !$('#taskOverlay').classList.contains('show'));
  ce.remove();
  w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'n', ctrlKey: true, bubbles: true }));
  ck('Ctrl+n 조합은 새 할 일 모달을 열지 않음', !$('#taskOverlay').classList.contains('show'));
  w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: '/', bubbles: true }));
  ck('슬래시 단축키로 검색 화면 이동', $('#viewTitle').textContent === '검색');
  $('#menuBtn').click();
  w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  ck('Esc로 열린 사이드바 닫기', !$('#sidebar').classList.contains('open'));
  $('#addProjectBtn').click();
  $('#p-name').value = '엔터프로젝트';
  $('#p-name').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  ck('프로젝트 모달 Enter로 바로 추가', !$('#projOverlay').classList.contains('show') &&
    JSON.parse(w.localStorage.getItem('flowdo.state.v1')).projects.some(p => p.name === '엔터프로젝트'));

  // 3) 완료 뷰 뽀모도로 버튼 제거
  $('.nav[data-view="done"]').click();
  ck('완료 뷰에는 뽀모도로 시작 버튼이 없음', !$('.task [data-act="pomo"]'));

  // 4) 일일 리뷰 시간대 무관 날짜 이동, 과거 헤드라인, 이월 실행 취소
  $('.nav[data-view="review"]').click();
  const baseHead = $('.rv-head strong').textContent;
  $('#rvNext').click();
  const nextHead = $('.rv-head strong').textContent;
  $('#rvPrev').click();
  ck('일일 리뷰 다음/이전 날 이동이 시간대와 무관하게 1일씩 동작', nextHead !== baseHead && $('.rv-head strong').textContent === baseHead);
  $('#rvPrev').click();
  const yestTasks = JSON.parse(w.localStorage.getItem('flowdo.state.v1')).tasks;
  yestTasks.find(t => t.id === 'done1').completedAt = w.parseDS(w.addDaysDS(todayDS, -1)).getTime() + 43200000;
  $('#rvToday').click();
  const prevDue = JSON.parse(w.localStorage.getItem('flowdo.state.v1')).tasks.find(t => t.id === 'left1').due;
  $('[data-a="tomorrow"]').click();
  const rolledDue = JSON.parse(w.localStorage.getItem('flowdo.state.v1')).tasks.find(t => t.id === 'left1').due;
  ck('일일 리뷰 내일로 이월이 정확히 +1일이고 실행 취소 토스트 제공', rolledDue === w.addDaysDS(todayDS, 1) && !!$('.toast-undo'));
  $('.toast-undo').click();
  ck('이월 실행 취소로 원래 마감일 복원', JSON.parse(w.localStorage.getItem('flowdo.state.v1')).tasks.find(t => t.id === 'left1').due === prevDue);

  // 5) 메모 휴지통 이동 및 일정 삭제 실행 취소
  $('.nav[data-view="memo"]').click();
  $('.memo-card [data-act="del"]').click();
  ck('메모 휴지통 이동 시 실행 취소 토스트 제공', !!$('.toast-undo') && JSON.parse(w.localStorage.getItem('flowdo.state.v1')).memos[0].trashedAt > 0);
  $('.toast-undo').click();
  ck('메모 휴지통 이동 실행 취소 복원', JSON.parse(w.localStorage.getItem('flowdo.state.v1')).memos[0].trashedAt === 0);
  $('.nav[data-view="plan"]').click();
  $('#eventList .event-row button').click();
  ck('일정 삭제 시 실행 취소 토스트 제공', !!$('.toast-undo') && JSON.parse(w.localStorage.getItem('flowdo.state.v1')).events.length === 0);
  $('.toast-undo').click();
  ck('일정 삭제 실행 취소 복원 및 tombstone 제거', JSON.parse(w.localStorage.getItem('flowdo.state.v1')).events.length === 1 &&
    !JSON.parse(w.localStorage.getItem('flowdo.state.v1')).deletions?.ev1);

  // 6) 프로젝트 삭제 후 gtdboard로 안전 이동
  w.confirm = () => true;
  $$('#projectNav .nav')[0].click();
  $('#projDelBtn').click();
  ck('프로젝트 삭제 후 사이드바에 존재하는 GTD 보드로 이동', $('#viewTitle').textContent === 'GTD 보드' &&
    $('.nav[data-view="gtdboard"]').classList.contains('active'));

  // 7) 터치 노트북에서 마우스로 스티커 클릭 시 mouseControls 표시
  Object.defineProperty(w.navigator, 'maxTouchPoints', { value: 10, configurable: true });
  $('.nav[data-view="diary"]').click();
  const layer = $('.diary-ink');
  layer.getBoundingClientRect = () => new w.DOMRect(0, 0, 724, 912);
  $('[data-tool="sticker"]').click(); $('[data-art="deco-star"]').click();
  for (const type of ['pointerdown', 'pointerup']) {
    const ev = new w.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: 250, clientY: 250 });
    Object.defineProperties(ev, { pointerId: { value: 1 }, pointerType: { value: 'mouse' } });
    layer.dispatchEvent(ev);
  }
  ck('터치 노트북에서도 마우스로 스티커를 다루면 크기·회전 컨트롤 표시',
    !!$('.diary-sticker-edit [data-size="10"]') && !!$('.diary-sticker-edit [data-turn="15"]'));

  // 8) localStorage 저장 용량 초과 예외 방어
  $('.nav[data-view="today"]').click();
  const origSet = w.Storage.prototype.setItem;
  w.Storage.prototype.setItem = () => { throw new Error('QuotaExceededError'); };
  $('#quickInput').value = '용량초과테스트';
  $('#quickInput').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  w.Storage.prototype.setItem = origSet;
  ck('localStorage 저장 실패 시 앱이 멈추지 않고 경고 토스트 표시',
    !getErr() && $('.toast')?.textContent.includes('저장 공간'));
  w.close();
}

// ───────────────────────── Phase 2: 빈 틈 자동 감지·빠른 추가·모달·집중 모드 ─────────────────────────
{
  section('Phase 2: 핵심 틈 워크플로');
  const { window: w, $, $$, getErr } = boot(baseState({
    tasks: [
      { id: 't1', title: '십분메일', status: 'next', priority: 2, estimate: 10, due: todayDS, subtasks: [{ id: 's1', title: '첨부 확인', done: false }], tags: [], createdAt: 1, updatedAt: 1 },
      { id: 't2', title: '마감미정', status: 'next', priority: 3, estimate: 15, due: null, tags: [], createdAt: 2, updatedAt: 1 },
    ],
    settings: { focus: 25, short: 5, long: 15, longEvery: 4, autoRules: [{ id: 'r1', kw: '리뷰', estimate: 45, priority: 2, weight: 'focus' }] },
  }), { lastAuth: { id: 'u1', email: 'test@example.com' } });

  // 1) detectCurrentGap 순수 함수 검증
  const g1 = w.detectCurrentGap('2026-06-17', 815,
    [{ title: '종일행사', allDay: true }, { title: '주간회의', start: 840, duration: 60 }],
    [{ id: 'doneBlk', status: 'done', block: { date: '2026-06-17', start: 820, duration: 10 } }]);
  ck('다음 일정까지 남은 틈(분)과 제목 정확히 계산', g1.state === 'gap' && g1.minutes === 25 && g1.nextTitle === '주간회의' && g1.nextStart === 840);
  const g2 = w.detectCurrentGap('2026-06-17', 630, [], [{ id: 'b1', title: '집중작업', status: 'next', block: { date: '2026-06-17', start: 600, duration: 60 } }]);
  ck('진행 중인 타임블록 감지', g2.state === 'busy' && g2.currentTitle === '집중작업' && g2.remaining === 30);
  const g3 = w.detectCurrentGap('2026-06-17', 900, [{ title: '종일', allDay: true }], []);
  ck('예정 일정 없으면 open 반환', g3.state === 'open' && g3.minutes === null);

  // 2) parseQuickAdd 소요시간·자연어 날짜
  const q1 = w.parseQuickAdd('초안 정리 1.5시간 모레 !2 @연구', [], '2026-06-17'); // 수요일
  ck('시간 단위(1.5시간)와 모레 파싱', q1.title === '초안 정리' && q1.estimate === 90 && q1.due === '2026-06-19' && q1.priority === 2);
  const q2 = w.parseQuickAdd('메일 답장 15분 금요일', [], '2026-06-17');
  ck('분 단위(15분)와 요일(금요일) 파싱', q2.title === '메일 답장' && q2.estimate === 15 && q2.due === '2026-06-19');
  const q3 = w.parseQuickAdd('세미나 준비 30m 다음주 화', [], '2026-06-17');
  ck('영문 m 단위와 다음주 요일 파싱', q3.title === '세미나 준비' && q3.estimate === 30 && q3.due === '2026-06-23');
  const q4 = w.parseQuickAdd('30분할 파일 확인 7/10', [], '2026-06-17');
  ck('단어 내부 숫자는 건드리지 않고 M/D 날짜 파싱', q4.title === '30분할 파일 확인' && q4.estimate === null && q4.due === '2026-07-10');
  const q5 = w.parseQuickAdd('잘못된 날짜 2/30', [], '2026-06-17');
  ck('존재하지 않는 날짜(2/30)는 제목에 유지', q5.title === '잘못된 날짜 2/30' && q5.due === null);

  // 빠른 추가에서 직접 적은 소요시간이 자동 규칙 estimate보다 우선하고 weight는 유지
  $('#quickInput').value = '논문 리뷰 20분';
  $('#quickInput').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  const added = JSON.parse(w.localStorage.getItem('flowdo.state.v1')).tasks.find(t => t.title === '논문 리뷰');
  ck('빠른 추가 직접 소요시간(20분)이 자동 규칙(45분)보다 우선하고 에너지 규칙 유지', added?.estimate === 20 && added?.weight === 'focus');

  // 3) 할 일 모달 단계적 노출 + 예상 소요 칩 + estimate → blockdur 기본값
  $('#newTaskBtn').click();
  ck('새 할 일 모달은 상세 설정이 기본 접힘 상태', $('#taskMore') && !$('#taskMore').open);
  $('#f-title').value = '블록연동할일';
  $('#estChips button[data-est="30"]').click();
  $('#f-blockdate').value = todayDS;
  $('#f-blockstart').value = '10:00';
  $('#taskSaveBtn').click();
  const blkTask = JSON.parse(w.localStorage.getItem('flowdo.state.v1')).tasks.find(t => t.title === '블록연동할일');
  ck('예상 소요 칩(30분)이 비어있는 타임블록 소요 기본값으로 연동', blkTask?.estimate === 30 && blkTask?.block?.duration === 30);
  // 상세 필드가 있는 할 일 편집 시 자동 펼침
  $$('.task-title').find(n => n.textContent.includes('십분메일')).click();
  ck('체크리스트가 있는 할 일 편집 시 상세 설정 자동 펼침', $('#taskMore').open === true && $('#taskMoreSummary').textContent.includes('체크리스트 1'));
  $('#taskCancelBtn').click();

  // 4) 지금 이 틈: 오늘 할 일 중복 버튼 숨김 + 틈 시간으로 뽀모도로 시작 + 집중 모드
  $('.nav[data-view="suggest"]').click();
  const sgCards = $$('.sg-card');
  const todayCard = sgCards.find(c => c.textContent.includes('십분메일'));
  const nonTodayCard = sgCards.find(c => c.textContent.includes('마감미정'));
  ck('이미 오늘 마감인 추천 카드에서는 중복 오늘 버튼 숨김', !todayCard.querySelector('[data-a="today"]') && !!nonTodayCard.querySelector('[data-a="today"]'));
  todayCard.querySelector('[data-a="focus"]').click();
  ck('10분 할 일 추천에서 집중 시작 시 10분 타이머와 집중 모드 활성화',
    w.__pomo.remaining === 10 * 60 && w.__pomo.running && $('.app').classList.contains('pomo-focus-mode'));
  // 집중 모드에서 체크리스트 체크 + Esc 집중 화면 나가기 + Space 일시정지
  $('#pomoActiveTask input[type="checkbox"]').click();
  ck('뽀모도로 화면에서 활성 할 일 체크리스트 즉시 완료 반영',
    JSON.parse(w.localStorage.getItem('flowdo.state.v1')).tasks.find(t => t.id === 't1').subtasks[0].done === true);
  w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  ck('Esc로 집중 화면만 조용히 나가고 타이머는 유지', !$('.app').classList.contains('pomo-focus-mode') && w.__pomo.running);
  w.document.dispatchEvent(new w.KeyboardEvent('keydown', { code: 'Space', key: ' ', bubbles: true }));
  ck('뽀모도로 화면에서 Space로 일시정지', !w.__pomo.running);
  // 10분 세션 자연 만료 시 10분으로 기록
  $('#pomoToggle').click();
  w.__pomo.endAt = Date.now() - 10;
  w.__pomoTick();
  const s10 = JSON.parse(w.localStorage.getItem('flowdo.state.v1')).sessions;
  ck('10분 틈 집중 완료 시 25분이 아닌 10분으로 기록', s10.length === 1 && s10[0].duration === 10);
  // 할 일 완료 버튼 동작
  $('#pomoTask').value = 't1'; $('#pomoTask').dispatchEvent(new w.Event('change'));
  $('#pomoTaskDone').click();
  ck('뽀모도로 할 일 완료 버튼으로 할 일 완료 처리',
    JSON.parse(w.localStorage.getItem('flowdo.state.v1')).tasks.find(t => t.id === 't1').status === 'done' && !getErr());
  w.close();
}

// ───────────────────────── Phase 3: 모바일 탭바·터치 타임박스/GTD·검색·리뷰 ─────────────────────────
{
  section('Phase 3: 모바일·터치·검색·리뷰');
  const ws = w_startOfWeek();
  function w_startOfWeek() {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    d.setDate(d.getDate() - d.getDay());
    return fmt(d);
  }
  const { window: w, $, $$, getErr } = boot(baseState({
    projects: [{ id: 'p1', name: '알파프로젝트', color: '#4f6da3', updatedAt: 1 }],
    tasks: [
      { id: 'in1', title: '수집항목', status: 'inbox', priority: 3, estimate: 15, weight: 'light', tags: [], createdAt: 1, updatedAt: 1 },
      { id: 'nx1', title: '배치대상', status: 'next', priority: 2, estimate: 20, projectId: 'p1', due: todayDS, tags: [], createdAt: 2, updatedAt: 1 },
      { id: 'blk1', title: '블록겹침할일', status: 'next', priority: 2, due: null, block: { date: todayDS, start: 600, duration: 60 }, tags: [], createdAt: 3, updatedAt: 1 },
    ],
    events: [{ id: 'ev1', title: '겹침회의', freq: 'once', allDay: false, start: 600, duration: 60, startDate: todayDS, endDate: todayDS, updatedAt: 1 }],
    diaryNotes: [{ id: 'dn:' + ws, text: '주간 다이어리 메모 키워드', updatedAt: 1 }],
    weekNotes: { [ws]: '주간 회고 핵심 키워드' },
  }), { lastAuth: { id: 'u1', email: 'test@example.com' } });

  // 1) 모바일 하단 탭바
  $('#mobileBar [data-mview="suggest"]').click();
  ck('모바일 하단 탭바로 지금 이 틈 이동 및 활성 표시', $('#viewTitle').textContent === '지금 이 틈' &&
    $('#mobileBar [data-mview="suggest"]').classList.contains('active'));
  $('#mobileMenuBtn').click();
  ck('모바일 하단 메뉴 버튼으로 사이드바 열기', $('#sidebar').classList.contains('open'));
  $('#backdrop').click();

  // 2) 타임박스 터치 TOP 3 선택 + 빈 시간대 탭 배치 + 원탭 뽀모도로 + 주간 겹침 레인
  $('#mobileBar [data-mview="plan"]').click();
  $('#tbMobiSeg [data-pane="list"]').click();
  ck('모바일 타임박스 세그먼트로 할 일·목표 전환', $('.tb').classList.contains('mobi-list'));
  $$('.top3-slot')[0].click();
  ck('빈 TOP 3 슬롯 탭 시 선택 팝업 열림', !!$('.teum-pop') && $('.teum-pop').textContent.includes('배치대상'));
  $$('.teum-pop button').find(b => b.textContent.includes('배치대상')).click();
  ck('TOP 3 팝업 선택으로 즉시 배치', $$('.top3-slot')[0].textContent.includes('배치대상'));
  // 빈 시간대 탭 배치
  const calGrid = $('#calGrid');
  calGrid.getBoundingClientRect = () => new w.DOMRect(0, 0, 500, 960);
  calGrid.dispatchEvent(new w.MouseEvent('click', { bubbles: true, clientX: 120, clientY: 180 }));
  ck('일간 빈 시간대 탭 시 배치 팝업 열림', !!$('.teum-pop') && $('.teum-pop').textContent.includes('배치대상'));
  $$('.teum-pop button').find(b => b.textContent.includes('배치대상')).click();
  ck('빈 시간대 팝업에서 할 일 즉시 타임블록 배치', !!JSON.parse(w.localStorage.getItem('flowdo.state.v1')).tasks.find(t => t.id === 'nx1').block);
  // 주간 뷰 겹침 레인 확인
  $('.seg button[data-v="week"]').click();
  ck('주간 뷰에서 겹치는 일정과 블록이 나란히 레인 분리',
    $('.wk-ev')?.dataset.lanes === '2' &&
    $$('.wk-blk').find(b => b.textContent.includes('블록겹침할일'))?.dataset.lanes === '2');
  // 일간 블록 원탭 뽀모도로
  $('.seg button[data-v="day"]').click();
  $('.block-card .bc-pomo').click();
  ck('타임박스 블록에서 원탭으로 뽀모도로 시작', $('#viewTitle').textContent === '뽀모도로' && w.__pomo.running);
  $('#pomoToggle').click();

  // 3) GTD 보드 터치 이동·완료·메타 칩
  $('.nav[data-view="gtdboard"]').click();
  const inCard = $$('.gtdb-card').find(c => c.textContent.includes('수집항목'));
  ck('GTD 카드에 예상 소요·에너지 칩과 완료·이동 버튼 표시',
    inCard.textContent.includes('15분') && inCard.textContent.includes('가벼움') && !!inCard.querySelector('.gc-check') && !!inCard.querySelector('.gc-move'));
  inCard.querySelector('.gc-move').click();
  $$('.teum-pop button').find(b => b.textContent.includes('대기중')).click();
  ck('GTD 이동 메뉴로 드래그 없이 열 이동', JSON.parse(w.localStorage.getItem('flowdo.state.v1')).tasks.find(t => t.id === 'in1').status === 'waiting');
  $$('.gtdb-card').find(c => c.textContent.includes('수집항목')).querySelector('.gc-check').click();
  ck('GTD 카드 체크박스로 원탭 완료', JSON.parse(w.localStorage.getItem('flowdo.state.v1')).tasks.find(t => t.id === 'in1').status === 'done');

  // 4) 통합 검색 확장 (프로젝트명, 일정, 다이어리 메모, 주간 회고, 지우기 버튼)
  $('.nav[data-view="search"]').click();
  const sType = q => { $('#searchInput').value = q; $('#searchInput').dispatchEvent(new w.Event('input', { bubbles: true })); };
  sType('알파프로젝트');
  ck('통합 검색에서 프로젝트 이름으로 연결된 할 일 검색', $('#searchResults').textContent.includes('배치대상'));
  sType('겹침회의');
  ck('통합 검색에서 일정 검색', $('#searchResults').textContent.includes('겹침회의'));
  sType('키워드');
  ck('통합 검색에서 다이어리 메모와 주간 회고 검색',
    $('#searchResults').textContent.includes('다이어리 메모') && $('#searchResults').textContent.includes('주간 회고'));
  $('#searchClear').click();
  ck('검색 지우기 버튼으로 검색어 초기화', $('#searchInput').value === '' && $('#searchClear').hidden);

  // 5) 일일 리뷰 (당일 타임블록 포함, 이월 시 블록 정리 + 실행 취소, 내일 TOP 3) & 주간 리뷰 (GTD 점검 + 다이어리 주간 메모)
  $('.nav[data-view="review"]').click();
  ck('일일 리뷰 남은 일에 마감 없는 당일 타임블록 할 일 포함', $('#rvLeft').textContent.includes('블록겹침할일'));
  const blkRow = $$('#rvLeft .rv-item').find(r => r.textContent.includes('블록겹침할일'));
  blkRow.querySelector('[data-a="tomorrow"]').click();
  const afterRoll = JSON.parse(w.localStorage.getItem('flowdo.state.v1')).tasks.find(t => t.id === 'blk1');
  ck('일일 리뷰 이월 시 마감일 이동과 함께 이전 타임블록 정리', afterRoll.due === w.addDaysDS(todayDS, 1) && afterRoll.block === null);
  $('.toast-undo').click();
  const afterUndo = JSON.parse(w.localStorage.getItem('flowdo.state.v1')).tasks.find(t => t.id === 'blk1');
  ck('이월 실행 취소로 원래 마감일과 타임블록 모두 복원', afterUndo.due === null && afterUndo.block?.start === 600);
  $$('#rvTomorrow .top3-slot')[0].click();
  $$('.teum-pop button').find(b => b.textContent.includes('배치대상')).click();
  ck('일일 리뷰에서 다음 날 TOP 3 바로 지정',
    JSON.parse(w.localStorage.getItem('flowdo.state.v1')).top3[w.addDaysDS(todayDS, 1)]?.[0] === 'nx1');

  $('.nav[data-view="weekreview"]').click();
  ck('주간 리뷰에 GTD 점검 요약과 다이어리 주간 메모 표시',
    !!$('#wrGtd') && $('#wrNoteSec').textContent.includes('주간 다이어리 메모 키워드') && !getErr());
  w.close();
}

// ───────────────────────── Phase 4: 다이어리 편의성·군살 정리 ─────────────────────────
{
  section('Phase 4: 다이어리 편의성과 군살 정리');
  // 1) 구버전 lastview='next' 폴백 → GTD 보드
  const legacy = boot(baseState(), { lastview: 'next', lastAuth: { id: 'u1', email: 'test@example.com' } });
  ck('구버전 lastview(next)는 고아 뷰 대신 GTD 보드로 복원', legacy.$('#viewTitle').textContent === 'GTD 보드' && !legacy.getErr());
  legacy.window.close();

  // 2) 다이어리 필기 중 상단 바 날짜 이동, 동기화 상태·뽀모도로 미니 타이머, 데스크톱 올가미 크기·회전 및 단축키
  const ds = '2026-06-17', key = 'flowdo.diary.ink.v1:u1:day:' + ds;
  const { window: w, $, $$, getErr } = boot(baseState({
    tasks: [{ id: 'dt1', title: '다이어리할일', status: 'next', priority: 2, due: ds, tags: [], createdAt: 1, updatedAt: 1 }],
  }), { lastview: 'diary', lastAuth: { id: 'u1', email: 'test@example.com' } });
  Object.defineProperty(w.navigator, 'maxTouchPoints', { value: 0, configurable: true });
  const stroke = { id: 's1', side: 0, at: 1, width: 2, marker: false, linear: true, color: '#173864', points: [[200, 200], [260, 200]] };
  w.localStorage.setItem(key, JSON.stringify([stroke]));
  $('.diary-range').click(); $('.date-picker input').value = ds;
  $('.date-picker input').dispatchEvent(new w.Event('change')); $('[data-mode="day"]').click();
  ck('다이어리 상단 바에 필기 동기화 뱃지와 날짜 이동 버튼 존재',
    !!$('#diaryInkBadge') && !!$('#diaryBarPrev') && !!$('#diaryBarNext') && $('#diaryInkBadge').textContent.includes('필기 로컬'));

  // 다이어리 할 일 원탭 뽀모도로 시작 후 다이어리로 복귀 시 상단 미니 타이머 표시
  $('.diary-todos .diary-pomo-btn').click();
  ck('다이어리 할 일에서 원탭 뽀모도로 시작', $('#viewTitle').textContent === '뽀모도로' && w.__pomo.running);
  $('.nav[data-view="diary"]').click();
  ck('뽀모도로 실행 중 다이어리 상단에 미니 타이머 표시', !$('#diaryPomoMini').hidden && /\d\d:\d\d/.test($('#diaryPomoMini').textContent));
  $('#diaryPomoMini').click(); $('#pomoToggle').click();

  // 타임박스 상단 다이어리 바로가기
  $('.nav[data-view="plan"]').click();
  $('#cal-diary').click();
  ck('타임박스에서 다이어리 바로가기 버튼 동작', !!$('.diary'));

  // 데스크톱 올가미: 마우스 선택 → 크기·회전 컨트롤 + 단축키(Ctrl+Z/C/V/Delete) + 올가미 중 상단 바 날짜 이동
  $('.diary-range').click(); $('.date-picker input').value = ds;
  $('.date-picker input').dispatchEvent(new w.Event('change')); $('[data-mode="day"]').click();
  const layer = $('.diary-ink');
  layer.getBoundingClientRect = () => new w.DOMRect(0, 0, 724, 912);
  const mTrace = pts => pts.forEach(([x, y], i) => {
    const ev = new w.MouseEvent('pointer' + (i === 0 ? 'down' : i === pts.length - 1 ? 'up' : 'move'), { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y });
    Object.defineProperties(ev, { pointerId: { value: 1 }, pointerType: { value: 'mouse' } });
    layer.dispatchEvent(ev);
  });
  $('button[data-tool="lasso"]').click();
  mTrace([[170, 170], [290, 170], [290, 230], [170, 230], [170, 170]]);
  ck('데스크톱 마우스 올가미 선택 시 크기·회전 버튼 노출', !$('.diary-lasso-transform').hidden);
  $('.diary-lasso-transform').click();
  $('.diary-lasso-edit [data-lscale="1.18"]').click();
  $('.diary-lasso-edit [data-lturn="15"]').click();
  const afterDesk = JSON.parse(w.localStorage.getItem(key))[0];
  ck('데스크톱 올가미 버튼으로 확대 및 회전 반영', afterDesk.width > 2 && Math.abs(afterDesk.points[1][1] - afterDesk.points[0][1]) > 5);
  // Ctrl+Z로 회전 실행 취소
  w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
  const afterUndo = JSON.parse(w.localStorage.getItem(key))[0];
  ck('다이어리에서 Ctrl+Z 단축키로 직전 회전 실행 취소', Math.abs(afterUndo.points[1][1] - afterUndo.points[0][1]) < 0.5);
  // 다시 선택 → Ctrl+C 복사 → 올가미 모드 그대로 상단 바 다음 날 이동 → Ctrl+V 붙여넣기 대기
  mTrace([[150, 150], [320, 150], [320, 250], [150, 250], [150, 150]]);
  w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true }));
  $('#diaryBarNext').click();
  ck('올가미 모드에서도 화살표 전환 없이 상단 바에서 다음 날로 이동하고 붙여넣기 유지',
    $('.diary').dataset.period === 'day:2026-06-18' && !$('.diary-lasso-paste').disabled);
  w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'v', ctrlKey: true, bubbles: true }));
  ck('다이어리 Ctrl+V 단축키로 붙여넣기 대기 활성화', $('.diary-lasso-paste').getAttribute('aria-pressed') === 'true');
  // 이전 날로 돌아가 Delete 단축키로 선택 삭제
  $('#diaryBarPrev').click();
  const layer2 = $('.diary-ink');
  layer2.getBoundingClientRect = () => new w.DOMRect(0, 0, 724, 912);
  [[150, 150], [320, 150], [320, 250], [150, 250], [150, 150]].forEach(([x, y], i) => {
    const ev = new w.MouseEvent('pointer' + (i === 0 ? 'down' : i === 4 ? 'up' : 'move'), { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y });
    Object.defineProperties(ev, { pointerId: { value: 2 }, pointerType: { value: 'mouse' } });
    layer2.dispatchEvent(ev);
  });
  w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
  ck('다이어리 Delete 단축키로 선택한 올가미 획 삭제',
    !JSON.parse(w.localStorage.getItem(key)).some(x => x.points) && !$('.diary-ink path[data-id]'));

  // 3) 설정 그룹화 및 standalone 시 설치 카드 숨김
  w.matchMedia = q => ({ matches: q.includes('standalone') });
  $('.nav[data-view="settings"]').click();
  ck('설정이 4개 섹션으로 그룹화되고 앱 실행 중(standalone) 설치 카드 숨김',
    $$('.set-sec-title').length === 4 && !$('#install-area') && !getErr());
  w.close();
}

// ───────────────────────── 글꼴 시스템: 기본 글꼴·항목별 글꼴·다이어리 PDF·오프라인 캐시 ─────────────────────────
{
  section('글꼴 시스템과 PDF·동기화');
  const ds = '2026-12-15';
  const { window: w, $, $$, getErr } = boot(baseState({
    settings: { focus: 25, short: 5, long: 15, longEvery: 4, contentFont: 'corrupted' },
    tasks: [
      { id: 'tf-def', title: '기본글꼴할일', status: 'next', priority: 2, due: todayDS, estimate: 20, block: { date: todayDS, start: 600, duration: 30 }, tags: [], font: 'bad-font', createdAt: 1, updatedAt: 1 },
      { id: 'tf-soft', title: '부드러운할일', status: 'next', priority: 1, due: ds, estimate: 30, block: { date: ds, start: 660, duration: 60 }, tags: [], font: 'soft', createdAt: 2, updatedAt: 2 },
    ],
    events: [
      { id: 'ef-once', title: '단일발표미팅', freq: 'once', allDay: false, startDate: ds, endDate: ds, start: 840, duration: 60, color: '#4f6da3', font: 'pretendard', updatedAt: 1 },
    ],
  }), { planview: 'day' });

  // 1) 순수 함수 및 migrate 정규화, mergeStates 내구성
  ck('무효 기본 글꼴은 pretendard, 무효 항목 글꼴은 null로 정규화',
    w.normalizeDefaultFont('unknown') === 'pretendard' &&
    w.normalizeItemFont('unknown') === null &&
    w.resolveContentFont(null, 'neat') === 'neat' &&
    w.resolveContentFont('soft', 'neat') === 'soft');
  const migrated = JSON.parse(w.localStorage.getItem('flowdo.state.v1') || '{}');
  ck('초기 부팅 시 루트 기본 글꼴이 pretendard로 복구됨',
    w.document.documentElement.dataset.contentFont === 'pretendard' && !migrated.font);

  const mergedKeep = w.mergeStates(
    baseState({ settings: { contentFont: 'neat' }, updatedAt: 10 }),
    baseState({ settings: {}, updatedAt: 20 })
  );
  ck('구버전 기기(contentFont 미정의)가 더 최신이어도 설정된 기본 글꼴을 초기화하지 않음',
    mergedKeep.settings.contentFont === 'neat');
  const mergedSwitch = w.mergeStates(
    baseState({ settings: { contentFont: 'neat' }, updatedAt: 10 }),
    baseState({ settings: { contentFont: 'pretendard' }, updatedAt: 20 })
  );
  ck('양쪽 모두 유효 글꼴이면 최신 변경(기본체 복귀)이 정상 반영됨',
    mergedSwitch.settings.contentFont === 'pretendard');

  // 2) 설정 글꼴 카드와 동일 문구 미리보기
  $('.nav[data-view="settings"]').click();
  const opts = $$('#font-pick-list [data-font-opt]');
  const samples = opts.map(b => b.querySelector('.font-sample')?.textContent);
  ck('설정 글꼴 카드에 3종 옵션이 같은 문구로 미리보기 표시됨',
    opts.length === 3 &&
    opts.map(b => b.dataset.fontOpt).join(',') === 'pretendard,neat,soft' &&
    new Set(samples).size === 1 && samples[0].includes('연구실 미팅'));
  $('[data-font-opt="neat"]').click();
  ck('반듯한 손글씨 선택 시 루트 속성과 저장 상태에 즉시 반영',
    w.document.documentElement.dataset.contentFont === 'neat' &&
    JSON.parse(w.localStorage.getItem('flowdo.state.v1')).settings.contentFont === 'neat');

  // 3) 할 일 모달에서 항목별 글꼴 변경 + 전 화면 반영
  $('.nav[data-view="today"]').click();
  const defCard = $$('.task').find(c => c.textContent.includes('기본글꼴할일'));
  ck('항목 글꼴 미지정 할 일은 개별 data-font 없이 루트 기본 글꼴 상속', defCard && !defCard.dataset.font);
  defCard.querySelector('[data-act="edit"]').click();
  ck('모달 초기 오픈 시 기본 글꼴 따름 선택 상태', $('#f-font').value === '' && !$('#f-title').dataset.font);
  $('#f-font').value = 'soft';
  $('#f-font').dispatchEvent(new w.Event('change'));
  ck('할 일 모달에서 글꼴 선택 즉시 제목 입력란에 미리보기 반영', $('#f-title').dataset.font === 'soft');
  $('#taskSaveBtn').click();

  const updatedCard = $$('.task').find(c => c.textContent.includes('기본글꼴할일'));
  ck('오늘 화면 카드에 항목별 글꼴 data-font 적용', updatedCard?.dataset.font === 'soft');
  $('.nav[data-view="gtdboard"]').click();
  ck('GTD 보드 카드에 항목별 글꼴 적용', $$('.gtdb-card').find(c => c.textContent.includes('기본글꼴할일'))?.dataset.font === 'soft');
  $('.nav[data-view="suggest"]').click();
  $$('#gapChips button').find(b => b.textContent === '60분')?.click();
  ck('지금 이 틈 추천 카드에 항목별 글꼴 적용', $$('.sg-card').find(c => c.textContent.includes('기본글꼴할일'))?.dataset.font === 'soft');
  $('.nav[data-view="plan"]').click();
  ck('타임박스 일간 블록에 항목별 글꼴 적용', $$('.block-card').find(c => c.textContent.includes('기본글꼴할일'))?.dataset.font === 'soft');

  // 일정 모달 항목별 글꼴 저장 확인
  $('#addEventOnceBtn').click();
  $('#ev-title').value = '손글씨세미나';
  $('#ev-startdate').value = todayDS;
  $('#ev-onceend').value = todayDS;
  $('#ev-font').value = 'soft';
  $('#ev-font').dispatchEvent(new w.Event('change'));
  ck('일정 모달에서 글꼴 선택 즉시 제목 입력란에 반영', $('#ev-title').dataset.font === 'soft');
  $('#evSaveBtn').click();
  ck('타임박스 일정 목록과 캘린더 카드에 일정 글꼴 적용',
    $$('.event-row').find(r => r.textContent.includes('손글씨세미나'))?.dataset.font === 'soft' &&
    $$('.event-card').find(c => c.textContent.includes('손글씨세미나'))?.dataset.font === 'soft');

  // 4) 다이어리 화면과 PDF 내보내기에서 기본 글꼴 + 항목별 글꼴 동시 반영
  $('.nav[data-view="diary"]').click();
  $('.diary-range').click();
  $('.date-picker input').value = ds;
  $('.date-picker input').dispatchEvent(new w.Event('change'));
  $('[data-mode="day"]').click();
  $('#diaryNote').value = '다이어리메모본문';
  $('#diaryNote').dispatchEvent(new w.Event('input'));

  ck('다이어리 일간 블록에 항목별 개별 글꼴(soft / pretendard) 반영',
    $$('.diary-block').find(b => b.textContent.includes('부드러운할일'))?.dataset.font === 'soft' &&
    $$('.diary-block').find(b => b.textContent.includes('단일발표미팅'))?.dataset.font === 'pretendard');

  const drawn = [];
  const ctx = {
    font: '',
    measureText: value => ({ width: String(value).length * 9 }),
    fillText(value) { drawn.push([String(value), this.font]); },
    fillRect() {}, scale() {}, save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, strokeRect() {}
  };
  w.HTMLCanvasElement.prototype.getContext = () => ctx;
  w.HTMLCanvasElement.prototype.toBlob = fn => fn({ type: 'image/jpeg', arrayBuffer: async () => new w.Uint8Array([255, 216, 255, 217]).buffer });
  w.URL.createObjectURL = () => 'blob:diary-font';
  w.HTMLAnchorElement.prototype.click = () => {};
  $('#diaryMore').click();
  $('#diaryPdf').click();
  await sleep(0);

  const fontOf = needle => drawn.find(([txt]) => txt.includes(needle))?.[1] || '';
  ck('PDF 양식 제목은 Pretendard 유지, 메모는 설정 기본 글꼴(Poor Story), 개별 항목은 각 항목 글꼴로 렌더링',
    fontOf('TEUM').includes('Pretendard Variable') &&
    fontOf('다이어리메모본문').includes('Poor Story') &&
    fontOf('부드러운할일').includes('Hi Melody') &&
    fontOf('단일발표미팅').includes('Pretendard Variable') &&
    !getErr());

  // 5) 배포본 및 서비스 워커 오프라인 폰트 포함 확인
  const site = siteFiles();
  ck('새 손글씨 폰트 2종과 라이선스가 배포본 및 오프라인 캐시에 포함',
    site.has('vendor/PoorStory.woff2') && site.has('vendor/HiMelody.woff2') &&
    site.has('vendor/PoorStory-LICENSE.txt') && site.has('vendor/HiMelody-LICENSE.txt') &&
    site.get('service-worker.js').includes('PoorStory.woff2') &&
    site.get('service-worker.js').includes('HiMelody.woff2'));
  w.close();
}

// ───────────────────────── 손글씨 ↔ 일정·할 일 연결, 위치 추정, 글꼴 전환, 변경 표시 ─────────────────────────
{
  section('다이어리 손글씨 일정·할 일 연결과 변경 표시');
  const ds = '2026-12-15'; // 화요일 (주간 시작: 2026-12-13 일요일)
  const key = 'flowdo.diary.ink.v1:local:day:' + ds;
  const { window: w, $, $$, getErr } = boot(baseState({
    settings: { focus: 25, short: 5, long: 15, longEvery: 4, contentFont: 'neat' }
  }), { lastview: 'diary', ipad: true });

  // 1) 위치 기반 날짜·시각 추정 순수 함수 검증
  // 일간 시간표: y0=102.144, hourH=809.856/14 ≈ 57.847 → 15시(7번째 칸) = y 507..565
  const day15 = w.estimateDiaryInkSlot('day', ds, 0, { left: 120, right: 310, top: 516, bottom: 544 });
  ck('일간 시간표 15시 칸 안의 필기는 15:00 단일 후보로 추정',
    day15.date === ds && day15.startMin === 15 * 60 && !day15.ambiguous);
  const dayBorder = w.estimateDiaryInkSlot('day', ds, 0, { left: 120, right: 310, top: 550, bottom: 582 });
  ck('일간 시간표 두 시간대 경계에 걸친 필기는 모호함(ambiguous)과 시각 후보 반환',
    dayBorder.ambiguous && dayBorder.timeCandidates.includes(15 * 60) && dayBorder.timeCandidates.includes(16 * 60));

  // 주간 일정: 7행 균등 (rh ≈ 115.69), 화요일(index=2) = y 333.5..449.2
  const wkTue = w.estimateDiaryInkSlot('week', ds, 0, { left: 160, right: 420, top: 365, bottom: 410 });
  ck('주간 일정 화요일 칸 필기는 2026-12-15로 추정', wkTue.date === '2026-12-15' && !wkTue.ambiguous);
  const wkBorder = w.estimateDiaryInkSlot('week', ds, 0, { left: 160, right: 420, top: 432, bottom: 472 });
  ck('주간 일정 경계에 걸친 필기는 화·수 양쪽 날짜 후보와 모호함 반환',
    wkBorder.ambiguous && wkBorder.dateCandidates.includes('2026-12-15') && wkBorder.dateCandidates.includes('2026-12-16'));

  // 월간 달력: 2026-12-15는 3번째 행(row=2), 화요일(col=2)
  const moCell = w.estimateDiaryInkSlot('month', ds, 0, { left: 245, right: 300, top: 480, bottom: 520 });
  ck('월간 달력 칸 내부 필기는 해당 날짜로 추정', moCell.date === '2026-12-15' && !moCell.ambiguous);
  const moBorder = w.estimateDiaryInkSlot('month', ds, 0, { left: 295, right: 350, top: 480, bottom: 520 });
  ck('월간 달력 경계 필기는 인접 날짜 후보와 모호함 반환',
    moBorder.ambiguous && moBorder.dateCandidates.includes('2026-12-15') && moBorder.dateCandidates.includes('2026-12-16'));

  // 오른쪽 지면 목표 영역
  const rightGoal = w.estimateDiaryInkSlot('day', ds, 1, { left: 80, right: 360, top: 80, bottom: 130 });
  ck('오른쪽 지면 상단 목표 영역은 할 일(goalSection=true)로 추정', rightGoal.kind === 'task' && rightGoal.goalSection);

  // 2) 텍스트 내 시각 힌트 파서 검증
  const h1 = w.parseInkTextHints('오후 3시 연구실 미팅');
  const h2 = w.parseInkTextHints('14:00~15:30 학회 세미나');
  const h3 = w.parseInkTextHints('집중 집필 3시간');
  ck('손글씨 텍스트의 오후 3시와 시간 범위를 정확히 추출하고 3시간은 보존',
    h1.title === '연구실 미팅' && h1.startMin === 15 * 60 &&
    h2.title === '학회 세미나' && h2.startMin === 14 * 60 && h2.duration === 90 &&
    h3.title === '집중 집필 3시간' && h3.startMin === null);

  // 3) 올가미로 필기 선택 → 일정 등록 → 원본 유지 & 글꼴 전환 & 원본 복원
  const s1 = { id: 'ink1', side: 0, at: 1, width: 2.5, marker: false, linear: true, color: '#173864', points: [[130, 522], [260, 526]] };
  const s2 = { id: 'ink2', side: 0, at: 2, width: 2.5, marker: false, linear: true, color: '#173864', points: [[140, 535], [250, 538]] };
  w.localStorage.setItem(key, JSON.stringify([s1, s2]));
  $('.diary-range').click();
  $('.date-picker input').value = ds;
  $('.date-picker input').dispatchEvent(new w.Event('change'));
  $('[data-mode="day"]').click();

  const layers = $$('.diary-ink');
  layers.forEach((layer, i) => { layer.getBoundingClientRect = () => new w.DOMRect(i * 724, 0, 724, 912); });
  const trace = (points, side = 0) => points.forEach(([x, y], i) => {
    const type = i === 0 ? 'down' : i === points.length - 1 ? 'up' : 'move';
    const e = new w.MouseEvent('pointer' + type, { bubbles: true, cancelable: true, clientX: x + side * 724, clientY: y });
    Object.defineProperties(e, { pointerId: { value: 3 }, pointerType: { value: 'pen' } });
    layers[side].dispatchEvent(e);
  });

  $('button[data-tool="lasso"]').click();
  trace([[110, 510], [280, 510], [280, 550], [110, 550], [110, 510]], 0);
  ck('올가미 선택 시 등록 버튼 노출', $('.diary').classList.contains('has-lasso') && $('.diary-lasso-register')?.textContent === '등록');

  $('.diary-lasso-register').click();
  ck('위치에서 추정한 날짜(2026-12-15)와 시작 시각(15:00)이 등록 확인창에 채워짐',
    !!$('.diary-ink-reg') && $('#ink-reg-date').value === ds && $('#ink-reg-timed').checked && $('#ink-reg-time').value === '15:00');

  $('#ink-reg-title').value = '학과연구미팅';
  $('#ink-reg-title').dispatchEvent(new w.Event('input'));
  $('#ink-reg-font').value = 'soft';
  $('#ink-reg-font').dispatchEvent(new w.Event('change'));
  $('#inkRegSave').click();

  const stAfterReg = JSON.parse(w.localStorage.getItem('flowdo.state.v1'));
  ck('일정 등록 후 원래 손글씨 획이 그대로 유지되고 diaryAnchors에 연결 저장됨',
    stAfterReg.events.some(e => e.title === '학과연구미팅' && e.start === 15 * 60 && e.font === 'soft') &&
    stAfterReg.diaryAnchors.length === 1 &&
    JSON.parse(w.localStorage.getItem(key)).length === 2 &&
    !$('.diary-ink [data-id="ink1"]').classList.contains('ink-hidden'));
  ck('일간 시간표 동일 위치 블록은 손글씨와 겹치지 않도록 ink-underlay 적용',
    $('.diary-block.event')?.classList.contains('ink-underlay') && !!$('.diary-link-pill'));

  // 개별 전환: 손글씨 → 글꼴로 보기 → 손글씨로 되돌리기
  $('.diary-link-pill').click();
  ck('연결 배지를 누르면 최신 일정 정보와 글꼴로 보기 전환 팝업 표시',
    $('.diary-ink-info')?.textContent.includes('학과연구미팅') &&
    $('[data-ink-act="display"]')?.textContent === '글꼴로 보기');
  $('[data-ink-act="display"]').click();
  ck('글꼴로 보기 전환 시 원본 데이터는 보존한 채 화면 획만 숨기고 원래 자리에 선택한 글꼴(soft)로 표시',
    $('.diary-ink [data-id="ink1"]').classList.contains('ink-hidden') &&
    JSON.parse(w.localStorage.getItem(key)).length === 2 &&
    $('.diary-link-font')?.dataset.font === 'soft' &&
    $('.diary-link-font')?.textContent.includes('학과연구미팅'));

  $('.diary-link-font').click();
  ck('다시 누르면 손글씨로 보기 복원 버튼 제공', $('[data-ink-act="display"]')?.textContent === '손글씨로 보기');
  $('[data-ink-act="display"]').click();
  ck('손글씨로 보기 복원 시 원래 획이 다시 표시됨',
    !$('.diary-ink [data-id="ink1"]').classList.contains('ink-hidden') && !$('.diary-link-font'));

  // 4) 시간 변경 시: 원본에 변경 표시 + 새 시간에 바뀐 일정 글꼴 표시 + 원본 클릭 시 최신 정보
  $('.diary-link-pill').click();
  $('[data-ink-act="edit"]').click();
  $('#ev-start').value = '16:30';
  $('#evSaveBtn').click();

  ck('일정 시각 변경 시 원래 필기 위치에 변경 표시(→ 16:30)가 붙고 새 시간 블록은 글꼴로 제목 표시',
    $('.diary-link-pill.moved')?.textContent.includes('→ 16:30') &&
    !$('.diary-block.event')?.classList.contains('ink-underlay') &&
    $('.diary-block.event')?.dataset.font === 'soft');

  $('.diary-link-pill.moved').click();
  ck('원본 변경 배지를 누르면 최신 시간(16:30) 정보가 열림',
    $('.diary-ink-info')?.textContent.includes('16:30') && $('.diary-ink-info-moved')?.textContent.includes('→ 16:30'));
  $('.diary-ink-info .diary-tool-done').click();

  // 5) PDF 내보내기에서 변경 표시 반영 및 inkLinks 동기화 병합 검증
  const pdfTexts = [];
  const ctx = {
    font: '',
    measureText: v => ({ width: String(v).length * 9 }),
    fillText(v) { pdfTexts.push(String(v)); },
    fillRect() {}, scale() {}, translate() {}, rotate() {}, save() {}, restore() {},
    beginPath() {}, rect() {}, clip() {}, strokeRect() {}, stroke() {}, fill() {}
  };
  w.Path2D = class { constructor() {} };
  w.HTMLCanvasElement.prototype.getContext = () => ctx;
  w.HTMLCanvasElement.prototype.toBlob = fn => fn({ type: 'image/jpeg', arrayBuffer: async () => new w.Uint8Array([255, 216, 255, 217]).buffer });
  w.URL.createObjectURL = () => 'blob:ink-link-pdf';
  w.HTMLAnchorElement.prototype.click = () => {};
  $('#diaryMore').click();
  $('#diaryPdf').click();
  await sleep(0);
  ck('PDF 내보내기에도 원본 변경 표시(변경 → 16:30)와 새 시각 일정(16:30 학과연구미팅)이 함께 포함',
    pdfTexts.some(t => t.includes('변경 → 16:30')) && pdfTexts.some(t => t.includes('16:30 학과연구미팅')));

  const curState = JSON.parse(w.localStorage.getItem('flowdo.state.v1'));
  const merged = w.mergeStates(curState, baseState({ updatedAt: curState.updatedAt + 100 }));
  ck('구버전 기기와 동기화 병합해도 diaryAnchors가 유실되지 않음',
    merged.diaryAnchors.length === 1 && merged.diaryAnchors[0].targetId === curState.diaryAnchors[0].targetId && !getErr());
  w.close();
}

// ───────────────────────── 선택 필기 손글씨 인식(OCR) 및 오프라인 직접 입력 폴백 ─────────────────────────
{
  section('선택 필기 손글씨 인식과 프라이버시·오프라인 폴백');
  const ds = '2026-12-16';
  const key = 'flowdo.diary.ink.v1:local:day:' + ds;
  const { window: w, $, $$, getErr } = boot(baseState(), { lastview: 'diary', ipad: true });

  // 1) 순수 크롭 계산 및 OCR 텍스트 정규화
  const penA = { id: 'ocrPenA', side: 0, at: 1, width: 2.4, marker: false, linear: true, color: '#173864', points: [[120, 520], [210, 524]] };
  const markA = { id: 'ocrMarkA', side: 0, at: 2, width: 16, marker: true, color: '#f8d439', points: [[115, 522], [220, 522]] };
  const stickA = { id: 'ocrStick', side: 0, at: 3, emoji: '⭐', x: 150, y: 522, size: 36, angle: 0 };
  const otherSecret = { id: 'secretMemo', side: 0, at: 4, width: 2.4, marker: false, linear: true, color: '#173864', points: [[120, 780], [340, 785]] };
  const crop = w.prepareInkOcrCrop([penA, markA, stickA]);
  ck('인식용 크롭은 스티커와 형광펜을 제외하고 선택한 펜 획만 포함',
    crop && crop.strokes.length === 1 && crop.strokes[0].id === 'ocrPenA' && crop.width >= 48 && crop.width <= 960);
  ck('여러 줄·특수기호 OCR 결과를 한 줄 제목으로 정규화',
    w.normalizeOcrText('• 오후 4시 반\n논문 지도  ') === '오후 4시 반 논문 지도' &&
    w.normalizeOcrText('14：00～15：30 연구회의') === '14:00~15:30 연구회의');

  // 캔버스 스텁: 실제 그려진 획 좌표를 기록해 선택 밖 필기가 전송되지 않음을 검증
  let drawnStrokes = [];
  const mockCtx = {
    fillStyle: '', strokeStyle: '', lineWidth: 1,
    fillRect() {}, save() {}, restore() {}, scale() {}, translate() {},
    beginPath() {},
    moveTo(x, y) { drawnStrokes.push(['M', x, y]); },
    lineTo(x, y) { drawnStrokes.push(['L', x, y]); },
    stroke() {}, fill() {}
  };
  delete w.Path2D;
  w.HTMLCanvasElement.prototype.getContext = () => mockCtx;
  w.HTMLCanvasElement.prototype.toDataURL = () => 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVQI12NgAAIAAAUAAeImBZsAAAAASUVORK5CYII=';

  w.localStorage.setItem(key, JSON.stringify([penA, otherSecret]));
  $('.diary-range').click();
  $('.date-picker input').value = ds;
  $('.date-picker input').dispatchEvent(new w.Event('change'));
  $('[data-mode="day"]').click();

  const layers = $$('.diary-ink');
  layers.forEach((layer, i) => { layer.getBoundingClientRect = () => new w.DOMRect(i * 724, 0, 724, 912); });
  const lassoSelect = () => {
    $('button[data-tool="lasso"]').click();
    [[105, 510], [230, 510], [230, 540], [105, 540], [105, 510]].forEach(([x, y], i) => {
      const type = i === 0 ? 'down' : i === 4 ? 'up' : 'move';
      const e = new w.MouseEvent('pointer' + type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
      Object.defineProperties(e, { pointerId: { value: 5 }, pointerType: { value: 'pen' } });
      layers[0].dispatchEvent(e);
    });
  };

  // 2) 온라인 인식: 선택한 획만 전송 + 제목·시각 자동 제안 + 자동 등록 금지
  const ocrCalls = [];
  w.__teumInkOcr = async ({ image }) => {
    ocrCalls.push(image);
    return { text: '오후 4시 반\n논문 지도' };
  };
  drawnStrokes = [];
  lassoSelect();
  $('.diary-lasso-register').click();
  await sleep(10);

  ck('선택한 필기 획만 PNG로 그려 전송하고 같은 페이지의 선택 밖 필기(y=780)는 전혀 그리지 않음',
    ocrCalls.length === 1 &&
    drawnStrokes.some(([, , y]) => y >= 515 && y <= 530) &&
    !drawnStrokes.some(([, , y]) => y >= 700));
  ck('인식된 문구와 시각(16:30)이 확인창에 자동 채워지며 승인 전에는 일정이 자동 생성되지 않음',
    $('#ink-reg-title').value === '오후 4시 반 논문 지도' &&
    $('#ink-reg-time').value === '16:30' &&
    JSON.parse(w.localStorage.getItem('flowdo.state.v1')).events.length === 0);

  $('#inkRegSave').click();
  ck('사용자 확인 후 등록하면 시각 접두어가 정리된 제목(논문 지도)과 16:30 시각으로 저장됨',
    JSON.parse(w.localStorage.getItem('flowdo.state.v1')).events.some(e => e.title === '논문 지도' && e.start === 16 * 60 + 30));

  // 3) 인식 중 사용자가 먼저 입력한 경우 덮어쓰지 않고 제안 버튼으로 제공
  let resolveSlow;
  w.__teumInkOcr = () => new Promise(r => { resolveSlow = r; });
  const key2 = 'flowdo.diary.ink.v1:local:day:2026-12-17';
  w.localStorage.setItem(key2, JSON.stringify([penA]));
  $('#diaryBarNext').click();
  $$('.diary-ink').forEach((layer, i) => { layer.getBoundingClientRect = () => new w.DOMRect(i * 724, 0, 724, 912); });
  $('button[data-tool="lasso"]').click();
  [[105, 510], [230, 510], [230, 540], [105, 540], [105, 510]].forEach(([x, y], i) => {
    const type = i === 0 ? 'down' : i === 4 ? 'up' : 'move';
    const e = new w.MouseEvent('pointer' + type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
    Object.defineProperties(e, { pointerId: { value: 6 }, pointerType: { value: 'pen' } });
    $$('.diary-ink')[0].dispatchEvent(e);
  });
  $('.diary-lasso-register').click();
  $('#ink-reg-title').value = '직접입력제목';
  $('#ink-reg-title').dispatchEvent(new w.Event('input'));
  resolveSlow({ text: '오후 2시 실험실 점검' });
  await sleep(10);
  ck('사용자가 이미 입력한 제목은 덮어쓰지 않고 적용 버튼으로만 제안',
    $('#ink-reg-title').value === '직접입력제목' && !!$('.ink-ocr-suggest'));
  $('.ink-ocr-suggest').click();
  ck('제안 버튼을 누르면 인식 제목과 시각(14:00)이 반영됨',
    $('#ink-reg-title').value === '오후 2시 실험실 점검' && $('#ink-reg-time').value === '14:00');
  $('#inkRegCancel').click();

  // 4) 오프라인에서는 외부 전송 없이 즉시 직접 입력 안내
  let offlineCalls = 0;
  w.__teumInkOcr = async () => { offlineCalls++; return { text: '호출되면안됨' }; };
  Object.defineProperty(w.navigator, 'onLine', { value: false, configurable: true });
  $('.diary-lasso-register').click();
  await sleep(10);
  ck('오프라인에서는 외부 인식 요청을 보내지 않고 직접 입력 안내 표시',
    offlineCalls === 0 && $('#inkOcrBar')?.textContent.includes('오프라인'));
  $('#ink-reg-title').value = '오프라인직접등록';
  $('#inkRegSave').click();
  ck('오프라인 직접 입력으로도 정상 등록 완료 및 에러 없음',
    JSON.parse(w.localStorage.getItem('flowdo.state.v1')).events.some(e => e.title === '오프라인직접등록') && !getErr());

  // 5) 실제 배포 환경(어댑터 스텁 없음) 벡터 획 인식(fetch) 경로와 다중 줄·받침 분리 방지·대안 후보 검증
  delete w.__teumInkOcr;
  Object.defineProperty(w.navigator, 'onLine', { value: true, configurable: true });
  const csp = w.document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content || '';
  ck('CSP connect-src에 벡터 필기 인식 엔드포인트 허용됨', csp.includes('https://inputtools.google.com'));

  // 한글 받침(같은 줄 아래쪽 ㅇ)은 한 줄로 유지하고, 아래 줄 필기는 별도 줄 요청으로 분리
  const topStroke = { id: 'l1a', side: 0, at: 1, width: 2.2, marker: false, linear: true, color: '#173864', points: [[120, 515], [160, 535]] };
  const batchimStroke = { id: 'l1b', side: 0, at: 2, width: 2.2, marker: false, linear: true, color: '#173864', points: [[132, 540], [148, 548]] };
  const secondLineStroke = { id: 'l2a', side: 0, at: 3, width: 2.2, marker: false, linear: true, color: '#173864', points: [[120, 588], [210, 594]] };
  const req1Line = w.prepareInkStrokeRequests([topStroke, batchimStroke], 'ko');
  const req2Line = w.prepareInkStrokeRequests([topStroke, batchimStroke, secondLineStroke], 'ko');
  ck('한글 받침은 같은 줄(1건)로 묶고 줄바꿈된 필기는 2건 요청으로 분리하며 상대 좌표만 포함',
    req1Line?.requests.length === 1 && req2Line?.requests.length === 2 &&
    !JSON.stringify(req2Line).includes('l1a'));

  const fetchedBodies = [];
  w.fetch = async (url, opts) => {
    if (String(url).includes('inputtools.google.com')) {
      fetchedBodies.push(JSON.parse(opts.body));
      return {
        ok: true,
        status: 200,
        json: async () => ['SUCCESS', [['req-1', ['3시 학부세미나', '3시학부세미나', '5시 학부세미나'], [], {}]]]
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const key3 = 'flowdo.diary.ink.v1:local:day:2026-12-18';
  w.localStorage.setItem(key3, JSON.stringify([penA]));
  $('#diaryBarNext').click();
  $$('.diary-ink').forEach((layer, i) => { layer.getBoundingClientRect = () => new w.DOMRect(i * 724, 0, 724, 912); });
  $('button[data-tool="lasso"]').click();
  [[105, 510], [230, 510], [230, 540], [105, 540], [105, 510]].forEach(([x, y], i) => {
    const type = i === 0 ? 'down' : i === 4 ? 'up' : 'move';
    const e = new w.MouseEvent('pointer' + type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
    Object.defineProperties(e, { pointerId: { value: 7 }, pointerType: { value: 'pen' } });
    $$('.diary-ink')[0].dispatchEvent(e);
  });
  $('.diary-lasso-register').click();
  await sleep(20);
  ck('별도 Edge Function 배포 없이도 기본 벡터 획 인식이 동작해 제목·시각(15:00)과 대안 후보 칩을 채움',
    fetchedBodies.length === 1 &&
    $('#ink-reg-title').value === '3시 학부세미나' &&
    $('#ink-reg-time').value === '15:00' &&
    $('.ink-ocr-alt')?.textContent === '5시 학부세미나');
  $('.ink-ocr-alt').click();
  ck('대안 후보 칩 클릭 시 제목과 시각(17:00)이 즉시 교체됨',
    $('#ink-reg-title').value === '5시 학부세미나' && $('#ink-reg-time').value === '17:00' && !getErr());
  $('#inkRegCancel').click();
  w.close();
}

// ───────────────────────── 구글 캘린더 조회 · 단일 일정 내보내기 · 충돌/삭제 확인 ─────────────────────────
{
  section('구글 캘린더 다중 캘린더 조회와 전용 캘린더 내보내기·충돌/삭제 확인');
  const ds = todayDS;
  const { window: w, $, $$, getErr } = boot(baseState({
    tasks: [
      { id: 'gt1', title: '논문초안다듬기', status: 'next', priority: 1, estimate: 25, due: ds, tags: [], createdAt: 1, updatedAt: 1 }
    ]
  }), { planview: 'day' });

  // 1) 순수 함수 검증: 종일 배타적 종료일, 단일 일정만 변환, 에코 중복 제거, etag 충돌 감지
  const allDayNorm = w.normalizeGoogleCalendarEvent(
    { id: 'gad1', summary: '학회등록기간', start: { date: '2026-12-15' }, end: { date: '2026-12-16' }, etag: '"e1"' },
    { id: 'univ', summary: '학교 학사', backgroundColor: '#5b9e7e' }
  );
  ck('구글 종일 일정의 배타적 종료일(다음 날)을 단일 날짜로 정규화하고 읽기 전용 표시',
    allDayNorm && allDayNorm.allDay && allDayNorm.startDate === '2026-12-15' && allDayNorm.endDate === '2026-12-15' && allDayNorm.readOnly);

  ck('단일 일정만 Google 리소스로 변환하고 정기 반복 일정·외부 일정은 내보내기 차단',
    w.toGoogleCalendarResource({ id: 'loc1', title: '연구실회의', freq: 'once', allDay: false, startDate: '2026-12-15', start: 900, duration: 60 })?.summary === '연구실회의' &&
    w.toGoogleCalendarResource({ id: 'rec1', title: '정기강의', freq: 'weekly', startDate: '2026-12-15', start: 600, duration: 90 }) === null &&
    w.toGoogleCalendarResource(allDayNorm) === null);

  ck('etag 변경 및 원격 삭제를 충돌로 정확히 판별',
    !w.detectGoogleEventConflict({ etag: '"v1"' }, { etag: '"v1"', status: 'confirmed' }).conflict &&
    w.detectGoogleEventConflict({ etag: '"v1"' }, { etag: '"v2"', status: 'confirmed' }).reason === 'etag_mismatch' &&
    w.detectGoogleEventConflict({ etag: '"v1"' }, { status: 'cancelled' }).reason === 'deleted_remotely');

  const mergedGcalPref = w.mergeStates(
    baseState({ settings: { gcalSelectedIds: ['primary', 'univ'] }, updatedAt: 10 }),
    baseState({ settings: {}, updatedAt: 30 })
  );
  ck('구버전 기기와 동기화 병합 시 선택한 구글 캘린더 목록(gcalSelectedIds) 보존',
    JSON.stringify(mergedGcalPref.settings.gcalSelectedIds) === JSON.stringify(['primary', 'univ']));

  // 2) 한 계정의 여러 캘린더 연결 및 선택 조회 → 타임박스·다이어리·빈 틈(detectCurrentGap) 반영
  const bridgeCalls = [];
  let remoteExported = null;
  w.__teumGoogleCalendar = async (payload) => {
    bridgeCalls.push(payload);
    if (payload.action === 'auth_url') return { connected: true };
    if (payload.action === 'sync') {
      const calendars = [
        { id: 'personal@gmail.com', summary: '개인 기본', backgroundColor: '#4f6da3', primary: true, appCreated: false },
        { id: 'school@univ.ac.kr', summary: '학교 반복수업', backgroundColor: '#5b9e7e', primary: false, appCreated: false },
        { id: 'teum-app-cal', summary: '틈 (TEUM)', backgroundColor: '#8a6ea8', primary: false, appCreated: true },
      ];
      const sel = Array.isArray(payload.selectedIds) ? payload.selectedIds : ['personal@gmail.com'];
      const allRaw = [
        { id: 'g-pers-1', calendarId: 'personal@gmail.com', summary: '외부치과예약', start: { dateTime: `${ds}T11:00:00` }, end: { dateTime: `${ds}T12:00:00` }, etag: '"gp1"' },
        { id: 'g-univ-1', calendarId: 'school@univ.ac.kr', summary: '건축환경특론수업', recurringEventId: 'series-1', start: { dateTime: `${ds}T14:00:00` }, end: { dateTime: `${ds}T15:30:00` }, etag: '"gu1"' },
        { id: 'g-echo-1', calendarId: 'teum-app-cal', summary: '중복표시금지사본', start: { dateTime: `${ds}T16:00:00` }, end: { dateTime: `${ds}T17:00:00` }, etag: '"ge1"' },
      ];
      return {
        connected: true,
        email: 'researcher@univ.ac.kr',
        teumCalendarId: 'teum-app-cal',
        calendars,
        events: allRaw.filter(e => sel.includes(e.calendarId) || e.calendarId === 'teum-app-cal'),
      };
    }
    if (payload.action === 'upsert_event') {
      if (!payload.eventId) {
        remoteExported = {
          id: 'g-out-101',
          summary: payload.resource.summary,
          start: payload.resource.start,
          end: payload.resource.end,
          etag: '"etag-v1"',
          updated: '2026-12-17T07:00:00Z',
          status: 'confirmed',
        };
        return { calendarId: 'teum-app-cal', event: { ...remoteExported } };
      }
      if (!payload.force && payload.expectedEtag && remoteExported && payload.expectedEtag !== remoteExported.etag) {
        return { conflict: true, reason: 'etag_mismatch', remoteEvent: { ...remoteExported } };
      }
      remoteExported = {
        ...remoteExported,
        summary: payload.resource.summary,
        start: payload.resource.start,
        end: payload.resource.end,
        etag: payload.force ? '"etag-forced"' : '"etag-v2"',
        updated: '2026-12-17T08:00:00Z',
      };
      return { calendarId: 'teum-app-cal', event: { ...remoteExported } };
    }
    if (payload.action === 'delete_event') {
      remoteExported = null;
      return { deleted: true };
    }
    return { connected: false };
  };

  $('.nav[data-view="settings"]').click();
  ck('설정 화면이 기존 4개 섹션을 그대로 유지하며 구글 캘린더 카드 포함',
    $$('.set-sec-title').length === 4 && !!$('#gcalSettingsCard'));

  $('#gcalConnectBtn').click();
  await sleep(15);
  $('.nav[data-view="settings"]').click();
  ck('로그인 계정과 다른 구글 캘린더 계정(researcher@univ.ac.kr) 연결 및 캘린더 목록 표시(전용 틈 캘린더 제외)',
    $('#gcalSettingsCard')?.textContent.includes('researcher@univ.ac.kr') &&
    $$('[data-gcal-cal]').length === 2);

  // 학교 반복수업 캘린더까지 체크
  const schoolChk = $('[data-gcal-cal="school@univ.ac.kr"]');
  schoolChk.checked = true;
  schoolChk.dispatchEvent(new w.Event('change'));
  await sleep(15);

  $('.nav[data-view="plan"]').click();
  ck('선택한 두 구글 캘린더의 일정(반복 수업 포함)이 타임박스에 표시되고 틈 전용 캘린더 사본은 중복 표시되지 않음',
    $$('.event-card').some(c => c.textContent.includes('외부치과예약')) &&
    $$('.event-card').some(c => c.textContent.includes('건축환경특론수업')) &&
    !$$('.event-card').some(c => c.textContent.includes('중복표시금지사본')));

  // 조회된 외부 구글 일정은 삭제 버튼이 없으며 클릭 시 읽기 전용 안내 모달 오픈
  const roRow = $$('.event-row').find(r => r.textContent.includes('건축환경특론수업'));
  ck('외부 구글 일정은 목록에 삭제 버튼이 노출되지 않음', roRow && !roRow.querySelector('button'));
  roRow.querySelector('.ev-info').click();
  ck('외부 구글 일정 클릭 시 편집 대신 읽기 전용 안내 모달 표시',
    $('#gcalConfirmOverlay').classList.contains('show') && $('#gcalConfirmBody').textContent.includes('조회 전용'));
  $('#gcalConfClose').click();

  // 빈 틈 계산(detectCurrentGap)에 외부 구글 회의·수업이 실제로 반영되는지 확인 (10:30 시점 → 11:00 외부치과예약까지 30분 틈)
  const visToday = $$('.event-row').length;
  const gapAt1030 = w.detectCurrentGap(ds, 10 * 60 + 30, [
    w.normalizeGoogleCalendarEvent({ id: 'g-pers-1', summary: '외부치과예약', start: { dateTime: `${ds}T11:00:00` }, end: { dateTime: `${ds}T12:00:00` } }, { id: 'personal' })
  ], []);
  ck('구글 외부 일정이 지금 이 틈 빈 시간 계산(30분 틈)에 정확히 반영됨',
    visToday >= 2 && gapAt1030.state === 'gap' && gapAt1030.minutes === 30 && gapAt1030.nextTitle === '외부치과예약');

  // 다이어리에도 구글 반복 수업이 표시되고 필기를 지워도 구글 일정은 유지됨
  $('.nav[data-view="diary"]').click();
  $('[data-mode="day"]').click();
  ck('일간 다이어리 시간표에도 구글 반복 수업 표시',
    $$('.diary-block').some(b => b.textContent.includes('건축환경특론수업')));

  // 3) 정기 일정 내보내기 제한 확인 & 단일 일정 내보내기 + 변경 반영
  $('.nav[data-view="plan"]').click();
  $('#addEventBtn').click();
  ck('정기 반복 일정 모달에서는 첫 출시 범위에 따라 구글 내보내기 체크 비활성화',
    $('#ev-gcal-export').disabled === true && !$('#ev-gcal-export').checked);
  $('#evCancelBtn').click();

  $('#addEventOnceBtn').click();
  $('#ev-title').value = '공동연구발표';
  $('#ev-startdate').value = ds;
  $('#ev-onceend').value = ds;
  $('#ev-start').value = '16:00';
  $('#ev-dur').value = '60';
  $('#ev-gcal-export').checked = true;
  $('#evSaveBtn').click();
  await sleep(15);

  const savedAfterCreate = JSON.parse(w.localStorage.getItem('flowdo.state.v1')).events.find(e => e.title === '공동연구발표');
  ck('선택한 단일 일정이 구글 틈 전용 캘린더로 내보내지고 etag 버전 저장됨',
    remoteExported?.summary === '공동연구발표' && savedAfterCreate?.googleSync?.etag === '"etag-v1"');

  // 원격 수정이 없을 때 틈에서 변경 → 자동 반영
  openAndEditExported('16:30');
  function openAndEditExported(newTime, newTitle) {
    const row = $$('.event-row').find(r => r.textContent.includes('공동연구') || r.textContent.includes('구글수정'));
    row.querySelector('.ev-info').click();
    if (newTitle) $('#ev-title').value = newTitle;
    if (newTime) $('#ev-start').value = newTime;
    $('#evSaveBtn').click();
  }
  await sleep(15);
  ck('원격 충돌이 없으면 틈의 시간 변경(16:30)이 구글 틈 캘린더에 반영되고 etag가 갱신됨',
    remoteExported?.start?.dateTime?.includes('T16:30:00') &&
    JSON.parse(w.localStorage.getItem('flowdo.state.v1')).events.find(e => e.id === savedAfterCreate.id)?.googleSync?.etag === '"etag-v2"');

  // 4) 구글에서 먼저 수정된 경우(etag 변경) → 덮어쓰기 방지 및 충돌 확인 모달
  remoteExported = {
    ...remoteExported,
    summary: '구글수정발표제목',
    start: { dateTime: `${ds}T17:00:00` },
    end: { dateTime: `${ds}T18:00:00` },
    etag: '"etag-remote-v3"',
  };
  openAndEditExported('17:30', '틈로컬수정제목');
  await sleep(15);
  ck('구글 측 선행 수정이 있으면 덮어쓰지 않고 충돌 확인 모달을 표시',
    $('#gcalConfirmOverlay').classList.contains('show') &&
    remoteExported.summary === '구글수정발표제목' &&
    $('#gcalConfirmBody').textContent.includes('구글수정발표제목'));

  // 구글 변경 가져오기 선택
  $('#gcalConfAcceptRemote').click();
  ck('구글 변경 가져오기 선택 시 구글 최신 제목·시각(17:00)과 etag가 틈에 반영됨',
    JSON.parse(w.localStorage.getItem('flowdo.state.v1')).events.find(e => e.id === savedAfterCreate.id)?.title === '구글수정발표제목' &&
    JSON.parse(w.localStorage.getItem('flowdo.state.v1')).events.find(e => e.id === savedAfterCreate.id)?.start === 17 * 60);

  // 다시 충돌 발생 후 '틈 내용으로 덮어쓰기' 선택
  remoteExported.etag = '"etag-remote-v4"';
  openAndEditExported('18:00', '틈최종확정발표');
  await sleep(15);
  $('#gcalConfForce').click();
  await sleep(15);
  ck('틈 내용으로 덮어쓰기 선택 시 구글 일정도 틈 내용(틈최종확정발표)으로 갱신됨',
    remoteExported?.summary === '틈최종확정발표' && remoteExported?.etag === '"etag-forced"');

  // 5) 삭제 확인 모달: 틈에서만 삭제 vs 틈과 구글에서 모두 삭제
  const expRow = $$('.event-row').find(r => r.textContent.includes('틈최종확정발표'));
  expRow.querySelector('button').click();
  ck('구글 내보내기 일정을 삭제할 때는 즉시 지우지 않고 삭제 확인 모달 표시',
    $('#gcalConfirmOverlay').classList.contains('show') &&
    JSON.parse(w.localStorage.getItem('flowdo.state.v1')).events.some(e => e.id === savedAfterCreate.id));

  $('#gcalConfDelLocal').click();
  ck('틈에서만 삭제 선택 시 로컬 일정은 삭제되되 구글 틈 캘린더 사본은 유지됨',
    !JSON.parse(w.localStorage.getItem('flowdo.state.v1')).events.some(e => e.id === savedAfterCreate.id) &&
    remoteExported?.summary === '틈최종확정발표');

  // 실행 취소로 복원한 뒤 '틈과 구글에서 모두 삭제' 확인
  $('.toast-undo').click();
  $$('.event-row').find(r => r.textContent.includes('틈최종확정발표')).querySelector('button').click();
  $('#gcalConfDelBoth').click();
  await sleep(15);
  ck('틈과 구글에서 모두 삭제 선택 시 로컬과 구글 틈 캘린더 양쪽에서 모두 제거되며 에러 없음',
    !JSON.parse(w.localStorage.getItem('flowdo.state.v1')).events.some(e => e.id === savedAfterCreate.id) &&
    remoteExported === null && !getErr());
  w.close();

  // 6) 실제 Google OAuth 표준 리디렉션(?code=...&state=teum_gcal_...) 처리 + iPad PWA localStorage 상태 복원 + CSRF 차단 검증
  const edgePayloads = [];
  const fakeSupa = {
    createClient: () => ({
      auth: {
        getSession: () => Promise.resolve({ data: { session: { access_token: 'jwt-tok', user: { id: 'u1', email: 'login@gmail.com' } } } }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
      },
      channel: () => ({ on() { return this; }, subscribe() { return this; } }),
      removeChannel: () => {},
      from: () => ({
        select: () => ({
          eq: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }),
          like: () => Promise.resolve({ data: [], error: null }),
        }),
        upsert: () => ({ select: () => ({ maybeSingle: () => Promise.resolve({ data: { updated_at: new Date().toISOString() }, error: null }) }) }),
      }),
    }),
  };
  const { window: w2, $: $2, getErr: getErr2 } = boot(baseState(), {
    url: 'https://imeru.github.io/teum/?code=4%2F0A_oauth_ok&state=teum_gcal_ipad1&scope=openid+email',
    supabase: fakeSupa,
    beforeBoot: (win) => {
      // iPad 홈 화면 PWA에서 sessionStorage가 비워져도 localStorage의 15분 내 상태로 검증 통과
      win.localStorage.setItem('flowdo.privacyConsent', JSON.stringify({ v: '2026-12-15', at: new Date().toISOString() }));
      win.localStorage.setItem('flowdo.gcalOAuthState', JSON.stringify({ state: 'teum_gcal_ipad1', at: Date.now() }));
      win.fetch = async (url, init) => {
        if (String(url).includes('/functions/v1/google-calendar')) {
          const body = JSON.parse(init.body);
          edgePayloads.push(body);
          if (body.action === 'exchange_code') return { ok: true, status: 200, json: async () => ({ connected: true, email: 'prof@univ.ac.kr' }) };
          if (body.action === 'sync') return { ok: true, status: 200, json: async () => ({ connected: true, email: 'prof@univ.ac.kr', calendars: [], events: [] }) };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      };
    },
  });
  await sleep(30);
  ck('실제 Google OAuth(?code=&state=teum_gcal_...) 복귀 시 Edge Function으로 코드 교환·동기화 후 URL 쿼리 제거',
    edgePayloads.some(p => p.action === 'exchange_code' && p.code === '4/0A_oauth_ok' && p.redirectUri === 'https://imeru.github.io/teum/') &&
    edgePayloads.some(p => p.action === 'sync') &&
    w2.location.search === '' &&
    $2('#gcalSettingsCard')?.textContent.includes('prof@univ.ac.kr') &&
    !getErr2());
  w2.close();

  const forgedCalls = [];
  const { window: w3 } = boot(baseState(), {
    url: 'https://imeru.github.io/teum/?code=4%2F0A_forged&state=teum_gcal_wrong',
    supabase: fakeSupa,
    beforeBoot: (win) => {
      win.localStorage.setItem('flowdo.privacyConsent', JSON.stringify({ v: '2026-12-15', at: new Date().toISOString() }));
      win.localStorage.setItem('flowdo.gcalOAuthState', JSON.stringify({ state: 'teum_gcal_expected', at: Date.now() }));
      win.fetch = async (url, init) => {
        if (String(url).includes('/functions/v1/google-calendar')) forgedCalls.push(JSON.parse(init.body));
        return { ok: true, status: 200, json: async () => ({ connected: false }) };
      };
    },
  });
  await sleep(25);
  ck('OAuth state 불일치 시 코드 교환(exchange_code)을 차단해 CSRF 방지',
    !forgedCalls.some(p => p.action === 'exchange_code') && w3.location.search === '');
  w3.close();
}

// ───────────────────────── 결과 ─────────────────────────
let ok = 0, fail = 0, lastSec = '';
for (const [sec, name, pass] of results) {
  if (sec !== lastSec) { console.log(`\n[${sec}]`); lastSec = sec; }
  console.log(`  ${pass ? '✓' : '✗'} ${name}`);
  pass ? ok++ : fail++;
}
console.log(`\n${ok}/${ok + fail} passed${fail ? ` — ${fail} FAILED` : ''}`);
process.exit(fail ? 1 : 0);
