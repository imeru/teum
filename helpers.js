/* 틈(TEUM) 순수 헬퍼 (날짜·DOM) — 앱 상태에 의존하지 않음. app.js보다 먼저 로드. */

// ---------- DOM ----------
const $ = s => document.querySelector(s);
function el(html){ const d=document.createElement('div'); d.innerHTML=html.trim(); return d.firstElementChild; }
function esc(s){ return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
// 주소 하나만 붙여넣었을 때만 링크로 판정한다. 문장과 여러 줄, 제어문자는 원래 붙여넣기에 맡긴다.
function pastedWebHref(text){
  if(typeof text!=='string'||/[\u0000-\u001f\u007f]/.test(text)) return null;
  const value=text.trim();
  if(!/^(https?:\/\/|www\.)\S+$/i.test(value)) return null;
  try{
    const url=new URL(/^www\./i.test(value)?'https://'+value:value);
    return /^https?:$/.test(url.protocol)&&url.hostname&&!url.username&&!url.password ? url.href : null;
  }catch(e){ return null; }
}

// ---------- Date ----------
// 한글 IME 조합 중 Enter는 확정용이다. 이때 처리하면 마지막 글자가 다음 칸으로 넘어간다(Safari는 keyCode 229로만 알린다)
function isEnterKey(e){ return e.key==='Enter' && !e.isComposing && e.keyCode!==229; }
function pad(n){ return String(n).padStart(2,'0'); }
function todayStr(d=new Date()){ return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`; }
function parseDS(ds){ return new Date(ds+'T00:00:00'); }
function addDaysDS(ds,n){ const d=parseDS(ds); d.setDate(d.getDate()+n); return todayStr(d); }
function addMonthsDS(ds,n){ const d=parseDS(ds); d.setMonth(d.getMonth()+n); return todayStr(d); }
function startOfWeekDS(ds){ const d=parseDS(ds); d.setDate(d.getDate()-d.getDay()); return todayStr(d); } // 일요일 시작
function fmtDue(s){
  if(!s) return '';
  const d=new Date(s+'T00:00:00'), t=new Date(todayStr()+'T00:00:00');
  const diff=Math.round((d-t)/86400000);
  if(diff===0) return '오늘'; if(diff===1) return '내일'; if(diff===-1) return '어제';
  if(diff<0) return `${-diff}일 지남`;
  if(diff<7) return `${diff}일 후`;
  return `${d.getMonth()+1}/${d.getDate()}`;
}
function isOverdue(s){ if(!s) return false; return s < todayStr(); }
function minToHHMM(m){ return `${pad(Math.floor(m/60))}:${pad(m%60)}`; }
function hhmmToMin(s){ if(!s) return null; const[a,b]=s.split(':').map(Number); return a*60+b; }
function isDone(t){ return t.status==='done'; }
function startOfWeek(d){ const x=new Date(d); x.setHours(0,0,0,0); x.setDate(x.getDate()-x.getDay()); return x; }
function sameDay(a,b){ return a.getFullYear()===b.getFullYear()&&a.getMonth()===b.getMonth()&&a.getDate()===b.getDate(); }
// 월 n번째 요일 날짜 (ord: 1~5, -1=마지막)
function nthWeekday(y,m,wd,ord){
  if(ord===-1){ const last=new Date(y,m+1,0); const diff=(last.getDay()-wd+7)%7; return new Date(y,m,last.getDate()-diff); }
  const first=new Date(y,m,1); const diff=(wd-first.getDay()+7)%7; const day=1+diff+(ord-1)*7;
  if(day>new Date(y,m+1,0).getDate()) return null; return new Date(y,m,day);
}
// 월간 반복: 해당 연·월의 발생 날짜(Date) 또는 null
function monthlyOccDate(ev,y,m){
  if(ev.monthMode==='weekday') return nthWeekday(y,m,ev.weekday,ev.ordinal);
  const dom=new Date(ev.startDate+'T00:00:00').getDate();
  if(dom>new Date(y,m+1,0).getDate()) return null;
  return new Date(y,m,dom);
}

// PWA 설치 상태/안내 — 플랫폼 감지(브라우저 API read-only). 도메인 로직은 logic.js에.
function isStandalone(){ return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone===true; }
function isIOS(){ const ua=navigator.userAgent||''; return /iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && navigator.maxTouchPoints>1); } // iPadOS는 macintosh로 위장
function installInstructions(){
  const ua=navigator.userAgent;
  if(/iphone|ipad|ipod/i.test(ua)) return 'Safari 하단 공유 버튼(􀈂)을 누르고 "홈 화면에 추가"를 선택하세요.';
  if(/macintosh|mac os x/i.test(ua) && /safari/i.test(ua) && !/chrome|crios|edg|chromium/i.test(ua))
    return 'Safari 메뉴 → 파일 → "Dock에 추가…", 또는 주소창 옆 공유 버튼 → "Dock에 추가"를 선택하세요.';
  if(/android/i.test(ua)) return 'Chrome 메뉴(⋮) → "앱 설치" 또는 "홈 화면에 추가"를 선택하세요.';
  return '브라우저 주소창 오른쪽의 설치 아이콘(⊕/모니터 모양)을 누르거나, 메뉴에서 "앱 설치"를 선택하세요.';
}
