// 틈(TEUM) Supabase Edge Function — Google Calendar 조회 및 '틈' 전용 캘린더 단일 일정 내보내기
// 필요 시크릿: GOOGLE_CALENDAR_CLIENT_SECRET (선택: GOOGLE_CALENDAR_CLIENT_ID — 미지정 시 틈 기본 Web OAuth Client 사용)
// 자동 주입 환경변수: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY
// 권한 분리:
//  - calendar.readonly: 연결한 구글 계정의 여러 캘린더(반복 수업 포함) 조회 전용 (원본 수정·삭제 불가)
//  - calendar.app.created: 틈이 생성한 전용 보조 캘린더('틈 (TEUM)')의 일정만 생성·수정·삭제
// 버전 비교: 업데이트·삭제 시 If-Match(etag)로 구글 측 선행 수정을 감지해 덮어쓰기 충돌(409)을 반환한다.

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const DEFAULT_CLIENT_ID = '783275422281-diho6t9cr6lcit4iitflq3bkr29jvti3.apps.googleusercontent.com';

const SCOPES = [
  'openid',
  'email',
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/calendar.app.created',
].join(' ');

const TEUM_CALENDAR_SUMMARY = '틈 (TEUM)';

function jsonResponse(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8' },
  });
}

async function verifyUser(supabaseUrl: string, anonKey: string, authHeader: string) {
  if (!authHeader.startsWith('Bearer ')) return null;
  const res = await fetch(`${supabaseUrl}/auth/v1/user`, {
    headers: { Authorization: authHeader, apikey: anonKey },
  });
  if (!res.ok) return null;
  return await res.json();
}

async function checkPostgrestTableError(res: Response) {
  if (res.ok) return;
  const txt = await res.text().catch(() => '');
  if (res.status === 404 || txt.includes('PGRST205') || txt.includes('42P01') || txt.includes('flowdo_google_tokens')) {
    throw new Error('DB_TABLE_MISSING');
  }
  throw new Error(`DB_HTTP_${res.status}`);
}

async function readTokenRow(supabaseUrl: string, serviceKey: string, userId: string) {
  const res = await fetch(
    `${supabaseUrl}/rest/v1/flowdo_google_tokens?user_id=eq.${encodeURIComponent(userId)}&select=*`,
    { headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` } }
  );
  await checkPostgrestTableError(res);
  const rows = await res.json();
  return Array.isArray(rows) && rows[0] ? rows[0] : null;
}

async function writeTokenRow(supabaseUrl: string, serviceKey: string, row: Record<string, unknown>) {
  const res = await fetch(`${supabaseUrl}/rest/v1/flowdo_google_tokens`, {
    method: 'POST',
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      'Content-Type': 'application/json',
      Prefer: 'resolution=merge-duplicates',
    },
    body: JSON.stringify({ ...row, updated_at: new Date().toISOString() }),
  });
  await checkPostgrestTableError(res);
}

async function deleteTokenRow(supabaseUrl: string, serviceKey: string, userId: string) {
  const res = await fetch(
    `${supabaseUrl}/rest/v1/flowdo_google_tokens?user_id=eq.${encodeURIComponent(userId)}`,
    { method: 'DELETE', headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` } }
  );
  await checkPostgrestTableError(res);
}

async function ensureAccessToken(
  row: Record<string, unknown>,
  clientId: string,
  clientSecret: string,
  supabaseUrl: string,
  serviceKey: string
) {
  const expiresAt = Number(row.expires_at || 0);
  if (typeof row.access_token === 'string' && row.access_token && Date.now() + 60_000 < expiresAt) {
    return row.access_token;
  }
  const refresh = String(row.refresh_token || '');
  if (!refresh) throw new Error('REAUTH_REQUIRED');
  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refresh,
      grant_type: 'refresh_token',
    }),
  });
  if (!tokenRes.ok) throw new Error('REAUTH_REQUIRED');
  const tokenData = await tokenRes.json();
  const nextAccess = String(tokenData.access_token || '');
  const nextExpires = Date.now() + Number(tokenData.expires_in || 3600) * 1000;
  await writeTokenRow(supabaseUrl, serviceKey, {
    ...row,
    access_token: nextAccess,
    expires_at: nextExpires,
  });
  return nextAccess;
}

