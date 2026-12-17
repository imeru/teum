/* 틈(TEUM) 순수 도메인 로직 — 앱 상태를 변경하지 않음(인자·전역 헬퍼만 사용).
   constants.js·helpers.js 이후, app.js보다 먼저 로드. */

// 일정·할 일 제목 글꼴 정규화 및 해석(순수). 항목 글꼴이 null이면 설정 기본 글꼴을 따른다.
function isValidContentFont(f){ return typeof f==='string' && CONTENT_FONTS.some(x=>x.id===f); }
function normalizeDefaultFont(f){ return isValidContentFont(f) ? f : 'pretendard'; }
function normalizeItemFont(f){ return isValidContentFont(f) ? f : null; }
function resolveContentFont(itemFont, defaultFont){ return isValidContentFont(itemFont) ? itemFont : normalizeDefaultFont(defaultFont); }
function contentFontSpec(fontId){ return CONTENT_FONTS.find(x=>x.id===fontId) || CONTENT_FONTS[0]; }

// 할 일 정렬: 미완료 우선 → 지남 → 우선순위 → 마감 → 생성순 (완료는 최근 완료순)
function sortTasks(ts){
  return ts.slice().sort((a,b)=>{
    if(isDone(a)!==isDone(b)) return isDone(a)?1:-1;
    if(isDone(a)) return (b.completedAt||0)-(a.completedAt||0);
    const ov=(isOverdue(b.due)?1:0)-(isOverdue(a.due)?1:0); if(ov) return ov;
    if(a.priority!==b.priority) return a.priority-b.priority;
    const ad=a.due||'9999', bd=b.due||'9999'; if(ad!==bd) return ad<bd?-1:1;
    return a.createdAt-b.createdAt;
  });
}

// '지금 이 틈' 추천 점수 (틈 적합도 + 마감 긴급도 + 우선순위)
function daysUntil(due){ if(!due) return null; return Math.round((parseDS(due)-parseDS(todayStr()))/86400000); }
// 일정의 확정 종료일(YYYY-MM-DD) — 1회성=endDate||startDate, 날짜 종료 정기=endDate.
// 종료 없음·횟수 종료 정기 일정은 null(진행 중 간주 → 보관 대상 아님).
function eventEndDS(ev){
  if(ev.freq==='once') return ev.endDate||ev.startDate||null;
  if(ev.endMode==='date'&&ev.endDate) return ev.endDate;
  return null;
}
// 데이터 다이어트 — 오래된 완료 할 일·세션(cutoffMs)과 오래전 끝난 일정(evCutoffDS)을 보관 대상으로 분리(순수).
// 완료 시각은 completedAt, 없으면 updatedAt 폴백. 미완료 할 일·진행 중 일정은 절대 대상 아님.
function splitArchive(tasks, sessions, cutoffMs, events, evCutoffDS){
  const doneAt=t=>t.completedAt||t.updatedAt||0;
  const arcTasks=(tasks||[]).filter(t=>isDone(t) && doneAt(t)>0 && doneAt(t)<cutoffMs);
  const ids=new Set(arcTasks.map(t=>t.id));
  const keepTasks=(tasks||[]).filter(t=>!ids.has(t.id));
  const sAt=s=>s.at || (s.date?parseDS(s.date).getTime():0);
  const arcSessions=(sessions||[]).filter(s=>sAt(s)>0 && sAt(s)<cutoffMs);
  const sids=new Set(arcSessions.map(s=>s.id));
  const keepSessions=(sessions||[]).filter(s=>!sids.has(s.id));
  const arcEvents=(evCutoffDS?(events||[]):[]).filter(ev=>{ const end=eventEndDS(ev); return !!end && end<evCutoffDS; });
  const eids=new Set(arcEvents.map(e=>e.id));
  const keepEvents=(events||[]).filter(e=>!eids.has(e.id));
  return {keepTasks, arcTasks, keepSessions, arcSessions, keepEvents, arcEvents};
}
// 오래된 tombstone 정리 — cutoffMs 이전 삭제 기록 제거(동기화 페이로드 억제).
function pruneTombstones(deletions, cutoffMs){
  const out={};
  for(const k in (deletions||{})) if(deletions[k]>=cutoffMs) out[k]=deletions[k];
  return out;
}
// 반복 할 일 — 다음 회차 마감일. monthly는 말일 클램프(1/31 → 2/28).
function nextRepeatDate(repeat, fromDS){
  if(repeat==='daily') return addDaysDS(fromDS,1);
  if(repeat==='weekly') return addDaysDS(fromDS,7);
  if(repeat==='monthly'){
    const d=parseDS(fromDS), day=d.getDate();
    const last=new Date(d.getFullYear(), d.getMonth()+2, 0).getDate(); // 다음 달 말일
    return todayStr(new Date(d.getFullYear(), d.getMonth()+1, Math.min(day,last)));
  }
  return null;
}
// 타임박스 겹침 — 시간 구간들을 겹침 클러스터별로 레인 배정(나란히 배치용).
// items: [{start,end}](분) → [{lane, lanes}] (lanes = 그 클러스터의 총 레인 수)
function assignLanes(items){
  const order=[...items.keys()].sort((a,b)=>items[a].start-items[b].start || items[b].end-items[a].end);
  const res=items.map(()=>({lane:0,lanes:1}));
  let cluster=[], laneEnd=[], clusterEnd=0;
  const flush=()=>{ cluster.forEach(i=>res[i].lanes=laneEnd.length); cluster=[]; laneEnd=[]; clusterEnd=0; };
  order.forEach(i=>{
    const s=items[i].start, e=items[i].end;
    if(cluster.length && s>=clusterEnd) flush();      // 이전 클러스터와 안 겹침 → 확정
    let l=0; while(laneEnd[l]!=null && laneEnd[l]>s) l++; // 끝==시작은 겹침 아님
    laneEnd[l]=e; res[i].lane=l; cluster.push(i);
    clusterEnd=Math.max(clusterEnd,e);
  });
  flush();
  return res;
}
// 마감 근접도 → 강조 단계(가까울수록 진하게). urgencyScore와 동일 버킷.
function dueLevel(due){
  const d=daysUntil(due);
  if(d==null) return null;
  if(d<0) return 'over';   // 지남(가장 진하게)
  if(d===0) return 'd0';   // 오늘
  if(d===1) return 'd1';   // 내일
  if(d<=3) return 'soon';  // 2~3일
  if(d<=7) return 'week';  // 이번 주
  return 'far';            // 멀다(흐리게)
}
function urgencyScore(t){
  const d=daysUntil(t.due);
  if(d==null) return 0.1;
  if(d<0) return 1.0; if(d===0) return 0.9; if(d===1) return 0.7;
  if(d<=3) return 0.55; if(d<=7) return 0.35; return 0.15;
}
function prioScore(t){ return ({1:1,2:0.75,3:0.5,4:0.3})[t.priority]||0.3; }
function fitScore(t,gap){ return t.estimate ? Math.min(1, t.estimate/gap) : 0.45; } // 미입력=중립
// 에너지/집중도 적합도: 모드 미설정(null/undefined)→0.6 전역중립. 모드와 task.weight 일치=1.0, 반대=0.2, 중립(null)=0.6.
function energyFit(weight, mode){
  if(mode!=='light'&&mode!=='focus') return 0.6;       // 모드 미설정 → 중립
  if(weight!=='light'&&weight!=='focus') return 0.6;   // task 중립
  return weight===mode ? 1.0 : 0.2;
}
// 시간대 기본 모드(순수): 오전 집중, 이른 오후·늦은 저녁 가벼움, 그 외 중립(null).
function timeOfDayMode(hour){
  if(hour>=6&&hour<=11) return 'focus';
  if(hour>=13&&hour<=16) return 'light';
  if(hour>=21&&hour<=23) return 'light';
  return null;
}
// 개인 집중 프로파일 — 하루 06~24시를 6개 거친 블록 [start,end)로. 라벨/색은 UI 전용.
const FOCUS_BLOCKS = [['dawn',6,9],['morn',9,12],['lunch',12,14],['noon',14,18],['eve',18,21],['night',21,24]];
const FOCUS_KEYS = FOCUS_BLOCKS.map(b=>b[0]);
function hourToBlock(hour){
  const h=Number(hour);
  if(!Number.isFinite(h)) return null;
  if(h<6||h>=24) return null;                       // 새벽 00~05 / 24↑ 미커버
  for(const b of FOCUS_BLOCKS){ if(h>=b[1]&&h<b[2]) return b[0]; }
  return null;
}
// 완전 순열만 인정(길이6·6키 정확히 1회씩). 아니면 전면 폴백.
function isValidFocusOrder(o){
  if(!Array.isArray(o)||o.length!==6) return false;
  for(const k of FOCUS_KEYS){ if(o.indexOf(k)===-1) return false; }
  return new Set(o).size===6;
}
function focusRank(hour, focusOrder){               // 0=최고집중 .. 5=최저, -1=미설정/무효/미커버→폴백
  if(!isValidFocusOrder(focusOrder)) return -1;
  const blk=hourToBlock(hour);
  if(blk==null) return -1;
  return focusOrder.indexOf(blk);
}
function focusLevel(hour, focusOrder){              // 정규화 레벨(테스트·UI), 폴백이면 null
  const r=focusRank(hour, focusOrder);
  return r<0 ? null : (5-r)/5;                       // {1.0,0.8,0.6,0.4,0.2,0.0}
}
// 그 시각의 기본 energyMode를 정함. 미설정/무효/미커버 → 기존 휴리스틱(불변식 보장).
function profileMode(hour, focusOrder){
  const r=focusRank(hour, focusOrder);
  if(r<0) return timeOfDayMode(hour);
  if(r<=1) return 'focus';                           // 상위 2블록
  if(r>=4) return 'light';                           // 하위 2블록
  return null;                                        // 중간 2블록 = 중립
}
function suggestScore(t,gap,opts={}){
  // 가중치 합=1. opts.energyMode 미설정이면 energyFit=0.6 상수 → new=0.85*old+0.09 아핀변환(정렬 불변).
  const score = 0.323*prioScore(t) + 0.3145*urgencyScore(t) + 0.2125*fitScore(t,gap) + 0.15*energyFit(t.weight, opts.energyMode);
  const d=daysUntil(t.due);
  let reason;
  if(d!=null&&d<0) reason='지난 마감';
  else if(d===0) reason='오늘 마감';
  else if(t.priority<=2) reason='높은 우선순위';
  else if(t.estimate&&t.estimate/gap>=0.7) reason='딱 맞는 시간';
  else if(d!=null&&d<=3) reason='마감 임박';
  else if((opts.energyMode==='light'||opts.energyMode==='focus')&&opts.energyMode===t.weight) reason=t.weight==='light'?'가벼운 일':'집중할 일';
  else reason='틈에 적합';
  return {score,reason};
}

