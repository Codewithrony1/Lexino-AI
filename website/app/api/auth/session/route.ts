import { sameOrigin } from '@/lib/authOrigin';
import { NextRequest, NextResponse } from 'next/server';
import { firebaseAdmin, sessionName, currentUser } from '@/lib/firebaseServer';

export async function GET() {
  const u = await currentUser();
  return NextResponse.json(u && { firstName:u.firstName, fullName:u.username,
    emailAddresses:u.emailAddresses, imageUrl:u.imageUrl }, {headers:{'Cache-Control':'private, no-store'}});
}

async function session(req: NextRequest) {
  if (!sameOrigin(req)) return new Response(null,{status:403});
  const logout = req.method === 'DELETE';
  const maxAge = logout ? 0 : 7 * 86400;
  let value = '';
  try {
    if (!logout) {
      const { token } = await req.json();
      const admin = firebaseAdmin();
      const decoded = await admin.verifyIdToken(token,true);
      if (!decoded.email_verified || !decoded.email || Date.now()/1000 - decoded.auth_time > 300)
        return new Response(null,{status:401});
      value = await admin.createSessionCookie(token,{expiresIn:maxAge*1000});
    }
  } catch { return new Response(null,{status:401}); }
  const res = NextResponse.json({ok:true});
  const host = req.nextUrl.hostname;
  const options = {path:'/', sameSite:'lax' as const, secure:req.headers.get('origin')?.startsWith('https://'),
    domain: /(^|\.)lexinoai\.in$/.test(host) ? 'lexinoai.in' : undefined, maxAge};
  res.cookies.set(sessionName,value,{...options,httpOnly:true});
  res.cookies.set('lexino_active',logout?'':'1',options);
  return res;
}
export { session as POST, session as DELETE };

export async function PATCH(req: NextRequest) {
  if (!sameOrigin(req))
    return new Response(null,{status:403});
  const user = await currentUser();
  if (!user) return new Response(null,{status:401});
  const {name} = await req.json();
  if (typeof name !== 'string' || !name.trim() || name.length > 100) return new Response(null,{status:400});
  await firebaseAdmin().updateUser(user.id,{displayName:name.trim()});
  return NextResponse.json({ok:true});
}
