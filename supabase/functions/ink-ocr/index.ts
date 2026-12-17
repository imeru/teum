// 틈(TEUM) Supabase Edge Function — 선택한 다이어리 손글씨 인식(OCR)
// 배포: supabase secrets set GOOGLE_VISION_API_KEY=... && supabase functions deploy ink-ocr
// 원칙: 사용자가 올가미로 선택해 인식을 요청한 필기 크롭 PNG만 처리하며, 이미지를 저장하거나 로그에 남기지 않는다.

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function jsonResponse(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8' },
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405);

  const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
  const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY') || '';
  const visionKey = Deno.env.get('GOOGLE_VISION_API_KEY') || '';
  if (!visionKey) return jsonResponse({ error: 'OCR not configured' }, 503);

  // 로그인한 사용자 토큰 검증 (무단 외부 호출 및 쿼터 소진 방지)
  const authHeader = req.headers.get('Authorization') || '';
  if (!authHeader.startsWith('Bearer ') || !supabaseUrl || !supabaseAnonKey) {
    return jsonResponse({ error: 'Unauthorized' }, 401);
  }
  const userRes = await fetch(`${supabaseUrl.replace(/\/$/, '')}/auth/v1/user`, {
    headers: { Authorization: authHeader, apikey: supabaseAnonKey },
  });
  if (!userRes.ok) return jsonResponse({ error: 'Unauthorized' }, 401);

  let payload: { image?: unknown; languageHints?: unknown };
  try {
    payload = await req.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON' }, 400);
  }

  const image = typeof payload.image === 'string' ? payload.image : '';
  const prefix = 'data:image/png;base64,';
  if (!image.startsWith(prefix) || image.length > 700_000) {
    return jsonResponse({ error: 'Invalid image payload' }, 400);
  }
  const content = image.slice(prefix.length);
  if (!/^[A-Za-z0-9+/]+=*$/.test(content)) {
    return jsonResponse({ error: 'Invalid base64 image' }, 400);
  }

  const hints = Array.isArray(payload.languageHints)
    ? payload.languageHints.filter((x): x is string => typeof x === 'string' && /^[a-z-]{2,8}$/i.test(x)).slice(0, 4)
    : ['ko', 'en'];

  const visionRes = await fetch(`https://vision.googleapis.com/v1/images:annotate?key=${encodeURIComponent(visionKey)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      requests: [
        {
          image: { content },
          features: [{ type: 'DOCUMENT_TEXT_DETECTION', maxResults: 1 }],
          imageContext: { languageHints: hints.length ? hints : ['ko', 'en'] },
        },
      ],
    }),
  });

  if (!visionRes.ok) {
    return jsonResponse({ error: 'OCR upstream failure' }, 502);
  }
  const visionData = await visionRes.json();
  const text =
    visionData?.responses?.[0]?.fullTextAnnotation?.text ||
    visionData?.responses?.[0]?.textAnnotations?.[0]?.description ||
    '';

  return jsonResponse({ text: String(text).trim() });
});
