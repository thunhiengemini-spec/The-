import { queryOne } from '../db/pool.js';
import { sha256Hex } from '../utils/crypto.js';
import { clampNum, sendError } from '../utils/response.js';

const DEFAULT_VOICE_CONFIG = {
  pitchSemitones: 4.8,
  formantShift: 1.17,
  highpassHz: 170,
  presenceDb: 4.0,
};

export function parseVoiceConfig(raw) {
  if (!raw) return { ...DEFAULT_VOICE_CONFIG };
  try {
    const parsed = JSON.parse(raw);
    return {
      pitchSemitones: clampNum(parsed.pitchSemitones, 0, 8, DEFAULT_VOICE_CONFIG.pitchSemitones),
      formantShift: clampNum(parsed.formantShift, 0.9, 1.35, DEFAULT_VOICE_CONFIG.formantShift),
      highpassHz: clampNum(parsed.highpassHz, 80, 320, DEFAULT_VOICE_CONFIG.highpassHz),
      presenceDb: clampNum(parsed.presenceDb, -3, 10, DEFAULT_VOICE_CONFIG.presenceDb),
    };
  } catch {
    return { ...DEFAULT_VOICE_CONFIG };
  }
}

export function extractBearerToken(req) {
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    const t = authHeader.slice(7).trim();
    if (t) return t;
  }
  if (typeof req.query?.token === 'string' && req.query.token.trim()) {
    return req.query.token.trim();
  }
  return null;
}

export function hashSessionToken(rawToken) {
  return sha256Hex(`${rawToken}:${process.env.SESSION_SECRET || 'dev-session-secret'}`);
}

export async function getSystemSetting(key, fallback) {
  const row = await queryOne(`SELECT value_json FROM system_settings WHERE key = $1`, [key]);
  if (!row) return fallback;
  try {
    return JSON.parse(row.value_json);
  } catch {
    return fallback;
  }
}

export async function authenticateToken(rawToken) {
  if (!rawToken) return null;
  const tokenHash = hashSessionToken(rawToken);
  const row = await queryOne(
    `SELECT
       s.id AS session_id,
       s.expires_at,
       s.revoked_at,
       u.id,
       u.username,
       u.email,
       u.phone,
       u.role,
       u.status,
       p.display_name,
       p.avatar_key,
       p.bio,
       p.voice_preset,
       p.voice_config_json,
       COALESCE(perm.can_use_ai_voice, 0) AS perm_ai_voice
     FROM sessions s
     INNER JOIN users u ON u.id = s.user_id
     LEFT JOIN user_profiles p ON p.user_id = u.id
     LEFT JOIN user_permissions perm ON perm.user_id = u.id
     WHERE s.token_hash = $1
     LIMIT 1`,
    [tokenHash]
  );

  if (!row || row.revoked_at || new Date(row.expires_at).getTime() <= Date.now()) {
    return { error: 'SESSION_EXPIRED' };
  }
  if (row.status !== 'active') {
    return { error: 'ACCOUNT_INACTIVE' };
  }

  const strictModOnly = await getSystemSetting('ai_voice_strict_moderator_only', false);
  const isStaff = row.role === 'admin' || row.role === 'moderator';
  const canUseAiVoice = isStaff ? true : (!strictModOnly && Number(row.perm_ai_voice) === 1);

  return {
    user: {
      id: row.id,
      username: row.username,
      email: row.email,
      phone: row.phone,
      role: row.role,
      status: row.status,
      displayName: row.display_name || row.username,
      avatarKey: row.avatar_key,
      bio: row.bio || '',
      canUseAiVoice,
      voicePreset: row.voice_preset || 'standard',
      voiceConfig: parseVoiceConfig(row.voice_config_json),
      sessionId: row.session_id,
    },
  };
}

export async function requireAuth(req, res, next) {
  try {
    const token = extractBearerToken(req);
    if (!token) return sendError(res, 'Yêu cầu đăng nhập để tiếp tục.', 401, 'UNAUTHORIZED');
    const result = await authenticateToken(token);
    if (!result || result.error === 'SESSION_EXPIRED') {
      return sendError(res, 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn.', 401, 'SESSION_EXPIRED');
    }
    if (result.error === 'ACCOUNT_INACTIVE') {
      return sendError(res, 'Tài khoản của bạn đã bị khóa hoặc vô hiệu hóa.', 403, 'ACCOUNT_INACTIVE');
    }
    req.user = result.user;
    return next();
  } catch (err) {
    return next(err);
  }
}

export function requireAdmin(req, res, next) {
  if (req.user?.role !== 'admin') {
    return sendError(res, 'Chỉ tài khoản Quản trị viên (Admin) mới được phép truy cập chức năng này.', 403, 'ADMIN_REQUIRED');
  }
  return next();
}

export function requireAiVoiceAccess(req, res, next) {
  if (!req.user?.canUseAiVoice) {
    return sendError(
      res,
      'Tính năng AI Voice & Phòng Thử Giọng chỉ dành cho Quản trị viên, Người điều hành hoặc tài khoản được cấp quyền.',
      403,
      'AI_VOICE_FORBIDDEN'
    );
  }
  return next();
}
