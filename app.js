/* 틈(TEUM) — GTD · 타임블로킹 · 뽀모도로 시간관리 (단일 PWA, vanilla JS)
   참고: localStorage 키(flowdo.*)·Supabase 테이블명(flowdo)은 기존 데이터 호환을 위해 레거시명 유지. */
(() => {
  'use strict';

  // ---------- State ----------
  const LS_KEY = 'flowdo.state.v1';
  const CFG_KEY = 'flowdo.cloud.v1';
  // 기존 계정은 원래 저장 키를 그대로 쓴다. 같은 브라우저의 다른 계정만 별도 키를 쓴다.
  const OWNER_KEY='flowdo.primaryOwner.v1';
  let primaryOwner=localStorage.getItem(OWNER_KEY)||lastAuth()?.id||'';
  let localOwner=lastAuth()?.id||primaryOwner;
  function accountKey(key){ return !localOwner || localOwner===primaryOwner?key:key+':u_'+localOwner; }
  // PROJECT_COLORS/DOW/STATUS/FREQ/PLANVIEW → constants.js, 순수 헬퍼 → helpers.js
  // 공용 백엔드: anon(publishable) 키는 클라이언트 공개용이며 데이터 보호는 RLS가 담당.
  // 모든 방문자가 별도 설정 없이 같은 백엔드로 Google 로그인 → 자동 동기화.
  const DEFAULT_CLOUD = {
    url: 'https://btmyvomigijtikajaazv.supabase.co',
    key: 'sb_publishable_PCfTgna_8CzZBS3F_Gi9AA_y5P-hFUn'
  };

  let localPristine = false; // load()가 갓 시드한 데모 상태인가(편집/저장 전) — 첫 동기화 시 데모 중복 방지용
  let state = load();
  let cloud = loadCfg();
  let currentView = 'today';
  let currentFilter = null; // {type:'project'|'tag', value}
  let editingId = null;
  let editingMemoId = null; // 메모 편집 중인 id (없으면 목록 보기)
  let searchQuery = '';     // 검색어(검색 뷰)
  let memoFolderId = 'all'; // 메모 뷰에서 선택된 폴더: 'all' | 'trash' | folderId
  let memoDragId = null;    // 드래그 중인 메모 id (폴더로 끌어 이동)
  let selectedPrio = 4;
  let selectedWeight = null; // 에너지/집중도: 'light'|'focus'|null
  let projColor = PROJECT_COLORS[0];
  let editingProjectId = null; // 프로젝트 편집 중인 id (없으면 새 프로젝트 생성)
  let supa = null;          // supabase client
  let syncTimer = null;
  let lastSyncSig = '';     // 마지막으로 서버에 올린 내용 시그니처(중복 업로드 방지)
  let syncBase=null;        // 마지막으로 읽고 병합한 서버 행. 확인 전에는 덮어쓰지 않는다.
  let deferredPullKey='';
  let syncError = false;    // 마지막 업로드 실패 여부(배지 표시용)
  let rtChannel = null;     // Supabase Realtime 구독 채널(즉시 동기화)
  let authUser = null;      // 로그인된 Google 계정
  let authChecked = false;  // 세션 확인 완료 여부 (게이트 로딩 표시용)
  let deferredInstall = null; // PWA 설치 프롬프트 (Chromium 계열)
  function syncKey(){ return authUser ? (localOwner===authUser.id?'u_'+authUser.id:'') : (cloud.space||''); }

  // Pomodoro runtime (lives across view switches)
  // remaining은 표시용 캐시다. 진행 중 정답은 endAt(만료 시각)이라 창을 내려 setInterval이 늦춰져도 시간이 정확하다.
  const pomo = { mode:'focus', remaining:25*60, running:false, taskId:'', cycle:0, interval:null, endAt:null, pipWin:null, sessionLen:null, focusDismissed:false };

  function uid(){ return Date.now().toString(36) + Math.random().toString(36).slice(2,7); }

  function defaultState(){
    return {
      tasks: [],       // 빈 상태로 시작 — 온보딩은 '사용 가이드'(첫 실행 자동)와 빈 화면 안내가 담당
      projects: [],
      sessions: [],
      settings: { focus:25, short:5, long:15, longEvery:4, notify:false, notifyLead:5, focusOrder:null, keepMonths:6, autoRules:[], contentFont:'pretendard', gcalSelectedIds:null },
      top3: {},
      top3UpdatedAt: {},
      events: [],
      holidays: [],
      memos: [],       // 참고용 메모 [{id,title,body,html,color,folderId,pinned,trashedAt,createdAt,updatedAt}]
      folders: [],     // 메모 분류 폴더 [{id,name,createdAt,updatedAt}] — '전체'/'휴지통'은 가상
      weekNotes: {},
      weeklyGoals: [], // 주별 할 일 연결. 마감일이나 GTD 상태와 독립적이다.
      monthlyGoals: [],
      diaryNotes: [],  // 주간 리뷰의 회고와 구분되는 줄노트
      diaryAnchors: [],  // 다이어리 손글씨 묶음 ↔ 일정·할 일 연결 [{id,periodKey,side,strokeIds,box,targetType,targetId,display,originDate,originStart,originDuration,originAllDay,createdAt,updatedAt}]
      deletions: {},   // {id: deletedAt} — 동기화 병합 시 삭제 보존(tombstone)
      updatedAt: Date.now()
    };
  }
  function load(){
    try{ const s=JSON.parse(localStorage.getItem(accountKey(LS_KEY))); if(s&&s.tasks) return migrate(s); }catch(e){}
    localPristine=true; return defaultState(); // 저장된 상태 없음 → 데모 시드(편집 전까지 pristine)
  }
  function migrate(s){
    if(!s.sessions) s.sessions=[];
    if(!s.settings) s.settings={ focus:25, short:5, long:15, longEvery:4, notify:false, notifyLead:5 };
    if(s.settings.notify===undefined) s.settings.notify=false;
    if(s.settings.notifyLead===undefined) s.settings.notifyLead=5;
    if(s.settings.focusOrder===undefined) s.settings.focusOrder=null; // 개인 집중 프로파일(미설정=null → 기존 추천 불변)
    if(s.settings.keepMonths===undefined) s.settings.keepMonths=6; // 데이터 다이어트: 완료 후 N개월 지나면 보관(0=끄기)
    if(!Array.isArray(s.settings.autoRules)) s.settings.autoRules=[]; // 자동 규칙(키워드→기본값). 미설정=빈 배열
    s.settings.contentFont=normalizeDefaultFont(s.settings.contentFont); // 일정·할 일 기본 글꼴(기본체 폴백)
    if(s.settings.gcalSelectedIds!==null && s.settings.gcalSelectedIds!==undefined){
      s.settings.gcalSelectedIds=Array.isArray(s.settings.gcalSelectedIds)?s.settings.gcalSelectedIds.filter(x=>typeof x==='string'):null;
    }else s.settings.gcalSelectedIds=null;
    if(!s.top3) s.top3={};
    if(!s.top3UpdatedAt) s.top3UpdatedAt={};
    if(!s.events) s.events=[];
    if(!s.holidays) s.holidays=[];
    s.events.forEach(ev=>{
      if(!ev.freq){ ev.freq='weekly'; ev.interval=ev.interval||1; ev.startDate=ev.startDate||todayStr(); ev.endMode=ev.endMode||'never'; ev.endDate=ev.endDate||null; ev.count=ev.count||null; }
      if(ev.freq==='monthly'&&!ev.monthMode) ev.monthMode='date';
      if(ev.excludeHolidays===undefined) ev.excludeHolidays=false;
      ev.font=normalizeItemFont(ev.font);
      ev.googleExport=ev.freq==='once'?!!ev.googleExport:false;
      ev.googleSync=(ev.freq==='once'&&ev.googleSync&&typeof ev.googleSync==='object'&&typeof ev.googleSync.eventId==='string')?ev.googleSync:null;
    });
    (s.tasks||[]).forEach(t=>{ if(!Array.isArray(t.subtasks)) t.subtasks=[]; });
    (s.tasks||[]).forEach(t=>{ if(t._todayPrev && (typeof t._todayPrev!=='object'||!('status' in t._todayPrev)||!('due' in t._todayPrev)||!t._todayPrev.setOn)) delete t._todayPrev; }); // '오늘 할 일' 취소용 이전 상태가 깨졌으면 폐기
    (s.tasks||[]).forEach(t=>{ if(t.weight!=='light'&&t.weight!=='focus') t.weight=null; }); // 에너지/집중도 가중치 정규화
    (s.tasks||[]).forEach(t=>{ if(t.repeat!=='daily'&&t.repeat!=='weekly'&&t.repeat!=='monthly') t.repeat=null; }); // 반복 주기 정규화
    (s.tasks||[]).forEach(t=>{ t.font=normalizeItemFont(t.font); }); // 항목별 글꼴 정규화(null=기본 설정 따름)
    if(!s.weekNotes) s.weekNotes={};
    if(!Array.isArray(s.weeklyGoals)) s.weeklyGoals=[];
    if(!Array.isArray(s.monthlyGoals)) s.monthlyGoals=[];
    if(!Array.isArray(s.diaryNotes)) s.diaryNotes=[];
    if(!Array.isArray(s.diaryAnchors)) s.diaryAnchors=[];
    s.diaryAnchors=s.diaryAnchors.filter(l=>l&&typeof l.id==='string'&&typeof l.periodKey==='string'&&typeof l.targetId==='string').map(l=>({
      ...l,
      side:l.side===1?1:0,
      strokeIds:Array.isArray(l.strokeIds)?l.strokeIds.filter(x=>typeof x==='string'):[],
      targetType:l.targetType==='event'?'event':'task',
      display:l.display==='font'?'font':'ink',
      originDate:l.originDate||null,
      originStart:Number.isFinite(l.originStart)?l.originStart:null,
      originDuration:Number.isFinite(l.originDuration)?l.originDuration:null,
      originAllDay:!!l.originAllDay,
      updatedAt:l.updatedAt||l.createdAt||0
    }));
    if(!Array.isArray(s.memos)) s.memos=[];
    if(!Array.isArray(s.folders)) s.folders=[];
    s.memos.forEach(m=>{ if(m.folderId===undefined||m.folderId===null) m.folderId=''; if(typeof m.pinned!=='boolean') m.pinned=false; if(typeof m.trashedAt!=='number') m.trashedAt=0; });
    if(!s.deletions||typeof s.deletions!=='object') s.deletions={};
    return s;
  }
  function loadCfg(){
    // 내장 기본값(공용 백엔드)에 로컬 오버라이드(스페이스 ID 등)를 병합.
    let saved={}; try{ saved=JSON.parse(localStorage.getItem(CFG_KEY))||{}; }catch(e){}
    return Object.assign({}, DEFAULT_CLOUD, saved);
  }
  function safeSetItem(key, val){
    try{ localStorage.setItem(key, val); return true; }
    catch(err){ console.warn('로컬 저장 실패', err); toast('브라우저 저장 공간이 부족해 저장하지 못했습니다.'); return false; }
  }
  function save(){
    localPristine=false; // 사용자가 편집함 → 더 이상 데모 시드 아님
    state.updatedAt = Date.now();
    safeSetItem(accountKey(LS_KEY), JSON.stringify(state));
    scheduleSync();
  }

  // ---------- Date/DOM helpers는 helpers.js, 상수는 constants.js로 분리됨 ----------
  // 정기 일정이 특정 날짜(ds)에 발생하는가
  function eventOccursOn(ev,ds){
    if(!ev.startDate) ev.startDate=ds;
    if(ev.freq==='once'){ const end=ev.endDate||ev.startDate; return ds>=ev.startDate && ds<=end; }
    if(ds<ev.startDate) return false;
    if(ev.endMode==='date'&&ev.endDate&&ds>ev.endDate) return false;
    if(ev.excludeHolidays&&holidayName(ds)) return false; // 국경일(KR_HOLIDAY_NAMES 자동·연도무관)+사용자 휴무일(state.holidays)
    const target=new Date(ds+'T00:00:00'), startD=new Date(ev.startDate+'T00:00:00');
    const interval=ev.interval||1;
    if((ev.freq||'weekly')==='weekly'){
      if(!ev.days||!ev.days.includes(target.getDay())) return false;
      const wi=Math.round((startOfWeek(target)-startOfWeek(startD))/(7*86400000));
      if(wi<0||wi%interval!==0) return false;
    } else {
      const occ=monthlyOccDate(ev,target.getFullYear(),target.getMonth());
      if(!occ||!sameDay(occ,target)||occ<startD) return false;
      const mi=(target.getFullYear()-startD.getFullYear())*12+(target.getMonth()-startD.getMonth());
      if(mi<0||mi%interval!==0) return false;
    }
    if(ev.endMode==='count'&&ev.count){ if(occurrenceOrdinal(ev,target)>ev.count) return false; }
    return true;
  }
  function occurrenceOrdinal(ev,target){
    const startD=new Date(ev.startDate+'T00:00:00'); const interval=ev.interval||1; let n=0;
    if((ev.freq||'weekly')==='weekly'){
      const ws=startOfWeek(startD); let w=new Date(ws); let guard=0;
      while(w<=target&&guard++<5000){
        const wi=Math.round((w-ws)/(7*86400000));
        if(wi%interval===0){
          for(const dow of ev.days.slice().sort((a,b)=>a-b)){
            const occ=new Date(w); occ.setDate(w.getDate()+dow);
            if(occ>=startD&&occ<=target) n++;
            if(sameDay(occ,target)) return n;
          }
        }
        w.setDate(w.getDate()+7);
      }
      return n;
    } else {
      for(let mi=0; mi<2000; mi++){
        const dt=new Date(startD.getFullYear(), startD.getMonth()+mi, 1);
        const occ=monthlyOccDate(ev,dt.getFullYear(),dt.getMonth());
        if(occ&&occ>=startD&&mi%interval===0){ n++; if(sameDay(occ,target)) return n; }
        if(occ&&occ>target) break;
        if(dt>target) break;
      }
      return n;
    }
  }

  // ---------- DOM ----------
  const content = $('#content');

  // ---------- Views ----------
  const VIEWS = {
    today:{title:'오늘 할 일', sub:'오늘 마감·예정된 행동', filter:t=>!isDone(t)&&(t.due===todayStr()||isOverdue(t.due)||(t.block&&t.block.date===todayStr()))},
    done:{title:'완료', sub:'최근 완료한 일', filter:t=>isDone(t)},
  };

  function countFor(fn){ return state.tasks.filter(fn).length; }

  // 다음 실행 시 복원할 화면(필터 뷰·설정 제외). 구버전 개별 GTD 뷰 기록은 GTD 보드로 폴백한다.
  const LEGACY_GTD_VIEWS = new Set(['inbox','next','waiting','someday']);
  const RESTORABLE_VIEWS = new Set(['today','suggest','plan','diary','pomodoro','gtdboard','memo','done','review','weekreview']);
  function setView(v, filter=null){
    if(!filter && LEGACY_GTD_VIEWS.has(v)) v='gtdboard';
    if(v==='suggest' && currentView!=='suggest') suggestTouched=false;
    currentView=v; currentFilter=filter;
    document.querySelectorAll('.nav').forEach(n=>n.classList.toggle('active', n.dataset.view===v && !filter));
    if(!filter && RESTORABLE_VIEWS.has(v)) try{ localStorage.setItem('flowdo.lastview', v); }catch(_){}
    closeSidebar();
    render();
  }

  // ---------- Google Calendar 로컬 캐시 및 조회·내보내기 브리지 ----------
  const GCAL_CACHE_KEY='flowdo.gcal.cache.v1';
  function emptyGcalCache(){ return {connected:false,email:'',teumCalendarId:'',calendars:[],events:[],syncedAt:0}; }
  function loadGcalCache(){
    try{
      const raw=JSON.parse(localStorage.getItem(accountKey(GCAL_CACHE_KEY))||'null');
      if(raw&&typeof raw==='object'){
        return {
          connected:!!raw.connected,
          email:typeof raw.email==='string'?raw.email:'',
          teumCalendarId:typeof raw.teumCalendarId==='string'?raw.teumCalendarId:'',
          calendars:Array.isArray(raw.calendars)?raw.calendars:[],
          events:Array.isArray(raw.events)?raw.events:[],
          syncedAt:Number(raw.syncedAt)||0
        };
      }
    }catch(_){}
    return emptyGcalCache();
  }
  let gcalCache=loadGcalCache();
  let gcalBusy=false, gcalStatusMsg='';
  function saveGcalCache(){ safeSetItem(accountKey(GCAL_CACHE_KEY),JSON.stringify(gcalCache)); }
  function effectiveSelectedGcalIds(){
    if(Array.isArray(state.settings&&state.settings.gcalSelectedIds)) return state.settings.gcalSelectedIds;
    return (gcalCache.calendars||[]).filter(c=>c.primary&&!c.appCreated).map(c=>c.id);
  }
  function allVisibleEvents(){
    return mergeVisibleEvents(state.events||[], gcalCache, effectiveSelectedGcalIds());
  }
  function isReadOnlyExternalEvent(ev){ return !!(ev&&(ev.readOnly||ev.external==='google')); }
  function openEventOrInfo(ev){
    if(!ev) return;
    if(isReadOnlyExternalEvent(ev)){ openReadOnlyGoogleEventModal(ev); return; }
    openEvent(ev.id);
  }
  function closeGcalConfirm(){ $('#gcalConfirmOverlay')?.classList.remove('show'); }
  function showGcalModal(title,bodyNode,buttons){
    const ov=$('#gcalConfirmOverlay'), head=$('#gcalConfirmTitle'), body=$('#gcalConfirmBody'), foot=$('#gcalConfirmFoot');
    if(!ov||!head||!body||!foot) return;
    head.textContent=title;
    body.replaceChildren(bodyNode);
    foot.replaceChildren();
    buttons.forEach(cfg=>{
      const b=el(`<button type="button" class="btn ${cfg.cls||''}" ${cfg.id?`id="${cfg.id}"`:''} ${cfg.style?`style="${cfg.style}"`:''}>${esc(cfg.label)}</button>`);
      b.onclick=()=>{ if(cfg.keepOpen!==true) closeGcalConfirm(); cfg.onClick?.(); };
      foot.appendChild(b);
    });
    ov.classList.add('show');
  }
  function openReadOnlyGoogleEventModal(ev){
    const body=el(`<div style="display:flex;flex-direction:column;gap:8px">
      <div style="font-size:16px;font-weight:700"${fontAttr(ev)}>${esc(ev.title)}</div>
      <div class="note">${esc(ev.calendarName||'Google 캘린더')} · ${esc(describeEvent(ev))}${ev.recurring?' · 반복 일정':''}</div>
      <div class="note">구글 캘린더에서 읽어온 조회 전용 일정입니다. 틈에서 다이어리 필기를 지워도 구글 원본 일정은 변경되지 않습니다.</div>
    </div>`);
    showGcalModal('구글 캘린더 일정',body,[{id:'gcalConfClose',label:'닫기',cls:'primary'}]);
  }
  function formatGcalError(err,fallback){
    const code=err?.data?.code||'';
    if(code==='DB_TABLE_MISSING') return 'Supabase에 flowdo_google_tokens 테이블이 아직 생성되지 않았습니다(README SQL 참조).';
    if(code==='CALENDAR_API_DISABLED') return 'Google Cloud Console에서 Google Calendar API를 사용 설정(Enable)해 주세요.';
    if(code==='SECRET_MISSING' || err?.status===503) return '서버에 구글 캘린더 OAuth 시크릿이 아직 설정되지 않았습니다(README 참조).';
    if(err?.status===404) return 'Supabase에 google-calendar Edge Function이 아직 배포되지 않았습니다.';
    if(err?.data?.reauthRequired || err?.status===401) return '구글 캘린더 인증이 만료되었거나 해제되었습니다. 다시 연결해 주세요.';
    return fallback;
  }
  function saveGcalOAuthState(st){
    try{ sessionStorage.setItem('flowdo.gcalOAuthState',st); }catch(_){}
    try{ localStorage.setItem('flowdo.gcalOAuthState',JSON.stringify({state:st,at:Date.now()})); }catch(_){}
  }
  function readGcalOAuthState(){
    try{
      const raw=JSON.parse(localStorage.getItem('flowdo.gcalOAuthState')||'null');
      if(raw && typeof raw.state==='string' && Date.now()-(Number(raw.at)||0)<15*60*1000) return raw.state;
    }catch(_){}
    try{ return sessionStorage.getItem('flowdo.gcalOAuthState')||''; }catch(_){ return ''; }
  }
  function clearGcalOAuthState(){
    try{ sessionStorage.removeItem('flowdo.gcalOAuthState'); }catch(_){}
    try{ localStorage.removeItem('flowdo.gcalOAuthState'); }catch(_){}
  }
  async function callGoogleCalendarBridge(payload){
    if(typeof window!=='undefined' && typeof window.__teumGoogleCalendar==='function'){
      return await window.__teumGoogleCalendar(payload);
    }
    if(!(cloud?.url&&cloud?.key)) throw Error('GCAL_UNAVAILABLE');
    const session=supa?await sessionOrNull():null;
    const token=session?.access_token||'';
    if(!token) throw Error('AUTH_REQUIRED');
    const doFetch=(typeof window!=='undefined'&&typeof window.fetch==='function')?window.fetch.bind(window):fetch;
    const endpoint=cloud.url.replace(/\/$/,'')+'/functions/v1/google-calendar';
    const res=await doFetch(endpoint,{
      method:'POST',
      headers:{'Content-Type':'application/json',apikey:cloud.key,Authorization:'Bearer '+token},
      body:JSON.stringify(payload)
    });
    const data=await res.json().catch(()=>({}));
    if(res.status===409 && data?.conflict) return data;
    if(!res.ok){
      const err=new Error(data?.error||'GCAL_HTTP_'+res.status);
      err.status=res.status; err.data=data;
      throw err;
    }
    return data;
  }
  async function syncGoogleCalendars(showToast=false){
    if(gcalBusy) return;
    if(navigator.onLine===false || (authUser&&authUser._offline)){
      gcalStatusMsg='오프라인 상태입니다. 마지막으로 불러온 구글 일정을 표시합니다.';
      if(currentView==='settings') renderSettings();
      return;
    }
    gcalBusy=true;
    try{
      const res=await callGoogleCalendarBridge({action:'sync',selectedIds:state.settings.gcalSelectedIds});
      if(!res || !res.connected){
        gcalCache=emptyGcalCache();
        saveGcalCache();
        gcalStatusMsg='연결된 구글 캘린더가 없습니다.';
      }else{
        const cals=Array.isArray(res.calendars)?res.calendars:[];
        const calMap=new Map(cals.map(c=>[c.id,c]));
        const normEvents=(Array.isArray(res.events)?res.events:[])
          .map(raw=>normalizeGoogleCalendarEvent(raw,calMap.get(raw.calendarId)||raw))
          .filter(Boolean);
        gcalCache={
          connected:true,
          email:res.email||'',
          teumCalendarId:res.teumCalendarId||gcalCache.teumCalendarId||'',
          calendars:cals,
          events:normEvents,
          syncedAt:Date.now()
        };
        saveGcalCache();
        if(state.settings.gcalSelectedIds===null){
          state.settings.gcalSelectedIds=cals.filter(c=>c.primary&&!c.appCreated).map(c=>c.id);
          save();
        }
        gcalStatusMsg=`동기화 완료 (${normEvents.length}건 조회)`;
        if(showToast) toast('구글 캘린더 일정을 불러왔습니다.');
      }
      render();
    }catch(err){
      if(err?.data?.reauthRequired){
        gcalCache=emptyGcalCache();
        saveGcalCache();
      }
      gcalStatusMsg=formatGcalError(err,'구글 캘린더를 불러오지 못했습니다. 연결 상태를 확인해 주세요.');
      if(showToast) toast(gcalStatusMsg);
      if(currentView==='settings') renderSettings();
    }finally{
      gcalBusy=false;
    }
  }
  async function pushEventToGoogle(eventId,opts={}){
    const ev=(state.events||[]).find(x=>x.id===eventId);
    if(!ev || ev.freq!=='once' || !ev.googleExport) return;
    const hasAdapter=typeof window!=='undefined' && typeof window.__teumGoogleCalendar==='function';
    if(!gcalCache.connected && !hasAdapter) return;
    if(navigator.onLine===false || (authUser&&authUser._offline)) return;
    const tz=(typeof Intl!=='undefined'&&Intl.DateTimeFormat().resolvedOptions().timeZone)||'Asia/Seoul';
    const resource=toGoogleCalendarResource(ev,tz);
    if(!resource) return;
    try{
      const res=await callGoogleCalendarBridge({
        action:'upsert_event',
        calendarId:ev.googleSync?.calendarId||gcalCache.teumCalendarId||'',
        eventId:ev.googleSync?.eventId||'',
        expectedEtag:(!opts.force && ev.googleSync?.etag)||'',
        force:!!opts.force,
        resource
      });
      const latest=(state.events||[]).find(x=>x.id===eventId);
      if(!latest) return;
      if(res?.conflict){
        openGoogleConflictModal(latest,res.remoteEvent||null,res.reason||'etag_mismatch');
        return;
      }
      if(res?.event?.id){
        const calId=res.calendarId||latest.googleSync?.calendarId||gcalCache.teumCalendarId||'teum-cal';
        latest.googleSync={
          calendarId:calId,
          eventId:String(res.event.id),
          etag:res.event.etag||null,
          remoteUpdated:res.event.updated||null,
          syncedAt:Date.now()
        };
        if(calId && gcalCache.teumCalendarId!==calId){ gcalCache.teumCalendarId=calId; saveGcalCache(); }
        latest.updatedAt=Date.now();
        save(); render();
      }
    }catch(_){
      toast('구글 ‘틈’ 캘린더 반영에 실패했습니다. 네트워크 연결 후 다시 저장해 주세요.');
    }
  }
  function openGoogleConflictModal(ev,remoteRaw,reason){
    const remoteNorm=remoteRaw?normalizeGoogleCalendarEvent(remoteRaw,{id:ev.googleSync?.calendarId||'teum'}):null;
    const remoteText=reason==='deleted_remotely'||!remoteNorm
      ?'구글 캘린더에서 이 일정이 삭제되었습니다.'
      :`${remoteNorm.title} (${describeEvent(remoteNorm)})`;
    const body=el(`<div style="display:flex;flex-direction:column;gap:10px">
      <div class="note">구글 ‘틈 (TEUM)’ 캘린더에서 먼저 수정된 내역이 있어 자동으로 덮어쓰지 않았습니다.</div>
      <div class="gcal-diff-box">
        <div><b>틈의 변경:</b> ${esc(ev.title)} (${esc(describeEvent(ev))})</div>
        <div><b>구글의 현재 상태:</b> ${esc(remoteText)}</div>
      </div>
    </div>`);
    showGcalModal('구글 일정 수정 충돌 확인',body,[
      {id:'gcalConfCancel',label:'나중에 결정',style:'margin-right:auto'},
      {id:'gcalConfAcceptRemote',label:remoteNorm?'구글 변경 가져오기':'구글 연결 해제',onClick:()=>{
        const cur=(state.events||[]).find(x=>x.id===ev.id); if(!cur) return;
        if(remoteNorm){
          cur.title=remoteNorm.title; cur.allDay=remoteNorm.allDay;
          cur.startDate=remoteNorm.startDate; cur.endDate=remoteNorm.endDate;
          cur.start=remoteNorm.start; cur.duration=remoteNorm.duration;
          cur.googleSync={...cur.googleSync,etag:remoteRaw.etag||null,remoteUpdated:remoteRaw.updated||null,syncedAt:Date.now()};
        }else{
          cur.googleExport=false; cur.googleSync=null;
        }
        cur.updatedAt=Date.now();
        save(); render();
        toast(remoteNorm?'구글의 최신 일정 내용을 반영했습니다.':'구글 일정 연결을 해제했습니다.');
      }},
      {id:'gcalConfForce',label:'틈 내용으로 덮어쓰기',cls:'primary',onClick:()=>pushEventToGoogle(ev.id,{force:true})}
    ]);
  }
  function performLocalEventDelete(id,msg='일정을 삭제했습니다.'){
    const ev=(state.events||[]).find(x=>x.id===id); if(!ev) return;
    const snap=JSON.parse(JSON.stringify(ev));
    state.events=(state.events||[]).filter(x=>x.id!==id);
    if(!state.deletions) state.deletions={};
    state.deletions[id]=Date.now();
    save(); render();
    toast(msg,()=>{
      if(!(state.events||[]).some(x=>x.id===id)) (state.events=state.events||[]).push({...snap,updatedAt:Date.now()});
      if(state.deletions) delete state.deletions[id];
      save(); render();
    });
  }
  function openGoogleDeleteModal(ev,remoteConflictEvent=null){
    const body=el(`<div style="display:flex;flex-direction:column;gap:10px">
      <div class="note"><b>‘${esc(ev.title)}’</b> 일정은 구글 <b>‘틈 (TEUM)’</b> 캘린더에 내보낸 일정입니다.</div>
      ${remoteConflictEvent?`<div class="gcal-diff-box" style="border-color:var(--amber)"><b>주의:</b> 구글에서 최근 수정된 내용(${esc(remoteConflictEvent.summary||ev.title)})이 있습니다. 그래도 구글 일정까지 함께 삭제할까요?</div>`:`<div class="note">구글의 기존 개인·학교 캘린더 원본은 건드리지 않으며, ‘틈 (TEUM)’ 전용 캘린더의 사본만 선택에 따라 처리합니다.</div>`}
    </div>`);
    showGcalModal('구글 연동 일정 삭제 확인',body,[
      {id:'gcalConfCancel',label:'취소',style:'margin-right:auto'},
      {id:'gcalConfDelLocal',label:'틈에서만 삭제',onClick:()=>performLocalEventDelete(ev.id,'틈에서만 삭제했습니다(구글 사본 유지).')},
      {id:'gcalConfDelBoth',label:remoteConflictEvent?'구글 수정본까지 모두 삭제':'틈과 구글에서 모두 삭제',cls:'primary',onClick:async()=>{
        try{
          const res=await callGoogleCalendarBridge({
            action:'delete_event',
            calendarId:ev.googleSync?.calendarId||gcalCache.teumCalendarId||'',
            eventId:ev.googleSync?.eventId||'',
            expectedEtag:(!remoteConflictEvent && ev.googleSync?.etag)||'',
            force:!!remoteConflictEvent
          });
          if(res?.conflict){
            openGoogleDeleteModal(ev,res.remoteEvent||{summary:ev.title});
            return;
          }
          performLocalEventDelete(ev.id,'틈과 구글 ‘틈’ 캘린더에서 일정을 삭제했습니다.');
        }catch(_){
          toast('구글 일정 삭제에 실패해 취소했습니다. 연결 상태를 확인해 주세요.');
        }
      }}
    ]);
  }
  function openGoogleUnexportModal(ev,prevSync){
    const body=el(`<div class="note"><b>‘${esc(ev.title)}’</b>의 구글 내보내기를 해제했습니다. 이미 구글 <b>‘틈 (TEUM)’</b> 캘린더에 보내 둔 사본도 삭제할까요?</div>`);
    showGcalModal('구글 내보내기 해제',body,[
      {id:'gcalUnexpKeep',label:'구글 사본 유지',style:'margin-right:auto'},
      {id:'gcalUnexpRemove',label:'구글 ‘틈’ 캘린더에서도 삭제',cls:'primary',onClick:async()=>{
        try{
          await callGoogleCalendarBridge({action:'delete_event',calendarId:prevSync.calendarId,eventId:prevSync.eventId,force:true});
          toast('구글 ‘틈’ 캘린더의 사본을 삭제했습니다.');
        }catch(_){ toast('구글 사본 삭제에 실패했습니다.'); }
      }}
    ]);
  }
  async function handleGoogleCalOAuthReturn(){
    try{
      const url=new URL(location.href);
      const savedState=readGcalOAuthState();
      const hasLegacyCode=url.searchParams.has('gcal_code');
      const retState=url.searchParams.get('gcal_state')||url.searchParams.get('state')||'';
      const isGcalReturn=hasLegacyCode || retState.startsWith('teum_gcal_') || (!!savedState && !!retState && retState===savedState);
      if(!isGcalReturn) return;
      const oauthErr=url.searchParams.get('error')||'';
      const code=url.searchParams.get('gcal_code')||url.searchParams.get('code')||'';
      ['gcal_code','gcal_state','code','state','scope','authuser','prompt','hd','error'].forEach(k=>url.searchParams.delete(k));
      history.replaceState(null,'',url.pathname+url.search+url.hash);
      clearGcalOAuthState();
      if(oauthErr){
        gcalStatusMsg=oauthErr==='access_denied'?'구글 캘린더 권한 연결이 취소되었습니다.':('구글 인증 오류: '+oauthErr);
        setView('settings');
        toast(gcalStatusMsg);
        return;
      }
      if(!code) return;
      if(hasLegacyCode ? (savedState && retState!==savedState) : (!savedState || retState!==savedState)){
        toast('구글 캘린더 연결 상태 검증에 실패했습니다. 다시 시도해 주세요.');
        return;
      }
      await callGoogleCalendarBridge({action:'exchange_code',code,redirectUri:location.origin+location.pathname});
      await syncGoogleCalendars(true);
      setView('settings');
    }catch(err){
      gcalStatusMsg=formatGcalError(err,'구글 캘린더 연결을 완료하지 못했습니다. 리디렉션 URI와 시크릿 설정을 확인해 주세요.');
      setView('settings');
      toast(gcalStatusMsg);
    }
  }

  // ---------- Render ----------
  function syncRootFont(){
    document.documentElement.dataset.contentFont=normalizeDefaultFont(state.settings&&state.settings.contentFont);
  }
  function fontAttr(item){
    const f=normalizeItemFont(item&&item.font);
    return f?` data-font="${f}"`:'';
  }
  function applyItemFont(node,item){
    if(!node) return node;
    const f=normalizeItemFont(item&&item.font);
    if(f) node.dataset.font=f; else delete node.dataset.font;
    return node;
  }
  function render(){
    syncRootFont();
    document.querySelectorAll('.teum-pop').forEach(p=>p.remove());
    $('.app').classList.toggle('diary-open',currentView==='diary');
    $('.app').classList.toggle('pomo-focus-mode', currentView==='pomodoro' && pomo.running && !pomo.focusDismissed);
    document.querySelectorAll('#mobileBar [data-mview]').forEach(b=>b.classList.toggle('active', b.dataset.mview===currentView && !currentFilter));
    if(currentView!=='diary'){ diaryFocus=false; diaryGesture?.interrupt?.(); diaryGesture=null; diaryResize?.disconnect(); }
    renderSidebarCounts();
    renderProjectNav();
    renderTagNav();
    if(currentView==='diary'){ renderDiary(); return; }
    if(currentView==='plan'){ renderPlan(); return; }
    if(currentView==='pomodoro'){ renderPomodoro(); return; }
    if(currentView==='suggest'){ renderSuggest(); return; }
    if(currentView==='review'){ renderReview(); return; }
    if(currentView==='weekreview'){ renderWeekReview(); return; }
    if(currentView==='gtdboard'){ renderGtdBoard(); return; }
    if(currentView==='guide'){ renderGuide(); return; }
    if(currentView==='settings'){ renderSettings(); return; }
    if(currentView==='memo'){ renderMemo(); return; }
    if(currentView==='search'){ renderSearch(); return; }

    let tasks, title, sub;
    if(currentFilter){
      if(currentFilter.type==='project'){
        const p=state.projects.find(x=>x.id===currentFilter.value);
        title=p?p.name:'프로젝트'; sub='이 프로젝트의 할 일';
        tasks=state.tasks.filter(t=>t.projectId===currentFilter.value);
      } else {
        title='#'+currentFilter.value; sub='이 태그가 달린 할 일';
        tasks=state.tasks.filter(t=>(t.tags||[]).includes(currentFilter.value));
      }
    } else {
      const v=VIEWS[currentView]; title=v.title; sub=v.sub;
      tasks=state.tasks.filter(v.filter);
    }
    $('#viewTitle').textContent=title;
    $('#viewSub').textContent=sub;

    // 완료 뷰(필터 없음)는 완료 시각 내림차순 → 날짜별 그룹으로 표시
    const doneGrouped = currentView==='done' && !currentFilter;
    tasks = doneGrouped
      ? tasks.slice().sort((a,b)=>(b.completedAt||b.updatedAt||0)-(a.completedAt||a.updatedAt||0))
      : sortTasks(tasks);
    content.innerHTML='';
    // 완료 뷰는 보관 목적이라 빠른 추가 바를 두지 않음
    if(currentView!=='done') content.appendChild(quickAddBar());
    // 프로젝트 뷰: 삭제 액션(할 일은 보존, 연결만 해제)
    if(currentFilter&&currentFilter.type==='project'){
      const pid=currentFilter.value;
      const bar=el(`<div class="view-actions" style="display:flex;gap:6px;justify-content:flex-end;margin:-6px 0 12px"><button class="btn sm ghost" id="projEditBtn" style="color:var(--muted)">${cic('note')} 프로젝트 수정</button><button class="btn sm ghost" id="projDelBtn" style="color:var(--muted)">${cic('trash')} 프로젝트 삭제</button></div>`);
      bar.querySelector('#projEditBtn').onclick=()=>openProject(pid);
      bar.querySelector('#projDelBtn').onclick=()=>deleteProject(pid);
      content.appendChild(bar);
    }

    if(!tasks.length){
      const emptyMsg = currentView==='done' ? '아직 완료한 일이 없습니다.' : '할 일이 없습니다. 위에 입력해 추가하세요.';
      content.appendChild(el(`<div class="empty"><img class="brand-logo" src="icons/teum-logo-horizontal.svg" alt="TEUM" />${emptyMsg}</div>`));
      return;
    }
    if(doneGrouped){ renderDoneGroups(tasks); return; }
    const list=el('<div class="tasklist"></div>');
    tasks.forEach(t=>list.appendChild(taskRow(t)));
    content.appendChild(list);
  }

  // ---------- 완료 뷰: 완료 날짜별 그룹 ----------
  function doneGroupLabel(ds){
    const t=todayStr();
    if(ds===t) return '오늘';
    if(ds===addDaysDS(t,-1)) return '어제';
    const d=parseDS(ds);
    return `${d.getMonth()+1}월 ${d.getDate()}일 (${DOW[d.getDay()]})`;
  }
  // tasks는 완료 시각 내림차순 — 삽입 순서가 곧 날짜 내림차순, 시각 없는 항목('이전')은 맨 아래.
  function renderDoneGroups(tasks){
    const groups=new Map(); // 'YYYY-MM-DD' | ''(이전) → tasks
    tasks.forEach(t=>{
      const ts=t.completedAt||t.updatedAt||0;
      const key=ts?todayStr(new Date(ts)):'';
      if(!groups.has(key)) groups.set(key,[]);
      groups.get(key).push(t);
    });
    groups.forEach((items,key)=>{
      content.appendChild(el(`<div class="list-group-title"><span>${esc(key?doneGroupLabel(key):'이전')}</span><span class="lg-count">${items.length}</span></div>`));
      const list=el('<div class="tasklist"></div>');
      items.forEach(t=>list.appendChild(taskRow(t)));
      content.appendChild(list);
    });
  }

  // ---------- 메모 (참고용 노트 — 완료 개념 없이 계속 보존) ----------
  // 제목이 비면 본문 첫 줄로 대체. 둘 다 비면 '제목 없음'.
  function memoDisplayTitle(m){
    const t=(m.title||'').trim();
    if(t) return t;
    const first=(m.body||'').split('\n').map(s=>s.trim()).find(Boolean);
    return first || '제목 없음';
  }
  function memoFolderName(fid){ const f=(state.folders||[]).find(x=>x.id===fid); return f?(f.name||'폴더'):''; }
  function renderMemo(){
    $('#viewTitle').textContent='메모';
    $('#viewSub').textContent='완료해도 사라지지 않는, 계속 참고할 정보';
    document.querySelectorAll('.nav').forEach(n=>n.classList.toggle('active',n.dataset.view==='memo'&&!currentFilter));
    content.innerHTML='';
    const editing=editingMemoId ? (state.memos||[]).find(m=>m.id===editingMemoId) : null;
    if(editingMemoId && !editing) editingMemoId=null;
    if(editing){ content.appendChild(memoEditor(editing)); return; }
    const folders=(state.folders||[]).slice().sort((a,b)=>(a.createdAt||0)-(b.createdAt||0));
    if(memoFolderId!=='all'&&memoFolderId!=='trash'&&!folders.some(f=>f.id===memoFolderId)) memoFolderId='all';
    const all=(state.memos||[]);
    const trashCount=all.filter(m=>m.trashedAt).length;
    const countFor=fid=> all.filter(m=>!m.trashedAt && (fid==='all'||m.folderId===fid)).length;
    // 폴더 바
    const bar=el('<div class="memo-folderbar"></div>');
    const chip=(id,label,count,extra='',icon='')=>{
      const b=el(`<button class="memo-folder ${memoFolderId===id?'sel':''} ${extra}" data-fid="${id}" title="${esc(label)}">${icon||esc(label)}<span class="mf-count">${count||''}</span></button>`);
      b.onclick=()=>{ memoFolderId=id; render(); };
      // 메모 카드를 끌어다 놓는 드롭 타깃
      b.addEventListener('dragover',e=>{ if(memoDragId!=null){ e.preventDefault(); e.dataTransfer.dropEffect='move'; b.classList.add('drop'); } });
      b.addEventListener('dragleave',()=>b.classList.remove('drop'));
      b.addEventListener('drop',e=>{
        e.preventDefault(); b.classList.remove('drop');
        const mid=memoDragId||(e.dataTransfer&&e.dataTransfer.getData('text/plain')); if(!mid) return;
        if(id==='trash') delMemo(mid); else moveMemo(mid, id==='all'?'':id);
      });
      return b;
    };
    bar.appendChild(chip('all','전체',countFor('all')));
    folders.forEach(f=>bar.appendChild(chip(f.id, f.name||'폴더', countFor(f.id))));
    const addF=el(`<button class="memo-folder add" id="memoAddFolder" title="폴더 추가">${cic('plus')} 폴더</button>`); addF.onclick=addFolder; bar.appendChild(addF);
    bar.appendChild(chip('trash','휴지통',trashCount,'trash',svgIco('trash')));
    content.appendChild(bar);
    // 액션 줄
    const actions=el('<div class="memo-actionsbar"></div>');
    if(memoFolderId==='trash'){
      const empty=el(`<button class="btn sm" id="memoEmptyTrash" style="color:var(--p1)">${svgIco('trash')} 휴지통 비우기</button>`);
      empty.onclick=emptyTrash; actions.appendChild(empty);
    } else {
      const add=el(`<button class="btn primary" id="memoAdd">${cic('plus')} 새 메모</button>`);
      add.onclick=addMemo; actions.appendChild(add);
      if(memoFolderId!=='all'){
        const ren=el(`<button class="btn sm" id="memoRenameFolder">이름 변경</button>`); ren.onclick=()=>renameFolder(memoFolderId); actions.appendChild(ren);
        const del=el(`<button class="btn sm" id="memoDeleteFolder" style="color:var(--p1)">폴더 삭제</button>`); del.onclick=()=>deleteFolder(memoFolderId); actions.appendChild(del);
      }
    }
    content.appendChild(actions);
    // 목록 (휴지통: trashedAt 내림차순 / 그 외: 고정 우선 → 최근 편집순)
    let memos=all.filter(m=> memoFolderId==='trash' ? m.trashedAt : (!m.trashedAt && (memoFolderId==='all'||m.folderId===memoFolderId)));
    if(memoFolderId==='trash') memos.sort((a,b)=>(b.trashedAt||0)-(a.trashedAt||0));
    else memos.sort((a,b)=> ((b.pinned?1:0)-(a.pinned?1:0)) || ((b.updatedAt||0)-(a.updatedAt||0)));
    if(!memos.length){
      const msg = memoFolderId==='trash' ? '휴지통이 비어 있습니다.' : '아직 메모가 없습니다. 위에서 새 메모를 추가하세요.';
      content.appendChild(el(`<div class="empty"><img class="brand-logo" src="icons/teum-logo-horizontal.svg" alt="TEUM" />${msg}</div>`));
      return;
    }
    const list=el('<div class="memo-list"></div>');
    memos.forEach(m=>list.appendChild(memoCard(m)));
    content.appendChild(list);
  }
  function memoCard(m){
    const body=(m.body||'').trim();
    const inTrash=!!m.trashedAt;
    const pinned=m.pinned&&!inTrash;
    const card=el(`<div class="memo-card ${pinned?'pinned':''}" data-id="${m.id}">
      <div class="memo-card-body">
        <div class="memo-title-row"><div class="memo-title">${pinned?'<span class="mf-pin" title="상단 고정">'+svgIco('pin')+'</span>':''}${esc(memoDisplayTitle(m))}</div></div>
        ${body?`<div class="memo-preview">${esc(body)}</div>`:''}
      </div>
      <div class="memo-actions"></div>
    </div>`);
    if(m.color) card.style.borderLeft=`3px solid ${m.color}`;
    card.querySelector('.memo-card-body').onclick=()=>{ editingMemoId=m.id; render(); };
    if(!inTrash){
      card.setAttribute('draggable','true');
      card.addEventListener('dragstart',e=>{ memoDragId=m.id; try{ e.dataTransfer.setData('text/plain',m.id); e.dataTransfer.effectAllowed='move'; }catch(_){}; card.classList.add('dragging'); });
      card.addEventListener('dragend',()=>{ memoDragId=null; card.classList.remove('dragging'); document.querySelectorAll('.memo-folder.drop').forEach(x=>x.classList.remove('drop')); });
    }
    const acts=card.querySelector('.memo-actions');
    if(inTrash){
      const r=el(`<button class="iconbtn" data-act="restore" title="복원">복원</button>`);
      r.onclick=e=>{ e.stopPropagation(); restoreMemo(m.id); };
      const p=el(`<button class="iconbtn" data-act="purge" title="완전 삭제">${svgIco('trash')}</button>`);
      p.onclick=e=>{ e.stopPropagation(); purgeMemo(m.id); };
      acts.appendChild(r); acts.appendChild(p);
    } else {
      const pin=el(`<button class="iconbtn ${m.pinned?'on':''}" data-act="pin" title="${m.pinned?'고정 해제':'상단 고정'}">${svgIco('pin')}</button>`);
      pin.onclick=e=>{ e.stopPropagation(); pinMemo(m.id); };
      const sel=el(`<select class="memo-move" data-act="move" title="폴더 이동"></select>`);
      sel.appendChild(el(`<option value="">폴더 없음</option>`));
      (state.folders||[]).forEach(f=>{ const o=el(`<option value="${f.id}">${esc(f.name||'폴더')}</option>`); if(m.folderId===f.id) o.selected=true; sel.appendChild(o); });
      sel.onclick=e=>e.stopPropagation();
      sel.onchange=e=>{ e.stopPropagation(); moveMemo(m.id, sel.value); };
      const del=el(`<button class="iconbtn" data-act="del" title="휴지통으로">${svgIco('trash')}</button>`);
      del.onclick=e=>{ e.stopPropagation(); delMemo(m.id); };
      card.querySelector('.memo-title-row').appendChild(sel); // 폴더는 제목 옆 메타 칩으로
      acts.appendChild(pin); acts.appendChild(del);            // 우측 액션은 고정·휴지통만
    }
    return card;
  }
  // 폴더 CRUD / 메모 이동·고정 / 휴지통
  function addFolder(){
    if(!Array.isArray(state.folders)) state.folders=[];
    const base='새 폴더'; let name=base, i=2;
    while(state.folders.some(f=>f.name===name)) name=base+' '+(i++);
    const f={id:uid(),name,createdAt:Date.now(),updatedAt:Date.now()};
    state.folders.push(f); memoFolderId=f.id; save(); render();
  }
  function renameFolder(id){
    const f=(state.folders||[]).find(x=>x.id===id); if(!f) return;
    let name=f.name; try{ if(typeof prompt==='function'){ const r=prompt('폴더 이름', f.name); if(r===null) return; name=r; } }catch(e){}
    f.name=(name||'').trim()||f.name; f.updatedAt=Date.now(); save(); render();
  }
  function deleteFolder(id){
    const f=(state.folders||[]).find(x=>x.id===id); if(!f) return;
    let ok=true; try{ if(typeof confirm==='function') ok=confirm(`'${f.name}' 폴더를 삭제할까요? 안의 메모는 '전체'로 이동합니다.`); }catch(e){}
    if(!ok) return;
    (state.memos||[]).forEach(m=>{ if(m.folderId===id){ m.folderId=''; m.updatedAt=Date.now(); } });
    state.folders=(state.folders||[]).filter(x=>x.id!==id);
    if(!state.deletions)state.deletions={}; state.deletions[id]=Date.now();
    if(memoFolderId===id) memoFolderId='all';
    save(); render();
  }
  function moveMemo(id,fid){ const m=(state.memos||[]).find(x=>x.id===id); if(!m) return; m.folderId=fid||''; m.updatedAt=Date.now(); save(); render(); }
  function pinMemo(id){ const m=(state.memos||[]).find(x=>x.id===id); if(!m) return; m.pinned=!m.pinned; m.updatedAt=Date.now(); save(); render(); }
  function restoreMemo(id){ const m=(state.memos||[]).find(x=>x.id===id); if(!m) return; m.trashedAt=0; m.updatedAt=Date.now(); save(); render(); }
  function purgeMemo(id){
    state.memos=(state.memos||[]).filter(x=>x.id!==id);
    if(!state.deletions)state.deletions={}; state.deletions[id]=Date.now();
    if(editingMemoId===id) editingMemoId=null; save(); render();
  }
  function emptyTrash(){
    const trashed=(state.memos||[]).filter(m=>m.trashedAt); if(!trashed.length) return;
    let ok=true; try{ if(typeof confirm==='function') ok=confirm(`휴지통의 메모 ${trashed.length}개를 완전히 삭제할까요?`); }catch(e){}
    if(!ok) return;
    if(!state.deletions)state.deletions={};
    trashed.forEach(m=>{ state.deletions[m.id]=Date.now(); });
    state.memos=(state.memos||[]).filter(m=>!m.trashedAt);
    save(); render();
  }
  // 본문 리치 텍스트(HTML) ↔ 평문(body) 변환 — 미리보기/제목/검색은 평문 사용
  function memoHtmlToText(html){
    const d=document.createElement('div'); d.innerHTML=html||''; memoNormalize(d);
    d.querySelectorAll('.memo-chk').forEach(line=>{
      const checked=line.classList.contains('checked') || !!(line.querySelector('input[type="checkbox"]')||{}).checked;
      const box=line.querySelector('.memo-chk-box'); if(box) box.remove();
      line.querySelectorAll('input[type="checkbox"]').forEach(c=>c.remove());
      line.insertBefore(document.createTextNode(checked?'[x] ':'[ ] '), line.firstChild);
    });
    d.querySelectorAll('input[type="checkbox"]').forEach(c=>c.replaceWith(document.createTextNode(c.checked?'[x] ':'[ ] ')));
    d.querySelectorAll('br').forEach(b=>b.replaceWith(document.createTextNode('\n')));
    d.querySelectorAll('p,div,li').forEach(b=>b.appendChild(document.createTextNode('\n')));
    return (d.textContent||'').replace(/​/g,'').replace(/[ \t]+\n/g,'\n').replace(/\n{3,}/g,'\n\n').trim();
  }
  // ----- OneNote식 체크박스 (박스만 클릭 토글, 텍스트는 편집 가능) -----
  function memoSetCaret(node,offset){ try{ const r=document.createRange(),s=document.getSelection(); r.setStart(node,offset); r.collapse(true); s.removeAllRanges(); s.addRange(r); }catch(e){} }
  const MEMO_ZWSP='​'; // 커서 앵커 — 빈 인라인 스팬엔 iOS가 커서를 못 잡아 직전 줄로 튕긴다. 실제 텍스트 노드를 둬야 함.
  // 체크 줄 텍스트 스팬 '끝'에 커서를 확실히 놓는다. 비어 있으면 ZWSP 앵커를 넣고 그 뒤에 놓는다.
  function memoCaretEnd(span){
    let tn=span.lastChild;
    if(!tn||tn.nodeType!==3){ tn=document.createTextNode(MEMO_ZWSP); span.appendChild(tn); }
    memoSetCaret(tn, tn.nodeValue.length);
  }
  // 앵커 문자는 저장·검색·판정에서 무시(보이지 않게).
  function memoStripZwsp(s){ return (s||'').replace(/​/g,''); }
  function memoBox(checked){ const b=document.createElement('span'); b.className='memo-chk-box'; b.setAttribute('contenteditable','false'); b.setAttribute('role','checkbox'); b.setAttribute('aria-checked',checked?'true':'false'); return b; }
  function memoMakeCheckLine(div){
    if(div.classList.contains('memo-chk')) return div;
    const t=document.createElement('span'); t.className='memo-chk-t';
    while(div.firstChild){ const n=div.firstChild; if(n.nodeType===1&&n.tagName==='BR'){ div.removeChild(n); continue; } t.appendChild(n); }
    div.appendChild(memoBox(false)); div.appendChild(t); div.classList.add('memo-chk');
    return div;
  }
  function memoUncheckLine(div){
    const box=div.querySelector('.memo-chk-box'); if(box) box.remove();
    const t=div.querySelector('.memo-chk-t'); if(t){ while(t.firstChild) div.insertBefore(t.firstChild,t); t.remove(); }
    div.classList.remove('memo-chk','checked');
    if(!div.firstChild) div.appendChild(document.createElement('br'));
  }
  function memoWrapInlineLine(bo,node){
    let start=node; while(start.previousSibling && !(start.previousSibling.nodeType===1&&start.previousSibling.tagName==='BR')) start=start.previousSibling;
    let end=node; while(end.nextSibling && !(end.nextSibling.nodeType===1&&end.nextSibling.tagName==='BR')) end=end.nextSibling;
    const div=document.createElement('div'); bo.insertBefore(div,start);
    let cur=start; while(cur){ const nx=cur.nextSibling; div.appendChild(cur); if(cur===end) break; cur=nx; }
    if(div.nextSibling && div.nextSibling.nodeType===1 && div.nextSibling.tagName==='BR') div.nextSibling.remove();
    if(!div.firstChild) div.appendChild(document.createElement('br'));
    return div;
  }
  function memoLineBlock(bo){
    const s=document.getSelection(); if(!s||!s.rangeCount) return null;
    const rng=s.getRangeAt(0); let node=rng.startContainer;
    if(node===bo){ node=bo.childNodes[rng.startOffset]||bo.childNodes[rng.startOffset-1]||bo.lastChild; }
    if(!node) return null;
    let n=node; while(n&&n.parentNode&&n.parentNode!==bo) n=n.parentNode;
    if(!n||n.parentNode!==bo) return null;
    if(n.nodeType===1&&(n.tagName==='DIV'||n.tagName==='P'||n.tagName==='LI')) return n;
    return memoWrapInlineLine(bo,n);
  }
  function memoToggleCheck(bo){
    bo.focus(); const block=memoLineBlock(bo); if(!block) return;
    if(block.tagName==='LI') return;
    if(block.classList && block.classList.contains('memo-chk')){
      memoUncheckLine(block); memoSetCaret(block, block.childNodes.length);
    } else {
      memoMakeCheckLine(block); const t=block.querySelector('.memo-chk-t'); if(t) memoCaretEnd(t);
    }
  }
  // 저장된 옛 구조(label>input)·br 줄을 새 구조/블록으로 정규화 (에디터 로드 시 1회)
  function memoMigrateChecks(bo){
    bo.querySelectorAll('label.memo-chk').forEach(lab=>{
      const inp=lab.querySelector('input[type="checkbox"]');
      const checked=!!(inp&&(inp.checked||inp.hasAttribute('checked')));
      const div=document.createElement('div'); div.className='memo-chk'+(checked?' checked':'');
      const t=document.createElement('span'); t.className='memo-chk-t';
      Array.from(lab.childNodes).forEach(n=>{ if(n!==inp) t.appendChild(n); });
      div.appendChild(memoBox(checked)); div.appendChild(t);
      const nb=lab.nextSibling; lab.replaceWith(div);
      if(nb&&nb.nodeType===1&&nb.tagName==='BR') nb.remove();
    });
  }
  function memoNormalize(bo){
    const frag=document.createDocumentFragment(); let line=null;
    const isBlock=n=>n.nodeType===1&&/^(DIV|P|UL|OL|BLOCKQUOTE|H[1-6]|PRE)$/.test(n.tagName);
    Array.from(bo.childNodes).forEach(node=>{
      if(node.nodeType===1&&node.tagName==='BR'){ if(line===null) line=frag.appendChild(document.createElement('div')); line=null; return; }
      if(isBlock(node)){ line=null; frag.appendChild(node); return; }
      if(line===null){ line=document.createElement('div'); frag.appendChild(line); }
      line.appendChild(node);
    });
    bo.innerHTML=''; bo.appendChild(frag);
    bo.querySelectorAll('div').forEach(d=>{ if(!d.firstChild&&!d.classList.contains('memo-chk')) d.appendChild(document.createElement('br')); });
    if(!bo.firstChild){ const d=document.createElement('div'); d.appendChild(document.createElement('br')); bo.appendChild(d); }
  }
  function memoTextToHtml(t){ return esc(t||'').replace(/\n/g,'<br>'); }
  function memoExec(cmd,val){ try{document.execCommand('styleWithCSS',false,true);}catch(e){} try{return document.execCommand(cmd,false,val);}catch(e){return false;} }
  function memoDTInput(ms){ const d=new Date(ms||Date.now()); return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; }
  const MEMO_FONTS=[
    {label:'기본 글꼴', css:''},
    {label:'고딕', css:'-apple-system,"Apple SD Gothic Neo","Malgun Gothic",sans-serif'},
    {label:'명조', css:'"Nanum Myeongjo","Apple SD Gothic Neo",serif'},
    {label:'모노', css:'ui-monospace,SFMono-Regular,Menlo,monospace'},
  ];
  const MEMO_SIZES=[{label:'작게',v:'2'},{label:'보통',v:'3'},{label:'크게',v:'5'},{label:'아주 크게',v:'7'}];
  function memoInsertImage(bo,file,done){
    const reader=new FileReader();
    reader.onload=()=>{
      const src=reader.result;
      const img=new Image();
      const place=url=>{ bo.focus(); memoExec('insertHTML',`<img src="${url}" alt="" class="memo-img"><br>`); done&&done(); };
      img.onload=()=>{
        let url=src; const MAX=1280;
        if(img.width>MAX||img.height>MAX){
          const sc=Math.min(MAX/img.width,MAX/img.height);
          const cw=Math.round(img.width*sc), ch=Math.round(img.height*sc);
          const cv=document.createElement('canvas'); cv.width=cw; cv.height=ch;
          try{ cv.getContext('2d').drawImage(img,0,0,cw,ch); url=cv.toDataURL('image/jpeg',0.85); }catch(e){ url=src; }
        }
        place(url);
      };
      img.onerror=()=>place(src);
      img.src=src;
    };
    reader.readAsDataURL(file);
  }
  function memoEditor(m){
    const wrap=el(`<div class="memo-editor">
      <div class="memo-editor-head">
        <div class="memo-head-left">
          <button class="btn sm" id="memoBack" aria-label="메모 목록으로">${cic('back')} 메모 목록</button>
          <span class="memo-saved" id="memoSaved" aria-live="polite"></span>
        </div>
        <button class="btn sm" id="memoDel" style="color:var(--p1)">삭제</button>
      </div>
      <input class="memo-edit-title" id="memoTitle" placeholder="제목 (생략하면 본문 첫 줄)" />
      <div class="memo-colors" id="memoColors"></div>
      <div id="memoBodyHost"></div>
      <details class="memo-dates-wrap">
        <summary>작성·수정 시각</summary>
        <div class="memo-dates" id="memoDates">
          <label class="memo-date"><span>생성일시</span><input type="datetime-local" id="memoCreated" /></label>
          <label class="memo-date"><span>최근 편집일시</span><input type="datetime-local" id="memoUpdated" /></label>
        </div>
      </details>
    </div>`);
    const ti=wrap.querySelector('#memoTitle'); ti.value=m.title||'';
    const cIn=wrap.querySelector('#memoCreated'), uIn=wrap.querySelector('#memoUpdated');
    const savedEl=wrap.querySelector('#memoSaved');
    let savedTimer=null;
    const showSaved=()=>{ savedEl.className='memo-saved saved'; savedEl.textContent='저장됨'; };
    function markSaved(){ savedEl.className='memo-saved saving'; savedEl.textContent='저장 중…'; clearTimeout(savedTimer); savedTimer=setTimeout(showSaved,500); }
    showSaved(); // 에디터 진입 시점엔 이미 저장된 상태
    const refreshDates=()=>{ if(document.activeElement!==uIn) uIn.value=memoDTInput(m.updatedAt); if(document.activeElement!==cIn) cIn.value=memoDTInput(m.createdAt); };
    const touch=()=>{ m.updatedAt=Date.now(); save(); refreshDates(); markSaved(); };
    ti.addEventListener('input',()=>{ m.title=ti.value; touch(); });
    // 색상
    const cp=wrap.querySelector('#memoColors');
    MEMO_COLORS.forEach(c=>{
      const b=el(`<button type="button" class="memo-color ${c?'':'none'} ${m.color===c?'sel':''}" title="${c?'색상':'색 없음'}"></button>`);
      if(c) b.style.background=c;
      b.onclick=()=>{ m.color=c; m.updatedAt=Date.now(); save(); render(); };
      cp.appendChild(b);
    });
    // 본문 에디터: Quill 있으면 Quill, 없으면 기본(contenteditable) 폴백
    const host=wrap.querySelector('#memoBodyHost');
    if(window.Quill){ try{ mountQuillEditor(host, m, {markSaved, refreshDates}); }catch(e){ host.innerHTML=''; mountBasicEditor(host, m, {markSaved, refreshDates}); } }
    else mountBasicEditor(host, m, {markSaved, refreshDates});
    // 날짜/시간 (생성·최근 편집, 직접 수정 가능)
    cIn.value=memoDTInput(m.createdAt); uIn.value=memoDTInput(m.updatedAt);
    cIn.addEventListener('change',()=>{ const t=new Date(cIn.value).getTime(); if(!isNaN(t)){ m.createdAt=t; save(); markSaved(); } });
    uIn.addEventListener('change',()=>{ const t=new Date(uIn.value).getTime(); if(!isNaN(t)){ m.updatedAt=t; save(); markSaved(); } });
    wrap.querySelector('#memoBack').onclick=()=>{ editingMemoId=null; render(); };
    wrap.querySelector('#memoDel').onclick=()=>{ delMemo(m.id); };
    return wrap;
  }
  // 기본 에디터(폴백): Quill 미로드 환경(테스트 등)에서 contenteditable + execCommand
  function mountBasicEditor(host, m, ctx){
    const {markSaved, refreshDates}=ctx;
    host.appendChild(el(`<div class="memo-toolbar" id="memoToolbar">
      <select class="memo-tool-sel" id="memoFont" title="글꼴"></select>
      <select class="memo-tool-sel" id="memoSize" title="글자 크기"></select>
      <span class="memo-tool-sep"></span>
      <button type="button" class="memo-tool" data-cmd="bold" title="볼드체" style="font-weight:800">B</button>
      <button type="button" class="memo-tool" data-cmd="italic" title="기울임" style="font-style:italic;font-family:serif">I</button>
      <button type="button" class="memo-tool" data-cmd="bullet" title="블릿포인트">• 목록</button>
      <button type="button" class="memo-tool" data-cmd="check" title="체크박스">☑ 체크</button>
      <span class="memo-tool-sep"></span>
      <button type="button" class="memo-tool" data-cmd="image" title="그림 넣기 (클립보드 붙여넣기도 가능)">그림</button>
    </div>`));
    const bo=el(`<div class="memo-edit-body" id="memoBody" contenteditable="true" spellcheck="false" data-ph="계속 참고할 내용을 입력하세요 — 클립보드 이미지도 붙여넣을 수 있어요"></div>`);
    host.appendChild(bo);
    const fileInput=el(`<input type="file" id="memoImgFile" accept="image/*" style="display:none" />`);
    host.appendChild(fileInput);
    bo.innerHTML = (m.html!=null ? m.html : memoTextToHtml(m.body));
    memoMigrateChecks(bo); memoNormalize(bo);
    const syncBody=()=>{ const raw=memoStripZwsp(bo.innerHTML); m.html=raw; m.body=memoHtmlToText(raw); m.updatedAt=Date.now(); save(); refreshDates(); markSaved(); }; // 저장물엔 커서 앵커 제외(라이브 DOM엔 유지)
    bo.addEventListener('input', syncBody);
    // 체크박스: 박스(.memo-chk-box)만 클릭 토글 → 텍스트 편집 보존
    bo.addEventListener('click', e=>{
      const box=e.target.closest&&e.target.closest('.memo-chk-box'); if(!box) return;
      e.preventDefault(); const line=box.closest('.memo-chk'); if(!line) return;
      const on=line.classList.toggle('checked'); box.setAttribute('aria-checked', on?'true':'false'); syncBody();
    });
    bo.addEventListener('keydown', e=>{
      if(e.key!=='Enter'||e.shiftKey||e.isComposing) return;
      const s=document.getSelection(); if(!s.rangeCount) return;
      let node=s.getRangeAt(0).startContainer; if(node.nodeType===3) node=node.parentNode;
      const line=node&&node.closest?node.closest('.memo-chk'):null; if(!line||!bo.contains(line)) return;
      e.preventDefault();
      const t=line.querySelector('.memo-chk-t');
      if(!t||!memoStripZwsp(t.textContent).trim()){
        // 빈 체크 줄에서 Enter → 체크리스트 빠져나와 일반 줄
        const nd=document.createElement('div'); nd.appendChild(document.createElement('br'));
        line.replaceWith(nd); memoSetCaret(nd,0);
      } else {
        // 다음 체크 줄 생성 + 커서를 새 줄 텍스트 스팬에 확실히(앵커) — iOS에서 직전 줄로 튕김 방지
        const nd=document.createElement('div'); nd.className='memo-chk';
        const nt=document.createElement('span'); nt.className='memo-chk-t';
        nd.appendChild(memoBox(false)); nd.appendChild(nt);
        line.after(nd); memoCaretEnd(nt);
      }
      syncBody();
    });
    bo.addEventListener('paste', e=>{
      if(e.defaultPrevented||!e.clipboardData) return;
      const items=e.clipboardData.items||[];
      for(const it of items){ if(it.type&&it.type.indexOf('image/')===0){ const f=it.getAsFile&&it.getAsFile(); if(f){ e.preventDefault(); memoInsertImage(bo,f,syncBody); return; } } }
      if((e.clipboardData.files||[]).length) return;
      const text=e.clipboardData.getData('text/plain'), href=pastedWebHref(text);
      if(!href) return;
      const sel=document.getSelection(); if(!sel||!sel.rangeCount) return;
      const range=sel.getRangeAt(0);
      if(!bo.contains(range.startContainer)||!bo.contains(range.endContainer)) return;
      const value=text.trim(), start=text.indexOf(value);
      const html=esc(text.slice(0,start))+`<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(value)}</a>`+esc(text.slice(start+value.length));
      e.preventDefault();
      // 네이티브 편집 명령은 실행 취소를 보존한다. 미지원 환경에서만 Range로 삽입한다.
      if(!memoExec('insertHTML',html)){
        const fragment=range.createContextualFragment(html), last=fragment.lastChild;
        range.deleteContents(); range.insertNode(fragment);
        range.setStartAfter(last); range.collapse(true); sel.removeAllRanges(); sel.addRange(range);
      }
      syncBody();
    });
    const keepFocus=elm=>elm.addEventListener('mousedown',ev=>{ if(elm.tagName!=='SELECT') ev.preventDefault(); });
    const fontSel=host.querySelector('#memoFont');
    MEMO_FONTS.forEach((f,i)=>fontSel.appendChild(el(`<option value="${i}">${f.label}</option>`)));
    fontSel.addEventListener('change',()=>{ bo.focus(); const f=MEMO_FONTS[+fontSel.value]; if(f) memoExec('fontName', f.css||'inherit'); syncBody(); fontSel.selectedIndex=0; });
    const sizeSel=host.querySelector('#memoSize');
    sizeSel.appendChild(el(`<option value="">크기</option>`));
    MEMO_SIZES.forEach(s=>sizeSel.appendChild(el(`<option value="${s.v}">${s.label}</option>`)));
    sizeSel.addEventListener('change',()=>{ bo.focus(); if(sizeSel.value) memoExec('fontSize', sizeSel.value); syncBody(); sizeSel.selectedIndex=0; });
    host.querySelectorAll('.memo-tool[data-cmd]').forEach(btn=>{
      keepFocus(btn);
      btn.addEventListener('click',()=>{
        const cmd=btn.dataset.cmd; bo.focus();
        if(cmd==='bold') memoExec('bold');
        else if(cmd==='italic') memoExec('italic');
        else if(cmd==='bullet') memoExec('insertUnorderedList');
        else if(cmd==='check'){ memoToggleCheck(bo); }
        else if(cmd==='image'){ fileInput.click(); return; }
        syncBody();
      });
    });
    fileInput.addEventListener('change',e=>{ const f=e.target.files&&e.target.files[0]; if(f){ bo.focus(); memoInsertImage(bo,f,syncBody); } e.target.value=''; });
  }
  // 기존 저장 HTML(커스텀 체크박스/옛 label) → Quill 체크리스트(li[data-list])로 변환
  function memoToQuillHtml(html){
    const d=document.createElement('div'); d.innerHTML=html||'';
    d.querySelectorAll('label.memo-chk').forEach(lab=>{
      const inp=lab.querySelector('input[type="checkbox"]'); const checked=!!(inp&&(inp.checked||inp.hasAttribute('checked')));
      const div=document.createElement('div'); div.className='memo-chk'+(checked?' checked':'');
      const t=document.createElement('span'); t.className='memo-chk-t'; Array.from(lab.childNodes).forEach(n=>{ if(n!==inp) t.appendChild(n); });
      div.appendChild(t); lab.replaceWith(div);
    });
    d.querySelectorAll('.memo-chk').forEach(line=>{
      const checked=line.classList.contains('checked');
      const t=line.querySelector('.memo-chk-t');
      const li=document.createElement('li'); li.setAttribute('data-list', checked?'checked':'unchecked');
      if(t){ while(t.firstChild) li.appendChild(t.firstChild); }
      else { Array.from(line.childNodes).forEach(n=>{ if(n.classList&&n.classList.contains('memo-chk-box')) return; li.appendChild(n); }); }
      const ul=document.createElement('ul'); ul.appendChild(li); line.replaceWith(ul);
    });
    return d.innerHTML;
  }
  function quillInsertImage(q, file){
    const reader=new FileReader();
    reader.onload=()=>{
      const src=reader.result, img=new Image();
      const place=url=>{ const range=q.getSelection(true); const idx=range?range.index:q.getLength(); q.insertEmbed(idx,'image',url,'user'); q.setSelection(idx+1,0,'silent'); };
      img.onload=()=>{ let url=src; const MAX=1280; if(img.width>MAX||img.height>MAX){ const sc=Math.min(MAX/img.width,MAX/img.height); const cw=Math.round(img.width*sc),ch=Math.round(img.height*sc); const cv=document.createElement('canvas'); cv.width=cw; cv.height=ch; try{ cv.getContext('2d').drawImage(img,0,0,cw,ch); url=cv.toDataURL('image/jpeg',0.85);}catch(e){url=src;} } place(url); };
      img.onerror=()=>place(src); img.src=src;
    };
    reader.readAsDataURL(file);
  }
  // 단독 주소만 보강한다. convert의 서식은 유지하고 링크는 문자 구간에만 적용한다.
  function quillPasteWebLink(q,e){
    if(!e.clipboardData||(e.clipboardData.files||[]).length) return;
    const text=e.clipboardData.getData('text/plain'), href=pastedWebHref(text);
    if(!href) return;
    const range=q.getSelection(true); if(!range) return;
    const formats=q.getFormat(range.index);
    if(formats['code-block']) return; // 코드의 주소는 코드 그대로 둔다.
    const Delta=Quill.import('delta');
    let pasted=q.clipboard.convert({html:e.clipboardData.getData('text/html'),text},formats);
    const converted=pasted.ops.map(op=>typeof op.insert==='string'?op.insert:'\u0000').join('');
    // HTML과 평문이 다르면 단독 주소 평문을 우선한다. 숨은 텍스트나 embed를 함께 삽입하지 않는다.
    if(converted!==text&&converted!==text+'\n') pasted=q.clipboard.convert({html:'',text},formats);
    // 제목 등 HTML의 끝 개행은 주소에 포함되지 않는다. 문장 중간을 뜻하지 않게 나누지 않는다.
    else if(converted===text+'\n') pasted=pasted.slice(0,text.length);
    const value=text.trim(), start=text.indexOf(value);
    pasted=pasted.compose(new Delta().retain(start).retain(value.length,{link:href}));
    const change=new Delta().retain(range.index).delete(range.length).concat(pasted);
    e.preventDefault(); // Quill 버블 리스너가 이를 보고 반환하므로 삽입은 한 번뿐이다.
    q.updateContents(change,'user');
    q.setSelection(range.index+pasted.length(),0,'silent');
    q.scrollSelectionIntoView();
  }
  // 현재 줄 서식을 읽어 iOS 기본 Enter에 맡길지 판정(판정 규칙은 logic.js plainEnterLine)
  function iosNativeEnter(e, q){
    let fmt={}, empty=false;
    try{
      const r=q.getSelection(); if(!r||r.length) return false;
      fmt=q.getFormat(r.index, 0);
      const [line]=q.getLine(r.index); empty=!line || line.length()<=1; // 줄 길이 1 = 줄끝 개행만
    }catch(err){ return false; }
    return plainEnterLine(e, fmt, empty);
  }
  // 기본 동작은 체크된 항목을 상태째 복제한다. Quill과 같게 새(빈) 항목은 체크 해제로 맞춘다.
  // 줄 분할 직후의 input 이벤트에서 커서가 든 항목의 속성을 바꾸면 Quill이 속성 변경을 감지해 내용과 저장에 반영한다.
  function uncheckClonedItem(root){
    const s=document.getSelection(), n=s&&s.anchorNode;
    const host=n&&(n.nodeType===1?n:n.parentElement), li=host&&host.closest('li');
    if(li && root.contains(li) && li.getAttribute('data-list')==='checked' && !li.textContent.trim()) li.setAttribute('data-list','unchecked');
  }
  // Quill 에디터 마운트
  function mountQuillEditor(host, m, ctx){
    const {markSaved, refreshDates}=ctx;
    const tb=el('<div class="memo-quill-toolbar"></div>');
    tb.innerHTML='<span class="ql-formats"><select class="ql-font"></select><select class="ql-size"></select></span>'+
      '<span class="ql-formats"><button class="ql-bold"></button><button class="ql-italic"></button><button class="ql-underline"></button><button class="ql-strike"></button></span>'+
      '<span class="ql-formats"><button class="ql-list" value="bullet"></button><button class="ql-list" value="check"></button></span>'+
      '<span class="ql-formats"><button class="ql-image"></button></span>';
    const container=el('<div class="memo-quill"></div>');
    host.appendChild(tb); host.appendChild(container);
    const q=new Quill(container, { theme:'snow', placeholder:'계속 참고할 내용을 입력하세요 — 클립보드 이미지도 붙여넣을 수 있어요', modules:{ toolbar: tb } });
    const html = (m.html!=null && m.html!=='') ? memoToQuillHtml(m.html) : memoTextToHtml(m.body);
    q.clipboard.dangerouslyPasteHTML(html||'<p><br></p>');
    // 이미지: 툴바 버튼 + 클립보드 붙여넣기 모두 다운스케일 후 삽입
    const tbMod=q.getModule('toolbar');
    if(tbMod) tbMod.addHandler('image', ()=>{ const inp=document.createElement('input'); inp.type='file'; inp.accept='image/*'; inp.onchange=()=>{ const f=inp.files&&inp.files[0]; if(f) quillInsertImage(q,f); }; inp.click(); });
    q.root.addEventListener('paste', e=>{
      if(e.defaultPrevented||!q.isEnabled()) return;
      const items=(e.clipboardData&&e.clipboardData.items)||[];
      for(const it of items){ if(it.type&&it.type.indexOf('image/')===0){ const f=it.getAsFile&&it.getAsFile(); if(f){ e.preventDefault(); e.stopPropagation(); quillInsertImage(q,f); return; } } }
      quillPasteWebLink(q,e);
    }, true);
    // iOS 한글 키보드는 조합 이벤트 없이 '마지막 음절 지우기+새 음절 넣기'로 입력한다.
    // Quill이 Enter를 preventDefault로 가로채면 키보드는 Return을 모른 채 직전 음절을 계속 조합 중으로 여겨,
    // 다음 자모에서 새 줄까지 지우고 받침으로 붙인다(가나다⏎ㄹ → 가나다달). 문단과 목록·체크리스트 항목의 Enter를
    // 브라우저 기본 동작에 맡겨 키보드가 Return을 직접 처리하게 한다. 빈 항목 Enter(목록 해제)는 Quill이 처리한다.
    if(isIOS()){
      container.addEventListener('keydown', e=>{
        if(!iosNativeEnter(e, q)) return;
        e.stopPropagation(); // 캡처 단계에서 끊어 q.root의 Quill 키보드 리스너에 닿지 않게 한다(기본 동작은 유지)
      }, true);
      q.root.addEventListener('input', e=>{ if(e.inputType==='insertParagraph') uncheckClonedItem(q.root); });
    }
    // 초기 로드 후에 변경 추적(로드만으로 updatedAt 안 바뀌게)
    q.on('text-change', ()=>{
      m.html = (q.getSemanticHTML?q.getSemanticHTML():q.root.innerHTML);
      m.body = (q.getText()||'').replace(/\n+$/,'').trim();
      m.updatedAt=Date.now(); save(); refreshDates(); markSaved();
    });
  }
  function addMemo(){
    const fid=(memoFolderId!=='all'&&memoFolderId!=='trash')?memoFolderId:'';
    const m={id:uid(),title:'',body:'',html:'',color:'',folderId:fid,pinned:false,trashedAt:0,createdAt:Date.now(),updatedAt:Date.now()};
    if(!Array.isArray(state.memos)) state.memos=[];
    state.memos.push(m);
    editingMemoId=m.id;
    save(); render();
  }
  // 삭제 = 휴지통으로 이동(보관). 완전 삭제는 purgeMemo/emptyTrash에서 tombstone 처리.
  function delMemo(id){
    const m=(state.memos||[]).find(x=>x.id===id); if(!m) return;
    const prevTrashed=m.trashedAt||0, prevEdit=editingMemoId;
    m.trashedAt=Date.now(); m.updatedAt=Date.now();
    if(editingMemoId===id) editingMemoId=null;
    save(); render();
    toast('메모를 휴지통으로 옮겼습니다.', ()=>{
      const cur=(state.memos||[]).find(x=>x.id===id); if(!cur) return;
      cur.trashedAt=prevTrashed; cur.updatedAt=Date.now();
      if(prevEdit===id) editingMemoId=id;
      save(); render();
    });
  }
  // sortTasks·추천점수·describeEvent·isPastEvent·설치헬퍼는 logic.js로 분리됨

  // ---------- GTD 보드 (칸반: Inbox·다음행동·대기·언젠가) ----------
  const svgIco=id=>`<svg class="ico-sm" aria-hidden="true"><use href="#i-${id}"/></svg>`;
  const cic=id=>`<svg class="cic" aria-hidden="true"><use href="#i-${id}"/></svg>`; // 칩용 작은 라인 아이콘(장식)
  // 마감 칩 클래스 — 근접도에 따라 색 강도(dueLevel). overdue는 하위호환 유지.
  const dueCls=due=>{ const lv=dueLevel(due); return 'due'+(lv?' due-'+lv:'')+(lv==='over'?' overdue':''); };
  const GTD_COLS=[
    {status:'inbox', title:'Inbox', ico:svgIco('inbox')},
    {status:'next', title:'다음 할일', ico:svgIco('next')},
    {status:'waiting', title:'대기중 (위임)', ico:svgIco('waiting')},
    {status:'someday', title:'언젠가', ico:svgIco('someday')},
  ];
  function todayUndoAvailable(t){ return !!(t._todayPrev && t._todayPrev.setOn===todayStr() && t.due===todayStr() && t.status==='next'); }
  function moveTaskToday(t){
    if(t.due===todayStr() && t.status==='next') return;
    t._todayPrev={due:t.due||null,status:t.status||'next',completedAt:t.completedAt||null,setOn:todayStr()}; // 취소 시 기존 마감일과 GTD 열을 함께 복원
    t.due=todayStr(); t.completedAt=null; t.status='next';
  }
  function undoMoveTaskToday(t){
    if(!todayUndoAvailable(t)) return false;
    const prev=t._todayPrev; t.due=prev.due||null; t.status=prev.status||'next'; t.completedAt=prev.completedAt||null; delete t._todayPrev;
    return true;
  }
  function clearTodayUndoIfChanged(t,due,status){ if(t._todayPrev && (t.due!==due||t.status!==status)) delete t._todayPrev; }
  function closePopMenus(){ document.querySelectorAll('.teum-pop').forEach(p=>p.remove()); }
  function openPopMenu(anchorEl, title, items){
    closePopMenus();
    const pop=el(`<div class="teum-pop" role="menu">${title?`<div class="teum-pop-h">${esc(title)}</div>`:''}</div>`);
    items.forEach(it=>{
      const b=el(`<button type="button" role="menuitem"${it.item?fontAttr(it.item):''}><span class="${it.item?'teum-pop-item-label':''}">${esc(it.label)}</span>${it.sub?`<span class="pop-sub">${esc(it.sub)}</span>`:''}</button>`);
      b.onclick=e=>{ e.stopPropagation(); closePopMenus(); it.onClick(); };
      pop.appendChild(b);
    });
    document.body.appendChild(pop);
    const r=anchorEl?.getBoundingClientRect?.();
    if(r && (r.width||r.height)){
      const vw=window.innerWidth||800, vh=window.innerHeight||600;
      const left=Math.max(12, Math.min(r.left, vw-pop.offsetWidth-12));
      const top=r.bottom+6+pop.offsetHeight>vh ? Math.max(12, r.top-pop.offsetHeight-6) : r.bottom+6;
      pop.style.left=left+'px'; pop.style.top=top+'px';
    } else {
      pop.style.left='50%'; pop.style.top='35%'; pop.style.transform='translateX(-50%)';
    }
    const onOutside=e=>{ if(!pop.contains(e.target)){ closePopMenus(); document.removeEventListener('click',onOutside,true); } };
    setTimeout(()=>document.addEventListener('click',onOutside,true),0);
    return pop;
  }
  function openTop3Picker(slotIdx, ds, anchorEl){
    const arr=getTop3(ds);
    const cands=sortTasks(state.tasks.filter(t=>!isDone(t)&&(t.status==='next'||t.status==='inbox')&&!arr.includes(t.id)));
    const items=cands.slice(0,10).map(t=>({
      label:t.title,
      item:t,
      sub:t.due===ds?'오늘':(t.due?fmtDue(t.due):(t.estimate?t.estimate+'분':'')),
      onClick:()=>setTop3Slot(slotIdx, t.id, ds)
    }));
    items.push({ label:'＋ 새 할 일 추가', sub:'', onClick:()=>{ openTask(null); $('#f-due').value=ds; } });
    openPopMenu(anchorEl, `TOP ${slotIdx+1} 선택`, items);
  }
  function openSlotPicker(ds, startMin, anchorEl){
    const cands=sortTasks(state.tasks.filter(t=>!isDone(t)&&t.status==='next'&&(!t.block||t.block.date!==ds)));
    const items=cands.slice(0,8).map(t=>({
      label:t.title,
      item:t,
      sub:t.estimate?t.estimate+'분':'',
      onClick:()=>scheduleTask(t.id, startMin, ds)
    }));
    items.push({ label:`＋ ${minToHHMM(startMin)} 새 할 일 배치`, sub:'', onClick:()=>{
      openTask(null); $('#f-due').value=ds; $('#f-blockdate').value=ds; $('#f-blockstart').value=minToHHMM(startMin);
      const more=$('#taskMore'); if(more) more.open=true;
    }});
    items.push({ label:`＋ ${minToHHMM(startMin)} 일정 추가`, sub:'', onClick:()=>{
      openEvent(null,'once',ds); $('#ev-start').value=minToHHMM(startMin);
    }});
    openPopMenu(anchorEl, `${minToHHMM(startMin)}에 배치`, items);
  }
  function gtdCard(t){
    const pc=t.priority<=3?`p${t.priority}`:'';
    const card=el(`<div class="gtdb-card ${isOverdue(t.due)?'overdue':''}" draggable="true"${fontAttr(t)}>
      <div class="gc-title"><button class="gc-check ${pc}" title="완료 표시" aria-label="완료 표시"></button><span class="gc-t">${esc(t.title)}</span>${subBadgeHTML(t)}</div>
      <div class="gc-meta"></div>
    </div>`);
    const meta=card.querySelector('.gc-meta');
    if(t.due) meta.appendChild(el(`<span class="chip ${dueCls(t.due)}">${cic('cal')} ${fmtDue(t.due)}${t.dueTime?' '+t.dueTime:''}</span>`));
    if(t.estimate) meta.appendChild(el(`<span class="chip">${cic('clock')} ${t.estimate}분</span>`));
    if(t.weight) meta.appendChild(el(`<span class="chip">${t.weight==='focus'?'집중':'가벼움'}</span>`));
    if(t.repeat) meta.appendChild(el(`<span class="chip">${cic('repeat')} ${({daily:'매일',weekly:'매주',monthly:'매월'})[t.repeat]}</span>`));
    if(t.projectId){ const p=state.projects.find(x=>x.id===t.projectId); if(p) meta.appendChild(el(`<span class="chip"><span class="proj-color" style="background:${p.color}"></span>${esc(p.name)}</span>`)); }
    (t.tags||[]).slice(0,2).forEach(tag=>meta.appendChild(el(`<span class="chip tag">${esc(tag)}</span>`)));
    card.addEventListener('dragstart',e=>{dragOffsetMin=0;e.dataTransfer.setData('text/plain',t.id);card.classList.add('dragging');});
    card.addEventListener('dragend',()=>card.classList.remove('dragging'));
    card.querySelector('.gc-check').onclick=e=>{ e.stopPropagation(); toggleDone(t.id); };
    card.querySelector('.gc-title').addEventListener('click',()=>openTask(t.id));
    // 터치 기기용 상태 이동 메뉴
    const moveBtn=el(`<button class="iconbtn gc-move" title="열 이동" aria-label="열 이동">⇄</button>`);
    moveBtn.onclick=e=>{
      e.stopPropagation();
      const opts=GTD_COLS.filter(c=>c.status!==t.status).map(c=>({
        label:c.title+'(으)로 이동',
        onClick:()=>{
          const due=t.due, prevSt=t.status;
          t.status=c.status; clearTodayUndoIfChanged(t,due,prevSt); t.updatedAt=Date.now();
          save(); renderGtdBoard(); renderSidebarCounts();
        }
      }));
      openPopMenu(moveBtn, '상태 이동', opts);
    };
    card.querySelector('.gc-title').appendChild(moveBtn);
    // 모바일(터치)엔 드래그가 없음 → 원탭으로 오늘 지정. 방금 옮긴 카드는 같은 자리에서 다시 눌러 복원한다.
    const canUndoToday=todayUndoAvailable(t);
    if(t.due!==todayStr() || canUndoToday){
      const label=canUndoToday?'오늘 할 일 취소':'오늘 할 일로';
      const b=el(`<button class="iconbtn gc-today ${canUndoToday?'on':''}" title="${label}" aria-label="${label}" aria-pressed="${canUndoToday?'true':'false'}">${cic(canUndoToday?'back':'today')}</button>`);
      b.onclick=e=>{ e.stopPropagation();
        const undone=undoMoveTaskToday(t); if(!undone) moveTaskToday(t); t.updatedAt=Date.now();
        save(); renderGtdBoard(); renderSidebarCounts();
        toast(undone?'오늘 할 일 지정을 취소했어요':'오늘 할 일에 추가했어요. 같은 버튼을 다시 누르면 취소됩니다.');
      };
      card.querySelector('.gc-title').appendChild(b);
    }
    return card;
  }
  function renderGtdBoard(){
    $('#viewTitle').textContent='GTD 보드';
    $('#viewSub').textContent='수집함을 분류하고 다음 할일을 정리하세요';
    document.querySelectorAll('.nav').forEach(n=>n.classList.toggle('active',n.dataset.view==='gtdboard'));
    content.innerHTML='';
    const board=el(`<div class="gtdb"></div>`);
    GTD_COLS.forEach(col=>{
      const tasks=sortTasks(state.tasks.filter(t=>!isDone(t)&&t.status===col.status));
      const c=el(`<div class="gtdb-col">
        <div class="gtdb-head"><span>${col.ico} ${col.title}</span><span class="count">${tasks.length||''}</span></div>
        <div class="quickadd gtdb-add"><span>${cic('plus')}</span><input placeholder="빠른 추가" /></div>
        <div class="gtdb-cards"></div>
      </div>`);
      const cards=c.querySelector('.gtdb-cards');
      if(!tasks.length) cards.appendChild(el(`<div class="note" style="padding:8px 2px">비어 있음</div>`));
      tasks.forEach(t=>cards.appendChild(gtdCard(t)));
      const inp=c.querySelector('input');
      inp.addEventListener('keydown',e=>{ if(isEnterKey(e)&&inp.value.trim()){ quickAdd(inp.value.trim(), col.status); inp.value=''; renderGtdBoard(); } });
      // 카드 드롭 → 상태 변경
      c.addEventListener('dragover',e=>{e.preventDefault();c.classList.add('gtdb-drop');});
      c.addEventListener('dragleave',e=>{ if(e.target===c) c.classList.remove('gtdb-drop'); });
      c.addEventListener('drop',e=>{e.preventDefault();c.classList.remove('gtdb-drop');
        const id=e.dataTransfer.getData('text/plain'); const t=state.tasks.find(x=>x.id===id);
        if(t && (t.status!==col.status || isDone(t))){ const due=t.due,status=t.status; if(isDone(t)) t.completedAt=null; t.status=col.status; clearTodayUndoIfChanged(t,due,status); t.updatedAt=Date.now(); save(); renderGtdBoard(); renderSidebarCounts(); }
      });
      board.appendChild(c);
    });
    content.appendChild(board);
  }

  function quickAddBar(){
    const bar=el(`<div class="quickadd">
      <span>${cic('plus')}</span>
      <input id="quickInput" placeholder="빠른 추가 — 예) 보고서 작성 30분 !1 @연구 #논문 투고 내일" />
      <span class="hint">소요(15분) · !우선순위 · @태그 · #프로젝트 · 날짜</span>
    </div>`);
    const input=bar.querySelector('#quickInput');
    input.addEventListener('keydown', e=>{ if(isEnterKey(e) && input.value.trim()){ quickAdd(input.value.trim()); input.value=''; } });
    return bar;
  }

  function quickAdd(raw, forceStatus){
    const parsed=parseQuickAdd(raw, state.projects, todayStr());
    let {title,priority,prioSet,tags,projectId,due}=parsed;
    let status= forceStatus || (currentView==='inbox'?'inbox':'next');
    if(!title) return;
    // contextual defaults from current view (forceStatus가 있으면 그것 우선)
    if(!forceStatus){
      if(currentView==='waiting') status='waiting';
      if(currentView==='someday') status='someday';
    }
    if(currentView==='today' && !due) due=todayStr();
    if(currentFilter&&currentFilter.type==='project') projectId=currentFilter.value;
    if(currentFilter&&currentFilter.type==='tag') tags.push(currentFilter.value);
    // 자동 규칙: 최종 제목에 등록 키워드가 있으면 빈 값만 비파괴적으로 채운다(직접 지정한 값은 유지).
    const auto=matchAutoRule(title, state.settings.autoRules||[]);
    if(!prioSet && auto.priority!=null) priority=auto.priority;
    const estimate = parsed.estimate!=null ? parsed.estimate : (auto.estimate!=null ? auto.estimate : null);
    const weight = auto.weight!=null ? auto.weight : null;
    state.tasks.push({id:uid(),title,notes:'',status,priority,tags:[...new Set(tags)],projectId,due,dueTime:null,repeat:null,estimate,weight,font:null,subtasks:[],block:null,createdAt:Date.now(),updatedAt:Date.now(),completedAt:null});
    save(); render();
  }

  function taskRow(t){
    const pc = t.priority<=3?`p${t.priority}`:'';
    const done=isDone(t);
    const node=el(`<div class="task ${done?'done':''}" draggable="true"${fontAttr(t)}>
      <button class="check ${pc}">${done?'✓':''}</button>
      <div class="task-body">
        <div class="task-title"></div>
        <div class="task-meta"></div>
      </div>
      <div class="task-actions">
        ${done?'':`<button class="iconbtn" data-act="pomo" title="뽀모도로 시작">${svgIco('pomo')}</button>`}
        <button class="iconbtn" data-act="edit" title="편집">${svgIco('note')}</button>
        <button class="iconbtn" data-act="del" title="삭제">${svgIco('trash')}</button>
      </div>
    </div>`);
    node.querySelector('.task-title').textContent=t.title;
    const sb=subBadgeEl(t); if(sb) node.querySelector('.task-title').appendChild(sb);
    const meta=node.querySelector('.task-meta');
    if(t.projectId){ const p=state.projects.find(x=>x.id===t.projectId); if(p) meta.appendChild(el(`<span class="chip"><span class="proj-color" style="background:${p.color}"></span>${esc(p.name)}</span>`)); }
    if(t.due) meta.appendChild(el(`<span class="chip ${dueCls(t.due)}">${cic('cal')} ${fmtDue(t.due)}${t.dueTime?' '+t.dueTime:''}</span>`));
    if(t.repeat) meta.appendChild(el(`<span class="chip">${cic('repeat')} ${({daily:'매일',weekly:'매주',monthly:'매월'})[t.repeat]}</span>`));
    if(t.block){ meta.appendChild(el(`<span class="chip block">${cic('clock')} ${t.block.date===todayStr()?'오늘 ':''}${minToHHMM(t.block.start)}</span>`)); }
    if(t.estimate){ meta.appendChild(el(`<span class="chip">${cic('clock')} ${t.estimate}분</span>`)); }
    const sc=sessionsForTask(t.id); if(sc) meta.appendChild(el(`<span class="chip pomo">${cic('pomo')} ${sc}</span>`));
    (t.tags||[]).forEach(tag=>{ const c=el(`<span class="chip tag">${esc(tag)}</span>`); c.addEventListener('click',e=>{e.stopPropagation();setView('tag',{type:'tag',value:tag});}); meta.appendChild(c); });

    node.querySelector('.check').addEventListener('click',e=>{e.stopPropagation();toggleDone(t.id);});
    node.querySelector('[data-act="pomo"]')?.addEventListener('click',e=>{e.stopPropagation();startPomoForTask(t.id);});
    node.querySelector('[data-act="edit"]').addEventListener('click',e=>{e.stopPropagation();openTask(t.id);});
    node.querySelector('[data-act="del"]').addEventListener('click',e=>{e.stopPropagation();delTask(t.id);});
    node.querySelector('.task-title').addEventListener('click',()=>openTask(t.id));
    // drag to schedule
    node.addEventListener('dragstart',e=>{dragOffsetMin=0;e.dataTransfer.setData('text/plain',t.id);node.classList.add('dragging');});
    node.addEventListener('dragend',()=>node.classList.remove('dragging'));
    return node;
  }

  // 반복 할 일: 완료 시 다음 회차를 자동 생성. 생성된 id 반환(실행 취소용).
  function spawnRepeat(t){
    const anchor=(t.due && t.due>=todayStr())?t.due:todayStr(); // 밀린 반복은 오늘 기준으로 다음 회차
    const due=nextRepeatDate(t.repeat, anchor); if(!due) return null;
    if(state.tasks.some(next=>next.repeatFrom===t.id)) return null;
    const n={...t, id:uid(), repeatFrom:t.id, status:t._prev||'next', due, block:null, completedAt:null, createdAt:Date.now(), updatedAt:Date.now()};
    delete n._prev;
    if(n.subtasks&&n.subtasks.length) n.subtasks=n.subtasks.map(s=>({...s, id:uid(), done:false})); // 체크리스트 초기화
    state.tasks.push(n); return n.id;
  }
  function toggleDone(id){
    const t=state.tasks.find(x=>x.id===id); if(!t) return;
    if(isDone(t)){ t.status = t._prev||'next'; t.completedAt=null; t.updatedAt=Date.now(); save(); render(); return; }
    t._prev=t.status; t.status='done'; t.completedAt=Date.now();
    const nid=t.repeat?spawnRepeat(t):null;
    t.updatedAt=Date.now(); save(); render();
    const next=nid?state.tasks.find(x=>x.id===nid):null;
    toast(next?`완료 — 다음 회차 ${fmtDue(next.due)}`:'완료', ()=>{ // 실행 취소: 미완료 복원 + 생성 회차 회수
      t.status=t._prev||'next'; t.completedAt=null; t.updatedAt=Date.now();
      if(nid){ state.tasks=state.tasks.filter(x=>x.id!==nid); if(!state.deletions)state.deletions={}; state.deletions[nid]=Date.now(); }
      save(); render();
    });
  }
  function delTask(id){
    const t=state.tasks.find(x=>x.id===id);
    state.tasks=state.tasks.filter(x=>x.id!==id);
    if(!state.deletions)state.deletions={}; state.deletions[id]=Date.now(); // tombstone(동기화 병합용)
    save(); render();
    if(t) toast(`'${t.title.length>18?t.title.slice(0,18)+'…':t.title}' 삭제됨`, ()=>{ // 실행 취소: 복원 + tombstone 해제
      delete state.deletions[id]; t.updatedAt=Date.now(); state.tasks.push(t); save(); render();
    });
  }

  // ---------- 다이어리 ----------
  let diaryDate=todayStr(), diaryFocus=false, diaryGesture=null, inkClipboard=null;
  window.addEventListener('pagehide',()=>diaryGesture?.interrupt?.());
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden) diaryGesture?.interrupt?.();
  });
  // 캡처가 풀리거나 실패하면 마지막 이동과 종료가 SVG 밖으로 전달될 수 있다.
  for(const type of ['pointermove','pointerup','pointercancel']) document.addEventListener(type,e=>{
    if(diaryGesture?.outside && e.pointerType==='pen' && !e.target.closest?.('.diary-ink')) diaryGesture.outside(e);
  },true);
  const diaryModes={month:'월간',week:'주간',day:'일간'};
  const lastDiaryMode=localStorage.getItem('flowdo.diaryMode');
  let diaryMode=Object.prototype.hasOwnProperty.call(diaryModes,lastDiaryMode)?lastDiaryMode:'week';
  const diaryTools={select:'선택 및 이동',lasso:'올가미',pen:'펜',marker:'형광펜',eraser:'지우개',color:'색상과 굵기',sticker:'스티커',undo:'실행 취소',redo:'다시 실행'};
  function penSetting(key,fallback,min,max){
    const n=Number(localStorage.getItem('flowdo.diary.'+key));
    return n>=min&&n<=max?n:fallback;
  }
  function savePenSetting(key,value){
    try{ localStorage.setItem('flowdo.diary.'+key,value); }
    catch(_){ toast('필기 도구 설정을 저장할 수 없습니다. 저장 공간을 확인하세요.'); return false; }
    return true;
  }
  function penColor(tool,fallback){
    const color=localStorage.getItem('flowdo.diary.'+tool+'Color');
    return validDiaryColor(color)?color.toLowerCase():fallback;
  }
  function savedPenColors(){
    try{
      const colors=JSON.parse(localStorage.getItem('flowdo.diary.colors'));
      if(Array.isArray(colors)) return [...new Set(colors.filter(validDiaryColor).map(c=>c.toLowerCase()))];
    }catch(_){}
    return [];
  }
  const palmSetting=localStorage.getItem('flowdo.diary.penOnly');
  const tabletPen=/ipad/i.test(navigator.userAgent)||(/macintosh/i.test(navigator.userAgent)&&navigator.maxTouchPoints>1);
  const diaryPen={tool:'select',pen:penColor('pen','#173864'),marker:penColor('marker','#f8d439'),erase:'stroke',
    eraserSize:penSetting('eraserSize',20,6,60),
    width:penSetting('penWidth',2.5,1,10),markerWidth:penSetting('markerWidth',17.5,4,32),
    penOnly:palmSetting===null?tabletPen:palmSetting==='1',
    pressure:localStorage.getItem('flowdo.diary.pressure')==='1'};
  const diaryArt={'deco-star':'별','deco-cafe':'커피','deco-check':'체크','deco-sun':'해','deco-tape':'테이프','deco-heart':'하트','deco-book':'책','deco-tree':'트리',
    'deco-flower':'꽃','deco-moon':'초승달','deco-cloud':'구름','deco-rainbow':'무지개',
    'deco-leaf':'잎사귀','deco-mountain':'산','deco-pencil':'연필','deco-calendar':'달력',
    'deco-clock':'시계','deco-envelope':'편지봉투','deco-pin':'위치 핀','deco-camera':'카메라',
    'deco-plane':'비행기','deco-gift':'선물','deco-cat':'고양이','deco-music':'음악'};
  const diaryEmojiGroups={
    '기본':'⭐ ☕ 🌿 📌 ✅ ❤️ 😊 🎯 💡 ✈️ 📚 🎂 ☀️ 🎄 🎵 ✨ 🏆 💯 📝 📅 🕒 💌 📍 🎁'.split(' '),
    '기분':'😀 😄 😆 😂 🥰 😍 🤗 😎 🤓 🤔 🫠 😴 😮 😢 😭 😡 😅 🥹 🥳 👍 👏 💪 🙏 💕'.split(' '),
    '일상':'💻 📖 🖊️ 📎 🔖 ⏰ 📷 🎧 🎨 🎬 🎤 🧘 🏃 🚲 🚗 🚆 🏠 🏫 🏥 🛒 🍎 🍰 🍜 🍵'.split(' '),
    '자연':'🌸 🌷 🌻 🌼 🌹 🌱 🍀 🌵 🍁 🍂 🌈 ☁️ 🌧️ ❄️ 🌙 🌊 🐶 🐱 🐰 🐻 🐼 🐥 🦋 🐳'.split(' ')
  };
  const diaryEmoji=Object.values(diaryEmojiGroups).flat();
  const isInkTool=(tool=diaryPen.tool)=>tool==='pen'||tool==='marker';
  const isWriting=(tool=diaryPen.tool)=>isInkTool(tool)||tool==='eraser'||tool==='lasso';
  function diaryTextLocked(node){
    const target=node?.nodeType===1?node:node?.parentElement;
    return target?.closest('.diary.writing') && !target.closest('.diary-popup');
  }
  // 손을 먼저 댄 경우 필기 모드에 들어간 뒤에도 브라우저의 선택 영역이 생길 수 있다.
  function clearDiarySelection(){
    if(currentView!=='diary'||!isWriting()) return;
    const selection=window.getSelection();
    if(selection && !selection.isCollapsed && (diaryTextLocked(selection.anchorNode)||diaryTextLocked(selection.focusNode)))
      selection.removeAllRanges();
  }
  document.addEventListener('selectionchange',clearDiarySelection);
  function setDiaryTextLock(book,writing){
    book.classList.toggle('writing',writing);
    if(writing){
      const note=book.querySelector('#diaryNote');
      if(note.selectionStart!==note.selectionEnd) note.setSelectionRange(note.selectionEnd,note.selectionEnd);
      if(book.querySelector('.diary-scroll').contains(document.activeElement)) document.activeElement.blur();
      clearDiarySelection();
    }
    // SVG 아래의 글자와 입력란만 잠가 펜 이벤트와 도구 조작은 그대로 둔다.
    for(const node of book.querySelectorAll('.diary-content > *, .diary-ink-links')) node.toggleAttribute('inert',writing);
  }
  function findInkLinkTarget(link){
    if(!link) return null;
    if(link.targetType==='event') return (state.events||[]).find(x=>x.id===link.targetId)||null;
    return (state.tasks||[]).find(x=>x.id===link.targetId)||null;
  }
  function activePeriodInkLinks(periodKey){
    return (state.diaryAnchors||[])
      .filter(l=>l&&l.periodKey===periodKey)
      .map(link=>{ const target=findInkLinkTarget(link); return target?{link,target}:null; })
      .filter(Boolean);
  }
  function hiddenInkIdsForPeriod(periodKey){
    const out=new Set();
    for(const {link} of activePeriodInkLinks(periodKey)){
      if(link.display==='font') for(const id of (link.strokeIds||[])) out.add(id);
    }
    return out;
  }
  function findLassoInkLink(periodKey,side,ids){
    if(!ids||!ids.length) return null;
    const set=new Set(ids);
    for(const entry of activePeriodInkLinks(periodKey)){
      if(entry.link.side===side && (entry.link.strokeIds||[]).some(id=>set.has(id))) return entry;
    }
    return null;
  }
  function hasUnmovedDayTimelineInkLink(ds,item,isEvent){
    if(!item) return false;
    const pk='day:'+ds, tt=isEvent?'event':'task';
    return (state.diaryAnchors||[]).some(l=>l.periodKey===pk && l.side===0 && l.targetType===tt && l.targetId===item.id &&
      l.display==='ink' && !inkLinkScheduleState(l,item).moved);
  }
  function diaryPopup(html,position=''){
    const popup=el(`<div class="diary-popup ${position}">${html}</div>`);
    $('.diary').appendChild(popup);
    return popup;
  }
  function diaryPlan(view,ds=diaryDate){
    planDate=ds; miniMonth=ds.slice(0,8)+'01'; planView=view;
    localStorage.setItem('flowdo.planview',view);
    setView('plan');
  }
  function goDiary(ds,mode=diaryMode){
    diaryDate=ds; diaryMode=mode;
    localStorage.setItem('flowdo.diaryMode',mode);
    if(currentView==='diary') renderDiary(); else setView('diary');
  }
  function renderDiary(){
    diaryGesture?.interrupt?.();
    diaryGesture=null;
    const period=diaryPeriod(diaryMode,diaryDate), ws=startOfWeekDS(diaryDate);
    const samePage=$('.diary')?.dataset.period===period.key;
    const old=samePage?$('.diary-scroll'):null;
    const scroll=old?{scale:+old.dataset.scale,left:old.scrollLeft,top:old.scrollTop}:null;
    const title=period.name+' 다이어리';
    $('#viewTitle').textContent=title;
    $('#viewSub').textContent='';
    const book=el(`<section class="diary diary-view-${diaryMode}${diaryFocus?' expanded':''}" data-period="${period.key}" aria-label="${title}">
      <header class="diary-bar">
        <button class="diary-brand" aria-label="앱 메뉴 열기" title="앱 메뉴 열기"><img src="icons/logo-symbol-tight.svg" alt=""><span>TEUM</span></button>
        <div class="diary-tabs">
          ${Object.entries(diaryModes).map(([mode,label])=>`<button data-mode="${mode}"${diaryMode===mode?' aria-current="page"':''}>${label}</button>`).join('')}
        </div>
        <div class="diary-actions">
          <button class="diary-pomo-mini" id="diaryPomoMini" ${pomo.running?'':'hidden'} aria-label="뽀모도로로 이동">${svgIco('pomo')}<span>${pomo.running?fmtClock(pomo.remaining):''}</span></button>
          <button class="diary-ink-badge" id="diaryInkBadge" title="필기 동기화 설정" aria-label="필기 동기화 상태"><span></span></button>
          <button id="diaryBarPrev" class="diary-bar-nav" aria-label="이전 ${period.unit}로 이동" title="이전 ${period.unit}">${svgIco('back')}</button>
          <button id="diaryToday">오늘</button>
          <button id="diaryBarNext" class="diary-bar-nav" aria-label="다음 ${period.unit}로 이동" title="다음 ${period.unit}">${svgIco('back')}</button>
          <button class="diary-expand" aria-label="넓게 보기">${svgIco('expand')}</button>
          <button id="diaryMore" aria-label="다이어리 메뉴">${svgIco('more')}</button>
        </div>
      </header>
      <div class="diary-scroll"><div class="diary-spread">
        <section class="diary-sheet diary-left" aria-label="${diaryMode==='month'?'월간 달력':diaryMode==='week'?'주간 일정':'시간표'}">
          <div class="diary-paper"><div class="diary-content">
          <div class="diary-head">
            <button id="diaryPrev" aria-label="이전 ${period.unit}">${svgIco('back')}</button>
            <button class="diary-range" title="날짜 선택"><span>${period.year}</span><strong>${period.label}</strong></button>
            <button id="diaryNext" aria-label="다음 ${period.unit}">${svgIco('back')}</button>
          </div>
          <div class="diary-days"></div>
          </div><div class="diary-ink-links"></div></div>
        </section>
        <section class="diary-sheet diary-right" aria-label="${diaryMode==='day'?'목표, 할 일, 메모':'목표와 메모'}">
          <div class="diary-paper"><div class="diary-content">
          <div class="diary-goals"><h2>${period.goal} 목표</h2><div class="diary-list"></div>
            <button class="diary-add">${svgIco('plus')} 목표 추가</button>
          </div>
          ${diaryMode==='day'?`<div class="diary-todos"><h2>할 일 <button aria-label="할 일 추가">${svgIco('plus')}</button></h2><div class="diary-list"></div></div>`:''}
          <div class="diary-memo"><h2>메모</h2><textarea id="diaryNote" aria-label="${title} 메모" spellcheck="false"></textarea></div>
          </div><div class="diary-ink-links"></div></div>
        </section>
      </div></div>
      <div class="diary-dock"><div class="diary-tools" role="toolbar" aria-label="필기 도구">
        ${Object.entries(diaryTools).map(([k,label])=>`<button data-tool="${k}" title="${label}" aria-label="${label}">${k==='color'?'<i></i>':svgIco(k)}</button>`).join('')}
        <span class="diary-lasso-info" role="status"></span>
        <button class="diary-lasso-register" title="일정이나 할 일로 등록" aria-label="선택한 필기를 일정이나 할 일로 등록">등록</button>
        <button class="diary-lasso-transform" hidden>크기·회전</button>
        <button class="diary-lasso-copy">복사</button>
        <button class="diary-lasso-paste" aria-pressed="false" hidden>붙여넣기</button>
        <button class="diary-lasso-delete">삭제</button>
        <button class="diary-lasso-done">완료</button>
      </div><div class="diary-zoom" role="group" aria-label="지면 확대와 축소">
        <button class="diary-zoom-out" aria-label="지면 축소">−</button>
        <button class="diary-zoom-reset" aria-label="원래 크기로 보기">100%</button>
        <button class="diary-zoom-in" aria-label="지면 확대">＋</button>
      </div></div>
    </section>`);
    content.replaceChildren(book);
    const q=s=>book.querySelector(s);
    q('.diary-brand').onclick=openSidebar;
    q('#diaryPomoMini').onclick=()=>setView('pomodoro');
    q('#diaryInkBadge').onclick=()=>{
      if(inkJob?.error){ requestInkSync(); toast('필기 동기화를 다시 시도합니다.'); return; }
      setView('settings'); $('#inkSync')?.scrollIntoView?.({block:'center'}); $('#inkSync')?.focus();
    };
    q('#diaryBarPrev').onclick=()=>goDiary(diaryShift(diaryMode,diaryDate,-1));
    q('#diaryBarNext').onclick=()=>goDiary(diaryShift(diaryMode,diaryDate,1));
    q('#diaryToday').onclick=()=>goDiary(todayStr());
    q('#diaryPrev').onclick=()=>goDiary(diaryShift(diaryMode,diaryDate,-1));
    q('#diaryNext').onclick=()=>goDiary(diaryShift(diaryMode,diaryDate,1));
    q('.diary-range').onclick=()=>{
      const box=diaryPopup(`<label>날짜 선택 <input type="date" value="${diaryDate}"></label>`,'date-picker');
      const input=box.querySelector('input');
      input.onchange=()=>{ if(input.value && input.value.length===10) goDiary(input.value); };
      input.focus();
    };
    book.querySelectorAll('[data-mode]').forEach(btn=>btn.onclick=()=>goDiary(diaryDate,btn.dataset.mode));
    const toolsTop=localStorage.getItem('flowdo.diary.toolsTop');
    book.classList.toggle('tools-top',toolsTop===null?tabletPen:toolsTop==='1');
    q('.diary-expand').onclick=()=>{ diaryFocus=true; book.classList.add('expanded'); };
    const restore=el(`<button class="diary-restore" aria-label="넓게 보기 종료">${svgIco('shrink')}</button>`);
    restore.onclick=()=>{ diaryFocus=false; book.classList.remove('expanded'); };
    book.appendChild(restore);
    q('#diaryMore').onclick=()=>{
      const top=book.classList.contains('tools-top');
      const menu=diaryPopup(`<button>${svgIco('menu')} 앱 메뉴</button><button>${svgIco('plus')} 새 할 일</button>
        <button>${svgIco('plan')} ${period.name} 타임박스</button><button>${svgIco('week')} 주간 리뷰</button>
        <button id="diaryPdf" ${diaryPage?.ready&&!pdfBusy?'':'disabled'}>${svgIco('download')} ${period.name} PDF 저장</button>
        <button id="diaryMoveTools">${svgIco('pen')} 필기 도구 ${top?'아래':'위'}로 이동</button>
        <button>${svgIco('guide')} 필기 사용법</button><button>${svgIco('settings')} 필기 동기화 설정</button>`,'diary-menu');
      const actions=[openSidebar,()=>newDiaryTask(diaryMode==='day'?diaryDate:null),()=>diaryPlan(diaryMode),()=>{weekReviewStart=ws; setView('weekreview');},()=>exportDiaryPdf(book,period),()=>{
        book.classList.toggle('tools-top',!top);
        savePenSetting('toolsTop',top?'0':'1');
      },diaryHelp,()=>{
        setView('settings'); $('#inkSync').scrollIntoView?.({block:'center'}); $('#inkSync').focus();
      }];
      menu.querySelectorAll('button').forEach((btn,i)=>btn.onclick=()=>{ menu.remove(); actions[i](); });
    };
    if(diaryMode==='month') renderDiaryMonth(q('.diary-days'));
    else if(diaryMode==='day') renderDiaryDay(book,diaryDate);
    else for(let n=0;n<7;n++) q('.diary-days').appendChild(diaryDay(addDaysDS(ws,n)));
    renderDiaryGoals(book,period);
    const note=q('#diaryNote'), noteId='dn:'+period.key;
    note.value=state.diaryNotes.find(item=>item.id===noteId)?.text||'';
    note.oninput=()=>{
      let item=state.diaryNotes.find(x=>x.id===noteId);
      if(!item){ item={id:noteId}; state.diaryNotes.push(item); }
      // 빈 값도 동기화해야 다른 기기의 이전 메모가 되살아나지 않는다.
      item.text=note.value; item.updatedAt=Math.max(Date.now(),(item.updatedAt||0)+1);
      save(); // 입력 중엔 기존 textarea와 IME 조합을 유지한다.
    };
    mountDiaryInk(book,period.key,scroll);
  }
  function mountDiaryZoom(book,old,beginPinch,cancelTouch,canPinchLasso){
    const q=s=>book.querySelector(s), view=q('.diary-scroll'), spread=q('.diary-spread');
    const minus=q('.diary-zoom-out'), plus=q('.diary-zoom-in'), reset=q('.diary-zoom-reset');
    const fingers=new Map();
    let scale=1, start=null, palmUntil=0, penInterrupted=false;
    // 지면의 글자 배치는 유지하고 SVG는 확대된 크기에서 직접 그린다.
    function zoom(value,left,top){
      scale=Math.min(3,Math.max(1,value));
      view.dataset.scale=scale;
      spread.style.setProperty('--diary-scale',scale);
      minus.disabled=scale===1; plus.disabled=scale===3;
      reset.textContent=Math.round(scale*100)+'%';
      view.scrollLeft=left; view.scrollTop=top;
    }
    function step(value){
      if(diaryGesture||start) return;
      const ratio=Math.min(3,Math.max(1,value))/scale;
      const x=view.clientWidth/2,y=view.clientHeight/2;
      zoom(value,(view.scrollLeft+x)*ratio-x,(view.scrollTop+y)*ratio-y);
    }
    minus.onclick=()=>step(scale-.25);
    plus.onclick=()=>step(scale+.25);
    reset.onclick=()=>step(1);
    zoom(old?.scale||1,old?.left||0,old?.top||0);
    function zoomPage(p){
      const rect=view.getBoundingClientRect(), initial=scale, left=view.scrollLeft, top=view.scrollTop;
      const x=(left+p.x-rect.left)/scale,y=(top+p.y-rect.top)/scale;
      const began=performance.now();
      let moving=false;
      return {
        move(pair){
          // 펜을 쥔 손이 닿을 때 생기는 작은 흔들림은 확대 동작으로 보지 않는다.
          if(!moving && diaryPen.tool!=='select' && (!p.distance||Math.abs(pair.distance-p.distance)<6) &&
            Math.hypot(pair.x-p.x,pair.y-p.y)<6) return;
          if(!moving && isWriting()) q('.diary-popup')?.remove();
          moving=true;
          if(!p.distance){
            view.scrollLeft=left+p.x-pair.x;
            view.scrollTop=top+p.y-pair.y;
            return;
          }
          const next=Math.min(3,Math.max(1,initial*pair.distance/p.distance));
          zoom(next,x*next-pair.x+rect.left,y*next-pair.y+rect.top);
        },
        interrupt(palm){
          if(moving && (palm||performance.now()-began<220)) zoom(initial,left,top);
        }
      };
    }
    const penBusy=guard=>diaryGesture?.kind==='pen'||((guard||penInterrupted)&&performance.now()<palmUntil);
    const panOnly=()=>diaryPen.penOnly && (isInkTool()||diaryPen.tool==='eraser');
    function startPan(){
      const [x,y]=fingers.values().next().value;
      start=zoomPage({x,y});
      book.classList.add('zooming');
    }
    function resetFingers(palm=false){
      start?.interrupt?.(palm);
      start?.finish?.(false);
      start=null;
      fingers.clear();
      book.classList.remove('zooming');
      cancelTouch();
    }
    // 손바닥이 펜보다 먼저 도구 모음에 닿은 뒤 늦게 떨어져도 버튼이 눌리지 않게 한다.
    const held=new Map(),blocked=new WeakSet();
    const control=e=>e.target.closest('button,label,input,select');
    function penStart(){
      for(const touch of held.values()) touch.ignore=true;
      resetFingers();
    }
    function penEnd(done){
      penInterrupted=!done;
      palmUntil=performance.now()+(diaryPen.penOnly?360:240);
    }
    function reject(e){
      if(e.cancelable) e.preventDefault();
      e.stopPropagation();
    }
    for(const type of ['selectstart','contextmenu','dragstart']) book.addEventListener(type,e=>{
      if(diaryTextLocked(e.target)) reject(e);
    },true);
    book.addEventListener('pointerdown',e=>{
      if(view.contains(e.target)) return;
      const target=control(e);
      if(!target) return;
      if(e.pointerType==='pen' && e.button===0 && isWriting()){
        // 앞 획의 종료가 오지 않아도 새로 펜을 대서 도구를 바꿀 수 있어야 한다.
        if(diaryGesture?.kind==='pen') diaryGesture.interrupt?.();
        for(const touch of held.values()) touch.ignore=true;
      }
      blocked.delete(target);
      if(!isWriting()||e.pointerType!=='touch') return;
      const touch={target,ignore:penBusy(diaryPen.penOnly)||diaryPalm(e)};
      held.set(e.pointerId,touch);
      if(touch.ignore) reject(e);
    },true);
    for(const type of ['pointermove','pointerup','pointercancel','lostpointercapture']) book.addEventListener(type,e=>{
      if(e.pointerType!=='touch') return;
      const touch=held.get(e.pointerId);
      if(!touch) return;
      if(diaryPalm(e)) touch.ignore=true;
      if(type!=='pointermove') held.delete(e.pointerId);
      if(touch.ignore){
        if(type==='pointerup') blocked.add(touch.target);
        reject(e);
      }
    },true);
    book.addEventListener('click',e=>{
      if((e.detail!==0&&blocked.delete(control(e))) || (diaryGesture?.kind==='pen'&&isWriting()) || diaryGesture?.tool==='lasso'){
        reject(e); return;
      }
      if(e.target.closest('.diary-popup,.diary-ink')) return;
      const popup=q('.diary-popup');
      if(!popup) return;
      const tool=e.target.closest('button[data-tool]')?.dataset.tool;
      popup.remove();
      // 같은 도구를 다시 눌렀을 때 클릭 핸들러가 설정창을 곧바로 열지 않게 한다.
      if(tool && (popup.dataset.panel===tool || (tool==='color'&&popup.classList.contains('diary-pen-options')))) reject(e);
    },true);
    view.addEventListener('pointerdown',e=>{
      const writing=isWriting();
      if(e.pointerType==='pen' && (writing||e.button===5) && (e.button===0||e.button===5)){
        // 손바닥이 펜보다 먼저 닿았어도 펜에 우선권을 준다. 남은 접촉은 다시 세지 않는다.
        penStart();
        return;
      }
      if(e.pointerType!=='touch') return;
      // 정상적으로 펜을 뗀 뒤 새로 닿은 손은 바로 받는다. 기존 접촉은 penStart에서 제외했다.
      const lasso=diaryPen.tool==='lasso';
      if(writing && (penBusy(lasso)||diaryPalm(e)||(lasso && diaryPen.penOnly && !canPinchLasso()))){
        reject(e); return;
      }
      if(fingers.size>=2 || (book.classList.contains('zooming')&&!panOnly()) || (diaryGesture&&diaryGesture.kind!=='touch')) return;
      fingers.set(e.pointerId,[e.clientX,e.clientY]);
      if(fingers.size===1){
        if(panOnly()){ startPan(); e.preventDefault(); }
        return;
      }
      const points=[...fingers.values()], p=diaryFingerPair(...points);
      const pinch=beginPinch(p,e.target,points);
      if(!pinch && lasso && diaryPen.penOnly) return;
      // 두 손가락이 모두 떨어질 때까지 조작 대상을 바꾸지 않는다.
      book.classList.add('zooming');
      start=pinch||zoomPage(p);
      e.preventDefault();
    },true);
    view.addEventListener('pointermove',e=>{
      if(!fingers.has(e.pointerId)) return;
      // 접촉 면적이 뒤늦게 커지면 이미 시작한 손가락 획과 지우개도 취소한다.
      if(isWriting() && diaryPalm(e)){
        resetFingers(true); reject(e); return;
      }
      fingers.set(e.pointerId,[e.clientX,e.clientY]);
      if(!start) return;
      start.move(fingers.size===1?{x:e.clientX,y:e.clientY}:diaryFingerPair(...fingers.values()));
      e.preventDefault();
    },true);
    function end(e){
      if(!fingers.delete(e.pointerId)) return;
      if(e.type==='pointerup' && isWriting() && diaryPalm(e)){
        resetFingers(true); reject(e); return;
      }
      start?.finish?.(e.type==='pointerup');
      start=null;
      if(!fingers.size) book.classList.remove('zooming');
      else if(panOnly() && e.type==='pointerup') startPan();
    }
    for(const type of ['pointerup','pointercancel','lostpointercapture']) view.addEventListener(type,end,true);
    // 브라우저의 페이지 확대와 지면 조작이 겹치지 않게 한다. 펜은 별도 경로로 처리한다.
    for(const type of ['touchstart','touchmove']) view.addEventListener(type,e=>{
      if(!e.cancelable) return;
      if(isWriting()){
        if(Array.from(e.touches).some(t=>t.touchType==='stylus')) return;
        if(diaryPen.penOnly){
          if(e.changedTouches.length && Array.from(e.changedTouches).every(t=>t.touchType==='direct')) e.preventDefault();
          return;
        }
      }
      if(e.touches.length>1) e.preventDefault();
    },{passive:false});
    return {penStart,penEnd,allowTouch(){palmUntil=0;resetFingers();}};
  }

  function diaryItems(ds){
    return diaryAgenda(ds,allVisibleEvents().filter(ev=>eventOccursOn(ev,ds)),state.tasks,state.top3[ds]||[]);
  }
  function renderDiaryMonth(host){
    const cells=diaryMonthCells(diaryDate);
    host.style.setProperty('--weeks',cells.length/7);
    for(const [i,name] of [...DOW].entries()) host.appendChild(el(`<div class="diary-dow ${i===0?'d-sun':i===6?'d-sat':''}">${name}</div>`));
    for(const ds of cells){
      if(ds.slice(0,7)!==diaryDate.slice(0,7)){host.appendChild(el('<div class="diary-cell"></div>')); continue;}
      const holiday=holidayName(ds), rows=diaryItems(ds);
      const cell=el(`<button class="diary-cell" data-date="${ds}" aria-label="${ds} 일간 다이어리">
        <strong class="${dayColorClass(ds)}"${ds===todayStr()?' aria-current="date"':''}>${+ds.slice(8)}</strong>
        ${holiday?`<small class="diary-holiday">${esc(holiday)}</small>`:''}
      </button>`);
      const limit=holiday?1:2;
      for(const row of rows.slice(0,limit)){
        cell.appendChild(el(`<span class="${row.task&&isDone(row.task)?'finished':''}"${fontAttr(row.event||row.task)}>${esc(row.title)}</span>`));
      }
      if(rows.length>limit) cell.appendChild(el(`<small>+${rows.length-limit}</small>`));
      cell.title=[ds,holiday,...rows.map(x=>x.title)].filter(Boolean).join('\n');
      cell.onclick=()=>goDiary(ds,'day');
      host.appendChild(cell);
    }
  }
  function diaryDay(ds){
    const date=parseDS(ds), holiday=holidayName(ds);
    const day=el(`<div class="diary-day" data-date="${ds}">
      <button class="diary-date ${dayColorClass(ds)}" title="${ds} 일간 다이어리"${ds===todayStr()?' aria-current="date"':''}>
        <strong>${date.getDate()}</strong> ${DOW[date.getDay()]}
      </button>
      <div class="diary-entries"></div>
      <button class="diary-day-add" aria-label="${ds} 일정 또는 할 일 추가">${svgIco('plus')}</button>
    </div>`);
    day.querySelector('.diary-date').onclick=()=>goDiary(ds,'day');
    day.querySelector('.diary-day-add').onclick=()=>diaryAddMenu(ds);
    const entries=day.querySelector('.diary-entries');
    if(holiday) entries.appendChild(el(`<small class="diary-holiday">${esc(holiday)}</small>`));
    const rows=diaryItems(ds);
    for(const {event,task,title,time} of rows){
      const row=el(`<div class="diary-entry${task&&isDone(task)?' finished':''}"${fontAttr(event||task)}>
        <button class="diary-entry-title" title="${esc(title)}"><time>${esc(time)}</time><span>${esc(title)}</span></button></div>`);
      row.querySelector('button').onclick=()=>event?openEventOrInfo(event):openTask(task.id);
      if(task) row.appendChild(diaryCheck(task));
      entries.appendChild(row);
    }
    return day;
  }
  function newDiaryTask(ds,time){
    openTask(null);
    if(ds) $('#f-due').value=ds;
    if(time){
      $('#f-blockdate').value=ds;
      $('#f-blockstart').value=time;
      $('#f-blockdur').value=60;
    }
  }
  function diaryAddMenu(ds,time){
    const date=parseDS(ds);
    const panel=diaryPopup(`<h2>${date.getMonth()+1}월 ${date.getDate()}일 ${time||''}</h2><button>${svgIco('cal')} 일정 추가</button>
      <button>${svgIco('list')} 할 일 추가</button>`,'diary-menu');
    const [event,task]=panel.querySelectorAll('button');
    event.onclick=()=>{panel.remove();openEvent(null,'once',ds);if(time) $('#ev-start').value=time;};
    task.onclick=()=>{panel.remove();newDiaryTask(ds,time);};
  }
  function renderDiaryDay(book,ds){
    const host=book.querySelector('.diary-days'), rows=diaryItems(ds), holiday=holidayName(ds);
    const {start,end,blocks}=diaryTimeline(ds,rows);
    const entries=rows.filter(r=>r.event || r.task.block?.date===ds);
    const outOfRange=entries.filter(r=>r.event?.allDay || (r.event&&!r.event.allDay&&(r.event.start<start||r.event.start+(r.event.duration||60)>end)) || (r.task?.block&&(r.task.block.start<start||r.task.block.start+(r.task.block.duration||60)>end))).length;
    const agenda=el(`<button class="diary-agenda ${outOfRange?'has-extra':''}" aria-label="전체 일정 ${entries.length}건">일정 ${entries.length}${outOfRange?` (+${outOfRange})`:''}</button>`);
    book.querySelector('.diary-head').appendChild(agenda);
    if(holiday) book.querySelector('.diary-range span').append('  '+holiday);
    agenda.onclick=()=>{
      const panel=diaryPopup(`<h2>전체 일정</h2><button>${svgIco('plus')} 일정 추가</button>`,'diary-menu');
      panel.querySelector('button').onclick=()=>{panel.remove();openEvent(null,'once',ds);};
      for(const item of entries){
        const b=el(`<button class="diary-agenda-item"${fontAttr(item.event||item.task)}><time>${esc(item.time)}</time> <span class="diary-agenda-title">${esc(item.title)}</span></button>`);
        b.onclick=()=>{panel.remove();item.event?openEventOrInfo(item.event):openTask(item.task.id);};
        panel.appendChild(b);
      }
    };
    for(let minute=start;minute<end;minute+=60){
      const time=minToHHMM(minute);
      const hour=el(`<button class="diary-hour" data-time="${time}" aria-label="${time} 일정 또는 할 일 추가">${time.slice(0,2)}</button>`);
      hour.onclick=()=>diaryAddMenu(ds,time);
      host.appendChild(hour);
    }
    const layer=el('<div class="diary-blocks"></div>');
    for(const block of blocks){
      const {row,lane,lanes}=block, {task,event,time,title}=row;
      const underlay=hasUnmovedDayTimelineInkLink(ds,event||task,!!event);
      const b=el(`<button class="diary-block${event?' event':''}${task&&isDone(task)?' finished':''}${underlay?' ink-underlay':''}"${fontAttr(event||task)}
        data-target-id="${esc((event||task).id)}" title="${esc(time)} ${esc(title)}"><span>${esc(title)}</span></button>`);
      b.style.top=(block.start-start)*100/(end-start)+'%';
      b.style.height=(block.end-block.start)*100/(end-start)+'%';
      b.style.left=lane*100/lanes+'%';
      b.style.width=100/lanes+'%';
      b.onclick=()=>event?openEventOrInfo(event):openTask(task.id);
      layer.appendChild(b);
    }
    host.appendChild(layer);
    const ids=getTop3(ds), todos=book.querySelector('.diary-todos');
    todos.querySelector('button').onclick=()=>newDiaryTask(ds);
    for(const {task} of rows){
      if(task&&!ids.includes(task.id)) todos.querySelector('.diary-list').appendChild(diaryTaskRow(task));
    }
  }
  function diaryCheck(task){
    const check=el(`<button class="diary-check" role="checkbox" aria-checked="${isDone(task)}" aria-label="${esc(task.title)} 완료"><span></span></button>`);
    check.onclick=()=>toggleDone(task.id);
    return check;
  }
  function diaryTaskRow(t){
    const done=isDone(t);
    const row=el(`<div class="diary-goal${done?' finished':''}"${fontAttr(t)}>
      <button class="diary-goal-title" title="${esc(t.title)}">${esc(t.title)}</button></div>`);
    row.prepend(diaryCheck(t));
    row.querySelector('.diary-goal-title').onclick=()=>openTask(t.id);
    if(!done){
      const pb=el(`<button class="diary-pomo-btn" title="뽀모도로 시작" aria-label="${esc(t.title)} 뽀모도로 시작">${cic('pomo')}</button>`);
      pb.onclick=e=>{ e.stopPropagation(); startPomoForTask(t.id); };
      row.appendChild(pb);
    }
    return row;
  }
  function diaryGoal(field,period,taskId){
    const id=(field==='month'?'mg:':'wg:')+period+':'+taskId;
    const updatedAt=Math.max(Date.now(),(state.deletions[id]||0)+1);
    return {id,[field]:period,taskId,updatedAt};
  }
  function renderDiaryGoals(book,period){
    const daily=diaryMode==='day', monthly=diaryMode==='month', ds=diaryDate;
    const group=monthly?'monthlyGoals':'weeklyGoals', field=monthly?'month':'week';
    const list=book.querySelector('.diary-goals .diary-list');
    const goals=daily?getTop3(ds).map((taskId,slot)=>({taskId,slot})).filter(g=>g.taskId):state[group].filter(g=>g[field]===period.key);
    const ids=new Set(goals.map(g=>g.taskId));
    for(const goal of goals){
      const t=state.tasks.find(x=>x.id===goal.taskId);
      if(!t) continue;
      const row=diaryTaskRow(t);
      const unlink=el(`<button class="diary-unlink" aria-label="${esc(t.title)} 목표에서 빼기" title="목표에서만 빼기">×</button>`);
      row.appendChild(unlink);
      unlink.onclick=()=>{
        if(daily) clearTop3Slot(goal.slot,ds);
        else{
          state[group]=state[group].filter(g=>g.id!==goal.id);
          state.deletions[goal.id]=Math.max(Date.now(),goal.updatedAt||0);
          save(); render();
        }
        toast(period.goal+' 목표에서 뺐습니다.',()=>link(t.id,goal.slot));
      };
      list.appendChild(row);
    }
    function link(taskId,preferred){
      if(daily){
        const slots=getTop3(ds);
        if(slots.includes(taskId)) return;
        const slot=preferred!=null && !slots[preferred]?preferred:slots.indexOf(null);
        if(slot<0){ toast('오늘의 목표가 모두 찼습니다.'); return; }
        setTop3Slot(slot,taskId,ds);
        return;
      }
      const goal=diaryGoal(field,period.key,taskId);
      if(state[group].some(g=>g.id===goal.id) || !state.tasks.some(t=>t.id===taskId)) return;
      state[group].push(goal);
      save(); render();
      const current=$('.diary-list');
      if(current) current.scrollTop=current.scrollHeight;
    }
    const addGoal=book.querySelector('.diary-add');
    if(daily && goals.length===3){ addGoal.remove(); return; }
    addGoal.onclick=()=>{
      const popup=diaryPopup(`<h2>${period.goal} 목표</h2>
        ${daily?'<small>타임박스의 TOP 3에 추가합니다. 우선순위를 2 이상으로 높이고 마감일이 비어 있으면 선택한 날짜로 지정합니다.</small>':''}
        <div class="diary-new"><input aria-label="목표 입력" placeholder="새 목표 입력 또는 할 일 검색"><button disabled>추가</button></div>
        <small>기존 할 일에서 선택</small><div class="diary-choices"></div>`,'goal-picker');
      const input=popup.querySelector('input'), add=popup.querySelector('button'), choices=popup.querySelector('.diary-choices');
      const available=sortTasks(state.tasks.filter(t=>!isDone(t)&&!ids.has(t.id)));
      // 주가 두 달에 걸치면 양쪽 월간 목표가 모두 후보가 된다. 자동으로 목표에 추가하지 않는다.
      const source=new Map();
      const ws=startOfWeekDS(ds);
      const months=daily?[ds.slice(0,7)]:[ws.slice(0,7),addDaysDS(ws,6).slice(0,7)];
      if(!monthly){
        for(const g of state.monthlyGoals){
          if(months.includes(g.month)) source.set(g.taskId,Number(g.month.slice(-2))+'월 목표');
        }
        if(daily) for(const g of state.weeklyGoals) if(g.week===ws) source.set(g.taskId,'주간 목표');
        const rank=t=>source.get(t.id)==='주간 목표'?0:source.has(t.id)?1:2;
        available.sort((a,b)=>rank(a)-rank(b));
      }
      const filter=()=>{
        const term=input.value.trim().toLowerCase();
        choices.replaceChildren(); add.disabled=!term;
        available.filter(t=>t.title.toLowerCase().includes(term)).forEach(t=>{
          const details=[source.get(t.id),t.due].filter(Boolean).join(' / ');
          const b=el(`<button${fontAttr(t)}><span>${esc(t.title)}</span><small>${esc(details)}</small></button>`);
          b.onclick=()=>link(t.id); choices.appendChild(b);
        });
        if(!choices.children.length) choices.textContent='선택할 할 일이 없습니다.';
      };
      input.oninput=filter;
      input.onkeydown=e=>{ if(isEnterKey(e)){e.preventDefault();add.click();} };
      add.onclick=()=>{
        const title=input.value.trim(); if(!title) return;
        const matches=available.filter(t=>t.title===title);
        if(matches.length>1){ toast('같은 제목이 있습니다. 목록에서 골라 주세요.'); return; }
        if(matches.length){ link(matches[0].id); return; }
        if(state.tasks.some(t=>ids.has(t.id)&&t.title===title)){ toast('이미 목표에 있습니다.'); return; }
        const id=uid(), now=Date.now();
        state.tasks.push({id,title,status:'next',notes:'',tags:[],priority:4,projectId:'',due:null,dueTime:null,
          repeat:null,estimate:null,weight:null,font:null,subtasks:[],block:null,createdAt:now,updatedAt:now,completedAt:null});
        link(id);
      };
      filter(); input.focus();
    };
  }


  // 필기 데이터는 일반 할 일을 저장할 때마다 전체가 전송되지 않도록 별도 보관한다.
  let diaryDB, diaryPage=null, diaryResize;
  const unsavedInk=new Map();
  const inkPrefix='flowdo.diary.ink.v1:';
  const inkStampPrefix='flowdo.diary.stamp.v1:';
  const inkSyncPrefix='flowdo.diary.sync.v1:';
  function diaryOwner(){ return authUser?.id || lastAuth()?.id || 'local'; }
  // 이전 앱이 모르는 사진 형식 때문에 일반 필기까지 거부하지 않도록 지면별로 분리한다.
  const photoKey='photo:';
  function inkPeriod(key){ return key.startsWith(photoKey)?key.slice(photoKey.length):key; }
  function inkMeta(key){
    const i=key.indexOf(':');
    return [key.slice(0,i)+'#sync',key.slice(i+1)];
  }
  function openDiaryDB(){
    if(!diaryDB) diaryDB=new Promise((resolve,reject)=>{
      const open=indexedDB.open('flowdo.diary.v1',1);
      open.onupgradeneeded=()=>{
        const store=open.result.createObjectStore('ink',{keyPath:['page','id']});
        store.createIndex('page','page');
      };
      open.onsuccess=()=>{
        open.result.onversionchange=()=>{ open.result.close(); diaryDB=null; };
        resolve(open.result);
      };
      open.onerror=()=>reject(open.error);
    }).catch(err=>{diaryDB=null; throw err;});
    return diaryDB;
  }
  function diaryStorage(key,changes){
    if(!window.indexedDB){
      const name=inkPrefix+key;
      const rows=JSON.parse(localStorage.getItem(name)||'[]');
      if(!changes) return rows;
      const map=new Map(rows.map(item=>[item.id,item]));
      for(const {id,value} of changes) value?map.set(id,value):map.delete(id);
      localStorage.removeItem(inkStampPrefix+key);
      localStorage.setItem(name,JSON.stringify([...map.values()]));
      return;
    }
    return openDiaryDB().then(db=>new Promise((resolve,reject)=>{
      const tx=db.transaction('ink',changes?'readwrite':'readonly');
      const store=tx.objectStore('ink');
      let request;
      if(changes){
        // 동일 트랜잭션에서 완료 표시를 지워 앱 종료 후에도 전송할 지면을 찾는다.
        store.delete(inkMeta(key));
        for(const {id,value} of changes){
          if(value) store.put({page:key,id,value});
          else store.delete([key,id]);
        }
        // 회전 직후 앱을 닫더라도 다음 이벤트 루프를 기다리지 않고 저장을 시작한다.
        tx.commit?.();
      }else request=store.index('page').getAll(key);
      tx.oncomplete=()=>resolve(request?.result.map(row=>row.value));
      tx.onabort=()=>reject(tx.error);
    }));
  }
  // 별도 백업에는 이 계정의 지면만 담는다. 복원은 기존 필기와 겹치지 않는 항목만 추가한다.
  async function diaryArchive(owner,restore){
    const prefix=owner+':';
    let added=0;
    function restored(value,existing){
      if(existing&&!existing.deleted) return null;
      added++;
      return {...value,updatedAt:Math.max(Date.now(),inkVersion(existing)+1)};
    }
    if(!window.indexedDB){
      const pages=new Map();
      for(let i=0;i<localStorage.length;i++){
        const name=localStorage.key(i);
        if(!name.startsWith(inkPrefix+prefix)) continue;
        const key=name.slice((inkPrefix+prefix).length);
        pages.set(key,diaryStorage(prefix+key));
      }
      if(!restore) return [...pages].flatMap(([key,items])=>items.filter(item=>!item.deleted).map(value=>({key,value})));
      const pending=new Map();
      for(const {key,value} of restore){
        const next=restored(value,pages.get(key)?.find(item=>item.id===value.id));
        if(!next) continue;
        if(!pending.has(key)) pending.set(key,[]);
        pending.get(key).push({id:value.id,value:next});
      }
      for(const [key,changes] of pending) diaryStorage(prefix+key,changes);
      return added;
    }
    const db=await openDiaryDB();
    return new Promise((resolve,reject)=>{
      const tx=db.transaction('ink',restore?'readwrite':'readonly');
      const store=tx.objectStore('ink'), index=store.index('page');
      const range=IDBKeyRange.bound(prefix,prefix+'\uffff');
      const request=restore?null:index.getAll(range);
      for(const {key,value} of restore||[]){
        const page=prefix+key,id=value.id, read=store.get([page,id]);
        read.onsuccess=()=>{
          const next=restored(value,read.result?.value);
          if(!next) return;
          store.delete(inkMeta(page));
          store.put({page,id,value:next});
        };
      }
      tx.oncomplete=()=>resolve(restore?added:request.result.filter(row=>!row.value.deleted).map(({page,value})=>({key:page.slice(prefix.length),value})));
      tx.onabort=()=>reject(tx.error);
    });
  }
  async function exportDiaryInk(){
    const owner=diaryOwner();
    try{
      const rows=await diaryArchive(owner);
      if(owner!==diaryOwner()) return;
      const items=new Map(rows.map(({key,value})=>[inkPeriod(key)+':'+value.id,{key:inkPeriod(key),value}]));
      // 저장 공간 오류가 난 경우에도 아직 메모리에 있는 변경을 내보낼 수 있다.
      for(const page of unsavedInk.values()){
        if(!page.key.startsWith(owner+':')) continue;
        const key=page.key.slice(owner.length+1);
        for(const {id,value} of page.dirty.values()){
          if(value&&!value.deleted) items.set(key+':'+id,{key,value}); else items.delete(key+':'+id);
        }
      }
      if(!items.size){ toast('내보낼 필기와 스티커가 없습니다.'); return; }
      const rowsOut=[...items.values()].map(({key,value:{updatedAt,...value}})=>({key,value}));
      downloadJson('teum-ink',{format:'teum.diary.ink.v1',rows:rowsOut});
    }catch(err){ alert('필기를 불러오지 못했습니다. 저장 공간을 확인한 후 다시 시도해 주세요.'); }
  }
  async function importDiaryInk(e){
    const file=e.target.files[0]; if(!file) return;
    e.target.value='';
    const owner=diaryOwner();
    let rows;
    try{ rows=diaryBackupRows(JSON.parse(await file.text()),[...diaryEmoji,...Object.keys(diaryArt)]); }catch(_){}
    if(!rows?.length){ alert('유효한 다이어리 필기 백업 파일을 선택해 주세요.'); return; }
    if(diaryOwner()!==owner) return;
    // 사진 편집 직후 복원하는 경우 진행 중인 정상 저장은 끝날 때까지 기다린다.
    const writing=[...unsavedInk.values()].filter(page=>page.key.startsWith(owner+':')&&page.writing);
    if(writing.length) await Promise.all(writing.map(page=>page.writing));
    if(diaryOwner()!==owner) return;
    if([...unsavedInk.keys()].some(key=>key.startsWith(owner+':'))){ alert('저장되지 않은 필기가 있습니다. 먼저 저장을 다시 시도해 주세요.'); return; }
    if(!confirm(`${new Set(rows.map(r=>r.key)).size}개 지면의 필기와 스티커를 가져올까요? 이미 있는 항목은 그대로 둡니다.`)) return;
    try{
      const count=await diaryArchive(owner,rows.map(({key,value})=>({key:value.image?photoKey+key:key,value})));
      if(diaryOwner()!==owner) return;
      diaryPage=null;
      if(count) requestInkSync();
      if(currentView==='diary') renderDiary();
      toast(count?`필기와 스티커 ${count}개를 가져왔습니다.`:'이미 저장된 필기와 스티커입니다.');
    }catch(err){ alert('필기 복원 실패. 저장 공간을 확인한 후 다시 시도해 주세요.'); }
  }
  function saveDiaryInk(page,changes){
    for(const change of changes) page.dirty.set(change.id,change);
    unsavedInk.set(page.key,page);
    const batch=[...page.dirty.values()];
    const owner=page.key.split(':')[0], period=page.key.slice(owner.length+1);
    const groups=new Map();
    for(const item of batch){
      const key=item.photo?photoKey+period:period;
      if(!groups.has(key)) groups.set(key,[]);
      groups.get(key).push(item);
    }
    const failed=()=>{
      toast('필기 저장 실패. 다시 시도해 주세요.');
      if(page===diaryPage) $('.diary')?.classList.add('ink-error');
    };
    const saved=()=>{
      for(const item of batch) if(page.dirty.get(item.id)===item) page.dirty.delete(item.id);
      if(!page.dirty.size){
        unsavedInk.delete(page.key);
        if(page===diaryPage) $('.diary')?.classList.remove('ink-error');
      }
      if(owner===diaryOwner()) for(const key of groups.keys()) requestInkSync(key);
    };
    try{
      const writes=[...groups].map(([key,items])=>diaryStorage(owner+':'+key,items));
      if(window.indexedDB) page.writing=Promise.all(writes).then(saved,failed);
      else saved(); // localStorage는 반환할 때 이미 저장이 끝났다.
    }catch(err){ failed(); }
  }
  // 필기는 지면별로 동기화한다. 목록을 확인할 때는 획 좌표 대신 지면과 버전만 읽는다.
  async function inkPageStamps(owner){
    const pages=new Map(), prefix=owner+':';
    if(!window.indexedDB){
      for(let i=0;i<localStorage.length;i++){
        const name=localStorage.key(i);
        if(name.startsWith(inkPrefix+prefix)){
          const key=name.slice(inkPrefix.length);
          pages.set(key.slice(prefix.length),localStorage.getItem(inkStampPrefix+key));
        }
      }
      return pages;
    }
    const db=await openDiaryDB();
    return new Promise((resolve,reject)=>{
      const tx=db.transaction('ink'), index=tx.objectStore('ink').index('page');
      const keys=index.openKeyCursor(IDBKeyRange.bound(prefix,prefix+'\uffff'),'nextunique');
      const stamps=index.getAll(owner+'#sync');
      keys.onsuccess=()=>{
        const cursor=keys.result;
        if(cursor){ pages.set(cursor.key.slice(prefix.length),null); cursor.continue(); }
      };
      tx.oncomplete=()=>{
        for(const row of stamps.result) if(pages.has(row.id)) pages.set(row.id,row.value);
        resolve(pages);
      };
      tx.onabort=()=>reject(tx.error);
    });
  }
  // 응답을 기다리는 동안 추가한 획은 그대로 둔다. 서버와 완전히 일치할 때만 완료로 표시한다.
  async function cacheSyncedInk(key,remote,stamp,active){
    function reconcile(rows,put,mark){
      const local=new Map(rows.map(item=>[item.id,item]));
      let clean=true;
      for(const item of remote){
        const order=compareInk(item,local.get(item.id));
        if(order>0) put(item);
        if(order<0) clean=false;
        local.delete(item.id);
      }
      if(clean&&!local.size) mark();
    }
    if(!window.indexedDB){
      const changes=[];
      let clean=false;
      reconcile(diaryStorage(key),value=>changes.push({id:value.id,value}),()=>{clean=true;});
      if(changes.length) diaryStorage(key,changes);
      if(clean) localStorage.setItem(inkStampPrefix+key,stamp);
      return;
    }
    const db=await openDiaryDB();
    if(!active()) return;
    return new Promise((resolve,reject)=>{
      const tx=db.transaction('ink','readwrite'), store=tx.objectStore('ink');
      const read=store.index('page').getAll(key);
      read.onsuccess=()=>{
        if(!active()) return;
        const [page,id]=inkMeta(key);
        store.delete([page,id]);
        reconcile(read.result.map(row=>row.value),value=>store.put({page:key,id:value.id,value}),
          ()=>store.put({page,id,value:stamp}));
      };
      tx.oncomplete=()=>resolve();
      tx.onabort=()=>reject(tx.error);
    });
  }
  function inkEnabled(){
    return !!authUser && localStorage.getItem(inkSyncPrefix+authUser.id)==='1';
  }
  let inkJob=null;
  function inkStatus(){
    const enabled=inkEnabled(), job=inkJob;
    const box=$('#inkSyncStatus'), toggle=$('#inkSync'), retry=$('#inkRetry');
    if(toggle) toggle.checked=enabled;
    if(retry) retry.hidden=!enabled;
    const badge=$('#diaryInkBadge');
    if(badge){
      const offline=!supa||authUser?._offline||navigator.onLine===false;
      const cls=!enabled?'':offline?'':job?.error?'err':(job?.running||job?.timer)?'busy':'on';
      const label=!enabled?'필기 로컬':offline?'오프라인':job?.error?'동기화 오류':(job?.running||job?.timer)?'동기화 중':'동기화됨';
      badge.className='diary-ink-badge'+(cls?' '+cls:'');
      const sp=badge.querySelector('span'); if(sp) sp.textContent=label;
      badge.title='필기 동기화: '+label;
    }
    if(!box) return;
    box.textContent=!enabled?'이 브라우저에만 저장합니다.':
      authUser._offline||!supa||!navigator.onLine?'오프라인입니다. 연결되면 다시 시도합니다.':
      job?.error?'일부 필기를 동기화하지 못했습니다. 자동으로 다시 시도합니다.':
      job?.running?'필기 동기화 중…':job?.timer?'필기 동기화 대기 중':
      job?.done?'필기 동기화를 마쳤습니다.':'연결을 기다리고 있습니다.';
  }
  function resetInkSync(){
    clearTimeout(inkJob?.timer);
    inkJob=null;
    inkStatus();
  }
  function requestInkSync(period){
    if(!inkEnabled()||!supa||authUser._offline||!syncKey()||!navigator.onLine){ inkStatus(); return; }
    const owner=authUser.id, client=supa, prefix=syncKey()+':ink:';
    if(inkJob && (inkJob.owner!==owner||inkJob.client!==client)) resetInkSync();
    const job=inkJob ||= {owner,client,pending:new Set()};
    if(period) job.pending.add(period); else job.scan=true;
    if(job.running) return;
    if(job.timer && period) return;
    clearTimeout(job.timer);
    const active=()=>job===inkJob && client===supa && authUser?.id===owner && !authUser._offline &&
      prefix===syncKey()+':ink:' && inkEnabled() && navigator.onLine;
    job.timer=setTimeout(async()=>{
      job.timer=null;
      if(!active()) return;
      job.running=true;
      const work=job.pending, scan=job.scan;
      job.pending=new Set(); job.scan=false;
      if(scan) job.error=false;
      inkStatus();
      try{
        if(scan){
          const pages=await inkPageStamps(owner);
          if(!active()) return;
          // 저장 직후 포커스가 돌아오면 같은 지면이 예약과 전체 검사에 함께 걸린다.
          // 완료 표시가 남아 있다면 아래에서 서버 버전이 바뀐 경우에만 다시 읽는다.
          for(const key of work) if(pages.get(key)) work.delete(key);
          for(const [key,stamp] of pages) if(!stamp && validDiaryKey(inkPeriod(key))) work.add(key);
          for(let start=0;active();start+=200){
            const {data,error}=await client.from('flowdo').select('id,updated_at').like('id',prefix+'%')
              .order('id').range(start,start+199);
            if(!active()) return;
            if(error || !Array.isArray(data)){ job.error=true; break; }
            for(const row of data){
              if(!row.id.startsWith(prefix)) continue;
              const key=row.id.slice(prefix.length);
              if(validDiaryKey(inkPeriod(key))&&(!row.updated_at||row.updated_at!==pages.get(key))) work.add(key);
            }
            if(data.length<200) break;
          }
        }
        const visible=$('.diary')?.dataset.period;
        const keys=work.delete(visible)?[visible,...work]:work;
        for(const key of keys){
          if(!active()) return;
          try{ await syncInkPage(client,owner,prefix,key,active); }
          catch(err){ job.error=true; }
        }
      }catch(err){ job.error=true; }
      finally{
        job.running=false; job.done=true;
        if(active() && (job.scan||job.pending.size)) requestInkSync(job.scan?undefined:job.pending.values().next().value);
        inkStatus();
      }
    },period?1000:0);
    inkStatus();
  }
  async function syncInkPage(client,owner,prefix,period,active){
    const key=owner+':'+period, id=prefix+period;
    for(let attempt=0;attempt<3;attempt++){
      const {data,error}=await client.from('flowdo').select('data,updated_at').eq('id',id).maybeSingle();
      if(!active()) return;
      if(error) throw error;
      const remote=data?readDiaryInk(inkPeriod(period),data.data,[...diaryEmoji,...Object.keys(diaryArt)]):[];
      if(!remote || remote.some(item=>!item.deleted && !!item.image!==period.startsWith(photoKey))) throw Error('필기 형식 오류');
      const local=await diaryStorage(key);
      if(!active()) return;
      const {items,changed}=mergeDiaryInk(local,remote);
      let stamp=data?.updated_at;
      if(changed){
        const result=await writeCloudRow(client,id,{exists:!!data,stamp},{format:'teum.diary.page.v1',items});
        if(!active()) return;
        if(result.error) throw result.error;
        if(!result.data) continue;
        stamp=result.data.updated_at;
      }
      if(!items.length) return;
      await cacheSyncedInk(key,items,stamp,active);
      if(active()&&diaryPage?.key===owner+':'+inkPeriod(period)) diaryPage.receive?.(items);
      return;
    }
    throw Error('필기 동시 저장 충돌');
  }

  // 내보낼 때의 필기와 일정을 한 번만 읽어 파일을 만드는 동안 화면을 바꿔도 지면이 섞이지 않게 한다.
  let pdfBusy=false;
  async function exportDiaryPdf(book,period){
    if(pdfBusy||diaryGesture||!diaryPage?.ready||!book.isConnected) return;
    const owner=diaryOwner(), mode=diaryMode, ds=diaryDate;
    const list=selector=>[...book.querySelectorAll(selector+' .diary-goal')].map(row=>({
      title:row.querySelector('.diary-goal-title').textContent, done:row.classList.contains('finished'),
      font:normalizeItemFont(row.dataset.font)
    }));
    const dates=mode==='month'?diaryMonthCells(ds):mode==='week'?Array.from({length:7},(_,i)=>addDaysDS(period.key,i)):[ds];
    const days=dates.map(date=>({date,holiday:holidayName(date),rows:diaryItems(date)}));
    const defaultFont=normalizeDefaultFont(state.settings&&state.settings.contentFont);
    const links=activePeriodInkLinks(period.key).map(({link,target})=>({
      link:{...link,strokeIds:[...(link.strokeIds||[])],box:link.box?{...link.box}:null},
      target:{id:target.id,title:target.title,done:link.targetType==='task'&&isDone(target),font:normalizeItemFont(target.font)},
      sched:inkLinkScheduleState(link,target),
      font:resolveContentFont(target.font,defaultFont)
    }));
    const snapshot={mode,ds,period,days,goals:list('.diary-goals'),todos:list('.diary-todos'),
      note:book.querySelector('#diaryNote').value,ink:[...diaryPage.items.values()],
      defaultFont,links};
    pdfBusy=true;
    toast('PDF를 만들고 있습니다.');
    try{
      const bytes=await drawDiaryPdf(snapshot);
      if(owner!==diaryOwner()||currentView!=='diary'||$('.diary')?.dataset.period!==period.key) return;
      const file='TEUM-'+mode+'-'+period.key.replace('day:','')+'.pdf';
      downloadFile(new Blob([bytes],{type:'application/pdf'}),file);
      toast('PDF를 만들었습니다.');
    }catch(err){
      if(owner===diaryOwner()&&currentView==='diary') toast('PDF 저장에 실패했습니다. 지면을 다시 열고 시도해 주세요.');
    }finally{
      pdfBusy=false;
      if($('#diaryPdf')) $('#diaryPdf').disabled=!diaryPage?.ready;
    }
  }
  // 화면 배율과 기기 너비에 관계없이 고정 지면에 그린다. 넘치는 본문은 다음 장에 이어 쓴다.
  async function drawDiaryPdf({mode,ds,period,days,goals,todos,note,ink,defaultFont,links=[]}){
    const defaultFontId=normalizeDefaultFont(defaultFont||(state.settings&&state.settings.contentFont));
    const inkMap=new Map((ink||[]).map(item=>[item.id,item]));
    const hiddenInkIds=new Set();
    for(const entry of links){
      if(entry.link.display==='font') for(const id of (entry.link.strokeIds||[])) hiddenInkIds.add(id);
    }
    if(document.fonts){
      const loads=[450,650].map(w=>document.fonts.load(w+' 18px "Pretendard Variable"'));
      for(const f of CONTENT_FONTS){
        if(f.id!=='pretendard') loads.push(document.fonts.load('400 18px '+f.pdfFamily).catch(()=>{}));
      }
      await Promise.all(loads);
    }
    const W=1448,H=1024, split=mode==='month'?978:724, height=970;
    const canvas=document.createElement('canvas');
    canvas.width=W*2; canvas.height=H*2;
    const ctx=canvas.getContext('2d',{alpha:false});
    ctx.scale(2,2); ctx.textBaseline='middle';
    const navy='#132c42', sub='#516776', rule='#c8c0b4', green='#467b65', red='#aa4b3c',blue='#316fa3';
    const pages=[],extra=[];
    const font=(size,weight=450,fontId='pretendard')=>{
      const spec=contentFontSpec(fontId);
      const scaled=Math.round(size*(spec.pdfScale||1)*10)/10;
      ctx.font=(spec.id==='pretendard'?weight:400)+' '+scaled+'px '+spec.pdfFamily;
    };
    const rowFont=row=>row?.holiday?'pretendard':resolveContentFont(row?.event?.font??row?.task?.font??row?.font,defaultFontId);
    const fill=(x,y,w,h,color)=>{ctx.fillStyle=color; ctx.fillRect(x,y,w,h);};
    const line=(x,y,w)=>fill(x,y,w,1,rule);
    function text(value,x,y,size=18,color=navy,weight=450,align='left',fontId='pretendard'){
      font(size,weight,fontId); ctx.fillStyle=color; ctx.textAlign=align;
      ctx.fillText(value,x,y);
    }
    function wrap(value,max,size=18,fontId='pretendard'){
      font(size,450,fontId);
      const lines=[];
      for(const part of value.split('\n')){
        let row='';
        for(const ch of part){
          if(row && ctx.measureText(row+ch).width>max){ lines.push(row); row=''; }
          row+=ch;
        }
        lines.push(row);
      }
      return lines;
    }
    function fit(value,x,y,width,size,color,done,section,fontId='pretendard'){
      font(size,450,fontId);
      let shown=value;
      if(ctx.measureText(value).width>width || value.includes('\n')){
        extra.push([section,value,fontId]);
        shown=wrap(value,Math.max(1,width-size),size,fontId)[0]+'…';
      }
      ctx.save(); ctx.beginPath(); ctx.rect(x,y-size,width,size*2); ctx.clip();
      text(shown,x,y,size,done?sub:color,450,'left',fontId);
      if(done) fill(x,y,ctx.measureText(shown).width,1.4,sub);
      ctx.restore();
    }
    async function finish(){
      text('TEUM',38,H-24,14,sub,650);
      text(period.name+' 다이어리     /     '+(pages.length+1),W-38,H-24,14,sub,500,'right');
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.95));
      if(blob?.type!=='image/jpeg') throw Error();
      pages.push(new Uint8Array(await blob.arrayBuffer()));
    }
    const heading=period.year+'   '+period.label;
    const dayColor=i=>i===0?red:i===6?blue:navy;
    const rowText=r=>[r.time,r.title].filter(Boolean).join(' ');
    const dateTitle=date=>date.slice(5).replace('-',' / ');
    const left=36, right=split-34, top=112, bottom=height-12;
    fill(0,0,W,H,'#fbf7ef');
    fill(split,25,1,height-40,rule);
    text(period.year,split/2,44,16,sub,500,'center');
    text(period.label,split/2,77,25,navy,650,'center');
    line(left,top,right-left);
    if(mode==='month'){
      const cw=(right-left)/7,ch=(bottom-top-48)/(days.length/7);
      [...DOW].forEach((name,i)=>text(name,left+(i+.5)*cw,top+24,17,dayColor(i),600,'center'));
      for(let i=0;i<=7;i++) fill(left+i*cw,top+48,1,bottom-top-48,rule);
      for(const [i,{date,holiday,rows}] of days.entries()){
        const x=left+i%7*cw,y=top+48+Math.floor(i/7)*ch;
        line(x,y,cw);
        if(date.slice(0,7)!==period.key) continue;
        text(+date.slice(8),x+12,y+20,18,holiday?red:dayColor(i%7),600);
        let offset=47;
        if(holiday){ fit(holiday,x+10,y+offset,cw-18,15,red,false,dateTitle(date)); offset+=22; }
        for(const row of rows){
          const rf=rowFont(row);
          if(offset>ch-15) extra.push([dateTitle(date),rowText(row),rf]);
          else fit(row.title,x+10,y+offset,cw-18,15,navy,row.task&&isDone(row.task),dateTitle(date),rf);
          offset+=22;
        }
      }
      line(left,bottom,right-left);
    }else if(mode==='week'){
      const dh=(bottom-top)/7;
      for(const [i,{date,holiday,rows}] of days.entries()){
        const y=top+i*dh, color=holiday?red:dayColor(i);
        line(left,y+dh,right-left);
        text(+date.slice(8),left+28,y+dh/2,24,color,620,'center');
        text(DOW[i],left+63,y+dh/2,17,color,520);
        const entries=holiday?[{title:holiday,holiday:true},...rows]:rows;
        entries.forEach((row,j)=>{
          const pos=y+dh/2+(j-(Math.min(4,entries.length)-1)/2)*27, rf=rowFont(row);
          if(j>=4) extra.push([dateTitle(date),rowText(row),rf]);
          else fit(rowText(row),left+118,pos,right-left-125,18,row.holiday?red:navy,row.task&&isDone(row.task),dateTitle(date),rf);
        });
      }
    }else{
      const {rows,holiday}=days[0], {start,end,blocks}=diaryTimeline(ds,rows);
      const py=minute=>top+(minute-start)*(bottom-top)/(end-start);
      if(holiday) text(holiday,left,78,16,red);
      for(let m=start;m<end;m+=60){
        text(pad(m/60),left+19,py(m+30),16,sub,500,'center');
        line(left,py(m+60),right-left);
      }
      for(const {row,start:a,end:b,lane,lanes} of blocks){
        const bw=(right-left-54)/lanes,x=left+54+lane*bw,y=py(a),h=py(b)-y;
        fill(x+2,y+2,bw-4,h-4,row.event?'#dee5df':'#e0ebf8');
        fill(x+2,y+2,4,h-4,row.event?'#839c90':'#76a1cf');
        const item=row.event||row.task, tt=row.event?'event':'task';
        const covered=links.some(e=>e.link.side===0 && e.link.targetType===tt && e.link.targetId===item?.id &&
          !e.sched.moved && e.link.display==='ink' && (e.link.strokeIds||[]).some(id=>inkMap.has(id)));
        if(!covered) fit(rowText(row),x+15,y+Math.min(24,h/2),Math.max(1,bw-21),17,navy,row.task&&isDone(row.task),'일정',rowFont(row));
      }
      const hidden=rows.filter(r=>(r.event||r.task?.block?.date===ds)&&!blocks.some(b=>b.row===r));
      for(const row of hidden) extra.push(['전체 일정',rowText(row),rowFont(row)]);
    }
    const rx=split+42,rw=W-rx-38;
    function tasks(title,items,y,limit){
      text(title,rx,y,23,navy,660);
      items.forEach((item,i)=>{
        const {title:name,done}=item, rf=rowFont(item);
        if(i>=limit){ extra.push([title,(done?'✓ ':'□ ')+name,rf]); return; }
        const cy=y+44+i*35;
        ctx.strokeStyle=done?green:sub; ctx.lineWidth=1.5;
        ctx.strokeRect(rx,cy-8,16,16);
        if(done){
          ctx.beginPath(); ctx.moveTo(rx+3,cy); ctx.lineTo(rx+8,cy+5); ctx.lineTo(rx+19,cy-10);
          ctx.strokeStyle=green; ctx.lineWidth=3;ctx.stroke();
        }
        fit(name,rx+30,cy,rw-30,18,navy,done,title,rf);
      });
    }
    tasks(period.goal+' 목표',goals,54,mode==='day'?3:5);
    if(mode==='day'){ line(rx,227,rw); tasks('할 일',todos,257,4); }
    const memoY=mode==='day'?464:318;
    line(rx,memoY-35,rw); text('메모',rx,memoY,23,navy,660);
    const lines=wrap(note,rw-12,18,defaultFontId), capacity=Math.floor((bottom-memoY-20)/37);
    for(let i=0;i<capacity;i++){
      const y=memoY+40+i*37;
      line(rx,y+17,rw);
      if(lines[i]) text(lines[i],rx+5,y,18,navy,450,'left',defaultFontId);
    }
    for(const row of lines.slice(capacity)) extra.push(['메모',row,defaultFontId]);
    await drawPdfInk(ctx,ink,split,W,height,hiddenInkIds);
    for(const entry of links){
      const {link,target,sched,font:lf}=entry;
      const {box,hasStrokes,side}=liveInkLinkBox(link,inkMap);
      if(!hasStrokes && link.display==='ink') continue;
      const sheetLeft=side?split:0, sheetW=side?W-split:split, sx=sheetW/724, sy=height/912;
      const bx=sheetLeft+box.left*sx, by=box.top*sy, bw=Math.max(48,(box.right-box.left)*sx), bh=Math.max(22,(box.bottom-box.top)*sy);
      if(link.display==='font'){
        fit(target.title,bx+2,by+Math.min(16,bh/2),Math.min(bw+80,sheetLeft+sheetW-bx-16),17,sched.moved?sub:navy,target.done,'필기 항목',lf);
      }
      if(sched.moved && sched.movedLabel){
        text('변경 '+sched.movedLabel,Math.min(sheetLeft+sheetW-18,bx+bw),Math.max(18,by-6),12,'#9a6210',600,'right');
      }
    }
    await finish();
    let y=H,section='';
    for(const [label,value,ef=defaultFontId] of extra){
      for(const row of wrap(value,W-266,19,ef)){
        if(y>H-82){
          if(y!==H) await finish();
          fill(0,0,W,H,'#fbf7ef');
          text(heading,48,60,24,navy,650);
          text('이어지는 기록',W-48,60,18,sub,550,'right');
          line(48,94,W-96); y=132; section='';
        }
        if(section!==label) text(label,48,y,17,sub,600);
        section=label;
        text(row,211,y,19,navy,450,'left',ef);
        line(48,y+19,W-96); y+=40;
      }
    }
    if(extra.length) await finish();
    const bytes=diaryPdfBytes(pages,canvas.width,canvas.height);
    canvas.width=canvas.height=1;
    return bytes;
  }
  async function drawPdfInk(ctx,items,split,width,height,hiddenInkIds=null){
    const art=new Map();
    for(const item of items.sort(diaryInkOrder)){
      if(!item.emoji && hiddenInkIds?.has(item.id)) continue;
      const {side,emoji,size}=item;
      const left=side?split:0,w=side?width-split:split,sx=w/724,sy=height/912;
      ctx.save();
      ctx.beginPath();ctx.rect(left,0,w,height);ctx.clip();
      ctx.translate(left,0);
      if(!emoji){
        ctx.scale(sx,sy);
        ctx.strokeStyle=item.color; ctx.lineWidth=item.width;
        ctx.lineCap='round'; ctx.lineJoin='round'; ctx.globalAlpha=item.marker ? .45 : 1;
        const path=new Path2D(diaryInkPath(item));
        if(diaryFilledInk(item)){ ctx.fillStyle=item.color; ctx.fill(path); }
        else ctx.stroke(path);
      }else{
        ctx.translate(item.x*sx,item.y*sy);
        ctx.rotate(item.angle*Math.PI/180);
        const scale=Math.sqrt(sx*sy);
        ctx.scale(scale,scale);
        if(item.image || Object.prototype.hasOwnProperty.call(diaryArt,emoji)){
          const key=item.image||emoji;
          if(!art.has(key)){
            let src=item.image;
            if(!src){
              const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
              svg.setAttribute('viewBox','0 0 64 64');
              svg.setAttribute('width',512); svg.setAttribute('height',512);
              for(const part of document.getElementById(emoji).children) svg.appendChild(part.cloneNode(true));
              src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(new XMLSerializer().serializeToString(svg));
            }else if(!diaryPhotoSize(src)) throw Error();
            art.set(key,await diaryImage(src));
          }
          const img=art.get(key), factor=size/Math.max(img.naturalWidth,img.naturalHeight);
          const iw=img.naturalWidth*factor, ih=img.naturalHeight*factor;
          ctx.drawImage(img,-iw/2,-ih/2,iw,ih);
        }else{
          ctx.font=size+'px "Apple Color Emoji","Segoe UI Emoji",sans-serif';
          ctx.textAlign='center'; ctx.textBaseline='middle'; ctx.fillStyle='#132c42';
          ctx.fillText(emoji,0,0);
        }
      }
      ctx.restore();
    }
  }

  function diaryImage(src){
    return new Promise((resolve,reject)=>{
      const img=new Image();
      img.onload=()=>resolve(img); img.onerror=reject;
      img.src=src;
    });
  }
  // 원본 파일명과 위치 정보는 남기지 않는다. 투명 배경과 원본의 종횡비는 유지한다.
  async function diaryPhoto(file){
    if(!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>20*1024*1024) throw Error();
    const src=await new Promise((resolve,reject)=>{
      const reader=new FileReader();
      reader.onload=()=>resolve(reader.result); reader.onerror=reject;
      reader.readAsDataURL(file);
    });
    const img=await diaryImage(src);
    const w=img.naturalWidth,h=img.naturalHeight;
    if(!w||!h) throw Error();
    const canvas=document.createElement('canvas');
    for(let size=320;size>=100;size=Math.floor(size*.8)){
      const scale=Math.min(1,size/Math.max(w,h));
      canvas.width=Math.max(1,Math.round(w*scale)); canvas.height=Math.max(1,Math.round(h*scale));
      const ctx=canvas.getContext('2d');
      ctx.imageSmoothingQuality='high';
      ctx.drawImage(img,0,0,canvas.width,canvas.height);
      const png=canvas.toDataURL('image/png');
      if(diaryPhotoSize(png)) return png;
    }
    throw Error();
  }

  function diaryHelp(){
    diaryPopup(`<h2>필기 사용법</h2>
      <p>‘완료’나 같은 도구를 다시 누르면 설정창만 닫힙니다. 필기를 끝내고 메모를 편집하려면 ‘선택 및 이동’을 누르세요.</p>
      <p>iPad에서는 필기 도구가 기본으로 화면 위에 표시됩니다. 다이어리 메뉴에서 위아래로 옮기면 이 브라우저가 위치를 기억합니다.</p>
      <p>‘올가미’로 손글씨를 둘러싸세요. ‘등록’을 누르면 원래 필기를 유지한 채 위치에서 추정한 날짜·시간으로 일정이나 할 일에 연결합니다. 연결 배지를 눌러 글꼴 표시로 전환하거나 원래 손글씨로 되돌릴 수 있고, 일정이 바뀌면 원래 자리에 변경 표시가 붙습니다.</p>
      <p>올가미 점선 안을 끌어 옮기거나 두 손가락으로 벌리고 비틀어 크기를 바꾸고 회전할 수 있습니다. ‘색상’을 눌러 선택한 획의 색을 바꾸고, 도구 모음의 ‘완료’를 누르면 선택이 풀립니다.</p>
      <p>‘복사’와 ‘붙여넣기’를 차례로 누르고 글씨를 놓을 곳을 짚으세요. 다른 날짜에 붙이려면 복사 후 화살표로 돌아가 날짜를 바꾸세요. ‘삭제’는 선택한 획만 지웁니다. 붙여넣기와 삭제는 각각 한 번에 취소할 수 있습니다.</p>
      <p>펜이나 형광펜을 한 번 더 눌러 색과 굵기를 바꾸세요. ‘직접 선택’으로 원하는 색을 고른 뒤 ‘색상 저장’을 누르면 두 도구에서 함께 쓸 수 있습니다. 저장한 색을 누르고 ‘저장 해제’를 누르면 목록에서 빠집니다.</p>
      <p>펜은 작은 글씨의 떨림을 자동으로 줄입니다. ‘펜 필압에 따라 굵기 조절’을 켜면 필압을 지원하는 펜은 힘을 줄수록 선이 굵어집니다.</p>
      <p>iPad의 기본 설정은 ‘펜 전용’입니다. 펜을 떼고 한 손가락으로 지면을 옮기세요. ‘손가락으로도 필기’를 선택하면 한 손가락으로 쓰거나 지울 수 있습니다. 두 방식 모두 두 손가락으로 지면을 확대하거나 옮길 수 있습니다.</p>
      <p>스티커나 ‘내 사진 추가’를 고른 뒤 붙일 곳을 누르세요. 선택 도구에서 한 손가락으로 옮기고, 두 손가락으로 벌리거나 오므려 크기를 바꾸세요. 손가락을 비틀면 스티커가 회전합니다.</p>
      <p>‘획 지우기’는 닿은 획이나 스티커를 지웁니다. ‘일부 지우기’는 지나간 부분의 필기만 지웁니다. 방식을 고르고 슬라이더로 크기를 조절한 뒤 ‘완료’를 누르세요.</p>
      <p>‘필기 한 번에 지우기’에서 지울 영역을 고르세요. ‘전체’는 현재 다이어리의 두 영역에 쓴 펜과 형광펜 자국만 지웁니다. 같은 화면에서 ‘실행 취소’를 한 번 누르면 복원됩니다.</p>
      <p>필기하거나 지울 때는 글자 선택과 메모 입력이 잠깁니다. 선택 도구로 돌아오면 일정과 목표를 편집하거나 메모를 입력할 수 있습니다.</p>
      <p>빈 곳에서 두 손가락을 벌려 지면을 확대하고 함께 움직여 옮기세요. 배율을 누르면 원래 크기로 돌아옵니다.</p>
      <p>다이어리 메뉴의 PDF 저장을 누르면 양쪽 지면을 함께 저장합니다. 필기와 스티커를 다른 기기와 공유하려면 각 기기의 ‘필기 동기화 설정’에서 자동 동기화를 켜세요.</p>`,'diary-menu diary-help');
  }
  function mountDiaryInk(book,periodKey,scroll){
    const owner=diaryOwner(), key=owner+':'+periodKey;
    diaryResize?.disconnect();
    const sheets=[...book.querySelectorAll('.diary-sheet')];
    const layers=sheets.map(sheet=>{
      const layer=el('<svg class="diary-ink" viewBox="0 0 724 912" preserveAspectRatio="none" aria-hidden="true"></svg>');
      sheet.appendChild(layer);
      return layer;
    });
    const q=sel=>book.querySelector(sel);
    const buttons=[...book.querySelectorAll('[data-tool]')];
    const status=el('<button class="diary-retry">필기 저장 다시 시도</button>');
    book.appendChild(status);
    let pendingSticker='', selected='', marker=diaryPen.tool==='marker', lastPen=null, lasso=null, pasting=false;
    const paste=q('.diary-lasso-paste');
    if(diaryPen.tool==='sticker') diaryPen.tool='select';
    const page=unsavedInk.get(key) || (diaryPage?.key===key && diaryPage.ready ? diaryPage :
      {key,items:new Map(),gone:new Map(),dirty:new Map(),undo:[],redo:[],ready:false});
    diaryPage=page;
    status.onclick=()=>{ if(page.ready) saveDiaryInk(page,[]); else renderDiary(); };
    if(page.dirty.size) saveDiaryInk(page,[]);
    const current=()=>book.isConnected && page===diaryPage && key===diaryOwner()+':'+book.dataset.period;
    const svgNS='http://www.w3.org/2000/svg';
    const nodes=new Map();
    const {penStart,penEnd,allowTouch}=mountDiaryZoom(book,scroll,beginPinch,cancelTouch,()=>!!lasso&&!pasting);
    // 월간 달력과 오른쪽 노트의 폭이 달라도 스티커가 길쭉하게 늘어나지 않게 한다.
    function positionSticker(node,item){
      const rect=layers[item.side].getBoundingClientRect();
      const ratio=rect.width && rect.height?Math.sqrt((rect.height/912)/(rect.width/724)):1;
      node.setAttribute('transform',`translate(${item.x} ${item.y}) scale(${ratio} ${1/ratio}) rotate(${item.angle})`);
    }
    function positionPanel(){
      if(book.classList.contains('tools-top')) book.style.setProperty('--tools-edge',q('.diary-scroll').offsetTop+'px');
    }
    if(window.ResizeObserver){
      diaryResize=new ResizeObserver(()=>{
        if(!current()) return;
        positionPanel();
        for(const item of page.items.values()){
          const node=nodes.get(item.id);
          if(item.emoji && node && diaryGesture?.id!==item.id) positionSticker(node,item);
        }
      });
      // 배율만 바뀌면 스티커의 가로세로 비율은 그대로다.
      book.querySelectorAll('.diary-paper').forEach(paper=>diaryResize.observe(paper));
      diaryResize.observe(q('.diary-dock'));
    }
    function strokeStyle(node,item){
      const filled=diaryFilledInk(item);
      node.setAttribute('fill',filled?item.color:'none');
      node.setAttribute('stroke',filled?'none':item.color);
      node.setAttribute('stroke-width',item.width);
      node.setAttribute('stroke-linecap','round');
      node.setAttribute('stroke-linejoin','round');
      if(item.marker) node.setAttribute('opacity','0.45');
    }
    let hiddenIds=hiddenInkIdsForPeriod(periodKey);
    function paint(item){
      const sticker=!!item.emoji;
      const art=sticker && Object.prototype.hasOwnProperty.call(diaryArt,item.emoji);
      let node=nodes.get(item.id);
      if(!node){
        node=document.createElementNS(svgNS,item.image?'image':art?'use':sticker?'text':'path');
        node.dataset.id=item.id;
        nodes.set(item.id,node);
      }
      if(sticker){
        if(art||item.image){
          if(art) node.setAttribute('href','#'+item.emoji);
          else if(!node.hasAttribute('href')){
            const dimensions=diaryPhotoSize(item.image);
            if(!dimensions) return;
            node.dataset.aspect=dimensions[0]/dimensions[1];
            node.setAttribute('href',item.image);
          }
          const aspect=+node.dataset.aspect||1;
          const w=item.size*Math.min(1,aspect),h=item.size*Math.min(1,1/aspect);
          node.setAttribute('x',-w/2); node.setAttribute('y',-h/2);
          node.setAttribute('width',w); node.setAttribute('height',h);
        }else{
          node.textContent=item.emoji;
          node.setAttribute('font-size',item.size);
          node.setAttribute('text-anchor','middle');
          node.setAttribute('y','.34em');
        }
        positionSticker(node,item);
      }else{
        node.setAttribute('d',diaryInkPath(item));
        strokeStyle(node,item);
        node.classList.toggle('ink-hidden',hiddenIds.has(item.id));
      }
      node.classList.toggle('chosen',selected===item.id);
      if(node.parentNode!==layers[item.side]) layers[item.side].appendChild(node);
    }
    function syncInkLinksOverlay(){
      hiddenIds=hiddenInkIdsForPeriod(periodKey);
      for(const [id,node] of nodes.entries()){
        const item=page.items.get(id);
        if(item && !item.emoji) node.classList.toggle('ink-hidden',hiddenIds.has(id));
      }
      const hosts=[...book.querySelectorAll('.diary-ink-links')];
      hosts.forEach(h=>h.replaceChildren());
      if(periodKey.startsWith('day:')){
        const dayDS=periodKey.slice(4);
        book.querySelectorAll('.diary-block[data-target-id]').forEach(blk=>{
          const isEv=blk.classList.contains('event');
          const item=isEv?(state.events||[]).find(x=>x.id===blk.dataset.targetId):(state.tasks||[]).find(x=>x.id===blk.dataset.targetId);
          const hasStrokes=!page.ready || (state.diaryAnchors||[]).some(l=>l.periodKey===periodKey&&l.side===0&&l.targetId===item?.id&&(l.strokeIds||[]).some(sid=>page.items.has(sid)));
          blk.classList.toggle('ink-underlay',!!(item && hasStrokes && hasUnmovedDayTimelineInkLink(dayDS,item,isEv)));
        });
      }
      for(const {link,target} of activePeriodInkLinks(periodKey)){
        const {box,hasStrokes,side}=liveInkLinkBox(link,page.items);
        if(page.ready && !hasStrokes && link.display==='ink') continue;
        const host=hosts[side]; if(!host) continue;
        const sched=inkLinkScheduleState(link,target);
        const done=link.targetType==='task'&&isDone(target);
        const anchor=el(`<div class="diary-link-anchor" data-link-id="${esc(link.id)}"></div>`);
        anchor.style.left=(box.left/724*100).toFixed(3)+'%';
        anchor.style.top=(box.top/912*100).toFixed(3)+'%';
        anchor.style.width=(Math.max(36,box.right-box.left)/724*100).toFixed(3)+'%';
        anchor.style.minHeight=(Math.max(22,box.bottom-box.top)/912*100).toFixed(3)+'%';
        if(link.display==='font'){
          const fb=el(`<button type="button" class="diary-link-font${done?' finished':''}${sched.moved?' moved':''}"${fontAttr(target)} aria-label="${esc(target.title)} 연결 정보"><span class="diary-link-font-text">${esc(target.title)}</span></button>`);
          fb.onclick=e=>{ e.stopPropagation(); openInkLinkPopup(book,link.id,syncInkLinksOverlay); };
          anchor.appendChild(fb);
        }
        const pillText=sched.moved?`변경 ${esc(sched.movedLabel)}`:(done?'✓ 완료':cic(link.targetType==='event'?'cal':'list'));
        const pill=el(`<button type="button" class="diary-link-pill${done?' done':''}${sched.moved?' moved':''}" title="${esc(target.title)}" aria-label="${esc(target.title)} ${sched.moved?'변경 '+esc(sched.movedLabel):'연결 정보'}">${pillText}</button>`);
        pill.onclick=e=>{ e.stopPropagation(); openInkLinkPopup(book,link.id,syncInkLinksOverlay); };
        anchor.appendChild(pill);
        host.appendChild(anchor);
      }
    }
    function renderTools(){
      if(book.dataset.tool!==diaryPen.tool) setDiaryTextLock(book,isWriting());
      book.dataset.tool=diaryPen.tool;
      book.classList.toggle('pen-only',diaryPen.penOnly);
      paste.disabled=!page.ready || inkClipboard?.owner!==owner;
      paste.hidden=!lasso && (paste.disabled || !['select','lasso'].includes(diaryPen.tool));
      book.classList.toggle('has-paste',!paste.hidden);
      paste.setAttribute('aria-pressed',String(pasting));
      for(const b of buttons){
        const t=b.dataset.tool;
        if(['select','lasso','pen','marker','eraser','sticker'].includes(t)) b.setAttribute('aria-pressed',String(t===diaryPen.tool));
        b.disabled=!page.ready || ((t==='undo'||t==='redo')&&!page[t].length);
      }
      const color=q('[data-tool=color]');
      color.title=lasso?'선택한 필기 색상':diaryTools.color;
      color.setAttribute('aria-label',color.title);
      color.querySelector('i').style.background=lasso?page.items.get(lasso.ids[0]).color:marker?diaryPen.marker:diaryPen.pen;
      q('[data-tool=eraser]').dataset.erase=diaryPen.erase;
      for(const btn of book.querySelectorAll('.diary-erase-modes button'))
        btn.setAttribute('aria-pressed',String(btn.dataset.erase===diaryPen.erase));
      if(diaryPen.tool==='eraser') for(const btn of book.querySelectorAll('[data-clear-ink]')){
        const side=btn.dataset.clearInk;
        btn.disabled=!(side==='all'?book:layers[side]).querySelector('.diary-ink path[data-id]');
      }
    }
    function refresh(){
      clearLasso();
      hiddenIds=hiddenInkIdsForPeriod(periodKey);
      nodes.clear(); layers.forEach(layer=>layer.replaceChildren());
      [...page.items.values()].sort(diaryInkOrder).forEach(paint);
      syncInkLinksOverlay();
      renderTools();
    }
    // 잘린 획은 원본과 조각을 함께 되돌린다. 일부가 다른 기기에서 바뀌면 그 작업 단위로 취소 기록을 버린다.
    page.receive=items=>{
      if(!page.ready || diaryGesture){
        page.incoming=page.incoming?mergeDiaryInk(page.incoming,items).items:items;
        return;
      }
      const changed=new Set();
      for(const item of items){
        const old=page.items.get(item.id)||page.gone.get(item.id);
        if(compareInk(item,old)<=0) continue;
        changed.add(item.id);
        if(item.deleted){ page.gone.set(item.id,item); page.items.delete(item.id); }
        else{ page.items.set(item.id,item); page.gone.delete(item.id); }
      }
      if(!changed.size) return;
      for(const k of ['undo','redo']) page[k]=page[k].filter(batch=>!batch.some(s=>changed.has(s.id)));
      if(changed.has(selected)){ selected=''; q('.diary-sticker-edit')?.remove(); }
      if(current()) refresh();
    };
    function receivePending(){
      if(!page.incoming) return;
      const items=page.incoming; page.incoming=null;
      page.receive(items);
    }
    function apply(batch,reverse=false){
      const changes=[];
      for(const step of batch){
        const source=reverse?step.before:step.after;
        const previous=page.items.get(step.id)||page.gone.get(step.id);
        const updatedAt=Math.max(Date.now(),inkVersion(previous)+1);
        const value=source?{...source,updatedAt}:null;
        if(value){
          page.gone.delete(step.id);
          page.items.set(step.id,value);
          paint(value);
        }else{
          if(!key.startsWith('local:')) page.gone.set(step.id,{id:step.id,deleted:true,updatedAt});
          page.items.delete(step.id);
          nodes.get(step.id)?.remove();
          nodes.delete(step.id);
        }
        changes.push({id:step.id,value:value||page.gone.get(step.id),photo:Boolean((source||previous)?.image)});
      }
      saveDiaryInk(page,changes);
      // 삭제 복원과 지면 간 이동은 그린 순서까지 복구한다.
      if(batch.some(s=>(reverse&&!s.after) || (s.before&&s.after&&s.before.side!==s.after.side))) refresh();
      else { syncInkLinksOverlay(); renderTools(); }
    }
    function commit(batch){
      if(!batch.length) return;
      page.redo.length=0;
      page.undo.push(batch);
      if(page.undo.length>60) page.undo.shift();
      apply(batch);
    }
    function deleteInk(batch,message){
      toast(message,()=>{
        // 알림이 떠 있는 동안 새로 쓴 획이나 다른 지면의 작업을 취소하지 않는다.
        if(!current()||diaryGesture||page.undo[page.undo.length-1]!==batch) return toast('화면이나 필기가 바뀌어 이 알림에서 취소할 수 없습니다.');
        q('[data-tool=undo]').click();
      });
      commit(batch);
    }
    // 같은 밀리초에 추가한 획도 다시 불러올 때 그린 순서가 바뀌지 않게 한다.
    function nextInkTime(){ return page.lastAt=Math.max(Date.now(),(page.lastAt||0)+1); }
    function setTool(t){
      if(t!==diaryPen.tool) allowTouch();
      if(selected) nodes.get(selected)?.classList.remove('chosen');
      selected=''; pendingSticker='';
      diaryPen.tool=t;
      if(t==='pen'||t==='marker') marker=t==='marker';
      renderTools();
    }
    const doneButton='<button class="diary-tool-done">완료</button>';
    function toolPopup(tool,html,position){
      positionPanel();
      const popup=diaryPopup(html,position);
      popup.dataset.panel=tool;
      const head=popup.querySelector('.diary-sticker-head')||el(`<div class="diary-tool-head"><strong>${diaryTools[tool]}</strong></div>`);
      popup.prepend(head);
      const done=head.appendChild(el(doneButton));
      done.onclick=()=>{
        popup.remove();
        q('button[data-tool='+tool+']').focus({preventScroll:true});
      };
      return popup;
    }
    function showPalette(){
      const colors=marker&&!lasso?{
        노랑:'#f8d439',살구:'#ffb36b',산호:'#ef9384',분홍:'#f894bf',보라:'#bd99ed',파랑:'#88bbef',
        하늘:'#6fd6f5',민트:'#5ad9cf',초록:'#89c9aa',연두:'#b6dc69',라임:'#e4ef66',회색:'#a8b6c4'
      }:{
        검정:'#191b21',남색:'#173864',파랑:'#264dbe',청록:'#097b82',초록:'#37785a',보라:'#805183',
        회색:'#677180',갈색:'#79553f',적갈색:'#ad483c',빨강:'#d33342',분홍:'#cc477d',주황:'#d57220'
      };
      const tool=lasso?'color':marker?'marker':'pen', widthKey=marker?'markerWidth':'width';
      const swatch=(color,name)=>`<button aria-label="${name}" data-color="${color}"><i style="background:${color}"></i></button>`;
      let saved=savedPenColors();
      const palette=`<div class="diary-colors" role="group" aria-label="기본 색상">${Object.entries(colors).map(([name,c])=>swatch(c,name)).join('')}</div>
        <div class="diary-custom-color"><label><input type="color" aria-label="직접 색상 선택">직접 선택</label><button data-save-color></button></div>
        <div class="diary-saved-colors"><small>저장한 색</small><div class="diary-colors" role="group" aria-label="저장한 색"></div></div>`;
      const popup=toolPopup(tool,lasso?palette:palette+`
        ${marker?'<div class="diary-marker-preview"><i></i></div>':'<svg class="diary-pen-preview" viewBox="0 0 120 42" aria-label="필기 미리보기"><path/></svg>'}
        <label class="diary-width">${marker?'형광펜':'펜'} 굵기<input data-width type="range" min="${marker?4:1}" max="${marker?32:10}" step="${marker ? .5 : .1}" value="${diaryPen[widthKey]}" aria-label="${marker?'형광펜':'펜'} 굵기"><output></output></label>
        ${marker?'':`<label><input type="checkbox" data-pressure ${diaryPen.pressure?'checked':''}> 펜 필압에 따라 굵기 조절</label>`}
        ${palmOption()}`,'diary-palette diary-pen-options');
      const sample=marker||lasso?null:diaryPenSample(lastPen);
      const slider=popup.querySelector('[data-width]');
      function preview(){
        const width=diaryPen[widthKey];
        popup.querySelector('output').textContent=width.toFixed(1);
        if(marker){
          const line=popup.querySelector('.diary-marker-preview i');
          line.style.height=width+'px'; line.style.background=diaryPen.marker;
          return;
        }
        const path=popup.querySelector('.diary-pen-preview path');
        const item={linear:true,width,color:diaryPen.pen,points:sample.points,pressures:diaryPen.pressure?sample.pressures:null};
        strokeStyle(path,item);
        path.setAttribute('d',diaryInkPath(item));
      }
      const picker=popup.querySelector('input[type=color]'), saveColor=popup.querySelector('[data-save-color]');
      const favorites=popup.querySelector('.diary-saved-colors');
      function renderSaved(){
        favorites.hidden=!saved.length;
        favorites.querySelector('.diary-colors').innerHTML=saved.map(c=>swatch(c,'저장한 색 '+c)).join('');
      }
      const activeColor=()=>lasso?page.items.get(lasso.ids[0]).color:diaryPen[tool];
      function update(){
        const color=activeColor();
        if(picker.value!==color) picker.value=color;
        saveColor.textContent=saved.includes(color)?'저장 해제':'색상 저장';
        const mixed=lasso&&lasso.ids.some(id=>page.items.get(id).color!==color);
        for(const b of popup.querySelectorAll('[data-color]')) b.setAttribute('aria-pressed',String(!mixed&&b.dataset.color===color));
        q('[data-tool=color] i').style.background=color;
        if(!lasso) preview();
      }
      function choose(color){
        if(!validDiaryColor(color)||!popup.isConnected||!current()) return;
        if(lasso){
          const batch=[];
          for(const id of lasso.ids){
            const before=page.items.get(id);
            if(before.color!==color) batch.push({id,before,after:{...before,color}});
          }
          commit(batch);
        }else{
          if(color===diaryPen[tool]) return;
          diaryPen[tool]=color;
          savePenSetting(tool+'Color',color);
        }
        update();
      }
      popup.onclick=e=>{
        const button=e.target.closest('[data-color]');
        if(button) choose(button.dataset.color);
      };
      picker.onchange=()=>choose(picker.value);
      if(!lasso) picker.oninput=picker.onchange;
      saveColor.onclick=()=>{
        const color=activeColor();
        const next=saved.includes(color)?saved.filter(c=>c!==color):[color,...saved];
        if(!savePenSetting('colors',JSON.stringify(next))) return;
        saved=next;
        renderSaved();
        update();
      };
      renderSaved();
      if(lasso){
        popup.querySelector('strong').textContent='선택한 필기 색상';
        popup.querySelector('.diary-tool-done').textContent='닫기';
        update();
        return;
      }
      slider.oninput=slider.onchange=()=>{
        diaryPen[widthKey]=slider.valueAsNumber;
        preview();
        savePenSetting(marker?'markerWidth':'penWidth',slider.value);
      };
      bindPalmOption(popup);
      if(!marker) popup.querySelector('[data-pressure]').onchange=e=>{
        diaryPen.pressure=e.target.checked;
        savePenSetting('pressure',diaryPen.pressure?'1':'0');
        preview();
      };
      setTool(tool);
      update();
    }
    function palmOption(){
      return `<div class="diary-palm" role="radiogroup" aria-label="필기 방식">
          <label><input type="radio" name="diaryInput" data-pen-only ${diaryPen.penOnly?'checked':''}> 펜 전용</label>
          <label><input type="radio" name="diaryInput" data-finger ${diaryPen.penOnly?'':'checked'}> 손가락으로도 필기</label>
        </div>
        <small>펜 전용에서는 한 손가락으로 지면을 옮깁니다. 두 방식 모두 두 손가락으로 확대하거나 축소할 수 있습니다.</small>`;
    }
    function bindPalmOption(popup){
      popup.querySelector('.diary-palm').onchange=()=>{
        diaryPen.penOnly=popup.querySelector('[data-pen-only]').checked;
        savePenSetting('penOnly',diaryPen.penOnly?'1':'0');
        allowTouch();
        renderTools();
      };
    }
    function showSticker(id,kind){
      positionPanel();
      selected=id; nodes.get(id)?.classList.add('chosen');
      const remove=`<button aria-label="스티커 삭제" data-remove>${svgIco('trash')}</button>`;
      const direct=kind==='touch'||(kind!=='mouse'&&navigator.maxTouchPoints>0);
      const popup=diaryPopup(direct?`<span>두 손가락으로 크기 조절과 회전</span><div class="diary-sticker-buttons">${remove}${doneButton}</div>`:`<div class="diary-sticker-actions">
        <button aria-label="작게" data-size="-10">−</button><button aria-label="크게" data-size="10">＋</button>
        <button aria-label="반시계 방향 회전" title="왼쪽으로 15°" data-turn="-15">↺</button>
        <button aria-label="회전" title="오른쪽으로 15°" data-turn="15">↻</button>
        ${remove}${doneButton}</div>
        <label>회전<input type="range" min="-180" max="180" step="1" aria-label="회전 각도"></label>
        <button class="diary-angle" aria-label="회전 초기화" title="0°로 되돌리기"></button>`,'diary-sticker-edit');
      popup.querySelector('[data-remove]').onclick=()=>{
        const before=page.items.get(id);
        if(!before || !current() || diaryGesture) return;
        commit([{id,before,after:null}]);
        popup.remove(); selected='';
      };
      popup.querySelector('.diary-tool-done').onclick=()=>{ popup.remove(); setTool('select'); };
      if(!direct) mouseControls(popup,id);
      const box=nodes.get(id).getBoundingClientRect(), panel=popup.getBoundingClientRect();
      if(box.bottom>panel.top-12 && box.right>panel.left && box.left<panel.right) popup.classList.add('above');
    }
    // 터치 입력이 없는 기기에서도 스티커를 편집할 수 있게 한다.
    function mouseControls(popup,id){
      const slider=popup.querySelector('input'), readout=popup.querySelector('.diary-angle');
      function update(item){
        slider.value=item.angle>180?item.angle-360:item.angle;
        readout.textContent=slider.value+'°';
        popup.querySelector('[data-size="-10"]').disabled=item.size<=28;
        popup.querySelector('[data-size="10"]').disabled=item.size>=(item.image?240:150);
      }
      function edit(changes){
        const before=page.items.get(id);
        if(!before || !current() || !popup.isConnected) return;
        const after={...before,...changes};
        if(before.angle!==after.angle||before.size!==after.size) commit([{id,before,after}]);
        update(after);
      }
      popup.querySelectorAll('[data-size],[data-turn],.diary-angle').forEach(b=>b.onclick=()=>{
        const item=page.items.get(id);
        if(!item) return;
        if(b.dataset.size) edit({size:Math.min(item.image?240:150,Math.max(28,item.size+Number(b.dataset.size)))});
        else edit({angle:b.dataset.turn?(item.angle+Number(b.dataset.turn)+360)%360:0});
      });
      // 드래그 중에는 화면만 갱신하고 손을 떼면 실행 취소 한 건으로 기록한다.
      slider.oninput=()=>{
        const item=page.items.get(id);
        if(!item||!current()||!popup.isConnected) return;
        readout.textContent=slider.value+'°';
        positionSticker(nodes.get(id),{...item,angle:+slider.value});
      };
      slider.onchange=()=>edit({angle:(+slider.value+360)%360});
      slider.onpointercancel=()=>{
        const item=page.items.get(id);
        if(item){ update(item); paint(item); }
      };
      update(page.items.get(id));
    }
    book.addEventListener('click',e=>{
      if(selected && !e.target.closest('.diary-sticker-edit,.diary-ink')){
        nodes.get(selected)?.classList.remove('chosen');
        selected='';
      }
    },true);
    buttons.forEach(b=>b.onclick=()=>{
      const t=b.dataset.tool;
      if(pasting){ pasting=false; renderTools(); }
      if(t!=='color') clearLasso();
      if(t==='undo'||t==='redo'){
        const batch=page[t].pop();
        if(!batch) return;
        page[t==='undo'?'redo':'undo'].push(batch);
        apply(batch,t==='undo');
      }else if(t==='color') showPalette();
      else if(t==='eraser'){
        const popup=toolPopup(t,`<div class="diary-erase-modes"><button data-erase="stroke">획 지우기</button><button data-erase="part">일부 지우기</button></div>
          <div class="diary-eraser-preview" aria-hidden="true"><i></i></div>
          <label class="diary-width">지우개 크기<input data-eraser-size type="range" min="6" max="60" value="${diaryPen.eraserSize}" aria-label="지우개 크기"><output></output></label>
          ${palmOption()}
          <div class="diary-clear" role="group" aria-labelledby="diaryClearLabel">
            <span id="diaryClearLabel">필기 한 번에 지우기</span>
            ${sheets.map((sheet,i)=>`<button data-clear-ink="${i}">${esc(sheet.getAttribute('aria-label'))}</button>`).join('')}
            <button data-clear-ink="all">전체</button>
          </div>`,'diary-palette diary-eraser');
        setTool(t);
        const slider=popup.querySelector('[data-eraser-size]');
        const preview=()=>{
          popup.querySelector('.diary-eraser-preview i').style.width=slider.value+'px';
          popup.querySelector('output').textContent=slider.value+'px';
        };
        slider.oninput=slider.onchange=()=>{
          diaryPen.eraserSize=slider.valueAsNumber;
          preview();
          savePenSetting('eraserSize',slider.value);
        };
        preview();
        bindPalmOption(popup);
        for(const btn of popup.querySelectorAll('[data-erase]')) btn.onclick=()=>{
          diaryPen.erase=btn.dataset.erase;
          renderTools();
        };
        popup.querySelectorAll('[data-clear-ink]').forEach(btn=>btn.onclick=()=>{
          if(!current()||diaryGesture||!popup.isConnected) return;
          const side=btn.dataset.clearInk, target=side==='all'?'현재 보기의 두 영역':btn.textContent+' 영역';
          const batch=[];
          for(const [id,before] of page.items){
            if(before.points && (side==='all'||before.side===+side)) batch.push({id,before,after:null});
          }
          if(!batch.length||!confirm(target+'에서 펜과 형광펜 자국을 모두 지울까요?\n스티커와 입력한 메모는 그대로 남습니다.')) return;
          popup.remove();
          deleteInk(batch,target+'의 필기를 지웠습니다.');
        });
      }
      else if(t==='sticker'){
        const art=Object.entries(diaryArt).map(([id,name])=>`<button data-art="${id}" aria-label="${name} 스티커"><svg aria-hidden="true"><use href="#${id}"></use></svg></button>`).join('');
        const groups=Object.entries(diaryEmojiGroups);
        const tabs=groups.map(([name],i)=>`<button data-group="${i}" aria-pressed="${i===0}">${name}</button>`).join('');
        const emoji=groups.map(([,items],i)=>`<div class="diary-stickers"${i?' hidden':''}>${items.map(s=>`<button>${s}</button>`).join('')}</div>`).join('');
        const popup=toolPopup(t,`<div class="diary-sticker-head"><strong>스티커</strong>
          <button class="diary-photo">${svgIco('plus')} 내 사진 추가</button>
          <input type="file" accept="image/png,image/jpeg,image/webp" hidden></div>
          <small class="diary-photo-note">${inkEnabled()?'붙인 사진의 축소본도 계정에 동기화됩니다.':'사진은 축소해 이 브라우저에 저장합니다.'}</small><div class="diary-art">${art}</div>
          <small>이모티콘</small><div class="diary-emoji-tabs">${tabs}</div>${emoji}`,'diary-decor');
        const photo=popup.querySelector('.diary-photo'), file=popup.querySelector('input');
        photo.onclick=()=>file.click();
        file.onchange=async()=>{
          const picked=file.files[0]; if(!picked) return;
          photo.disabled=true; photo.textContent='준비 중…';
          try{
            const image=await diaryPhoto(picked);
            if(!current()||!popup.isConnected) return;
            setTool('sticker'); pendingSticker={emoji:'photo',image};
            popup.remove(); toast('사진을 붙일 곳을 누르세요.');
          }catch(err){
            if(!current()||!popup.isConnected) return;
            file.value=''; photo.disabled=false; photo.textContent='내 사진 추가';
            toast('20MB 이하의 PNG, JPG, WebP 사진을 선택하세요.');
          }
        };
        const choices=popup.querySelectorAll('[data-group]');
        choices.forEach((btn,i)=>btn.onclick=()=>{
          choices.forEach(b=>b.setAttribute('aria-pressed',String(btn===b)));
          popup.querySelectorAll('.diary-stickers').forEach((list,n)=>list.hidden=n!==i);
        });
        popup.querySelectorAll('.diary-art button,.diary-stickers button').forEach(btn=>btn.onclick=()=>{
          setTool('sticker'); pendingSticker={emoji:btn.dataset.art||btn.textContent}; popup.remove();
          toast('붙일 곳을 누르세요.');
        });
      }else if((t==='pen'||t==='marker')&&t===diaryPen.tool) showPalette();
      else setTool(t);
    });
    // 100% 기준으로 보관해야 배율을 바꾼 뒤 붙여도 글씨 크기가 같다.
    function paperSize(side){
      const rect=layers[side].getBoundingClientRect(), scale=+q('.diary-scroll').dataset.scale;
      return {width:rect.width/scale,height:rect.height/scale};
    }
    q('.diary-lasso-register').onclick=()=>{
      if(!current()||!lasso||diaryGesture) return;
      const existing=findLassoInkLink(periodKey,lasso.side,lasso.ids);
      if(existing){
        openInkLinkPopup(book,existing.link.id,()=>{ clearLasso(); syncInkLinksOverlay(); });
        return;
      }
      const strokes=lasso.ids.map(id=>page.items.get(id)).filter(Boolean);
      openInkRegisterPopup({
        book,periodKey,mode:diaryMode,ds:diaryDate,side:lasso.side,
        ids:lasso.ids.slice(),box:{...lasso.box},strokes,
        onRegistered(){ clearLasso(); setTool('select'); renderDiary(); }
      });
    };
    q('.diary-lasso-copy').onclick=()=>{
      if(!current()||!lasso||diaryGesture) return;
      const strokes=lasso.ids.map(id=>page.items.get(id)).sort(diaryInkOrder);
      inkClipboard={owner,strokes,box:lasso.box,...paperSize(lasso.side)};
      pasting=false;
      renderTools();
      toast(strokes.length+'획을 복사했습니다.');
    };
    q('.diary-lasso-delete').onclick=()=>{
      if(!current()||!lasso||diaryGesture) return;
      const batch=lasso.ids.map(id=>({id,before:page.items.get(id),after:null}));
      clearLasso();
      deleteInk(batch,'선택한 '+batch.length+'획을 삭제했습니다.');
    };
    paste.onclick=()=>{
      if(!current()||diaryGesture||inkClipboard?.owner!==owner) return;
      if(diaryPen.tool==='select') setTool('lasso');
      pasting=!pasting;
      renderTools();
      toast(pasting?'붙여넣을 곳을 짚으세요.':'붙여넣기를 취소했습니다.');
    };
    function pasteInk(side,point){
      if(inkClipboard?.owner!==owner) return;
      const shift=diaryPasteMove(inkClipboard,paperSize(side),point);
      const batch=inkClipboard.strokes.map(stroke=>{
        const id=uid();
        return {id,after:{...stroke,id,side,at:nextInkTime(),points:diaryMovedPoints(stroke.points,shift)}};
      });
      clearLasso();
      toast(batch.length+'획을 붙여넣었습니다.');
      commit(batch);
      showLasso(batch.map(s=>s.id),side);
    }
    function clearLasso(keepEdit=false){
      pasting=false;
      if(!lasso) return;
      q('[data-panel=color]')?.remove();
      if(!keepEdit) q('.diary-lasso-edit')?.remove();
      lasso.frame.remove();
      for(const id of lasso.ids) nodes.get(id)?.classList.remove('chosen');
      lasso=null;
      book.classList.remove('has-lasso');
      q('.diary-lasso-info').textContent='';
      const tfBtn=q('.diary-lasso-transform'); if(tfBtn) tfBtn.hidden=true;
      renderTools();
    }
    q('.diary-lasso-done').onclick=()=>clearLasso();
    function transformLassoBy(scaleFactor, turnDeg){
      if(!current()||!lasso||diaryGesture) return;
      const {ids,side,box}=lasso;
      const rect=layers[side].getBoundingClientRect();
      if(!rect.width||!rect.height) return;
      const cx=rect.left+(box.left+box.right)/2*rect.width/724;
      const cy=rect.top+(box.top+box.bottom)/2*rect.height/912;
      const start=diaryFingerPair([cx-50,cy],[cx+50,cy]);
      const rad=turnDeg*Math.PI/180, d=50*scaleFactor;
      const pair=diaryFingerPair([cx-d*Math.cos(rad),cy-d*Math.sin(rad)],[cx+d*Math.cos(rad),cy+d*Math.sin(rad)]);
      const strokes=ids.map(id=>page.items.get(id));
      const tf=pinchDiaryLasso(strokes,rect,start,pair);
      const batch=[];
      for(const before of strokes){
        const after=diaryTransformedStroke(before,tf);
        if(before.width!==after.width || before.points.some((p,i)=>p[0]!==after.points[i][0]||p[1]!==after.points[i][1]))
          batch.push({id:before.id,before,after});
      }
      if(!batch.length) return;
      clearLasso(true);
      commit(batch);
      showLasso(ids,side,'mouse');
    }
    q('.diary-lasso-transform').onclick=()=>{
      if(!current()||!lasso||diaryGesture) return;
      const existing=q('.diary-lasso-edit');
      if(existing){ existing.remove(); return; }
      const pop=diaryPopup(`<button data-lscale="0.85" aria-label="축소" title="작게">−</button>
        <button data-lscale="1.18" aria-label="확대" title="크게">＋</button>
        <button data-lturn="-15" aria-label="반시계 방향 15도 회전" title="왼쪽으로 15°">↺</button>
        <button data-lturn="15" aria-label="시계 방향 15도 회전" title="오른쪽으로 15°">↻</button>
        <button class="diary-tool-done">닫기</button>`,'diary-lasso-edit');
      pop.querySelectorAll('[data-lscale]').forEach(b=>b.onclick=()=>transformLassoBy(+b.dataset.lscale,0));
      pop.querySelectorAll('[data-lturn]').forEach(b=>b.onclick=()=>transformLassoBy(1,+b.dataset.lturn));
      pop.querySelector('.diary-tool-done').onclick=()=>pop.remove();
    };
    function showLasso(ids,side,kind=''){
      const box=diaryInkBounds(ids.map(id=>page.items.get(id)));
      const frame=document.createElementNS(svgNS,'rect');
      frame.classList.add('diary-lasso');
      frame.setAttribute('x',box.left-6); frame.setAttribute('y',box.top-6);
      frame.setAttribute('width',box.right-box.left+12); frame.setAttribute('height',box.bottom-box.top+12);
      frame.setAttribute('rx',4);
      layers[side].appendChild(frame);
      for(const id of ids) nodes.get(id).classList.add('chosen');
      lasso={ids,side,box,frame};
      book.classList.add('has-lasso');
      q('.diary-lasso-info').textContent=ids.length+'획 선택';
      const regBtn=q('.diary-lasso-register');
      if(regBtn){
        const linked=findLassoInkLink(periodKey,side,ids);
        regBtn.textContent=linked?'연결 보기':'등록';
      }
      const tfBtn=q('.diary-lasso-transform');
      if(tfBtn) tfBtn.hidden = kind==='touch' || (kind!=='mouse' && navigator.maxTouchPoints>0);
      renderTools();
    }
    function startLasso(g){
      if(pasting){ g.paste=true; return; }
      const [x,y]=g.start, box=lasso?.box;
      if(lasso?.side===g.side && x>=box.left-6 && x<=box.right+6 && y>=box.top-6 && y<=box.bottom+6){
        g.rects=layers.map(layer=>layer.getBoundingClientRect());
        g.drag=[...lasso.ids.map(id=>nodes.get(id)),lasso.frame];
        return;
      }
      // 두 손가락으로 작은 선택 영역을 감쌀 때 첫 손가락이 바깥에 닿아도 기존 선택을 바로 지우지 않는다.
      if(lasso) lasso.frame.setAttribute('display','none');
      g.loop=[g.start];
      g.outline=document.createElementNS(svgNS,'polygon');
      g.outline.classList.add('diary-lasso');
      layers[g.side].appendChild(g.outline);
    }
    function moveLasso(g,e,samples){
      if(g.paste){
        const r=g.rect;
        g.place=e.clientX>=r.left && e.clientX<=r.right && e.clientY>=r.top && e.clientY<=r.bottom
          ?diaryPoint(r,e.clientX,e.clientY,100):null;
        return;
      }
      if(g.loop){
        for(const p of [...samples,e]){
          const next=diaryPoint(g.rect,p.clientX,p.clientY), last=g.loop[g.loop.length-1];
          if(Math.hypot(next[0]-last[0],next[1]-last[1])>=1) g.loop.push(next);
        }
        g.outline.setAttribute('points',g.loop.join(' '));
        return;
      }
      // 월간의 양쪽 지면은 폭이 다르다. 옮긴 뒤에도 화면에서 보이는 글자 크기를 유지한다.
      const other=1-g.side, r=g.rects[other], b=lasso.box;
      const fits=r.width>0 && r.height>0 && (b.right-b.left)*g.rect.width<=724*r.width && (b.bottom-b.top)*g.rect.height<=912*r.height;
      const side=fits && e.clientX>=r.left && e.clientX<=r.right && e.clientY>=r.top && e.clientY<=r.bottom?other:g.side;
      const rect=g.rects[side], p=diaryPoint(rect,e.clientX,e.clientY,100);
      g.shift=diaryLassoMove(b,g.start,p,g.rect.width/rect.width,g.rect.height/rect.height);
      const {sx,sy,dx,dy}=g.shift;
      g.to=side;
      if(side!==g.side) g.crossed=true;
      for(const node of g.drag){
        if(node.parentNode!==layers[side]) layers[side].appendChild(node);
        node.setAttribute('transform',`translate(${dx} ${dy}) scale(${sx} ${sy})`);
      }
    }
    function finishLasso(g,done){
      if(g.paste){
        pasting=false;
        if(done && g.place) pasteInk(g.side,g.place);
        else renderTools();
        return;
      }
      if(g.loop){
        g.outline.remove();
        if(!done){ lasso?.frame.removeAttribute('display'); return; }
        clearLasso();
        if(g.loop.length<3) return;
        const ids=diaryLassoIds(page.items.values(),g.side,g.loop);
        if(ids.length) showLasso(ids,g.side,g.kind);
        else toast('선택된 필기가 없습니다. 획 전체를 둘러싸세요.');
        return;
      }
      if(g.pinch){
        for(const node of g.drag) node.removeAttribute('transform');
        const {ids,side}=lasso;
        if(!done){
          if(g.crossed){ refresh(); showLasso(ids,side); }
          return;
        }
        const batch=[];
        for(const stroke of g.baseStrokes){
          const before=page.items.get(stroke.id);
          const after=g.transform?diaryTransformedStroke(stroke,g.transform):stroke;
          if(before.side!==after.side || before.width!==after.width ||
             before.points.some((p,i)=>p[0]!==after.points[i][0]||p[1]!==after.points[i][1]))
            batch.push({id:stroke.id,before,after});
        }
        if(!batch.length){
          if(g.crossed){ refresh(); showLasso(ids,side); }
          return;
        }
        clearLasso();
        commit(batch);
        if(g.crossed && g.baseSide===side) refresh();
        showLasso(ids,g.baseSide);
        return;
      }
      for(const node of g.drag) node.removeAttribute('transform');
      const {ids,side}=lasso;
      if(!done || !g.shift || (side===g.to && !g.shift.dx && !g.shift.dy)){
        if(g.crossed){ refresh(); showLasso(ids,side); }
        return;
      }
      const batch=ids.map(id=>{
        const before=page.items.get(id);
        const points=diaryMovedPoints(before.points,g.shift);
        return {id,before,after:{...before,side:g.to,points}};
      });
      clearLasso();
      commit(batch);
      if(g.crossed && g.to===side) refresh();
      showLasso(ids,g.to);
    }
    function capturePointer(layer,id){
      if(id==null) return;
      // iPad가 이미 취소한 포인터여도 나머지 입력의 처리를 막지 않는다.
      try{ layer.setPointerCapture?.(id); }catch(err){ if(err.name!=='NotFoundError') throw err; }
    }
    function down(e,side,stylus=null){
      const penEraser=e.pointerType==='pen' && e.button===5;
      if(!current() || !page.ready || book.classList.contains('zooming') || (e.button!==0&&!penEraser)) return;
      const tool=penEraser?'eraser':diaryPen.tool;
      if(e.pointerType==='touch' && diaryPen.penOnly && isWriting(tool)) return;
      const layer=layers[side], rect=layer.getBoundingClientRect();
      if(!rect.width||!rect.height) return;
      const prior=diaryGesture;
      if(prior){
        if(e.pointerType!=='pen'||prior.kind!=='pen'||!isWriting(prior.tool)) return;
        // 한 번의 펜 접촉이 두 API에서 서로 다른 순서로 올 수 있다. 같은 시작점에서만 합친다.
        if(prior.draft && prior.side===side && prior.tool===tool &&
           Math.hypot(e.clientX-prior.px,e.clientY-prior.py)<=2){
          if(stylus!=null && prior.stylus==null){
            prior.stylus=stylus;
            return;
          }
          if(stylus==null && prior.pointer==null){
            prior.pointer=e.pointerId;
            capturePointer(layer,e.pointerId);
            e.preventDefault();
            return;
          }
        }
        // 종료 신호가 누락된 경우에도 새 펜 접촉은 별도 획이다. 지우개는 취소한다.
        finishGesture(prior,false);
      }
      // 확대하면 원본 좌표의 반올림 오차도 커지므로 펜은 보정점과 같은 소수 둘째 자리로 기록한다.
      const point=diaryPoint(rect,e.clientX,e.clientY,tool==='pen'||tool==='lasso'?100:10);
      const [x,y]=point;
      const before=page.items.get(e.target.dataset.id);
      if(tool==='select'&&!before?.emoji) return;
      if(selected && selected!==before?.id) nodes.get(selected)?.classList.remove('chosen');
      if(stylus==null) e.preventDefault();
      q('.diary-popup')?.remove();
      capturePointer(layer,e.pointerId);
      const id=tool==='select'?before.id:uid();
      const g=diaryGesture={id,side,tool,pointer:e.pointerId,kind:e.pointerType,rect,start:point};
      const writing=isWriting(tool);
      if(writing){
        g.interrupt=()=>{ if(current()&&diaryGesture===g) finishGesture(g,false); };
      }
      if(g.kind==='pen' && writing){
        g.px=e.clientX; g.py=e.clientY; g.stylus=stylus;
        g.started=e.timeStamp;
        g.contact=e.pressure>0;
        g.outside=ev=>ev.type==='pointermove'?move(ev):up(ev);
      }
      if(tool==='lasso'){ startLasso(g); return; }
      if(tool==='eraser'){ clearLasso(); startErase(g,e); return; }
      if(tool==='select'){ g.before=before; g.item={...before}; paint(g.item); return; }
      const at=nextInkTime();
      if(tool==='sticker'){
        g.item={id,side,x,y,...pendingSticker,size:pendingSticker.image?128:59,angle:0,at};
        paint(g.item);
        return;
      }
      g.item={id,side,points:[point],linear:true,width:marker?diaryPen.markerWidth:diaryPen.width,color:diaryPen[tool],marker,at};
      if(g.kind==='pen'&&!marker&&diaryPen.pressure) g.item.pressures=[penPressure(e)];
      g.draft=document.createElementNS(svgNS,'g');
      g.draft.setAttribute('pointer-events','none');
      strokeStyle(g.draft,g.item);
      layer.appendChild(g.draft);
      g.offset=0;
      drawDraft(g);
    }
    function penPressure(e,previous=.5){
      // 펜을 뗀 시점의 0은 마지막 획의 굵기로 해석하지 않는다.
      return e.pressure>0&&e.pressure<=1?Math.round(e.pressure*100)/100:previous;
    }
    function sample(g,e){
      const {points,pressures}=g.item, i=points.length-1, last=points[i];
      const p=diaryPoint(g.rect,e.clientX,e.clientY,g.tool==='pen'?100:10);
      if(p[0]===last[0]&&p[1]===last[1]) return;
      const lastPressure=pressures?.[i], pressure=pressures && penPressure(e,lastPressure);
      if(i && g.item.marker) points[i]=diarySmoothPoint(g.previous,last,p);
      if(i && !g.item.marker){
        const bend=diaryPenBend(g.previous,last,p,g.earlier,g.rect.width/724,g.rect.height/912);
        if(bend){
          const k=bend.inset;
          if(k){
            const near=q=>last.map((v,j)=>Math.round((v+(q[j]-v)*k)*100)/100);
            points.splice(i,1,near(g.previous),bend.mid,near(p));
            if(pressures){
              const blend=value=>Math.round((lastPressure+(value-lastPressure)*k)*1000)/1000;
              pressures.splice(i,1,blend(g.previousPressure),lastPressure,blend(pressure));
            }
          }else points[i]=bend.mid;
        }
      }
      g.earlier=g.previous;
      g.previous=last;
      points.push(p);
      if(pressures){ g.previousPressure=lastPressure; pressures.push(pressure); }
    }
    // 예측은 한 프레임의 짧은 직진 구간에서만 사용한다. 실제 획이나 지우개에는 포함하지 않는다.
    function predict(g,e){
      if(g.kind!=='pen'||e.type!=='pointermove'||!e.getPredictedEvents) return;
      const ps=g.item.points, i=ps.length-1;
      if(i<2) return;
      const next=e.getPredictedEvents()[0];
      if(!next||next.timeStamp-e.timeStamp>12) return;
      const a=ps[i-2], b=ps[i-1], c=ps[i];
      const p=diaryPoint(g.rect,next.clientX,next.clientY,g.tool==='pen'?100:10);
      const dx=c[0]-b[0],dy=c[1]-b[1], vx=p[0]-c[0],vy=p[1]-c[1];
      const len=Math.hypot(dx,dy), lead=Math.hypot(vx,vy);
      if(!len||!lead||dx*vx+dy*vy<.94*len*lead ||
        dx*(b[0]-a[0])+dy*(b[1]-a[1])<.9*len*Math.hypot(b[0]-a[0],b[1]-a[1])) return;
      const t=Math.min(1,len/lead,6/Math.hypot(vx*g.rect.width/724,vy*g.rect.height/912));
      return [c[0]+vx*t,c[1]+vy*t];
    }
    function scheduleDraft(g){
      if(g.frame==null) g.frame=requestAnimationFrame(()=>drawDraft(g));
    }
    function drawDraft(g){
      g.frame=null;
      if(diaryGesture!==g||!current()) return;
      const {points,pressures}=g.item;
      // 긴 획 앞부분은 64개 선분씩 고정해 매 프레임 끝부분만 그린다.
      for(;;){
        if(!g.tail){
          g.tail=document.createElementNS(svgNS,'path');
          g.draft.appendChild(g.tail);
        }
        const freeze=points.length>g.offset+65;
        const end=freeze?g.offset+65:points.length;
        const part={...g.item,points:points.slice(g.offset,end),pressures:pressures?.slice(g.offset,end)};
        if(!freeze&&g.predicted){
          part.points.push(g.predicted);
          if(part.pressures) part.pressures.push(pressures[pressures.length-1]);
          g.predicted=null;
          scheduleDraft(g);
        }
        g.tail.setAttribute('d',diaryInkPath(part));
        if(!freeze) break;
        g.offset+=64; g.tail=null;
      }
    }
    const ring=el('<div class="diary-eraser-ring" hidden></div>');
    book.appendChild(ring);
    function startErase(g,e){
      g.partial=diaryPen.erase==='part';
      g.radius=diaryPen.eraserSize/2;
      g.bounds=book.getBoundingClientRect();
      const view=q('.diary-scroll').getBoundingClientRect();
      g.view=view.width && view.height?view:null;
      g.targets=[];
      ring.style.width=ring.style.height=g.radius*2+'px';
      ring.hidden=false;
      const rects=layers.map(layer=>layer.getBoundingClientRect());
      for(const item of page.items.values()){
        if(item.emoji && g.partial) continue;
        const rect=rects[item.side], node=nodes.get(item.id);
        if(!node||!rect.width||!rect.height) continue;
        const sx=rect.width/724,sy=rect.height/912;
        const width=item.emoji?0:item.width*Math.sqrt(sx*sy);
        const radius=g.radius+(item.pressures?diaryPressureRadius(width,1):width/2);
        const box=node.getBoundingClientRect();
        let {left,top,right,bottom}=box;
        if(!item.emoji && !box.width && !box.height){
          left=right=rect.left+item.points[0][0]*sx;
          top=bottom=rect.top+item.points[0][1]*sy;
          for(const [x,y] of item.points){
            left=Math.min(left,rect.left+x*sx); right=Math.max(right,rect.left+x*sx);
            top=Math.min(top,rect.top+y*sy); bottom=Math.max(bottom,rect.top+y*sy);
          }
        }
        if(g.view && (bottom<view.top||top>view.bottom||right<view.left||left>view.right)) continue;
        g.targets.push({item,node,rect,sx,sy,radius,width,left,top,right,bottom});
      }
      erase(g,e);
    }
    // 한 프레임에 가는 선을 건너뛰더라도 지우개가 지나간 구간 전체를 검사한다.
    function erase(g,e){
      const x=e.clientX,y=e.clientY, from=g.last||[x,y], dx=x-from[0],dy=y-from[1];
      if(g.last && !dx && !dy) return;
      g.last=[x,y];
      // 확대 상태에서는 포인터 캡처가 도구 모음 아래의 보이지 않는 지면까지 이어진다.
      const v=g.view;
      ring.hidden=!!v && (x<v.left||x>v.right||y<v.top||y>v.bottom);
      ring.style.left=(x-g.bounds.left)+'px'; ring.style.top=(y-g.bounds.top)+'px';
      const steps=Math.max(1,Math.ceil(Math.hypot(dx,dy)/(g.radius*.6)));
      for(const target of g.targets){
        const {item,node,rect,sx,sy,radius:r,left,top,right,bottom}=target;
        if(target.parts?.length===0 || Math.max(x,from[0])<left-r || Math.min(x,from[0])>right+r ||
          Math.max(y,from[1])<top-r || Math.min(y,from[1])>bottom+r) continue;
        let hit=false;
        for(let j=1;j<=steps;j++){
          const cx=from[0]+dx*j/steps, cy=from[1]+dy*j/steps;
          if(v && (cx<v.left||cx>v.right||cy<v.top||cy>v.bottom)) continue;
          if(cx<left-r||cx>right+r||cy<top-r||cy>bottom+r) continue;
          if(item.emoji){
            const scale=Math.sqrt(sx*sy), aspect=+node.dataset.aspect||1;
            if(!touchesDiarySticker(cx-rect.left-item.x*sx,cy-rect.top-item.y*sy,
              item.size*scale*Math.min(1,aspect),item.size*scale*Math.min(1,1/aspect),item.angle,r)) continue;
            target.parts=[]; hit=true; break;
          }
          const pieces=target.parts || [target.line ||= diaryStrokeLine(item,sx,sy)];
          const next=[];
          for(const points of pieces){
            const cut=cutDiaryLine(points,cx-rect.left,cy-rect.top,sx,sy,item.pressures?g.radius:r,item.pressures?target.width:0);
            if(cut){ hit=true; next.push(...cut); }
            else next.push(points);
          }
          if(hit) target.parts=g.partial?next:[];
          if(target.parts?.length===0) break;
        }
        if(!hit) continue;
        // 손을 떼기 전까지 원본을 보존해 두 손가락 전환이나 취소 시 복구한다.
        if(!target.parts.length) node.style.opacity='0';
        else node.setAttribute('d',target.parts.map(p=>diaryInkPath(diaryFragment(item,p))).join(''));
      }
    }
    function finishErase(g){
      const batch=[];
      for(const {item,parts} of g.targets){
        if(!parts) continue;
        const after=parts.length?diaryFragment(item,parts[0]):null;
        batch.push({id:item.id,before:item,after});
        for(const points of parts.slice(1)){
          const id=uid();
          batch.push({id,after:{...diaryFragment(item,points),id}});
        }
      }
      commit(batch);
    }
    function stickerBetween(pair){
      // 작은 스티커는 두 손가락이 모두 바깥에 닿을 수 있다. 겹치면 위에 보이는 것부터 찾는다.
      for(const layer of layers){
        const r=layer.getBoundingClientRect();
        if(!r.width||!r.height||pair.x<r.left||pair.x>r.right||pair.y<r.top||pair.y>r.bottom) continue;
        const sx=r.width/724, sy=r.height/912;
        for(let node=layer.lastElementChild;node;node=node.previousElementSibling){
          const item=page.items.get(node.dataset.id);
          if(!item?.emoji) continue;
          const size=item.size*Math.sqrt(sx*sy), aspect=+node.dataset.aspect||1;
          if(touchesDiarySticker(pair.x-r.left-item.x*sx,pair.y-r.top-item.y*sy,
            size*Math.min(1,aspect),size*Math.min(1,1/aspect),item.angle,8)) return item;
        }
      }
    }
    function cancelTouch(){
      if(diaryGesture?.kind==='touch') up({type:'pointercancel',pointerId:diaryGesture.pointer});
    }
    function beginPinch(start,target,points){
      if(!current()||!page.ready) return;
      if(diaryPen.tool==='lasso'){
        if(!lasso||pasting){ cancelTouch(); return; }
        if(diaryGesture?.loop) cancelTouch();
        const prev=diaryGesture?.drag?diaryGesture:null;
        const baseSide=prev?.to??lasso.side, rect=layers[baseSide].getBoundingClientRect();
        if(!rect.width||!rect.height) return;
        if(!prev && !touchesDiaryLasso(lasso.box,rect,points[0],points[1])) return;
        const preShift=prev?.shift||null, crossed=Boolean(prev?.crossed);
        const drag=prev?.drag||[...lasso.ids.map(id=>nodes.get(id)),lasso.frame];
        // 한 손가락 이동에서 이어진 변형은 이동된 좌표에서 시작하되 취소 시 원래 위치로 복원한다.
        const baseStrokes=lasso.ids.map(id=>{
          const stroke=page.items.get(id);
          return preShift?{...stroke,side:baseSide,points:diaryMovedPoints(stroke.points,preShift)}:stroke;
        });
        const preTransform=preShift?` translate(${preShift.dx} ${preShift.dy}) scale(${preShift.sx} ${preShift.sy})`:'';
        q('.diary-popup')?.remove();
        const g=diaryGesture={tool:'lasso',kind:'touch',drag,pinch:true,baseSide,baseStrokes,crossed};
        g.interrupt=()=>{ if(current()&&diaryGesture===g) finishGesture(g,false); };
        return {
          move(pair){
            if(g!==diaryGesture||!current()) return;
            g.transform=pinchDiaryLasso(baseStrokes,rect,start,pair);
            const {a,b,c,d,e,f}=g.transform;
            const tf=`matrix(${a} ${b} ${c} ${d} ${e} ${f})${preTransform}`;
            for(const node of drag) node.setAttribute('transform',tf);
          },
          finish(done){
            if(g===diaryGesture&&current()) finishGesture(g,done);
          }
        };
      }
      if(diaryPen.tool!=='select'){
        cancelTouch();
        return;
      }
      const before=diaryGesture?.before||page.items.get(target.dataset.id)||stickerBetween(start);
      if(!before?.emoji) return;
      // 한 손가락으로 먼저 움직였다면 현재 위치에서 이어 가되, 취소할 때는 처음 위치까지 복원한다.
      const item=diaryGesture?.item||before, rect=layers[item.side].getBoundingClientRect();
      if(!rect.width||!rect.height) return;
      q('.diary-popup')?.remove();
      if(selected!==item.id) nodes.get(selected)?.classList.remove('chosen');
      selected=item.id;
      const g=diaryGesture={id:item.id,tool:'select',kind:'touch',before,item};
      paint(item);
      return {
        move(pair){
          if(g!==diaryGesture||!current()) return;
          g.item=pinchDiarySticker(item,rect,start,pair);
          paint(g.item);
        },
        finish(done){
          if(g===diaryGesture&&current()) finishGesture(g,done);
        }
      };
    }
    // 한 입력 경로가 먼저 끝나면 다른 쪽의 남은 이동을 다음 획으로 복구하지 않는다.
    let endedPointer=null, endedStylus=null;
    // 시작 신호가 빠져도 실제 펜으로 확인된 첫 좌표부터 일반 획과 같은 경로로 그린다.
    function startInk(e,side,point,stylus=null){
      penStart();
      down({clientX:point.clientX,clientY:point.clientY,pressure:point.pressure,
        pointerType:'pen',pointerId:e.pointerId??null,button:0,target:layers[side],
        timeStamp:e.timeStamp,preventDefault:()=>e.preventDefault()},side,stylus);
    }
    function stylusContact(e,side){
      if(!isInkTool()) return;
      for(const t of Array.from(e.changedTouches)){
        if(t.touchType!=='stylus'||!layers[side].contains(t.target)) continue;
        // iPad가 연속 필기를 탭이나 손글씨 입력으로 가져가지 않게 한다. 손과 함께 시작할 때는 이동부터 막는다.
        if(e.cancelable && e.type!=='touchcancel' && (e.type!=='touchstart'||e.touches.length===1)) e.preventDefault();
        if(!tabletPen && !diaryPen.penOnly) return;
        if(t.identifier===endedStylus){
          if(e.type==='touchmove') continue;
          endedStylus=null;
        }
        const point={clientX:t.clientX,clientY:t.clientY,pressure:t.force};
        if(e.type==='touchstart'||(e.type==='touchmove'&&!diaryGesture)){
          if(diaryGesture?.tool==='eraser') continue;
          startInk(e,side,point,t.identifier);
          continue;
        }
        const g=diaryGesture;
        if(!g?.draft||g.kind!=='pen'||g.side!==side||g.stylus!==t.identifier||!current()) continue;
        if(e.type==='touchmove'){
          // 동일 위치를 포인터 경로에 다시 섞지 않는다. 포인터가 없을 때만 직접 그린다.
          if(g.pointer==null || g.cancelled){
            sample(g,point);
            scheduleDraft(g);
            if(g.cancelled) waitForStylusEnd(g);
          }
          else if(g.item.points.length===1) g.touchPoint=point;
        }else if(e.type==='touchend'){
          if(!g.cancelled) endedPointer=g.pointer;
          if(g.item.points.length===1 && g.touchPoint) sample(g,g.touchPoint);
          sample(g,point);
          finishGesture(g,true);
        }else if(g.pointer==null||g.cancelled) finishGesture(g,false);
        else g.touchEnded=true;
      }
    }
    // 포인터가 먼저 취소돼도 같은 펜의 마지막 접촉 좌표를 받을 기회를 준다.
    // 새 획은 기다리지 않고 즉시 시작하며, 두 종료 신호가 모두 빠져도 잠금이 남지 않는다.
    function waitForStylusEnd(g){
      clearTimeout(g.endTimer);
      g.endTimer=setTimeout(g.interrupt,120);
    }
    function matchesPointer(g,e){
      // 같은 번호가 다시 쓰여도 이전 접촉에서 늦게 전달된 이벤트는 새 획에 포함하지 않는다.
      return g && !g.cancelled && g.pointer===e.pointerId && (!e.pointerType||g.kind===e.pointerType)
        && (g.started==null||e.timeStamp>=g.started) && current();
    }
    function move(e,side){
      let samples=e.getCoalescedEvents?.()||[];
      if(!diaryGesture && side!=null && isInkTool() && e.pointerType==='pen' &&
         e.pointerId!==endedPointer && e.buttons===1 && e.pressure>0){
        samples=samples.filter(p=>p.pressure>0 && p.buttons!==0);
        startInk(e,side,samples[0]||e);
      }
      const g=diaryGesture;
      if(!matchesPointer(g,e)) return;
      if(g.tool==='lasso'){ moveLasso(g,e,samples); return; }
      if(g.tool==='eraser'){
        for(const sample of samples) erase(g,sample);
        erase(g,e);
        return;
      }
      if(g.item.emoji){
        for(let i=0;i<layers.length;i++){
          const r=layers[i].getBoundingClientRect();
          if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom) continue;
          const [x,y]=diaryPoint(r,e.clientX,e.clientY);
          g.item.side=i;
          g.item.x=Math.min(708,Math.max(16,x+(g.before?g.before.x-g.start[0]:0)));
          g.item.y=Math.min(896,Math.max(16,y+(g.before?g.before.y-g.start[1]:0)));
          break;
        }
        paint(g.item);
      }else{
        for(const ev of samples) sample(g,ev);
        sample(g,e);
        g.predicted=predict(g,e);
        if(e.type==='pointermove') scheduleDraft(g);
      }
    }
    function up(e){
      if(e.pointerType==='pen' && e.pointerId===endedPointer && e.type!=='lostpointercapture') endedPointer=null;
      const g=diaryGesture;
      if(!matchesPointer(g,e)) return;
      if(g.outside && e.type==='lostpointercapture' && (e.buttons&1)) return;
      if(g.draft && g.item.points.length===1 && g.touchPoint) sample(g,g.touchPoint);
      if(e.type==='pointercancel' && g.stylus!=null && !g.touchEnded){
        g.cancelled=true;
        waitForStylusEnd(g);
        return;
      }
      if(e.type==='pointerup'){
        if(g.draft && !g.touchEnded) endedStylus=g.stylus;
        move(e);
      }
      finishGesture(g,e.type==='pointerup');
    }
    function finishGesture(g,done){
      if(g.endTimer!=null) clearTimeout(g.endTimer);
      if(g.kind==='pen' && g.interrupt) penEnd(done);
      diaryGesture=null;
      ring.hidden=true;
      if(page.incoming) queueMicrotask(receivePending);
      if(g.tool==='lasso'){ finishLasso(g,done); return; }
      if(g.draft){
        if(g.frame!=null) cancelAnimationFrame(g.frame);
        g.draft.remove();
        // 한글의 점이나 짧은 획은 첫 이동 전에 취소되기도 한다. 펜 접촉 근거가 있는 점만 남긴다.
        const penDot=(tabletPen||diaryPen.penOnly) && (g.contact||g.stylus!=null);
        if(done||(g.kind==='pen'&&(g.item.points.length>1||penDot))){
          if(!g.item.marker) lastPen=g.item;
          commit([{id:g.id,after:g.item}]);
        }
        return;
      }
      if(!done){ selected=''; refresh(); return; }
      if(g.tool==='eraser'){ finishErase(g); return; }
      if(!g.before || ['x','y','side','size','angle'].some(k=>g.before[k]!==g.item[k]))
        commit([{id:g.id,before:g.before,after:g.item}]);
      if(g.item.emoji){setTool('select'); showSticker(g.id,g.kind);}
    }
    layers.forEach((layer,i)=>{
      layer.addEventListener('pointerdown',e=>down(e,i));
      layer.addEventListener('pointermove',e=>move(e,i));
      for(const type of ['pointerup','pointercancel','lostpointercapture']) layer.addEventListener(type,up);
      for(const type of ['touchstart','touchmove','touchend','touchcancel'])
        layer.addEventListener(type,e=>stylusContact(e,i),{passive:false});
      layer.onclick=e=>e.stopPropagation();
    });
    renderTools();
    syncInkLinksOverlay();
    inkStatus();
    if(page.ready){ receivePending(); refresh(); return; }
    function loaded(items){
      if(!current()) return;
      for(const item of items) (item.deleted?page.gone:page.items).set(item.id,item);
      page.ready=true;
      if(q('#diaryPdf')) q('#diaryPdf').disabled=pdfBusy;
      receivePending();
      refresh();
    }
    function failed(){
      if(!current()) return;
      book.classList.add('ink-error');
      status.textContent='필기 다시 불러오기';
    }
    try{
      const rows=[diaryStorage(key),diaryStorage(diaryOwner()+':'+photoKey+periodKey)];
      if(window.indexedDB) Promise.all(rows).then(parts=>loaded(parts.flat()),failed);
      else loaded(rows.flat());
    }catch(err){failed();}
  }

  // 다이어리 손글씨 ↔ 일정·할 일 등록 확인 팝업 및 연결 상세/개별 전환 팝업
  function openInkLinkPopup(book,linkId,onChange){
    book.querySelector('.diary-popup')?.remove();
    const link=(state.diaryAnchors||[]).find(l=>l.id===linkId);
    const target=findInkLinkTarget(link);
    if(!link||!target) return;
    const sched=inkLinkScheduleState(link,target);
    const isTask=link.targetType==='task', done=isTask&&isDone(target);
    const pop=diaryPopup(`<div class="diary-tool-head"><strong>${isTask?'연결된 할 일':'연결된 일정'}</strong><button type="button" class="diary-tool-done">닫기</button></div>
      <div class="diary-ink-info-title"${fontAttr(target)}>${esc(target.title)}</div>
      <div class="diary-ink-info-meta">${esc(sched.currentSummary)}${isTask?(done?' · 완료됨':' · 진행 중'):''}</div>
      ${sched.moved?`<div class="diary-ink-info-moved">원래 필기 위치에서 일정이 변경되었습니다 (${esc(sched.movedLabel)})</div>`:''}
      <div class="diary-ink-info-acts">
        <button type="button" class="primary" data-ink-act="display">${link.display==='font'?'손글씨로 보기':'글꼴로 보기'}</button>
        ${isTask?`<button type="button" data-ink-act="done">${done?'완료 취소':'✓ 완료'}</button>`:''}
        <button type="button" data-ink-act="edit">상세 편집</button>
        <button type="button" data-ink-act="unlink">연결 해제</button>
      </div>`,'diary-ink-info');
    pop.querySelector('.diary-tool-done').onclick=()=>pop.remove();
    pop.querySelector('[data-ink-act="display"]').onclick=()=>{
      link.display=link.display==='font'?'ink':'font';
      link.updatedAt=Date.now();
      save(); pop.remove();
      if(onChange) onChange(); else renderDiary();
      toast(link.display==='font'?'글꼴로 표시합니다. 언제든 손글씨로 되돌릴 수 있어요.':'원래 손글씨로 되돌렸습니다.');
    };
    const doneBtn=pop.querySelector('[data-ink-act="done"]');
    if(doneBtn) doneBtn.onclick=()=>{ pop.remove(); toggleDone(target.id); };
    pop.querySelector('[data-ink-act="edit"]').onclick=()=>{
      pop.remove();
      if(isTask) openTask(target.id); else openEvent(target.id);
    };
    pop.querySelector('[data-ink-act="unlink"]').onclick=()=>{
      const snap={...link,strokeIds:[...(link.strokeIds||[])],box:link.box?{...link.box}:null};
      state.diaryAnchors=(state.diaryAnchors||[]).filter(l=>l.id!==link.id);
      state.deletions[link.id]=Date.now();
      save(); pop.remove();
      if(onChange) onChange(); else renderDiary();
      toast('필기 연결을 해제했습니다. 원래 필기와 항목은 유지됩니다.',()=>{
        delete state.deletions[snap.id];
        state.diaryAnchors.push({...snap,updatedAt:Date.now()});
        save(); render();
      });
    };
  }

  function openInkRegisterPopup({book,periodKey,mode,ds,side,ids,box,strokes,onRegistered}){
    book.querySelector('.diary-popup')?.remove();
    const slot=estimateDiaryInkSlot(mode,ds,side,box);
    let kind=slot.kind;
    let dateTouched=false, timeTouched=false;
    const fmtCandDate=d=>{ const x=parseDS(d); return `${x.getMonth()+1}/${x.getDate()}(${DOW[x.getDay()]})`; };
    const dateCands=[...new Set(slot.dateCandidates||[])];
    const timeCands=[...new Set(slot.timeCandidates||[])];
    const pop=diaryPopup(`<div class="diary-tool-head"><strong>필기를 일정·할 일로 등록</strong><button type="button" class="diary-tool-done">취소</button></div>
      <div class="diary-ink-tabs" role="tablist">
        <button type="button" data-reg-kind="event" class="${kind==='event'?'on':''}">일정</button>
        <button type="button" data-reg-kind="task" class="${kind==='task'?'on':''}">할 일</button>
      </div>
      <div class="ink-ocr-bar" id="inkOcrBar" hidden></div>
      ${slot.ambiguous?`<div class="diary-ink-ambig">경계에 걸친 필기입니다. 날짜나 시간을 확인해 선택해 주세요.</div>`:''}
      ${(dateCands.length>1||(slot.ambiguous&&dateCands.length))?`<div class="diary-ink-cands" id="inkDateCands">${dateCands.map(d=>`<button type="button" data-cand-date="${d}" class="${d===slot.date?'on':''}">${esc(fmtCandDate(d))}</button>`).join('')}</div>`:''}
      ${timeCands.length>1?`<div class="diary-ink-cands" id="inkTimeCands">${timeCands.map(m=>`<button type="button" data-cand-time="${minToHHMM(m)}" class="${m===slot.startMin?'on':''}">${minToHHMM(m)}</button>`).join('')}</div>`:''}
      <label class="diary-ink-field">제목
        <input id="ink-reg-title" placeholder="예: 오후 3시 연구실 미팅" autocomplete="off" />
      </label>
      <div class="diary-ink-row">
        <label class="diary-ink-field"><span id="inkRegDateLabel">${kind==='event'?'날짜':'마감일'}</span>
          <input id="ink-reg-date" type="date" value="${slot.date||(kind==='event'?ds:'')}" />
        </label>
        <label class="diary-ink-field" style="flex:0 0 auto;justify-content:center;padding-bottom:8px">
          <span style="display:flex;align-items:center;gap:6px;cursor:pointer;color:#132c42;font-size:13px">
            <input type="checkbox" id="ink-reg-timed" style="width:auto;min-height:0" ${slot.startMin!=null?'checked':''} /> 시간 지정
          </span>
        </label>
      </div>
      <div class="diary-ink-row" id="inkRegTimeRow" ${slot.startMin!=null?'':'style="display:none"'}>
        <label class="diary-ink-field">시작 시각
          <input id="ink-reg-time" type="time" value="${minToHHMM(slot.startMin!=null?slot.startMin:540)}" />
        </label>
        <label class="diary-ink-field">소요(분)
          <input id="ink-reg-dur" type="number" min="10" step="10" value="${slot.duration||(kind==='event'?60:30)}" />
        </label>
      </div>
      <div class="diary-ink-row">
        <label class="diary-ink-field">제목 글꼴
          <select id="ink-reg-font">
            <option value="">기본 글꼴 (설정 따름)</option>
            <option value="pretendard">기본체</option>
            <option value="neat">반듯한 손글씨</option>
            <option value="soft">부드러운 손글씨</option>
          </select>
        </label>
        <label class="diary-ink-field">다이어리 표시
          <select id="ink-reg-display">
            <option value="ink">원래 필기 유지</option>
            <option value="font">글꼴로 바꿔 표시</option>
          </select>
        </label>
      </div>
      <label id="inkRegGoalWrap" style="display:${kind==='task'&&slot.goalSection?'flex':'none'};align-items:center;gap:7px;font-size:13px;cursor:pointer">
        <input type="checkbox" id="ink-reg-goal" style="width:auto" ${slot.goalSection?'checked':''} /> 이 지면의 목표에도 함께 연결
      </label>
      <div class="diary-ink-foot">
        <button type="button" id="inkRegCancel">취소</button>
        <button type="button" class="primary" id="inkRegSave">등록</button>
      </div>`,'diary-ink-reg');

    const titleInp=pop.querySelector('#ink-reg-title');
    const dateInp=pop.querySelector('#ink-reg-date');
    const timedChk=pop.querySelector('#ink-reg-timed');
    const timeRow=pop.querySelector('#inkRegTimeRow');
    const timeInp=pop.querySelector('#ink-reg-time');
    const durInp=pop.querySelector('#ink-reg-dur');
    const fontSel=pop.querySelector('#ink-reg-font');
    const dispSel=pop.querySelector('#ink-reg-display');
    const goalWrap=pop.querySelector('#inkRegGoalWrap');
    const syncTimeRow=()=>{ timeRow.style.display=timedChk.checked?'':'none'; };
    const syncKind=(nextKind)=>{
      kind=nextKind;
      pop.querySelectorAll('[data-reg-kind]').forEach(b=>b.classList.toggle('on',b.dataset.regKind===kind));
      pop.querySelector('#inkRegDateLabel').textContent=kind==='event'?'날짜':'마감일';
      if(kind==='event' && !dateInp.value) dateInp.value=slot.date||ds;
      goalWrap.style.display=(kind==='task'&&slot.goalSection)?'flex':'none';
    };
    pop.querySelectorAll('[data-reg-kind]').forEach(b=>b.onclick=()=>syncKind(b.dataset.regKind));
    pop.querySelectorAll('[data-cand-date]').forEach(b=>b.onclick=()=>{
      dateTouched=true; dateInp.value=b.dataset.candDate;
      pop.querySelectorAll('[data-cand-date]').forEach(x=>x.classList.toggle('on',x===b));
    });
    pop.querySelectorAll('[data-cand-time]').forEach(b=>b.onclick=()=>{
      timeTouched=true; timedChk.checked=true; syncTimeRow(); timeInp.value=b.dataset.candTime;
      pop.querySelectorAll('[data-cand-time]').forEach(x=>x.classList.toggle('on',x===b));
    });
    dateInp.onchange=()=>{ dateTouched=true; };
    timedChk.onchange=()=>{ timeTouched=true; syncTimeRow(); };
    timeInp.onchange=()=>{ timeTouched=true; };
    durInp.onchange=()=>{ timeTouched=true; };
    fontSel.onchange=()=>applyItemFont(titleInp,{font:fontSel.value});

    const applyTextHints=(rawText)=>{
      const hint=parseInkTextHints(rawText);
      if(!timeTouched && hint.startMin!=null){
        timedChk.checked=true; syncTimeRow();
        timeInp.value=minToHHMM(hint.startMin);
        if(hint.duration!=null) durInp.value=hint.duration;
      }
      if(!dateTouched){
        const qa=parseQuickAdd(rawText,state.projects,ds);
        if(qa.due) dateInp.value=qa.due;
      }
    };
    titleInp.addEventListener('input',()=>applyTextHints(titleInp.value));

    const close=()=>pop.remove();
    pop.querySelector('.diary-tool-done').onclick=close;
    pop.querySelector('#inkRegCancel').onclick=close;

    function submit(){
      const raw=titleInp.value.trim();
      if(!raw){ titleInp.focus(); return; }
      const hint=parseInkTextHints(raw);
      const useTimed=timedChk.checked;
      const startMin=useTimed?(hhmmToMin(timeInp.value)??hint.startMin??540):null;
      const dur=Math.max(10,+durInp.value||hint.duration||(kind==='event'?60:30));
      const font=normalizeItemFont(fontSel.value);
      const display=dispSel.value==='font'?'font':'ink';
      const now=Date.now(), itemId=uid(), linkId=uid();
      let finalDate=dateInp.value||(kind==='event'?(slot.date||ds):null);
      let createdGoal=null;

      if(kind==='event'){
        const cleanTitle=(useTimed && !timeTouched && hint.startMin!=null && hint.title)?hint.title:raw;
        const ev={
          id:itemId,title:cleanTitle,freq:'once',allDay:!useTimed,
          startDate:finalDate,endDate:finalDate,
          start:useTimed?startMin:null,duration:useTimed?dur:null,
          color:PROJECT_COLORS[0],font,
          days:[],interval:1,monthMode:undefined,ordinal:undefined,weekday:undefined,
          endMode:'never',count:null,excludeHolidays:false,updatedAt:now
        };
        state.events.push(ev);
      }else{
        const baseText=(useTimed && !timeTouched && hint.startMin!=null && hint.title)?hint.title:raw;
        const parsed=parseQuickAdd(baseText,state.projects,ds);
        const cleanTitle=parsed.title||baseText;
        if(!dateTouched && parsed.due) finalDate=parsed.due;
        const auto=matchAutoRule(cleanTitle,state.settings.autoRules||[]);
        const priority=parsed.prioSet?parsed.priority:(auto.priority!=null?auto.priority:4);
        const estimate=parsed.estimate!=null?parsed.estimate:(useTimed?dur:(auto.estimate!=null?auto.estimate:null));
        const weight=auto.weight!=null?auto.weight:null;
        const block=(useTimed && finalDate)?{date:finalDate,start:startMin,duration:dur}:null;
        const task={
          id:itemId,title:cleanTitle,notes:'',status:'next',priority,
          tags:parsed.tags,projectId:parsed.projectId,
          due:finalDate||null,dueTime:(!block&&useTimed)?minToHHMM(startMin):null,
          repeat:null,estimate,weight,font,subtasks:[],block,
          createdAt:now,updatedAt:now,completedAt:null
        };
        state.tasks.push(task);
        if(slot.goalSection && pop.querySelector('#ink-reg-goal')?.checked){
          if(mode==='day'){
            const slots=getTop3(ds), emptyIdx=slots.indexOf(null);
            if(emptyIdx>=0){ createdGoal={daily:true,ds,slot:emptyIdx}; slots[emptyIdx]=itemId; writeTop3(ds,slots); }
          }else{
            const field=mode==='month'?'month':'week', group=mode==='month'?'monthlyGoals':'weeklyGoals';
            const g=diaryGoal(field,periodKey,itemId);
            state[group].push(g);
            createdGoal={daily:false,group,id:g.id};
          }
        }
      }

      const link={
        id:linkId,periodKey,side,strokeIds:ids.slice(),box:{...box},
        targetType:kind,targetId:itemId,display,
        originDate:finalDate||null,originStart:useTimed?startMin:null,
        originDuration:useTimed?dur:null,originAllDay:!useTimed,
        createdAt:now,updatedAt:now
      };
      state.diaryAnchors.push(link);
      save();
      pop.remove();
      if(onRegistered) onRegistered(link);
      toast(`손글씨를 ${kind==='event'?'일정':'할 일'}으로 등록했습니다.`,()=>{
        state.diaryAnchors=(state.diaryAnchors||[]).filter(l=>l.id!==linkId);
        state.deletions[linkId]=Date.now();
        if(kind==='event') state.events=(state.events||[]).filter(e=>e.id!==itemId);
        else state.tasks=(state.tasks||[]).filter(t=>t.id!==itemId);
        state.deletions[itemId]=Date.now();
        if(createdGoal){
          if(createdGoal.daily) clearTop3Slot(createdGoal.slot,createdGoal.ds);
          else{ state[createdGoal.group]=state[createdGoal.group].filter(g=>g.id!==createdGoal.id); state.deletions[createdGoal.id]=Date.now(); }
        }
        save(); render();
      });
    }
    pop.querySelector('#inkRegSave').onclick=submit;
    titleInp.addEventListener('keydown',e=>{ if(isEnterKey(e)){ e.preventDefault(); submit(); } });
    startInkOcrForPopup({pop,strokes,box,titleInp,applyTextHints});
    setTimeout(()=>titleInp.focus(),20);
  }

  // 선택한 필기 획만 흰 배경의 작은 PNG로 크롭해 그린다. 다른 필기·스티커·메모는 절대 포함하지 않는다.
  function renderInkSelectionPng(strokes){
    const crop=prepareInkOcrCrop(strokes);
    if(!crop) return null;
    try{
      const canvas=document.createElement('canvas');
      canvas.width=crop.width; canvas.height=crop.height;
      const ctx=canvas.getContext('2d');
      if(!ctx) return null;
      ctx.fillStyle='#ffffff';
      ctx.fillRect(0,0,crop.width,crop.height);
      ctx.save();
      ctx.scale(crop.scale,crop.scale);
      ctx.translate(-crop.left,-crop.top);
      ctx.lineCap='round'; ctx.lineJoin='round';
      for(const item of crop.strokes){
        const w=Math.max(1.8,item.width||2.4);
        ctx.strokeStyle='#111827'; ctx.fillStyle='#111827'; ctx.lineWidth=w;
        if(typeof Path2D==='function'){
          const path=new Path2D(diaryInkPath(item));
          if(diaryFilledInk(item)) ctx.fill(path);
          else ctx.stroke(path);
        }else{
          ctx.beginPath();
          item.points.forEach(([x,y],i)=>{ if(i===0) ctx.moveTo(x,y); else ctx.lineTo(x,y); });
          if(item.points.length===1) ctx.lineTo(item.points[0][0]+0.05,item.points[0][1]);
          ctx.stroke();
        }
      }
      ctx.restore();
      const png=canvas.toDataURL('image/png');
      if(typeof png!=='string'||!png.startsWith('data:image/png')) return null;
      return {png,width:crop.width,height:crop.height,strokeIds:crop.strokes.map(s=>s.id)};
    }catch(_){ return null; }
  }
  if(typeof window!=='undefined') window.__renderInkSelectionPng=renderInkSelectionPng;

  const STROKE_HWR_ENDPOINT='https://inputtools.google.com/request?ime=handwriting&app=mobilesearch&cs=1&oe=UTF-8';

  async function requestInkOcr({strokes,imagePng,signal}){
    if(typeof window!=='undefined' && typeof window.__teumInkOcr==='function'){
      const out=await window.__teumInkOcr({image:imagePng,strokes,languageHints:['ko','en'],signal});
      const text=normalizeOcrText(typeof out==='string'?out:(out?.text||''));
      const alternatives=Array.isArray(out?.alternatives)?out.alternatives.map(normalizeOcrText).filter(Boolean):[];
      return {text,alternatives};
    }
    const doFetch=(typeof window!=='undefined'&&typeof window.fetch==='function')?window.fetch.bind(window):fetch;
    const strokeBody=prepareInkStrokeRequests(strokes,'ko');
    let strokeErr=null;
    if(strokeBody){
      try{
        const res=await doFetch(STROKE_HWR_ENDPOINT,{
          method:'POST',
          headers:{'Content-Type':'application/json'},
          body:JSON.stringify(strokeBody),
          signal
        });
        if(!res.ok) throw Error('HWR HTTP '+res.status);
        const parsed=parseInkStrokeResponse(await res.json());
        if(parsed.text || !cloud?.useEdgeOcr) return parsed;
      }catch(err){
        if(signal?.aborted) throw err;
        strokeErr=err;
      }
    }
    // 자체 배포한 Supabase Edge Function(ink-ocr)이 구성된 경우 보조 경로로 시도한다.
    const fallbackPng=imagePng||((cloud?.useEdgeOcr||strokeErr)?renderInkSelectionPng(strokes)?.png:null);
    if(fallbackPng && cloud?.url && cloud?.key && (cloud?.useEdgeOcr || strokeErr)){
      const session=supa?await sessionOrNull():null;
      const token=session?.access_token||'';
      const endpoint=cloud.url.replace(/\/$/,'')+'/functions/v1/ink-ocr';
      const res=await doFetch(endpoint,{
        method:'POST',
        headers:Object.assign({'Content-Type':'application/json',apikey:cloud.key},token?{Authorization:'Bearer '+token}:{}),
        body:JSON.stringify({image:fallbackPng,languageHints:['ko','en']}),
        signal
      });
      if(!res.ok) throw (strokeErr||Error('OCR HTTP '+res.status));
      const data=await res.json();
      return {text:normalizeOcrText(data?.text||''),alternatives:[]};
    }
    if(strokeErr) throw strokeErr;
    throw Error('OCR unavailable');
  }

  function startInkOcrForPopup({pop,strokes,titleInp,applyTextHints}){
    const bar=pop.querySelector('#inkOcrBar');
    if(!bar) return;
    let userTyped=false, controller=null, runSeq=0;
    titleInp.addEventListener('input',()=>{ userTyped=true; });

    const setBar=(msg,opts={})=>{
      bar.hidden=false;
      bar.replaceChildren();
      const span=el(`<span>${esc(msg)}</span>`);
      bar.appendChild(span);
      const acts=el(`<span style="display:inline-flex;flex-wrap:wrap;gap:5px;align-items:center;max-width:100%"></span>`);
      if(opts.suggestion){
        const sb=el(`<button type="button" class="ink-ocr-suggest" title="인식한 제목 채우기">“${esc(opts.suggestion)}” 적용</button>`);
        sb.onclick=()=>{
          titleInp.value=opts.suggestion;
          applyTextHints(opts.suggestion);
          setBar('인식된 내용을 적용했습니다. 확인 후 등록하세요.',{alternatives:opts.alternatives,retry:true});
        };
        acts.appendChild(sb);
      }
      if(Array.isArray(opts.alternatives) && opts.alternatives.length){
        opts.alternatives.forEach(alt=>{
          const ab=el(`<button type="button" class="ink-ocr-alt" title="다른 인식 후보로 바꾸기">${esc(alt)}</button>`);
          ab.onclick=()=>{
            titleInp.value=alt;
            applyTextHints(alt);
          };
          acts.appendChild(ab);
        });
      }
      if(opts.retry){
        const rb=el(`<button type="button" id="inkOcrRetry">다시 인식</button>`);
        rb.onclick=()=>run();
        acts.appendChild(rb);
      }
      if(acts.childNodes.length) bar.appendChild(acts);
    };

    async function run(){
      const seq=++runSeq;
      if(controller){ try{ controller.abort(); }catch(_){} controller=null; }
      if(navigator.onLine===false){
        setBar('오프라인 상태입니다. 제목을 직접 입력해 주세요.',{retry:true});
        return;
      }
      const hasStrokeReq=!!prepareInkStrokeRequests(strokes,'ko');
      const rendered=(typeof window!=='undefined'&&typeof window.__teumInkOcr==='function') || cloud?.useEdgeOcr
        ? renderInkSelectionPng(strokes)
        : null;
      if(!hasStrokeReq && !rendered){
        setBar('선택한 필기를 준비하지 못했습니다. 제목을 직접 입력해 주세요.');
        return;
      }
      setBar('선택한 손글씨만 인식하고 있습니다…');
      const ac=new AbortController();
      controller=ac;
      const timer=setTimeout(()=>ac.abort(),10000);
      try{
        const {text,alternatives}=await requestInkOcr({strokes,imagePng:rendered?.png||null,signal:ac.signal});
        if(seq!==runSeq || !pop.isConnected) return;
        if(!text){
          setBar('글자를 읽지 못했습니다. 직접 입력하거나 다시 시도해 주세요.',{retry:true});
          return;
        }
        if(!userTyped && !titleInp.value.trim()){
          titleInp.value=text;
          applyTextHints(text);
          setBar(alternatives.length?'손글씨를 인식했습니다. 다른 후보:':'손글씨 인식 결과를 채웠습니다. 확인 후 등록하세요.',{alternatives,retry:true});
        }else{
          setBar('인식 완료:',{suggestion:text,alternatives,retry:true});
        }
      }catch(_){
        if(seq!==runSeq || !pop.isConnected) return;
        setBar(navigator.onLine===false?'오프라인 상태입니다. 제목을 직접 입력해 주세요.':'손글씨 인식을 사용할 수 없어 직접 입력으로 진행합니다.',{retry:true});
      }finally{
        clearTimeout(timer);
      }
    }
    const origRemove=pop.remove.bind(pop);
    pop.remove=()=>{ if(controller){ try{ controller.abort(); }catch(_){} controller=null; } origRemove(); };
    run();
  }




  // ---------- Time-box (Plan) view ----------
  let planDate = todayStr();
  let planView = (function(){ const v=localStorage.getItem('flowdo.planview'); return (v==='week'||v==='month')?v:'day'; })();
  let planTimer = null;
  function setPlanView(v){ planView=v; localStorage.setItem('flowdo.planview',v); renderPlan(); }
  function planNav(dir){ // dir: -1 이전 / +1 다음
    if(planView==='month') planDate=addMonthsDS(planDate.slice(0,8)+'01', dir);
    else if(planView==='week') planDate=addDaysDS(planDate, dir*7);
    else planDate=addDaysDS(planDate, dir);
    miniMonth=planDate.slice(0,8)+'01'; renderPlan();
  }

  let planMobilePane='cal';
  function renderPlan(){
    $('#viewTitle').textContent='타임박스';
    $('#viewSub').textContent='할 일을 시간표에 배치해 하루를 설계하세요';
    document.querySelectorAll('.nav').forEach(n=>n.classList.toggle('active',n.dataset.view==='plan'));
    if(planTimer){ clearInterval(planTimer); planTimer=null; }
    content.innerHTML='';
    const wrap=el(`<div class="tb mobi-${planMobilePane}">
      <div class="tb-mobi-seg" id="tbMobiSeg">
        <button type="button" data-pane="cal" class="${planMobilePane==='cal'?'on':''}">시간표</button>
        <button type="button" data-pane="list" class="${planMobilePane==='list'?'on':''}">할 일·목표</button>
      </div>
      <div class="tb-left">
        <div class="tb-card"><div id="miniCal"></div></div>
        <div class="tb-card">
          <div class="tb-h"><span>${cic('target')} 오늘의 우선순위 TOP 3</span></div>
          <div id="top3"></div>
        </div>
        <div class="tb-card">
          <div class="tb-h"><span>${cic('list')} 할 일</span><span id="poolCount" style="text-transform:none;font-weight:600"></span></div>
          <div class="quickadd" style="margin-bottom:10px">
            <span>${cic('plus')}</span>
            <input id="poolQuick" placeholder="빠른 추가 — 예) 자료 정리 30분 !1 @연구" />
          </div>
          <div id="pool"></div>
        </div>
        <div class="tb-card">
          <div class="tb-h"><span>${cic('cal')} 일정</span><span style="display:flex;gap:6px"><button class="btn sm" id="addEventBtn">＋ 정기</button><button class="btn sm" id="addEventOnceBtn">＋ 일반</button></span></div>
          <div id="eventList"></div>
        </div>
      </div>
      <div class="tb-right">
        <div class="cal-top" id="calTop"></div>
        <div class="cal-body" id="calBody"></div>
      </div>
    </div>`);
    content.appendChild(wrap);
    wrap.querySelectorAll('#tbMobiSeg button').forEach(b=>b.onclick=()=>{
      planMobilePane=b.dataset.pane;
      wrap.classList.toggle('mobi-cal', planMobilePane==='cal');
      wrap.classList.toggle('mobi-list', planMobilePane==='list');
      wrap.querySelectorAll('#tbMobiSeg button').forEach(x=>x.classList.toggle('on', x===b));
    });
    const pq=wrap.querySelector('#poolQuick');
    pq.addEventListener('keydown',e=>{ if(isEnterKey(e)&&pq.value.trim()){ quickAdd(pq.value.trim()); pq.value=''; renderPlan(); } });
    wrap.querySelector('#addEventBtn').onclick=()=>openEvent(null,'weekly');
    wrap.querySelector('#addEventOnceBtn').onclick=()=>openEvent(null,'once');
    renderMiniCal();
    renderTop3();
    renderPool();
    renderEventList();
    renderCalTop();
    renderCalBody();
  }

  // 요일·공휴일 색상/이름 (일·공휴일=빨강, 토=파랑)
  function isHoliday(ds){ return (state.holidays||[]).includes(ds); }
  function holidayName(ds){
    if(KR_HOLIDAY_NAMES[ds]) return KR_HOLIDAY_NAMES[ds];        // 연도별 정확 날짜(음력·대체공휴일)
    if(KR_HOLIDAY_NAMES[ds.slice(5)]) return KR_HOLIDAY_NAMES[ds.slice(5)]; // 매년 고정 양력 공휴일(연도 무관 — 내년·후년도 자동 표시)
    if(isHoliday(ds)) return '휴일';                             // 사용자가 직접 추가한 휴일
    return null;
  }
  function dayColorClass(ds){
    const dow=new Date(ds+'T00:00:00').getDay();
    if(holidayName(ds)||dow===0) return 'd-sun'; // 공휴일(대체공휴일 포함)·일요일 = 빨강. 이름과 동일 출처
    if(dow===6) return 'd-sat';
    return '';
  }

  // ---- 캘린더 상단: 네비 + 일/주/월 토글 ----
  function calRangeLabel(){
    const d=parseDS(planDate);
    if(planView==='month') return `${d.getFullYear()}년 ${d.getMonth()+1}월`;
    if(planView==='week'){ const s=parseDS(startOfWeekDS(planDate)); const e=new Date(s); e.setDate(s.getDate()+6);
      const sameM=s.getMonth()===e.getMonth();
      return `${s.getMonth()+1}월 ${s.getDate()}일 – ${sameM?'':(e.getMonth()+1)+'월 '}${e.getDate()}일`; }
    return `${d.getMonth()+1}월 ${d.getDate()}일 (${DOW[d.getDay()]})`;
  }
  function renderCalTop(){
    const top=$('#calTop'); if(!top) return; top.innerHTML='';
    const bar=el(`<div class="cal-nav">
      <button class="iconbtn cal-arrow" id="cal-prev" title="이전">‹</button>
      <button class="btn sm" id="cal-today">오늘</button>
      <button class="iconbtn cal-arrow" id="cal-next" title="다음">›</button>
      <span class="cal-range ${planView==='day'?dayColorClass(planDate):''}">${esc(calRangeLabel())}${planView==='day'&&holidayName(planDate)?` · ${esc(holidayName(planDate))}`:''}</span>
      <button class="btn sm" id="cal-diary" title="다이어리로 보기">${cic('diary')} 다이어리</button>
      <div class="seg" role="tablist">
        <button data-v="day" class="${planView==='day'?'on':''}">일간</button>
        <button data-v="week" class="${planView==='week'?'on':''}">주간</button>
        <button data-v="month" class="${planView==='month'?'on':''}">월간</button>
      </div>
    </div>`);
    bar.querySelector('#cal-prev').onclick=()=>planNav(-1);
    bar.querySelector('#cal-next').onclick=()=>planNav(1);
    bar.querySelector('#cal-today').onclick=()=>{ planDate=todayStr(); miniMonth=planDate.slice(0,8)+'01'; renderPlan(); };
    bar.querySelector('#cal-diary').onclick=()=>goDiary(planDate, planView);
    bar.querySelectorAll('.seg button').forEach(b=>b.onclick=()=>setPlanView(b.dataset.v));
    top.appendChild(bar);
  }
  function renderCalBody(){
    const body=$('#calBody'); if(!body) return; body.innerHTML='';
    if(planView==='week') renderWeek(body);
    else if(planView==='month') renderMonth(body);
    else renderDay(body);
  }
  function renderDay(body){
    CAL_START = dayExpanded ? 0 : 8;
    const wrap=el(`<div class="day-wrap">
      <button class="early-toggle">${dayExpanded?'▴ 새벽 시간 접기 (00–08시)':'▾ 새벽 시간 보기 (00–08시)'}</button>
    </div>`);
    wrap.querySelector('.early-toggle').onclick=()=>{ dayExpanded=!dayExpanded; renderCalBody(); };
    // 종일·기간 일정 스트립
    const allday=allVisibleEvents().filter(ev=>ev.allDay&&eventOccursOn(ev,planDate));
    if(allday.length){ const strip=el(`<div class="day-allday"></div>`); allday.forEach(ev=>strip.appendChild(evAllDayChip(ev))); wrap.appendChild(strip); }
    wrap.appendChild(el(`<div class="calendar"><div class="cal-grid" id="calGrid"></div></div>`));
    body.appendChild(wrap);
    renderCalendar();
    startNowLine();
  }
  // 종일/기간 일정 칩 (일간 상단 스트립용)
  function evAllDayChip(ev){
    const ro=isReadOnlyExternalEvent(ev);
    const chip=el(`<div class="ad-chip${ro?' gcal-ro':''}"${fontAttr(ev)} style="background:${ev.color||'#0d9488'}" title="${esc(ev.title)}">${ro?'G ':''}${esc(ev.title)}</div>`);
    chip.addEventListener('click',e=>{e.stopPropagation();openEventOrInfo(ev);});
    return chip;
  }
  // ---- 연속 배너 레이아웃 (여러 날 종일 일정을 칸을 이어 표시) ----
  const BANNER_H=22; // 배너 한 레인 높이(px)
  function layoutBanners(days, events){
    // days: 'YYYY-MM-DD' 배열(연속). allDay 일정만 배너 대상.
    const cand=events.filter(ev=>ev.allDay && days.some(ds=>eventOccursOn(ev,ds)))
      .sort((a,b)=> (a.startDate||'').localeCompare(b.startDate||'') || (b.endDate||b.startDate||'').localeCompare(a.endDate||a.startDate||''));
    const laneEnd=[]; const placed=[];
    cand.forEach(ev=>{
      let s=-1,e=-1; days.forEach((ds,i)=>{ if(eventOccursOn(ev,ds)){ if(s<0)s=i; e=i; } });
      if(s<0) return;
      let lane=0; while(laneEnd[lane]!=null && laneEnd[lane]>=s) lane++;
      laneEnd[lane]=e;
      placed.push({ev,s,e,lane, contL: ev.startDate<days[s], contR:(ev.endDate||ev.startDate)>days[e]});
    });
    return {placed, lanes:laneEnd.length};
  }
  function bannerEl(p,total,cls,laneH,topBase){
    laneH=laneH||BANNER_H; topBase=topBase||0;
    const {ev,s,e,lane,contL,contR}=p;
    const left=s/total*100, width=(e-s+1)/total*100;
    const b=el(`<div class="ev-banner ${cls}"${fontAttr(ev)} title="${esc(ev.title)}" style="left:${left}%;width:${width}%;top:${topBase+lane*laneH}px;background:${ev.color||'#0d9488'};${contL?'border-top-left-radius:0;border-bottom-left-radius:0;':''}${contR?'border-top-right-radius:0;border-bottom-right-radius:0;':''}">${contL?'‹ ':''}${esc(ev.title)}${contR?' ›':''}</div>`);
    b.addEventListener('click',ev2=>{ev2.stopPropagation();openEventOrInfo(ev);});
    return b;
  }
  function weekBanner(p,total){ return bannerEl(p,total,'wk-banner',BANNER_H,0); }

  // ---- 주간 보기: 7열 시간 그리드 ----
  function renderWeek(body){
    CAL_START = dayExpanded ? 0 : 8;
    const ws=startOfWeekDS(planDate);
    const days=[]; for(let i=0;i<7;i++) days.push(addDaysDS(ws,i));
    const today=todayStr();
    const gridH=(CAL_END-CAL_START)*60*PX_PER_MIN;
    const wrap=el(`<div class="day-wrap">
      <button class="early-toggle">${dayExpanded?'▴ 새벽 시간 접기 (00–08시)':'▾ 새벽 시간 보기 (00–08시)'}</button>
    </div>`);
    wrap.querySelector('.early-toggle').onclick=()=>{ dayExpanded=!dayExpanded; renderCalBody(); };
    const wk=el(`<div class="wk">
      <div class="wk-scroll">
        <div class="wk-stickytop">
          <div class="wk-head"><div class="wk-gutter"></div><div class="wk-heads"></div></div>
          <div class="wk-allday"><div class="wk-gutter">일정</div><div class="wk-ad-main"><div class="wk-ad-banners"></div><div class="wk-ad-cols"></div></div></div>
        </div>
        <div class="wk-grid"><div class="wk-times"></div><div class="wk-cols"></div></div>
      </div>
    </div>`);
    const heads=wk.querySelector('.wk-heads'), adcols=wk.querySelector('.wk-ad-cols'),
          banners=wk.querySelector('.wk-ad-banners'),
          times=wk.querySelector('.wk-times'), cols=wk.querySelector('.wk-cols');
    // 요일 헤더
    days.forEach(ds=>{ const d=parseDS(ds);
      const hn=holidayName(ds);
      const h=el(`<div class="wk-dh ${dayColorClass(ds)} ${ds===today?'today':''} ${ds===planDate?'sel':''}" ${hn?`title="${esc(hn)}"`:''}><span class="dow">${DOW[d.getDay()]}</span><span class="dom">${d.getDate()}</span>${hn?`<span class="wk-hol">${esc(hn)}</span>`:''}</div>`);
      h.onclick=()=>{ planDate=ds; setPlanView('day'); };
      heads.appendChild(h);
    });
    // 종일·기간 일정 → 여러 날을 잇는 연속 배너
    const visEvs=allVisibleEvents();
    const bl=layoutBanners(days,visEvs);
    banners.style.height=(bl.lanes*BANNER_H)+'px';
    bl.placed.forEach(p=>banners.appendChild(weekBanner(p,days.length)));
    // 그날 마감이고 시간 블록이 없는 할 일 칩
    days.forEach(ds=>{ const col=el(`<div class="wk-ad"></div>`);
      const items=sortTasks(state.tasks.filter(t=>!isDone(t)&&t.status!=='someday'&&t.due===ds&&!(t.block&&t.block.date===ds)));
      items.slice(0,4).forEach(t=>{ const pc=t.priority<=3?`p${t.priority}`:'';
        const chip=el(`<div class="wk-chip ${isOverdue(t.due)?'overdue':''}" draggable="true"${fontAttr(t)} title="${esc(t.title)}"><span class="pt-dot ${pc}"></span>${esc(t.title)}</div>`);
        chip.addEventListener('dragstart',e=>{dragOffsetMin=0;e.dataTransfer.setData('text/plain',t.id);});
        chip.addEventListener('click',()=>openTask(t.id));
        col.appendChild(chip);
      });
      if(items.length>4) col.appendChild(el(`<div class="wk-more">+${items.length-4}</div>`));
      makeDayDrop(col,ds);
      adcols.appendChild(col);
    });
    // 시간 눈금
    for(let h=CAL_START;h<CAL_END;h++) times.appendChild(el(`<div class="wk-tlabel" style="top:${minToTop(h*60)}px">${pad(h)}:00</div>`));
    // 7개 시간 열
    cols.style.height=gridH+'px';
    days.forEach(ds=>{
      const col=el(`<div class="wk-col ${ds===today?'today':''}" style="height:${gridH}px"></div>`);
      const dayEvs=visEvs.filter(ev=>!ev.allDay&&eventOccursOn(ev,ds));
      const dayBlks=state.tasks.filter(t=>t.block&&t.block.date===ds);
      const wkLanes=assignLanes([
        ...dayEvs.map(ev=>({start:ev.start,end:ev.start+(ev.duration||60)})),
        ...dayBlks.map(t=>({start:t.block.start,end:t.block.start+(t.block.duration||60)}))
      ]);
      const applyLane=(card,li)=>{
        card.dataset.lane=li.lane; card.dataset.lanes=li.lanes;
        if(li.lanes>1){
          card.style.left=`calc(${(li.lane/li.lanes*100).toFixed(2)}% + 2px)`;
          card.style.width=`calc(${(100/li.lanes).toFixed(2)}% - 4px)`;
          card.style.right='auto';
        }
      };
      // 일정 (시간 있는 것만)
      dayEvs.forEach((ev,ei)=>{
        const ro=isReadOnlyExternalEvent(ev);
        const card=el(`<div class="wk-ev${ro?' gcal-ro':''}"${fontAttr(ev)} style="top:${minToTop(ev.start)}px;height:${Math.max(SNAP_MIN,ev.duration)*PX_PER_MIN-2}px;border-left-color:${ev.color||'#0d9488'}"><span class="t">${minToHHMM(ev.start)}</span><span class="n">${esc(ev.title)}</span></div>`);
        applyLane(card, wkLanes[ei]);
        card.onclick=e=>{ e.stopPropagation(); openEventOrInfo(ev); }; col.appendChild(card);
      });
      // 작업 블록
      dayBlks.forEach((t,bi)=>{
        const pc=t.priority<=2?`p${t.priority}`:'', done=isDone(t);
        const card=el(`<div class="wk-blk ${pc} ${done?'done':''}" draggable="true"${fontAttr(t)} style="top:${minToTop(t.block.start)}px;height:${Math.max(SNAP_MIN,t.block.duration)*PX_PER_MIN-2}px">
          <button class="wk-chk ${done?'on':''}" title="${done?'완료 취소':'완료 표시'}">${done?'✓':''}</button>
          <div class="wk-body"><span class="t">${minToHHMM(t.block.start)}</span><span class="n">${esc(t.title)}</span></div>
          <button class="wk-x" title="배치 해제">✕</button>
          <div class="block-resize" title="드래그하여 길이 조절"></div>
        </div>`);
        applyLane(card, wkLanes[dayEvs.length+bi]);
        card.addEventListener('dragstart',e=>{ if(resizing){e.preventDefault();return;} e.dataTransfer.setData('text/plain',t.id); const r=card.getBoundingClientRect(); dragOffsetMin=snapMin((e.clientY-r.top)/PX_PER_MIN); });
        card.addEventListener('dragend',()=>{dragOffsetMin=0;});
        card.querySelector('.wk-chk').onclick=e=>{ e.stopPropagation(); toggleDone(t.id); };
        card.querySelector('.wk-x').onclick=e=>{ e.stopPropagation(); t.block=null; t.updatedAt=Date.now(); save(); renderPlan(); };
        card.querySelector('.wk-body').addEventListener('click',e=>{ e.stopPropagation(); openTask(t.id); });
        initResize(card.querySelector('.block-resize'),card,t);
        col.appendChild(card);
      });
      // 현재 시각선
      if(ds===today){ const now=new Date(); const mins=now.getHours()*60+now.getMinutes();
        if(mins>=CAL_START*60&&mins<CAL_END*60) col.appendChild(el(`<div class="wk-now" style="top:${minToTop(mins)}px"></div>`)); }
      // 빈 시간대 탭 → 배치 팝업
      col.addEventListener('click',e=>{
        if(e.target!==col) return;
        const r=col.getBoundingClientRect();
        const m=tbYToMin(e.clientY-r.top, CAL_START, CAL_END, SNAP_MIN, PX_PER_MIN, 0);
        openSlotPicker(ds, m, col);
      });
      // 드롭 → 해당 요일·시각에 배치
      col.addEventListener('dragover',e=>{e.preventDefault();});
      col.addEventListener('drop',e=>{e.preventDefault();const id=e.dataTransfer.getData('text/plain');if(!id)return;
        const r=col.getBoundingClientRect();
        const m=tbYToMin(e.clientY-r.top, CAL_START, CAL_END, SNAP_MIN, PX_PER_MIN, dragOffsetMin);
        scheduleTask(id,m,ds);
      });
      cols.appendChild(col);
    });
    wrap.appendChild(wk);
    body.appendChild(wrap);
    // 현재 시각 근처로 스크롤
    const sc=wk.querySelector('.wk-scroll');
    const st=wk.querySelector('.wk-stickytop'); const base=st?st.offsetHeight:0; // 고정 헤더 높이 보정
    const now=new Date(); const mins=now.getHours()*60+now.getMinutes();
    if(mins>=CAL_START*60&&mins<CAL_END*60) sc.scrollTop=Math.max(0,base+minToTop(mins)-sc.clientHeight/2);
  }

  // ---- 월간 보기: 주별 행 + 연속 배너 + 셀 칩 ----
  const MB_H=17; // 월간 배너 레인 높이(px)
  function renderMonth(body){
    const first=parseDS(planDate.slice(0,8)+'01');
    const mo=first.getMonth();
    const gridStart=parseDS(startOfWeekDS(todayStr(first)));
    const today=todayStr();
    const grid=el(`<div class="mo"><div class="mo-dow"></div><div class="mo-weeks"></div></div>`);
    const dowRow=grid.querySelector('.mo-dow'), weeksHost=grid.querySelector('.mo-weeks');
    for(let i=0;i<7;i++) dowRow.appendChild(el(`<div class="mo-dn ${i===0?'sun':''} ${i===6?'sat':''}">${DOW[i]}</div>`));
    const visEvs=allVisibleEvents();
    for(let w=0;w<6;w++){
      const wdays=[]; for(let i=0;i<7;i++){ const d=new Date(gridStart); d.setDate(gridStart.getDate()+w*7+i); wdays.push(todayStr(d)); }
      const bl=layoutBanners(wdays,visEvs);
      const padTop=20+bl.lanes*MB_H;
      const week=el(`<div class="mo-week"><div class="mo-row"></div><div class="mo-banners"></div></div>`);
      const row=week.querySelector('.mo-row'), bHost=week.querySelector('.mo-banners');
      wdays.forEach(ds=>{
        const d=parseDS(ds); const out=d.getMonth()!==mo;
        const hn=holidayName(ds);
        const cell=el(`<div class="mo-cell ${dayColorClass(ds)} ${out?'out':''} ${ds===today?'today':''} ${ds===planDate?'sel':''}" style="padding-top:${padTop}px">
          <div class="mo-d">${d.getDate()}</div>${hn?`<div class="mo-hol" title="${esc(hn)}">${esc(hn)}</div>`:''}<div class="mo-items"></div></div>`);
        const host=cell.querySelector('.mo-items');
        // 시간 있는 일반 일정(단발)만 칩으로 (종일·기간은 배너로 표시됨)
        const timedOnce=visEvs.filter(ev=>ev.freq==='once'&&!ev.allDay&&eventOccursOn(ev,ds));
        timedOnce.forEach(ev=>host.appendChild(evAllDayChip(ev)));
        const items=sortTasks(state.tasks.filter(t=>!isDone(t)&&t.status!=='someday'&&(t.due===ds||(t.block&&t.block.date===ds))));
        const room=Math.max(0,3-timedOnce.length);
        items.slice(0,room).forEach(t=>{ const pc=t.priority<=3?`p${t.priority}`:'';
          const chip=el(`<div class="mo-chip ${isOverdue(t.due)?'overdue':''}" draggable="true"${fontAttr(t)} title="${esc(t.title)}"><span class="pt-dot ${pc}"></span>${esc(t.title)}</div>`);
          chip.addEventListener('dragstart',e=>{dragOffsetMin=0;e.dataTransfer.setData('text/plain',t.id);});
          chip.addEventListener('click',e=>{e.stopPropagation();openTask(t.id);});
          host.appendChild(chip);
        });
        if(items.length>room) host.appendChild(el(`<div class="mo-more">+${items.length-room}</div>`));
        const hasRecur=visEvs.some(ev=>ev.freq!=='once'&&eventOccursOn(ev,ds));
        if(hasRecur) cell.querySelector('.mo-d').insertAdjacentHTML('afterbegin',`<span class="mo-evdot">${cic('repeat')}</span> `);
        cell.onclick=()=>{ planDate=ds; setPlanView('day'); };
        makeDayDrop(cell,ds);
        row.appendChild(cell);
      });
      // 연속 배너 (날짜 숫자 아래 20px부터)
      bl.placed.forEach(p=>bHost.appendChild(bannerEl(p,7,'mo-banner',MB_H,20)));
      weeksHost.appendChild(week);
    }
    body.appendChild(grid);
  }

  // 날짜 칸/칩에 할 일 드롭 → 그날로 마감일(있으면 블록) 이동
  function makeDayDrop(elem,ds){
    elem.addEventListener('dragover',e=>{e.preventDefault();elem.classList.add('day-drop');});
    elem.addEventListener('dragleave',e=>{ if(e.target===elem) elem.classList.remove('day-drop'); });
    elem.addEventListener('drop',e=>{e.preventDefault();e.stopPropagation();elem.classList.remove('day-drop');
      const id=e.dataTransfer.getData('text/plain'); const t=state.tasks.find(x=>x.id===id); if(!t) return;
      t.due=ds; if(t.block) t.block.date=ds; t.updatedAt=Date.now(); save(); renderPlan();
    });
  }

  // -- TOP 3 priorities (per day) --
  function getTop3(ds=planDate){
    const slots=state.top3[ds]||[];
    // 없는 할 일의 자리는 비워 둔다. 삭제 실행 취소 전까지 원래 참조는 보존한다.
    return [0,1,2].map(i=>slots[i] && slots.indexOf(slots[i])===i && state.tasks.some(t=>t.id===slots[i])?slots[i]:null);
  }
  function writeTop3(ds,slots){
    state.top3[ds]=slots;
    state.top3UpdatedAt[ds]=Math.max(Date.now(),(state.top3UpdatedAt[ds]||0)+1);
  }
  function setTop3Slot(i,id,ds=planDate){
    const t=state.tasks.find(x=>x.id===id);
    if(!t) return;
    const arr=getTop3(ds);
    for(let k=0;k<3;k++) if(arr[k]===id) arr[k]=null;
    arr[i]=id;
    writeTop3(ds,arr);
    if(t.priority>2 || !t.due){
      if(t.priority>2) t.priority=2;
      if(!t.due) t.due=ds;
      t.updatedAt=Date.now();
    }
    save(); render();
  }
  function clearTop3Slot(i,ds=planDate){
    const arr=getTop3(ds); arr[i]=null;
    writeTop3(ds,arr);
    save(); render();
  }
  function renderTop3(){
    const box=$('#top3'); box.innerHTML=''; const arr=getTop3();
    for(let i=0;i<3;i++){
      const id=arr[i]; const t=id?state.tasks.find(x=>x.id===id):null;
      const slot=el(`<div class="top3-slot ${t?'filled':'empty-pick'}" ${t?'draggable="true"'+fontAttr(t):''}>
        <span class="top3-num">${i+1}</span>
        <span class="t3-title">${t?esc(t.title):'탭하거나 끌어다 놓기'}</span>
        ${t?subBadgeHTML(t):''}
        ${t&&!isDone(t)?`<button class="iconbtn t3-pomo" title="뽀모도로 시작">${cic('pomo')}</button>`:''}
        ${t?'<button class="iconbtn t3-clear" title="비우기">✕</button>':''}
      </div>`);
      if(t){
        slot.querySelector('.t3-clear').onclick=e=>{ e.stopPropagation(); clearTop3Slot(i); };
        slot.querySelector('.t3-pomo')?.addEventListener('click',e=>{ e.stopPropagation(); startPomoForTask(t.id); });
        slot.querySelector('.t3-title').onclick=()=>openTask(t.id);
        slot.addEventListener('dragstart',e=>{dragOffsetMin=0;e.dataTransfer.setData('text/plain',t.id);});
      } else {
        slot.onclick=e=>{ e.stopPropagation(); openTop3Picker(i, planDate, slot); };
      }
      slot.addEventListener('dragover',e=>{e.preventDefault();slot.classList.add('dragover');});
      slot.addEventListener('dragleave',()=>slot.classList.remove('dragover'));
      slot.addEventListener('drop',e=>{e.preventDefault();slot.classList.remove('dragover');const did=e.dataTransfer.getData('text/plain');if(did)setTop3Slot(i,did);});
      box.appendChild(slot);
    }
  }

  // -- Task pool (brain dump) --
  function renderPool(){
    const pool=$('#pool'); pool.innerHTML='';
    const top3ids=getTop3().filter(Boolean);
    // 타임박스에는 '다음 할일(next)'만 배치 (Inbox·대기·언젠가는 GTD 보드에서 분류 후 노출)
    const notBoxedHere=t=>!t.block||t.block.date!==planDate;
    const avail=state.tasks.filter(t=>!isDone(t)&&t.status==='next'&&notBoxedHere(t)&&!top3ids.includes(t.id));
    $('#poolCount').textContent=avail.length?`${avail.length}개`:'';
    const overdue=avail.filter(t=>isOverdue(t.due));
    if(overdue.length){
      const banner=el(`<div class="overdue-banner"><span>${cic('alert')} 밀린 일정 ${overdue.length}개</span><button>오늘로 이월 →</button></div>`);
      banner.querySelector('button').onclick=()=>{ overdue.forEach(t=>{t.due=todayStr();t.updatedAt=Date.now();}); save(); renderPlan(); };
      pool.appendChild(banner);
    }
    const isDatedFor=t=>!!(t.due&&(isOverdue(t.due)||t.due===planDate));
    // 완료 항목은 '그날 완료한 것'만 그날 풀에 취소선으로 — 밀린 마감이어도 완료했으면 다른 날짜에 남지 않음
    const doneOn=t=>{ const ts=t.completedAt||0; return !!ts && todayStr(new Date(ts))===planDate; };
    const doneDated=state.tasks.filter(t=>isDone(t)&&notBoxedHere(t)&&!top3ids.includes(t.id)&&doneOn(t));
    const dated=sortTasks(avail.filter(isDatedFor).concat(doneDated));
    const undated=sortTasks(avail.filter(t=>!isDatedFor(t)));
    addPoolGroup(pool, planDate===todayStr()?'오늘 할 일':'예정 할 일', dated);
    addPoolGroup(pool,'다음 할 일 (GTD)', undated);
    if(!avail.length){
      const inboxN=countFor(t=>!isDone(t)&&t.status==='inbox');
      const msg=inboxN ? `배치할 ‘다음 할일’이 없습니다. GTD 보드에서 Inbox ${inboxN}개를 ‘다음 할일’로 분류하면 여기 나타나요.`
        : '배치할 할 일이 없습니다. 위에서 추가하세요.';
      pool.appendChild(el(`<div class="note" style="padding:10px 2px">${msg}</div>`));
    }
    // 캘린더/TOP3 카드를 여기로 끌어다 놓으면 배치·우선순위 해제
    pool.ondragover=e=>{e.preventDefault();pool.classList.add('pool-dragover');};
    pool.ondragleave=e=>{ if(e.target===pool) pool.classList.remove('pool-dragover'); };
    pool.ondrop=e=>{e.preventDefault();pool.classList.remove('pool-dragover');unscheduleTo(e.dataTransfer.getData('text/plain'));};
  }
  function unscheduleTo(id){
    const t=state.tasks.find(x=>x.id===id); if(!t) return;
    let ch=false;
    if(t.block){ t.block=null; ch=true; }
    const arr=getTop3();
    if(arr.includes(id)){ writeTop3(planDate,arr.map(x=>x===id?null:x)); ch=true; }
    if(ch){ t.updatedAt=Date.now(); save(); renderPlan(); }
  }
  function addPoolGroup(pool,label,list){
    if(!list.length) return;
    const remain=list.filter(t=>!isDone(t)).length; // 남은(미완료) 개수만 — 전부 완료면 숫자 없이 취소선만
    pool.appendChild(el(`<div class="pool-group-title"><span>${label}</span><span class="pg-count">${remain||''}</span></div>`));
    list.forEach(t=>{
      const pc=t.priority<=3?`p${t.priority}`:'';
      const done=isDone(t);
      const card=el(`<div class="pool-task ${isOverdue(t.due)&&!done?'overdue':''} ${done?'done':''}" draggable="${!done}"${fontAttr(t)}>
        <button class="pt-check ${done?'on':(pc||'')}" title="${done?'완료 취소':'완료 표시'}" aria-label="${done?'완료 취소':'완료 표시'}">${done?cic('done'):''}</button>
        <span class="pt-title">${esc(t.title)}</span>
        ${subBadgeHTML(t)}
        ${isOverdue(t.due)&&!done?'<span class="pt-badge">밀림</span>':''}
      </div>`);
      if(!done) card.addEventListener('dragstart',e=>{dragOffsetMin=0;e.dataTransfer.setData('text/plain',t.id);});
      card.querySelector('.pt-check').onclick=e=>{e.stopPropagation();toggleDone(t.id);};
      card.querySelector('.pt-title').addEventListener('click',()=>openTask(t.id));
      pool.appendChild(card);
    });
  }

  // -- Day calendar (10분 단위 · 자유 드래그 이동 · 길이 조절 · 정기 일정 표시) --
  let CAL_START=8;                          // 일간: 기본 08시 시작(가변), 주간: 6시 (CAL_END/SNAP_MIN/PX_PER_MIN은 constants.js)
  let dayExpanded=false;                     // 일간에서 새벽(00–08시) 펼침 여부
  let dragOffsetMin=0, resizing=false;
  // 순수 수학은 logic.js(tb*)로 분리, 아래는 현재 상수를 넘기는 얇은 래퍼
  function minToTop(min){ return tbMinToTop(min, CAL_START, PX_PER_MIN); }
  function snapMin(m){ return tbSnap(m, SNAP_MIN); }
  function weekdayOf(ds){ return new Date(ds+'T00:00:00').getDay(); }

  function renderCalendar(){
    const grid=$('#calGrid'); grid.innerHTML='';
    grid.style.height=((CAL_END-CAL_START)*60*PX_PER_MIN)+'px';
    for(let h=CAL_START;h<=CAL_END;h++){
      const top=minToTop(h*60);
      grid.appendChild(el(`<div class="cal-line" style="top:${top}px"></div>`));
      if(h<CAL_END){
        grid.appendChild(el(`<div class="cal-hour-label" style="top:${top}px">${pad(h)}:00</div>`));
        grid.appendChild(el(`<div class="cal-line half" style="top:${top+30*PX_PER_MIN}px"></div>`));
      }
    }
    grid.addEventListener('dragover',e=>{e.preventDefault();showDropIndic(e);});
    grid.addEventListener('dragleave',e=>{ if(e.target===grid) hideDropIndic(); });
    grid.addEventListener('drop',e=>{e.preventDefault();hideDropIndic();const id=e.dataTransfer.getData('text/plain');if(id)scheduleTask(id,calMin(e));});
    grid.addEventListener('click',e=>{
      if(e.target!==grid && !e.target.classList.contains('cal-line')) return;
      openSlotPicker(planDate, calMin(e), e.target);
    });
    // 겹침 레인: 일정+작업 블록을 합쳐 계산 → 겹치면 나란히 배치
    const dayEvs=allVisibleEvents().filter(ev=>!ev.allDay&&eventOccursOn(ev,planDate));
    const dayBlocks=state.tasks.filter(t=>t.block&&t.block.date===planDate);
    const lanes=assignLanes([
      ...dayEvs.map(ev=>({start:ev.start,end:ev.start+ev.duration})),
      ...dayBlocks.map(t=>({start:t.block.start,end:t.block.start+t.block.duration}))
    ]);
    const laneStyle=(card,li)=>{ // 좌측 56px=시간 라벨, 우측 8px 여백 → 가용폭을 레인 수로 균등 분할(.laned CSS)
      card.dataset.lane=li.lane; card.dataset.lanes=li.lanes;
      if(li.lanes>1){ card.classList.add('laned'); card.style.setProperty('--lane',li.lane); card.style.setProperty('--lanes',li.lanes); }
    };
    // 일정 (정기 + 한 번) — 시간이 있는 것만 그리드에 표시 (종일은 상단 스트립)
    // 짧은 블록은 두 줄이 안 들어감 → 한 줄(compact), 아주 짧으면 제목만(tiny). 글자 축소 대신 레이아웃 전환.
    const sizeCls=h=> h<22?'compact tiny':(h<44?'compact':'');
    dayEvs.forEach((ev,ei)=>{
      const top=minToTop(ev.start), height=Math.max(SNAP_MIN, ev.duration)*PX_PER_MIN-2;
      const ro=isReadOnlyExternalEvent(ev);
      const tag=ro?'<span class="gcal-badge">G</span>':(ev.freq==='once'?(ev.googleSync?.eventId?'<span class="gcal-badge">틈·G</span>':''):cic('repeat')+' ');
      const card=el(`<div class="event-card ${sizeCls(height)}${ro?' gcal-ro':''}"${fontAttr(ev)} style="top:${top}px;height:${height}px;border-left-color:${ev.color||'#0d9488'}">
        <div class="bc-main"><span class="time">${tag}${minToHHMM(ev.start)}~${minToHHMM(ev.start+ev.duration)}</span><span class="bc-title">${esc(ev.title)}</span></div>
      </div>`);
      laneStyle(card, lanes[ei]);
      card.title=ev.title+(ro?` (${ev.calendarName||'Google'} — 조회 전용)`:' (일정 — 클릭하여 편집)');
      card.style.cursor='pointer';
      card.addEventListener('click',()=>openEventOrInfo(ev));
      grid.appendChild(card);
    });
    // 작업 블록
    dayBlocks.forEach((t,bi)=>{
      const top=minToTop(t.block.start), height=Math.max(SNAP_MIN, t.block.duration)*PX_PER_MIN-2;
      const pc=t.priority<=2?`p${t.priority}`:'';
      const done=isDone(t);
      const card=el(`<div class="block-card ${pc} ${done?'done':''} ${sizeCls(height)}" draggable="true"${fontAttr(t)} style="top:${top}px;height:${height}px">
        <button class="bc-check ${done?'on':''}" title="${done?'완료 취소':'완료 표시'}" aria-label="${done?'완료 취소':'완료 표시'}">${done?cic('done'):''}</button>
        <div class="bc-main"><span class="time">${minToHHMM(t.block.start)}~${minToHHMM(t.block.start+t.block.duration)}</span><span class="bc-title">${esc(t.title)}${subBadgeHTML(t)}</span></div>
        ${done?'':`<button class="bc-pomo iconbtn" title="뽀모도로 시작" aria-label="뽀모도로 시작">${cic('pomo')}</button>`}
        <button class="bc-x iconbtn" title="배치 해제">✕</button>
        <div class="block-resize" title="드래그하여 길이 조절"></div>
      </div>`);
      card.title=t.title;
      laneStyle(card, lanes[dayEvs.length+bi]);
      card.addEventListener('dragstart',e=>{ if(resizing){e.preventDefault();return;} e.dataTransfer.setData('text/plain',t.id); const r=card.getBoundingClientRect(); dragOffsetMin=snapMin((e.clientY-r.top)/PX_PER_MIN); });
      card.addEventListener('dragend',()=>{dragOffsetMin=0;});
      card.querySelector('.bc-check').onclick=e=>{e.stopPropagation();toggleDone(t.id);};
      card.querySelector('.bc-pomo')?.addEventListener('click',e=>{e.stopPropagation();startPomoForTask(t.id, t.block.duration<state.settings.focus?t.block.duration:null);});
      card.querySelector('.bc-x').onclick=e=>{e.stopPropagation();t.block=null;t.updatedAt=Date.now();save();renderPlan();};
      card.querySelector('.bc-main').addEventListener('click',()=>openTask(t.id));
      initResize(card.querySelector('.block-resize'),card,t);
      grid.appendChild(card);
    });
  }
  function calMin(e){
    const grid=$('#calGrid'); const rect=grid.getBoundingClientRect();
    return tbYToMin(e.clientY-rect.top, CAL_START, CAL_END, SNAP_MIN, PX_PER_MIN, dragOffsetMin);
  }
  function showDropIndic(e){
    const grid=$('#calGrid'); if(!grid) return;
    let ind=grid.querySelector('.drop-indic');
    if(!ind){ ind=el(`<div class="drop-indic"></div>`); grid.appendChild(ind); }
    const m=calMin(e); ind.style.top=minToTop(m)+'px'; ind.setAttribute('data-time',minToHHMM(m));
  }
  function hideDropIndic(){ const g=$('#calGrid'); const ind=g&&g.querySelector('.drop-indic'); if(ind) ind.remove(); }

  function initResize(handle,card,t){
    handle.addEventListener('pointerdown',e=>{
      e.preventDefault(); e.stopPropagation(); resizing=true;
      const startY=e.clientY, startH=card.offsetHeight+2;
      try{ handle.setPointerCapture(e.pointerId); }catch(_){}
      const move=ev=>{
        let dur=Math.max(SNAP_MIN, snapMin((startH+(ev.clientY-startY))/PX_PER_MIN));
        card.style.height=(dur*PX_PER_MIN-2)+'px';
        const tm=card.querySelector('.time'); if(tm) tm.textContent=`${minToHHMM(t.block.start)}~${minToHHMM(t.block.start+dur)}`;
      };
      const up=()=>{
        handle.removeEventListener('pointermove',move); handle.removeEventListener('pointerup',up);
        t.block.duration=Math.max(SNAP_MIN, snapMin((card.offsetHeight+2)/PX_PER_MIN));
        t.updatedAt=Date.now(); setTimeout(()=>{resizing=false;},0); save(); renderPlan();
      };
      handle.addEventListener('pointermove',move); handle.addEventListener('pointerup',up);
    });
  }

  function startNowLine(){
    if(planTimer){ clearInterval(planTimer); planTimer=null; }
    drawNowLine();
    // 현재 시각 근처로 자동 스크롤
    const grid=$('#calGrid'); const cal=grid&&grid.parentElement;
    if(cal&&planDate===todayStr()){
      const now=new Date(); const mins=now.getHours()*60+now.getMinutes();
      if(mins>=CAL_START*60&&mins<CAL_END*60) cal.scrollTop=Math.max(0, minToTop(mins)-cal.clientHeight/2);
    }
    planTimer=setInterval(()=>{ if(currentView!=='plan'){ clearInterval(planTimer); planTimer=null; return; } drawNowLine(); },30000);
  }
  function drawNowLine(){
    const grid=$('#calGrid'); if(!grid) return;
    const old=grid.querySelector('.now-line'); if(old) old.remove();
    if(planDate!==todayStr()) return;
    const now=new Date(); const mins=now.getHours()*60+now.getMinutes();
    if(mins<CAL_START*60||mins>=CAL_END*60) return;
    const line=el(`<div class="now-line" style="top:${minToTop(mins)}px"><span class="now-time">${pad(now.getHours())}:${pad(now.getMinutes())}</span></div>`);
    grid.appendChild(line);
  }

  function scheduleTask(id,min,date){
    date=date||planDate;
    const t=state.tasks.find(x=>x.id===id); if(!t) return;
    const dur=t.block?t.block.duration:(t.estimate||60);
    t.block={date:date,start:min,duration:dur};
    if(!t.due) t.due=date;
    t.updatedAt=Date.now(); save(); renderPlan();
  }

  // ---------- Pomodoro ----------
  function pomoLen(mode){ const s=state.settings; return (mode==='focus'?s.focus:mode==='short'?s.short:s.long)*60; }
  function pomoSessionLen(){ return pomo.mode==='focus' && pomo.sessionLen ? pomo.sessionLen : pomoLen(pomo.mode); }
  function renderPomodoro(){
    const s=state.settings;
    $('#viewTitle').textContent='뽀모도로';
    $('#viewSub').textContent=`집중 ${s.focus}분 · 휴식 ${s.short}분 — 할 일에 집중 세션을 쌓으세요`;
    document.querySelectorAll('.nav').forEach(n=>n.classList.toggle('active',n.dataset.view==='pomodoro'));
    content.innerHTML='';
    const active=sortTasks(state.tasks.filter(t=>!isDone(t)&&t.status!=='someday'));
    const curTask=pomo.taskId ? state.tasks.find(t=>t.id===pomo.taskId && !isDone(t)) : null;
    const opts=active.map(t=>`<option value="${t.id}" ${t.id===pomo.taskId?'selected':''}>${esc(t.title)}${sessionsForTask(t.id)?' · '+sessionsForTask(t.id)+'회':''}</option>`).join('');
    const totalToday=todaySessions().length;
    const focusMin=todaySessions().reduce((a,b)=>a+(b.duration||0),0);
    const wrap=el(`<div class="pomo ${pomo.running?'pomo-running':''}">
      <div class="pomo-focus-bar">
        <button class="btn ghost sm" id="pomoFocusToggle">${pomo.running&&!pomo.focusDismissed?'집중 화면 나가기':'집중 화면'}</button>
      </div>
      <div class="pomo-modes">
        <button data-m="focus" class="${pomo.mode==='focus'?'sel':''}">집중</button>
        <button data-m="short" class="${pomo.mode==='short'?'sel brk':''}">짧은 휴식</button>
        <button data-m="long" class="${pomo.mode==='long'?'sel brk':''}">긴 휴식</button>
      </div>
      <div class="pomo-dial">
        <svg viewBox="0 0 120 120" width="260" height="260">
          <circle cx="60" cy="60" r="54" fill="none" stroke="var(--border)" stroke-width="7"/>
          <circle id="pomoArc" cx="60" cy="60" r="54" fill="none" stroke="${pomo.mode==='focus'?'var(--accent)':'var(--green)'}" stroke-width="7" stroke-linecap="round" stroke-dasharray="339.3" stroke-dashoffset="0"/>
        </svg>
        <div style="text-align:center">
          <div class="pomo-time" id="pomoTime">00:00</div>
          <div class="pomo-state" id="pomoState"></div>
        </div>
      </div>
      <div class="pomo-controls">
        <button class="btn primary" id="pomoToggle">시작</button>
        ${pomo.mode==='focus'?`<button class="btn ok" id="pomoDone">세션 종료</button>`:''}
        <button class="btn" id="pomoReset">초기화</button>
        <button class="btn" id="pomoSkip">건너뛰기</button>
      </div>
      ${pipSupported()?`<button class="btn ghost" id="pomoPip">${svgIco('clock')} 작은 창으로 띄우기</button>`:''}
      <div class="pomo-active-task" id="pomoActiveTask" ${curTask?'':'hidden'}></div>
      <div class="pomo-task">
        <div style="font-size:13px;color:var(--muted);font-weight:600">${svgIco('target')} 집중할 할 일</div>
        <select id="pomoTask"><option value="">— 선택 안 함 —</option>${opts}</select>
      </div>
      <div class="pomo-stats">
        <div class="pomo-stat"><div class="n">${totalToday}</div><div class="l">오늘 완료 뽀모도로</div></div>
        <div class="pomo-stat"><div class="n">${focusMin}</div><div class="l">오늘 집중(분)</div></div>
        <div class="pomo-stat"><div class="n">${pomo.cycle}</div><div class="l">이번 사이클</div></div>
      </div>
      <details class="pomo-settings-wrap">
        <summary>타이머 시간 설정 (${s.focus}분 / ${s.short}분 / ${s.long}분)</summary>
        <div class="pomo-settings">
          <label>집중<input type="number" id="set-focus" min="1" max="90" value="${s.focus}"></label>
          <label>짧은 휴식<input type="number" id="set-short" min="1" max="30" value="${s.short}"></label>
          <label>긴 휴식<input type="number" id="set-long" min="1" max="60" value="${s.long}"></label>
          <label>긴 휴식 주기<input type="number" id="set-every" min="2" max="8" value="${s.longEvery}"></label>
        </div>
      </details>
    </div>`);
    content.appendChild(wrap);
    renderPomoActiveTask(wrap.querySelector('#pomoActiveTask'));
    renderSidebarCounts();
    wrap.querySelector('#pomoFocusToggle').onclick=()=>{
      if(!pomo.running){ pomo.focusDismissed=false; togglePomo(); return; }
      pomo.focusDismissed=!pomo.focusDismissed;
      paintPomo();
    };
    wrap.querySelectorAll('.pomo-modes button').forEach(b=>b.onclick=()=>switchMode(b.dataset.m,true));
    wrap.querySelector('#pomoToggle').onclick=togglePomo;
    wrap.querySelector('#pomoReset').onclick=()=>{ stopTick(); pomo.running=false; pomo.sessionLen=null; pomo.focusDismissed=false; pomo.remaining=pomoLen(pomo.mode); paintPomo(); };
    const doneBtn=wrap.querySelector('#pomoDone'); if(doneBtn) doneBtn.onclick=finishEarly;
    const pipBtn=wrap.querySelector('#pomoPip'); if(pipBtn) pipBtn.onclick=openPomoPip;
    wrap.querySelector('#pomoSkip').onclick=()=>completePhase(false);
    wrap.querySelector('#pomoTask').onchange=e=>{ pomo.taskId=e.target.value; renderPomoActiveTask(wrap.querySelector('#pomoActiveTask')); paintPomo(); };
    ['focus','short','long','every'].forEach(k=>{
      const id={focus:'set-focus',short:'set-short',long:'set-long',every:'set-every'}[k];
      wrap.querySelector('#'+id).onchange=e=>{
        const v=Math.max(1,+e.target.value||1);
        if(k==='every') state.settings.longEvery=v; else state.settings[k]=v;
        save(); if(!pomo.running){ pomo.sessionLen=null; pomo.remaining=pomoLen(pomo.mode); }
        const sum=wrap.querySelector('.pomo-settings-wrap summary');
        if(sum) sum.textContent=`타이머 시간 설정 (${state.settings.focus}분 / ${state.settings.short}분 / ${state.settings.long}분)`;
        $('#viewSub').textContent=`집중 ${state.settings.focus}분 · 휴식 ${state.settings.short}분 — 할 일에 집중 세션을 쌓으세요`;
        paintPomo();
      };
    });
    paintPomo();
  }
  function renderPomoActiveTask(host){
    if(!host) return;
    const t=pomo.taskId ? state.tasks.find(x=>x.id===pomo.taskId && !isDone(x)) : null;
    host.hidden=!t;
    host.innerHTML='';
    applyItemFont(host,t);
    if(!t) return;
    const head=el(`<div class="pomo-at-head">
      <div class="pomo-at-title">${esc(t.title)}</div>
      <button class="btn sm ok" id="pomoTaskDone">✓ 할 일 완료</button>
    </div>`);
    head.querySelector('#pomoTaskDone').onclick=()=>{
      const tid=t.id;
      if(pomo.mode==='focus'){
        const elapsed=Math.max(0, pomoSessionLen()-pomo.remaining);
        if(elapsed>=60){ logSession(Math.max(1,Math.round(elapsed/60))); pomo.cycle++; }
        stopTick(); pomo.running=false; pomo.sessionLen=null; pomo.focusDismissed=false; pomo.remaining=pomoLen('focus');
      }
      pomo.taskId='';
      toggleDone(tid);
    };
    host.appendChild(head);
    if(Array.isArray(t.subtasks) && t.subtasks.length){
      const list=el(`<div class="pomo-at-subs"></div>`);
      t.subtasks.forEach(st=>{
        const row=el(`<label class="pomo-at-sub ${st.done?'done':''}"><input type="checkbox" ${st.done?'checked':''} /><span>${esc(st.title)}</span></label>`);
        row.querySelector('input').onchange=e=>{ st.done=e.target.checked; t.updatedAt=Date.now(); save(); row.classList.toggle('done',st.done); };
        list.appendChild(row);
      });
      host.appendChild(list);
    }
  }
  function switchMode(m,manual){
    if(pomo.running && manual && !confirm('진행 중인 타이머를 멈추고 전환할까요?')) return;
    stopTick(); pomo.running=false; pomo.mode=m; pomo.sessionLen=null; pomo.focusDismissed=false; pomo.remaining=pomoLen(m);
    if(currentView==='pomodoro') renderPomodoro(); else paintPomo();
  }
  function togglePomo(){
    if(pomo.running){ stopTick(); pomo.running=false; }
    else { pomo.running=true; pomo.focusDismissed=false; startTick(); }
    paintPomo();
  }
  function startTick(){
    stopTick();
    pomo.endAt = Date.now() + pomo.remaining*1000; // 감산이 아니라 만료 시각 기준 — 백그라운드 스로틀과 무관
    pomo.interval=setInterval(tickPomo, 500);      // 표시 갱신용. 정확도는 endAt이 책임진다
    keepAwake(true);
  }
  // 남은 시간을 시계로 다시 계산한다. 창을 내렸다 올리면(가시성 복귀) 이 함수가 즉시 따라잡는다.
  function tickPomo(){
    if(!pomo.running || !pomo.endAt) return;
    const left=Math.ceil((pomo.endAt-Date.now())/1000);
    if(left<=0){ pomo.remaining=0; completePhase(true); return; }
    if(left!==pomo.remaining){ pomo.remaining=left; paintPomo(); }
  }
  function stopTick(){
    if(pomo.interval){ clearInterval(pomo.interval); pomo.interval=null; }
    pomo.endAt=null; keepAwake(false);
  }
  // natural=시간을 다 채움(소리·알림), earlyMin=사용자가 일찍 '세션 종료'를 눌러 기록할 실제 집중 분
  function completePhase(natural, earlyMin){
    stopTick();
    const early = earlyMin!=null;
    const fullMin = Math.max(1, Math.round(pomoSessionLen()/60));
    if(pomo.mode==='focus'){
      if(natural||early){ logSession(early?earlyMin:fullMin); pomo.cycle++; beep(2); }
      const longTime = pomo.cycle>0 && pomo.cycle % state.settings.longEvery===0;
      pomo.mode = longTime?'long':'short';
    } else {
      if(natural) beep(1);
      pomo.mode='focus';
    }
    pomo.sessionLen=null;
    pomo.focusDismissed=false;
    pomo.remaining=pomoLen(pomo.mode);
    pomo.running=false;
    if(currentView==='pomodoro') renderPomodoro(); else paintPomo();
    if(early) toast(`${earlyMin}분 집중으로 기록했습니다.`);
    else if(natural && pomo.mode!=='focus') toast('집중 완료! 잠시 휴식하세요.');
    if(natural && notifyEnabled()){
      if(pomo.mode!=='focus') showNotify('🍅 집중 완료','잠시 휴식하세요.','teum-pomo');
      else showNotify('☕ 휴식 끝','다시 집중해볼까요?','teum-pomo');
    }
  }
  // 일찍 끝냈을 때 — 남은 시간을 버리고 '실제로 집중한 만큼'만 기록한다(예상 시간을 부풀리지 않는다).
  function finishEarly(){
    if(pomo.mode!=='focus') return;
    const elapsed=Math.max(0, pomoSessionLen()-pomo.remaining);
    if(elapsed<=0) return; // 시작도 안 한 세션은 기록할 것이 없다(버튼도 비활성)
    completePhase(false, Math.max(1, Math.round(elapsed/60)));
  }
  function logSession(min){
    state.sessions.push({id:uid(),taskId:pomo.taskId||'',date:todayStr(),duration:min||state.settings.focus,at:Date.now()});
    save();
  }
  function paintPomo(){
    const mini=$('#pomoMini'), miniT=$('#pomoMiniTime');
    if(mini){ mini.style.display=pomo.running?'inline-flex':'none'; if(miniT) miniT.textContent=fmtClock(pomo.remaining); }
    const dMini=$('#diaryPomoMini');
    if(dMini){ dMini.hidden=!pomo.running; const sp=dMini.querySelector('span'); if(sp) sp.textContent=fmtClock(pomo.remaining); }
    const total=pomoSessionLen();
    const doneBtn=$('#pomoDone'); if(doneBtn) doneBtn.disabled = pomo.remaining>=total; // 아직 1초도 안 지났으면 기록할 것이 없다
    const focusActive = currentView==='pomodoro' && pomo.running && !pomo.focusDismissed;
    $('.app')?.classList.toggle('pomo-focus-mode', focusActive);
    const ft=$('#pomoFocusToggle'); if(ft) ft.textContent = focusActive ? '집중 화면 나가기' : '집중 화면';
    paintTitle(); paintPip();
    if(currentView!=='pomodoro') return;
    const tEl=$('#pomoTime'); if(!tEl) return;
    tEl.textContent=fmtClock(pomo.remaining);
    const st=$('#pomoState');
    const curTask = pomo.taskId ? state.tasks.find(t=>t.id===pomo.taskId) : null;
    const taskName = curTask ? curTask.title : '';
    const showTask = pomo.mode==='focus' && !!taskName;
    st.classList.toggle('has-task', showTask);
    applyItemFont(st, showTask ? curTask : null);
    st.textContent = pomo.mode==='focus' ? (taskName||'집중 시간') : (pomo.mode==='short'?'짧은 휴식':'긴 휴식');
    const arc=$('#pomoArc'); if(arc){ const frac=pomo.remaining/total; arc.style.strokeDashoffset=String(339.3*(1-frac)); }
    const tog=$('#pomoToggle'); if(tog){ tog.textContent=pomo.running?'일시정지':'시작'; }
    document.querySelector('.pomo')?.classList.toggle('pomo-running',pomo.running);
    $('#pomoMini') && ($('#pomoMini').style.display=pomo.running?'inline-flex':'none');
  }
  function fmtClock(sec){ sec=Math.max(0,sec); return `${pad(Math.floor(sec/60))}:${pad(sec%60)}`; }
  function pomoLabel(){ return pomo.mode==='focus'?'집중':(pomo.mode==='short'?'짧은 휴식':'긴 휴식'); }
  // 창을 내려도 남은 시간이 보이게 — ① 탭 제목(모든 브라우저) ② 항상 위에 뜨는 작은 창(PiP, Chrome·Edge)
  const BASE_TITLE=document.title;
  function paintTitle(){ document.title = pomo.running ? `${fmtClock(pomo.remaining)} ${pomoLabel()} · 틈` : BASE_TITLE; }
  function pipSupported(){ return typeof window!=='undefined' && 'documentPictureInPicture' in window; }
  const PIP_CSS=`:root{color-scheme:light dark}
    body{margin:0;height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;
      font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',system-ui,sans-serif;background:#fff;color:#102334;cursor:default}
    .t{font-size:44px;font-weight:800;letter-spacing:-1.5px;font-variant-numeric:tabular-nums;line-height:1}
    .s{font-size:12px;opacity:.6}
    .t.brk{color:#0d9488}
    @media (prefers-color-scheme:dark){body{background:#0e1720;color:#e8eef4}}`;
  async function openPomoPip(){
    if(!pipSupported()) return;
    if(pomo.pipWin && !pomo.pipWin.closed){ return; }
    try{
      // 사용자 제스처가 있어야 열 수 있다(브라우저 규칙). 그래서 '창을 내리면 자동으로'는 불가능하고 버튼으로 연다.
      const w=await window.documentPictureInPicture.requestWindow({width:200,height:110});
      const st=w.document.createElement('style'); st.textContent=PIP_CSS; w.document.head.appendChild(st);
      const box=w.document.createElement('div');
      box.innerHTML='<div class="t" id="pipTime">00:00</div><div class="s" id="pipState"></div>';
      box.style.cssText='display:flex;flex-direction:column;align-items:center;gap:4px';
      w.document.body.appendChild(box);
      pomo.pipWin=w;
      w.addEventListener('pagehide',()=>{ pomo.pipWin=null; });
      paintPip();
    }catch(err){ console.warn('작은 창 열기 실패',err); }
  }
  function paintPip(){
    const w=pomo.pipWin; if(!w || w.closed) return;
    try{
      const t=w.document.getElementById('pipTime'), st=w.document.getElementById('pipState');
      if(t){ t.textContent=fmtClock(pomo.remaining); t.classList.toggle('brk', pomo.mode!=='focus'); }
      if(st) st.textContent = pomo.running?pomoLabel():(pomoLabel()+' 정지');
    }catch(_){ pomo.pipWin=null; }
  }
  // 백그라운드 스로틀 회피 — 창을 내리면 브라우저가 타이머를 분당 1회까지 늦춘다. 경과 시간은 endAt으로
  // 정확하지만 종료 알림이 늦는다. 들리지 않을 만큼 작은 소리(40Hz)를 내면 '재생 중' 페이지로 분류돼 예외가 된다.
  // iOS는 제외한다. 창 최소화 개념이 없고, 재생을 시작하면 듣고 있던 음악을 끊을 수 있다.
  let keepCtx=null, keepOsc=null;
  function keepAwake(on){
    try{
      if(on){
        if(keepCtx || isIOS()) return;
        const AC=window.AudioContext||window.webkitAudioContext; if(!AC) return;
        keepCtx=new AC();
        const o=keepCtx.createOscillator(), g=keepCtx.createGain();
        o.type='sine'; o.frequency.value=40; g.gain.value=0.003; // 사람 귀에 안 들리는 저역·저출력
        o.connect(g); g.connect(keepCtx.destination); o.start();
        keepOsc=o;
        if(keepCtx.state==='suspended') keepCtx.resume();
      }else{
        if(keepOsc){ try{ keepOsc.stop(); }catch(_){} keepOsc=null; }
        if(keepCtx){ try{ keepCtx.close(); }catch(_){} keepCtx=null; }
      }
    }catch(_){ /* 오디오 불가 환경은 무시 — 시간 계산은 endAt이 하므로 영향 없다 */ }
  }
  // 창을 다시 열거나 탭으로 돌아오면 즉시 따라잡는다(스로틀로 밀린 만큼 한 번에 보정).
  document.addEventListener('visibilitychange', ()=>{ if(document.visibilityState==='visible') tickPomo(); });
  window.addEventListener('focus', tickPomo);
  if(typeof window!=='undefined'){ window.__pomo=pomo; window.__pomoTick=tickPomo; } // 테스트 훅(타이머는 시계 의존이라 상태를 직접 고정)
  function beep(times){
    try{
      const ctx=new (window.AudioContext||window.webkitAudioContext)();
      let t=ctx.currentTime;
      for(let i=0;i<times;i++){
        const o=ctx.createOscillator(),g=ctx.createGain();
        o.connect(g);g.connect(ctx.destination);o.frequency.value=880;o.type='sine';
        g.gain.setValueAtTime(.0001,t);g.gain.exponentialRampToValueAtTime(.3,t+.02);
        g.gain.exponentialRampToValueAtTime(.0001,t+.3);
        o.start(t);o.stop(t+.32);t+=.42;
      }
    }catch(e){}
  }
  function startPomoForTask(id, customMin){
    if(pomo.running && pomo.taskId && pomo.taskId!==id && !confirm('진행 중인 타이머를 멈추고 이 할 일로 전환할까요?')) return;
    pomo.taskId=id; pomo.mode='focus';
    pomo.sessionLen=(customMin&&customMin>0)?Math.round(customMin)*60:null;
    pomo.remaining=pomoSessionLen();
    pomo.focusDismissed=false;
    pomo.running=true; setView('pomodoro'); startTick(); paintPomo();
  }

  // -- Mini month calendar --
  let miniMonth = null; // 'YYYY-MM-01'
  function renderMiniCal(){
    const host=$('#miniCal'); if(!host) return;
    const base = miniMonth ? new Date(miniMonth+'T00:00:00') : new Date(planDate+'T00:00:00');
    const y=base.getFullYear(), m=base.getMonth();
    const startDow=new Date(y,m,1).getDay();
    const days=new Date(y,m+1,0).getDate();
    let html=`<div class="mc-head"><button class="iconbtn" id="mcPrev">‹</button><strong>${y}년 ${m+1}월</strong><button class="iconbtn" id="mcNext">›</button></div><div class="mc-grid">`;
    '일월화수목금토'.split('').forEach(d=>html+=`<div class="mc-dow">${d}</div>`);
    for(let i=0;i<startDow;i++) html+=`<div></div>`;
    for(let d=1;d<=days;d++){
      const ds=todayStr(new Date(y,m,d));
      const cls=['mc-day']; const dc=dayColorClass(ds); if(dc)cls.push(dc); if(ds===planDate)cls.push('sel'); if(ds===todayStr())cls.push('today');
      const hn=holidayName(ds);
      html+=`<div class="${cls.join(' ')}" data-ds="${ds}" ${hn?`title="${esc(hn)}"`:''}>${d}${hasItems(ds)?'<span class="mc-dot"></span>':''}</div>`;
    }
    html+=`</div>`;
    host.innerHTML=html;
    host.querySelector('#mcPrev').onclick=()=>{ miniMonth=todayStr(new Date(y,m-1,1)); renderMiniCal(); };
    host.querySelector('#mcNext').onclick=()=>{ miniMonth=todayStr(new Date(y,m+1,1)); renderMiniCal(); };
    host.querySelectorAll('.mc-day').forEach(c=>c.onclick=()=>{ planDate=c.dataset.ds; miniMonth=todayStr(new Date(y,m,1)); renderPlan(); });
  }
  function hasItems(ds){
    if(state.tasks.some(t=>!isDone(t)&&((t.block&&t.block.date===ds)||t.due===ds))) return true;
    if(allVisibleEvents().some(ev=>eventOccursOn(ev,ds))) return true;
    return false;
  }

  // -- Recurring events --
  let evColor='#0d9488';
  let editingEventId=null;
  let showPastEvents=false;
  function delEvent(id){
    const ev=(state.events||[]).find(x=>x.id===id); if(!ev) return;
    if(ev.googleSync?.eventId){
      openGoogleDeleteModal(ev);
      return;
    }
    performLocalEventDelete(id);
  }
  // describeEvent·isPastEvent → logic.js
  function renderEventList(){
    const host=$('#eventList'); if(!host) return; host.innerHTML='';
    const all=allVisibleEvents().slice().sort((a,b)=>(a.startDate||'').localeCompare(b.startDate||'')||((a.start||0)-(b.start||0)));
    const past=all.filter(isPastEvent), current=all.filter(ev=>!isPastEvent(ev));
    if(!all.length){ host.appendChild(el(`<div class="note" style="padding:4px 2px">등록된 일정이 없습니다. 정기·일반(종일/기간) 일정을 추가하세요.</div>`)); return; }
    const addRow=ev=>{
      const ro=isReadOnlyExternalEvent(ev);
      const badge=ro?`<span class="gcal-badge">${esc(ev.calendarName||'Google')}</span>`:(ev.googleSync?.eventId?'<span class="gcal-badge">틈·G</span>':'');
      const row=el(`<div class="event-row ${isPastEvent(ev)?'past':''}"${fontAttr(ev)}>
        <span class="ev-color" style="background:${ev.color||'#0d9488'}"></span>
        <span class="ev-info" style="cursor:pointer"><b>${badge}${esc(ev.title)}</b><small>${esc(describeEvent(ev))}</small></span>
        ${ro?'':`<button class="iconbtn" title="삭제">✕</button>`}</div>`);
      row.querySelector('.ev-info').onclick=()=>openEventOrInfo(ev);
      const delBtn=row.querySelector('button');
      if(delBtn) delBtn.onclick=()=>delEvent(ev.id);
      host.appendChild(row);
    };
    if(!current.length && !showPastEvents) host.appendChild(el(`<div class="note" style="padding:4px 2px">예정된 일정이 없습니다.</div>`));
    current.forEach(addRow);
    if(past.length){
      const toggle=el(`<button class="btn sm" style="margin-top:6px;width:100%;color:var(--muted)">${showPastEvents?'지난 일정 숨기기':`지난 일정 ${past.length}개 보기`}</button>`);
      toggle.onclick=()=>{ showPastEvents=!showPastEvents; renderEventList(); };
      host.appendChild(toggle);
      if(showPastEvents) past.forEach(addRow);
    }
  }
  function updateEventModalVisibility(){
    const freq=$('#ev-freq').value, endMode=$('#ev-endmode').value, monthMode=$('#ev-monthmode').value;
    const once=freq==='once', allDay=$('#ev-allday').checked;
    // 한 번(종일·기간) 전용
    $('#ev-allday-field').style.display=once?'':'none';
    $('#ev-onceend-field').style.display=once?'':'none';
    $('#ev-time-row').style.display=(once&&allDay)?'none':'';
    $('#ev-startdate-label').textContent=once?'시작일 (또는 단일 날짜)':'시작일';
    // 정기 전용 (한 번이면 숨김)
    $('#ev-interval-field').style.display=once?'none':'';
    $('#ev-days-field').style.display=(!once&&freq==='weekly')?'':'none';
    $('#ev-monthmode-field').style.display=(!once&&freq==='monthly')?'':'none';
    $('#ev-monthweek-field').style.display=(!once&&freq==='monthly'&&monthMode==='weekday')?'':'none';
    $('#ev-endmode-field').style.display=once?'none':'';
    $('#ev-enddate-field').style.display=(!once&&endMode==='date')?'':'none';
    $('#ev-count-field').style.display=(!once&&endMode==='count')?'':'none';
    $('#ev-exholiday-field').style.display=once?'none':'';
    $('#ev-note').textContent=once?'기간 일정은 시작일~종료일의 모든 날에 표시됩니다. 종일이면 시간 없이 상단에 표시됩니다.'
      :"월 단위는 시작일의 '일(日)'에 반복됩니다. 캘린더·스케줄표에 자동 표시됩니다.";
    const gcalChk=$('#ev-gcal-export'), gcalHint=$('#ev-gcal-hint');
    if(gcalChk&&gcalHint){
      const curEv=editingEventId?(state.events||[]).find(x=>x.id===editingEventId):null;
      if(!once){
        gcalChk.checked=false; gcalChk.disabled=true;
        gcalHint.textContent='첫 버전은 단일(일반) 일정 내보내기부터 지원합니다. 구글에 등록된 반복 수업은 자동 조회됩니다.';
      }else{
        gcalChk.disabled=false;
        if(curEv?.googleSync?.eventId){
          gcalHint.textContent='구글 ‘틈 (TEUM)’ 캘린더와 연동 중입니다. 수정하면 원격 버전을 확인해 반영합니다.';
        }else if(gcalCache.connected){
          gcalHint.textContent=`연결된 구글 계정(${gcalCache.email||'캘린더'})의 ‘틈 (TEUM)’ 전용 캘린더에 내보냅니다.`;
        }else{
          gcalHint.textContent='설정에서 구글 캘린더를 연결하면 선택한 일정만 ‘틈 (TEUM)’ 캘린더로 내보냅니다.';
        }
      }
    }
  }
  function openEvent(id,presetFreq,presetDate){
    editingEventId=(typeof id==='string')?id:null;
    const ev=editingEventId?(state.events||[]).find(x=>x.id===editingEventId):null;
    const freq=ev?(ev.freq||'weekly'):(presetFreq||'weekly');
    const once=freq==='once';
    $('#eventModalTitle').textContent=(ev?'편집 — ':'추가 — ')+(once?'일반 일정':'정기 일정');
    $('#evDeleteBtn').style.display=ev?'':'none';
    $('#ev-title').value=ev?ev.title:'';
    const evFontSel=$('#ev-font');
    if(evFontSel) evFontSel.value=(ev&&normalizeItemFont(ev.font))||'';
    applyItemFont($('#ev-title'),ev);
    const gcalChk=$('#ev-gcal-export');
    if(gcalChk) gcalChk.checked=!!(ev&&once&&(ev.googleExport||ev.googleSync?.eventId));
    $('#ev-allday').checked=ev?!!ev.allDay:false;
    $('#ev-start').value=(ev&&ev.start!=null)?minToHHMM(ev.start):'09:00';
    $('#ev-dur').value=(ev&&ev.duration!=null)?ev.duration:60;
    $('#ev-onceend').value=(ev&&once&&ev.endDate)?ev.endDate:'';
    $('#ev-freq').value=freq;
    $('#ev-interval').value=ev?String(ev.interval||1):'1';
    document.querySelectorAll('#evDays button').forEach(b=>b.classList.toggle('sel', ev&&ev.days?ev.days.includes(+b.dataset.d):false));
    const sd=ev?ev.startDate:(presetDate||planDate);
    $('#ev-monthmode').value=ev?(ev.monthMode||'date'):'date';
    $('#ev-ordinal').value=ev&&ev.ordinal!=null?String(ev.ordinal):String(Math.min(5,Math.ceil(new Date((sd)+'T00:00:00').getDate()/7)));
    $('#ev-weekday').value=ev&&ev.weekday!=null?String(ev.weekday):String(new Date((sd)+'T00:00:00').getDay());
    $('#ev-exholiday').checked=ev?!!ev.excludeHolidays:false;
    $('#ev-startdate').value=sd;
    $('#ev-endmode').value=ev?(ev.endMode||'never'):'never';
    $('#ev-enddate').value=ev&&ev.endDate?ev.endDate:'';
    $('#ev-count').value=ev&&ev.count?ev.count:10;
    evColor=ev?(ev.color||'#0d9488'):'#0d9488';
    const cw=$('#evColors'); cw.innerHTML='';
    PROJECT_COLORS.forEach(c=>{ const b=el(`<button type="button" style="background:${c};width:26px;height:26px;border-radius:50%;border:2px solid transparent"></button>`);
      b.onclick=()=>{evColor=c;document.querySelectorAll('#evColors button').forEach(x=>x.style.borderColor='transparent');b.style.borderColor=getComputedStyle(document.body).color;};
      if(c===evColor) b.style.borderColor=getComputedStyle(document.body).color;
      cw.appendChild(b); });
    updateEventModalVisibility();
    $('#eventOverlay').classList.add('show'); setTimeout(()=>$('#ev-title').focus(),50);
  }
  function saveEvent(){
    const title=$('#ev-title').value.trim(); if(!title){ $('#ev-title').focus(); return; }
    const freq=$('#ev-freq').value;
    if(freq==='once'){
      const allDay=$('#ev-allday').checked;
      const startDate=$('#ev-startdate').value||planDate;
      let endDate=$('#ev-onceend').value||startDate;
      if(endDate<startDate) endDate=startDate;
      let start=null,dur=null;
      if(!allDay){ start=hhmmToMin($('#ev-start').value); if(start==null){ alert('시작 시각을 입력하세요.'); return; } dur=Math.max(10,+($('#ev-dur').value)||60); }
      const wantExport=!!$('#ev-gcal-export')?.checked;
      const data={title,freq:'once',allDay,startDate,endDate,start,duration:dur,color:evColor,font:normalizeItemFont($('#ev-font')?.value),
        googleExport:wantExport,
        days:[],interval:1,monthMode:undefined,ordinal:undefined,weekday:undefined,endMode:'never',count:null,excludeHolidays:false};
      if(!state.events) state.events=[];
      let savedId=null, unexportedSync=null;
      if(editingEventId){
        const ex=state.events.find(x=>x.id===editingEventId);
        if(ex){
          if(ex.googleSync?.eventId && !wantExport){ unexportedSync={...ex.googleSync}; ex.googleSync=null; }
          Object.assign(ex,data); ex.updatedAt=Date.now(); savedId=ex.id;
        }
      }else{
        savedId=uid();
        state.events.push({id:savedId,...data,googleSync:null,updatedAt:Date.now()});
      }
      save(); $('#eventOverlay').classList.remove('show'); render();
      if(unexportedSync){
        const ex=state.events.find(x=>x.id===savedId);
        if(ex) openGoogleUnexportModal(ex,unexportedSync);
      }else if(wantExport && savedId){
        pushEventToGoogle(savedId,{force:false});
      }
      return;
    }
    const interval=Math.max(1,+$('#ev-interval').value||1);
    const days=[...document.querySelectorAll('#evDays button.sel')].map(b=>+b.dataset.d);
    if(freq==='weekly'&&!days.length){ alert('요일을 하나 이상 선택하세요.'); return; }
    const start=hhmmToMin($('#ev-start').value); if(start==null){ alert('시작 시각을 입력하세요.'); return; }
    const dur=Math.max(10,+($('#ev-dur').value)||60);
    const startDate=$('#ev-startdate').value||planDate;
    const endMode=$('#ev-endmode').value;
    const endDate=endMode==='date'?($('#ev-enddate').value||null):null;
    const count=endMode==='count'?Math.max(1,+$('#ev-count').value||1):null;
    if(endMode==='date'&&!endDate){ alert('종료일을 입력하세요.'); return; }
    const monthMode=$('#ev-monthmode').value;
    const data={title,start,duration:dur,freq,interval,allDay:false,days:freq==='weekly'?days:[],
      monthMode:freq==='monthly'?monthMode:undefined,
      ordinal:(freq==='monthly'&&monthMode==='weekday')?+$('#ev-ordinal').value:undefined,
      weekday:(freq==='monthly'&&monthMode==='weekday')?+$('#ev-weekday').value:undefined,
      startDate,endMode,endDate,count,excludeHolidays:$('#ev-exholiday').checked,color:evColor,font:normalizeItemFont($('#ev-font')?.value),
      googleExport:false,googleSync:null};
    if(!state.events) state.events=[];
    if(editingEventId){ const ev=state.events.find(x=>x.id===editingEventId); if(ev){ Object.assign(ev,data); ev.updatedAt=Date.now(); } }
    else state.events.push({id:uid(),...data,updatedAt:Date.now()});
    save(); $('#eventOverlay').classList.remove('show'); render();
  }

  // ---------- Sidebar counts/nav ----------
  function renderSidebarCounts(){
    const set=(id,n)=>{ const e=$(id); if(e) e.textContent=n||''; };
    set('#c-today', countFor(VIEWS.today.filter));
    // GTD 보드: 처리 대기(inbox+다음행동+대기+언젠가) 합계
    set('#c-gtd', countFor(t=>!isDone(t)&&['inbox','next','waiting','someday'].includes(t.status)));
    set('#c-pomo', todaySessions().length);
    set('#c-memo', (state.memos||[]).filter(m=>!m.trashedAt).length);
  }
  function todaySessions(){ return (state.sessions||[]).filter(s=>s.date===todayStr()); }
  function sessionsForTask(id){ return (state.sessions||[]).filter(s=>s.taskId===id).length; }
  function renderProjectNav(){
    const nav=$('#projectNav'); nav.innerHTML='';
    state.projects.forEach(p=>{
      const open=countFor(t=>t.projectId===p.id&&!isDone(t));
      const b=el(`<button class="nav"><span class="proj-color" style="background:${p.color}"></span> ${esc(p.name)} <span class="count">${open||''}</span></button>`);
      b.classList.toggle('active',currentFilter&&currentFilter.type==='project'&&currentFilter.value===p.id);
      b.onclick=()=>setView('project',{type:'project',value:p.id});
      makeNavDrop(b,t=>{ t.projectId=p.id; });
      nav.appendChild(b);
    });
  }
  function renderTagNav(){
    const nav=$('#tagNav'); nav.innerHTML='';
    const tags=[...new Set(state.tasks.flatMap(t=>t.tags||[]))].sort();
    const sec=$('#tagSection'); if(sec) sec.style.display=tags.length?'':'none';
    if(!tags.length) return; // 태그 없으면 섹션 숨김
    tags.slice(0,12).forEach(tag=>{
      const b=el(`<button class="nav"><span class="ico"><svg><use href="#i-tag"/></svg></span> ${esc(tag)}</button>`);
      b.classList.toggle('active',currentFilter&&currentFilter.type==='tag'&&currentFilter.value===tag);
      b.onclick=()=>setView('tag',{type:'tag',value:tag});
      makeNavDrop(b,t=>{ if(!t.tags)t.tags=[]; if(!t.tags.includes(tag))t.tags.push(tag); });
      nav.appendChild(b);
    });
  }

  // ---------- Task modal ----------
  // 체크리스트 진행 배지 (예: ☑ 3/7) — 완료 시 초록
  function subProgress(t){
    const s=t&&t.subtasks||[]; if(!s.length) return null;
    const d=s.filter(x=>x.done).length;
    return {done:d, total:s.length, all:d===s.length};
  }
  function subBadgeEl(t){
    const p=subProgress(t); if(!p) return null;
    return el(`<span class="sub-badge ${p.all?'all':''}">☑ ${p.done}/${p.total}</span>`);
  }
  function subBadgeHTML(t){
    const p=subProgress(t); return p?`<span class="sub-badge ${p.all?'all':''}">☑ ${p.done}/${p.total}</span>`:'';
  }
  let editSubtasks=[]; // 모달에서 편집 중인 체크리스트
  function renderChecklistEditor(focusIdx){
    const host=$('#f-checklist'); if(!host) return; host.innerHTML='';
    editSubtasks.forEach((st,i)=>{
      const row=el(`<div class="cl-row">
        <button type="button" class="cl-check ${st.done?'on':''}">${st.done?'✓':''}</button>
        <input class="cl-input" value="${esc(st.title)}" placeholder="세부 항목" />
        <button type="button" class="iconbtn cl-del" title="삭제">✕</button>
      </div>`);
      row.querySelector('.cl-check').onclick=()=>{ st.done=!st.done; renderChecklistEditor(); };
      row.querySelector('.cl-input').addEventListener('input',e=>{ st.title=e.target.value; updateChecklistCount(); });
      row.querySelector('.cl-input').addEventListener('keydown',e=>{ if(isEnterKey(e)){ e.preventDefault(); addSubtask(); } });
      row.querySelector('.cl-del').onclick=()=>{ editSubtasks.splice(i,1); renderChecklistEditor(); };
      host.appendChild(row);
    });
    updateChecklistCount();
    if(focusIdx!=null){ const inputs=host.querySelectorAll('.cl-input'); if(inputs[focusIdx]) inputs[focusIdx].focus(); }
  }
  function addSubtask(){ editSubtasks.push({id:uid(),title:'',done:false}); renderChecklistEditor(editSubtasks.length-1); }
  function updateChecklistCount(){
    const c=$('#f-checklist-count'); if(!c) return;
    const valid=editSubtasks.filter(s=>s.title.trim());
    c.textContent=valid.length?`${valid.filter(s=>s.done).length}/${valid.length}`:'';
  }
  function syncEstChips(){
    const val=+$('#f-estimate')?.value||0;
    document.querySelectorAll('#estChips button').forEach(b=>b.classList.toggle('sel', +b.dataset.est===val));
  }
  function updateTaskMoreSummary(t){
    const sum=$('#taskMoreSummary'); if(!sum) return;
    const bits=[];
    if(t?.notes) bits.push('메모');
    if(t?.subtasks?.length) bits.push(`체크리스트 ${t.subtasks.length}`);
    if(t?.projectId) bits.push('프로젝트');
    if(t?.tags?.length) bits.push('태그');
    if(t?.repeat) bits.push('반복');
    if(t?.weight) bits.push(t.weight==='focus'?'집중':'가벼움');
    if(t?.block) bits.push('타임블록');
    if(normalizeItemFont(t?.font)) bits.push(contentFontSpec(t.font).label);
    sum.textContent=bits.length?'· '+bits.join(' · '):'';
  }
  function openTask(id){
    editingId=id;
    const t=id?state.tasks.find(x=>x.id===id):null;
    $('#taskModalTitle').textContent=id?'할 일 편집':'새 할 일';
    $('#taskDeleteBtn').style.display=id?'':'none';
    $('#f-title').value=t?t.title:'';
    const fontSel=$('#f-font');
    if(fontSel) fontSel.value=(t&&normalizeItemFont(t.font))||'';
    applyItemFont($('#f-title'),t);
    $('#f-notes').value=t?t.notes:'';
    editSubtasks=(t&&Array.isArray(t.subtasks))?t.subtasks.map(s=>({id:s.id||uid(),title:s.title||'',done:!!s.done})):[];
    renderChecklistEditor();
    $('#f-status').value=t?t.status==='done'?(t._prev||'next'):t.status:(currentView==='inbox'?'inbox':'next');
    fillProjectSelect(t?t.projectId:(currentFilter&&currentFilter.type==='project'?currentFilter.value:''));
    $('#f-due').value=t?t.due||'':(currentView==='today'?todayStr():'');
    $('#f-duetime').value=t?t.dueTime||'':'';
    $('#f-repeat').value=t?(t.repeat||''):'';
    $('#f-tags').value=t?(t.tags||[]).join(', '):(currentFilter&&currentFilter.type==='tag'?currentFilter.value:'');
    $('#f-estimate').value=t?(t.estimate||''):'';
    syncEstChips();
    setPrio(t?t.priority:4);
    setWeight(t?(t.weight||null):null);
    $('#f-blockdate').value=t&&t.block?t.block.date:'';
    $('#f-blockstart').value=t&&t.block?minToHHMM(t.block.start):'';
    $('#f-blockdur').value=t&&t.block?t.block.duration:'';
    const more=$('#taskMore');
    if(more){
      const hasDetail=!!(t && (t.notes||(t.subtasks&&t.subtasks.length)||t.projectId||(t.tags&&t.tags.length)||t.weight||t.repeat||t.block||normalizeItemFont(t.font))) || !!currentFilter;
      more.open=hasDetail;
      updateTaskMoreSummary(t);
    }
    $('#taskOverlay').classList.add('show');
    setTimeout(()=>$('#f-title').focus(),50);
  }
  function closeTask(){ $('#taskOverlay').classList.remove('show'); editingId=null; }
  function fillProjectSelect(sel){
    const s=$('#f-project'); s.innerHTML='<option value="">없음</option>';
    state.projects.forEach(p=>{const o=document.createElement('option');o.value=p.id;o.textContent=p.name;if(p.id===sel)o.selected=true;s.appendChild(o);});
    const o=document.createElement('option'); o.value='__new__'; o.textContent='+ 새 프로젝트…'; s.appendChild(o);
    s.dataset.prev = sel||'';
    s.onchange=()=>{ if(s.value==='__new__') addProjectInline(s); else s.dataset.prev=s.value; };
  }
  // 할 일 모달에서 새 프로젝트를 바로 등록(셀렉트의 '+ 새 프로젝트…' 선택 시)
  function addProjectInline(s){
    const nm=((typeof window!=='undefined'&&window.prompt&&window.prompt('새 프로젝트 이름'))||'').trim();
    if(!nm){ s.value=s.dataset.prev||''; return; }
    let p=state.projects.find(x=>x.name.toLowerCase()===nm.toLowerCase());
    if(!p){ p={id:uid(),name:nm,color:PROJECT_COLORS[state.projects.length%PROJECT_COLORS.length],updatedAt:Date.now()}; state.projects.push(p); save(); }
    fillProjectSelect(p.id); // 새 프로젝트 선택 상태로 재구성
  }
  function setPrio(p){ selectedPrio=p; document.querySelectorAll('#prioPick button').forEach(b=>b.classList.toggle('sel',+b.dataset.p===p)); }
  function setWeight(w){ selectedWeight=(w==='light'||w==='focus')?w:null; document.querySelectorAll('#weightPick button').forEach(b=>b.classList.toggle('sel',b.dataset.w===selectedWeight)); }
  function saveTask(){
    const title=$('#f-title').value.trim(); if(!title){ $('#f-title').focus(); return; }
    const tags=$('#f-tags').value.split(',').map(s=>s.trim()).filter(Boolean);
    let block=null;
    const est=(+$('#f-estimate').value||null);
    const bd=$('#f-blockdate').value, bs=$('#f-blockstart').value;
    if(bd&&bs){ block={date:bd,start:hhmmToMin(bs),duration:+($('#f-blockdur').value)||est||60}; }
    const due=$('#f-due').value||null;
    const subtasks=editSubtasks.filter(s=>s.title.trim()).map(s=>({id:s.id,title:s.title.trim(),done:!!s.done}));
    const data={title,notes:$('#f-notes').value.trim(),status:$('#f-status').value,
      projectId:$('#f-project').value,due,dueTime:due?($('#f-duetime').value||null):null,repeat:$('#f-repeat').value||null,tags,priority:selectedPrio,weight:selectedWeight,
      font:normalizeItemFont($('#f-font')?.value),estimate:est,block,subtasks};
    if(editingId){
      const t=state.tasks.find(x=>x.id===editingId);
      const due=t.due,status=t.status;
      // 완료한 할 일의 제목만 바꿔도 완료가 풀리는 것을 막는다.
      if(isDone(t)){
        if(data.status===(t._prev||'next')) data.status='done';
        else t.completedAt=null;
      }
      Object.assign(t,data); clearTodayUndoIfChanged(t,due,status); t.updatedAt=Date.now();
    }
    else { state.tasks.push({id:uid(),...data,createdAt:Date.now(),updatedAt:Date.now(),completedAt:null}); }
    save(); closeTask(); render();
  }

  // ---------- Project modal ---------- (id 전달 시 편집, 없으면 새 프로젝트)
  function openProject(id){
    const p = id ? state.projects.find(x=>x.id===id) : null;
    editingProjectId = p ? p.id : null;
    $('#projHead').textContent = p ? '프로젝트 편집' : '새 프로젝트';
    $('#projSaveBtn').textContent = p ? '저장' : '추가';
    $('#p-name').value = p ? p.name : '';
    projColor = p ? p.color : PROJECT_COLORS[0];
    const wrap=$('#projColors'); wrap.innerHTML='';
    const selColor=getComputedStyle(document.body).color;
    const clearSwatches=()=>document.querySelectorAll('#projColors button').forEach(x=>x.style.borderColor='transparent');
    PROJECT_COLORS.forEach(c=>{const b=el(`<button type="button" style="background:${c};flex:0 0 28px;height:28px;border-radius:50%;border:2px solid transparent"></button>`);
      b.onclick=()=>{projColor=c;clearSwatches();b.style.borderColor=selColor;const ci=$('#p-customColor');if(ci)ci.value=c;};
      if(c===projColor) b.style.borderColor=selColor;
      wrap.appendChild(b);});
    const ci=$('#p-customColor'); if(ci){ ci.value=projColor; ci.oninput=()=>{ projColor=ci.value; clearSwatches(); }; }
    $('#projOverlay').classList.add('show');
    setTimeout(()=>$('#p-name').focus(),50);
  }
  function saveProject(){
    const name=$('#p-name').value.trim(); if(!name) return;
    if(editingProjectId){ const p=state.projects.find(x=>x.id===editingProjectId); if(p){ p.name=name; p.color=projColor; p.updatedAt=Date.now(); } }
    else { state.projects.push({id:uid(),name,color:projColor,updatedAt:Date.now()}); }
    save(); editingProjectId=null; $('#projOverlay').classList.remove('show'); render();
  }
  // 프로젝트 삭제 — 할 일은 지우지 않고 연결만 해제(projectId=''), 동기화 부활 방지용 tombstone 기록.
  function deleteProject(pid){
    const p=state.projects.find(x=>x.id===pid); if(!p) return;
    const linked=state.tasks.filter(t=>t.projectId===pid).length;
    const msg=`'${p.name}' 프로젝트를 삭제할까요?`+(linked?`\n연결된 할 일 ${linked}개는 삭제되지 않고 프로젝트 연결만 해제됩니다.`:'');
    let ok=true; try{ if(typeof confirm==='function') ok=confirm(msg); }catch(e){}
    if(!ok) return;
    state.tasks.forEach(t=>{ if(t.projectId===pid){ t.projectId=''; t.updatedAt=Date.now(); } });
    state.projects=state.projects.filter(x=>x.id!==pid);
    if(!state.deletions)state.deletions={}; state.deletions[pid]=Date.now(); // tombstone(동기화 병합용)
    save(); setView('gtdboard');
  }

  // ---------- 알림 (포그라운드 — 앱이 켜져 있을 때) ----------
  const notified = new Set();   // 이번 세션에 이미 띄운 알림 키 (중복 방지)
  let notifyTimer = null;
  function notifySupported(){ return typeof window!=='undefined' && 'Notification' in window; }
  function notifyEnabled(){ return !!(state.settings&&state.settings.notify) && notifySupported() && Notification.permission==='granted'; }
  function showNotify(title, body, tag){
    if(!notifySupported() || Notification.permission!=='granted') return false;
    const opts={ body, tag, icon:'icons/icon-192.png', badge:'icons/icon-192.png', renotify:true };
    const viaCtor=()=>{ try{ new Notification(title,opts); }catch(_){} };
    try{
      if(navigator.serviceWorker && navigator.serviceWorker.ready){
        let done=false;
        navigator.serviceWorker.ready.then(reg=>{ done=true; return reg.showNotification(title,opts); }).catch(viaCtor);
        setTimeout(()=>{ if(!done) viaCtor(); }, 700); // SW가 늦으면 직접 발송 폴백
      } else { viaCtor(); }
    }catch(_){ viaCtor(); }
    return true;
  }
  async function enableNotifications(){
    if(!notifySupported()){ alert('이 브라우저는 알림을 지원하지 않습니다.'); return false; }
    let perm=Notification.permission;
    if(perm==='default') perm=await Notification.requestPermission();
    if(perm!=='granted'){ alert('브라우저에서 알림이 차단되어 있습니다. 사이트 권한에서 허용해 주세요.'); return false; }
    return true;
  }
  function checkReminders(){
    if(!notifyEnabled()) return;
    const today=todayStr();
    const now=new Date(); const nm=now.getHours()*60+now.getMinutes();
    const lead=(state.settings.notifyLead!=null?state.settings.notifyLead:5);
    // 트리거 시각이 막 지난 것만(2분 창) 발송 → 앱 켤 때 과거 알림 폭주 방지
    const fire=(key,trigger,title,body)=>{ if(notified.has(key)) return; if(nm>=trigger && nm-trigger<2){ notified.add(key); showNotify(title,body,key); } };
    state.tasks.forEach(t=>{
      if(isDone(t)) return;
      if(t.block && t.block.date===today)
        fire('blk:'+t.id+':'+today+':'+t.block.start, t.block.start-lead, '⏰ 곧 시작: '+t.title, `${minToHHMM(t.block.start)} 시작 예정`);
      if(t.due===today && t.dueTime){ const dm=hhmmToMin(t.dueTime); if(dm!=null) fire('due:'+t.id+':'+today+':'+dm, dm-lead, '📌 마감 임박: '+t.title, `${t.dueTime} 마감`); }
    });
    allVisibleEvents().forEach(ev=>{
      if(!ev.allDay && ev.start!=null && eventOccursOn(ev,today))
        fire('ev:'+ev.id+':'+today+':'+ev.start, ev.start-lead, '📅 일정: '+ev.title, `${minToHHMM(ev.start)} 시작`);
    });
  }
  function startReminderLoop(){
    if(notifyTimer){ clearInterval(notifyTimer); notifyTimer=null; }
    if(!notifyEnabled()) return;
    checkReminders();
    notifyTimer=setInterval(checkReminders, 30000);
  }

  // ---------- PWA 설치 ----------
  // isStandalone·installInstructions → helpers.js(플랫폼 감지)

  // ---------- 스마트 추천 (지금 이 틈) ----------
  // 설계 원칙: AI는 추천만, 결정은 사람. 자동 배치/삭제 금지.
  // 추천 점수(suggestScore 등)는 logic.js
  let suggestMin = 15;
  let suggestTouched = false;
  const GAP_OPTS = [5,10,15,30,60];
  let energyMode = null;     // 사용자가 고른 에너지 모드(비영속) 'light'|'focus'|null
  let energyTouched = false; // 사용자가 직접 골랐는가(시간대 기본 표시와 구분)
  function renderSuggest(){
    $('#viewTitle').textContent='지금 이 틈';
    $('#viewSub').textContent='지금 가진 시간으로 할 수 있는 가장 좋은 일';
    document.querySelectorAll('.nav').forEach(n=>n.classList.toggle('active',n.dataset.view==='suggest'));
    content.innerHTML='';
    const today=todayStr(), now=new Date(), nowMin=now.getHours()*60+now.getMinutes();
    const todayEvs=allVisibleEvents().filter(ev=>eventOccursOn(ev,today));
    const gap=detectCurrentGap(today, nowMin, todayEvs, state.tasks);
    if(!suggestTouched && gap.state==='gap' && gap.minutes>=5){
      suggestMin=Math.min(120, gap.minutes);
    }
    const gapNotice = gap.state==='gap'
      ? (gap.minutes>=5
          ? `다음 일정 ‘${esc(gap.nextTitle)}’(${minToHHMM(gap.nextStart)})까지 <b>${gap.minutes}분 틈</b>이 있어요`
          : `곧 ‘${esc(gap.nextTitle)}’(${minToHHMM(gap.nextStart)}) 시작이에요`)
      : (gap.state==='busy'
          ? `지금 ‘${esc(gap.currentTitle)}’ 진행 중 (${minToHHMM(gap.until)}까지, ${gap.remaining}분 남음)`
          : '');
    const wrap=el(`<div class="suggest">
      <div class="gap-pick">
        ${gapNotice?`<div class="gap-banner" id="gapBanner">${cic('clock')} <span>${gapNotice}</span></div>`:''}
        <div class="q">${svgIco('clock')} 지금 몇 분의 틈이 있나요?</div>
        <div class="gap-chips" id="gapChips"></div>
      </div>
      <div class="suggest-lead">가용 시간·우선순위·소요·마감을 고려한 추천입니다. 결정은 직접 하세요.</div>
      <div id="sgList" style="display:flex;flex-direction:column;gap:10px"></div>
    </div>`);
    content.appendChild(wrap);
    const chips=wrap.querySelector('#gapChips');
    const detectedMin = (gap.state==='gap' && gap.minutes>=5 && gap.minutes<=120 && !GAP_OPTS.includes(gap.minutes)) ? gap.minutes : null;
    if(detectedMin){
      const b=el(`<button class="detected ${detectedMin===suggestMin?'sel':''}" data-gap="${detectedMin}">지금 틈 ${detectedMin}분</button>`);
      b.onclick=()=>{ suggestTouched=true; suggestMin=detectedMin; renderSuggest(); };
      chips.appendChild(b);
    }
    GAP_OPTS.forEach(m=>{ const b=el(`<button class="${m===suggestMin?'sel':''}">${m}분</button>`); b.onclick=()=>{suggestTouched=true;suggestMin=m;renderSuggest();}; chips.appendChild(b); });
    const custom=el(`<input type="number" min="5" step="5" placeholder="직접" value="${(GAP_OPTS.includes(suggestMin)||suggestMin===detectedMin)?'':suggestMin}">`);
    custom.onchange=()=>{ const v=+custom.value; if(v>0){ suggestTouched=true; suggestMin=v; renderSuggest(); } };
    chips.appendChild(custom);

    // 에너지/집중도 토글(비영속). cold-start 게이트: weight 설정 task가 임계 미만이면 #energyChips 비노출.
    const eligPool=state.tasks.filter(t=>!isDone(t)&&t.status==='next');
    const weighted=eligPool.filter(t=>t.weight==='light'||t.weight==='focus');
    const energyAvail = weighted.length>=2 || (eligPool.length>0 && weighted.length>=1 && weighted.length/eligPool.length>=0.3);
    const nowHour=new Date().getHours();
    const timeMode=profileMode(nowHour, state.settings.focusOrder); // 개인 프로파일 우선, 미설정/무효 시 시간대 휴리스틱
    const effMode = energyAvail ? (energyTouched?energyMode:timeMode) : null;
    if(energyAvail){
      const ep=el(`<div class="energy-pick" id="energyPick">
        <div class="q">${svgIco('pomo')} 지금 컨디션은? <span class="energy-hint" id="energyHint"></span></div>
        <div class="energy-chips" id="energyChips"></div>
      </div>`);
      wrap.querySelector('.gap-pick').after(ep);
      const ec=ep.querySelector('#energyChips');
      [['light','가벼운 일'],['focus','집중할 일']].forEach(([w,label])=>{
        const b=el(`<button class="${effMode===w?'sel':''}" data-w="${w}">${label}</button>`);
        b.onclick=()=>{ energyTouched=true; energyMode=(effMode===w?null:w); renderSuggest(); };
        ec.appendChild(b);
      });
      if(!energyTouched && timeMode){ // 출처 정확: 이 시각의 기본이 프로파일에서 왔는가
        const fromProfile = focusLevel(nowHour, state.settings.focusOrder)!=null;
        ep.querySelector('#energyHint').textContent = fromProfile ? '내 집중 순서 반영' : '이 시간대 추천';
      }
    }

    const cands=state.tasks.filter(t=>!isDone(t)&&t.status==='next'&&(!t.estimate||t.estimate<=suggestMin))
      .map(t=>({t,...suggestScore(t,suggestMin,{energyMode:effMode})}))
      .sort((a,b)=> b.score-a.score || (a.t.createdAt-b.t.createdAt))
      .slice(0,6);
    const list=wrap.querySelector('#sgList');
    if(!cands.length){
      list.appendChild(el(`<div class="empty"><div class="big"><svg><use href="#i-suggest"/></svg></div>이 틈에 딱 맞는 일이 없어요.<br>큰 일을 더 잘게 나누거나, 소요 시간을 입력해 보세요.</div>`));
      return;
    }
    cands.forEach(({t,reason},i)=>{
      const alreadyToday = t.due===today;
      const card=el(`<div class="sg-card ${i===0?'top':''}"${fontAttr(t)}>
        <span class="sg-rank">${i===0?'★':i+1}</span>
        <div class="sg-body"><div class="sg-title">${esc(t.title)}</div><div class="sg-meta"></div></div>
        <div class="sg-actions">
          <button class="btn sm primary" data-a="focus">${svgIco('pomo')} 집중</button>
          ${alreadyToday?'':`<button class="btn sm" data-a="today">오늘</button>`}
          <button class="btn sm" data-a="done">✓</button>
        </div>
      </div>`);
      const meta=card.querySelector('.sg-meta');
      meta.appendChild(el(`<span class="chip why">${cic('suggest')} ${reason}</span>`));
      if(t.estimate) meta.appendChild(el(`<span class="chip">${cic('clock')} ${t.estimate}분</span>`));
      else meta.appendChild(el(`<span class="chip" style="color:var(--muted)">${cic('clock')} 소요 미정</span>`));
      if(t.priority<=3) meta.appendChild(el(`<span class="chip" style="color:var(--p${t.priority})">P${t.priority}</span>`));
      if(t.due) meta.appendChild(el(`<span class="chip ${dueCls(t.due)}">${cic('cal')} ${fmtDue(t.due)}</span>`));
      if(t.projectId){ const p=state.projects.find(x=>x.id===t.projectId); if(p) meta.appendChild(el(`<span class="chip">${esc(p.name)}</span>`)); }
      card.querySelector('[data-a="focus"]').onclick=()=>{
        const fitMin = (t.estimate && t.estimate<state.settings.focus) ? t.estimate : (suggestMin<state.settings.focus ? suggestMin : null);
        startPomoForTask(t.id, fitMin);
      };
      card.querySelector('[data-a="today"]')?.addEventListener('click',()=>{ moveTaskToday(t); t.updatedAt=Date.now(); save(); renderSuggest(); }); // '오늘로 보내기' 통일 규칙(due=오늘+next 승격, GTD 보드에서 취소 가능)
      card.querySelector('[data-a="done"]').onclick=()=>{ toggleDone(t.id); renderSuggest(); };
      card.querySelector('.sg-title').onclick=()=>openTask(t.id);
      list.appendChild(card);
    });
  }

  // ---------- 일일 리뷰 ----------
  let reviewDate = todayStr();
  function dateOfTs(ts){ return todayStr(new Date(ts)); }
  function renderReview(){
    $('#viewTitle').textContent='일일 리뷰';
    $('#viewSub').textContent='오늘을 돌아보고 내일을 준비하세요';
    document.querySelectorAll('.nav').forEach(n=>n.classList.toggle('active',n.dataset.view==='review'));
    content.innerHTML='';
    const d=new Date(reviewDate+'T00:00:00');
    const completed=state.tasks.filter(t=>isDone(t)&&t.completedAt&&dateOfTs(t.completedAt)===reviewDate);
    const daySessions=(state.sessions||[]).filter(s=>s.date===reviewDate);
    const focusMin=daySessions.reduce((a,b)=>a+(b.duration||0),0);
    const leftover=sortTasks(state.tasks.filter(t=>!isDone(t)&&((t.due&&t.due<=reviewDate)||(t.block&&t.block.date===reviewDate))));
    const nd=addDaysDS(reviewDate,1);
    const isToday=reviewDate===todayStr();
    const headline = completed.length
      ? (isToday ? `오늘 ${completed.length}개를 해냈어요` : `${d.getMonth()+1}월 ${d.getDate()}일에 ${completed.length}개를 해냈어요`)
      : '아직 완료한 일이 없어요. 작은 한 걸음부터.';
    const wrap=el(`<div class="review">
      <div class="rv-head">
        <button class="btn sm" id="rvPrev">‹</button>
        <strong style="flex:1;text-align:center">${d.getFullYear()}.${pad(d.getMonth()+1)}.${pad(d.getDate())} (${'일월화수목금토'[d.getDay()]})</strong>
        <button class="btn sm" id="rvNext">›</button>
        <button class="btn sm" id="rvToday">오늘</button>
      </div>
      <div class="rv-headline"><div class="big">${headline}</div><div class="sub">작은 틈이 모여 의미 있는 진전이 됩니다.</div></div>
      <div class="rv-stats">
        <div class="rv-stat"><div class="n green">${completed.length}</div><div class="l">완료한 일</div></div>
        <div class="rv-stat"><div class="n blue">${focusMin}</div><div class="l">집중 시간(분)</div></div>
        <div class="rv-stat"><div class="n">${daySessions.length}</div><div class="l">뽀모도로</div></div>
      </div>
      <div class="rv-sec" id="rvDone"></div>
      <div class="rv-sec" id="rvLeft"></div>
      <div class="rv-sec" id="rvTomorrow"></div>
    </div>`);
    content.appendChild(wrap);
    wrap.querySelector('#rvPrev').onclick=()=>{ reviewDate=addDaysDS(reviewDate,-1); renderReview(); };
    wrap.querySelector('#rvNext').onclick=()=>{ reviewDate=addDaysDS(reviewDate,1); renderReview(); };
    wrap.querySelector('#rvToday').onclick=()=>{ reviewDate=todayStr(); renderReview(); };

    const doneSec=wrap.querySelector('#rvDone');
    doneSec.appendChild(el(`<h3>${svgIco('done')} 완료한 일</h3>`));
    if(!completed.length) doneSec.appendChild(el(`<div class="note">이 날 완료한 일이 없습니다.</div>`));
    completed.forEach(t=>doneSec.appendChild(el(`<div class="rv-item"${fontAttr(t)}><span class="done-dot">✓</span> <span class="rv-item-title">${esc(t.title)}</span></div>`)));

    const leftSec=wrap.querySelector('#rvLeft');
    const leftHead=el(`<h3 style="display:flex;justify-content:space-between;align-items:center"><span style="display:inline-flex;align-items:center;gap:6px">${svgIco('review')} 남은 일</span><span class="h3-act"></span></h3>`);
    leftSec.appendChild(leftHead);
    if(!leftover.length){ leftSec.appendChild(el(`<div class="note">남은 일이 없습니다. 깔끔하네요!</div>`)); }
    else {
      const rollover=(list,msg)=>{
        const prev=list.map(t=>({id:t.id,due:t.due,block:t.block?{...t.block}:null}));
        list.forEach(t=>{
          t.due=nd;
          if(t.block && t.block.date<=reviewDate) t.block=null; // 어제 미완료 블록이 달력에 남지 않게 정리
          t.updatedAt=Date.now();
        });
        save(); renderReview();
        toast(msg,()=>{
          prev.forEach(({id,due,block})=>{ const cur=state.tasks.find(x=>x.id===id); if(cur){ cur.due=due; cur.block=block; cur.updatedAt=Date.now(); } });
          save(); render();
        });
      };
      const btn=el(`<button class="btn sm">전부 내일로 이월</button>`);
      btn.onclick=()=>rollover(leftover,`${leftover.length}개를 다음 날로 옮겼습니다.`);
      leftHead.querySelector('.h3-act').appendChild(btn);
      leftover.forEach(t=>{
        const pc=t.priority<=3?`p${t.priority}`:'';
        const row=el(`<div class="rv-item"${fontAttr(t)}><button class="rv-check ${pc}" title="완료 표시" aria-label="완료 표시"></button><span class="rv-title">${esc(t.title)} ${isOverdue(t.due)?'<span class="pt-badge">밀림</span>':''}</span><button class="btn sm" data-a="tomorrow">내일로</button></div>`);
        row.querySelector('.rv-check').onclick=()=>toggleDone(t.id);
        row.querySelector('.rv-title').onclick=()=>openTask(t.id);
        row.querySelector('[data-a="tomorrow"]').onclick=()=>rollover([t],'다음 날로 옮겼습니다.');
        leftSec.appendChild(row);
      });
    }
    // 내일 준비: 예정 일정·할 일 요약 + 내일 TOP 3 바로 지정
    const tmSec=wrap.querySelector('#rvTomorrow');
    const ndObj=parseDS(nd);
    const tmEvs=allVisibleEvents().filter(ev=>eventOccursOn(ev,nd));
    const tmTasks=state.tasks.filter(t=>!isDone(t)&&(t.due===nd||(t.block&&t.block.date===nd)));
    const tmHead=el(`<h3 style="display:flex;justify-content:space-between;align-items:center">
      <span>${svgIco('target')} 다음 날 준비 (${ndObj.getMonth()+1}.${ndObj.getDate()} ${DOW[ndObj.getDay()]})</span>
      <span style="display:flex;gap:6px"><button class="btn sm" id="rvGoPlan">타임박스</button><button class="btn sm" id="rvGoDiary">다이어리</button></span>
    </h3>`);
    tmHead.querySelector('#rvGoPlan').onclick=()=>{ planDate=nd; setPlanView('day'); setView('plan'); };
    tmHead.querySelector('#rvGoDiary').onclick=()=>goDiary(nd,'day');
    tmSec.appendChild(tmHead);
    tmSec.appendChild(el(`<div class="note" style="margin-bottom:8px">예정 일정 ${tmEvs.length}건 · 예정 할 일 ${tmTasks.length}개</div>`));
    const tmTop3=getTop3(nd);
    for(let i=0;i<3;i++){
      const tid=tmTop3[i], tt=tid?state.tasks.find(x=>x.id===tid):null;
      const slot=el(`<div class="top3-slot ${tt?'filled':'empty-pick'}"${tt?fontAttr(tt):''}><span class="top3-num">${i+1}</span><span class="t3-title">${tt?esc(tt.title):'다음 날 TOP '+(i+1)+' 선택'}</span>${tt?'<button class="iconbtn" title="비우기">✕</button>':''}</div>`);
      if(tt){
        slot.querySelector('button').onclick=e=>{ e.stopPropagation(); clearTop3Slot(i,nd); };
        slot.querySelector('.t3-title').onclick=()=>openTask(tt.id);
      } else {
        slot.onclick=e=>{ e.stopPropagation(); openTop3Picker(i,nd,slot); };
      }
      tmSec.appendChild(slot);
    }
  }

  // ---------- 주간 리뷰 (GTD weekly review) ----------
  let weekReviewStart = startOfWeekDS(todayStr());
  function renderWeekReview(){
    $('#viewTitle').textContent='주간 리뷰';
    $('#viewSub').textContent='한 주를 돌아보고 다음 주를 준비하세요';
    document.querySelectorAll('.nav').forEach(n=>n.classList.toggle('active',n.dataset.view==='weekreview'));
    content.innerHTML='';
    const ws=weekReviewStart, we=addDaysDS(ws,6);
    const days=[]; for(let i=0;i<7;i++) days.push(addDaysDS(ws,i));
    const inWeek=ds=>ds>=ws&&ds<=we;
    const completed=state.tasks.filter(t=>isDone(t)&&t.completedAt&&inWeek(dateOfTs(t.completedAt)));
    const weekSessions=(state.sessions||[]).filter(s=>inWeek(s.date));
    const focusMin=weekSessions.reduce((a,b)=>a+(b.duration||0),0);
    const activeDays=new Set(completed.map(t=>dateOfTs(t.completedAt)).concat(weekSessions.map(s=>s.date))).size;
    const leftover=sortTasks(state.tasks.filter(t=>!isDone(t)&&t.due&&t.due<=we));
    // 요일별 완료 수
    const perDay=days.map(ds=>completed.filter(t=>dateOfTs(t.completedAt)===ds).length);
    const maxDay=Math.max(1,...perDay);
    // 프로젝트별 완료
    const byProj={}; completed.forEach(t=>{ const k=t.projectId||''; byProj[k]=(byProj[k]||0)+1; });
    const projRows=Object.entries(byProj).sort((a,b)=>b[1]-a[1]);
    const sd=parseDS(ws), ed=parseDS(we);
    const rangeLabel=`${sd.getMonth()+1}.${sd.getDate()} – ${ed.getMonth()+1}.${ed.getDate()}`;
    const headline=completed.length?`이번 주 ${completed.length}개를 해냈어요`:'이번 주 기록이 아직 없어요. 작은 한 걸음부터.';
    if(!state.weekNotes) state.weekNotes={};
    const note=state.weekNotes[ws]||'';
    const wrap=el(`<div class="review">
      <div class="rv-head">
        <button class="btn sm" id="wrPrev">‹</button>
        <strong style="flex:1;text-align:center">${rangeLabel} 주간</strong>
        <button class="btn sm" id="wrNext">›</button>
        <button class="btn sm" id="wrThis">이번 주</button>
        <button class="btn sm" id="wrDiary">다이어리</button>
      </div>
      <div class="rv-headline"><div class="big">${headline}</div><div class="sub">작은 틈이 모여 의미 있는 진전이 됩니다.</div></div>
      <div class="rv-stats">
        <div class="rv-stat"><div class="n green">${completed.length}</div><div class="l">완료한 일</div></div>
        <div class="rv-stat"><div class="n blue">${focusMin}</div><div class="l">집중 시간(분)</div></div>
        <div class="rv-stat"><div class="n">${weekSessions.length}</div><div class="l">뽀모도로</div></div>
        <div class="rv-stat"><div class="n">${activeDays}</div><div class="l">활동한 날</div></div>
      </div>
      <div class="rv-sec"><h3>${svgIco('week')} 요일별 완료</h3><div class="wr-bars"></div></div>
      <div class="rv-sec" id="wrProj"></div>
      <div class="rv-sec" id="wrLeft"></div>
      <div class="rv-sec" id="wrGtd"></div>
      <div class="rv-sec" id="wrNoteSec"><h3>${svgIco('note')} 이번 주 회고</h3><textarea id="wrNote" rows="3" placeholder="무엇이 잘 됐고, 다음 주엔 무엇을 바꿔볼까요?">${esc(note)}</textarea></div>
    </div>`);
    content.appendChild(wrap);
    wrap.querySelector('#wrDiary').onclick=()=>goDiary(ws,'week');
    wrap.querySelector('#wrPrev').onclick=()=>{ weekReviewStart=addDaysDS(weekReviewStart,-7); renderWeekReview(); };
    wrap.querySelector('#wrNext').onclick=()=>{ weekReviewStart=addDaysDS(weekReviewStart,7); renderWeekReview(); };
    wrap.querySelector('#wrThis').onclick=()=>{ weekReviewStart=startOfWeekDS(todayStr()); renderWeekReview(); };
    // 요일별 막대
    const bars=wrap.querySelector('.wr-bars');
    days.forEach((ds,i)=>{ const dd=parseDS(ds); const h=Math.round(perDay[i]/maxDay*100);
      const col=el(`<div class="wr-bar ${ds===todayStr()?'today':''}"><div class="wr-bar-fill" style="height:${perDay[i]?Math.max(8,h):0}%"></div><div class="wr-bar-n">${perDay[i]||''}</div><div class="wr-bar-d">${DOW[dd.getDay()]}</div></div>`);
      bars.appendChild(col);
    });
    // 프로젝트별
    const projSec=wrap.querySelector('#wrProj');
    projSec.appendChild(el(`<h3>${svgIco('folder')} 프로젝트별 진행</h3>`));
    if(!projRows.length) projSec.appendChild(el(`<div class="note">완료한 일이 없습니다.</div>`));
    projRows.forEach(([pid,cnt])=>{
      const p=pid?state.projects.find(x=>x.id===pid):null;
      const name=p?p.name:'프로젝트 없음'; const color=p?p.color:'var(--muted)';
      projSec.appendChild(el(`<div class="rv-item"><span class="proj-color" style="background:${color}"></span><span style="flex:1">${esc(name)}</span><b>${cnt}</b></div>`));
    });
    // 이월
    const leftSec=wrap.querySelector('#wrLeft');
    const leftHead=el(`<h3 style="display:flex;justify-content:space-between;align-items:center"><span style="display:inline-flex;align-items:center;gap:6px">${svgIco('review')} 남은 일</span><span class="h3-act"></span></h3>`);
    leftSec.appendChild(leftHead);
    if(!leftover.length){ leftSec.appendChild(el(`<div class="note">남은 일이 없습니다. 깔끔하네요!</div>`)); }
    else {
      const nextMon=addDaysDS(ws,8);
      const rolloverWeek=(list,msg)=>{
        const prev=list.map(t=>({id:t.id,due:t.due}));
        list.forEach(t=>{ t.due=nextMon; t.updatedAt=Date.now(); });
        save(); renderWeekReview();
        toast(msg,()=>{
          prev.forEach(({id,due})=>{ const cur=state.tasks.find(x=>x.id===id); if(cur){ cur.due=due; cur.updatedAt=Date.now(); } });
          save(); render();
        });
      };
      const btn=el(`<button class="btn sm">전부 다음 주로 이월</button>`);
      btn.onclick=()=>rolloverWeek(leftover,`${leftover.length}개를 다음 주로 옮겼습니다.`);
      leftHead.querySelector('.h3-act').appendChild(btn);
      leftover.forEach(t=>{
        const row=el(`<div class="rv-item"${fontAttr(t)}><span class="rv-item-title" style="flex:1">${esc(t.title)} ${isOverdue(t.due)?'<span class="pt-badge">밀림</span>':''}</span><button class="btn sm" data-a="next">다음 주로</button></div>`);
        row.querySelector('[data-a="next"]').onclick=()=>rolloverWeek([t],'다음 주로 옮겼습니다.');
        leftSec.appendChild(row);
      });
    }
    // GTD 주간 점검 요약 + 주간 다이어리 메모 연결
    const gtdSec=wrap.querySelector('#wrGtd');
    const inboxCnt=state.tasks.filter(t=>!isDone(t)&&t.status==='inbox').length;
    const waitCnt=state.tasks.filter(t=>!isDone(t)&&t.status==='waiting').length;
    const someCnt=state.tasks.filter(t=>!isDone(t)&&t.status==='someday').length;
    gtdSec.appendChild(el(`<h3 style="display:flex;justify-content:space-between;align-items:center"><span>${svgIco('board')} GTD 점검</span><button class="btn sm" id="wrGoGtd">GTD 보드</button></h3>`));
    gtdSec.querySelector('#wrGoGtd').onclick=()=>setView('gtdboard');
    gtdSec.appendChild(el(`<div class="rv-gtd-grid">
      <div class="rv-gtd-item"><b>${inboxCnt}</b><span>미분류 Inbox</span></div>
      <div class="rv-gtd-item"><b>${waitCnt}</b><span>대기 중</span></div>
      <div class="rv-gtd-item"><b>${someCnt}</b><span>언젠가</span></div>
    </div>`));
    const dnItem=(state.diaryNotes||[]).find(n=>n.id==='dn:'+ws && n.text && n.text.trim());
    if(dnItem){
      const noteSec=wrap.querySelector('#wrNoteSec');
      noteSec.insertBefore(el(`<div class="rv-diary-note"><div style="font-size:11.5px;color:var(--muted);margin-bottom:4px">다이어리 주간 메모</div>${esc(dnItem.text.trim())}</div>`), noteSec.querySelector('#wrNote'));
    }
    // 회고 메모 저장 (change 즉시 + input 디바운스)
    const ta=wrap.querySelector('#wrNote');
    let wrTimer=null;
    const saveWr=()=>{ const v=ta.value.trim(); if(v) state.weekNotes[ws]=v; else delete state.weekNotes[ws]; save(); };
    ta.addEventListener('change',()=>{ clearTimeout(wrTimer); saveWr(); });
    ta.addEventListener('input',()=>{ clearTimeout(wrTimer); wrTimer=setTimeout(saveWr,300); });
  }

  // ---------- 사용 가이드 ----------
  function renderGuide(){
    $('#viewTitle').textContent='사용 가이드';
    $('#viewSub').textContent='틈을 의미 있는 진전으로 바꾸는 법';
    document.querySelectorAll('.nav').forEach(n=>n.classList.toggle('active',n.dataset.view==='guide'));
    content.innerHTML='';
    localStorage.setItem('flowdo.guideSeen','1');
    const steps=[
      {n:'1', t:'담기 (Capture)', d:'떠오르는 모든 걸 Inbox로. 머릿속을 비우는 게 먼저예요.', view:'gtdboard', btn:'GTD 보드 열기'},
      {n:'2', t:'분류 (Clarify)', d:'GTD 보드에서 Inbox를 다음 할일·대기중(위임)·언젠가로 끌어 정리. 2분이면 되는 일은 바로 처리.', view:'gtdboard', btn:'GTD 보드 열기'},
      {n:'3', t:'오늘 고르기 (Today)', d:'GTD 보드 카드의 ‘오늘’ 버튼을 누르거나 사이드바 ‘오늘 할 일’로 끌어 지정하세요. 그러면 타임박스 왼쪽 ‘오늘 할 일’에 모여요. ‘오늘’은 GTD 상태가 아니라 마감일 표시예요.', view:'today', btn:'오늘 할 일 열기'},
      {n:'4', t:'소요시간 (Estimate)', d:'빠른 추가에서 ‘15분’·‘30m’처럼 쓰거나 모달의 소요 칩을 눌러 입력해요. 타임블록 길이와 “지금 이 틈” 추천의 연료가 됩니다.', view:null},
      {n:'5', t:'배치 (Timebox)', d:'할 일을 시간표로 끌어다 놓거나, 모바일에서는 빈 시간대와 TOP 3 슬롯을 탭해 바로 배치하세요. — 시간이 작업보다 먼저.', view:'plan', btn:'타임박스 열기'},
      {n:'6', t:'집중 (Focus)', d:'“지금 이 틈”은 다음 일정까지 남은 빈 시간을 자동 감지해 추천합니다. 뽀모도로 시작 시 집중 화면으로 방해 요소를 숨겨요.', view:'suggest', btn:'지금 이 틈 열기'},
      {n:'7', t:'완료 (Complete)', d:'체크해서 진전을 확인. 큰 일은 체크리스트로 나눠 ☑ 진행을 봅니다.', view:null},
      {n:'8', t:'돌아보기 (Reflect)', d:'하루는 일일 리뷰로, 한 주는 주간 리뷰로 닫고 다음을 준비하세요.', view:'weekreview', btn:'주간 리뷰 열기'},
    ];
    const box=el(`<div class="guide">
      <div class="guide-hero">
        <div class="g-tag">시간이 작업보다 먼저</div>
        <h2>“지금 가진 틈으로 무엇을 해낼까?”</h2>
        <p>할 일을 쌓는 앱이 아니라, <b>가진 시간을 가장 잘 쓰도록</b> 돕는 앱이에요. 아래 흐름을 따라가 보세요.</p>
      </div>
      <div class="guide-steps"></div>
      <div class="guide-card"><h3>다이어리</h3>
        <p class="note">월간과 주간에서 날짜를 누르면 일간 시간표가 열립니다. 요일 옆 ＋나 빈 시간대를 눌러 일정과 할 일을 추가하세요.</p>
        <p class="note">월간과 주간 목표에는 기존 할 일을 연결하거나 새로 입력할 수 있습니다. 일간 목표는 타임박스의 TOP 3와 같습니다. 목표에서 빼도 할 일은 남습니다.</p>
        <p class="note">펜으로 양쪽 페이지에 쓰고 두 손가락으로 확대하거나 이동할 수 있습니다. 올가미로 선택한 글씨는 이동·색 변경·복사·붙여넣기·삭제와 두 손가락 확대·회전을 지원하며, 상단 ‹ › 버튼으로 필기 중에도 날짜를 넘길 수 있습니다.</p>
      </div>
      <div class="guide-card">
        <h3>${svgIco('next')} 빠른 추가 문법 · 단축키</h3>
        <p class="note">입력창에서 한 줄로:</p>
        <table class="g-syntax">
          <tr><td><code>15분</code> / <code>30m</code> / <code>1시간</code></td><td>예상 소요시간</td></tr>
          <tr><td><code>!1</code>~<code>!4</code></td><td>우선순위</td></tr>
          <tr><td><code>@태그</code></td><td>태그(컨텍스트) 예) @연구 @집</td></tr>
          <tr><td><code>#이름</code></td><td>프로젝트(기존 프로젝트와 일치 시)</td></tr>
          <tr><td><code>오늘</code>·<code>내일</code>·<code>모레</code>·<code>금요일</code>·<code>7/10</code></td><td>마감일</td></tr>
        </table>
        <p class="note">예) <code>학회 초록 작성 30분 !2 @연구 #논문 투고 내일</code></p>
        <p class="note">단축키: <code>N</code> 새 할 일 · <code>/</code> 또는 <code>Ctrl/⌘+K</code> 통합 검색 · <code>Space</code> 뽀모도로 시작/일시정지 · <code>Esc</code> 닫기</p>
      </div>
      <div class="guide-card">
        <h3>${svgIco('done')} 잘 쓰는 5가지 습관</h3>
        <ol class="g-habits">
          <li>아침 5분 — 오늘 TOP 3를 정하고 큰 일부터 타임블록 배치</li>
          <li>모든 일에 예상 소요시간 입력 (추천·계획의 연료)</li>
          <li>틈이 생기면 “지금 이 틈”부터 열기 — 고민하지 않기</li>
          <li>밀린 일은 일일 리뷰에서 이월·정리</li>
          <li>주 1회 주간 리뷰 — 한 주를 닫고 다음 주를 연다</li>
        </ol>
      </div>
      <p class="note" style="text-align:center">한 번에 다 하려 하지 말고, 작은 틈 → 작은 진전의 누적을 믿어요. 명료함·집중·차분함이 곧 기능입니다.</p>
    </div>`);
    content.appendChild(box);
    const sw=box.querySelector('.guide-steps');
    steps.forEach(s=>{
      const card=el(`<div class="guide-step"><div class="g-num">${s.n}</div><div class="g-body"><div class="g-t">${esc(s.t)}</div><div class="g-d">${esc(s.d)}</div></div></div>`);
      if(s.view){ const b=el(`<button class="btn sm">${esc(s.btn)} →</button>`); b.onclick=()=>setView(s.view); card.querySelector('.g-body').appendChild(b); }
      sw.appendChild(card);
    });
  }

  // 동기화로 생긴 중복 정리: 내용이 완전히 같은 항목을 가장 오래된 하나만 남기고 tombstone(다른 기기에도 전파)
  function dedupeState(){
    if(!state.deletions) state.deletions={};
    const dedupe=(arr,keyFn)=>{
      const firstId={}, removed=[];
      arr.slice().sort((a,b)=>(a.createdAt||0)-(b.createdAt||0)).forEach(x=>{
        const k=keyFn(x); if(firstId[k]!==undefined) removed.push(x); else firstId[k]=x.id;
      });
      const rmSet=new Set(removed.map(x=>x.id));
      return { kept:arr.filter(x=>!rmSet.has(x.id)), removed, firstId };
    };
    const taskKey=x=>['T',x.title||'',x.status,x.notes||'',(x.tags||[]).join(','),x.due||''].join('|');
    const td=dedupe(state.tasks||[],taskKey);
    // 중복 정리 전의 할 일을 목표로 선택해 두었으면 남은 원본으로 연결을 옮긴다.
    if(td.removed.length){
      const remap=new Map(td.removed.map(t=>[t.id,td.firstId[taskKey(t)]]));
      for(const [ds,slots] of Object.entries(state.top3)){
        if(!Array.isArray(slots) || !slots.some(id=>remap.has(id))) continue;
        const ids=slots.map(id=>remap.get(id)||id);
        writeTop3(ds,ids.map((id,i)=>ids.indexOf(id)===i?id:null));
      }
      for(const [group,field] of [['weeklyGoals','week'],['monthlyGoals','month']]){
        const kept=state[group].filter(g=>!remap.has(g.taskId));
        const existing=new Set(kept.map(g=>g.id));
        for(const g of state[group]){
          if(!remap.has(g.taskId)) continue;
          state.deletions[g.id]=Math.max(Date.now(),g.updatedAt||0);
          const goal=diaryGoal(field,g[field],remap.get(g.taskId));
          if(!existing.has(goal.id)){ kept.push(goal); existing.add(goal.id); }
        }
        state[group]=kept;
      }
      (state.diaryAnchors||[]).forEach(l=>{ if(l.targetType==='task'&&remap.has(l.targetId)){ l.targetId=remap.get(l.targetId); l.updatedAt=Date.now(); } });
    }
    const pd=dedupe(state.projects||[], x=>['P',x.name||'',x.color||''].join('|'));
    const md=dedupe(state.memos||[], x=>['M',x.title||'',x.body||'',x.folderId||''].join('|'));
    const fd=dedupe(state.folders||[], x=>['F',x.name||''].join('|'));
    // 일정도 내용 기준(제목+시간+반복 규칙) — 예전 union 병합 버그로 생긴 중복 제거
    const ed=dedupe(state.events||[], x=>['E',x.title||'',x.start!=null?x.start:'',x.duration||'',x.freq||'',(x.days||[]).join(','),x.startDate||'',x.endMode||'',x.endDate||'',x.monthMode||'',x.ordinal!=null?x.ordinal:'',x.weekday!=null?x.weekday:'',x.allDay?1:0].join('|'));
    if(ed.removed.length){
      const evKey=x=>['E',x.title||'',x.start!=null?x.start:'',x.duration||'',x.freq||'',(x.days||[]).join(','),x.startDate||'',x.endMode||'',x.endDate||'',x.monthMode||'',x.ordinal!=null?x.ordinal:'',x.weekday!=null?x.weekday:'',x.allDay?1:0].join('|');
      const evRemap=new Map(ed.removed.map(e=>[e.id,ed.firstId[evKey(e)]]));
      (state.diaryAnchors||[]).forEach(l=>{ if(l.targetType==='event'&&evRemap.has(l.targetId)){ l.targetId=evRemap.get(l.targetId); l.updatedAt=Date.now(); } });
    }
    // 제거된 프로젝트를 가리키던 할 일을 유지된 프로젝트로 재매핑
    const projRemap={}; pd.removed.forEach(r=>{ projRemap[r.id]=pd.firstId[['P',r.name||'',r.color||''].join('|')]; });
    td.kept.forEach(t=>{ if(t.projectId&&projRemap[t.projectId]) t.projectId=projRemap[t.projectId]; });
    const removedAll=[...td.removed,...pd.removed,...md.removed,...fd.removed,...ed.removed];
    removedAll.forEach(x=>{ state.deletions[x.id]=Date.now(); });
    state.tasks=td.kept; state.projects=pd.kept; state.memos=md.kept; state.folders=fd.kept; state.events=ed.kept;
    if(removedAll.length){ save(); render(); }
    return removedAll.length;
  }

  // ---------- 검색 (할 일·일정 + 메모·다이어리/주간 노트 통합) ----------
  function searchMatch(q, parts){ return parts.some(p => (p||'').toLowerCase().includes(q)); }
  function renderSearch(){
    $('#viewTitle').textContent='검색';
    $('#viewSub').textContent='할 일·일정·메모·다이어리 노트를 한 번에 찾기';
    document.querySelectorAll('.nav').forEach(n=>n.classList.toggle('active',n.dataset.view==='search'));
    content.innerHTML='';
    const wrap=el(`<div class="search-view">
      <div class="search-bar">${svgIco('search')}<input id="searchInput" type="search" placeholder="할 일·일정·메모·다이어리 검색…" autocomplete="off" /><button type="button" class="iconbtn" id="searchClear" title="지우기" ${searchQuery?'':'hidden'}>✕</button></div>
      <div class="gap-chips" id="searchScope">
        <button data-s="all" class="sel">전체</button>
        <button data-s="task">할 일·일정</button>
        <button data-s="memo">메모·노트</button>
      </div>
      <div id="searchResults"></div>
    </div>`);
    content.appendChild(wrap);
    const input=wrap.querySelector('#searchInput'), clearBtn=wrap.querySelector('#searchClear');
    input.value=searchQuery;
    let scope='all'; // 검색 범위 — 비영속, 뷰 재진입 시 '전체'로 초기화
    const chipBtns=[...wrap.querySelectorAll('#searchScope button')];
    chipBtns.forEach(b=>b.onclick=()=>{
      scope=b.dataset.s;
      chipBtns.forEach(x=>x.classList.toggle('sel',x===b));
      renderSearchResults(scope);
    });
    input.addEventListener('input',()=>{ searchQuery=input.value; clearBtn.hidden=!searchQuery; renderSearchResults(scope); });
    clearBtn.onclick=()=>{ searchQuery=''; input.value=''; clearBtn.hidden=true; renderSearchResults(scope); input.focus(); };
    renderSearchResults(scope);
    setTimeout(()=>input.focus(),50);
  }
  function renderSearchResults(scope='all'){
    const host=$('#searchResults'); if(!host) return; host.innerHTML='';
    const q=searchQuery.trim().toLowerCase();
    if(!q){ host.appendChild(el(`<div class="empty"><div class="big">${svgIco('search')}</div>할 일, 일정, 메모와 다이어리 노트를 한 번에 찾습니다.</div>`)); return; }
    const projById=new Map((state.projects||[]).map(p=>[p.id,p.name||'']));
    const taskHits=scope==='memo'?[]:sortTasks(state.tasks.filter(t=>searchMatch(q,[t.title,t.notes,(t.tags||[]).join(' '),(t.subtasks||[]).map(s=>s.title).join(' '),projById.get(t.projectId)||''])));
    const eventHits=scope==='memo'?[]:allVisibleEvents().filter(ev=>searchMatch(q,[ev.title,ev.calendarName||'',describeEvent(ev)]));
    const memoHits=scope==='task'?[]:(state.memos||[]).filter(m=>!m.trashedAt&&searchMatch(q,[m.title,m.body||'']));
    const diaryHits=scope==='task'?[]:(state.diaryNotes||[]).filter(n=>n.text&&searchMatch(q,[n.text]));
    const weekHits=scope==='task'?[]:Object.entries(state.weekNotes||{}).filter(([,txt])=>txt&&searchMatch(q,[txt]));
    if(!taskHits.length&&!eventHits.length&&!memoHits.length&&!diaryHits.length&&!weekHits.length){
      host.appendChild(el(`<div class="empty">'${esc(searchQuery.trim())}'에 대한 결과가 없습니다.</div>`)); return;
    }
    if(taskHits.length){
      host.appendChild(el(`<div class="search-group">할 일 <span>${taskHits.length}</span></div>`));
      const list=el(`<div class="tasklist"></div>`); taskHits.forEach(t=>list.appendChild(taskRow(t))); host.appendChild(list);
    }
    if(eventHits.length){
      host.appendChild(el(`<div class="search-group">일정 <span>${eventHits.length}</span></div>`));
      eventHits.forEach(ev=>{
        const ro=isReadOnlyExternalEvent(ev);
        const r=el(`<div class="search-memo"${fontAttr(ev)}><div class="sm-title sm-ev-title">${svgIco('cal')} ${ro?`<span class="gcal-badge">${esc(ev.calendarName||'Google')}</span>`:''}${esc(ev.title)}</div><div class="sm-snip">${esc(describeEvent(ev))}</div></div>`);
        r.onclick=()=>openEventOrInfo(ev);
        host.appendChild(r);
      });
    }
    if(memoHits.length){
      host.appendChild(el(`<div class="search-group">메모 <span>${memoHits.length}</span></div>`));
      memoHits.forEach(m=>{
        const snip=(m.body||'').trim().slice(0,90);
        const r=el(`<div class="search-memo"><div class="sm-title">${svgIco('note')} ${esc(memoDisplayTitle(m))}</div>${snip?`<div class="sm-snip">${esc(snip)}</div>`:''}</div>`);
        r.onclick=()=>{ editingMemoId=m.id; setView('memo'); };
        host.appendChild(r);
      });
    }
    if(diaryHits.length){
      host.appendChild(el(`<div class="search-group">다이어리 메모 <span>${diaryHits.length}</span></div>`));
      diaryHits.forEach(n=>{
        const pk=(n.id||'').replace(/^dn:/,'');
        const mode=pk.startsWith('day:')?'day':(pk.length===7?'month':'week');
        const ds=mode==='day'?pk.slice(4):(mode==='month'?pk+'-01':pk);
        const label=mode==='day'?`일간 (${ds})`:(mode==='month'?`월간 (${pk})`:`주간 (${ds})`);
        const r=el(`<div class="search-memo"><div class="sm-title">${svgIco('diary')} ${esc(label)}</div><div class="sm-snip">${esc(n.text.trim().slice(0,90))}</div></div>`);
        r.onclick=()=>goDiary(ds,mode);
        host.appendChild(r);
      });
    }
    if(weekHits.length){
      host.appendChild(el(`<div class="search-group">주간 회고 <span>${weekHits.length}</span></div>`));
      weekHits.forEach(([ws,txt])=>{
        const r=el(`<div class="search-memo"><div class="sm-title">${svgIco('week')} ${esc(ws)} 주간 회고</div><div class="sm-snip">${esc(txt.trim().slice(0,90))}</div></div>`);
        r.onclick=()=>{ weekReviewStart=ws; setView('weekreview'); };
        host.appendChild(r);
      });
    }
  }

  // ---------- Settings / Cloud sync ----------
  function renderSettings(){
    $('#viewTitle').textContent='설정';
    $('#viewSub').textContent='계정 · 집중 · 일정 · 데이터';
    document.querySelectorAll('.nav').forEach(n=>n.classList.toggle('active',n.dataset.view==='settings'));
    content.innerHTML='';
    const box=el(`<div style="max-width:640px;display:flex;flex-direction:column;gap:18px"></div>`);
    box.appendChild(el(`<div class="set-sec-title">계정 · 동기화</div>`));
    box.appendChild(settingsAccountCard());
    box.appendChild(settingsGoogleCalCard());
    if(!isStandalone()) box.appendChild(settingsInstallCard());
    box.appendChild(el(`<div class="set-sec-title">집중 · 추천 · 알림</div>`));
    box.appendChild(settingsNotifyCard());
    box.appendChild(settingsFocusCard());
    box.appendChild(settingsRulesCard());
    box.appendChild(el(`<div class="set-sec-title">일정 · 휴무일</div>`));
    box.appendChild(settingsFontCard());
    box.appendChild(settingsHolidayCard());
    box.appendChild(el(`<div class="set-sec-title">데이터 · 백업 · 앱 정보</div>`));
    box.appendChild(settingsDataCard());
    box.appendChild(settingsBackupCard());
    const version=$('meta[name="application-version"]')?.content;
    if(version) box.appendChild(settingsVersionCard(version));
    content.appendChild(box);
    inkStatus();
  }
  function settingsVersionCard(version){
    const build=$('meta[name="application-build"]')?.content;
    const updated=$('meta[name="application-updated"]')?.content;
    const card=el(`<div class="task" style="flex-direction:column;align-items:stretch;gap:8px">
      <strong id="appVersion">틈 앱 버전 ${esc(version)}</strong>
      <div class="note">마지막 업데이트 <time id="appUpdated"></time></div>
      <div style="display:flex;align-items:center;flex-wrap:wrap;gap:10px">
        <span id="appUpdateStatus" class="note" role="status" style="flex:1 1 140px"></span>
        <button class="btn sm" id="checkAppUpdate">업데이트 확인</button>
      </div></div>`);
    const time=card.querySelector('time'), status=card.querySelector('[role=status]'), button=card.querySelector('button');
    if(Number.isFinite(Date.parse(updated))){
      time.dateTime=updated;
      time.textContent=new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',
        day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(updated))+' (한국 시간)';
    }else time.textContent='날짜 정보 없음';
    async function check(){
      button.disabled=true;
      button.textContent='업데이트 확인';
      status.textContent='최신 배포를 확인하고 있습니다.';
      const controller=new AbortController();
      const timer=setTimeout(()=>controller.abort(),8000);
      try{
        // 날짜나 버전이 같아도 배포 파일이 다를 수 있다. 현재 문서의 식별자로 비교한다.
        const response=await fetch('update.json?t='+Date.now(),{cache:'no-store',signal:controller.signal});
        if(!response.ok) throw Error();
        const latest=await response.json();
        if(!build||typeof latest?.build!=='string'||!/^[a-f0-9]{16}$/.test(latest.build)) throw Error();
        if(latest.build===build){
          status.textContent='최신 업데이트가 적용되었습니다.';
        }else{
          status.textContent='새 업데이트가 있습니다.';
          button.textContent='업데이트 적용';
          button.onclick=apply;
        }
      }catch(_){
        status.textContent=navigator.onLine===false?'오프라인입니다.':'최신 여부를 확인할 수 없습니다.';
      }finally{
        clearTimeout(timer);
        button.disabled=false;
      }
    }
    async function apply(){
      button.disabled=true;
      status.textContent='업데이트를 준비하고 있습니다.';
      try{
        const reg=await navigator.serviceWorker?.getRegistration();
        if(reg){
          await reg.update();
          // 설치를 마치기 전에 새로고침하면 이전 캐시에서 다시 열릴 수 있다.
          const next=reg.installing||reg.waiting||reg.active;
          if(next && next.state!=='activated') await new Promise((resolve,reject)=>{
            const timer=setTimeout(()=>finish(false),20000);
            function finish(ok){
              clearTimeout(timer);
              next.removeEventListener('statechange',changed);
              if(ok) resolve(); else reject();
            }
            function changed(){
              if(next.state==='activated'||next.state==='redundant') finish(next.state==='activated');
            }
            next.addEventListener('statechange',changed);
            changed();
          });
        }
        if(!card.isConnected) return;
        try{ sessionStorage.setItem('flowdo.checkUpdate','1'); }catch(_){}
        location.reload();
      }catch(_){
        status.textContent='업데이트를 적용할 수 없습니다. 다시 시도하세요.';
        button.disabled=false;
      }
    }
    button.onclick=check;
    check();
    return card;
  }
  function settingsAccountCard(){
    const authBox = (authUser && authUser._offline)
      ? `<div class="note">${svgIco('alert')} 오프라인 모드로 사용 중입니다. 마지막 로그인: <b>${esc(authUser.email||'계정')}</b><br>연결되면 자동으로 동기화를 재개합니다. 계속 이 상태면 아래에서 다시 로그인하세요.</div><div class="row" style="align-items:center"><button class="btn primary" id="cf-google">다시 로그인</button><button class="btn" id="cf-logout">로그아웃</button></div>`
      : authUser
      ? `<div class="row" style="align-items:center"><div class="note" style="flex:1">${svgIco('done')} Google 로그인됨: <b>${esc(authUser.email||'계정')}</b><br>이 계정으로 모든 기기가 자동 동기화됩니다.</div><button class="btn" id="cf-logout">로그아웃</button></div>`
      : `<button class="btn primary" id="cf-google">Google 계정으로 로그인</button><div class="note">로그인하면 어느 기기에서든 같은 데이터가 자동으로 동기화됩니다.</div>`;
    const card=el(`<div class="task" style="flex-direction:column;align-items:stretch;gap:14px">
      <strong>${svgIco('user')} 계정</strong>
      ${authBox}
      <div class="note"><a href="privacy.html" target="_blank" rel="noopener" style="color:var(--accent)">개인정보처리방침</a></div>
    </div>`);
    if(card.querySelector('#cf-google')) card.querySelector('#cf-google').onclick=googleLogin;
    if(card.querySelector('#cf-logout')) card.querySelector('#cf-logout').onclick=googleLogout;
    if(authUser && !authUser._offline && supa && syncKey()){
      const check=el(`<details class="set-adv"><summary>연결 진단</summary><div class="set-adv-body"><div class="row" style="align-items:center">
        <button class="btn sm" id="cf-check">동기화 확인</button>
        <span class="note" role="status" style="flex:1">임시 메모로 저장과 불러오기를 확인한 뒤 삭제합니다.</span>
      </div></div></details>`);
      const button=check.querySelector('button'), status=check.querySelector('[role=status]');
      button.onclick=async()=>{
        button.disabled=true;
        status.textContent='서버 연결을 확인하고 있습니다.';
        try{ status.textContent=await checkCloudSync(); }
        catch(err){ status.textContent='동기화를 확인하지 못했습니다. 연결 후 다시 시도하세요.'; }
        finally{ button.disabled=false; }
      };
      card.insertBefore(check,card.lastElementChild);
    }
    return card;
  }
  function settingsGoogleCalCard(){
    const connected=gcalCache.connected;
    const selected=new Set(effectiveSelectedGcalIds());
    const readableCals=(gcalCache.calendars||[]).filter(c=>!c.appCreated);
    const card=el(`<div class="task" style="flex-direction:column;align-items:stretch;gap:12px" id="gcalSettingsCard">
      <strong>${svgIco('cal')} 구글 캘린더 연동</strong>
      <div class="note">로그인 계정과 달라도 되는 구글 계정 하나를 연결해 학교·개인 캘린더의 회의와 반복 수업을 조회하고 ‘지금 이 틈’ 빈 시간 계산에 반영합니다. 구글 원본 일정은 절대 수정·삭제하지 않으며, 직접 선택한 단일 일정만 구글의 <b>‘틈 (TEUM)’</b> 전용 캘린더로 보냅니다.</div>
      ${connected
        ? `<div class="row" style="align-items:center;flex-wrap:wrap;gap:8px">
             <div class="note" style="flex:1 1 180px">${svgIco('done')} 연결된 캘린더 계정: <b>${esc(gcalCache.email||'Google 계정')}</b></div>
             <button type="button" class="btn sm" id="gcalSyncBtn" ${gcalBusy?'disabled':''}>지금 동기화</button>
             <button type="button" class="btn sm" id="gcalDisconnectBtn">연결 해제</button>
           </div>
           <div class="field" style="margin:0"><label>조회할 캘린더 선택</label><div class="gcal-cal-list" id="gcalCalList"></div></div>`
        : `<div class="row" style="align-items:center;flex-wrap:wrap;gap:8px">
             <button type="button" class="btn" id="gcalConnectBtn">${svgIco('cal')} 구글 캘린더 계정 연결</button>
             <button type="button" class="btn sm ghost" id="gcalCheckBtn">연결 상태 확인</button>
           </div>`}
      <div class="note" id="gcalStatusNote" role="status">${esc(gcalStatusMsg||(connected?'선택한 캘린더의 일정을 자동으로 반영합니다.':'연결하지 않아도 틈의 모든 기본 기능을 사용할 수 있습니다.'))}</div>
    </div>`);

    if(connected){
      const list=card.querySelector('#gcalCalList');
      if(!readableCals.length){
        list.appendChild(el(`<div class="note">표시할 캘린더 목록이 없습니다. ‘지금 동기화’를 눌러 불러오세요.</div>`));
      }else{
        readableCals.forEach(cal=>{
          const checked=selected.has(cal.id);
          const row=el(`<label class="gcal-cal-row">
            <input type="checkbox" data-gcal-cal="${esc(cal.id)}" ${checked?'checked':''} />
            <span class="gcal-cal-dot" style="background:${esc(cal.backgroundColor||'#4f6da3')}"></span>
            <span>${esc(cal.summary||'캘린더')}</span>
            ${cal.primary?'<span class="gcal-cal-tag">기본</span>':''}
          </label>`);
          row.querySelector('input').onchange=e=>{
            const next=new Set(effectiveSelectedGcalIds());
            if(e.target.checked) next.add(cal.id); else next.delete(cal.id);
            state.settings.gcalSelectedIds=[...next];
            save();
            syncGoogleCalendars(false);
            render();
          };
          list.appendChild(row);
        });
      }
      card.querySelector('#gcalSyncBtn').onclick=()=>syncGoogleCalendars(true);
      card.querySelector('#gcalDisconnectBtn').onclick=async()=>{
        try{ await callGoogleCalendarBridge({action:'disconnect'}); }catch(_){}
        gcalCache=emptyGcalCache();
        saveGcalCache();
        gcalStatusMsg='구글 캘린더 연결을 해제했습니다.';
        render();
        toast('구글 캘린더 연결을 해제했습니다.');
      };
    }else{
      card.querySelector('#gcalConnectBtn').onclick=async()=>{
        if(navigator.onLine===false || (authUser&&authUser._offline)){
          toast('온라인 상태에서 구글 캘린더 계정을 연결해 주세요.'); return;
        }
        try{
          const st='teum_gcal_'+uid();
          saveGcalOAuthState(st);
          const res=await callGoogleCalendarBridge({action:'auth_url',redirectUri:location.origin+location.pathname,state:st});
          if(res?.connected){
            clearGcalOAuthState();
            await syncGoogleCalendars(true);
            return;
          }
          if(res?.url){ location.assign(res.url); return; }
          throw Error('NO_AUTH_URL');
        }catch(err){
          clearGcalOAuthState();
          gcalStatusMsg=formatGcalError(err,'구글 캘린더 연결을 시작하지 못했습니다. 로그인과 네트워크 상태를 확인해 주세요.');
          renderSettings();
        }
      };
      card.querySelector('#gcalCheckBtn').onclick=()=>syncGoogleCalendars(true);
    }
    return card;
  }
  function settingsInstallCard(){
    const card=el(`<div class="task" style="flex-direction:column;align-items:stretch;gap:12px">
      <strong>${svgIco('download')} 앱으로 설치</strong>
      <div class="note">홈 화면·독에 설치하면 앱처럼 바로 열리고, 띄워두기 쉬워 알림을 놓치지 않습니다.</div>
      <div id="install-area"></div>
    </div>`);
    const installArea=card.querySelector('#install-area');
    const renderInstall=()=>{
      installArea.innerHTML='';
      if(isStandalone()){ installArea.appendChild(el(`<div class="note">${svgIco('done')} 이미 앱으로 실행 중입니다.</div>`)); return; }
      if(deferredInstall){
        const b=el(`<button class="btn primary">${svgIco('download')} 앱 설치</button>`);
        b.onclick=async()=>{
          try{ deferredInstall.prompt(); const {outcome}=await deferredInstall.userChoice;
            if(outcome==='accepted'){ deferredInstall=null; toast('설치를 시작했습니다.'); } }
          catch(_){}
          renderInstall();
        };
        installArea.appendChild(b);
      } else {
        const b=el(`<button class="btn">설치 방법 보기</button>`);
        const guide=el(`<div class="note" style="display:none;margin-top:8px">${esc(installInstructions())}</div>`);
        b.onclick=()=>{ guide.style.display=guide.style.display==='none'?'':'none'; };
        installArea.appendChild(b); installArea.appendChild(guide);
      }
    };
    renderInstall();
    return card;
  }
  function settingsNotifyCard(){
    const card=el(`<div class="task" style="flex-direction:column;align-items:stretch;gap:12px">
      <strong>${svgIco('bell')} 알림</strong>
      <div class="note">앱이 켜져 있을 때 타임블록 시작·마감 시간·일정 시작·뽀모도로 종료를 알려줍니다. (앱을 완전히 닫으면 동작하지 않습니다)</div>
      <label style="display:flex;align-items:center;gap:8px;cursor:pointer"><input type="checkbox" id="nt-on" style="width:auto" ${state.settings.notify?'checked':''}> 알림 사용</label>
      <div class="row" style="align-items:flex-end">
        <div class="field"><label>미리 알림 (분 전)</label>
          <select id="nt-lead">${[0,1,3,5,10,15,30].map(m=>`<option value="${m}" ${(state.settings.notifyLead!=null?state.settings.notifyLead:5)===m?'selected':''}>${m===0?'정시':m+'분 전'}</option>`).join('')}</select>
        </div>
        <button class="btn" id="nt-test">테스트 알림</button>
      </div>
      <div class="note" id="nt-status"></div>
    </div>`);
    const ntStatus=card.querySelector('#nt-status');
    const refreshNtStatus=()=>{
      if(!notifySupported()){ ntStatus.textContent='이 브라우저는 알림을 지원하지 않습니다.'; return; }
      if(!state.settings.notify){ ntStatus.textContent='알림이 꺼져 있습니다.'; return; }
      ntStatus.innerHTML = Notification.permission==='granted'
        ? '상태: <b style="color:var(--green)">켜짐</b> · 앱이 켜져 있을 때만 동작합니다.'
        : '브라우저 알림 권한이 필요합니다. 사이트 권한에서 허용해 주세요.';
    };
    card.querySelector('#nt-on').onchange=async e=>{
      if(e.target.checked){
        const ok=await enableNotifications();
        if(!ok){ e.target.checked=false; state.settings.notify=false; save(); refreshNtStatus(); return; }
        state.settings.notify=true;
      } else { state.settings.notify=false; }
      save(); startReminderLoop(); refreshNtStatus();
    };
    card.querySelector('#nt-lead').onchange=e=>{ state.settings.notifyLead=+e.target.value||0; save(); };
    card.querySelector('#nt-test').onclick=async()=>{
      const ok=await enableNotifications(); if(!ok){ refreshNtStatus(); return; }
      showNotify('🔔 틈(TEUM) 알림','알림이 정상 동작합니다.','teum-test');
      toast('테스트 알림을 보냈어요. 안 보이면 OS 알림/방해금지(집중) 설정을 확인하세요.');
    };
    refreshNtStatus();
    return card;
  }
  const FOCUS_LABELS={dawn:'아침 06–09',morn:'오전 09–12',lunch:'점심 12–14',noon:'오후 14–18',eve:'저녁 18–21',night:'밤 21–24'};
  function settingsFocusCard(){
    const card=el(`<div class="task" style="flex-direction:column;align-items:stretch;gap:10px">
      <strong>${svgIco('suggest')} 집중 시간대 순서</strong>
      <div class="note">집중이 잘 되는 시간대 순서로 정렬하면, '지금 이 틈'이 지금 시각에 맞는 일(집중/가벼움)을 먼저 제안합니다. 설정하지 않으면 기존 추천 그대로예요.</div>
      <div class="focus-order" id="focus-order"></div>
      <div class="row" style="justify-content:flex-end"><button class="btn sm ghost" id="focus-reset" style="color:var(--muted)">기본값으로</button></div>
    </div>`);
    const listEl=card.querySelector('#focus-order');
    const curOrder=()=> isValidFocusOrder(state.settings.focusOrder) ? state.settings.focusOrder.slice() : FOCUS_KEYS.slice();
    const move=(i,dir)=>{ const o=curOrder(); const j=i+dir; if(j<0||j>5) return; [o[i],o[j]]=[o[j],o[i]]; state.settings.focusOrder=o; save(); renderRows(); };
    const renderRows=()=>{
      const configured=isValidFocusOrder(state.settings.focusOrder);
      const o=curOrder(); listEl.innerHTML='';
      o.forEach((key,i)=>{
        const eff = i<=1?['집중','foc']:(i>=4?['가벼움','lit']:['중립','neu']);
        const row=el(`<div class="focus-row" data-focusblock="${key}">
          <span class="focus-ord">${i+1}</span>
          <span class="focus-name">${FOCUS_LABELS[key]}</span>
          ${configured?`<span class="focus-eff ${eff[1]}">${eff[0]}</span>`:''}
          <span class="focus-move">
            <button class="iconbtn" data-act="up" ${i===0?'disabled':''} aria-label="${esc(FOCUS_LABELS[key])} 위로">▲</button>
            <button class="iconbtn" data-act="down" ${i===5?'disabled':''} aria-label="${esc(FOCUS_LABELS[key])} 아래로">▼</button>
          </span>
        </div>`);
        row.querySelector('[data-act="up"]').onclick=()=>move(i,-1);
        row.querySelector('[data-act="down"]').onclick=()=>move(i,1);
        listEl.appendChild(row);
      });
    };
    card.querySelector('#focus-reset').onclick=()=>{ state.settings.focusOrder=null; save(); renderRows(); };
    renderRows();
    return card;
  }
  // 자동 규칙: 키워드가 제목에 있으면 소요·우선순위·에너지를 빠른 추가 시 자동으로(빈 값만) 채운다.
  function settingsRulesCard(){
    const card=el(`<div class="task" style="flex-direction:column;align-items:stretch;gap:10px">
      <strong>${svgIco('target')} 자동 규칙</strong>
      <div class="note">제목에 키워드가 있으면 소요·우선순위·에너지를 자동으로 채웁니다(빠른 추가 시, 빈 값만). 직접 지정한 값은 덮지 않아요. 키워드는 <b>쉼표로 여러 개</b> 넣을 수 있고, 영문은 대소문자를 구분하지 않습니다. 예) 논문 리뷰, Paper review, PaperReview</div>
      <div class="rules-list" id="rules-list"></div>
      <div class="row" style="justify-content:flex-end"><button class="btn sm" id="rule-add">규칙 추가</button></div>
    </div>`);
    const listEl=card.querySelector('#rules-list');
    const rules=()=> (state.settings.autoRules || (state.settings.autoRules=[]));
    const renderRows=()=>{
      const rs=rules(); listEl.innerHTML='';
      if(!rs.length){ listEl.appendChild(el(`<div class="note">등록된 규칙이 없습니다. 자주 만드는 할 일의 키워드를 등록해 보세요.</div>`)); return; }
      rs.forEach(r=>{
        const row=el(`<div class="rule-row">
          <input class="r-kw" type="text" placeholder="키워드 (쉼표로 여러 개)" value="${esc(r.kw||'')}" style="flex:1;min-width:120px">
          <input class="r-est" type="number" min="1" placeholder="분" value="${r.estimate!=null?r.estimate:''}" style="width:72px">
          <select class="r-pri"><option value="">우선순위</option>${[1,2,3,4].map(p=>`<option value="${p}" ${r.priority===p?'selected':''}>P${p}</option>`).join('')}</select>
          <select class="r-wt"><option value="">에너지</option><option value="light" ${r.weight==='light'?'selected':''}>가벼움</option><option value="focus" ${r.weight==='focus'?'selected':''}>집중</option></select>
          <button class="iconbtn r-del" title="삭제" aria-label="규칙 삭제">${svgIco('trash')}</button>
        </div>`);
        // 매 타자마다 저장(input) — '규칙 추가'로 목록을 다시 그려도 편집 중이던 값이 날아가지 않게. kw는 트림하지 않음(공백 포함 키워드·타이핑 중 공백 허용, 매칭 시 트림).
        row.querySelector('.r-kw').oninput=e=>{ r.kw=e.target.value; save(); };
        row.querySelector('.r-est').oninput=e=>{ const v=+e.target.value; r.estimate=(Number.isFinite(v)&&v>0)?v:null; save(); };
        row.querySelector('.r-pri').onchange=e=>{ const v=+e.target.value; r.priority=(v>=1&&v<=4)?v:null; save(); };
        row.querySelector('.r-wt').onchange=e=>{ r.weight=(e.target.value==='light'||e.target.value==='focus')?e.target.value:null; save(); };
        row.querySelector('.r-del').onclick=()=>{ const i=rules().indexOf(r); if(i>=0){ rules().splice(i,1); save(); renderRows(); } };
        listEl.appendChild(row);
      });
    };
    card.querySelector('#rule-add').onclick=()=>{ rules().push({id:uid(),kw:'',estimate:null,priority:null,weight:null}); save(); renderRows(); };
    renderRows();
    return card;
  }
  function settingsFontCard(){
    const cur=normalizeDefaultFont(state.settings&&state.settings.contentFont);
    const card=el(`<div class="task" style="flex-direction:column;align-items:stretch;gap:10px">
      <strong>${svgIco('pen')} 일정 · 할 일 글꼴</strong>
      <div class="note">다이어리·타임박스·할 일 목록과 PDF의 일정·할 일 제목에 적용할 기본 글꼴입니다. 필요할 때만 개별 일정이나 할 일 편집에서 항목마다 다른 글꼴을 지정할 수 있습니다.</div>
      <div class="font-pick-list" id="font-pick-list" role="radiogroup" aria-label="일정 및 할 일 기본 글꼴"></div>
    </div>`);
    const list=card.querySelector('#font-pick-list');
    CONTENT_FONTS.forEach(f=>{
      const sel=f.id===cur;
      const btn=el(`<button type="button" class="font-pick-opt ${sel?'sel':''}" role="radio" aria-checked="${sel}" data-font-opt="${f.id}">
        <span class="font-pick-head"><strong>${esc(f.label)}</strong><span class="font-pick-desc">${esc(f.desc)}</span>${sel?'<span class="font-pick-check">사용 중</span>':''}</span>
        <span class="font-sample" data-font="${f.id}">${esc(FONT_PREVIEW_SAMPLE)}</span>
      </button>`);
      btn.onclick=()=>{
        if(state.settings.contentFont===f.id) return;
        state.settings.contentFont=f.id;
        save(); syncRootFont(); renderSettings();
      };
      list.appendChild(btn);
    });
    return card;
  }
  function settingsHolidayCard(){
    const card=el(`<div class="task" style="flex-direction:column;align-items:stretch;gap:10px">
      <strong>${svgIco('cal')} 휴무일</strong>
      <div class="note">한국 공휴일은 달력과 '공휴일 제외' 정기 일정에 <b>자동 반영</b>됩니다(매년·연도 무관). 여기에는 회사 휴무·개인 휴가 등 <b>추가 휴무일</b>만 등록하세요.</div>
      <div class="row" style="align-items:flex-end">
        <div class="field"><label>휴무일 추가</label><input id="hol-date" type="date"></div>
        <button class="btn" id="hol-add">추가</button>
      </div>
      <div id="hol-list" style="display:flex;flex-wrap:wrap;gap:6px"></div>
    </div>`);
    const renderHol=()=>{
      const list=card.querySelector('#hol-list'); list.innerHTML='';
      // 자동 처리되는 국경일(KR_HOLIDAY_NAMES)은 숨기고, 사용자가 추가한 휴무일만 표시.
      const isAuto=d=>!!(KR_HOLIDAY_NAMES[d]||KR_HOLIDAY_NAMES[d.slice(5)]);
      const hs=(state.holidays||[]).filter(d=>!isAuto(d)).slice().sort();
      if(!hs.length){ list.appendChild(el(`<div class="note">등록된 추가 휴무일이 없습니다.</div>`)); return; }
      hs.forEach(d=>{ const chip=el(`<span class="chip">${d} <button class="iconbtn" style="padding:0 2px" aria-label="${d} 삭제">✕</button></span>`);
        chip.querySelector('button').onclick=()=>{ state.holidays=state.holidays.filter(x=>x!==d); save(); renderHol(); };
        list.appendChild(chip); });
    };
    card.querySelector('#hol-add').onclick=()=>{ const v=card.querySelector('#hol-date').value; if(v&&!(state.holidays||[]).includes(v)){ if(!state.holidays)state.holidays=[]; state.holidays.push(v); save(); renderHol(); } };
    renderHol();
    return card;
  }
  function settingsDataCard(){
    const arc=loadArchive();
    const mo=state.settings.keepMonths;
    const card=el(`<div class="task" style="flex-direction:column;align-items:stretch;gap:10px">
      <strong>${svgIco('save')} 데이터 정리 · 자동 백업</strong>
      <div class="note">완료 후 오래된 할 일·뽀모도로 기록(아래 기준)과 <b>종료 후 5년</b> 지난 일정은 보관함으로 옮겨 동기화를 가볍게 유지합니다. 보관함은 이 기기와 서버에 남습니다. 복구용 전체 백업(스냅샷)은 주 1회 자동 저장되며, 최근 4주분만 유지되고 더 오래된 백업은 자동 삭제됩니다.</div>
      <div class="row" style="align-items:flex-end">
        <div class="field"><label>완료 항목 보관 기준</label>
          <select id="dd-keep">${[[3,'3개월 지나면 보관'],[6,'6개월 지나면 보관 (권장)'],[12,'12개월 지나면 보관'],[0,'자동 보관 안 함']].map(([v,l])=>`<option value="${v}" ${mo===v?'selected':''}>${l}</option>`).join('')}</select>
        </div>
        <button class="btn" id="dd-arc-dl">보관함 다운로드</button>
      </div>
      <div class="note" id="dd-status">보관됨: 할 일 ${arc.tasks.length}개 · 세션 ${arc.sessions.length}개 · 일정 ${arc.events.length}개${arc.pendingSync?' · 서버 업로드 대기 중':''}</div>
      <div class="note" id="snap-box"></div>
    </div>`);
    card.querySelector('#dd-keep').onchange=e=>{ state.settings.keepMonths=+e.target.value; save(); archiveSweep(); renderSettings(); };
    card.querySelector('#dd-arc-dl').onclick=()=>{
      const blob=new Blob([JSON.stringify(loadArchive(),null,2)],{type:'application/json'});
      const u=URL.createObjectURL(blob); const l=document.createElement('a');
      l.href=u; l.download=`teum-archive-${todayStr()}.json`; l.click(); URL.revokeObjectURL(u);
    };
    renderSnapBox(card.querySelector('#snap-box'));
    return card;
  }
  // 스냅샷 목록·복원 (서버 :snap: 행). 접근 실패 시 정책 확장 안내.
  async function renderSnapBox(box){
    if(!supa || !authUser || authUser._offline){ box.textContent='자동 스냅샷: 로그인·온라인 상태에서 주 1회 저장됩니다.'; return; }
    const account=syncKey();
    try{
      const {data,error}=await supa.from('flowdo').select('id').like('id', syncKey()+':snap:%');
      if(error) throw error;
      const ids=(data||[]).map(r=>r.id).sort().reverse();
      if(!ids.length){ box.textContent='자동 스냅샷: 아직 없음 — 주 1회 자동 저장됩니다.'; return; }
      box.textContent='스냅샷 복원: ';
      ids.forEach(id=>{
        const d=id.split(':snap:')[1];
        const b=el(`<button class="btn sm" style="margin:2px 6px 0 0">${d}</button>`);
        b.onclick=async()=>{
          if(!confirm(`${d} 시점 스냅샷으로 복원할까요?\n현재 데이터는 병합 없이 교체되고 모든 기기에 반영됩니다.`)) return;
          try{
            const {data:row,error:e2}=await supa.from('flowdo').select('data').eq('id',id).maybeSingle();
            if(account!==syncKey()) return;
            if(e2||!row||!row.data) throw (e2||new Error('스냅샷 없음'));
            state=migrate(row.data); save(); render(); toast(`${d} 스냅샷으로 복원했습니다.`);
          }catch(err){ alert('복원 실패: '+(err.message||err)); }
        };
        box.appendChild(b);
      });
    }catch(err){ box.textContent='스냅샷 접근 실패 — Supabase RLS 정책 확장이 필요합니다(README의 "own rows" SQL 참조).'; }
  }
  function settingsBackupCard(){
    const card=el(`<div class="task" style="flex-direction:column;align-items:stretch;gap:10px">
      <strong>${svgIco('save')} 데이터 백업 / 복원</strong>
      <div class="row">
        <button class="btn" id="exp">JSON 내보내기</button>
        <button class="btn" id="imp">JSON 가져오기</button>
      </div>
      <input type="file" id="impFile" accept="application/json" style="display:none">
      <strong>다이어리 필기와 스티커</strong>
      <label class="ink-sync-option"><input type="checkbox" id="inkSync" ${authUser?'':'disabled'}> 이 기기에서 필기와 스티커 자동 동기화</label>
      <div class="note">켜면 이 브라우저의 기존 필기와 사진 스티커 축소본도 계정에 저장됩니다. 같은 계정으로 사용할 기기마다 켜세요. 꺼도 이미 저장된 서버 사본은 유지됩니다.</div>
      <div class="row"><span class="note" id="inkSyncStatus" role="status"></span><button class="btn" id="inkRetry" hidden>지금 동기화</button></div>
      <div class="note">필기와 스티커는 일반 JSON 백업과 자동 스냅샷에서 제외됩니다. 별도 파일로 내보낼 수 있습니다.</div>
      <div class="row">
        <button class="btn" id="expInk">필기 내보내기</button>
        <button class="btn" id="impInk">필기 가져오기</button>
        <input type="file" id="inkFile" accept=".json,application/json" hidden>
      </div>
      <details class="set-adv">
        <summary>문제 해결 · 초기화</summary>
        <div class="set-adv-body">
          <div class="row">
            <button class="btn" id="dedup">중복 정리</button>
            <button class="btn" id="rst" style="color:var(--p1)">초기화</button>
          </div>
          <div class="note">‘중복 정리’: 제목·내용이 완전히 같은 할 일·메모·프로젝트·일정을 하나만 남기고 정리합니다(동기화로 생긴 중복 제거).</div>
        </div>
      </details>
    </div>`);
    card.querySelector('#exp').onclick=exportJson;
    card.querySelector('#imp').onclick=()=>card.querySelector('#impFile').click();
    card.querySelector('#impFile').onchange=importJson;
    card.querySelector('#inkSync').onchange=e=>{
      if(!authUser) return;
      try{
        localStorage.setItem(inkSyncPrefix+authUser.id,e.target.checked?'1':'0');
      }catch(err){ toast('필기 동기화 설정을 저장하지 못했습니다.'); inkStatus(); return; }
      resetInkSync(); requestInkSync();
    };
    card.querySelector('#inkRetry').onclick=()=>requestInkSync();
    card.querySelector('#expInk').onclick=exportDiaryInk;
    card.querySelector('#impInk').onclick=()=>card.querySelector('#inkFile').click();
    card.querySelector('#inkFile').onchange=importDiaryInk;
    card.querySelector('#dedup').onclick=()=>{ const n=dedupeState(); toast(n?`중복 ${n}개를 정리했습니다.`:'중복 항목이 없습니다.'); };
    card.querySelector('#rst').onclick=()=>{ if(confirm('앱 데이터를 초기화할까요? 다이어리 필기와 스티커는 유지합니다.')){ state=defaultState(); save(); render(); } };
    return card;
  }

  function exportJson(){ downloadJson('teum',state); }
  function downloadJson(name,data){
    const blob=new Blob([JSON.stringify(data,null,name==='teum'?2:0)],{type:'application/json'});
    downloadFile(blob,`${name}-${todayStr()}.json`);
  }
  function downloadFile(blob,filename){
    const a=document.createElement('a'); a.href=URL.createObjectURL(blob);
    a.download=filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(()=>URL.revokeObjectURL(a.href),60000);
  }
  function importJson(e){
    const f=e.target.files[0]; if(!f) return;
    const r=new FileReader(); r.onload=()=>{ try{ const s=JSON.parse(r.result); if(s.tasks){ state=migrate(s); save(); render(); alert('가져오기 완료'); } }catch(err){ alert('잘못된 파일'); } }; r.readAsText(f);
  }

  // ---------- 데이터 다이어트(보관함) + 자동 스냅샷 ----------
  const ARC_KEY='flowdo.archive.v1';
  const EVENT_KEEP_MONTHS=60; // 일정 보관 기준: 종료 후 5년
  function loadArchive(){ try{ const a=JSON.parse(localStorage.getItem(accountKey(ARC_KEY)))||{}; return {tasks:a.tasks||[],sessions:a.sessions||[],events:a.events||[],pendingSync:!!a.pendingSync}; }catch(_){ return {tasks:[],sessions:[],events:[]}; } }
  function saveArchive(a){ try{ localStorage.setItem(accountKey(ARC_KEY), JSON.stringify(a)); }catch(err){ console.warn('보관함 저장 실패',err); } }
  // 완료 후 N개월 지난 할 일·세션 + 종료 후 5년 지난 일정 → 보관함으로 이동 + tombstone(타 기기에서도 제거).
  function archiveSweep(){
    const mo=state.settings.keepMonths;
    let changed=false;
    if(mo>0){
      const cutoff=parseDS(addMonthsDS(todayStr(), -mo)).getTime();
      const evCut=addMonthsDS(todayStr(), -EVENT_KEEP_MONTHS);
      const sp=splitArchive(state.tasks, state.sessions, cutoff, state.events, evCut);
      if(sp.arcTasks.length||sp.arcSessions.length||sp.arcEvents.length){
        const arc=loadArchive();
        const seenT=new Set(arc.tasks.map(t=>t.id)); sp.arcTasks.forEach(t=>{ if(!seenT.has(t.id)) arc.tasks.push(t); });
        const seenS=new Set(arc.sessions.map(s=>s.id)); sp.arcSessions.forEach(s=>{ if(!seenS.has(s.id)) arc.sessions.push(s); });
        const seenE=new Set(arc.events.map(e=>e.id)); sp.arcEvents.forEach(e=>{ if(!seenE.has(e.id)) arc.events.push(e); });
        arc.pendingSync=true; saveArchive(arc);
        changed=true;
        state.tasks=sp.keepTasks; state.sessions=sp.keepSessions; state.events=sp.keepEvents;
        if(!state.deletions)state.deletions={};
        const now=Date.now();
        [...sp.arcTasks,...sp.arcSessions,...sp.arcEvents].forEach(x=>{ state.deletions[x.id]=now; });
      }
    }
    // tombstone은 12개월 지나면 정리(1년 이상 오프라인 기기의 부활 위험은 수용 — 보관함이 원본 보존)
    const before=Object.keys(state.deletions).length;
    state.deletions=pruneTombstones(state.deletions, Date.now()-365*86400000);
    // 앱을 열기만 한 기기의 시각으로 다른 기기의 변경을 덮지 않도록 한다.
    if(changed || Object.keys(state.deletions).length!==before) save();
    else localStorage.setItem(accountKey(LS_KEY),JSON.stringify(state));
    pushArchive();
  }
  // 서버 보관함(:arc 행) — id 합집합 업로드. RLS 정책이 접미사 행을 허용해야 함(README 참조).
  async function pushArchive(){
    const arc=loadArchive();
    if(!arc.pendingSync || !supa || !authUser || authUser._offline) return;
    try{
      const id=syncKey()+':arc';
      const {data,error}=await supa.from('flowdo').select('data').eq('id',id).maybeSingle();
      if(id!==syncKey()+':arc') return;
      if(error) throw error;
      const remote=(data&&data.data)||{tasks:[],sessions:[],events:[]};
      const seenT=new Set((remote.tasks||[]).map(t=>t.id)); arc.tasks.forEach(t=>{ if(!seenT.has(t.id)) (remote.tasks=remote.tasks||[]).push(t); });
      const seenS=new Set((remote.sessions||[]).map(s=>s.id)); arc.sessions.forEach(s=>{ if(!seenS.has(s.id)) (remote.sessions=remote.sessions||[]).push(s); });
      const seenE=new Set((remote.events||[]).map(e=>e.id)); arc.events.forEach(e=>{ if(!seenE.has(e.id)) (remote.events=remote.events||[]).push(e); });
      const {error:e2}=await supa.from('flowdo').upsert({id, data:remote, updated_at:new Date().toISOString()});
      if(id!==syncKey()+':arc') return;
      if(e2) throw e2;
      arc.pendingSync=false; saveArchive(arc);
    }catch(err){ console.warn('보관함 업로드 실패(다음 기회에 재시도)', err); }
  }
  // 자동 스냅샷 — 주 1회 전체 상태를 :snap:날짜 행으로 보관, 최근 4개 유지.
  async function autoSnapshot(){
    if(!supa || !authUser || authUser._offline || !syncKey()) return;
    const account=syncKey();
    const last=+localStorage.getItem(accountKey('flowdo.lastSnap'))||0;
    if(Date.now()-last < 7*86400000) return;
    try{
      const id=syncKey()+':snap:'+todayStr();
      const {error}=await supa.from('flowdo').upsert({id, data:state, updated_at:new Date().toISOString()});
      if(error) throw error;
      if(account!==syncKey()) return;
      localStorage.setItem(accountKey('flowdo.lastSnap'), String(Date.now()));
      const {data:rows}=await supa.from('flowdo').select('id').like('id', syncKey()+':snap:%');
      if(account!==syncKey()) return;
      const ids=(rows||[]).map(r=>r.id).sort();
      if(ids.length>4) await supa.from('flowdo').delete().in('id', ids.slice(0, ids.length-4));
    }catch(err){ console.warn('자동 스냅샷 실패(정책 확장 필요할 수 있음 — README 참조)', err); }
  }

  // 로그인한 계정의 상태만 렌더하고 동기화한다. 이전 계정의 저장 대기열은 넘기지 않는다.
  function selectLocalAccount(id){
    const owner=localStorage.getItem(OWNER_KEY)||primaryOwner||id;
    if(!localStorage.getItem(OWNER_KEY)) localStorage.setItem(OWNER_KEY,owner);
    const previous=accountKey(LS_KEY);
    primaryOwner=owner; localOwner=id;
    if(previous===accountKey(LS_KEY)) return;
    clearTimeout(syncTimer);
    syncBase=null; deferredPullKey=''; lastSyncSig=''; syncError=false;
    localPristine=false;
    state=load();
    gcalCache=loadGcalCache();
    currentFilter=null; editingId=null; editingEventId=null; editingProjectId=null;
    editingMemoId=null; memoFolderId='all'; searchQuery='';
    diaryPage=null; diaryGesture=null;
    document.querySelectorAll('.toast').forEach(t=>t.remove());
    document.querySelectorAll('.overlay.show').forEach(ov=>ov.classList.remove('show'));
    if(pomo.running) stopTick();
    if(pomo.pipWin && !pomo.pipWin.closed) pomo.pipWin.close();
    Object.assign(pomo,{running:false,mode:'focus',remaining:pomoLen('focus'),taskId:null,cycle:0});
    paintPomo();
    closeSidebar();
    render();
  }
  function acceptSession(session){
    resetInkSync();
    authUser=session?.user||null;
    if(!authUser) offlineGrace();
    if(authUser){
      try{
        selectLocalAccount(authUser.id);
        if(!authUser._offline) rememberAuth(authUser);
      }catch(err){
        authUser=null;
        console.warn('계정별 저장소 열기 실패',err);
        toast('계정 저장소를 열 수 없습니다. 브라우저 저장 공간을 확인해 주세요.');
      }
    }
    authChecked=true; updateAuthGate(); maybeRequireConsent();
    updateSyncBadge(); if(currentView==='settings') renderSettings();
    if(authUser&&!authUser._offline&&syncKey()){
      cloudPull(false); subscribeRealtime(); requestInkSync();
      handleGoogleCalOAuthReturn();
      if(gcalCache.connected) syncGoogleCalendars(false);
    }
    else unsubscribeRealtime();
  }
  let authRevision=0;
  async function initSupa(){
    if(!(cloud.url&&cloud.key)){ supa=null; authUser=null; updateSyncBadge(); return; }
    try{
      if(typeof supabase==='undefined'||!supabase.createClient) throw new Error('supabase 라이브러리 미로드');
      supa=supabase.createClient(cloud.url,cloud.key); // 로컬 번들(supabase.js) 전역 사용 — CDN 의존 제거, 오프라인 대응
      // 기존 세션 확인 + 상태 변화 구독 (Google 로그인)
      // 세션 확인은 토큰 갱신 때문에 네트워크를 탄다. 응답이 없거나 늦으면 기다리지 않고 그레이스로 넘긴다.
      const revision=++authRevision;
      sessionOrNull().then(session=>{
        // 초기 세션 응답이 로그인 변경 알림보다 뒤늦게 도착할 수 있다.
        if(revision===authRevision) acceptSession(session);
        setTimeout(()=>{ pushArchive(); autoSnapshot(); }, 4000); // 초기 pull 이후 보관함 업로드·주간 스냅샷
      });
      supa.auth.onAuthStateChange((_e,session)=>{
        authRevision++;
        acceptSession(session);
      });
      updateSyncBadge();
      if(syncKey() && !(authUser&&authUser._offline)) await cloudPull(false);
    }catch(err){ console.warn('Supabase init 실패',err); supa=null; offlineGrace(); authChecked=true; updateAuthGate(); updateSyncBadge(); }
  }
  // 세션 확인 래퍼 — getSession()은 액세스 토큰이 만료됐으면 갱신을 시도하므로 네트워크에 의존한다.
  // 거부·지연·예외를 모두 '세션 없음'으로 접어 게이트가 무한 대기에 빠지지 않게 한다.
  const SESSION_TIMEOUT=3000;
  function sessionOrNull(){
    if(!supa) return Promise.resolve(null);
    return new Promise(resolve=>{
      let done=false;
      const fin=s=>{ if(!done){ done=true; resolve(s||null); } };
      setTimeout(()=>fin(null), SESSION_TIMEOUT);
      try{ supa.auth.getSession().then(r=>fin(r&&r.data?r.data.session:null), ()=>fin(null)); }
      catch(_){ fin(null); }
    });
  }
  // 그레이스 복구 — 'online' 이벤트가 없는 경우(와이파이는 붙어 있는데 인터넷만 없다가 살아남)도
  // 주기 점검으로 회복시킨다. 이게 없으면 그레이스에 들어간 기기가 새로고침 전까지 동기화를 멈춘다.
  let recovering=false;
  async function recoverSession(){
    if(recovering || !authUser || !authUser._offline) return;
    recovering=true;
    try{
      if(!supa){ await initSupa(); return; }
      const revision=authRevision;
      const s=await sessionOrNull();
      if(s?.user && revision===authRevision) acceptSession(s);
    }catch(err){ console.warn('세션 복구 실패',err); }
    finally{ recovering=false; }
  }
  // 오프라인 그레이스 — 이 기기에서 마지막으로 로그인한 계정을 기억(로그아웃 시 제거).
  // 세션 확인에 실패하면(오프라인, 인터넷 없는 와이파이, 서버 장애, 토큰 갱신 불가) 이전 사용자를 통과시킨다.
  // 게이트는 보안 경계가 아니다. 로컬 데이터는 이미 이 기기에 있고 서버 접근은 JWT가 따로 막는다.
  function rememberAuth(u){ try{ localStorage.setItem('flowdo.lastAuth', JSON.stringify({id:u.id,email:u.email||'',at:Date.now()})); }catch(_){} }
  function lastAuth(){ try{ return JSON.parse(localStorage.getItem('flowdo.lastAuth')||'null'); }catch(_){ return null; } }
  function offlineGrace(){
    const la=lastAuth();
    if(!authUser && la && la.id) authUser={id:la.id, email:la.email, _offline:true};
  }
  // 로그인 게이트: 로그인 전까지 앱 위를 덮는다(로그인 필수).
  function updateAuthGate(){
    const g=document.getElementById('authGate'); if(!g) return;
    if(inkClipboard && inkClipboard.owner!==diaryOwner()) inkClipboard=null;
    if(syncBase && syncBase.key!==syncKey()){ syncBase=null; lastSyncSig=''; }
    if(deferredPullKey!==syncKey()) deferredPullKey='';
    if(currentView==='diary' && diaryPage?.key!==diaryOwner()+':'+diaryPeriod(diaryMode,diaryDate).key) renderDiary();
    g.classList.toggle('checking', !authChecked);
    g.classList.toggle('show', !authUser);
  }
  const PRIVACY_VERSION='2026-12-15'; // 동의 버전(방침 개정 시 갱신)
  function recordConsent(){ try{ localStorage.setItem('flowdo.privacyConsent', JSON.stringify({v:PRIVACY_VERSION, at:new Date().toISOString()})); }catch(_){} }
  function hasConsent(){ try{ return !!localStorage.getItem('flowdo.privacyConsent'); }catch(_){ return false; } }
  // 이미 로그인됐지만 동의 기록이 없는 사용자(기존 세션)에게 동의를 받음
  function maybeRequireConsent(){
    const ov=document.getElementById('consentOverlay'); if(!ov) return;
    ov.classList.toggle('show', !!(authUser && !hasConsent()));
  }
  async function googleLogin(){
    const c=document.getElementById('gate-consent');
    if(c && !c.checked){ alert('개인정보 수집·이용에 동의해 주세요.'); return; }
    recordConsent(); // 수집 전 동의 기록
    if(!supa){ await initSupa(); }
    if(!supa){ alert('로그인 서버에 연결하지 못했습니다. 네트워크를 확인해 주세요.'); return; }
    const {error}=await supa.auth.signInWithOAuth({provider:'google',options:{redirectTo:location.origin+location.pathname}});
    if(error) alert('로그인 실패: '+error.message);
  }
  async function googleLogout(){
    inkClipboard=null;
    authRevision++;
    resetInkSync();
    clearTimeout(syncTimer);
    unsubscribeRealtime();
    try{ localStorage.removeItem('flowdo.lastAuth'); }catch(_){} // 명시적 로그아웃 → 오프라인 그레이스도 해제
    try{ if(supa) await supa.auth.signOut(); }catch(_){}
    authUser=null; updateSyncBadge(); updateAuthGate(); if(currentView==='settings') renderSettings();
  }
  function updateSyncBadge(){
    const b=$('#syncBadge'); if(!b) return;
    if(authUser&&authUser._offline){ b.textContent='오프라인'; b.classList.add('on'); b.classList.remove('err'); return; } // 연결되면 자동 복구·동기화
    b.classList.toggle('err', !!(syncError && supa && syncKey()));
    if(syncError && supa && syncKey()){ b.textContent='⚠ 동기화 오류'; b.classList.add('on'); return; }
    if(supa&&authUser){ b.textContent='Google'; b.classList.add('on'); }
    else if(supa&&syncKey()){ b.textContent='동기화'; b.classList.add('on'); }
    else { b.textContent='로컬'; b.classList.remove('on'); }
  }
  function scheduleSync(){
    if(!supa||!syncKey()||(authUser&&authUser._offline)) return; // 그레이스 중에는 유효 토큰이 없어 업로드가 어차피 거부된다
    const key=syncKey();
    clearTimeout(syncTimer);
    syncTimer=setTimeout(()=>{ if(key===syncKey() && !authUser?._offline) return cloudPush(false); },1200);
  }
  // 실제 저장과 연결 확인에서 같은 버전 검사와 시각 형식을 사용한다.
  function writeCloudRow(client,key,base,data){
    const stamp=new Date(Math.max(Date.now(),(Date.parse(base.stamp)||0)+1)).toISOString();
    const payload={data,updated_at:stamp};
    let query;
    if(base.exists){
      query=client.from('flowdo').update(payload).eq('id',key);
      query=base.stamp==null?query.is('updated_at',null):query.eq('updated_at',base.stamp);
    }else{
      query=client.from('flowdo').upsert({id:key,...payload},{ignoreDuplicates:true});
    }
    return query.select('updated_at').maybeSingle();
  }
  async function checkCloudSync(){
    const client=supa, account=syncKey();
    const active=()=>account && account===syncKey() && client===supa && authUser && !authUser._offline;
    if(!active()) return '로그인 후 다시 시도하세요.';
    const main=await client.from('flowdo').select('updated_at').eq('id',account).maybeSingle();
    if(main.error || !active()) return '계정의 동기화 정보를 읽지 못했습니다.';
    // 사용자 데이터와 스냅샷을 건드리지 않는다. 생성에 성공한 고유 행만 정리한다.
    const id=account+':check:'+crypto.randomUUID();
    const sample=text=>({diaryNotes:[{id:'dn:day:2000-01-01',text,updatedAt:Date.now()}]});
    const created=await writeCloudRow(client,id,{exists:false},sample('확인'));
    if(created.error || !created.data) return '임시 메모를 저장하지 못했습니다. 서버 연결과 쓰기 권한을 확인하세요.';
    let result='동기화 확인 중 연결이 끊어졌습니다.', cleaned=false;
    try{
      if(!active()) throw Error();
      const base={exists:true,stamp:created.data.updated_at};
      const updated=await writeCloudRow(client,id,base,sample('수정'));
      if(updated.error || !updated.data || !active()) throw Error();
      const stale=await writeCloudRow(client,id,base,sample('이전 버전'));
      if(stale.error || stale.data || !active()) throw Error();
      const read=await client.from('flowdo').select('data').eq('id',id).maybeSingle();
      if(read.error || read.data?.data?.diaryNotes?.[0]?.text!=='수정') throw Error();
      result='저장, 수정, 불러오기와 충돌 방지를 확인했습니다.';
    }catch(err){
      result='저장 후 수정, 불러오기 또는 충돌 방지를 확인하지 못했습니다.';
    }finally{
      try{
        const removed=await client.from('flowdo').delete().eq('id',id).select('id').maybeSingle();
        cleaned=!removed.error && removed.data?.id===id;
      }catch(_){}
    }
    return cleaned?result+' 임시 메모를 삭제했습니다.':result+' 임시 메모 삭제를 확인하지 못했습니다.';
  }
  async function cloudPush(manual){
    if(!supa||!syncKey()){ if(manual) alert('먼저 연결(또는 로그인)을 설정하세요.'); return; }
    const key=syncKey(), client=supa, base=syncBase;
    if(authUser?._offline) return;
    if(!base || base.key!==key) return cloudPull(manual);
    const sig=stateSignature(state);
    if(!manual && sig===lastSyncSig) return; // 내용 변화 없으면 네트워크 생략
    try{
      // 두 기기가 같은 행을 편집하면 먼저 반영된 변경을 받은 다음 병합해야 한다.
      // updated_at은 timestamptz다. 기기 시계가 느려도 직전 버전과 다른 ISO 시각을 보낸다.
      const {data,error}=await writeCloudRow(client,key,base,state);
      if(client!==supa || key!==syncKey() || base!==syncBase || authUser?._offline) return;
      if(error) throw error;
      if(!data){
        // 새 행 생성 경합이나 조건 불일치. 입력 중인 DOM은 그대로 두고 다음 동기화 때 다시 읽는다.
        syncBase=null; lastSyncSig=''; deferredPullKey=key;
        scheduleSync();
        return;
      }
      syncBase={key,exists:true,stamp:data.updated_at};
      lastSyncSig=sig; syncError=false; updateSyncBadge();
      if(manual) toast('서버로 올렸습니다.');
    }catch(err){ console.warn('cloudPush 실패',err); syncError=true; updateSyncBadge(); if(manual) alert('업로드 실패: '+(err.message||err)); }
  }
  async function cloudPull(manual){
    if(!supa||!syncKey()){ if(manual) alert('먼저 연결(또는 로그인)을 설정하세요.'); return; }
    const client=supa, key=syncKey(), base=syncBase;
    if(authUser?._offline) return;
    try{
      const {data,error}=await client.from('flowdo').select('data,updated_at').eq('id',key).maybeSingle();
      if(client!==supa || key!==syncKey() || base!==syncBase || authUser?._offline) return;
      if(error) throw error;
      if(!manual && syncBusy()){ deferredPullKey=key; return; }
      deferredPullKey='';
      if(base?.key!==key || base.stamp!==data?.updated_at) lastSyncSig='';
      const received={key,exists:!!data,stamp:data?.updated_at};
      if(syncError){ syncError=false; updateSyncBadge(); }
      if(data&&data.data){
        const remote=migrate(data.data);
        const remoteSig=stateSignature(remote);
        // 갓 시드된 데모 상태(편집 전)면 병합하지 않고 서버로 '교체' — 데모 데이터가 기기마다 합쳐져
        // 중복 생기는 것을 방지(데모는 보존할 사용자 데이터가 아님).
        if(localPristine){ state=remote; localPristine=false; syncBase=received; lastSyncSig=remoteSig; safeSetItem(accountKey(LS_KEY),JSON.stringify(state)); render(); if(manual) toast('서버에서 불러왔습니다.'); return; }
        // 게이트를 updated_at 비교가 아니라 '내용 차이'로 — mergeStates가 항목별 충돌 안전 병합이라
        // 로컬 updatedAt이 더 커도(다른 항목을 최근 수정) 원격의 다른 변경을 병합해야 함.
        const localSig=stateSignature(state);
        if(!manual && remoteSig===localSig){ syncBase=received; lastSyncSig=localSig; return; }
        const merged=mergeStates(state, remote);       // 로컬+서버 항목 단위 병합(손실 방지)
        const mergedSig=stateSignature(merged);
        const localContributed=mergedSig!==remoteSig;
        const changed=mergedSig!==localSig;
        syncBase=received;
        state=merged;
        if(localContributed) state.updatedAt=Date.now();
        safeSetItem(accountKey(LS_KEY),JSON.stringify(state));
        if(changed||manual) render();
        if(localContributed) cloudPush(false);          // 병합본을 서버로 반영(convergence)
        else lastSyncSig=mergedSig;                     // 서버와 동일 → 재업로드 방지
        if(manual) toast(localContributed?'서버 내용과 병합했습니다.':'서버에서 불러왔습니다.');
      } else {
        // 서버에 행이 없음 → 로컬 내용을 올려 행 생성(다른 기기가 받을 수 있도록). 첫 로그인 초기 업로드 누락 방지.
        syncBase=received; lastSyncSig=''; cloudPush(manual);
        if(manual) toast('서버에 데이터가 없어 현재 내용을 올렸습니다.');
      }
    }catch(err){ console.warn(err); if(manual) alert('불러오기 실패: '+(err.message||err)); }
  }
  function toast(msg, undo){ // undo: 실행 취소 콜백(있으면 버튼 표시, 더 오래 유지)
    document.querySelectorAll('.toast').forEach(x=>x.remove()); // 한 번에 하나만(차분)
    const t=el(`<div class="toast">${esc(msg)}${undo?`<button class="toast-undo">실행 취소</button>`:''}</div>`);
    const paper=$('.diary.tools-top .diary-scroll');
    if(paper) t.style.top=paper.getBoundingClientRect().top+8+'px';
    if(undo) t.querySelector('.toast-undo').onclick=()=>{ t.remove(); undo(); };
    document.body.appendChild(t); setTimeout(()=>t.remove(), undo?5000:2200);
  }

  // ---------- Helpers (el·esc·$ 등 순수 헬퍼는 helpers.js) ----------
  // 사이드바 항목에 할 일 카드 드롭 → 상태/프로젝트/태그/오늘 변경
  function makeNavDrop(elem, fn){
    elem.addEventListener('dragover',e=>{e.preventDefault();elem.classList.add('nav-drop');});
    elem.addEventListener('dragleave',e=>{ if(e.target===elem) elem.classList.remove('nav-drop'); });
    elem.addEventListener('drop',e=>{
      e.preventDefault(); elem.classList.remove('nav-drop');
      const id=e.dataTransfer.getData('text/plain'); const t=state.tasks.find(x=>x.id===id);
      if(t){ const due=t.due,status=t.status,todayPrev=t._todayPrev; fn(t); if(todayPrev&&t._todayPrev===todayPrev) clearTodayUndoIfChanged(t,due,status); t.updatedAt=Date.now(); save(); render(); }
    });
  }

  // ---------- Sidebar mobile ----------
  function openSidebar(){ $('#sidebar').classList.add('open'); $('#backdrop').classList.add('show'); }
  function closeSidebar(){ $('#sidebar').classList.remove('open'); $('#backdrop').classList.remove('show'); }

  // ---------- Events ----------
  const navDropActions={
    today:t=>moveTaskToday(t), // 오늘로 끌면 GTD '다음 할일'로 자동 승격, 보드에서 기존 마감일·열 복원 가능
    done:t=>{ if(t.status!=='done'){ t._prev=t.status; t.status='done'; t.completedAt=Date.now(); } },
  };
  document.querySelectorAll('.nav[data-view]').forEach(b=>{
    b.addEventListener('click',()=>setView(b.dataset.view));
    const act=navDropActions[b.dataset.view]; if(act) makeNavDrop(b,act);
  });
  $('#addProjectBtn').onclick=()=>openProject();
  $('#newTaskBtn').onclick=()=>openTask(null);
  $('#menuBtn').onclick=openSidebar;
  document.querySelectorAll('#mobileBar [data-mview]').forEach(b=>b.onclick=()=>setView(b.dataset.mview));
  $('#mobileMenuBtn')?.addEventListener('click',openSidebar);
  $('#pomoMini').onclick=()=>setView('pomodoro');
  $('#backdrop').onclick=closeSidebar;
  $('#taskSaveBtn').onclick=saveTask;
  $('#taskCancelBtn').onclick=closeTask;
  $('#taskDeleteBtn').onclick=()=>{ if(editingId){ delTask(editingId); closeTask(); } };
  $('#projSaveBtn').onclick=saveProject;
  $('#projCancelBtn').onclick=()=>$('#projOverlay').classList.remove('show');
  $('#evSaveBtn').onclick=saveEvent;
  $('#evCancelBtn').onclick=()=>$('#eventOverlay').classList.remove('show');
  $('#evDeleteBtn').onclick=()=>{ if(editingEventId){ const id=editingEventId; $('#eventOverlay').classList.remove('show'); delEvent(id); } };
  $('#p-name').addEventListener('keydown',e=>{ if(isEnterKey(e)){ e.preventDefault(); saveProject(); } });
  $('#ev-freq').onchange=updateEventModalVisibility;
  $('#ev-allday').onchange=updateEventModalVisibility;
  $('#f-add-sub').onclick=addSubtask;
  $('#ev-endmode').onchange=updateEventModalVisibility;
  $('#ev-monthmode').onchange=updateEventModalVisibility;
  document.querySelectorAll('#evDays button').forEach(b=>b.onclick=()=>b.classList.toggle('sel'));
  document.querySelectorAll('#prioPick button').forEach(b=>b.onclick=()=>setPrio(+b.dataset.p));
  document.querySelectorAll('#estChips button').forEach(b=>b.onclick=()=>{ $('#f-estimate').value=b.dataset.est; syncEstChips(); });
  $('#f-estimate')?.addEventListener('input', syncEstChips);
  $('#f-font')?.addEventListener('change', e=>applyItemFont($('#f-title'),{font:e.target.value}));
  $('#ev-font')?.addEventListener('change', e=>applyItemFont($('#ev-title'),{font:e.target.value}));
  document.querySelectorAll('#weightPick button').forEach(b=>b.onclick=()=>setWeight(selectedWeight===b.dataset.w?null:b.dataset.w)); // 재클릭=해제(null)
  document.querySelectorAll('.overlay').forEach(o=>o.addEventListener('click',e=>{if(e.target===o)o.classList.remove('show');}));
  document.addEventListener('keydown',e=>{
    const ae=document.activeElement;
    const typing=!!(ae && (ae.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName||'')));
    const hasModal=!!document.querySelector('.overlay.show');
    const gated=!!document.querySelector('#authGate.show');
    if(e.key==='Escape'){
      if($('.teum-pop')){ closePopMenus(); return; }
      if(hasModal){ closeTask(); $('#projOverlay').classList.remove('show'); $('#eventOverlay').classList.remove('show'); closeGcalConfirm(); return; }
      if(currentView==='diary'){
        if($('.diary-popup')) $('.diary-popup').remove();
        else if($('#sidebar.open')) closeSidebar();
        else if($('.diary.has-lasso')) $('.diary-lasso-done')?.click();
        else if(diaryPen.tool!=='select') $('.diary [data-tool="select"]').click();
        else if(diaryFocus) $('.diary-restore').click();
        return;
      }
      if($('#sidebar.open')){ closeSidebar(); return; }
      if(currentView==='pomodoro' && pomo.running && !pomo.focusDismissed){ pomo.focusDismissed=true; paintPomo(); return; }
      if(currentView==='memo' && editingMemoId){ editingMemoId=null; render(); return; }
      return;
    }
    if((e.metaKey||e.ctrlKey)&&e.key==='Enter'){
      if($('#taskOverlay').classList.contains('show')) saveTask();
      else if($('#projOverlay').classList.contains('show')) saveProject();
      else if($('#eventOverlay').classList.contains('show')) saveEvent();
      return;
    }
    if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'&&!hasModal&&!gated){
      e.preventDefault(); setView('search'); requestAnimationFrame(()=>$('#searchInput')?.focus()); return;
    }
    if(currentView==='diary'&&!typing&&!hasModal&&!gated){
      const k=e.key.toLowerCase();
      if((e.metaKey||e.ctrlKey)&&k==='z'){
        e.preventDefault();
        const btn=$('.diary [data-tool="'+(e.shiftKey?'redo':'undo')+'"]');
        if(btn&&!btn.disabled) btn.click();
        return;
      }
      if((e.metaKey||e.ctrlKey)&&k==='c'&&$('.diary.has-lasso')){
        e.preventDefault(); $('.diary-lasso-copy')?.click(); return;
      }
      if((e.metaKey||e.ctrlKey)&&k==='v'){
        const pBtn=$('.diary-lasso-paste');
        if(pBtn&&!pBtn.disabled){ e.preventDefault(); pBtn.click(); return; }
      }
      if((e.key==='Delete'||e.key==='Backspace')&&!e.metaKey&&!e.ctrlKey&&!e.altKey){
        if($('.diary.has-lasso')){ e.preventDefault(); $('.diary-lasso-delete')?.click(); return; }
        const rm=$('.diary-sticker-edit [data-remove]');
        if(rm){ e.preventDefault(); rm.click(); return; }
      }
    }
    if(e.metaKey||e.ctrlKey||e.altKey||typing||hasModal||gated) return;
    if(e.code==='Space' && currentView==='pomodoro'){ e.preventDefault(); togglePomo(); return; }
    if(e.key==='/' && !(currentView==='diary'&&isWriting())){
      e.preventDefault(); setView('search'); requestAnimationFrame(()=>$('#searchInput')?.focus()); return;
    }
    if(e.key==='n' && !(currentView==='diary'&&isWriting())){ e.preventDefault(); openTask(null); }
  });

  // ---------- Service worker ----------
  if('serviceWorker' in navigator){ navigator.serviceWorker.register('service-worker.js').catch(()=>{}); }

  // ---------- Boot ----------
  const gateBtn=document.getElementById('gate-google');
  if(gateBtn) gateBtn.onclick=googleLogin;
  const gateConsent=document.getElementById('gate-consent');
  if(gateConsent && gateBtn) gateConsent.onchange=()=>{ gateBtn.disabled=!gateConsent.checked; };
  { const ag=document.getElementById('consent-agree'), lo=document.getElementById('consent-logout');
    if(ag) ag.onclick=()=>{ recordConsent(); maybeRequireConsent(); };
    if(lo) lo.onclick=()=>{ googleLogout(); maybeRequireConsent(); }; }
  // PWA 설치 프롬프트 캡처 (Chromium 계열)
  window.addEventListener('beforeinstallprompt', e=>{ e.preventDefault(); deferredInstall=e; if(currentView==='settings') renderSettings(); });
  window.addEventListener('appinstalled', ()=>{ deferredInstall=null; toast('앱이 설치되었습니다.'); if(currentView==='settings') renderSettings(); });

  // 첫 실행은 사용 가이드, 이후엔 마지막으로 본 화면(없으면 오늘)
  const lastView = localStorage.getItem('flowdo.lastview');
  // 사용자가 업데이트를 적용한 탭에서만 한 번 설정으로 돌아간다.
  let checkUpdate=false;
  try{
    checkUpdate=sessionStorage.getItem('flowdo.checkUpdate')==='1';
    if(checkUpdate) sessionStorage.removeItem('flowdo.checkUpdate');
  }catch(_){}
  if(!localStorage.getItem('flowdo.guideSeen')) setView('guide');
  else if(checkUpdate){
    setView('settings');
    requestAnimationFrame(()=>$('#appVersion')?.scrollIntoView?.({block:'center'}));
  }
  else setView(RESTORABLE_VIEWS.has(lastView) ? lastView : (LEGACY_GTD_VIEWS.has(lastView) ? 'gtdboard' : 'today'));
  updateAuthGate();
  startReminderLoop();
  if(!localPristine) archiveSweep(); // 데이터 다이어트: 부팅 시 1회(첫 동기화 전 데모/빈 상태는 제외)
  if(cloud.url&&cloud.key) initSupa();
  // 다른 기기의 변경을 가져오기 위한 재동기화(pull). 앱이 떠 있어도 최신화.
  // 편집/모달 중에는 보류 — 병합 render가 작업 중 입력을 끊지 않도록.
  function syncBusy(){
    if(currentView==='diary' && (diaryGesture || $('.diary-popup,.diary.zooming'))) return true;
    if(editingMemoId || document.querySelector('#taskOverlay.show, #eventOverlay.show, #projOverlay.show')) return true;
    // 입력 중엔 동기화 render로 DOM을 갈아엎지 않는다 — 특히 설정의 규칙 키워드(한글 IME 조합) 입력이 날아가는 것 방지.
    const ae=document.activeElement;
    if(ae && (ae.isContentEditable || /^(INPUT|SELECT|TEXTAREA)$/.test(ae.tagName||''))) return true;
    return false;
  }
  if(typeof window!=='undefined') window.syncBusy=syncBusy; // 테스트에서 편집 중 동기화 보류 가드 검증용
  function maybePull(){
    requestInkSync();
    if(supa && authUser && !authUser._offline && syncKey() && !syncBusy()){
      cloudPull(false);
      if(gcalCache.connected && Date.now()-(gcalCache.syncedAt||0)>5*60*1000) syncGoogleCalendars(false);
    }
  }
  window.addEventListener('storage',e=>{
    if(authUser && e.key===inkSyncPrefix+authUser.id){ resetInkSync(); requestInkSync(); }
  });
  window.addEventListener('offline',inkStatus);
  // 편집이 끝난 다음 이벤트 루프에서만 보류 중인 동기화를 재개한다.
  function resumePull(){
    if(deferredPullKey) setTimeout(()=>{
      if(deferredPullKey && deferredPullKey===syncKey() && !syncBusy()){ deferredPullKey=''; maybePull(); }
    },0);
  }
  for(const type of ['focusout','pointerup','pointercancel','click','keyup']) document.addEventListener(type,resumePull);
  // 실시간 동기화: 내 행(flowdo:id) 변경을 구독 → 즉시 maybePull(검증된 병합 경로 재사용). 폴링은 백업으로 유지.
  function subscribeRealtime(){
    if(!supa) return;
    try{ if(rtChannel){ supa.removeChannel(rtChannel); rtChannel=null; } }catch(_){}
    const key=syncKey(); if(!key) return;
    try{
      rtChannel=supa.channel('teum-sync')
        .on('postgres_changes', {event:'*', schema:'public', table:'flowdo', filter:'id=eq.'+key}, ()=>{ maybePull(); })
        .subscribe();
    }catch(err){ console.warn('Realtime 구독 실패',err); }
  }
  function unsubscribeRealtime(){ try{ if(rtChannel&&supa) supa.removeChannel(rtChannel); }catch(_){} rtChannel=null; }
  document.addEventListener('visibilitychange', ()=>{ if(document.visibilityState==='visible') maybePull(); });
  window.addEventListener('focus', maybePull);
  window.addEventListener('online', ()=>{ if(authUser&&authUser._offline) recoverSession(); else maybePull(); }); // 복귀 시 세션 복구 → 자동 동기화
  setInterval(()=>{ if(authUser&&authUser._offline){ if(navigator.onLine) recoverSession(); } else maybePull(); }, 45000); // 주기적 폴링(그레이스면 세션 복구 시도)
  // 세션 확인이 지연되면(느린 네트워크 등) 로그인 버튼이라도 보여줌
  setTimeout(()=>{ if(!authChecked){ offlineGrace(); authChecked=true; updateAuthGate(); updateSyncBadge(); } }, 7000);

})();
