const DEFAULT_ORIGIN = typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:3000';
const API_BASE = (import.meta.env?.VITE_API_BASE_URL || DEFAULT_ORIGIN).replace(/\/$/, '');
const WS_BASE = (import.meta.env?.VITE_WS_BASE_URL || API_BASE.replace(/^http/, 'ws')).replace(/\/$/, '');
const TOKEN_KEY = 'ai_connect_v1_token';

export function getToken() {
  return localStorage.getItem(TOKEN_KEY) || '';
}

export function setToken(token) {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

export function getWsBaseUrl() {
  return WS_BASE;
}

export function getMediaUrl(r2Key) {
  if (!r2Key) return '';
  const token = getToken();
  return `${API_BASE}/api/storage/object/${encodeURIComponent(r2Key)}?token=${encodeURIComponent(token)}`;
}

async function request(path, options = {}) {
  const token = getToken();
  const headers = { ...(options.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (!(options.body instanceof FormData) && options.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data?.error?.message || `Lỗi máy chủ (${res.status})`);
    err.status = res.status;
    err.code = data?.error?.code || 'HTTP_ERROR';
    throw err;
  }
  return data;
}

export const api = {
  // Auth
  register: (payload) => request('/api/auth/register', { method: 'POST', body: JSON.stringify(payload) }),
  login: (payload) => request('/api/auth/login', { method: 'POST', body: JSON.stringify(payload) }),
  logout: () => request('/api/auth/logout', { method: 'POST' }),
  me: () => request('/api/auth/me'),
  changePassword: (payload) => request('/api/auth/change-password', { method: 'POST', body: JSON.stringify(payload) }),

  // Profile & Friends
  updateProfile: (payload) => request('/api/profile', { method: 'PUT', body: JSON.stringify(payload) }),
  searchUsers: (q) => request(`/api/users/search?q=${encodeURIComponent(q)}`),
  getFriends: () => request('/api/friends'),
  sendFriendRequest: (targetUserId) =>
    request('/api/friends/request', { method: 'POST', body: JSON.stringify({ targetUserId }) }),
  respondFriendRequest: (friendshipId, action) =>
    request(`/api/friends/${encodeURIComponent(friendshipId)}/respond`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    }),
  removeFriend: (friendshipId) =>
    request(`/api/friends/${encodeURIComponent(friendshipId)}`, { method: 'DELETE' }),

  // Messaging & Storage
  getConversations: () => request('/api/conversations'),
  openDirectConversation: (peerUserId) =>
    request('/api/conversations/direct', { method: 'POST', body: JSON.stringify({ peerUserId }) }),
  getMessages: (conversationId) => request(`/api/conversations/${encodeURIComponent(conversationId)}/messages`),
  sendMessage: (conversationId, payload) =>
    request(`/api/conversations/${encodeURIComponent(conversationId)}/messages`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  markConversationRead: (conversationId) =>
    request(`/api/conversations/${encodeURIComponent(conversationId)}/read`, { method: 'POST' }),
  checkPresence: (userIds) =>
    request('/api/presence/check', { method: 'POST', body: JSON.stringify({ userIds }) }),
  uploadFile: (category, file, conversationId = '') => {
    const form = new FormData();
    form.append('category', category);
    if (conversationId) form.append('conversationId', conversationId);
    form.append('file', file);
    return request('/api/storage/upload', { method: 'POST', body: form });
  },

  // Calls (Audio-only LiveKit)
  getCalls: () => request('/api/calls'),
  startCall: (payload) => request('/api/calls/start', { method: 'POST', body: JSON.stringify(payload) }),
  answerCall: (callId) => request(`/api/calls/${encodeURIComponent(callId)}/answer`, { method: 'POST' }),
  rejectCall: (callId) => request(`/api/calls/${encodeURIComponent(callId)}/reject`, { method: 'POST' }),
  endCall: (callId) => request(`/api/calls/${encodeURIComponent(callId)}/end`, { method: 'POST' }),
  refreshCallToken: (callId) => request(`/api/calls/${encodeURIComponent(callId)}/token`, { method: 'POST' }),

  // AI Voice (Server-side RBAC enforced)
  getAiVoiceStatus: () => request('/api/ai-voice/status'),
  getAiVoiceConfig: () => request('/api/ai-voice/config'),
  saveAiVoiceConfig: (voicePreset, voiceConfig) =>
    request('/api/ai-voice/config', { method: 'PUT', body: JSON.stringify({ voicePreset, voiceConfig }) }),
  authorizeAiVoiceSession: (payload) =>
    request('/api/ai-voice/session', { method: 'POST', body: JSON.stringify(payload) }),

  // Notifications
  getNotifications: () => request('/api/notifications'),
  markAllNotificationsRead: () => request('/api/notifications/read-all', { method: 'POST' }),

  // Admin (12 functions)
  adminOverview: () => request('/api/admin/overview'),
  adminUsers: (params = {}) => {
    const qs = new URLSearchParams(params).toString();
    return request(`/api/admin/users${qs ? `?${qs}` : ''}`);
  },
  adminUserDetail: (id) => request(`/api/admin/users/${encodeURIComponent(id)}`),
  adminLockUser: (id, reason = '') =>
    request(`/api/admin/users/${encodeURIComponent(id)}/lock`, { method: 'POST', body: JSON.stringify({ reason }) }),
  adminUnlockUser: (id) =>
    request(`/api/admin/users/${encodeURIComponent(id)}/unlock`, { method: 'POST' }),
  adminDeleteUser: (id) =>
    request(`/api/admin/users/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  adminChangeRole: (id, role) =>
    request(`/api/admin/users/${encodeURIComponent(id)}/role`, { method: 'POST', body: JSON.stringify({ role }) }),
  adminGrantAiVoice: (id, notes = '') =>
    request(`/api/admin/users/${encodeURIComponent(id)}/ai-voice/grant`, {
      method: 'POST',
      body: JSON.stringify({ notes }),
    }),
  adminRevokeAiVoice: (id) =>
    request(`/api/admin/users/${encodeURIComponent(id)}/ai-voice/revoke`, { method: 'POST' }),
  adminActivity: () => request('/api/admin/activity'),
  adminLogs: () => request('/api/admin/logs'),
  adminGetSettings: () => request('/api/admin/settings'),
  adminUpdateSettings: (settings) =>
    request('/api/admin/settings', { method: 'PUT', body: JSON.stringify({ settings }) }),
};