async function ensureTeumCalendar(
  accessToken: string,
  row: Record<string, unknown>,
  supabaseUrl: string,
  serviceKey: string
) {
  let calId = typeof row.teum_calendar_id === 'string' ? row.teum_calendar_id : '';
  if (calId) {
    const check = await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calId)}`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    if (check.ok) {
      const existing = await check.json();
      if (!existing.deleted) return calId;
    }
  }
  // 재연결 후에도 이전에 앱이 만든 '틈 (TEUM)' 전용 캘린더가 있으면 중복 생성하지 않고 재사용한다.
  const listRes = await fetch('https://www.googleapis.com/calendar/v3/users/me/calendarList', {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (listRes.ok) {
    const listData = await listRes.json();
    const candidates = (listData.items || []).filter(
      (c: Record<string, unknown>) =>
        !c.deleted && !c.primary && c.accessRole === 'owner' && c.summary === TEUM_CALENDAR_SUMMARY
    );
    for (const cand of candidates) {
      const candId = String(cand.id || '');
      if (!candId) continue;
      const probe = await fetch(
        `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(candId)}`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      if (probe.ok) {
        await writeTokenRow(supabaseUrl, serviceKey, { ...row, teum_calendar_id: candId });
        return candId;
      }
    }
  }
  const created = await fetch('https://www.googleapis.com/calendar/v3/calendars', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      summary: TEUM_CALENDAR_SUMMARY,
      description: '틈(TEUM)에서 내보낸 일정 전용 캘린더입니다.',
    }),
  });
  if (!created.ok) throw new Error('CALENDAR_CREATE_FAILED');
  const cal = await created.json();
  calId = String(cal.id);
  await writeTokenRow(supabaseUrl, serviceKey, { ...row, teum_calendar_id: calId });
  return calId;
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405);

  const supabaseUrl = (Deno.env.get('SUPABASE_URL') || '').replace(/\/$/, '');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') || '';
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  const clientId = Deno.env.get('GOOGLE_CALENDAR_CLIENT_ID') || DEFAULT_CLIENT_ID;
  const clientSecret = Deno.env.get('GOOGLE_CALENDAR_CLIENT_SECRET') || '';

  if (!supabaseUrl || !anonKey || !serviceKey || !clientId || !clientSecret) {
    return jsonResponse({ error: 'Google Calendar integration not configured', code: 'SECRET_MISSING' }, 503);
  }

  const user = await verifyUser(supabaseUrl, anonKey, req.headers.get('Authorization') || '');
  if (!user?.id) return jsonResponse({ error: 'Unauthorized' }, 401);

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON' }, 400);
  }

  const action = String(body.action || '');

  try {
    if (action === 'auth_url') {
      // 테이블 생성 여부를 연결 시작 전에 미리 확인해 OAuth 왕복 후 실패하는 일을 방지한다.
      await readTokenRow(supabaseUrl, serviceKey, user.id);
      const redirectUri = String(body.redirectUri || '');
      const state = String(body.state || '');
      if (!redirectUri.startsWith('http')) return jsonResponse({ error: 'Invalid redirectUri' }, 400);
      const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: SCOPES,
        access_type: 'offline',
        include_granted_scopes: 'true',
        prompt: 'consent select_account',
        state,
      });
      return jsonResponse({ url: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}` });
    }

    if (action === 'exchange_code') {
      const code = String(body.code || '');
      const redirectUri = String(body.redirectUri || '');
      if (!code || !redirectUri) return jsonResponse({ error: 'Missing code or redirectUri' }, 400);
      const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
        }),
      });
      if (!tokenRes.ok) {
        const errBody = await tokenRes.text().catch(() => '');
        return jsonResponse({ error: 'OAuth token exchange failed', detail: errBody.slice(0, 200) }, 400);
      }
      const tokens = await tokenRes.json();
      const accessToken = String(tokens.access_token || '');
      const uRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      const uInfo = uRes.ok ? await uRes.json() : {};
      const prev = await readTokenRow(supabaseUrl, serviceKey, user.id);
      const nextEmail = String(uInfo.email || prev?.google_email || '');
      const sameAccount = prev?.google_email && prev.google_email === nextEmail;
      await writeTokenRow(supabaseUrl, serviceKey, {
        user_id: user.id,
        google_email: nextEmail,
        access_token: accessToken,
        refresh_token: String(tokens.refresh_token || (sameAccount ? prev?.refresh_token : '') || ''),
        expires_at: Date.now() + Number(tokens.expires_in || 3600) * 1000,
        teum_calendar_id: sameAccount ? (prev?.teum_calendar_id || null) : null,
      });
      return jsonResponse({ connected: true, email: nextEmail });
    }

    const row = await readTokenRow(supabaseUrl, serviceKey, user.id);
    if (!row) {
      if (action === 'disconnect') return jsonResponse({ connected: false });
      return jsonResponse({ connected: false, calendars: [], events: [] });
    }

    if (action === 'disconnect') {
      if (typeof row.access_token === 'string' && row.access_token) {
        fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(row.access_token)}`, {
          method: 'POST',
        }).catch(() => {});
      }
      await deleteTokenRow(supabaseUrl, serviceKey, user.id);
      return jsonResponse({ connected: false });
    }

    let accessToken: string;
    try {
      accessToken = await ensureAccessToken(row, clientId, clientSecret, supabaseUrl, serviceKey);
    } catch (e) {
      if (e instanceof Error && e.message === 'DB_TABLE_MISSING') throw e;
      return jsonResponse({ connected: false, reauthRequired: true }, 401);
    }

    if (action === 'sync') {
      const listRes = await fetch('https://www.googleapis.com/calendar/v3/users/me/calendarList', {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!listRes.ok) {
        const errTxt = await listRes.text().catch(() => '');
        if (listRes.status === 403 && (errTxt.includes('accessNotConfigured') || errTxt.includes('SERVICE_DISABLED'))) {
          return jsonResponse({ error: 'Google Calendar API not enabled', code: 'CALENDAR_API_DISABLED' }, 502);
        }
        return jsonResponse({ error: 'Failed to load calendarList' }, 502);
      }
      const listData = await listRes.json();
      const teumCalId = typeof row.teum_calendar_id === 'string' ? row.teum_calendar_id : '';
      const calendars = (listData.items || [])
        .filter((c: Record<string, unknown>) => !c.deleted)
        .map((c: Record<string, unknown>) => ({
          id: String(c.id),
          summary: String(c.summaryOverride || c.summary || '캘린더'),
          backgroundColor: String(c.backgroundColor || '#4f6da3'),
          primary: Boolean(c.primary),
          appCreated: Boolean(teumCalId && c.id === teumCalId) || c.summary === TEUM_CALENDAR_SUMMARY,
        }));

      const requestedIds = Array.isArray(body.selectedIds)
        ? body.selectedIds.filter((x): x is string => typeof x === 'string')
        : calendars
            .filter((c: { primary: boolean; appCreated: boolean }) => c.primary && !c.appCreated)
            .map((c: { id: string }) => c.id);
      const timeMin =
        typeof body.timeMin === 'string' ? body.timeMin : new Date(Date.now() - 35 * 86400_000).toISOString();
      const timeMax =
        typeof body.timeMax === 'string' ? body.timeMax : new Date(Date.now() + 95 * 86400_000).toISOString();

      const events: Array<Record<string, unknown>> = [];
      for (const calId of requestedIds) {
        if (teumCalId && calId === teumCalId) continue;
        const calMeta = calendars.find((c: { id: string }) => c.id === calId);
        if (!calMeta || calMeta.appCreated) continue;
        const params = new URLSearchParams({
          singleEvents: 'true',
          orderBy: 'startTime',
          timeMin,
          timeMax,
          maxResults: '250',
        });
        const evRes = await fetch(
          `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calId)}/events?${params.toString()}`,
          { headers: { Authorization: `Bearer ${accessToken}` } }
        );
        if (!evRes.ok) continue;
        const evData = await evRes.json();
        for (const item of evData.items || []) {
          events.push({
            ...item,
            calendarId: calId,
            calendarName: calMeta.summary,
            backgroundColor: calMeta.backgroundColor,
          });
        }
      }

      return jsonResponse({
        connected: true,
        email: String(row.google_email || ''),
        teumCalendarId: teumCalId || null,
        calendars,
        events,
      });
    }

    if (action === 'upsert_event') {
      const resource = body.resource as Record<string, unknown> | null;
      if (!resource || typeof resource !== 'object') return jsonResponse({ error: 'Invalid resource' }, 400);
      const calId = await ensureTeumCalendar(accessToken, row, supabaseUrl, serviceKey);
      const eventId = typeof body.eventId === 'string' ? body.eventId : '';
      const expectedEtag = typeof body.expectedEtag === 'string' ? body.expectedEtag : '';
      const force = Boolean(body.force);

      if (!eventId) {
        const ins = await fetch(
          `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calId)}/events`,
          {
            method: 'POST',
            headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(resource),
          }
        );
        if (!ins.ok) return jsonResponse({ error: 'Failed to create Google event' }, 502);
        const created = await ins.json();
        return jsonResponse({ calendarId: calId, event: created });
      }

      if (!force && expectedEtag) {
        const currentRes = await fetch(
          `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calId)}/events/${encodeURIComponent(eventId)}`,
          { headers: { Authorization: `Bearer ${accessToken}` } }
        );
        if (currentRes.status === 404) {
          return jsonResponse({ conflict: true, reason: 'deleted_remotely', remoteEvent: null }, 409);
        }
        if (currentRes.ok) {
          const remoteEvent = await currentRes.json();
          if (remoteEvent.status === 'cancelled') {
            return jsonResponse({ conflict: true, reason: 'deleted_remotely', remoteEvent }, 409);
          }
          if (remoteEvent.etag && remoteEvent.etag !== expectedEtag) {
            return jsonResponse({ conflict: true, reason: 'etag_mismatch', remoteEvent }, 409);
          }
        }
      }

      const upd = await fetch(
        `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calId)}/events/${encodeURIComponent(eventId)}`,
        {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
            ...(!force && expectedEtag ? { 'If-Match': expectedEtag } : {}),
          },
          body: JSON.stringify(resource),
        }
      );
      if (upd.status === 412) {
        const latestRes = await fetch(
          `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calId)}/events/${encodeURIComponent(eventId)}`,
          { headers: { Authorization: `Bearer ${accessToken}` } }
        );
        const remoteEvent = latestRes.ok ? await latestRes.json() : null;
        return jsonResponse({ conflict: true, reason: 'etag_mismatch', remoteEvent }, 409);
      }
      if (upd.status === 404 && force) {
        const recreated = await fetch(
          `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calId)}/events`,
          {
            method: 'POST',
            headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(resource),
          }
        );
        if (!recreated.ok) return jsonResponse({ error: 'Failed to recreate Google event' }, 502);
        return jsonResponse({ calendarId: calId, event: await recreated.json() });
      }
      if (!upd.ok) return jsonResponse({ error: 'Failed to update Google event' }, 502);
      return jsonResponse({ calendarId: calId, event: await upd.json() });
    }

    if (action === 'delete_event') {
      const calId =
        typeof body.calendarId === 'string' && body.calendarId ? body.calendarId : String(row.teum_calendar_id || '');
      const eventId = typeof body.eventId === 'string' ? body.eventId : '';
      const expectedEtag = typeof body.expectedEtag === 'string' ? body.expectedEtag : '';
      const force = Boolean(body.force);
      if (!calId || !eventId) return jsonResponse({ deleted: true });

      if (!force && expectedEtag) {
        const currentRes = await fetch(
          `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calId)}/events/${encodeURIComponent(eventId)}`,
          { headers: { Authorization: `Bearer ${accessToken}` } }
        );
        if (currentRes.ok) {
          const remoteEvent = await currentRes.json();
          if (remoteEvent.status !== 'cancelled' && remoteEvent.etag && remoteEvent.etag !== expectedEtag) {
            return jsonResponse({ conflict: true, reason: 'etag_mismatch', remoteEvent }, 409);
          }
        }
      }

      const del = await fetch(
        `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calId)}/events/${encodeURIComponent(eventId)}`,
        { method: 'DELETE', headers: { Authorization: `Bearer ${accessToken}` } }
      );
      if (!del.ok && del.status !== 404 && del.status !== 410) {
        return jsonResponse({ error: 'Failed to delete Google event' }, 502);
      }
      return jsonResponse({ deleted: true });
    }

    return jsonResponse({ error: 'Unknown action' }, 400);
  } catch (err) {
    if (err instanceof Error && err.message === 'DB_TABLE_MISSING') {
      return jsonResponse({ error: 'flowdo_google_tokens table missing', code: 'DB_TABLE_MISSING' }, 503);
    }
    return jsonResponse({ error: 'Internal server error' }, 500);
  }
});
