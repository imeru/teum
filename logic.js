/* 틈(TEUM) 순수 도메인 로직 — 앱 상태를 변경하지 않음(인자·전역 헬퍼만 사용).
   constants.js·helpers.js 이후, app.js보다 먼저 로드. */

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

// 동기화 병합(순수): 로컬+원격을 항목 단위로 합쳐 기기 간 데이터 손실 방지.
//  - tasks: id별 updatedAt 최신 우선
//  - sessions: id 합집합(추가형 로그)
//  - projects/events: id 합집합(최상위 updatedAt이 큰 쪽이 충돌 시 우선)
//  - deletions(tombstone {id:ts}): 합집합(최신 시각). 항목의 updatedAt보다 삭제가 최신이면 제외
//  - settings/top3/weekNotes/holidays: 최상위 updatedAt이 큰 쪽 채택(스칼라성)
function mergeStates(local, remote){
  const L=local||{}, R=remote||{};
  const newer = (R.updatedAt||0) >= (L.updatedAt||0) ? R : L;
  const older = newer===R ? L : R;
  const tomb={};
  for(const m of [L.deletions||{}, R.deletions||{}]) for(const id in m) tomb[id]=Math.max(tomb[id]||0, m[id]||0);
  const alive=(id,upd)=> !(tomb[id] && tomb[id] >= (upd||0));
  // tasks (updatedAt 최신 우선)
  const tById={};
  (L.tasks||[]).forEach(t=>{ tById[t.id]=t; });
  (R.tasks||[]).forEach(t=>{ const e=tById[t.id]; if(!e||(t.updatedAt||0)>(e.updatedAt||0)) tById[t.id]=t; });
  const tasks=Object.values(tById).filter(t=>alive(t.id,t.updatedAt));
  // memos (tasks와 동일: id별 updatedAt 최신 우선, tombstone 적용)
  const mById={};
  (L.memos||[]).forEach(m=>{ mById[m.id]=m; });
  (R.memos||[]).forEach(m=>{ const e=mById[m.id]; if(!e||(m.updatedAt||0)>(e.updatedAt||0)) mById[m.id]=m; });
  const memos=Object.values(mById).filter(m=>alive(m.id,m.updatedAt));
  // folders (memos와 동일 규칙)
  const fById={};
  (L.folders||[]).forEach(f=>{ fById[f.id]=f; });
  (R.folders||[]).forEach(f=>{ const e=fById[f.id]; if(!e||(f.updatedAt||0)>(e.updatedAt||0)) fById[f.id]=f; });
  const folders=Object.values(fById).filter(f=>alive(f.id,f.updatedAt));
  // sessions (합집합)
  const sById={}; (L.sessions||[]).forEach(s=>sById[s.id]=s); (R.sessions||[]).forEach(s=>sById[s.id]=s);
  const sessions=Object.values(sById).filter(s=> !tomb[s.id]);
  // projects/events (memos와 동일: id별 updatedAt 최신 우선, tombstone 적용)
  // 기존엔 최상위 updatedAt 기준 union이라, 다른 기기에서 편집한 일정이 충돌 시 유실되던 문제를 수정.
  const byId=(key)=>{ const o={}; (L[key]||[]).forEach(x=>{o[x.id]=x;}); (R[key]||[]).forEach(x=>{ const e=o[x.id]; if(!e||(x.updatedAt||0)>(e.updatedAt||0)) o[x.id]=x; }); return Object.values(o).filter(x=>alive(x.id,x.updatedAt)); };
  // settings/top3/weekNotes는 키별 얕은 병합(양쪽 변경 보존, 충돌 시 newer 우선),
  // holidays는 합집합 — 기존엔 'newer 통째로'라 한쪽 변경이 유실되던 비대칭 버그 수정.
  const mergeMap=(key)=>Object.assign({}, older[key]||{}, newer[key]||{});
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
  return {
    tasks, sessions, memos, folders,
    projects: byId('projects'),
    events: byId('events'),
    settings,
    top3: mergeMap('top3'),
    weekNotes: mergeMap('weekNotes'),
    holidays: [...new Set([...(L.holidays||[]), ...(R.holidays||[])])],
    deletions: tomb,
    updatedAt: Math.max(L.updatedAt||0, R.updatedAt||0)
  };
}
