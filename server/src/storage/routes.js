import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import multer from 'multer';
import { queryOne } from '../db/pool.js';
import { requireAuth } from '../middleware/auth.js';
import { generateId, sha256Hex } from '../utils/crypto.js';
import { sanitizeText, sendError } from '../utils/response.js';

const router = Router();
const UPLOAD_ROOT = path.resolve(process.env.UPLOAD_DIR || './uploads');
fs.mkdirSync(UPLOAD_ROOT, { recursive: true });

const IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const VOICE_MIMES = new Set(['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/wav', 'audio/x-m4a']);
const FILE_MIMES = new Set([
  'application/pdf',
  'text/plain',
  'application/zip',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'image/jpeg',
  'image/png',
  'image/webp',
]);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: Number(process.env.MAX_FILE_BYTES || 20 * 1024 * 1024) },
});

router.post('/storage/upload', requireAuth, upload.single('file'), async (req, res, next) => {
  try {
    const file = req.file;
    if (!file) return sendError(res, 'Thiếu tệp tải lên.', 400, 'MISSING_FILE');

    const category = sanitizeText(req.body?.category || '', 20);
    const conversationId = sanitizeText(req.body?.conversationId || '', 64);
    const mime = (file.mimetype || 'application/octet-stream').split(';')[0].trim().toLowerCase();

    const maxImage = Number(process.env.MAX_IMAGE_BYTES || 5 * 1024 * 1024);
    const maxVoice = Number(process.env.MAX_VOICE_BYTES || 10 * 1024 * 1024);
    const maxFile = Number(process.env.MAX_FILE_BYTES || 20 * 1024 * 1024);

    let keyPrefix = '';
    if (category === 'avatar') {
      if (!IMAGE_MIMES.has(mime)) return sendError(res, 'Ảnh đại diện phải là JPG, PNG, WEBP hoặc GIF.', 400, 'INVALID_MIME');
      if (file.size > maxImage) return sendError(res, 'Ảnh đại diện vượt quá giới hạn 5MB.', 413, 'FILE_TOO_LARGE');
      keyPrefix = `avatars/${req.user.id}`;
    } else if (category === 'image' || category === 'file' || category === 'voice') {
      if (!conversationId) return sendError(res, 'Thiếu mã hội thoại.', 400, 'MISSING_CONVERSATION');
      const isMember = await queryOne(
        `SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2 LIMIT 1`,
        [conversationId, req.user.id]
      );
      if (!isMember) return sendError(res, 'Không có quyền tải tệp lên hội thoại này.', 403, 'FORBIDDEN');

      if (category === 'image') {
        if (!IMAGE_MIMES.has(mime)) return sendError(res, 'Định dạng hình ảnh không được hỗ trợ.', 400, 'INVALID_MIME');
        if (file.size > maxImage) return sendError(res, 'Hình ảnh vượt quá 5MB.', 413, 'FILE_TOO_LARGE');
        keyPrefix = `chat/${conversationId}`;
      } else if (category === 'voice') {
        if (!VOICE_MIMES.has(mime)) return sendError(res, 'Định dạng âm thanh không được hỗ trợ.', 400, 'INVALID_MIME');
        if (file.size > maxVoice) return sendError(res, 'Tin nhắn thoại vượt quá 10MB.', 413, 'FILE_TOO_LARGE');
        keyPrefix = `voice/${conversationId}`;
      } else {
        if (!FILE_MIMES.has(mime)) return sendError(res, 'Loại tệp không nằm trong danh sách an toàn được phép gửi.', 400, 'INVALID_MIME');
        if (file.size > maxFile) return sendError(res, 'Tệp đính kèm vượt quá 20MB.', 413, 'FILE_TOO_LARGE');
        keyPrefix = `chat/${conversationId}`;
      }
    } else {
      return sendError(res, 'Danh mục tệp không hợp lệ.', 400, 'INVALID_CATEGORY');
    }

    if (!file.buffer || file.buffer.byteLength === 0) {
      return sendError(res, 'Tệp rỗng không thể tải lên.', 400, 'EMPTY_FILE');
    }

    const safeFileName = (file.originalname || 'file').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
    const r2Key = `${keyPrefix}/${generateId('f')}_${safeFileName}`;
    const targetPath = path.resolve(UPLOAD_ROOT, r2Key);

    if (!targetPath.startsWith(UPLOAD_ROOT + path.sep)) {
      return sendError(res, 'Đường dẫn lưu tệp không hợp lệ.', 400, 'INVALID_PATH');
    }

    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, file.buffer);
    fs.writeFileSync(`${targetPath}.meta.json`, JSON.stringify({ mimeType: mime, originalName: safeFileName }));

    const checksum = sha256Hex(file.buffer);
    return res.status(201).json({
      r2Key,
      fileName: file.originalname || safeFileName,
      mimeType: mime,
      fileSize: file.buffer.byteLength,
      sha256: checksum,
    });
  } catch (err) {
    return next(err);
  }
});

router.get('/storage/object/*', requireAuth, async (req, res, next) => {
  try {
    const rawParam = req.params[0] || '';
    const r2Key = decodeURIComponent(rawParam);
    if (!r2Key || r2Key.includes('..') || path.isAbsolute(r2Key)) {
      return sendError(res, 'Đường dẫn tệp không hợp lệ.', 400, 'INVALID_KEY');
    }

    if (r2Key.startsWith('chat/') || r2Key.startsWith('voice/')) {
      const conversationId = r2Key.split('/')[1];
      const isMember = await queryOne(
        `SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2 LIMIT 1`,
        [conversationId, req.user.id]
      );
      if (!isMember && req.user.role !== 'admin') {
        return sendError(res, 'Bạn không có quyền truy cập tệp riêng tư này.', 403, 'STORAGE_FORBIDDEN');
      }
    } else if (!r2Key.startsWith('avatars/')) {
      return sendError(res, 'Không được phép truy cập vùng lưu trữ này.', 403, 'STORAGE_FORBIDDEN');
    }

    const fullPath = path.resolve(UPLOAD_ROOT, r2Key);
    if (!fullPath.startsWith(UPLOAD_ROOT + path.sep) || !fs.existsSync(fullPath)) {
      return sendError(res, 'Không tìm thấy tệp trên máy chủ.', 404, 'FILE_NOT_FOUND');
    }

    let contentType = 'application/octet-stream';
    const metaPath = `${fullPath}.meta.json`;
    if (fs.existsSync(metaPath)) {
      try {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
        if (meta.mimeType) contentType = meta.mimeType;
      } catch {}
    }

    res.setHeader('Content-Type', contentType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', r2Key.startsWith('avatars/') ? 'public, max-age=3600' : 'private, max-age=300');
    return res.sendFile(fullPath);
  } catch (err) {
    return next(err);
  }
});

export default router;
