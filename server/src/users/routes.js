import { Router } from 'express';
import { query, queryOne, runTransaction } from '../db/pool.js';
import { requireAuth } from '../middleware/auth.js';
import { pushRealtimeEvent } from '../realtime/hub.js';
import { generateId } from '../utils/crypto.js';
import { sanitizeText, sendError } from '../utils/response.js';

const router = Router();

router.put('/profile', requireAuth, async (req, res, next) => {
  try {
    const body = req.body || {};
    const displayName = sanitizeText(body.displayName ?? req.user.displayName, 60);
    const bio = sanitizeText(body.bio ?? req.user.bio, 240);
    const avatarKey =
      typeof body.avatarKey === 'string' && body.avatarKey.startsWith(`avatars/${req.user.id}/`)
        ? body.avatarKey
        : req.user.avatarKey;

    if (displayName.length < 2) {
      return sendError(res, 'Tên hiển thị phải có tối thiểu 2 ký tự.', 400, 'INVALID_DISPLAY_NAME');
    }

    await query(
      `UPDATE user_profiles SET display_name = $1, bio = $2, avatar_key = $3, updated_at = NOW() WHERE user_id = $4`,
      [displayName, bio, avatarKey, req.user.id]
    );
    return res.json({ success: true, profile: { displayName, bio, avatarKey } });
  } catch (err) {
    return next(err);
  }
});

router.get('/users/search', requireAuth, async (req, res, next) => {
  try {
    const q = sanitizeText(String(req.query.q || ''), 60);
    if (q.length < 2) return res.json({ users: [] });

    const pattern = `%${q}%`;
    const rows = await query(
      `SELECT u.id, u.username, p.display_name, p.avatar_key, p.bio, p.last_seen_at,
              f.status AS friendship_status, f.requester_id
       FROM users u
       INNER JOIN user_profiles p ON p.user_id = u.id
       LEFT JOIN friendships f
         ON (f.requester_id = $1 AND f.addressee_id = u.id)
         OR (f.requester_id = u.id AND f.addressee_id = $1)
       WHERE u.id <> $1
         AND u.status = 'active'
         AND (u.username ILIKE $2 OR p.display_name ILIKE $2 OR u.email ILIKE $2 OR COALESCE(u.phone, '') ILIKE $2)
       LIMIT 25`,
      [req.user.id, pattern]
    );
    return res.json({ users: rows.rows });
  } catch (err) {
    return next(err);
  }
});

