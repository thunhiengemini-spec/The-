import { Router } from 'express';
import { query, queryOne, runTransaction } from '../db/pool.js';
import { requireAuth } from '../middleware/auth.js';
import { pushConversationEvent, pushRealtimeEvent } from '../realtime/hub.js';
import { generateId } from '../utils/crypto.js';
import { makeDirectKey, sanitizeText, sendError } from '../utils/response.js';

const router = Router();

async function assertConversationMember(conversationId, userId) {
  const row = await queryOne(
    `SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2 LIMIT 1`,
    [conversationId, userId]
  );
  return Boolean(row);
}

router.get('/conversations', requireAuth, async (req, res, next) => {
  try {
    const rows = await query(
      `SELECT
         c.id,
         c.type,
         c.last_message_id,
         c.last_message_preview,
         c.last_message_at,
         peer.id AS peer_id,
         peer.username AS peer_username,
         peer_p.display_name AS peer_display_name,
         peer_p.avatar_key AS peer_avatar_key,
         peer_p.last_seen_at AS peer_last_seen_at,
         (
           SELECT COUNT(*)::int
           FROM messages m
           WHERE m.conversation_id = c.id
             AND m.sender_id <> $1
             AND m.delivery_status <> 'read'
             AND m.deleted_at IS NULL
         ) AS unread_count
       FROM conversation_members cm
       INNER JOIN conversations c ON c.id = cm.conversation_id
       INNER JOIN conversation_members peer_cm ON peer_cm.conversation_id = c.id AND peer_cm.user_id <> $1
       INNER JOIN users peer ON peer.id = peer_cm.user_id
       INNER JOIN user_profiles peer_p ON peer_p.user_id = peer.id
       WHERE cm.user_id = $1
       ORDER BY COALESCE(c.last_message_at, c.created_at) DESC`,
      [req.user.id]
    );
    return res.json({ conversations: rows.rows });
  } catch (err) {
    return next(err);
  }
});

router.post('/conversations/direct', requireAuth, async (req, res, next) => {
  try {
    const peerUserId = sanitizeText(req.body?.peerUserId || '', 64);
    if (!peerUserId || peerUserId === req.user.id) {
      return sendError(res, 'Người nhận không hợp lệ.', 400, 'INVALID_PEER');
    }

    const peer = await queryOne(`SELECT id FROM users WHERE id = $1 AND status = 'active'`, [peerUserId]);
    if (!peer) return sendError(res, 'Không tìm thấy tài khoản người nhận.', 404, 'PEER_NOT_FOUND');

    const directKey = makeDirectKey(req.user.id, peerUserId);
    const existing = await queryOne(`SELECT id FROM conversations WHERE direct_key = $1 LIMIT 1`, [directKey]);
    if (existing) {
      return res.json({ conversationId: existing.id, created: false });
    }

    const conversationId = generateId('conv');
    await runTransaction(async (client) => {
      await client.query(`INSERT INTO conversations (id, type, direct_key) VALUES ($1, 'direct', $2)`, [
        conversationId,
        directKey,
      ]);
      await client.query(
        `INSERT INTO conversation_members (conversation_id, user_id) VALUES ($1, $2), ($1, $3)`,
        [conversationId, req.user.id, peerUserId]
      );
    });

    return res.status(201).json({ conversationId, created: true });
  } catch (err) {
    return next(err);
  }
});

