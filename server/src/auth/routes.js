import { Router } from 'express';
import { query, queryOne, runTransaction } from '../db/pool.js';
import { generateId, hashPassword, randomHex, verifyPassword } from '../utils/crypto.js';
import { getClientIp, sanitizeText, sendError } from '../utils/response.js';
import { getSystemSetting, hashSessionToken, requireAuth } from '../middleware/auth.js';
import { checkRateLimit } from '../middleware/rateLimit.js';

const router = Router();
const SESSION_TTL_DAYS = 14;
const MAX_FAILED_ATTEMPTS = 5;
const LOCK_MINUTES = 15;

async function createSession(userId, req) {
  const rawToken = randomHex(32);
  const tokenHash = hashSessionToken(rawToken);
  const sessionId = generateId('ses');
  const expiresAt = new Date(Date.now() + SESSION_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const ua = sanitizeText(req.headers['user-agent'] || '', 240);
  const ip = getClientIp(req);

  await query(
    `INSERT INTO sessions (id, user_id, token_hash, user_agent, ip_address, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [sessionId, userId, tokenHash, ua, ip, expiresAt]
  );
  return { rawToken, expiresAt, sessionId };
}

router.post('/register', async (req, res, next) => {
  try {
    const ip = getClientIp(req);
    const rl = checkRateLimit(`register:${ip}`, 10, 60 * 60 * 1000);
    if (!rl.allowed) {
      return sendError(res, `Quá nhiều yêu cầu đăng ký. Vui lòng thử lại sau ${rl.retryAfterSec} giây.`, 429, 'RATE_LIMITED');
    }

    const regEnabled = await getSystemSetting('registration_enabled', true);
    if (!regEnabled) {
      return sendError(res, 'Hệ thống hiện tạm đóng đăng ký tài khoản mới.', 403, 'REGISTRATION_DISABLED');
    }

    const body = req.body || {};
    const username = sanitizeText(body.username, 32).toLowerCase();
    const email = sanitizeText(body.email, 120).toLowerCase();
    const phone = sanitizeText(body.phone, 20) || null;
    const password = typeof body.password === 'string' ? body.password : '';
    const displayName = sanitizeText(body.displayName || username, 60);

    if (!/^[a-z0-9_]{3,32}$/.test(username)) {
      return sendError(res, 'Tên đăng nhập phải từ 3–32 ký tự (chữ thường, số, dấu gạch dưới).', 400, 'INVALID_USERNAME');
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return sendError(res, 'Địa chỉ email không hợp lệ.', 400, 'INVALID_EMAIL');
    }
    if (password.length < 8 || password.length > 128) {
      return sendError(res, 'Mật khẩu phải có tối thiểu 8 ký tự.', 400, 'WEAK_PASSWORD');
    }
    if (displayName.length < 2) {
      return sendError(res, 'Tên hiển thị phải có ít nhất 2 ký tự.', 400, 'INVALID_DISPLAY_NAME');
    }

    const existing = await queryOne(
      `SELECT id FROM users
       WHERE LOWER(username) = LOWER($1)
          OR LOWER(email) = LOWER($2)
          OR ($3::text IS NOT NULL AND phone = $3)
       LIMIT 1`,
      [username, email, phone]
    );
    if (existing) {
      return sendError(res, 'Tên đăng nhập, email hoặc số điện thoại đã tồn tại.', 409, 'DUPLICATE_ACCOUNT');
    }

    const userId = generateId('usr');
    const { hash, salt } = hashPassword(password);

    await runTransaction(async (client) => {
      await client.query(
        `INSERT INTO users (id, username, email, phone, password_hash, password_salt, role, status)
         VALUES ($1, $2, $3, $4, $5, $6, 'user', 'active')`,
        [userId, username, email, phone, hash, salt]
      );
      await client.query(
        `INSERT INTO user_profiles (user_id, display_name, bio) VALUES ($1, $2, '')`,
        [userId, displayName]
      );
      await client.query(
        `INSERT INTO user_permissions (user_id, can_use_ai_voice, notes)
         VALUES ($1, 0, 'Mặc định tắt cho người dùng mới')`,
        [userId]
      );
    });

    const { rawToken, expiresAt } = await createSession(userId, req);
    return res.status(201).json({
      token: rawToken,
      expiresAt,
      user: {
        id: userId,
        username,
        email,
        phone,
        role: 'user',
        displayName,
        avatarKey: null,
        bio: '',
        canUseAiVoice: false,
      },
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/login', async (req, res, next) => {
  try {
    const ip = getClientIp(req);
    const rl = checkRateLimit(`login:${ip}`, 20, 15 * 60 * 1000);
    if (!rl.allowed) {
      return sendError(res, `Thao tác đăng nhập quá nhanh. Thử lại sau ${rl.retryAfterSec} giây.`, 429, 'RATE_LIMITED');
    }

    const body = req.body || {};
    const identifier = sanitizeText(body.identifier || body.username || body.email, 120).toLowerCase();
    const password = typeof body.password === 'string' ? body.password : '';
    if (!identifier || !password) {
      return sendError(res, 'Vui lòng nhập đầy đủ tài khoản và mật khẩu.', 400, 'MISSING_CREDENTIALS');
    }

    const row = await queryOne(
      `SELECT u.*, p.display_name, p.avatar_key, p.bio, COALESCE(perm.can_use_ai_voice, 0) AS perm_ai_voice
       FROM users u
       LEFT JOIN user_profiles p ON p.user_id = u.id
       LEFT JOIN user_permissions perm ON perm.user_id = u.id
       WHERE LOWER(u.username) = $1 OR LOWER(u.email) = $1 OR u.phone = $1
       LIMIT 1`,
      [identifier]
    );

    if (!row || row.status === 'deleted') {
      return sendError(res, 'Thông tin đăng nhập không chính xác.', 401, 'INVALID_CREDENTIALS');
    }
    if (row.status === 'locked') {
      return sendError(res, 'Tài khoản này đã bị Quản trị viên khóa.', 403, 'ACCOUNT_LOCKED');
    }
    if (row.locked_until && new Date(row.locked_until).getTime() > Date.now()) {
      return sendError(res, 'Tài khoản tạm bị khóa do đăng nhập sai nhiều lần. Vui lòng thử lại sau 15 phút.', 429, 'TEMP_LOCKED');
    }

    const valid = verifyPassword(password, row.password_hash, row.password_salt);
    if (!valid) {
      const nextAttempts = (row.failed_login_attempts || 0) + 1;
      const lockedUntil =
        nextAttempts >= MAX_FAILED_ATTEMPTS
          ? new Date(Date.now() + LOCK_MINUTES * 60 * 1000).toISOString()
          : null;
      await query(
        `UPDATE users SET failed_login_attempts = $1, locked_until = $2, updated_at = NOW() WHERE id = $3`,
        [nextAttempts, lockedUntil, row.id]
      );
      return sendError(res, 'Thông tin đăng nhập không chính xác.', 401, 'INVALID_CREDENTIALS');
    }

    await query(
      `UPDATE users SET failed_login_attempts = 0, locked_until = NULL, updated_at = NOW() WHERE id = $1`,
      [row.id]
    );
    await query(`UPDATE user_profiles SET last_seen_at = NOW() WHERE user_id = $1`, [row.id]);

    const strictModOnly = await getSystemSetting('ai_voice_strict_moderator_only', false);
    const isStaff = row.role === 'admin' || row.role === 'moderator';
    const canUseAiVoice = isStaff ? true : (!strictModOnly && Number(row.perm_ai_voice) === 1);

    const { rawToken, expiresAt } = await createSession(row.id, req);
    return res.json({
      token: rawToken,
      expiresAt,
      user: {
        id: row.id,
        username: row.username,
        email: row.email,
        phone: row.phone,
        role: row.role,
        displayName: row.display_name || row.username,
        avatarKey: row.avatar_key,
        bio: row.bio || '',
        canUseAiVoice,
      },
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/logout', requireAuth, async (req, res, next) => {
  try {
    await query(`UPDATE sessions SET revoked_at = NOW() WHERE id = $1`, [req.user.sessionId]);
    return res.json({ success: true });
  } catch (err) {
    return next(err);
  }
});

router.get('/me', requireAuth, (req, res) => {
  return res.json({ user: req.user });
});

router.post('/change-password', requireAuth, async (req, res, next) => {
  try {
    const body = req.body || {};
    if (!body.currentPassword || !body.newPassword) {
      return sendError(res, 'Vui lòng nhập mật khẩu hiện tại và mật khẩu mới.', 400, 'MISSING_FIELDS');
    }
    if (body.newPassword.length < 8 || body.newPassword.length > 128) {
      return sendError(res, 'Mật khẩu mới phải có tối thiểu 8 ký tự.', 400, 'WEAK_PASSWORD');
    }

    const row = await queryOne(`SELECT password_hash, password_salt FROM users WHERE id = $1`, [req.user.id]);
    if (!row || !verifyPassword(body.currentPassword, row.password_hash, row.password_salt)) {
      return sendError(res, 'Mật khẩu hiện tại không đúng.', 401, 'WRONG_PASSWORD');
    }

    const { hash, salt } = hashPassword(body.newPassword);
    await runTransaction(async (client) => {
      await client.query(
        `UPDATE users SET password_hash = $1, password_salt = $2, updated_at = NOW() WHERE id = $3`,
        [hash, salt, req.user.id]
      );
      await client.query(
        `UPDATE sessions SET revoked_at = NOW() WHERE user_id = $1 AND id <> $2`,
        [req.user.id, req.user.sessionId]
      );
    });

    return res.json({ success: true, message: 'Đã đổi mật khẩu và đăng xuất các thiết bị khác.' });
  } catch (err) {
    return next(err);
  }
});

export default router;