// 메모 편집기 Enter를 브라우저 기본 동작에 맡겨도 되는 '일반 문단 줄바꿈'인가(순수).
// iOS 한글 키보드 결함 회피용(app.js mountQuillEditor 참고). 수식키·조합 중 Enter는 제외한다.
// 목록·체크리스트 줄도 기본 동작이 항목을 복제해 이어가므로 허용하되, 빈 항목의 Enter는 Quill이 목록을 해제해야 하므로
// 제외한다(빈 줄에는 조합 중인 음절이 없어 키보드 결함도 생기지 않는다). 제목·인용·코드 블록은 Quill 처리를 유지한다.
// 인라인 서식(굵게 등)과 들여쓰기·정렬은 기본 동작이 블록 속성을 그대로 복제하므로 허용한다.
function plainEnterLine(evt, formats, lineEmpty){
  if(!evt || evt.key!=='Enter') return false;
  if(evt.shiftKey||evt.altKey||evt.ctrlKey||evt.metaKey||evt.isComposing) return false;
  const f=formats||{};
  for(const k of ['header','blockquote','code-block']) if(f[k]) return false;
  if(f.list && lineEmpty) return false;
  return true;
}

// 빠른 추가 한 줄 문법 파서 — 날짜·소요시간·우선순위·태그·프로젝트를 단어 경계 기준으로 안전하게 분리한다.
function parseQuickAdd(raw, projects, todayDS){
  let title=String(raw||''), priority=4, prioSet=false, tags=[], projectId='', due=null, estimate=null;
  title=title.replace(/(^|\s)!([1-4])(?=\s|$)/g,(m,sp,p)=>{ priority=+p; prioSet=true; return sp; });
  title=title.replace(/(^|\s)@(\S+)/g,(m,sp,t)=>{ tags.push('@'+t); return sp; });
  // 소요시간: 독립 토큰 '15분', '30m', '20min', '1시간', '1.5시간'
  title=title.replace(/(^|\s)(\d+(?:\.\d+)?)시간(?=\s|$)/,(m,sp,h)=>{
    const mins=Math.round(parseFloat(h)*60);
    if(mins>=5&&mins<=480){ estimate=mins; return sp; }
    return m;
  });
  if(estimate==null){
    title=title.replace(/(^|\s)(\d+)(?:분|min|m)(?=\s|$)/i,(m,sp,n)=>{
      const mins=parseInt(n,10);
      if(mins>=5&&mins<=480){ estimate=mins; return sp; }
      return m;
    });
  }
  // 날짜: 독립 토큰 오늘/내일/모레, (다음주) 요일, M/D — '오늘의 일기' 같은 단어 내부는 훼손하지 않는다.
  const dowMap={일:0,월:1,화:2,수:3,목:4,금:5,토:6};
  const setDue=(re,fn)=>{ if(due) return; title=title.replace(re,(m,sp,...rest)=>{ const res=fn(...rest); if(!res) return m; due=res; return sp; }); };
  setDue(/(^|\s)오늘(?=\s|$)/,()=>todayDS);
  setDue(/(^|\s)내일(?=\s|$)/,()=>addDaysDS(todayDS,1));
  setDue(/(^|\s)모레(?=\s|$)/,()=>addDaysDS(todayDS,2));
  setDue(/(^|\s)다음주\s*([일월화수목금토])(?:요일)?(?=\s|$)/,(ch)=>{
    const ws=startOfWeekDS(todayDS);
    return addDaysDS(ws, 7+dowMap[ch]);
  });
  setDue(/(^|\s)([일월화수목금토])요일(?=\s|$)/,(ch)=>{
    const cur=parseDS(todayDS).getDay();
    const diff=(dowMap[ch]-cur+7)%7||7;
    return addDaysDS(todayDS,diff);
  });
  setDue(/(^|\s)(\d{1,2})\/(\d{1,2})(?=\s|$)/,(mo,da)=>{
    const m=parseInt(mo,10), d=parseInt(da,10);
    if(m<1||m>12||d<1||d>31) return null;
    const base=parseDS(todayDS);
    let y=base.getFullYear();
    let cand=`${y}-${pad(m)}-${pad(d)}`;
    if(todayStr(new Date(y,m-1,d))!==cand) return null;
    if(cand<todayDS){
      y++;
      cand=`${y}-${pad(m)}-${pad(d)}`;
      if(todayStr(new Date(y,m-1,d))!==cand) return null;
    }
    return cand;
  });
  const pm=title.match(/#([^\n!]+)$/);
  if(pm){
    const name=pm[1].trim();
    const p=(projects||[]).find(x=>x.name.toLowerCase()===name.toLowerCase());
    if(p){ projectId=p.id; title=title.slice(0,pm.index); }
  }
  title=title.replace(/\s+/g,' ').trim();
  return {title,priority,prioSet,tags:[...new Set(tags)],projectId,due,estimate};
}

// 오늘 일정과 타임블록 사이에서 현재 시각(nowMin) 기준 남은 빈 틈을 계산한다(순수 함수).
// events는 오늘(ds) 발생하는 일정 배열을 전달한다.
function detectCurrentGap(ds, nowMin, events, tasks){
  const slots=[];
  for(const ev of (events||[])){
    if(ev.allDay || ev.start==null) continue;
    const start=ev.start, end=start+(ev.duration||60);
    slots.push({start,end,title:ev.title||'일정',kind:'event'});
  }
  for(const t of (tasks||[])){
    if(isDone(t) || !t.block || t.block.date!==ds) continue;
    const start=t.block.start, end=start+(t.block.duration||60);
    slots.push({start,end,title:t.title||'타임블록',kind:'block'});
  }
  slots.sort((a,b)=>a.start-b.start || a.end-b.end);
  // 현재 진행 중인 일정/블록 확인
  const active=slots.filter(s=>s.start<=nowMin && s.end>nowMin);
  if(active.length){
    const latest=active.reduce((a,b)=>b.end>a.end?b:a);
    return {state:'busy', currentTitle:latest.title, until:latest.end, remaining:latest.end-nowMin, minutes:null};
  }
  const next=slots.find(s=>s.start>nowMin);
  if(next){
    return {state:'gap', minutes:next.start-nowMin, nextTitle:next.title, nextStart:next.start};
  }
  return {state:'open', minutes:null};
}

// 자동 규칙 매칭(순수): 제목에 규칙의 키워드가 부분 문자열로 들어 있으면 그 규칙의 기본값을 얻는다.
// kw는 쉼표로 여러 개 지정 가능(예: '논문 리뷰, Paper review, PaperReview'). 대소문자 무시(영문 자동).
// 여러 규칙이 걸리면 '매칭된 키워드가 긴(더 구체적인)' 규칙이 필드별로 이긴다. 값이 정해진 필드만 반환(없으면 {}).
// ML 아님 — 사용자가 직접 쓴 결정론적 규칙. DOM·Date·랜덤에 의존하지 않는다.
function matchAutoRule(title, rules){
  if(!Array.isArray(rules)) return {};
  const t=String(title||'').toLowerCase();
  const scored=[];
  for(const r of rules){
    if(!r) continue;
    const kws=String(r.kw||'').split(',').map(s=>s.trim().toLowerCase()).filter(Boolean);
    let best=0;
    for(const k of kws){ if(t.includes(k) && k.length>best) best=k.length; }
    if(best>0) scored.push({r, w:best});
  }
  scored.sort((a,b)=> b.w - a.w); // 매칭된 키워드가 더 긴(구체적) 규칙 우선
  const out={};
  for(const {r} of scored){
    if(out.estimate===undefined && Number.isFinite(r.estimate) && r.estimate>0) out.estimate=r.estimate;
    if(out.priority===undefined && Number.isInteger(r.priority) && r.priority>=1 && r.priority<=4) out.priority=r.priority;
    if(out.weight===undefined && (r.weight==='light'||r.weight==='focus')) out.weight=r.weight;
  }
  return out;
}

// 일정 설명 문자열
const ORD_LABEL={1:'첫째',2:'둘째',3:'셋째',4:'넷째',5:'다섯째','-1':'마지막'};
function describeEvent(ev){
  let s;
  if(ev.freq==='once'){
    const range=ev.endDate&&ev.endDate>ev.startDate?` ~ ${ev.endDate}`:'';
    return ev.allDay ? `${ev.startDate}${range} · 종일`
      : `${ev.startDate}${range} · ${minToHHMM(ev.start)}~${minToHHMM(ev.start+ev.duration)}`;
  }
  if((ev.freq||'weekly')==='weekly'){
    const dl=ev.days.slice().sort((a,b)=>a-b).map(d=>DOW[d]).join('·');
    s=(ev.interval>1?`${ev.interval}주마다 `:'매주 ')+dl;
  } else if(ev.monthMode==='weekday'){
    s=(ev.interval>1?`${ev.interval}개월마다 `:'매월 ')+`${ORD_LABEL[ev.ordinal]||''} ${DOW[ev.weekday]}요일`;
  } else {
    const dom=new Date(ev.startDate+'T00:00:00').getDate();
    s=(ev.interval>1?`${ev.interval}개월마다 `:'매월 ')+`${dom}일`;
  }
  s+=` · ${minToHHMM(ev.start)}~${minToHHMM(ev.start+ev.duration)}`;
  if(ev.endMode==='date'&&ev.endDate) s+=` · ~${ev.endDate}`;
  if(ev.endMode==='count'&&ev.count) s+=` · ${ev.count}회`;
  if(ev.excludeHolidays) s+=' · 공휴일 제외';
  return s;
}
// 완전히 지난 일정인가 (목록에서 숨김 대상 — 달력에는 그대로 남음)
function isPastEvent(ev){
  const t=todayStr();
  if(ev.freq==='once') return (ev.endDate||ev.startDate) < t;
  if(ev.endMode==='date'&&ev.endDate) return ev.endDate < t;
  return false; // 종료 없는/횟수 종료 정기 일정은 진행 중으로 간주
}

// ---- 타임박스 좌표 수학(순수) — 상수는 인자로 받아 IIFE 의존 제거, 단위 테스트 가능 ----
function tbSnap(m, snap){ return Math.round(m / snap) * snap; }
function tbMinToTop(min, calStart, pxPerMin){ return (min - calStart * 60) * pxPerMin; }
function tbClampMin(min, calStart, calEnd, snap){ return Math.max(calStart * 60, Math.min(calEnd * 60 - snap, min)); }
// 그리드 상단 기준 y(px) → 스냅·클램프된 분
function tbYToMin(yPx, calStart, calEnd, snap, pxPerMin, offsetMin){
  return tbClampMin(tbSnap(calStart * 60 + yPx / pxPerMin - (offsetMin || 0), snap), calStart, calEnd, snap);
}

// 주간 다이어리도 타임박스와 같은 일요일을 주의 시작으로 사용한다.
function diaryRange(ws){
  const a=parseDS(ws), b=parseDS(addDaysDS(ws,6));
  const cross=a.getFullYear()!==b.getFullYear();
  const year=cross?`${a.getFullYear()} – ${b.getFullYear()}`:String(a.getFullYear());
  const endMonth=a.getMonth()===b.getMonth()?'':`${b.getMonth()+1}월 `;
  return {year,label:`${a.getMonth()+1}월 ${a.getDate()}일 – ${endMonth}${b.getDate()}일`};
}

function diaryPeriod(mode,ds){
  const d=parseDS(ds), start=startOfWeekDS(ds);
  if(mode==='week') return {...diaryRange(start),key:start,name:'주간',goal:'이번 주',unit:'주'};
  const year=String(d.getFullYear()), month=(d.getMonth()+1)+'월';
  if(mode==='month') return {year,label:month,key:ds.slice(0,7),name:'월간',goal:'이달',unit:'달'};
  return {year,label:`${month} ${d.getDate()}일 ${DOW[d.getDay()]}요일`,key:'day:'+ds,name:'일간',goal:'오늘',unit:'날'};
}

// 31일에서 짧은 달로 넘어갈 때 해당 월의 말일에 멈춘다.
function diaryShift(mode,ds,dir){
  if(mode!=='month') return addDaysDS(ds,dir*(mode==='week'?7:1));
  const first=addMonthsDS(ds.slice(0,8)+'01',dir);
  const last=addDaysDS(addMonthsDS(first,1),-1);
  return first.slice(0,8)+pad(Math.min(+ds.slice(8),+last.slice(8)));
}
function diaryMonthCells(ds){
  const first=ds.slice(0,8)+'01', start=startOfWeekDS(first);
  const count=parseDS(first).getDay()+parseDS(addDaysDS(addMonthsDS(first,1),-1)).getDate();
  return Array.from({length:Math.ceil(count/7)*7},(_,i)=>addDaysDS(start,i));
}

// 같은 날 마감, TOP 3, 타임박스가 겹쳐도 같은 할 일은 한 번만 표시한다.
function diaryAgenda(ds,events,tasks,top3){
  const rows=events.map(ev=>({event:ev,title:ev.title,time:ev.allDay?'종일':minToHHMM(ev.start),minute:ev.allDay?-1:ev.start}));
  const chosen=sortTasks(tasks.filter(t=>t.due===ds || t.block?.date===ds || top3.includes(t.id)));
  for(const t of chosen){
    const time=t.block?.date===ds?minToHHMM(t.block.start):(t.due===ds?t.dueTime:null);
    rows.push({task:t,title:t.title,time:time||'',minute:hhmmToMin(time)??1440});
  }
  return rows.sort((a,b)=>a.minute-b.minute);
}

// 종일 일정과 이른 아침, 야간 일정은 전체 목록에 남긴다. 필기 위치가 달라지지 않도록 시간 축은 고정한다.
function diaryTimeline(ds,rows){
  const start=8*60, end=22*60, blocks=[];
  for(const row of rows){
    const source=row.event || (row.task.block?.date===ds && row.task.block);
    if(!source || source.allDay) continue;
    const from=source.start, to=from+(source.duration||60);
    if(from>=end || to<=start) continue;
    // 짧은 일정도 누를 수 있는 높이를 확보한 후 겹침을 계산한다.
    const top=Math.max(start,Math.min(end-40,from));
    blocks.push({row,start:top,end:Math.max(top+40,Math.min(end,to))});
  }
  const lanes=assignLanes(blocks);
  return {start,end,blocks:blocks.map((b,i)=>({...b,...lanes[i]}))};
}

// 브라우저에서 렌더링한 JPEG 지면을 A4 가로 PDF로 묶는다. 외부 서비스에 내용을 보내지 않는다.
function diaryPdfBytes(pages,width=2896,height=2048){
  const parts=[], offsets=[0];
  let length=0;
  function add(part){
    const bytes=typeof part==='string'?Uint8Array.from(part,c=>c.charCodeAt(0)):part;
    parts.push(bytes); length+=bytes.length;
  }
  function object(id,body,stream){
    offsets[id]=length;
    add(id+' 0 obj\n<< '+body);
    if(stream){
      add(' /Length '+stream.length+' >>\nstream\n');
      add(stream); add('\nendstream');
    }else add(' >>');
    add('\nendobj\n');
  }
  add('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n');
  object(1,'/Type /Catalog /Pages 2 0 R');
  const kids=pages.map((_,i)=>(3+i*3)+' 0 R').join(' ');
  object(2,'/Type /Pages /Count '+pages.length+' /Kids ['+kids+']');
  pages.forEach((bytes,i)=>{
    const id=3+i*3;
    object(id,'/Type /Page /Parent 2 0 R /MediaBox [0 0 842 595] /Resources << /XObject << /Im '+(id+1)+' 0 R >> >> /Contents '+(id+2)+' 0 R');
    object(id+1,'/Type /XObject /Subtype /Image /Width '+width+' /Height '+height+' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode',bytes);
    object(id+2,'','q 842 0 0 595 0 0 cm /Im Do Q');
  });
  const xref=length;
  add('xref\n0 '+offsets.length+'\n0000000000 65535 f \n');
  for(const offset of offsets.slice(1)) add(String(offset).padStart(10,'0')+' 00000 n \n');
  add('trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n');
  const result=new Uint8Array(length);
  let start=0;
  for(const part of parts){ result.set(part,start); start+=part.length; }
  return result;
}

// 필기는 양쪽 지면 각각의 고정 좌표로 보관한다. 회전 후에도 같은 요일에 그린다.
function diaryPoint(rect,x,y,units=10){
  const scale=(n,span,size)=>Math.round(Math.min(size,Math.max(0,n*size/span))*units)/units;
  return [scale(x-rect.left,rect.width,724),scale(y-rect.top,rect.height,912)];
}
function diaryInkOrder(a,b){ return a.at-b.at || a.id.localeCompare(b.id); }
// 올가미의 끝은 시작점에 연결한다. 점 하나짜리 획도 포함하고 경계에 걸친 긴 획은 남겨 둔다.
function diaryLassoIds(items,side,loop){
  if(loop.length<3) return [];
  let left=724,right=0,top=912,bottom=0;
  for(const [x,y] of loop){
    left=Math.min(left,x); right=Math.max(right,x);
    top=Math.min(top,y); bottom=Math.max(bottom,y);
  }
  const cross=([a,b],[c,d],[x,y])=>(c-a)*(y-b)-(d-b)*(x-a);
  if(left===right||top===bottom||loop.every(p=>cross(loop[0],loop[1],p)===0)) return [];
  function inside(p,i,points){
    const [x,y]=p;
    if(x<left||x>right||y<top||y>bottom) return false;
    let odd=false, boundary=false;
    const prev=points[i-1];
    for(let j=0,k=loop.length-1;j<loop.length;k=j++){
      const a=loop[k], b=loop[j], turn=cross(a,b,p);
      // 오목한 경계를 가로질러 두 표본 사이가 바깥으로 나간 경우도 제외한다.
      if(prev && turn*cross(a,b,prev)<0 && cross(prev,p,a)*cross(prev,p,b)<0) return false;
      if(!turn && (x-a[0])*(x-b[0])<=0 && (y-a[1])*(y-b[1])<=0) boundary=true;
      if((a[1]>y)!==(b[1]>y) && (turn>0)===(b[1]>a[1])) odd=!odd;
    }
    return odd||boundary;
  }
  const ids=[];
  for(const item of items) if(item.side===side && item.points?.every(inside)) ids.push(item.id);
  return ids;
}
// 다이어리 필기 위치(724×912 고정 지면 좌표)에서 날짜·시각 후보를 추정한다(순수).
// 경계에 걸친 필기는 ambiguous=true와 후보 배열을 함께 반환해 사용자가 직접 확인·선택하게 한다.
function estimateDiaryInkSlot(mode, ds, side, box){
  const safeBox = box && Number.isFinite(box.left) ? box : {left:0,right:0,top:0,bottom:0};
  const bL=safeBox.left, bR=Math.max(bL+1,safeBox.right), bT=safeBox.top, bB=Math.max(bT+1,safeBox.bottom);
  const y0=912*0.112, daysH=912-y0;
  if(mode==='month'){
    if(side===1){
      return {kind:'task',date:null,dateCandidates:[ds],startMin:null,timeCandidates:[],duration:30,ambiguous:false,goalSection:bB<=912*0.304};
    }
    const gridY0=y0+daysH*0.057, gridH=912-gridY0;
    const x0=724*0.031, x1=724*0.979, cw=(x1-x0)/7;
    const cells=diaryMonthCells(ds), weeks=Math.max(1,cells.length/7), ch=gridH/weeks, ym=ds.slice(0,7);
    const hits=[];
    for(let i=0;i<cells.length;i++){
      if(cells[i].slice(0,7)!==ym) continue;
      const col=i%7, row=Math.floor(i/7);
      const cx0=x0+col*cw, cx1=cx0+cw, cy0=gridY0+row*ch, cy1=cy0+ch;
      const ow=Math.max(0,Math.min(bR,cx1)-Math.max(bL,cx0));
      const oh=Math.max(0,Math.min(bB,cy1)-Math.max(bT,cy0));
      if(ow>0&&oh>0) hits.push({date:cells[i],area:ow*oh});
    }
    hits.sort((a,b)=>b.area-a.area);
    if(!hits.length || bT<gridY0-8){
      return {kind:'event',date:hits[0]?.date||null,dateCandidates:hits.length?hits.slice(0,3).map(h=>h.date):[ds],startMin:null,timeCandidates:[],duration:60,ambiguous:true,goalSection:false};
    }
    const ambiguous=hits.length>=2 && hits[1].area>=hits[0].area*0.28;
    const cands=hits.slice(0,3).map(h=>h.date);
    return {kind:'event',date:hits[0].date,dateCandidates:cands,startMin:null,timeCandidates:[],duration:60,ambiguous,goalSection:false};
  }
  if(mode==='week'){
    const ws=startOfWeekDS(ds), weekDays=Array.from({length:7},(_,i)=>addDaysDS(ws,i));
    if(side===1){
      return {kind:'task',date:null,dateCandidates:weekDays,startMin:null,timeCandidates:[],duration:30,ambiguous:false,goalSection:bB<=912*0.304};
    }
    const rh=daysH/7, hits=[];
    for(let i=0;i<7;i++){
      const ry0=y0+i*rh, ry1=ry0+rh;
      const oh=Math.max(0,Math.min(bB,ry1)-Math.max(bT,ry0));
      if(oh>0) hits.push({date:weekDays[i],oh});
    }
    hits.sort((a,b)=>b.oh-a.oh);
    if(!hits.length || bB<=y0+4){
      return {kind:'event',date:hits[0]?.date||null,dateCandidates:hits.length?hits.slice(0,2).map(h=>h.date):[ds],startMin:null,timeCandidates:[],duration:60,ambiguous:true,goalSection:false};
    }
    const ambiguous=hits.length>=2 && hits[1].oh>=hits[0].oh*0.28;
    return {kind:'event',date:hits[0].date,dateCandidates:hits.slice(0,3).map(h=>h.date),startMin:null,timeCandidates:[],duration:60,ambiguous,goalSection:false};
  }
  // mode === 'day'
  if(side===1){
    return {kind:'task',date:ds,dateCandidates:[ds],startMin:null,timeCandidates:[],duration:30,ambiguous:false,goalSection:bB<=912*0.25};
  }
  const hourH=daysH/14, bH=bB-bT;
  if(bB<=y0+4){
    return {kind:'event',date:ds,dateCandidates:[ds],startMin:null,timeCandidates:[9*60,14*60],duration:60,ambiguous:true,goalSection:false};
  }
  if(bH>hourH*1.35){
    const s0=tbClampMin(tbSnap(480+Math.max(0,bT-y0)/daysH*840,10),8,22,10);
    const e0=Math.min(22*60,Math.max(s0+30,tbSnap(480+Math.min(daysH,bB-y0)/daysH*840,10)));
    return {kind:'event',date:ds,dateCandidates:[ds],startMin:s0,timeCandidates:[s0],duration:e0-s0,ambiguous:false,goalSection:false};
  }
  const hits=[];
  for(let h=8;h<22;h++){
    const ry0=y0+(h-8)*hourH, ry1=ry0+hourH;
    const oh=Math.max(0,Math.min(bB,ry1)-Math.max(bT,ry0));
    if(oh>0) hits.push({hour:h,oh});
  }
  hits.sort((a,b)=>b.oh-a.oh);
  if(!hits.length){
    return {kind:'event',date:ds,dateCandidates:[ds],startMin:null,timeCandidates:[9*60,14*60],duration:60,ambiguous:true,goalSection:false};
  }
  if(hits.length>=2 && hits[1].oh>=hits[0].oh*0.32){
    const lo=Math.min(hits[0].hour,hits[1].hour), hi=Math.max(hits[0].hour,hits[1].hour);
    return {kind:'event',date:ds,dateCandidates:[ds],startMin:hits[0].hour*60,timeCandidates:[lo*60,lo*60+30,hi*60],duration:60,ambiguous:true,goalSection:false};
  }
  const h0=hits[0].hour, ry0=y0+(h0-8)*hourH;
  const lower=bT>=ry0+hourH*0.48;
  const startMin=h0*60+(lower?30:0);
  const timeCandidates=lower?[h0*60+30,h0*60]:[h0*60,h0*60+30];
  return {kind:'event',date:ds,dateCandidates:[ds],startMin,timeCandidates,duration:60,ambiguous:false,goalSection:false};
}

// 손글씨 텍스트에 적힌 시각 표현('오후 3시 연구실 미팅', '15:00~16:30 세미나')에서 제목과 시각 후보를 분리한다(순수).
function parseInkTextHints(raw){
  let text=String(raw||'').trim();
  if(!text) return {title:'',startMin:null,duration:null};
  let startMin=null, duration=null;
  const toHour=(mer,h)=>{
    let n=+h;
    if(!Number.isFinite(n)||n<0||n>24) return null;
    if(mer==='오후'||mer==='저녁'||mer==='밤'){ if(n>=1&&n<=11) n+=12; }
    else if(mer==='낮'){ if(n>=1&&n<=6) n+=12; }
    else if(mer==='오전'||mer==='아침'){ if(n===12) n=0; }
    else if(!mer){ if(n>=1&&n<=6) n+=12; } // 일과 다이어리 관례: '3시 미팅' → 15:00
    return n>=0&&n<24 ? n : null;
  };
  // 1) 15:00~16:30
  text=text.replace(/(^|\s)([01]?\d|2[0-3]):([0-5]\d)\s*(?:~|-|–|부터)\s*([01]?\d|2[0-3]):([0-5]\d)(?=\s|$)/,(m,sp,h1,m1,h2,m2)=>{
    const s=(+h1)*60+(+m1), e=(+h2)*60+(+m2);
    startMin=s; if(e>s) duration=e-s;
    return sp;
  });
  // 2) 오후 3시~4시 반
  if(startMin==null){
    text=text.replace(/(^|\s)(오전|오후|아침|낮|저녁|밤)?\s*(\d{1,2})시(?:\s*(반|([0-5]?\d)분))?\s*(?:~|-|–|부터)\s*(오전|오후|아침|낮|저녁|밤)?\s*(\d{1,2})시(?:\s*(반|([0-5]?\d)분))?(?=\s|$)/,(m,sp,mer1,h1,half1,m1,mer2,h2,half2,m2)=>{
      const hh1=toHour(mer1,h1);
      let hh2=toHour(mer2||mer1,h2);
      if(hh1==null||hh2==null) return m;
      const mm1=half1==='반'?30:(m1?+m1:0), mm2=half2==='반'?30:(m2?+m2:0);
      const s=hh1*60+mm1;
      let e=hh2*60+mm2;
      if(!mer2 && e<=s && +h2>=1 && +h2<=11 && hh2<12) e+=12*60;
      startMin=s; if(e>s) duration=e-s;
      return sp;
    });
  }
  // 3) 단일 HH:MM
  if(startMin==null){
    text=text.replace(/(^|\s)([01]?\d|2[0-3]):([0-5]\d)(?=\s|$)/,(m,sp,h1,m1)=>{
      startMin=(+h1)*60+(+m1);
      return sp;
    });
  }
  // 4) 단일 '오후 3시 (반/30분)' 또는 '3시 미팅' ('3시간'은 뒤가 공백이 아니라 제외됨)
  if(startMin==null){
    text=text.replace(/(^|\s)(오전|오후|아침|낮|저녁|밤)?\s*(\d{1,2})시(?:\s*(반|([0-5]?\d)분))?(?=\s|$)/,(m,sp,mer,h1,half,m1)=>{
      if(!mer && !half && !m1 && !/\S/.test(text.replace(m,' ').trim())) return m;
      const hh=toHour(mer,h1);
      if(hh==null) return m;
      startMin=hh*60+(half==='반'?30:(m1?+m1:0));
      return sp;
    });
  }
  const cleaned=text.replace(/\s+/g,' ').trim();
  return {title:cleaned||String(raw||'').trim(),startMin,duration};
}

// 필기 연결(inkLink)과 실제 일정/할 일의 현재 날짜·시간을 비교해 이동 여부와 표시 라벨을 계산한다(순수).
function inkLinkScheduleState(link, target){
  if(!link||!target) return {moved:false,curDate:null,curStart:null,curDuration:null,curAllDay:true,movedLabel:'',currentSummary:''};
  let curDate=null, curStart=null, curDuration=null, curAllDay=true;
  if(link.targetType==='event'){
    curDate=target.startDate||null;
    curAllDay=!!target.allDay;
    curStart=curAllDay?null:(target.start!=null?target.start:null);
    curDuration=curAllDay?null:(target.duration||60);
  }else{
    curDate=target.block?.date||target.due||null;
    curStart=target.block?target.block.start:hhmmToMin(target.dueTime);
    curDuration=target.block?.duration||target.estimate||null;
    curAllDay=curStart==null;
  }
  const origDate=link.originDate||null;
  const origStart=link.originStart!=null?link.originStart:null;
  const dateMoved=origDate!==null && curDate!==origDate;
  const timeMoved=origStart!==null && curStart!==origStart;
  const timedFromSlot=origStart===null && curStart!==null && typeof link.periodKey==='string' && link.periodKey.startsWith('day:') && link.side===0;
  const moved=dateMoved||timeMoved||timedFromSlot;
  const fmtMD=ds=>{ if(!ds) return ''; const d=parseDS(ds); return `${d.getMonth()+1}/${d.getDate()}`; };
  let movedLabel='';
  if(moved){
    if(dateMoved){
      movedLabel='→ '+(curDate ? fmtMD(curDate)+(curStart!=null?' '+minToHHMM(curStart):'') : '날짜 미정');
    }else if(curStart!=null){
      movedLabel='→ '+minToHHMM(curStart);
    }else{
      movedLabel='→ 종일';
    }
  }
  const sumBits=[];
  if(curDate) sumBits.push(fmtMD(curDate));
  if(curStart!=null) sumBits.push(minToHHMM(curStart)+(curDuration?` (${curDuration}분)`:''));
  else if(link.targetType==='event'&&curAllDay) sumBits.push('종일');
  return {moved,curDate,curStart,curDuration,curAllDay,movedLabel,currentSummary:sumBits.join(' · ')||'날짜 미지정'};
}

function liveInkLinkBox(link, itemsMap){
  if(itemsMap && Array.isArray(link?.strokeIds)){
    const strokes=link.strokeIds.map(id=>itemsMap.get(id)).filter(s=>s&&!s.emoji&&Array.isArray(s.points)&&s.points.length);
    if(strokes.length) return {box:diaryInkBounds(strokes),hasStrokes:true,side:strokes[0].side};
  }
  const b=link?.box;
  const valid=b&&Number.isFinite(b.left)&&Number.isFinite(b.top)&&Number.isFinite(b.right)&&Number.isFinite(b.bottom);
  return {box:valid?b:{left:40,top:120,right:220,bottom:160},hasStrokes:false,side:link?.side||0};
}

// 손글씨 인식(OCR) 전송용 크롭 계산(순수). 사용자가 올가미로 선택한 획만 추려 여백·해상도를 계산한다.
// 스티커·사진·선택하지 않은 다른 필기는 절대 포함하지 않으며, 펜 획이 있으면 형광펜은 제외해 인식 대비를 높인다.
function prepareInkOcrCrop(strokes){
  if(!Array.isArray(strokes)||!strokes.length) return null;
  const nonSticker=strokes.filter(s=>s&&!s.emoji&&Array.isArray(s.points)&&s.points.length);
  if(!nonSticker.length) return null;
  const penOnly=nonSticker.filter(s=>!s.marker);
  const chosen=(penOnly.length?penOnly:nonSticker).slice().sort(diaryInkOrder);
  const box=diaryInkBounds(chosen);
  const margin=16;
  const rawW=Math.max(24,box.right-box.left+margin*2);
  const rawH=Math.max(20,box.bottom-box.top+margin*2);
  const scale=Math.round(Math.min(3,Math.max(1.6,Math.min(960/rawW,320/rawH)))*100)/100;
  return {
    strokes:chosen,
    left:box.left-margin,
    top:box.top-margin,
    width:Math.max(48,Math.round(rawW*scale)),
    height:Math.max(40,Math.round(rawH*scale)),
    scale
  };
}

// 외부 OCR이 반환한 여러 줄 텍스트를 일정·할 일 제목 한 줄로 정리한다(순수).
function normalizeOcrText(raw){
  if(typeof raw!=='string') return '';
  return raw
    .replace(/[\r\n]+/g,' ')
    .replace(/：/g,':')
    .replace(/[～〜]/g,'~')
    .replace(/^\s*[·•▪▫\-*□☑✓]+\s*/,'')
    .replace(/\s+/g,' ')
    .trim();
}

// 선택한 필기 획 좌표를 한글 자모(초성·중성·받침)가 분리되지 않게 줄 단위로 묶는다(순수).
function splitInkStrokeLines(strokes){
  if(!Array.isArray(strokes)||!strokes.length) return [];
  const nonSticker=strokes.filter(s=>s&&!s.emoji&&Array.isArray(s.points)&&s.points.length);
  if(!nonSticker.length) return [];
  const penOnly=nonSticker.filter(s=>!s.marker);
  const chosen=penOnly.length?penOnly:nonSticker;
  const items=chosen.map(s=>{
    let l=Infinity,r=-Infinity,t=Infinity,b=-Infinity;
    for(const [x,y] of s.points){
      if(x<l) l=x; if(x>r) r=x;
      if(y<t) t=y; if(y>b) b=y;
    }
    return {s,l,r,t,b};
  }).sort((a,b)=>a.t-b.t || a.b-b.b);
  let bands=[];
  for(const it of items){
    if(!bands.length){ bands.push({t:it.t,b:it.b,items:[it]}); continue; }
    const prev=bands[bands.length-1];
    const prevH=Math.max(6,prev.b-prev.t), itH=Math.max(4,it.b-it.t), gap=it.t-prev.b;
    const xOverlap=prev.items.some(p=>Math.min(it.r,p.r)-Math.max(it.l,p.l)>=-4);
    if(gap<=0 || gap<=Math.min(prevH,itH)*0.45 || (xOverlap && gap<=prevH*0.38 && (it.b-prev.t)<=prevH*1.65)){
      prev.b=Math.max(prev.b,it.b);
      prev.items.push(it);
    }else{
      bands.push({t:it.t,b:it.b,items:[it]});
    }
  }
  if(bands.length>1){
    const maxH=Math.max(...bands.map(b=>b.b-b.t));
    const merged=[bands[0]];
    for(let i=1;i<bands.length;i++){
      const b=bands[i], prev=merged[merged.length-1];
      const bh=b.b-b.t, ph=prev.b-prev.t, gap=b.t-prev.b;
      if((bh<maxH*0.45||ph<maxH*0.45) && gap<maxH*0.5){
        prev.b=Math.max(prev.b,b.b);
        prev.items.push(...b.items);
      }else merged.push(b);
    }
    bands=merged;
  }
  while(bands.length>6){
    let best=0, minGap=Infinity;
    for(let i=0;i<bands.length-1;i++){
      const g=bands[i+1].t-bands[i].b;
      if(g<minGap){ minGap=g; best=i; }
    }
    bands[best].b=Math.max(bands[best].b,bands[best+1].b);
    bands[best].items.push(...bands[best+1].items);
    bands.splice(best+1,1);
  }
  return bands.map(b=>b.items.map(x=>x.s).sort(diaryInkOrder));
}

// 선택한 필기 획만 상대 좌표([xs, ys])로 정규화해 온라인 벡터 필기 인식 요청 본문을 만든다(순수).
// 지면 날짜·계정 정보·선택 밖 필기·스티커·메모는 일절 포함하지 않는다.
function prepareInkStrokeRequests(strokes, language='ko'){
  const lines=splitInkStrokeLines(strokes);
  if(!lines.length) return null;
  const requests=lines.map(lineStrokes=>{
    const box=diaryInkBounds(lineStrokes);
    const margin=14;
    const rawW=Math.max(16,box.right-box.left), rawH=Math.max(12,box.bottom-box.top);
    const scale=Math.min(6,Math.max(1,96/rawH));
    const areaW=Math.max(64,Math.round((rawW+margin*2)*scale));
    const areaH=Math.max(48,Math.round((rawH+margin*2)*scale));
    const norm=v=>Math.round(v*10)/10;
    const ink=lineStrokes.map(s=>{
      const pts=s.points;
      const xs=[], ys=[];
      for(let i=0;i<pts.length;i++){
        const nx=norm((pts[i][0]-box.left+margin)*scale);
        const ny=norm((pts[i][1]-box.top+margin)*scale);
        if(i>0 && i<pts.length-1){
          const dx=nx-xs[xs.length-1], dy=ny-ys[ys.length-1];
          if(dx*dx+dy*dy<0.36) continue;
        }
        xs.push(nx); ys.push(ny);
      }
      return [xs,ys];
    });
    return {
      writing_guide:{writing_area_width:areaW,writing_area_height:areaH},
      ink,
      language
    };
  });
  return {options:'enable_pre_space',requests};
}

// 온라인 벡터 필기 인식 응답(['SUCCESS', [[id, ['후보1', '후보2', ...]], ...]])에서 대표 문구와 대안 후보를 추출한다(순수).
function parseInkStrokeResponse(payload){
  if(!Array.isArray(payload) || payload[0]!=='SUCCESS' || !Array.isArray(payload[1])) return {text:'',alternatives:[]};
  const lineCands=payload[1]
    .map(entry=>Array.isArray(entry?.[1])?entry[1].map(normalizeOcrText).filter(Boolean):[])
    .filter(cs=>cs.length>0);
  if(!lineCands.length) return {text:'',alternatives:[]};
  const primary=normalizeOcrText(lineCands.map(cs=>cs[0]).join(' '));
  if(!primary) return {text:'',alternatives:[]};
  const compact=s=>s.replace(/\s+/g,'');
  const seen=new Set([compact(primary)]);
  const alternatives=[];
  if(lineCands.length===1){
    for(const c of lineCands[0].slice(1)){
      const k=compact(c);
      if(!k || seen.has(k)) continue;
      seen.add(k);
      alternatives.push(c);
      if(alternatives.length>=2) break;
    }
  }else{
    for(let i=0;i<lineCands.length && alternatives.length<2;i++){
      for(const alt of lineCands[i].slice(1)){
        const combined=normalizeOcrText(lineCands.map((cs,idx)=>idx===i?alt:cs[0]).join(' '));
        const k=compact(combined);
        if(!k || seen.has(k)) continue;
        seen.add(k);
        alternatives.push(combined);
        break;
      }
    }
  }
  return {text:primary,alternatives};
}

// ---------- Google Calendar 정규화·내보내기·충돌 감지(순수) ----------
// Google Calendar API v3 이벤트(singleEvents=true 전개 항목 포함)를 틈의 읽기 전용 일정 형식으로 변환한다.
function normalizeGoogleCalendarEvent(raw, calMeta={}){
  if(!raw || typeof raw.id!=='string' || !raw.id || raw.status==='cancelled') return null;
  const calId=String(calMeta.id||raw.calendarId||'primary');
  const calName=String(calMeta.summary||raw.calendarName||'Google 캘린더');
  const color=validDiaryColor(calMeta.backgroundColor)?calMeta.backgroundColor:'#4f6da3';
  const title=String(raw.summary||'(제목 없음)').trim()||'(제목 없음)';
  let allDay=false, startDate=null, endDate=null, start=null, duration=null;
  if(typeof raw.start?.date==='string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.start.date)){
    allDay=true;
    startDate=raw.start.date;
    // RFC 5545 / Google Calendar의 종일 종료일(end.date)은 배타적(다음 날)이므로 하루를 뺀다.
    const rawEnd=typeof raw.end?.date==='string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.end.date) ? raw.end.date : startDate;
    endDate=rawEnd>startDate ? addDaysDS(rawEnd,-1) : startDate;
  }else if(typeof raw.start?.dateTime==='string'){
    const s=new Date(raw.start.dateTime);
    if(!Number.isFinite(s.getTime())) return null;
    const e=typeof raw.end?.dateTime==='string' ? new Date(raw.end.dateTime) : new Date(s.getTime()+3600000);
    const endValid=Number.isFinite(e.getTime()) && e.getTime()>s.getTime() ? e : new Date(s.getTime()+3600000);
    startDate=todayStr(s);
    const diffMin=Math.max(10,Math.round((endValid.getTime()-s.getTime())/60000));
    const endDS=todayStr(endValid);
    if(endDS>startDate && diffMin>=24*60){
      allDay=true;
      endDate=(endValid.getHours()===0&&endValid.getMinutes()===0)?addDaysDS(endDS,-1):endDS;
    }else{
      allDay=false;
      endDate=startDate;
      start=s.getHours()*60+s.getMinutes();
      duration=Math.max(10,Math.min(24*60-start,diffMin));
    }
  }else{
    return null;
  }
  return {
    id:'gcal:'+calId+':'+raw.id,
    googleEventId:raw.id,
    calendarId:calId,
    calendarName:calName,
    external:'google',
    readOnly:true,
    recurring:!!raw.recurringEventId,
    etag:raw.etag||null,
    remoteUpdated:raw.updated||null,
    title,
    freq:'once',
    allDay,
    startDate,
    endDate,
    start,
    duration,
    color
  };
}

// 틈의 단일 일정(freq==='once')만 Google Calendar v3 이벤트 리소스로 변환한다.
// 할 일·타임박스·정기 반복 일정 및 외부에서 읽어온 일정은 내보내기 대상에서 제외(null)한다.
function toGoogleCalendarResource(ev, timeZone='Asia/Seoul'){
  if(!ev || ev.freq!=='once' || ev.external==='google' || ev.readOnly || !ev.startDate) return null;
  const summary=String(ev.title||'').trim();
  if(!summary) return null;
  const base={
    summary,
    extendedProperties:{private:{teumEventId:String(ev.id||'')}}
  };
  if(ev.allDay || ev.start==null){
    const endIn=ev.endDate&&ev.endDate>=ev.startDate ? ev.endDate : ev.startDate;
    return {...base, start:{date:ev.startDate}, end:{date:addDaysDS(endIn,1)}};
  }
  const dur=Math.max(10,ev.duration||60);
  const sMin=Math.max(0,Math.min(1439,ev.start));
  const totalEnd=sMin+dur;
  const endDate=addDaysDS(ev.startDate,Math.floor(totalEnd/1440));
  const eMin=totalEnd%1440;
  const startDT=`${ev.startDate}T${minToHHMM(sMin)}:00`;
  const endDT=`${endDate}T${minToHHMM(eMin)}:00`;
  return {
    ...base,
    start:{dateTime:startDT,timeZone},
    end:{dateTime:endDT,timeZone}
  };
}

// 로컬 일정과 선택한 구글 캘린더의 읽기 전용 일정을 합치되, 틈이 내보낸 '틈' 전용 캘린더 일정은 중복 표시하지 않는다.
function mergeVisibleEvents(localEvents, gcalCache, selectedIds){
  const locals=Array.isArray(localEvents)?localEvents:[];
  if(!gcalCache || !gcalCache.connected || !Array.isArray(gcalCache.events) || !gcalCache.events.length) return locals;
  const sel=Array.isArray(selectedIds) ? new Set(selectedIds) : null;
  const teumCalId=gcalCache.teumCalendarId||'';
  const exportedIds=new Set();
  for(const ev of locals){
    if(ev?.googleSync?.eventId) exportedIds.add(ev.googleSync.eventId);
  }
  const ext=[];
  for(const gEv of gcalCache.events){
    if(!gEv || !gEv.calendarId) continue;
    if(teumCalId && gEv.calendarId===teumCalId) continue;
    if(gEv.googleEventId && exportedIds.has(gEv.googleEventId)) continue;
    if(sel && !sel.has(gEv.calendarId)) continue;
    ext.push(gEv);
  }
  return locals.concat(ext);
}

// 구글로 내보낸 일정의 원격 수정·삭제 충돌 여부를 etag/updated 버전으로 판별한다(순수).
function detectGoogleEventConflict(localSync, remoteItem){
  if(!localSync || (!localSync.etag && !localSync.remoteUpdated)) return {conflict:false,reason:null};
  if(!remoteItem || remoteItem.status==='cancelled') return {conflict:true,reason:'deleted_remotely'};
  if(localSync.etag && remoteItem.etag && localSync.etag!==remoteItem.etag) return {conflict:true,reason:'etag_mismatch'};
  if(!localSync.etag && localSync.remoteUpdated && remoteItem.updated && localSync.remoteUpdated!==remoteItem.updated){
    return {conflict:true,reason:'updated_mismatch'};
  }
  return {conflict:false,reason:null};
}

function diaryInkBounds(strokes){
  let left=724,right=0,top=912,bottom=0;
  for(const {points,width} of strokes){
    const r=width/2;
    for(const [x,y] of points){
      left=Math.min(left,x-r); right=Math.max(right,x+r);
      top=Math.min(top,y-r); bottom=Math.max(bottom,y+r);
    }
  }
  return {left:Math.max(0,left),right:Math.min(724,right),top:Math.max(0,top),bottom:Math.min(912,bottom)};
}
// 한 묶음에 같은 이동량을 적용해 가장자리에서도 글자 간격을 보존한다.
function diaryLassoMove(box,start,point,sx=1,sy=1){
  const shift=(i,min,max,size,scale)=>Math.max(-min*scale,Math.min(size-max*scale,point[i]-start[i]*scale));
  return {sx,sy,dx:shift(0,box.left,box.right,724,sx),dy:shift(1,box.top,box.bottom,912,sy)};
}
// 좁은 지면에 다 들어가지 않는 경우에만 같은 비율로 줄인다.
function diaryPasteMove({box,width,height},target,point){
  const {left,top,right,bottom}=box, sx=width/target.width, sy=height/target.height;
  const fit=Math.min(1,724/((right-left)*sx),912/((bottom-top)*sy));
  return diaryLassoMove(box,[(left+right)/2,(top+bottom)/2],point,sx*fit,sy*fit);
}
function diaryMovedPoints(points,{sx,sy,dx,dy}){
  return points.map(([x,y])=>[Math.round((x*sx+dx)*100)/100,Math.round((y*sy+dy)*100)/100]);
}
// 두 손가락 사이의 선분이 점선 상자(여유 12px)에 닿으면 작은 글씨도 바로 조절한다.
function touchesDiaryLasso(box,rect,a,b,pad=12){
  if(!rect?.width||!rect?.height) return false;
  const sx=rect.width/724, sy=rect.height/912;
  const bounds=[
    [a[0],b[0],rect.left+(box.left-6)*sx-pad,rect.left+(box.right+6)*sx+pad],
    [a[1],b[1],rect.top+(box.top-6)*sy-pad,rect.top+(box.bottom+6)*sy+pad]
  ];
  let t0=0, t1=1;
  for(const [u,v,min,max] of bounds){
    const d=v-u;
    if(!d){ if(u<min||u>max) return false; continue; }
    let lo=(min-u)/d, hi=(max-u)/d;
    if(lo>hi) [lo,hi]=[hi,lo];
    t0=Math.max(t0,lo); t1=Math.min(t1,hi);
    if(t0>t1) return false;
  }
  return true;
}
// 화면 좌표에서 등방성 확대·회전을 계산해 비대칭 지면에서도 글씨가 찌그러지지 않게 한다.
function pinchDiaryLasso(strokes,rect,start,pair){
  const sx=rect.width/724, sy=rect.height/912;
  const turn=pair.angle-start.angle, cos=Math.cos(turn), sin=Math.sin(turn);
  const px=(start.x-rect.left)/sx, py=(start.y-rect.top)/sy;
  let uMin=Infinity, uMax=-Infinity, vMin=Infinity, vMax=-Infinity;
  for(const {points} of strokes) for(const [x,y] of points){
    const dx=x-px, dy=y-py;
    const u=dx*cos-dy*sin*sy/sx, v=dx*sin*sx/sy+dy*cos;
    if(u<uMin) uMin=u; if(u>uMax) uMax=u;
    if(v<vMin) vMin=v; if(v>vMax) vMax=v;
  }
  const box=diaryInkBounds(strokes);
  const origSpan=Math.max(box.right-box.left,box.bottom-box.top,1);
  const fit=Math.min(uMax>uMin?724/(uMax-uMin):Infinity,vMax>vMin?912/(vMax-vMin):Infinity);
  const maxScale=Math.min(4,fit);
  const minScale=Math.min(maxScale,Math.max(.2,Math.min(.5,12/origSpan)));
  const scale=Math.min(maxScale,Math.max(minScale,pair.distance/start.distance));
  // 상한과 하한에서도 중심에 가까운 손가락을 따라가도록 남는 간격을 보정한다.
  const cx=rect.left+(box.left+box.right)/2*sx, cy=rect.top+(box.top+box.bottom)/2*sy;
  const along=((cx-start.x)*Math.cos(start.angle)+(cy-start.y)*Math.sin(start.angle))/start.distance;
  const extra=(pair.distance-start.distance*scale)*Math.min(.5,Math.max(-.5,along));
  const rawQx=(pair.x+extra*Math.cos(pair.angle)-rect.left)/sx;
  const rawQy=(pair.y+extra*Math.sin(pair.angle)-rect.top)/sy;
  const qx=Math.max(-scale*uMin,Math.min(724-scale*uMax,rawQx));
  const qy=Math.max(-scale*vMin,Math.min(912-scale*vMax,rawQy));
  const a=scale*cos, b=scale*sin*sx/sy, c=-scale*sin*sy/sx, d=scale*cos;
  return {a,b,c,d,e:qx-(a*px+c*py),f:qy-(b*px+d*py),scale};
}
function diaryTransformedStroke(stroke,{a,b,c,d,e,f,scale}){
  const clamp=(v,max)=>Math.min(max,Math.max(0,Math.round(v*100)/100))||0;
  return {
    ...stroke,
    width:Math.round(Math.min(32,Math.max(1,stroke.width*scale))*100)/100,
    points:stroke.points.map(([x,y])=>[clamp(a*x+c*y+e,724),clamp(b*x+d*y+f,912)])
  };
}
// 손끝을 눌러 둥글게 넓어진 접촉은 허용하되 손날처럼 길거나 매우 큰 접촉은 거른다.
function diaryPalm({width=0,height=0}){
  const long=Math.max(width,height);
  return long>=64 || (long>=40 && long>2*Math.min(width,height));
}
// 좌우 지면의 가로세로 비율이 달라도 손가락 사이의 거리와 각도는 화면 좌표로 계산한다.
function diaryFingerPair([x1,y1],[x2,y2]){
  return {x:(x1+x2)/2,y:(y1+y2)/2,distance:Math.max(1,Math.hypot(x2-x1,y2-y1)),angle:Math.atan2(y2-y1,x2-x1)};
}
function pinchDiarySticker(item,rect,start,pair){
  // 처음 잡은 지점을 기준으로 변환해 한 손가락을 고정하고 돌려도 스티커가 밀리지 않게 한다.
  const size=Math.min(item.image?240:150,Math.max(28,Math.round(item.size*pair.distance/start.distance)));
  const turn=pair.angle-start.angle, scale=size/item.size;
  const c=Math.cos(turn)*scale, s=Math.sin(turn)*scale;
  const dx=rect.left+item.x*rect.width/724-start.x, dy=rect.top+item.y*rect.height/912-start.y;
  // 상한과 하한에서도 중심에 가까운 손가락을 따라가도록 남는 간격을 나눠 보정한다.
  const along=(dx*Math.cos(start.angle)+dy*Math.sin(start.angle))/start.distance;
  const extra=(pair.distance-start.distance*scale)*Math.min(.5,Math.max(-.5,along));
  const [x,y]=diaryPoint(rect,pair.x+dx*c-dy*s+extra*Math.cos(pair.angle),pair.y+dx*s+dy*c+extra*Math.sin(pair.angle));
  return {...item,x:Math.min(708,Math.max(16,x)),y:Math.min(896,Math.max(16,y)),
    size,angle:(Math.round(item.angle+turn*180/Math.PI)+360)%360};
}
function diaryPath(points,linear=false){
  let path='M'+points[0];
  if(points.length===1) return path+'l.01 0';
  if(linear) return 'M'+points.join('L');
  for(let i=1;i<points.length-1;i++){
    const [x,y]=points[i], [nx,ny]=points[i+1];
    path+='Q'+x+' '+y+' '+(x+nx)/2+' '+(y+ny)/2;
  }
  return path+'L'+points[points.length-1];
}

// 형광펜은 완만한 구간만 약하게 정리한다.
function diarySmoothPoint(a,b,c){
  const dx=b[0]-a[0], dy=b[1]-a[1], ex=c[0]-b[0], ey=c[1]-b[1];
  const u=Math.hypot(dx,dy), v=Math.hypot(ex,ey);
  if(!u||!v||dx*ex+dy*ey<=u*v*.5) return b;
  const k=Math.min(.2,.35/Math.min(u,v))/(u+v);
  return [Math.round((b[0]+(ex*u-dx*v)*k)*10)/10,Math.round((b[1]+(ey*u-dy*v)*k)*10)/10];
}
function diaryPressureRadius(width,p){
  return width*(.55+.9*p)/2;
}

// 연속으로 되꺾인 선을 한 외곽선으로 감싸면 안팎이 뒤집히며 중간이 빈다.
function diarySharpTurn(a,b,c,sx=1,sy=1){
  const dx=(b[0]-a[0])*sx,dy=(b[1]-a[1])*sy,ex=(c[0]-b[0])*sx,ey=(c[1]-b[1])*sy;
  const dot=dx*ex+dy*ey;
  return dot<=0||4*dot*dot<=(dx*dx+dy*dy)*(ex*ex+ey*ey);
}
// 새 획은 양쪽 표본이 들어온 지점만 보정한다. 펜 끝을 늦추거나 이미 저장한 선을 다시 보정하지 않는다.
function diaryPenBend(a,b,c,previous,sx,sy){
  const u=Math.hypot((b[0]-a[0])*sx,(b[1]-a[1])*sy), v=Math.hypot((c[0]-b[0])*sx,(c[1]-b[1])*sy);
  if(!u||!v) return;
  // 한두 픽셀의 지그재그는 더 긴 구간의 방향으로 판별해 작은 ㄱ, ㅁ의 모서리를 지킨다.
  if(diarySharpTurn(a,b,c,sx,sy) && (Math.max(u,v)>2 || !previous || diarySharpTurn(previous,b,c,sx,sy))) return;
  const dx=((a[0]-b[0])*v+(c[0]-b[0])*u)/(u+v);
  const dy=((a[1]-b[1])*v+(c[1]-b[1])*u)/(u+v);
  const bend=Math.hypot(dx*sx,dy*sy);
  if(bend<.02) return;
  // 촘촘한 표본은 거리 가중 평균으로 떨림을 줄이고, 성긴 곡선은 양옆에 접선을 남긴다.
  const curve=Math.min(u,v)>2 && bend>.5;
  const k=Math.min(curve ? .2 : .5,.55/bend);
  const mid=[Math.round((b[0]+dx*k)*100)/100,Math.round((b[1]+dy*k)*100)/100];
  return {mid,inset:curve?2*k:0};
}
// 이전 버전의 perfect-freehand 획은 저장 당시의 외곽선으로 그린다.
function diaryFilledInk(item){
  return !!item.pressures||item.engine==='perfect-freehand';
}
function diaryFreehandPath({points,pressures,width}){
  // 짧은 선분도 외곽선 계산에서 빠지지 않도록 좌표와 펜 굵기를 같은 배율로 변환한다.
  const scale=32;
  const input=points.map(([x,y],i)=>[x*scale,y*scale,pressures?.[i]??.5]);
  const opts={size:width*scale,thinning:pressures ? .45 : 0,smoothing:.32,simulatePressure:false,last:true};
  const n=v=>Math.round(v*100/scale)/100;
  let path='',start=0;
  for(let i=1;i<input.length;i++){
    if(i<input.length-1&&!diarySharpTurn(points[i-1],points[i],points[i+1])) continue;
    const section=input.slice(start,i+1);
    // 두 점일 때 라이브러리가 중간 표본을 만들며 필압을 버리는 것을 방지한다.
    if(section.length===2) section.splice(1,0,section[0].map((v,k)=>(v+section[1][k])/2));
    const line=PerfectFreehand.getStrokePoints(section,{size:0,streamline:0,last:true});
    const outline=PerfectFreehand.getStrokeOutlinePoints(line,opts);
    path+='M'+outline.map(([x,y])=>n(x)+','+n(y)).join('L')+'Z';
    start=i;
  }
  return path;
}
function diaryPenSample(last){
  if(!last||last.points.length<2){
    const points=[[10,29],[17,24],[23,17],[28,10],[30,9],[30,15],[23,28],[24,31],[30,30],
      [40,22],[47,13],[51,8],[52,11],[49,20],[45,25],[48,26],[56,20],[62,19],[65,22],
      [64,28],[66,30],[72,26],[80,18],[84,21],[87,27],[94,26],[103,20],[110,19]];
    last={points,pressures:points.map((p,i)=>.52+.38*Math.sin(i*.66))};
  }
  let l=Infinity,t=Infinity,r=-Infinity,b=-Infinity;
  for(const [x,y] of last.points){
    l=Math.min(l,x); r=Math.max(r,x); t=Math.min(t,y); b=Math.max(b,y);
  }
  const k=Math.min(100/(r-l),26/(b-t),12);
  const fit=([x,y])=>[60+(x-(l+r)/2)*k,21+(y-(t+b)/2)*k];
  return {points:last.points.map(fit),pressures:last.pressures};
}

// 두 표본 사이를 양 끝이 둥근 면으로 연결한다. 되꺾이는 구간도 겹쳐 채우므로 틈이 생기지 않는다.
function diaryInkPath(item){
  const {points,pressures,width}=item;
  if(item.engine==='perfect-freehand'){
    if(points.length>1) return diaryFreehandPath(item);
    // 한 번 찍은 점은 정확히 펜촉 위치에 그린다.
    const [x,y]=points[0], r=diaryPressureRadius(width,pressures?.[0]??.5);
    return `M${x-r},${y}a${r},${r} 0 1 0 ${2*r},0a${r},${r} 0 1 0 ${-2*r},0Z`;
  }
  if(!pressures) return diaryPath(points,item.linear);
  const n=x=>Math.round(x*1000)/1000;
  let path='', [x,y]=points[0], r=n(diaryPressureRadius(width,pressures[0]));
  for(let i=1;i<points.length;i++){
    const [a,b]=points[i], s=n(diaryPressureRadius(width,pressures[i]));
    const d=Math.hypot(a-x,b-y);
    if(!d) continue;
    const u=(b-y)/d, v=(x-a)/d;
    path+='M'+n(x+u*r)+','+n(y+v*r)+'L'+n(a+u*s)+','+n(b+v*s)+
      'A'+s+','+s+' 0 0 1 '+n(a-u*s)+','+n(b-v*s)+'L'+n(x-u*r)+','+n(y-v*r)+
      'A'+r+','+r+' 0 0 1 '+n(x+u*r)+','+n(y+v*r)+'Z';
    x=a; y=b; r=s;
  }
  return path||`M${x-r},${y}a${r},${r} 0 1 0 ${2*r},0a${r},${r} 0 1 0 ${-2*r},0Z`;
}

// 지울 때만 좌표에 필압을 붙여 교점에서도 굵기를 보간한다. 저장 좌표는 기존 [x,y] 규격을 유지한다.
function diaryFragment(item,line){
  if(!item.pressures) return {...item,linear:true,points:line};
  return {...item,linear:true,points:line.map(([x,y])=>[x,y]),pressures:line.map(p=>p[2])};
}

// SVG의 Q 곡선을 화면 오차 0.5px 이내의 선분으로 바꾼다. 잘린 조각은 다시 평활화하지 않는다.
function diaryStrokeLine(item,sx,sy){
  const p=item.points;
  if(item.pressures) return p.map(([x,y],i)=>[x,y,item.pressures[i]]);
  if(item.linear||p.length<3) return p;
  const line=[p[0]];
  for(let i=1;i<p.length-1;i++){
    const [x,y]=p[i], a=line[line.length-1], b=[(x+p[i+1][0])/2,(y+p[i+1][1])/2];
    const bend=Math.hypot((a[0]-2*x+b[0])*sx,(a[1]-2*y+b[1])*sy);
    const n=Math.ceil(Math.sqrt(bend/2));
    for(let j=1;j<n;j++){
      const t=j/n,u=1-t;
      line.push([Math.min(724,u*u*a[0]+2*t*u*x+t*t*b[0]),Math.min(912,u*u*a[1]+2*t*u*y+t*t*b[1])]);
    }
    line.push(b);
  }
  line.push(p[p.length-1]);
  return line;
}
// 선분과 원의 교점을 구한다. 두 샘플이 모두 원 밖에 있어도 가운데만 잘라낼 수 있다.
// 반환값 null은 변경 없음, 빈 배열은 전부 지워졌다는 뜻이다.
function cutDiaryLine(points,cx,cy,sx,sy,r,pressureWidth=0){
  const parts=[];
  const radius=p=>pressureWidth?r+diaryPressureRadius(pressureWidth,p[2]):r;
  let line=[], changed=false;
  // 같은 경계를 다시 지나도 부동소수점 오차로 점 하나가 남지 않게 한다.
  const end=()=>{ if(line.length>1) parts.push(line); line=[]; };
  let a=points[0], x=a[0]*sx-cx, y=a[1]*sy-cy;
  let ra=radius(a);
  if(x*x+y*y>=ra*ra-1e-6*ra) line.push(a); else changed=true;
  for(let i=1;i<points.length;i++){
    const b=points[i], dx=(b[0]-a[0])*sx, dy=(b[1]-a[1])*sy;
    // 필압에 따라 달라지는 반지름까지 선형 보간해 가는 쪽과 굵은 쪽의 절단 위치를 맞춘다.
    const rb=radius(b), dr=rb-ra;
    const len=dx*dx+dy*dy-dr*dr, dot=x*dx+y*dy-ra*dr, dist=x*x+y*y-ra*ra;
    const disc=dot*dot-len*dist;
    if(disc>0){
      const root=Math.sqrt(disc);
      let lo=0,hi=1;
      if(len>0){lo=(-dot-root)/len; hi=(-dot+root)/len;}
      // 두 표본의 간격보다 굵기 변화가 크면 한 원이 다른 원을 포함해 교점은 하나 이하다.
      else if(dist>=0){
        if(dist+2*dot+len>=0) lo=1;
        else lo=dist/(root-dot);
      }else if(dist+2*dot+len>=0) hi=-dist/(root+dot);
      if(hi>1e-8 && lo<1-1e-8){
        const at=t=>a.map((v,k)=>Math.round((v+t*(b[k]-v))*1e10)/1e10);
        if(lo>1e-8) line.push(at(lo));
        end(); changed=true;
        if(hi<1-1e-8) line.push(at(hi));
      }
    }
    a=b; ra=rb; x=b[0]*sx-cx; y=b[1]*sy-cy;
    if(x*x+y*y>=ra*ra-1e-6*ra) line.push(b); else changed=true;
  }
  end();
  return changed?parts:null;
}

function validDiaryKey(key){
  if(typeof key!=='string' || !/^(?:\d{4}-\d{2}|(?:day:)?\d{4}-\d{2}-\d{2})$/.test(key)) return false;
  const ds=key.length===7?key+'-01':key.slice(-10);
  return todayStr(parseDS(ds))===ds && (key.length!==10 || startOfWeekDS(ds)===ds);
}
function validDiaryColor(color){
  return typeof color==='string' && /^#[a-f\d]{6}$/i.test(color);
}
// 직접 만든 스티커는 작은 PNG만 저장한다. 백업이나 서버에서 받은 임의의 URL은 열지 않는다.
function diaryPhotoSize(src){
  if(typeof src!=='string'||src.length>131072||!/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]+=*$/.test(src)) return null;
  try{
    const png=atob(src.slice(22));
    const int=i=>((png.charCodeAt(i)*256+png.charCodeAt(i+1))*256+png.charCodeAt(i+2))*256+png.charCodeAt(i+3);
    if(png.length<57||int(8)!==13||png.slice(12,16)!=='IHDR'||png.slice(-8,-4)!=='IEND') return null;
    const w=int(16),h=int(20);
    if(w>0&&h>0&&Math.max(w,h)<=320) return [w,h];
  }catch(_){}
  return null;
}
// 회전한 사진의 외접 사각형 안에는 사진 바깥의 여백도 들어간다.
function touchesDiarySticker(dx,dy,width,height,angle,radius){
  const theta=angle*Math.PI/180, c=Math.cos(theta),s=Math.sin(theta);
  const x=Math.abs(dx*c+dy*s)-width/2, y=Math.abs(dy*c-dx*s)-height/2;
  return Math.hypot(Math.max(0,x),Math.max(0,y))<=radius;
}
// 필기 파일과 서버에서 SVG에 필요한 값만 복원한다. 계정 정보나 임의 경로는 허용하지 않는다.
function diaryBackupRows(data,stickers){
  if(data?.format!=='teum.diary.ink.v1' || !Array.isArray(data.rows)) return null;
  const rows=[], ids=new Set();
  const range=(n,min,max)=>Number.isFinite(n)&&n>=min&&n<=max;
  const point=(x,y)=>range(x,0,724)&&range(y,0,912);
  for(const row of data.rows){
    const key=row?.key, item=row?.value;
    if(!validDiaryKey(key)) return null;
    if(typeof item?.id!=='string' || !/^[a-z0-9]{1,32}$/.test(item.id) || ids.has(key+':'+item.id)) return null;
    if(![0,1].includes(item.side) || !Number.isSafeInteger(item.at)) return null;
    ids.add(key+':'+item.id);
    const {id,side,at}=item, value={id,side,at};
    if(item.emoji){
      const {emoji,x,y,size,angle}=item;
      const photo=emoji==='photo';
      if(!point(x,y)||!range(size,28,photo?240:150)||!range(angle,0,360)) return null;
      if(photo){
        if(!diaryPhotoSize(item.image)) return null;
        value.image=item.image;
      }else if(!stickers.includes(emoji)) return null;
      Object.assign(value,{emoji,x,y,size,angle});
    }else{
      const {color,width,marker,points}=item;
      if(!validDiaryColor(color)||!range(width,1,32)||typeof marker!=='boolean') return null;
      if(!Array.isArray(points)||!points.length) return null;
      let clean=points;
      for(let i=0;i<points.length;i++){
        const p=points[i];
        if(!Array.isArray(p)||p.length!==2) return null;
        if(point(p[0],p[1])) continue;
        // 곡선 보간으로 지면 경계를 극소량 벗어난 기존 조각만 보정한다.
        if(!range(p[0],-1e-9,724+1e-9)||!range(p[1],-1e-9,912+1e-9)) return null;
        if(clean===points) clean=points.slice();
        clean[i]=[Math.max(0,Math.min(724,p[0])),Math.max(0,Math.min(912,p[1]))];
      }
      Object.assign(value,{color,width,marker,points:clean});
      if(item.linear===true) value.linear=true;
      if(item.engine==='perfect-freehand'&&value.linear&&!marker) value.engine=item.engine;
      if(item.pressures!==undefined){
        const ps=item.pressures;
        if(marker||!value.linear||!Array.isArray(ps)||ps.length!==points.length||!ps.every(p=>range(p,0,1))) return null;
        value.pressures=ps;
      }
    }
    rows.push({key,value});
  }
  return rows;
}

