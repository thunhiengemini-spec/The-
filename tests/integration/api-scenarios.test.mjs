/**
 * Bộ kiểm thử tích hợp 17 kịch bản bắt buộc (Phần 9 đặc tả AI Connect V1).
 * Chạy khi backend Workers đang hoạt động cục bộ (`npm run dev:server` sau `db:migrate:local` & `db:seed:local`).
 * Biến môi trường: API_BASE_URL (mặc định http://127.0.0.1:3000)
 */
import test from 'node:test';
import assert from 'node:assert/strict';

const API = (process.env.API_BASE_URL || 'http://127.0.0.1:3000').replace(/\/$/, '');

async function apiFetch(path, options = {}, token = '') {
  const headers = { ...(options.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (!(options.body instanceof FormData) && options.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${API}${path}`, { ...options, headers });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

test('Kịch bản 1–16: Luồng hoàn chỉnh Auth, Nhắn tin, Tệp, Gọi thoại, Phân quyền AI Voice, Admin & Bảo mật', async (t) => {
  const health = await apiFetch('/api/health').catch(() => null);
  if (!health || health.status !== 200) {
    t.skip(`BLOCKED: Backend chưa chạy tại ${API}. Chạy 'npm run dev:server' rồi chạy lại test.`);
    return;
  }

  const suffix = Date.now().toString().slice(-6);
  const newUserA = {
    username: `test_a_${suffix}`,
    email: `test_a_${suffix}@aiconnect.local`,
    password: 'StrongPassword!123',
    displayName: 'Người Dùng Test A',
  };
  const newUserB = {
    username: `test_b_${suffix}`,
    email: `test_b_${suffix}@aiconnect.local`,
    password: 'StrongPassword!123',
    displayName: 'Người Dùng Test B',
  };

  // 1. Đăng ký tài khoản
  const regA = await apiFetch('/api/auth/register', { method: 'POST', body: JSON.stringify(newUserA) });
  assert.equal(regA.status, 201);
  assert.equal(regA.json.user.role, 'user');
  assert.equal(regA.json.user.canUseAiVoice, false);

  const regB = await apiFetch('/api/auth/register', { method: 'POST', body: JSON.stringify(newUserB) });
  assert.equal(regB.status, 201);

  // 2 & 3. Đăng xuất & Đăng nhập lại
  const logoutA = await apiFetch('/api/auth/logout', { method: 'POST' }, regA.json.token);
  assert.equal(logoutA.status, 200);
  const afterLogout = await apiFetch('/api/auth/me', {}, regA.json.token);
  assert.equal(afterLogout.status, 401);

  const loginA = await apiFetch('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ identifier: newUserA.username, password: newUserA.password }),
  });
  assert.equal(loginA.status, 200);
  const tokenA = loginA.json.token;
  const tokenB = regB.json.token;

  // 4 & 5. Tạo hội thoại 1-1, gửi & nhận tin nhắn
  const convRes = await apiFetch('/api/conversations/direct', { method: 'POST', body: JSON.stringify({ peerUserId: regB.json.user.id }) }, tokenA);
  assert.ok(convRes.status === 200 || convRes.status === 201);
  const convId = convRes.json.conversationId;

  const sendMsg = await apiFetch(`/api/conversations/${convId}/messages`, {
    method: 'POST',
    body: JSON.stringify({ messageType: 'text', content: 'Xin chào từ kịch bản kiểm thử 4 & 5' }),
  }, tokenA);
  assert.equal(sendMsg.status, 201);

  const recvB = await apiFetch(`/api/conversations/${convId}/messages`, {}, tokenB);
  assert.equal(recvB.status, 200);
  assert.ok(recvB.json.messages.some((m) => m.id === sendMsg.json.message.id));

  // 6, 7, 8. Gửi ảnh, tệp, tin nhắn thoại qua R2
  const makeForm = (category, filename, mime, bytes) => {
    const f = new FormData();
    f.append('category', category);
    f.append('conversationId', convId);
    f.append('file', new Blob([bytes], { type: mime }), filename);
    return f;
  };
  const upImg = await apiFetch('/api/storage/upload', { method: 'POST', body: makeForm('image', 'test.png', 'image/png', new Uint8Array([137,80,78,71,13,10,26,10])) }, tokenA);
  assert.equal(upImg.status, 201);
  const upFile = await apiFetch('/api/storage/upload', { method: 'POST', body: makeForm('file', 'doc.txt', 'text/plain', 'Noi dung tep') }, tokenA);
  assert.equal(upFile.status, 201);
  const upVoice = await apiFetch('/api/storage/upload', { method: 'POST', body: makeForm('voice', 'msg.webm', 'audio/webm', new Uint8Array([26,69,223,163])) }, tokenA);
  assert.equal(upVoice.status, 201);

  const sendVoice = await apiFetch(`/api/conversations/${convId}/messages`, {
    method: 'POST',
    body: JSON.stringify({ messageType: 'voice', voice: { r2Key: upVoice.json.r2Key, mimeType: 'audio/webm', fileSize: upVoice.json.fileSize, durationMs: 2500, aiVoiceApplied: false } }),
  }, tokenA);
  assert.equal(sendVoice.status, 201);

  // 11 & 15. Tài khoản thường KHÔNG thể bật AI Voice hoặc gọi API AI Voice trực tiếp
  const normalAiSession = await apiFetch('/api/ai-voice/session', { method: 'POST', body: JSON.stringify({ mode: 'studio', enabled: true }) }, tokenA);
  assert.equal(normalAiSession.status, 403);
  const normalAiConfig = await apiFetch('/api/ai-voice/config', {}, tokenA);
  assert.equal(normalAiConfig.status, 403);

  // 12, 13, 14. Admin bật AI Voice, cấp quyền và thu hồi quyền cho user A
  const loginAdmin = await apiFetch('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ identifier: 'admin', password: process.env.DEV_ADMIN_PASSWORD || 'AdminDev!2026' }),
  });
  assert.equal(loginAdmin.status, 200);
  const adminToken = loginAdmin.json.token;

  const adminAiSession = await apiFetch('/api/ai-voice/session', { method: 'POST', body: JSON.stringify({ mode: 'studio', enabled: true }) }, adminToken);
  assert.equal(adminAiSession.status, 200);
  assert.equal(adminAiSession.json.authorized, true);

  const grantRes = await apiFetch(`/api/admin/users/${regA.json.user.id}/ai-voice/grant`, { method: 'POST', body: JSON.stringify({ notes: 'Test grant' }) }, adminToken);
  assert.equal(grantRes.status, 200);
  const grantedSession = await apiFetch('/api/ai-voice/session', { method: 'POST', body: JSON.stringify({ mode: 'studio', enabled: true }) }, tokenA);
  assert.equal(grantedSession.status, 200);

  const revokeRes = await apiFetch(`/api/admin/users/${regA.json.user.id}/ai-voice/revoke`, { method: 'POST' }, adminToken);
  assert.equal(revokeRes.status, 200);
  const revokedSession = await apiFetch('/api/ai-voice/session', { method: 'POST', body: JSON.stringify({ mode: 'studio', enabled: true }) }, tokenA);
  assert.equal(revokedSession.status, 403);

  // 16. Bảo mật hội thoại: người ngoài (Admin) không thuộc hội thoại 1-1 không được đọc tin nhắn riêng
  const outsiderRead = await apiFetch(`/api/conversations/${convId}/messages`, {}, adminToken);
  assert.equal(outsiderRead.status, 403);
  const userTryAdmin = await apiFetch('/api/admin/overview', {}, tokenA);
  assert.equal(userTryAdmin.status, 403);

  // 9 & 10. Gọi thoại & cấp lại token reconnect (chỉ chạy nếu LiveKit đã cấu hình)
  if (health.json.livekitConfigured) {
    const startCall = await apiFetch('/api/calls/start', { method: 'POST', body: JSON.stringify({ calleeId: regB.json.user.id, conversationId: convId }) }, tokenA);
    assert.equal(startCall.status, 201);
    const callId = startCall.json.call.id;
    const answer = await apiFetch(`/api/calls/${callId}/answer`, { method: 'POST' }, tokenB);
    assert.equal(answer.status, 200);
    const reconnect = await apiFetch(`/api/calls/${callId}/token`, { method: 'POST' }, tokenA);
    assert.equal(reconnect.status, 200);
    const end = await apiFetch(`/api/calls/${callId}/end`, { method: 'POST' }, tokenA);
    assert.equal(end.status, 200);
  }
});
