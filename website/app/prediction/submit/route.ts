import { NextRequest } from 'next/server';
import { checkRateLimit } from '@/lib/rateLimit';

const headers = {'Cache-Control':'no-store','Referrer-Policy':'no-referrer'};
const fail = (status:number) => new Response(null,{status,headers});

export function GET() {
  try {
    // Only return the public RSA parameters, even if a private key is pasted here.
    const {n,e,kty} = JSON.parse(process.env.PREDICTION_PUBLIC_JWK || '');
    if (!n || !e || kty!=='RSA') return fail(503);
    return Response.json({n,e,kty},{headers});
  } catch {return fail(503)}
}

export async function POST(request: NextRequest) {
  const local = process.env.NODE_ENV === 'development';
  const endpoint = process.env.PREDICTION_API_URL?.trim() || (local ? 'http://127.0.0.1:8011' : '');
  const token = process.env.PREDICTION_SERVICE_TOKEN;
  if (!endpoint || !token || token.length<32) return fail(503);
  if (request.headers.get('origin') !== request.nextUrl.origin &&
      !(local && request.headers.get('origin') === 'http://'+request.headers.get('host'))) return fail(403);
  if (request.headers.get('content-type') !== 'application/jose') return fail(415);
  const ip=request.headers.get('x-vercel-forwarded-for') || request.headers.get('x-real-ip') || 'local';
  if (!checkRateLimit('predict:'+ip,20,60000).success) return fail(429);
  const reader=request.body?.getReader();
  if (!reader) return fail(400);
  try {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:' && !(local && url.protocol==='http:' &&
      ['localhost','127.0.0.1'].includes(url.hostname))) return fail(503);
    let body='';
    const decoder=new TextDecoder();
    while (true) {
      const {done,value}=await reader.read();
      if (done) break;
      if (body.length+value.length>8192) {await reader.cancel();return fail(413)}
      body+=decoder.decode(value);
    }
    if (!/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+){4}$/.test(body)) return fail(400);
    const res = await fetch(new URL('/api/predict',url.origin), {
      method:'POST',body,headers:{'Content-Type':'application/jose',Authorization:'Bearer '+token},
      cache:'no-store',redirect:'error',signal:AbortSignal.timeout(45000)});
    if (!res.ok || res.headers.get('content-type')!=='application/jose') return fail(res.status===422?422:502);
    return new Response(res.body,{headers:{...headers,'Content-Type':'application/jose'}});
  } catch {return fail(502)}
}
