import { readFile } from 'node:fs/promises';
import path from 'node:path';

export async function otpEmail(purpose: 'signup' | 'reset', pin: string) {
  if (!/^\d{6}$/.test(pin)) throw new Error('Invalid OTP format');
  const reset = purpose === 'reset';
  const title = reset ? 'Reset your password' : 'Verify your email';
  const action = reset ? 'reset your password' : 'finish creating your account';
  const logo = await readFile(path.join(process.cwd(), 'lib/lexino-email.png'), 'base64');
  return {
    subject: 'Lexino AI — ' + title,
    text: `Enter ${pin} in Lexino AI to ${action}. This code expires in 10 minutes. Never share it. If you didn't request this, ignore this email.`,
    attachments: [{ filename: 'lexino.png', content: logo, content_id: 'lexino-logo', content_type: 'image/png' }],
    html: `<!doctype html><html lang="en"><body style="margin:0;background:#eff3fa;font-family:Arial,sans-serif">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center" style="padding:28px 12px">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:480px;background:white;border-radius:18px">
          <tr><td align="center" bgcolor="#000000" style="padding:18px;border-radius:18px 18px 0 0">
            <img src="cid:lexino-logo" width="148" height="148" alt="Lexino Technologies" style="display:block;color:white">
          </td></tr>
          <tr><td align="center" style="padding:30px 24px;color:#101932">
            <h1 style="font-size:24px;margin:0 0 12px">${title}</h1>
            <p style="font-size:16px;line-height:24px;color:#455370">Enter this code in Lexino AI to ${action}.</p>
            <div style="padding:18px 0;background:#eef3ff;border:1px solid #c9d7ff;border-radius:12px;color:#243da1;font:bold 32px monospace;letter-spacing:5px">${pin}</div>
            <p style="font-size:14px">Expires in <strong>10 minutes</strong>. Never share this code.</p>
            <p style="margin:24px 0 0;border-top:1px solid #e1e6ee;padding-top:18px;color:#57657b;font-size:13px;line-height:21px">If you didn't request this code, ignore this email.<br>Lexino Technologies</p>
          </td></tr>
        </table>
      </td></tr></table></body></html>`,
  };
}
