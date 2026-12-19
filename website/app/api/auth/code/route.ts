import { sameOrigin } from '@/lib/authOrigin';
import { otpEmail } from '@/lib/otpEmail';
import { createHmac, randomInt } from 'node:crypto';
import { NextRequest } from 'next/server';
import { firebaseAdmin } from '@/lib/firebaseServer';
import { checkRateLimit } from '@/lib/rateLimit';
import { prisma } from '@/lib/prisma';

const reject = (status=400) => new Response(null,{status});

export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return reject(403);
  const secret = process.env.AUTH_CODE_SECRET;
  const from = process.env.AUTH_EMAIL_FROM;
  const key = process.env.RESEND_API_KEY;
  if (!secret || secret.length < 32 || !from || !key || !prisma) return reject(503);
  const hash = (value:string) => createHmac('sha256',secret).update(value).digest('hex');
  try {
    const body = await req.json();
    const {purpose,code,password,name} = body;
    const email = String(body.email || '').toLowerCase().trim();
    if (!['signup','reset'].includes(purpose) || email.length>254 || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email)) return reject();
    const subject = hash(purpose+'|'+email);
    if (code === undefined) {
      const ip = req.headers.get('x-vercel-forwarded-for') || req.headers.get('x-forwarded-for') || 'local';
      if (!checkRateLimit('auth-code:'+ip,10,600000).success) return reject(429);
      const pin = String(randomInt(100000,1000000));
      const digest = hash(subject+pin);
      await prisma.$executeRaw`DELETE FROM auth_code WHERE issued < now() - interval '1 day'`;
      const sent = await prisma.$executeRaw`
        INSERT INTO auth_code(subject,digest) VALUES (${subject},${digest})
        ON CONFLICT(subject) DO UPDATE SET digest=excluded.digest, issued=now(), attempts=0
        WHERE auth_code.issued < now() - interval '1 minute'`;
      if (!sent) return reject(429);
      const response = await fetch('https://api.resend.com/emails',{
        method:'POST', headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
        body:JSON.stringify({from,to:[email],...await otpEmail(purpose,pin)})
      });
      return response.ok ? Response.json({ok:true}) : reject(502);
    }
    if (typeof code!=='string' || !/^\d{6}$/.test(code) || typeof password!=='string' || password.length<8 || password.length>128) return reject();
    const digest = hash(subject+code);
    // Atomically exhaust the challenge on success, even with concurrent requests.
    const rows = await prisma.$queryRaw<{valid:boolean}[]>`
      UPDATE auth_code SET attempts=CASE WHEN digest=${digest} THEN 5 ELSE attempts+1 END
      WHERE subject=${subject} AND attempts<5 AND issued > now() - interval '10 minutes'
      RETURNING digest=${digest} AS valid`;
    if (!rows[0]?.valid) return reject();
    const admin = firebaseAdmin();
    if (purpose==='signup') {
      await admin.createUser({email,password,emailVerified:true,displayName:String(name || '').trim().slice(0,100)});
    } else {
      const user = await admin.getUserByEmail(email);
      if (user.disabled || user.multiFactor?.enrolledFactors.length ||
          !user.providerData.some(p=>p.providerId==='password')) return reject();
      await admin.updateUser(user.uid,{password,emailVerified:true});
      await admin.revokeRefreshTokens(user.uid);
    }
    return Response.json({ok:true});
  } catch { return reject(); }
}
