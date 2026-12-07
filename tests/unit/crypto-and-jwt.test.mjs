import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

const encoder = new TextEncoder();

async function pbkdf2Hash(password, saltHex) {
  const salt = Buffer.from(saltHex, 'hex');
  const key = await crypto.webcrypto.subtle.importKey('raw', encoder.encode(password), { name: 'PBKDF2' }, false, ['deriveBits']);
  const bits = await crypto.webcrypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' }, key, 256);
  return Buffer.from(bits).toString('hex');
}

function base64Url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function signLiveKitAudioToken({ apiKey, apiSecret, identity, roomName }) {
  const header = base64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const now = Math.floor(Date.now() / 1000);
  const payload = base64Url(JSON.stringify({
    iss: apiKey,
    sub: identity,
    nbf: now - 5,
    exp: now + 3600,
    video: { roomJoin: true, room: roomName, canPublish: true, canSubscribe: true, canPublishSources: ['microphone'] },
  }));
  const input = `${header}.${payload}`;
  const key = await crypto.webcrypto.subtle.importKey('raw', encoder.encode(apiSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.webcrypto.subtle.sign('HMAC', key, encoder.encode(input));
  return `${input}.${base64Url(new Uint8Array(sig))}`;
}

test('PBKDF2-SHA256 password hashing verifies correctly and rejects wrong passwords', async () => {
  const salt = '11111111111111111111111111111111';
  const hash1 = await pbkdf2Hash('AdminDev!2026', salt);
  const hash2 = await pbkdf2Hash('AdminDev!2026', salt);
  const wrong = await pbkdf2Hash('WrongPass!999', salt);
  assert.equal(hash1.length, 64);
  assert.equal(hash1, hash2);
  assert.notEqual(hash1, wrong);
});

test('LiveKit JWT HS256 restricts publishing strictly to microphone (audio-only)', async () => {
  const token = await signLiveKitAudioToken({
    apiKey: 'API_TEST_KEY',
    apiSecret: 'TEST_SECRET_VALUE_AT_LEAST_32_CHARS',
    identity: 'usr_user_001',
    roomName: 'aiconnect_voice_call_123',
  });
  const parts = token.split('.');
  assert.equal(parts.length, 3);
  const decodedPayload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  assert.equal(decodedPayload.iss, 'API_TEST_KEY');
  assert.deepEqual(decodedPayload.video.canPublishSources, ['microphone']);
});