// v98의 at은 그린 순서다. 이동, 삭제, 실행 취소는 별도 시각으로 비교한다.
function inkVersion(item){ return item?.updatedAt ?? item?.at ?? 0; }
function compareInk(a,b){
  if(a===b) return 0;
  if(!a || !b) return a?1:-1;
  if(inkVersion(a)!==inkVersion(b)) return inkVersion(a)-inkVersion(b);
  if(!!a.deleted!==!!b.deleted) return a.deleted?1:-1;
  // 획 좌표는 숫자 배열뿐이다. 객체 키만 정렬해 JSONB의 키 순서를 무시한다.
  const left=JSON.stringify(a,Object.keys(a).sort()), right=JSON.stringify(b,Object.keys(b).sort());
  return left===right?0:left>right?1:-1;
}
function mergeDiaryInk(local,remote){
  const items=new Map(remote.map(item=>[item.id,item]));
  let changed=false;
  for(const item of local){
    if(compareInk(item,items.get(item.id))>0){ items.set(item.id,item); changed=true; }
  }
  return {items:[...items.values()],changed};
}
function readDiaryInk(key,data,stickers){
  if(!validDiaryKey(key)||data?.format!=='teum.diary.page.v1'||!Array.isArray(data.items)) return null;
  const rows=[], ids=new Set(), items=[];
  for(const item of data.items){
    if(typeof item?.id!=='string'||!/^[a-z0-9]{1,32}$/.test(item.id)||ids.has(item.id)) return null;
    ids.add(item.id);
    const {id,updatedAt}=item;
    if(updatedAt!==undefined && (!Number.isSafeInteger(updatedAt)||updatedAt<0||updatedAt>8640000000000000)) return null;
    if(item.deleted===true && updatedAt!==undefined) items.push({id,updatedAt,deleted:true});
    else if(item.deleted===undefined) rows.push({key,value:item});
    else return null;
  }
  const clean=diaryBackupRows({format:'teum.diary.ink.v1',rows},stickers);
  if(!clean) return null;
  for(const [i,{value}] of clean.entries()){
    if(rows[i].value.updatedAt!==undefined) value.updatedAt=rows[i].value.updatedAt;
    items.push(value);
  }
  return items;
}

