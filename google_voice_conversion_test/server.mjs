import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { WebSocketServer, WebSocket } from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../.env') });
dotenv.config({ path: path.resolve(__dirname, '.env') });

const PORT = Number(process.env.VOICE_TEST_PORT || 8788);
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';
const GEMINI_MODEL = process.env.GEMINI_LIVE_MODEL || 'gemini-2.5-flash-native-audio-preview-09-2025';
const ALLOWED_FEMALE_VOICES = new Set(['Aoede', 'Kore', 'Leda', 'Zephyr']);
const DEFAULT_VOICE = ALLOWED_FEMALE_VOICES.has(process.env.GEMINI_LIVE_FEMALE_VOICE)
  ? process.env.GEMINI_LIVE_FEMALE_VOICE
  : 'Aoede';

const GEMINI_WS_ENDPOINT =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

const PUBLIC_DIR = path.join(__dirname, 'public');
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

const VERBATIM_VIETNAMESE_SYSTEM_PROMPT = [
  'Bạn là bộ truyền phát giọng nói nguyên văn (verbatim audio relay) cho cuộc gọi thoại tiếng Việt.',
  'QUY TẮC TUYỆT ĐỐI:',
  '1. Chỉ lặp lại CHÍNH XÁC từng từ tiếng Việt bạn nghe được từ người nói.',
  '2. KHÔNG trả lời câu hỏi, KHÔNG chào hỏi lại, KHÔNG bình luận, KHÔNG tóm tắt, KHÔNG giải thích.',
  '3. KHÔNG thêm từ đệm, KHÔNG sửa ngữ pháp, KHÔNG dịch sang ngôn ngữ khác.',
  '4. Giữ nhịp nói tự nhiên, rõ thanh điệu tiếng Việt, phát âm rõ ràng bằng giọng nữ tự nhiên.',
  '5. Nếu chỉ có tiếng ồn nền hoặc im lặng, không phát âm thanh.'
].join('\n');

const server = http.createServer((req, res) => {
  if (req.url === '/api/health') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(
      JSON.stringify({
        status: 'ok',
        hasApiKey: Boolean(GEMINI_API_KEY),
        model: GEMINI_MODEL,
        defaultVoice: DEFAULT_VOICE,
        allowedVoices: [...ALLOWED_FEMALE_VOICES],
      })
    );
    return;
  }

  const reqPath = req.url === '/' ? '/index.html' : (req.url || '/index.html').split('?')[0];
  const safePath = path.normalize(reqPath).replace(/^(\.\.(\/|\\))+/, '');
  const fullPath = path.join(PUBLIC_DIR, safePath);

  if (!fullPath.startsWith(PUBLIC_DIR) || !fs.existsSync(fullPath)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }

  const ext = path.extname(fullPath);
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': 'no-store',
  });
  fs.createReadStream(fullPath).pipe(res);
});

const wss = new WebSocketServer({ server, path: '/ws/voice-test' });

wss.on('connection', (clientWs, req) => {
  if (!GEMINI_API_KEY) {
    clientWs.send(
      JSON.stringify({
        type: 'error',
        code: 'MISSING_API_KEY',
        message: 'Chưa cấu hình GEMINI_API_KEY trong tệp .env phía máy chủ.',
      })
    );
    clientWs.close(1008, 'Missing GEMINI_API_KEY');
    return;
  }

  const url = new URL(req.url || '/', `http://localhost:${PORT}`);
  const requestedVoice = url.searchParams.get('voice') || DEFAULT_VOICE;
  const voiceName = ALLOWED_FEMALE_VOICES.has(requestedVoice) ? requestedVoice : DEFAULT_VOICE;

  const upstreamUrl = `${GEMINI_WS_ENDPOINT}?key=${encodeURIComponent(GEMINI_API_KEY)}`;
  const geminiWs = new WebSocket(upstreamUrl);
  let setupComplete = false;

  geminiWs.on('open', () => {
    geminiWs.send(
      JSON.stringify({
        setup: {
          model: `models/${GEMINI_MODEL}`,
          generationConfig: {
            responseModalities: ['AUDIO'],
            temperature: 0.1,
            speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName } } },
          },
          systemInstruction: { parts: [{ text: VERBATIM_VIETNAMESE_SYSTEM_PROMPT }] },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
        },
      })
    );
  });

  geminiWs.on('message', (rawData) => {
    try {
      const payload = JSON.parse(rawData.toString('utf8'));
      if (payload.setupComplete) {
        setupComplete = true;
        clientWs.send(JSON.stringify({ type: 'ready', model: GEMINI_MODEL, voiceName, serverTimestampMs: Date.now() }));
        return;
      }
      const sc = payload.serverContent;
      if (!sc) return;
      if (sc.inputTranscription?.text) clientWs.send(JSON.stringify({ type: 'input_transcript', text: sc.inputTranscription.text, ts: Date.now() }));
      if (sc.outputTranscription?.text) clientWs.send(JSON.stringify({ type: 'output_transcript', text: sc.outputTranscription.text, ts: Date.now() }));
      for (const part of sc.modelTurn?.parts || []) {
        if (part.inlineData?.data && part.inlineData?.mimeType?.startsWith('audio/pcm')) {
          clientWs.send(JSON.stringify({ type: 'audio_out', mimeType: part.inlineData.mimeType, base64Pcm24k: part.inlineData.data, ts: Date.now() }));
        }
      }
      if (sc.turnComplete) clientWs.send(JSON.stringify({ type: 'turn_complete', ts: Date.now() }));
    } catch (err) {
      clientWs.send(JSON.stringify({ type: 'error', code: 'PARSE_ERROR', message: err.message }));
    }
  });

  geminiWs.on('error', (err) => {
    if (clientWs.readyState === WebSocket.OPEN) {
      clientWs.send(JSON.stringify({ type: 'error', code: 'UPSTREAM_ERROR', message: err.message }));
    }
  });

  geminiWs.on('close', () => {
    if (clientWs.readyState === WebSocket.OPEN) clientWs.close();
  });

  clientWs.on('message', (rawClientMsg) => {
    if (!setupComplete || geminiWs.readyState !== WebSocket.OPEN) return;
    try {
      const msg = JSON.parse(rawClientMsg.toString('utf8'));
      if (msg.type === 'audio_in' && typeof msg.base64Pcm16k === 'string') {
        geminiWs.send(JSON.stringify({ realtimeInput: { audio: { mimeType: 'audio/pcm;rate=16000', data: msg.base64Pcm16k } } }));
      } else if (msg.type === 'audio_stream_end') {
        geminiWs.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
      }
    } catch {}
  });

  clientWs.on('close', () => {
    if (geminiWs.readyState === WebSocket.OPEN || geminiWs.readyState === WebSocket.CONNECTING) geminiWs.close();
  });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[google_voice_conversion_test] http://127.0.0.1:${PORT} | GEMINI_API_KEY=${GEMINI_API_KEY ? 'OK' : 'MISSING'}`);
});
