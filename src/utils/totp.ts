// Pure TypeScript RFC 6238 / RFC 4226 WebCrypto TOTP & Base32 helpers.
// Shared cleanly by browser UI, Firebase wrapper, and security verification tests.

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const TOTP_PERIOD_SECONDS = 30;
export const TOTP_DIGITS = 6;
export const TOTP_CLOCK_SKEW_STEPS = 1;
export const TOTP_ISSUER_NAME = 'Shule 101 Admin';

export function generateTotpSecretBase32(byteLength = 20): string {
  const bytes = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(bytes);
  let bits = 0;
  let value = 0;
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    value = (value << 8) | bytes[i];
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
}

export function normalizeTotpSecretBase32(raw: string): string {
  return raw.trim().replace(/[\s-]+/g, '').toUpperCase();
}

export function formatTotpSecretGrouped(secretBase32: string): string {
  const clean = normalizeTotpSecretBase32(secretBase32);
  return clean.match(/.{1,4}/g)?.join(' ') || clean;
}

export function decodeBase32ToBytes(secretBase32: string): Uint8Array {
  const clean = normalizeTotpSecretBase32(secretBase32).replace(/=+$/, '');
  if (!clean || !/^[A-Z2-7]+$/.test(clean)) {
    throw new Error('Invalid Base32 authenticator secret key.');
  }
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (let i = 0; i < clean.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(clean[i]);
    if (idx === -1) {
      throw new Error('Invalid Base32 character in authenticator secret key.');
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

export function buildTotpOtpAuthUri(params: {
  issuer?: string;
  accountEmail: string;
  secretBase32: string;
}): string {
  const issuer = (params.issuer || TOTP_ISSUER_NAME).trim() || TOTP_ISSUER_NAME;
  const cleanEmail = params.accountEmail.trim().toLowerCase();
  const cleanSecret = normalizeTotpSecretBase32(params.secretBase32);
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(cleanEmail)}`;
  return `otpauth://totp/${label}?secret=${cleanSecret}&issuer=${encodeURIComponent(
    issuer
  )}&algorithm=SHA1&digits=${TOTP_DIGITS}&period=${TOTP_PERIOD_SECONDS}`;
}

export async function computeTotpForCounter(secretBase32: string, counter: number): Promise<string> {
  const keyBytes = decodeBase32ToBytes(secretBase32);
  const keyCopy = new Uint8Array(keyBytes.length);
  keyCopy.set(keyBytes);

  const counterBytes = new Uint8Array(8);
  const high = Math.floor(counter / 0x100000000);
  const low = counter >>> 0;
  counterBytes[0] = (high >>> 24) & 0xff;
  counterBytes[1] = (high >>> 16) & 0xff;
  counterBytes[2] = (high >>> 8) & 0xff;
  counterBytes[3] = high & 0xff;
  counterBytes[4] = (low >>> 24) & 0xff;
  counterBytes[5] = (low >>> 16) & 0xff;
  counterBytes[6] = (low >>> 8) & 0xff;
  counterBytes[7] = low & 0xff;

  const cryptoKey = await globalThis.crypto.subtle.importKey(
    'raw',
    keyCopy,
    { name: 'HMAC', hash: 'SHA-1' },
    false,
    ['sign']
  );
  const sigBuffer = await globalThis.crypto.subtle.sign('HMAC', cryptoKey, counterBytes);
  const hmac = new Uint8Array(sigBuffer);
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binaryCode =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  const mod = Math.pow(10, TOTP_DIGITS);
  return String(binaryCode % mod).padStart(TOTP_DIGITS, '0');
}

function constantTimeStringEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function verifyTotpCode(
  secretBase32: string,
  candidateCode: string,
  windowSteps = TOTP_CLOCK_SKEW_STEPS,
  atTimeMs = Date.now()
): Promise<boolean> {
  const cleanCode = candidateCode.trim().replace(/[\s-]+/g, '');
  if (!/^\d{6}$/.test(cleanCode)) {
    return false;
  }
  const baseCounter = Math.floor(atTimeMs / 1000 / TOTP_PERIOD_SECONDS);
  let matched = false;
  for (let step = -windowSteps; step <= windowSteps; step++) {
    const expected = await computeTotpForCounter(secretBase32, baseCounter + step);
    if (constantTimeStringEqual(cleanCode, expected)) {
      matched = true;
    }
  }
  return matched;
}
