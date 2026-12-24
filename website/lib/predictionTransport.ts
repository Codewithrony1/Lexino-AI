import { CompactEncrypt, compactDecrypt, importJWK, base64url } from 'jose';

export async function predictionRequest(data: Record<string, unknown>, account?: string) {
  const config = await fetch('/prediction/submit', {
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  });
  if (!config.ok) throw Error();

  const jwk = await config.json();
  if (!jwk || jwk.kty !== 'RSA' || typeof jwk.n !== 'string' || typeof jwk.e !== 'string') {
    throw Error('Invalid server key');
  }
  // Enforce >= 2048-bit RSA modulus length (256 bytes)
  if (base64url.decode(jwk.n).byteLength < 256) {
    throw Error('Server key strength insufficient');
  }

  const publicKey = await importJWK(jwk, 'RSA-OAEP-256');
  const reply = crypto.getRandomValues(new Uint8Array(32));
  const message = JSON.stringify({
    data,
    reply: base64url.encode(reply),
    issued: Math.floor(Date.now() / 1000),
  });
  const body = await new CompactEncrypt(new TextEncoder().encode(message))
    .setProtectedHeader({ alg: 'RSA-OAEP-256', enc: 'A256GCM' })
    .encrypt(publicKey);

  const response = await fetch('/prediction/submit', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/jose',
      ...(account ? { 'x-prediction-account': encodeURIComponent(account) } : {}),
    },
    credentials: account ? 'same-origin' : 'omit',
    referrerPolicy: 'no-referrer',
    redirect: 'error',
    cache: 'no-store',
    body,
    signal: AbortSignal.timeout(50000),
  });

  if (response.status === 401 || response.status === 403) throw new Error('Sign in required');
  if (response.status === 409) throw new Error('Conversation changed');
  if (response.status === 422) throw new Error('Invalid birth details');
  if (response.status === 429) throw new Error('Rate limit reached');
  if (!response.ok) throw Error();

  const { plaintext } = await compactDecrypt(await response.text(), reply, {
    keyManagementAlgorithms: ['dir'],
    contentEncryptionAlgorithms: ['A256GCM'],
  });
  return JSON.parse(new TextDecoder().decode(plaintext));
}