router.get('/conversations/:id/messages', requireAuth, async (req, res, next) => {
  try {
    const conversationId = req.params.id;
    if (!(await assertConversationMember(conversationId, req.user.id))) {
      return sendError(res, 'Bạn không có quyền xem hội thoại riêng tư này.', 403, 'CONVERSATION_FORBIDDEN');
    }

    const limit = Math.min(100, Math.max(10, Number(req.query.limit || 50)));
    const rows = await query(
      `SELECT
         m.id, m.conversation_id, m.sender_id, m.message_type, m.content,
         m.delivery_status, m.reply_to_id, m.created_at, m.deleted_at,
         p.display_name AS sender_name,
         a.id AS attachment_id, a.r2_key AS attachment_key, a.file_name, a.mime_type AS attachment_mime, a.file_size AS attachment_size,
         v.id AS voice_id, v.r2_key AS voice_key, v.mime_type AS voice_mime, v.file_size AS voice_size,
         v.duration_ms, v.ai_voice_applied, v.voice_adapter
       FROM messages m
       LEFT JOIN user_profiles p ON p.user_id = m.sender_id
       LEFT JOIN message_attachments a ON a.message_id = m.id
       LEFT JOIN voice_messages v ON v.message_id = m.id
       WHERE m.conversation_id = $1
       ORDER BY m.created_at DESC
       LIMIT $2`,
      [conversationId, limit]
    );

    await query(
      `UPDATE messages SET delivery_status = 'delivered'
       WHERE conversation_id = $1 AND sender_id <> $2 AND delivery_status = 'sent'`,
      [conversationId, req.user.id]
    );

    return res.json({ messages: rows.rows.reverse() });
  } catch (err) {
    return next(err);
  }
});

