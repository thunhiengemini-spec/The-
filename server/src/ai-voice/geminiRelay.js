import { WebSocket } from 'ws';

const GEMINI_WS_ENDPOINT =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';
const ALLOWED_FEMALE_VOICES = new Set(['Aoede', 'Kore', 'Leda', 'Zephyr']);

const VERBATIM_PROMPT = [
  'Bạn là bộ truyền phát giọng nói nguyên văn (verbatim audio relay) cho cuộc gọi thoại tiếng Việt.',
  'QUY TẮC TUYỆT ĐỐI:',
  '1. Chỉ lặp lại CHÍNH XÁC từng từ tiếng Việt bạn nghe được từ người nói.',
  '2. KHÔNG trả lời câu hỏi, KHÔNG chào hỏi lại, KHÔNG bình luận, KHÔNG tóm tắt, KHÔNG giải thích.',
  '3. KHÔNG thêm từ đệm, KHÔNG sửa ngữ pháp, KHÔNG dịch sang ngôn ngữ khác.',
  '4. Giữ nhịp nói tự nhiên, rõ thanh điệu tiếng Việt, phát âm rõ ràng bằng giọng nữ tự nhiên.',
  '5. Nếu chỉ có tiếng ồn nền hoặc im lặng, không phát âm thanh.',
].join('\n');

export function isGeminiRelayConfigured() {
  return Boolean(process.env.GEMINI_API_KEY);
}

/**
 * Chuyển tiếp âm thanh mic (PCM 16k) tới Gemini Live và trả về giọng nữ (PCM 24k).
 * Khóa API chỉ nằm ở máy chủ, không bao giờ gửi xuống trình duyệt.
 */
export function handleGeminiRelay(clientWs, voiceNameRaw) {
  const send = (obj) => {
    if (clientWs.readyState === WebSocket.OPEN) clientWs.send(JSON.stringify(obj));
  };
  const apiKey = process.env.GEMINI_API_KEY || '';
  if (!apiKey) {
    send({ type: 'error', code: 'NO_API_KEY', message: 'Máy chủ chưa cấu hình GEMINI_API_KEY.' });
    clientWs.close(1008, 'Missing GEMINI_API_KEY');
    return;
  }

  const model = process.env.GEMINI_LIVE_MODEL || 'gemini-2.5-flash-native-audio-preview-12-2025';
  const voiceName = ALLOWED_FEMALE_VOICES.has(voiceNameRaw)
    ? voiceNameRaw
    : ALLOWED_FEMALE_VOICES.has(process.env.GEMINI_LIVE_FEMALE_VOICE)
      ? process.env.GEMINI_LIVE_FEMALE_VOICE
      : 'Aoede';

  const upstream = new WebSocket(`${GEMINI_WS_ENDPOINT}?key=${encodeURIComponent(apiKey)}`);
  let ready = false;

  upstream.on('open', () => {
    upstream.send(
      JSON.stringify({
        setup: {
          model: `models/${model}`,
          generationConfig: {
            responseModalities: ['AUDIO'],
            temperature: 0.1,
            speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName } } },
          },
          systemInstruction: { parts: [{ text: VERBATIM_PROMPT }] },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
        },
      })
    );
  });

  upstream.on('message', (raw) => {
    try {
      const payload = JSON.parse(raw.toString('utf8'));
      if (payload.setupComplete) {
        ready = true;
        send({ type: 'ready', model, voiceName });
        return;
      }
      if (payload.error) {
        send({ type: 'error', code: 'UPSTREAM_ERROR', message: String(payload.error.message || 'Lỗi Gemini') });
        return;
      }
      const sc = payload.serverContent;
      if (!sc) return;
      for (const part of sc.modelTurn?.parts || []) {
        if (part.inlineData?.data && part.inlineData?.mimeType?.startsWith('audio/pcm')) {
          send({ type: 'audio_out', base64Pcm24k: part.inlineData.data });
        }
      }
      if (sc.interrupted) send({ type: 'interrupted' });
      if (sc.turnComplete) send({ type: 'turn_complete' });
    } catch (err) {
      send({ type: 'error', code: 'PARSE_ERROR', message: err.message });
    }
  });

  upstream.on('error', (err) => send({ type: 'error', code: 'UPSTREAM_ERROR', message: err.message }));
  upstream.on('close', () => {
    if (clientWs.readyState === WebSocket.OPEN) clientWs.close();
  });

  clientWs.on('message', (raw) => {
    if (!ready || upstream.readyState !== WebSocket.OPEN) return;
    try {
      const msg = JSON.parse(raw.toString('utf8'));
      if (msg.type === 'audio_in' && typeof msg.base64Pcm16k === 'string') {
        upstream.send(
          JSON.stringify({ realtimeInput: { audio: { mimeType: 'audio/pcm;rate=16000', data: msg.base64Pcm16k } } })
        );
      }
    } catch {}
  });

  clientWs.on('close', () => {
    if (upstream.readyState === WebSocket.OPEN || upstream.readyState === WebSocket.CONNECTING) upstream.close();
  });
}
