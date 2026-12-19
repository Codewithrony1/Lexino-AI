import { NextRequest, NextResponse } from 'next/server';
import { timingSafeEqual } from 'node:crypto';

// This dashboard is a local management tool, separate from the hosted owner panel.
export function proxy(req: NextRequest) {
  const host = req.headers.get('host');
  const secret = process.env.ADMIN_SECRET_KEY;
  if (process.env.LEXINO_LOCAL_ADMIN !== '1' || !secret || !host || !/^(localhost|127\.0\.0\.1):\d+$/.test(host))
    return new NextResponse(null, {status:403});
  if (req.method !== 'GET' && req.headers.get('origin') !== 'http://' + host)
    return new NextResponse(null, {status:403});
  const expected = Buffer.from('Basic ' + Buffer.from('admin:' + secret).toString('base64'));
  const actual = Buffer.from(req.headers.get('authorization') || '');
  if (actual.length !== expected.length || !timingSafeEqual(actual,expected))
    return new NextResponse(null, {status:401, headers:{'WWW-Authenticate':'Basic realm="Lexino Admin"'}});
  const res = NextResponse.next();
  res.headers.set('Cache-Control','private, no-store');
  res.headers.set('X-Frame-Options','DENY');
  return res;
}

export const config = {matcher: ['/','/status/:path*','/api/:path*']};
