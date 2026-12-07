import { Router } from 'express';
import { query, queryOne, runTransaction } from '../db/pool.js';
import { getSystemSetting, requireAiVoiceAccess, requireAuth } from '../middleware/auth.js';
import { clampNum, sanitizeText, sendError } from '../utils/response.js';

const router = Router();
const ALLOWED_PRESETS = new Set(['warm', 'standard', 'bright', 'custom']);

router.get('/ai-voice/status', requireAuth, async (req, res, next) => {
  try {
    const defaultAdapter = await getSystemSetting(
      'ai_voice_default_adapter',
      process.env.DEFAULT_AI_VOICE_ADAPTER || 'local-dsp'
    );
    if (!req.user.canUseAiVoice) {
      return res.json({
        allowed: false,
        role: req.user.role,
        reason: 'Tính năng AI Voice & Phòng Thử Giọng chỉ dành cho Quản trị viên, Người điều hành hoặc tài khoản được Admin cấp quyền.',
      });
    }
    return res.json({
      allowed: true,
      role: req.user.role,
      activeAdapter: defaultAdapter,
      availableAdapters: [
        {
          id: 'local-dsp',
          label: 'Chỉnh giọng gốc DSP 4 tầng (Miễn phí $0, độ trễ < 35ms)',
          cost: '$0',
          ready: true,
        },
        {
          id: 'google-gemini-live',
          label: 'Google Gemini Live Experimental Relay (cần cấu hình GEMINI_API_KEY)',
          cost: 'Theo hạn mức Google Gemini API',
          ready: Boolean(process.env.GEMINI_API_KEY),
        },
      ],
      voicePreset: req.user.voicePreset,
      voiceConfig: req.user.voiceConfig,
    });
  } catch (err) {
    return next(err);
  }
});

router.get('/ai-voice/config', requireAuth, requireAiVoiceAccess, (req, res) => {
  return res.json({
    voicePreset: req.user.voicePreset,
    voiceConfig: req.user.voiceConfig,
  });
});

router.put('/ai-voice/config', requireAuth, requireAiVoiceAccess, async (req, res, next) => {
  try {
    const body = req.body || {};
    if (!body.voiceConfig) return sendError(res, 'Thiếu cấu hình tinh chỉnh giọng.', 400, 'INVALID_CONFIG');

    const preset = ALLOWED_PRESETS.has(body.voicePreset || '') ? body.voicePreset : 'custom';
    const sanitized = {
      pitchSemitones: Number(clampNum(body.voiceConfig.pitchSemitones, 0, 8, 4.8).toFixed(2)),
      formantShift: Number(clampNum(body.voiceConfig.formantShift, 0.9, 1.35, 1.17).toFixed(2)),
      highpassHz: Math.round(clampNum(body.voiceConfig.highpassHz, 80, 320, 170)),
      presenceDb: Number(clampNum(body.voiceConfig.presenceDb, -3, 10, 4.0).toFixed(1)),
    };

    await query(
      `UPDATE user_profiles SET voice_preset = $1, voice_config_json = $2, updated_at = NOW() WHERE user_id = $3`,
      [preset, JSON.stringify(sanitized), req.user.id]
    );
    return res.json({ success: true, voicePreset: preset, voiceConfig: sanitized });
  } catch (err) {
    return next(err);
  }
});

router.post('/ai-voice/session', requireAuth, requireAiVoiceAccess, async (req, res, next) => {
  try {
    const body = req.body || {};
    const mode = body.mode || 'studio';
    const enabled = body.enabled !== false;
    const adapter = sanitizeText(body.adapter || process.env.DEFAULT_AI_VOICE_ADAPTER || 'local-dsp', 40);

    if (mode === 'call' && body.callId) {
      const callId = sanitizeText(body.callId, 64);
      const participant = await queryOne(
        `SELECT id FROM call_participants WHERE call_id = $1 AND user_id = $2 LIMIT 1`,
        [callId, req.user.id]
      );
      if (!participant) return sendError(res, 'Bạn không thuộc cuộc gọi này.', 403, 'CALL_FORBIDDEN');

      await runTransaction(async (client) => {
        await client.query(`UPDATE call_participants SET ai_voice_enabled = $1 WHERE call_id = $2 AND user_id = $3`, [
          enabled ? 1 : 0,
          callId,
          req.user.id,
        ]);
        await client.query(`UPDATE calls SET ai_voice_used = GREATEST(ai_voice_used, $1) WHERE id = $2`, [
          enabled ? 1 : 0,
          callId,
        ]);
      });
    }

    return res.json({
      authorized: true,
      mode,
      enabled,
      adapter,
      voicePreset: req.user.voicePreset,
      voiceConfig: req.user.voiceConfig,
      verifiedAt: new Date().toISOString(),
    });
  } catch (err) {
    return next(err);
  }
});

export default router;
