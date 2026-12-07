import { Router } from 'express';
import { query, queryOne, runTransaction } from '../db/pool.js';
import { requireAdmin, requireAuth } from '../middleware/auth.js';
import { generateId } from '../utils/crypto.js';
import { getClientIp, sanitizeText, sendError } from '../utils/response.js';

const router = Router();
router.use(requireAuth, requireAdmin);

async function writeAdminLog(actorId, targetUserId, action, details, req) {
  await query(
    `INSERT INTO admin_logs (id, actor_id, target_user_id, action, details_json, ip_address)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [generateId('log'), actorId, targetUserId, action, JSON.stringify(details || {}), getClientIp(req)]
  );
}

// 1. Tổng quan hệ thống
router.get('/overview', async (_req, res, next) => {
  try {
    const [usersStat, aiVoiceStat, messagesStat, callsStat, activeSessions] = await Promise.all([
      queryOne(
        `SELECT
           COUNT(*)::int AS total_users,
           COUNT(*) FILTER (WHERE status = 'active')::int AS active_users,
           COUNT(*) FILTER (WHERE status = 'locked')::int AS locked_users,
           COUNT(*) FILTER (WHERE role = 'moderator' AND status = 'active')::int AS moderators,
           COUNT(*) FILTER (WHERE role = 'admin' AND status = 'active')::int AS admins
         FROM users WHERE status <> 'deleted'`
      ),
      queryOne(
        `SELECT COUNT(*)::int AS ai_voice_enabled_users
         FROM users u
         LEFT JOIN user_permissions p ON p.user_id = u.id
         WHERE u.status = 'active' AND (u.role IN ('admin', 'moderator') OR COALESCE(p.can_use_ai_voice, 0) = 1)`
      ),
      queryOne(`SELECT COUNT(*)::int AS total_messages FROM messages WHERE deleted_at IS NULL`),
      queryOne(
        `SELECT
           COUNT(*)::int AS total_calls,
           COUNT(*) FILTER (WHERE status IN ('ringing', 'active'))::int AS ongoing_calls,
           COUNT(*) FILTER (WHERE ai_voice_used = 1)::int AS ai_voice_calls
         FROM calls`
      ),
      queryOne(`SELECT COUNT(*)::int AS active_sessions FROM sessions WHERE revoked_at IS NULL AND expires_at > NOW()`),
    ]);

    return res.json({
      overview: {
        ...(usersStat || {}),
        ...(aiVoiceStat || {}),
        ...(messagesStat || {}),
        ...(callsStat || {}),
        ...(activeSessions || {}),
      },
    });
  } catch (err) {
    return next(err);
  }
});

// 2 & 3. Danh sách & tìm kiếm tài khoản
router.get('/users', async (req, res, next) => {
  try {
    const q = sanitizeText(String(req.query.q || ''), 80);
    const role = sanitizeText(String(req.query.role || ''), 20);
    const status = sanitizeText(String(req.query.status || ''), 20);
    const aiVoiceOnly = req.query.aiVoice === '1';

    const clauses = [];
    const params = [];
    let idx = 1;

    if (q) {
      clauses.push(
        `(u.username ILIKE $${idx} OR u.email ILIKE $${idx} OR COALESCE(u.phone, '') ILIKE $${idx} OR COALESCE(p.display_name, '') ILIKE $${idx})`
      );
      params.push(`%${q}%`);
      idx += 1;
    }
    if (['user', 'moderator', 'admin'].includes(role)) {
      clauses.push(`u.role = $${idx}`);
      params.push(role);
      idx += 1;
    }
    if (['active', 'locked', 'deleted'].includes(status)) {
      clauses.push(`u.status = $${idx}`);
      params.push(status);
      idx += 1;
    } else {
      clauses.push(`u.status <> 'deleted'`);
    }
    if (aiVoiceOnly) {
      clauses.push(`(u.role IN ('admin', 'moderator') OR COALESCE(perm.can_use_ai_voice, 0) = 1)`);
    }

    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = await query(
      `SELECT
         u.id, u.username, u.email, u.phone, u.role, u.status, u.created_at,
         p.display_name, p.avatar_key, p.last_seen_at,
         COALESCE(perm.can_use_ai_voice, 0) AS explicit_ai_voice,
         CASE WHEN u.role IN ('admin', 'moderator') OR COALESCE(perm.can_use_ai_voice, 0) = 1 THEN 1 ELSE 0 END AS effective_ai_voice,
         perm.granted_at, perm.revoked_at
       FROM users u
       LEFT JOIN user_profiles p ON p.user_id = u.id
       LEFT JOIN user_permissions perm ON perm.user_id = u.id
       ${where}
       ORDER BY u.created_at DESC
       LIMIT 100`,
      params
    );
    return res.json({ users: rows.rows });
  } catch (err) {
    return next(err);
  }
});

// 4. Xem hồ sơ người dùng
router.get('/users/:id', async (req, res, next) => {
  try {
    const targetId = req.params.id;
    const user = await queryOne(
      `SELECT u.id, u.username, u.email, u.phone, u.role, u.status, u.failed_login_attempts, u.locked_until, u.created_at,
              p.display_name, p.avatar_key, p.bio, p.voice_preset, p.last_seen_at,
              COALESCE(perm.can_use_ai_voice, 0) AS explicit_ai_voice, perm.granted_at, perm.revoked_at, perm.notes
       FROM users u
       LEFT JOIN user_profiles p ON p.user_id = u.id
       LEFT JOIN user_permissions perm ON perm.user_id = u.id
       WHERE u.id = $1 LIMIT 1`,
      [targetId]
    );
    if (!user) return sendError(res, 'Không tìm thấy tài khoản.', 404, 'USER_NOT_FOUND');

    const sessions = await query(
      `SELECT id, user_agent, ip_address, expires_at, revoked_at, created_at
       FROM sessions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 10`,
      [targetId]
    );
    return res.json({ user, recentSessions: sessions.rows });
  } catch (err) {
    return next(err);
  }
});

// 5. Khóa tài khoản
router.post('/users/:id/lock', async (req, res, next) => {
  try {
    const targetId = req.params.id;
    if (targetId === req.user.id) {
      return sendError(res, 'Không thể tự khóa tài khoản Admin đang đăng nhập.', 400, 'CANNOT_LOCK_SELF');
    }
    const reason = sanitizeText(req.body?.reason || 'Khóa bởi Quản trị viên', 200);
    await runTransaction(async (client) => {
      await client.query(`UPDATE users SET status = 'locked', updated_at = NOW() WHERE id = $1`, [targetId]);
      await client.query(`UPDATE sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL`, [targetId]);
    });
    await writeAdminLog(req.user.id, targetId, 'LOCK_USER', { reason }, req);
    return res.json({ success: true, status: 'locked' });
  } catch (err) {
    return next(err);
  }
});

// 6. Mở khóa tài khoản
router.post('/users/:id/unlock', async (req, res, next) => {
  try {
    const targetId = req.params.id;
    await query(
      `UPDATE users SET status = 'active', failed_login_attempts = 0, locked_until = NULL, updated_at = NOW()
       WHERE id = $1 AND status = 'locked'`,
      [targetId]
    );
    await writeAdminLog(req.user.id, targetId, 'UNLOCK_USER', {}, req);
    return res.json({ success: true, status: 'active' });
  } catch (err) {
    return next(err);
  }
});

// 7. Xóa tài khoản theo quy trình an toàn
router.delete('/users/:id', async (req, res, next) => {
  try {
    const targetId = req.params.id;
    if (targetId === req.user.id) {
      return sendError(res, 'Không thể tự xóa tài khoản Admin hiện tại.', 400, 'CANNOT_DELETE_SELF');
    }
    const target = await queryOne(`SELECT id, role, username FROM users WHERE id = $1`, [targetId]);
    if (!target) return sendError(res, 'Không tìm thấy tài khoản.', 404, 'USER_NOT_FOUND');
    if (target.role === 'admin') {
      return sendError(res, 'Không thể xóa trực tiếp tài khoản Admin khác qua API này.', 403, 'PROTECTED_ADMIN');
    }

    const deletedTag = `deleted_${Date.now()}_${target.id.slice(-6)}`;
    await runTransaction(async (client) => {
      await client.query(
        `UPDATE users
         SET status = 'deleted', username = $1, email = $2, phone = NULL, deleted_at = NOW(), updated_at = NOW()
         WHERE id = $3`,
        [deletedTag, `${deletedTag}@deleted.local`, targetId]
      );
      await client.query(
        `UPDATE user_permissions SET can_use_ai_voice = 0, revoked_at = NOW(), updated_at = NOW() WHERE user_id = $1`,
        [targetId]
      );
      await client.query(`UPDATE sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL`, [targetId]);
    });
    await writeAdminLog(req.user.id, targetId, 'SAFE_DELETE_USER', { previousUsername: target.username }, req);
    return res.json({ success: true, status: 'deleted' });
  } catch (err) {
    return next(err);
  }
});

// Nâng/hạ vai trò Người điều hành (moderator <-> user)
router.post('/users/:id/role', async (req, res, next) => {
  try {
    const targetId = req.params.id;
    if (targetId === req.user.id) {
      return sendError(res, 'Không thể tự thay đổi vai trò của chính mình.', 400, 'CANNOT_CHANGE_SELF_ROLE');
    }
    const role = req.body?.role;
    if (role !== 'user' && role !== 'moderator') {
      return sendError(res, 'Vai trò hợp lệ là user hoặc moderator.', 400, 'INVALID_ROLE');
    }

    const target = await queryOne(`SELECT id, role FROM users WHERE id = $1`, [targetId]);
    if (!target) return sendError(res, 'Không tìm thấy tài khoản.', 404, 'USER_NOT_FOUND');
    if (target.role === 'admin') return sendError(res, 'Không thể hạ quyền Admin.', 403, 'PROTECTED_ADMIN');

    const aiVoiceVal = role === 'moderator' ? 1 : 0;
    await runTransaction(async (client) => {
      await client.query(`UPDATE users SET role = $1, updated_at = NOW() WHERE id = $2`, [role, targetId]);
      await client.query(
        `INSERT INTO user_permissions (user_id, can_use_ai_voice, granted_by, granted_at, notes, updated_at)
         VALUES ($1, $2, $3, NOW(), $4, NOW())
         ON CONFLICT (user_id) DO UPDATE SET
           can_use_ai_voice = EXCLUDED.can_use_ai_voice,
           granted_by = EXCLUDED.granted_by,
           notes = EXCLUDED.notes,
           updated_at = NOW()`,
        [targetId, aiVoiceVal, req.user.id, role === 'moderator' ? 'Cấp quyền Người điều hành' : 'Chuyển về người dùng thường']
      );
    });
    await writeAdminLog(req.user.id, targetId, 'CHANGE_USER_ROLE', { from: target.role, to: role }, req);
    return res.json({ success: true, role });
  } catch (err) {
    return next(err);
  }
});

// 8. Cấp quyền AI Voice
router.post('/users/:id/ai-voice/grant', async (req, res, next) => {
  try {
    const targetId = req.params.id;
    const notes = sanitizeText(req.body?.notes || 'Cấp quyền AI Voice bởi Admin', 200);
    await query(
      `INSERT INTO user_permissions (user_id, can_use_ai_voice, granted_by, granted_at, revoked_at, notes, updated_at)
       VALUES ($1, 1, $2, NOW(), NULL, $3, NOW())
       ON CONFLICT (user_id) DO UPDATE SET
         can_use_ai_voice = 1,
         granted_by = EXCLUDED.granted_by,
         granted_at = NOW(),
         revoked_at = NULL,
         notes = EXCLUDED.notes,
         updated_at = NOW()`,
      [targetId, req.user.id, notes]
    );
    await writeAdminLog(req.user.id, targetId, 'GRANT_AI_VOICE', { notes }, req);
    return res.json({ success: true, canUseAiVoice: true });
  } catch (err) {
    return next(err);
  }
});

// 9. Thu hồi quyền AI Voice
router.post('/users/:id/ai-voice/revoke', async (req, res, next) => {
  try {
    const targetId = req.params.id;
    const target = await queryOne(`SELECT role FROM users WHERE id = $1`, [targetId]);
    if (!target) return sendError(res, 'Không tìm thấy tài khoản.', 404, 'USER_NOT_FOUND');
    if (target.role === 'admin') {
      return sendError(res, 'Admin luôn có quyền AI Voice mặc định.', 400, 'ADMIN_DEFAULT_AI_VOICE');
    }

    await runTransaction(async (client) => {
      await client.query(
        `INSERT INTO user_permissions (user_id, can_use_ai_voice, revoked_at, notes, updated_at)
         VALUES ($1, 0, NOW(), 'Thu hồi bởi Admin', NOW())
         ON CONFLICT (user_id) DO UPDATE SET
           can_use_ai_voice = 0,
           revoked_at = NOW(),
           notes = 'Thu hồi bởi Admin',
           updated_at = NOW()`,
        [targetId]
      );
      if (target.role === 'moderator') {
        await client.query(`UPDATE users SET role = 'user', updated_at = NOW() WHERE id = $1`, [targetId]);
      }
    });
    await writeAdminLog(req.user.id, targetId, 'REVOKE_AI_VOICE', { previousRole: target.role }, req);
    return res.json({ success: true, canUseAiVoice: false });
  } catch (err) {
    return next(err);
  }
});

// 10. Xem trạng thái hoạt động
router.get('/activity', async (_req, res, next) => {
  try {
    const [ongoingCalls, recentSessions] = await Promise.all([
      query(
        `SELECT c.id, c.status, c.ai_voice_used, c.started_at,
                p1.display_name AS caller_name, p2.display_name AS callee_name
         FROM calls c
         LEFT JOIN user_profiles p1 ON p1.user_id = c.caller_id
         LEFT JOIN user_profiles p2 ON p2.user_id = c.callee_id
         WHERE c.status IN ('ringing', 'active')
         ORDER BY c.started_at DESC LIMIT 30`
      ),
      query(
        `SELECT s.id, s.ip_address, s.user_agent, s.created_at, s.expires_at,
                u.username, u.role, p.display_name, p.last_seen_at
         FROM sessions s
         INNER JOIN users u ON u.id = s.user_id
         LEFT JOIN user_profiles p ON p.user_id = u.id
         WHERE s.revoked_at IS NULL AND s.expires_at > NOW()
         ORDER BY s.created_at DESC LIMIT 40`
      ),
    ]);
    return res.json({ ongoingCalls: ongoingCalls.rows, activeSessions: recentSessions.rows });
  } catch (err) {
    return next(err);
  }
});

// 11. Lịch sử quản trị
router.get('/logs', async (_req, res, next) => {
  try {
    const rows = await query(
      `SELECT l.id, l.action, l.details_json, l.ip_address, l.created_at,
              a.username AS actor_username, t.username AS target_username
       FROM admin_logs l
       LEFT JOIN users a ON a.id = l.actor_id
       LEFT JOIN users t ON t.id = l.target_user_id
       ORDER BY l.created_at DESC
       LIMIT 100`
    );
    return res.json({ logs: rows.rows });
  } catch (err) {
    return next(err);
  }
});

// 12. Thông số hệ thống
router.get('/settings', async (_req, res, next) => {
  try {
    const rows = await query(`SELECT key, value_json, updated_at FROM system_settings ORDER BY key ASC`);
    const settings = {};
    for (const r of rows.rows) {
      try { settings[r.key] = JSON.parse(r.value_json); } catch { settings[r.key] = r.value_json; }
    }
    return res.json({ settings });
  } catch (err) {
    return next(err);
  }
});

router.put('/settings', async (req, res, next) => {
  try {
    const incoming = req.body?.settings;
    if (!incoming || typeof incoming !== 'object') {
      return sendError(res, 'Thiếu dữ liệu cấu hình hệ thống.', 400, 'INVALID_SETTINGS');
    }

    const ALLOWED_KEYS = new Set([
      'registration_enabled',
      'ai_voice_default_adapter',
      'ai_voice_strict_moderator_only',
      'max_image_mb',
      'max_voice_mb',
      'max_file_mb',
      'call_ring_timeout_sec',
    ]);

    const changed = {};
    await runTransaction(async (client) => {
      for (const [key, val] of Object.entries(incoming)) {
        if (!ALLOWED_KEYS.has(key)) continue;
        changed[key] = val;
        await client.query(
          `INSERT INTO system_settings (key, value_json, updated_by, updated_at)
           VALUES ($1, $2, $3, NOW())
           ON CONFLICT (key) DO UPDATE SET
             value_json = EXCLUDED.value_json,
             updated_by = EXCLUDED.updated_by,
             updated_at = NOW()`,
          [key, JSON.stringify(val), req.user.id]
        );
      }
    });

    if (Object.keys(changed).length > 0) {
      await writeAdminLog(req.user.id, null, 'UPDATE_SYSTEM_SETTINGS', changed, req);
    }
    return res.json({ success: true, updated: changed });
  } catch (err) {
    return next(err);
  }
});

export default router;
