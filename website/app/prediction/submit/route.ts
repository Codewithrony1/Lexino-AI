import { NextRequest } from 'next/server';
import { checkRateLimit } from '@/lib/rateLimit';
import { createHmac, randomUUID } from 'node:crypto';

const headers = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
const fail = (status: number) => new Response(null, { status, headers });

export function GET() {
  try {
    // Only return the public RSA parameters, even if a private key is pasted here.
    const { n, e, kty } = JSON.parse(process.env.PREDICTION_PUBLIC_JWK || '');
    if (!n || !e || kty !== 'RSA') return fail(503);
    return Response.json({ n, e, kty }, { headers });
  } catch {
    return fail(503);
  }
}

export async function POST(request: NextRequest) {
  const local = process.env.NODE_ENV === 'development';
  const endpoint = process.env.PREDICTION_API_URL?.trim() || (local ? 'http://127.0.0.1:8011' : '');
  const token = process.env.PREDICTION_SERVICE_TOKEN;
  if (!endpoint || !token || token.length < 32) return fail(503);
  if (
    request.headers.get('origin') !== request.nextUrl.origin &&
    !(local && request.headers.get('origin') === 'http://' + request.headers.get('host'))
  ) {
    return fail(403);
  }
  if (request.headers.get('content-type') !== 'application/jose') return fail(415);
  const ip = request.headers.get('x-vercel-forwarded-for')?.split(',')[0].trim()
    || request.headers.get('x-real-ip')?.trim()
    || 'local';
  if (!checkRateLimit('predict:' + ip, 20, 60000).success) return fail(429);

  let owner = '';
  let previewCookie = '';
  let allowChat = false;
  const account = request.headers.get('x-prediction-account');
  if (account) {
    if (local && account === 'preview' && ['localhost', '127.0.0.1'].includes(request.nextUrl.hostname)) {
      const cookie = request.cookies.get('predict_preview')?.value;
      const id = cookie || randomUUID();
      if (!cookie) previewCookie = 'predict_preview=' + id + '; HttpOnly; SameSite=Strict; Max-Age=2592000; Path=/prediction/submit';
      owner = 'preview:' + id;
      allowChat = true;
    } else {
      const { auth } = await import('@/lib/firebaseServer');
      const { userId } = await auth();
      if (!userId || encodeURIComponent(userId) !== account) return fail(401);
      owner = 'firebase:' + userId;
      allowChat = true;
    }
  } else {
    // Allow authenticated sessions without x-prediction-account to use chat too, never anonymous callers.
    try {
      const { auth } = await import('@/lib/firebaseServer');
      const { userId } = await auth();
      if (userId) allowChat = true;
    } catch {}
  }

  const reader = request.body?.getReader();
  if (!reader) return fail(400);
  try {
    const url = new URL(endpoint);
    if (
      url.protocol !== 'https:' &&
      !(local && url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))
    ) {
      return fail(503);
    }
    let body = '';
    const decoder = new TextDecoder();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (body.length + value.length > 8192) {
        await reader.cancel();
        return fail(413);
      }
      body += decoder.decode(value);
    }
    if (!/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+){4}$/.test(body)) return fail(400);

    const res = await fetch(new URL('/api/predict', url.origin), {
      method: 'POST',
      body,
      headers: {
        'Content-Type': 'application/jose',
        Authorization: 'Bearer ' + token,
        ...(owner ? { 'x-prediction-owner': createHmac('sha256', token).update(owner).digest('hex') } : {}),
        ...(allowChat ? { 'x-prediction-allow-chat': '1' } : {}),
      },
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(45000),
    });

    if (!res.ok || res.headers.get('content-type') !== 'application/jose') {
      return fail([401, 403, 409, 422, 429].includes(res.status) ? res.status : 502);
    }

    // Cap upstream response body size (64 KB)
    const respBytes = await res.arrayBuffer();
    if (respBytes.byteLength > 65536) return fail(502);

    return new Response(respBytes, {
      headers: {
        ...headers,
        'Content-Type': 'application/jose',
        ...(previewCookie ? { 'Set-Cookie': previewCookie } : {}),
      },
    });
  } catch {
    return fail(502);
  }
}
