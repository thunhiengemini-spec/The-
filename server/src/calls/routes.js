import { Router } from 'express';
import { query, queryOne, runTransaction } from '../db/pool.js';
import { requireAuth } from '../middleware/auth.js';
import { pushRealtimeEvent } from '../realtime/hub.js';
import { generateId, signLiveKitAudioToken } from '../utils/crypto.js';
import { makeDirectKey, sanitizeText, sendError } from '../utils/response.js';

const router = Router();

function getLiveKitConfig() {
  const url = process.env.LIVEKIT_URL || '';
  const apiKey = process.env.LIVEKIT_API_KEY || '';
  const apiSecret = process.env.LIVEKIT_API_SECRET || '';
  if (!url || !apiKey || !apiSecret) return null;
  return { url, apiKey, apiSecret };
}

router.get('/calls', requireAuth, async (req, res, next) => {
  try {
    const rows = await query(
      `SELECT
         c.id, c.conversation_id, c.caller_id, c.callee_id, c.room_name, c.status,
         c.ai_voice_used, c.started_at, c.answered_at, c.ended_at, c.duration_sec,
         peer.id AS peer_id,
         peer.username AS peer_username,
         peer_p.display_name AS peer_display_name,
         peer_p.avatar_key AS peer_avatar_key
       FROM calls c
       INNER JOIN users peer ON peer.id = CASE WHEN c.caller_id = $1 THEN c.callee_id ELSE c.caller_id END
       INNER JOIN user_profiles peer_p ON peer_p.user_id = peer.id
       WHERE c.caller_id = $1 OR c.callee_id = $1
       ORDER BY c.started_at DESC
       LIMIT 60`,
      [req.user.id]
    );
    return res.json({ calls: rows.rows });
  } catch (err) {
    return next(err);
  }
});

