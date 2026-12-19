// Next can normalize loopback URLs to localhost. Compare with the browser Host instead.
export function sameOrigin(req: Request) {
  if (req.headers.get('x-lexino-auth') !== '1') return false;
  const host = req.headers.get('host');
  const origin = req.headers.get('origin');
  if (!host || !origin) return false;
  return origin === 'https://' + host ||
    (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host) && origin === 'http://' + host);
}
