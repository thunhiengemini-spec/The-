import { Router } from 'express';
import { query } from '../db/pool.js';
import { requireAuth } from '../middleware/auth.js';

const router = Router();

router.get('/notifications', requireAuth, async (req, res, next) => {
  try {
    const rows = await query(
      `SELECT id, type, title, body, payload_json, is_read, created_at
       FROM notification_records
       WHERE user_id = $1
       ORDER BY created_at DESC
       LIMIT 50`,
      [req.user.id]
    );
    return res.json({ notifications: rows.rows });
  } catch (err) {
    return next(err);
  }
});

router.post('/notifications/read-all', requireAuth, async (req, res, next) => {
  try {
    await query(`UPDATE notification_records SET is_read = 1 WHERE user_id = $1 AND is_read = 0`, [req.user.id]);
    return res.json({ success: true });
  } catch (err) {
    return next(err);
  }
});

export default router;
