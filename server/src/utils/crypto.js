import crypto from 'node:crypto';

const PBKDF2_ITERATIONS = 100_000;

export function randomHex(byteLength = 16) {
  return crypto.randomBytes(byteLength).toString('hex');
}

export function generateId(prefix) {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '')}`;
}

export function sha256Hex(input) {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function hashPassword(password, existingSaltHex) {
  const salt = existingSaltHex || randomHex(16);
  const hash = crypto
    .pbkdf2Sync(password, Buffer.from(salt, 'hex'), PBKDF2_ITERATIONS, 32, 'sha256')
    .toString('hex');
  return { hash, salt };
}

export function verifyPassword(password, expectedHash, salt) {
  const { hash } = hashPassword(password, salt);
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(expectedHash, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function base64Url(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/**
 * Tạo LiveKit AccessToken chuẩn JWT HS256 (chỉ cấp quyền micro, tuyệt đối không có camera/video).
 */
export function signLiveKitAudioToken({ apiKey, apiSecret, identity, name, roomName, ttlSeconds = 3600, metadata }) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'HS256', typ: 'JWT' };
  const payload = {
    iss: apiKey,
    sub: identity,
    name,
    nbf: now - 5,
    exp: now + ttlSeconds,
    jti: crypto.randomUUID(),
    metadata: metadata ? JSON.stringify(metadata) : undefined,
    video: {
      roomJoin: true,
      room: roomName,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
      canPublishSources: ['microphone'],
    },
  };
  const encodedHeader = base64Url(JSON.stringify(header));
  const encodedPayload = base64Url(JSON.stringify(payload));
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const sig = crypto.createHmac('sha256', apiSecret).update(signingInput).digest();
  return `${signingInput}.${base64Url(sig)}`;
}