router.post('/conversations/:id/messages', requireAuth, async (req, res, next) => {
  try {
    const conversationId = req.params.id;
    if (!(await assertConversationMember(conversationId, req.user.id))) {
      return sendError(res, 'Bạn không có quyền gửi tin nhắn vào hội thoại này.', 403, 'CONVERSATION_FORBIDDEN');
    }

    const body = req.body || {};
    const messageType = body.messageType || 'text';
    if (!['text', 'image', 'file', 'voice'].includes(messageType)) {
      return sendError(res, 'Loại tin nhắn không được hỗ trợ.', 400, 'INVALID_MESSAGE_TYPE');
    }

    const content = sanitizeText(body.content || '', 4000);
    if (messageType === 'text' && !content) {
      return sendError(res, 'Nội dung tin nhắn không được để trống.', 400, 'EMPTY_MESSAGE');
    }

    if (messageType === 'voice' && body.voice?.aiVoiceApplied && !req.user.canUseAiVoice) {
      return sendError(res, 'Tài khoản của bạn không có quyền sử dụng AI Voice cho tin nhắn thoại.', 403, 'AI_VOICE_FORBIDDEN');
    }

    const messageId = generateId('msg');
    const nowIso = new Date().toISOString();
    let preview = content.slice(0, 120);

    if ((messageType === 'image' || messageType === 'file') && body.attachment) {
      if (!String(body.attachment.r2Key || '').startsWith(`chat/${conversationId}/`)) {
        return sendError(res, 'Khóa tệp đính kèm không thuộc hội thoại này.', 403, 'INVALID_ATTACHMENT_KEY');
      }
      preview = messageType === 'image' ? '[Hình ảnh]' : `[Tệp] ${sanitizeText(body.attachment.fileName, 60)}`;
    } else if (messageType === 'voice' && body.voice) {
      if (!String(body.voice.r2Key || '').startsWith(`voice/${conversationId}/`)) {
        return sendError(res, 'Khóa tin nhắn thoại không thuộc hội thoại này.', 403, 'INVALID_VOICE_KEY');
      }
      preview = '[Tin nhắn thoại]';
    }

    await runTransaction(async (client) => {
      await client.query(
        `INSERT INTO messages (id, conversation_id, sender_id, message_type, content, delivery_status, reply_to_id, created_at)
         VALUES ($1, $2, $3, $4, $5, 'sent', $6, $7)`,
        [messageId, conversationId, req.user.id, messageType, content, body.replyToId || null, nowIso]
      );

      if ((messageType === 'image' || messageType === 'file') && body.attachment) {
        await client.query(
          `INSERT INTO message_attachments (id, message_id, uploader_id, r2_key, file_name, mime_type, file_size, sha256)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            generateId('att'),
            messageId,
            req.user.id,
            body.attachment.r2Key,
            sanitizeText(body.attachment.fileName, 180) || 'tep-dinh-kem',
            sanitizeText(body.attachment.mimeType, 120),
            Math.max(1, Number(body.attachment.fileSize || 1)),
            body.attachment.sha256 || null,
          ]
        );
      } else if (messageType === 'voice' && body.voice) {
        const aiApplied = body.voice.aiVoiceApplied && req.user.canUseAiVoice ? 1 : 0;
        await client.query(
          `INSERT INTO voice_messages (id, message_id, uploader_id, r2_key, mime_type, file_size, duration_ms, ai_voice_applied, voice_adapter)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [
            generateId('voc'),
            messageId,
            req.user.id,
            body.voice.r2Key,
            sanitizeText(body.voice.mimeType, 120),
            Math.max(1, Number(body.voice.fileSize || 1)),
            Math.min(600000, Math.max(500, Math.round(Number(body.voice.durationMs || 1000)))),
            aiApplied,
            aiApplied ? sanitizeText(body.voice.voiceAdapter || 'local-dsp', 60) : null,
          ]
        );
      }

      await client.query(
        `UPDATE conversations SET last_message_id = $1, last_message_preview = $2, last_message_at = $3 WHERE id = $4`,
        [messageId, preview, nowIso, conversationId]
      );
    });

    const payloadMsg = {
      id: messageId,
      conversation_id: conversationId,
      sender_id: req.user.id,
      sender_name: req.user.displayName,
      message_type: messageType,
      content,
      delivery_status: 'sent',
      created_at: nowIso,
      attachment_key: body.attachment?.r2Key || null,
      file_name: body.attachment?.fileName || null,
      attachment_mime: body.attachment?.mimeType || null,
      attachment_size: body.attachment?.fileSize || null,
      voice_key: body.voice?.r2Key || null,
      voice_mime: body.voice?.mimeType || null,
      duration_ms: body.voice?.durationMs || null,
      ai_voice_applied: body.voice?.aiVoiceApplied && req.user.canUseAiVoice ? 1 : 0,
    };

    pushConversationEvent(conversationId, { type: 'new_message', message: payloadMsg });

    const peer = await queryOne(
      `SELECT user_id FROM conversation_members WHERE conversation_id = $1 AND user_id <> $2 LIMIT 1`,
      [conversationId, req.user.id]
    );
    if (peer) {
      await query(
        `INSERT INTO notification_records (id, user_id, type, title, body, payload_json)
         VALUES ($1, $2, 'new_message', $3, $4, $5)`,
        [generateId('ntf'), peer.user_id, req.user.displayName, preview, JSON.stringify({ conversationId, messageId })]
      );
      pushRealtimeEvent(peer.user_id, { type: 'new_message', conversationId, message: payloadMsg });
    }

    return res.status(201).json({ message: payloadMsg });
  } catch (err) {
    return next(err);
  }
});

router.post('/conversations/:id/read', requireAuth, async (req, res, next) => {
  try {
    const conversationId = req.params.id;
    if (!(await assertConversationMember(conversationId, req.user.id))) {
      return sendError(res, 'Không có quyền truy cập hội thoại này.', 403, 'CONVERSATION_FORBIDDEN');
    }

    await runTransaction(async (client) => {
      await client.query(
        `UPDATE messages SET delivery_status = 'read'
         WHERE conversation_id = $1 AND sender_id <> $2 AND delivery_status <> 'read'`,
        [conversationId, req.user.id]
      );
      await client.query(
        `UPDATE conversation_members SET last_read_at = NOW()
         WHERE conversation_id = $1 AND user_id = $2`,
        [conversationId, req.user.id]
      );
    });

    pushConversationEvent(conversationId, {
      type: 'messages_read',
      conversationId,
      readerId: req.user.id,
      readAt: new Date().toISOString(),
    });

    return res.json({ success: true });
  } catch (err) {
    return next(err);
  }
});

export default router;