router.post('/calls/start', requireAuth, async (req, res, next) => {
  try {
    const lk = getLiveKitConfig();
    if (!lk) {
      return sendError(
        res,
        'Hệ thống gọi thoại LiveKit chưa được cấu hình biến môi trường (LIVEKIT_URL / API_KEY / API_SECRET).',
        503,
        'LIVEKIT_NOT_CONFIGURED'
      );
    }

    const body = req.body || {};
    const calleeId = sanitizeText(body.calleeId || '', 64);
    if (!calleeId || calleeId === req.user.id) {
      return sendError(res, 'Tài khoản người nhận cuộc gọi không hợp lệ.', 400, 'INVALID_CALLEE');
    }
    if (body.useAiVoice && !req.user.canUseAiVoice) {
      return sendError(res, 'Tài khoản của bạn không có quyền bật AI Voice khi gọi thoại.', 403, 'AI_VOICE_FORBIDDEN');
    }

    const callee = await queryOne(
      `SELECT u.id, u.username, p.display_name, p.avatar_key
       FROM users u
       INNER JOIN user_profiles p ON p.user_id = u.id
       WHERE u.id = $1 AND u.status = 'active' LIMIT 1`,
      [calleeId]
    );
    if (!callee) {
      return sendError(res, 'Người nhận không tồn tại hoặc đang bị khóa.', 404, 'CALLEE_NOT_FOUND');
    }

    let conversationId = sanitizeText(body.conversationId || '', 64);
    if (!conversationId) {
      const directKey = makeDirectKey(req.user.id, calleeId);
      const conv = await queryOne(`SELECT id FROM conversations WHERE direct_key = $1 LIMIT 1`, [directKey]);
      if (conv) {
        conversationId = conv.id;
      } else {
        conversationId = generateId('conv');
        await runTransaction(async (client) => {
          await client.query(`INSERT INTO conversations (id, type, direct_key) VALUES ($1, 'direct', $2)`, [
            conversationId,
            directKey,
          ]);
          await client.query(
            `INSERT INTO conversation_members (conversation_id, user_id) VALUES ($1, $2), ($1, $3)`,
            [conversationId, req.user.id, calleeId]
          );
        });
      }
    }

    const callId = generateId('call');
    const roomName = `aiconnect_voice_${callId}`;
    const aiVoiceFlag = body.useAiVoice && req.user.canUseAiVoice ? 1 : 0;
    const nowIso = new Date().toISOString();

    await runTransaction(async (client) => {
      await client.query(
        `INSERT INTO calls (id, conversation_id, caller_id, callee_id, room_name, status, ai_voice_used, started_at)
         VALUES ($1, $2, $3, $4, $5, 'ringing', $6, $7)`,
        [callId, conversationId, req.user.id, calleeId, roomName, aiVoiceFlag, nowIso]
      );
      await client.query(
        `INSERT INTO call_participants (id, call_id, user_id, role, joined_at, ai_voice_enabled)
         VALUES ($1, $2, $3, 'caller', $4, $5), ($6, $2, $7, 'callee', NULL, 0)`,
        [generateId('cp'), callId, req.user.id, nowIso, aiVoiceFlag, generateId('cp'), calleeId]
      );
      await client.query(
        `INSERT INTO notification_records (id, user_id, type, title, body, payload_json)
         VALUES ($1, $2, 'incoming_call', 'Cuộc gọi thoại đến', $3, $4)`,
        [
          generateId('ntf'),
          calleeId,
          `${req.user.displayName} đang gọi thoại cho bạn.`,
          JSON.stringify({ callId, callerId: req.user.id, roomName }),
        ]
      );
    });

    const livekitToken = signLiveKitAudioToken({
      apiKey: lk.apiKey,
      apiSecret: lk.apiSecret,
      identity: req.user.id,
      name: req.user.displayName,
      roomName,
      ttlSeconds: 3600,
      metadata: { callId, role: 'caller', audioOnly: true },
    });

    pushRealtimeEvent(calleeId, {
      type: 'incoming_call',
      call: {
        id: callId,
        conversationId,
        roomName,
        caller: { id: req.user.id, displayName: req.user.displayName, avatarKey: req.user.avatarKey },
        startedAt: nowIso,
      },
    });

    return res.status(201).json({
      call: {
        id: callId,
        conversationId,
        roomName,
        status: 'ringing',
        callee,
        aiVoiceEnabled: aiVoiceFlag === 1,
      },
      livekit: { url: lk.url, token: livekitToken, roomName },
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/calls/:id/answer', requireAuth, async (req, res, next) => {
  try {
    const lk = getLiveKitConfig();
    if (!lk) return sendError(res, 'LiveKit chưa được cấu hình.', 503, 'LIVEKIT_NOT_CONFIGURED');

    const callId = req.params.id;
    const call = await queryOne(`SELECT * FROM calls WHERE id = $1 LIMIT 1`, [callId]);
    if (!call || call.callee_id !== req.user.id) {
      return sendError(res, 'Cuộc gọi không tồn tại hoặc không thuộc quyền nhận của bạn.', 404, 'CALL_NOT_FOUND');
    }
    if (call.status !== 'ringing') {
      return sendError(res, 'Cuộc gọi đã kết thúc hoặc không còn ở trạng thái đổ chuông.', 409, 'CALL_NOT_RINGING');
    }

    const nowIso = new Date().toISOString();
    await runTransaction(async (client) => {
      await client.query(`UPDATE calls SET status = 'active', answered_at = $1 WHERE id = $2`, [nowIso, callId]);
      await client.query(`UPDATE call_participants SET joined_at = $1 WHERE call_id = $2 AND user_id = $3`, [
        nowIso,
        callId,
        req.user.id,
      ]);
    });

    const livekitToken = signLiveKitAudioToken({
      apiKey: lk.apiKey,
      apiSecret: lk.apiSecret,
      identity: req.user.id,
      name: req.user.displayName,
      roomName: call.room_name,
      ttlSeconds: 3600,
      metadata: { callId, role: 'callee', audioOnly: true },
    });

    pushRealtimeEvent(call.caller_id, { type: 'call_answered', callId, answeredAt: nowIso });
    return res.json({
      call: { id: callId, status: 'active', roomName: call.room_name, answeredAt: nowIso },
      livekit: { url: lk.url, token: livekitToken, roomName: call.room_name },
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/calls/:id/reject', requireAuth, async (req, res, next) => {
  try {
    const callId = req.params.id;
    const call = await queryOne(`SELECT * FROM calls WHERE id = $1 LIMIT 1`, [callId]);
    if (!call || (call.callee_id !== req.user.id && call.caller_id !== req.user.id)) {
      return sendError(res, 'Không tìm thấy cuộc gọi.', 404, 'CALL_NOT_FOUND');
    }

    await query(`UPDATE calls SET status = 'rejected', ended_at = NOW() WHERE id = $1`, [callId]);
    const peerId = call.caller_id === req.user.id ? call.callee_id : call.caller_id;
    pushRealtimeEvent(peerId, { type: 'call_rejected', callId, byUserId: req.user.id });
    return res.json({ success: true, status: 'rejected' });
  } catch (err) {
    return next(err);
  }
});

router.post('/calls/:id/end', requireAuth, async (req, res, next) => {
  try {
    const callId = req.params.id;
    const call = await queryOne(`SELECT * FROM calls WHERE id = $1 LIMIT 1`, [callId]);
    if (!call || (call.callee_id !== req.user.id && call.caller_id !== req.user.id)) {
      return sendError(res, 'Không tìm thấy cuộc gọi.', 404, 'CALL_NOT_FOUND');
    }

    const nowIso = new Date().toISOString();
    const isMissed = call.status === 'ringing' && call.caller_id === req.user.id;
    const finalStatus = isMissed ? 'missed' : 'ended';
    const durationSec = call.answered_at
      ? Math.max(0, Math.round((Date.now() - new Date(call.answered_at).getTime()) / 1000))
      : 0;

    await runTransaction(async (client) => {
      await client.query(`UPDATE calls SET status = $1, ended_at = $2, duration_sec = $3 WHERE id = $4`, [
        finalStatus,
        nowIso,
        durationSec,
        callId,
      ]);
      await client.query(`UPDATE call_participants SET left_at = $1 WHERE call_id = $2 AND left_at IS NULL`, [
        nowIso,
        callId,
      ]);
      if (isMissed) {
        await client.query(
          `INSERT INTO notification_records (id, user_id, type, title, body, payload_json)
           VALUES ($1, $2, 'missed_call', 'Cuộc gọi nhỡ', $3, $4)`,
          [
            generateId('ntf'),
            call.callee_id,
            `Bạn có một cuộc gọi nhỡ từ ${req.user.displayName}.`,
            JSON.stringify({ callId, callerId: req.user.id }),
          ]
        );
      }
    });

    const peerId = call.caller_id === req.user.id ? call.callee_id : call.caller_id;
    pushRealtimeEvent(peerId, { type: 'call_ended', callId, status: finalStatus, durationSec });
    return res.json({ success: true, status: finalStatus, durationSec });
  } catch (err) {
    return next(err);
  }
});

router.post('/calls/:id/token', requireAuth, async (req, res, next) => {
  try {
    const lk = getLiveKitConfig();
    if (!lk) return sendError(res, 'LiveKit chưa được cấu hình.', 503, 'LIVEKIT_NOT_CONFIGURED');

    const callId = req.params.id;
    const call = await queryOne(`SELECT * FROM calls WHERE id = $1 LIMIT 1`, [callId]);
    if (!call || (call.callee_id !== req.user.id && call.caller_id !== req.user.id)) {
      return sendError(res, 'Không có quyền tham gia cuộc gọi này.', 403, 'CALL_FORBIDDEN');
    }
    if (!['ringing', 'active'].includes(call.status)) {
      return sendError(res, 'Cuộc gọi đã kết thúc.', 409, 'CALL_ENDED');
    }

    const livekitToken = signLiveKitAudioToken({
      apiKey: lk.apiKey,
      apiSecret: lk.apiSecret,
      identity: req.user.id,
      name: req.user.displayName,
      roomName: call.room_name,
      ttlSeconds: 3600,
      metadata: { callId, reconnect: true, audioOnly: true },
    });

    return res.json({ livekit: { url: lk.url, token: livekitToken, roomName: call.room_name } });
  } catch (err) {
    return next(err);
  }
});

export default router;