router.get('/friends', requireAuth, async (req, res, next) => {
  try {
    const [friends, incoming, outgoing] = await Promise.all([
      query(
        `SELECT f.id AS friendship_id, f.status, f.created_at,
                u.id, u.username, p.display_name, p.avatar_key, p.bio, p.last_seen_at
         FROM friendships f
         INNER JOIN users u ON u.id = CASE WHEN f.requester_id = $1 THEN f.addressee_id ELSE f.requester_id END
         INNER JOIN user_profiles p ON p.user_id = u.id
         WHERE (f.requester_id = $1 OR f.addressee_id = $1)
           AND f.status = 'accepted'
           AND u.status = 'active'
         ORDER BY p.display_name ASC`,
        [req.user.id]
      ),
      query(
        `SELECT f.id AS friendship_id, f.created_at, u.id, u.username, p.display_name, p.avatar_key
         FROM friendships f
         INNER JOIN users u ON u.id = f.requester_id
         INNER JOIN user_profiles p ON p.user_id = u.id
         WHERE f.addressee_id = $1 AND f.status = 'pending' AND u.status = 'active'
         ORDER BY f.created_at DESC`,
        [req.user.id]
      ),
      query(
        `SELECT f.id AS friendship_id, f.created_at, u.id, u.username, p.display_name, p.avatar_key
         FROM friendships f
         INNER JOIN users u ON u.id = f.addressee_id
         INNER JOIN user_profiles p ON p.user_id = u.id
         WHERE f.requester_id = $1 AND f.status = 'pending' AND u.status = 'active'
         ORDER BY f.created_at DESC`,
        [req.user.id]
      ),
    ]);

    return res.json({
      friends: friends.rows,
      incomingRequests: incoming.rows,
      outgoingRequests: outgoing.rows,
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/friends/request', requireAuth, async (req, res, next) => {
  try {
    const targetId = sanitizeText(req.body?.targetUserId || '', 64);
    if (!targetId || targetId === req.user.id) {
      return sendError(res, 'Tài khoản mục tiêu không hợp lệ.', 400, 'INVALID_TARGET');
    }

    const target = await queryOne(`SELECT id FROM users WHERE id = $1 AND status = 'active'`, [targetId]);
    if (!target) return sendError(res, 'Không tìm thấy người dùng.', 404, 'USER_NOT_FOUND');

    const existing = await queryOne(
      `SELECT id, status, requester_id FROM friendships
       WHERE (requester_id = $1 AND addressee_id = $2) OR (requester_id = $2 AND addressee_id = $1)
       LIMIT 1`,
      [req.user.id, targetId]
    );

    if (existing) {
      if (existing.status === 'accepted') return sendError(res, 'Hai bạn đã là bạn bè.', 409, 'ALREADY_FRIENDS');
      if (existing.status === 'blocked') return sendError(res, 'Không thể gửi lời mời kết bạn cho người này.', 403, 'BLOCKED');
      if (existing.status === 'pending') return sendError(res, 'Đã có lời mời kết bạn đang chờ xử lý.', 409, 'PENDING_EXISTS');

      await query(
        `UPDATE friendships SET requester_id = $1, addressee_id = $2, status = 'pending', updated_at = NOW() WHERE id = $3`,
        [req.user.id, targetId, existing.id]
      );
      return res.json({ success: true, friendshipId: existing.id });
    }

    const friendshipId = generateId('fr');
    const notifId = generateId('ntf');
    await runTransaction(async (client) => {
      await client.query(
        `INSERT INTO friendships (id, requester_id, addressee_id, status) VALUES ($1, $2, $3, 'pending')`,
        [friendshipId, req.user.id, targetId]
      );
      await client.query(
        `INSERT INTO notification_records (id, user_id, type, title, body, payload_json)
         VALUES ($1, $2, 'friend_request', 'Lời mời kết bạn mới', $3, $4)`,
        [
          notifId,
          targetId,
          `${req.user.displayName} muốn kết bạn với bạn.`,
          JSON.stringify({ friendshipId, fromUserId: req.user.id }),
        ]
      );
    });

    pushRealtimeEvent(targetId, {
      type: 'friend_request',
      friendshipId,
      fromUser: { id: req.user.id, displayName: req.user.displayName, avatarKey: req.user.avatarKey },
    });

    return res.status(201).json({ success: true, friendshipId });
  } catch (err) {
    return next(err);
  }
});

router.post('/friends/:id/respond', requireAuth, async (req, res, next) => {
  try {
    const friendshipId = req.params.id;
    const action = req.body?.action;
    if (action !== 'accept' && action !== 'decline') {
      return sendError(res, 'Hành động phải là accept hoặc decline.', 400, 'INVALID_ACTION');
    }

    const row = await queryOne(
      `SELECT id, requester_id, addressee_id, status FROM friendships WHERE id = $1 LIMIT 1`,
      [friendshipId]
    );
    if (!row || row.addressee_id !== req.user.id || row.status !== 'pending') {
      return sendError(res, 'Lời mời kết bạn không hợp lệ.', 404, 'REQUEST_NOT_FOUND');
    }

    const nextStatus = action === 'accept' ? 'accepted' : 'declined';
    await query(`UPDATE friendships SET status = $1, updated_at = NOW() WHERE id = $2`, [nextStatus, friendshipId]);

    if (nextStatus === 'accepted') {
      const notifId = generateId('ntf');
      await query(
        `INSERT INTO notification_records (id, user_id, type, title, body, payload_json)
         VALUES ($1, $2, 'friend_accepted', 'Đã chấp nhận kết bạn', $3, $4)`,
        [
          notifId,
          row.requester_id,
          `${req.user.displayName} đã đồng ý lời mời kết bạn của bạn.`,
          JSON.stringify({ friendshipId, userId: req.user.id }),
        ]
      );

      pushRealtimeEvent(row.requester_id, {
        type: 'friend_accepted',
        friendshipId,
        byUser: { id: req.user.id, displayName: req.user.displayName },
      });
    }

    return res.json({ success: true, status: nextStatus });
  } catch (err) {
    return next(err);
  }
});

router.delete('/friends/:id', requireAuth, async (req, res, next) => {
  try {
    const result = await query(
      `DELETE FROM friendships WHERE id = $1 AND (requester_id = $2 OR addressee_id = $2)`,
      [req.params.id, req.user.id]
    );
    if (!result.rowCount) return sendError(res, 'Không tìm thấy liên hệ để xóa.', 404, 'NOT_FOUND');
    return res.json({ success: true });
  } catch (err) {
    return next(err);
  }
});

export default router;