// JSONB는 객체의 키 순서를 바꾼다. 항목 병합 순서와 키 순서만 달라진 경우에는 다시 올리지 않는다.
// TOP 3, 체크리스트, 집중 순서처럼 위치가 의미를 가지는 배열은 정렬하지 않는다.
function stateSignature(state){
  const data={...state};
  delete data.updatedAt;
  for(const key of ['tasks','projects','events','sessions','memos','folders','weeklyGoals','monthlyGoals','diaryNotes','diaryAnchors']){
    if(Array.isArray(data[key])) data[key]=data[key].slice().sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
  }
  if(data.holidays) data.holidays=data.holidays.slice().sort();
  return stableJson(data);
}
function stableJson(data){
  return JSON.stringify(data,(_,value)=>{
    if(!value || typeof value!=='object' || Array.isArray(value)) return value;
    const sorted=Object.create(null);
    for(const key of Object.keys(value).sort()) sorted[key]=value[key];
    return sorted;
  });
}

// 동기화 병합(순수): 로컬+원격을 항목 단위로 합쳐 기기 간 데이터 손실 방지.
//  - tasks: id별 updatedAt 최신 우선
//  - sessions: id 합집합(추가형 로그)
//  - projects/events/다이어리 목표와 메모: id별 updatedAt 최신 우선
//  - deletions(tombstone {id:ts}): 합집합(최신 시각). 항목의 updatedAt보다 삭제가 최신이면 제외
//  - settings/weekNotes: 키별 병합, top3는 날짜별 수정 시각 우선, holidays는 합집합
function mergeStates(local, remote){
  const L=local||{}, R=remote||{};
  const newer = (R.updatedAt||0) >= (L.updatedAt||0) ? R : L;
  const older = newer===R ? L : R;
  const tomb={};
  for(const m of [L.deletions||{}, R.deletions||{}]) for(const id in m) tomb[id]=Math.max(tomb[id]||0, m[id]||0);
  const alive=(id,upd)=> !(tomb[id] && tomb[id] >= (upd||0));
  // 수정 시각이 밀리초까지 같아도 두 기기가 서로 다른 값을 계속 올리지 않도록 같은 순서로 비교한다.
  const byId=key=>{
    const entries=new Map();
    for(const items of [L[key]||[],R[key]||[]]) for(const item of items){
      const prev=entries.get(item.id);
      const diff=(item.updatedAt||0)-(prev?.updatedAt||0);
      if(!prev || diff>0 || (diff===0 && stableJson(item)>stableJson(prev))) entries.set(item.id,item);
    }
    return [...entries.values()].filter(item=>alive(item.id,item.updatedAt));
  };
  const tasks=byId('tasks'), memos=byId('memos'), folders=byId('folders');
  // sessions (합집합)
  const sById={}; (L.sessions||[]).forEach(s=>sById[s.id]=s); (R.sessions||[]).forEach(s=>sById[s.id]=s);
  const sessions=Object.values(sById).filter(s=> !tomb[s.id]);
  // settings/top3/weekNotes는 키별 얕은 병합(양쪽 변경 보존, 충돌 시 newer 우선),
  // holidays는 합집합 — 기존엔 'newer 통째로'라 한쪽 변경이 유실되던 비대칭 버그 수정.
  const mergeMap=(key)=>Object.assign({}, older[key]||{}, newer[key]||{});
  // 다른 날의 메모 편집이 TOP 3 해제를 되돌리지 않도록 날짜별 최종 변경 시각을 우선한다.
  const top3=mergeMap('top3'), top3UpdatedAt=mergeMap('top3UpdatedAt');
  for(const ds of Object.keys(top3)){
    const a=older.top3UpdatedAt?.[ds]||0, b=newer.top3UpdatedAt?.[ds]||0;
    if(older.top3?.[ds] && (a>b || (a && a===b && stableJson(older.top3[ds])>stableJson(newer.top3?.[ds])))){
      top3[ds]=older.top3[ds];
      top3UpdatedAt[ds]=a;
    }
  }
  const settings=mergeMap('settings');
  // [프로파일 durability] 유효한 집중 순서(focusOrder)는 null/무효에 덮이지 않는다.
  // 미설정 기기(focusOrder=null)가 더 최신이라는 이유로 설정 기기의 프로파일을 초기화하던 문제 방지.
  // 양쪽 다 유효하면 위 mergeMap의 newer 우선(정상 충돌 해소) 유지. 둘 다 null이면 null(추천 불변).
  const lfo=(L.settings||{}).focusOrder, rfo=(R.settings||{}).focusOrder;
  if(isValidFocusOrder(lfo)&&!isValidFocusOrder(rfo)) settings.focusOrder=lfo;
  else if(isValidFocusOrder(rfo)&&!isValidFocusOrder(lfo)) settings.focusOrder=rfo;
  // [규칙 durability] 비어있음/없음이 규칙 목록을 덮지 않게 — 규칙 미사용 기기가 설정 기기를 초기화하는 것 방지.
  const lar=(L.settings||{}).autoRules, rar=(R.settings||{}).autoRules;
  const okL=Array.isArray(lar)&&lar.length>0, okR=Array.isArray(rar)&&rar.length>0;
  if(okL&&!okR) settings.autoRules=lar;
  else if(okR&&!okL) settings.autoRules=rar;
  // [글꼴 durability] 미지원 구버전 기기(contentFont 미정의/무효)가 설정 기기의 기본 글꼴을 초기화하지 않게 보호.
  // 양쪽 다 유효값('pretendard'|'neat'|'soft')이면 위 mergeMap의 newer 우선 해소를 그대로 따른다.
  const lcf=(L.settings||{}).contentFont, rcf=(R.settings||{}).contentFont;
  if(isValidContentFont(lcf)&&!isValidContentFont(rcf)) settings.contentFont=lcf;
  else if(isValidContentFont(rcf)&&!isValidContentFont(lcf)) settings.contentFont=rcf;
  else settings.contentFont=normalizeDefaultFont(settings.contentFont);
  // [구글 캘린더 선택 durability] 미설정(null/undefined) 구버전 기기가 선택한 캘린더 목록을 덮지 않게 보호.
  const lgc=(L.settings||{}).gcalSelectedIds, rgc=(R.settings||{}).gcalSelectedIds;
  const okGcL=Array.isArray(lgc), okGcR=Array.isArray(rgc);
  if(okGcL&&!okGcR) settings.gcalSelectedIds=lgc;
  else if(okGcR&&!okGcL) settings.gcalSelectedIds=rgc;
  return {
    tasks, sessions, memos, folders,
    projects: byId('projects'),
    events: byId('events'),
    settings,
    top3, top3UpdatedAt,
    weekNotes: mergeMap('weekNotes'),
    weeklyGoals: byId('weeklyGoals'),
    monthlyGoals: byId('monthlyGoals'),
    diaryNotes: byId('diaryNotes'),
    diaryAnchors: byId('diaryAnchors'),
    holidays: [...new Set([...(L.holidays||[]), ...(R.holidays||[])])],
    deletions: tomb,
    updatedAt: Math.max(L.updatedAt||0, R.updatedAt||0)
  };
}
