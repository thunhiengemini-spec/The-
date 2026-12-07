import { getToken, getWsBaseUrl } from '../services/api.js';

function b64ToInt16(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Int16Array(bytes.buffer, 0, Math.floor(bytes.length / 2));
}

function int16ToB64(int16) {
  const bytes = new Uint8Array(int16.buffer, int16.byteOffset, int16.byteLength);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

/**
 * Giọng nữ AI qua Google Gemini Live (relay phía máy chủ).
 * Mic -> PCM16k -> /ws/gemini-voice -> Gemini -> PCM24k giọng nữ -> MediaStream để gửi vào cuộc gọi.
 * Lưu ý: Gemini đọc lại lời bạn bằng giọng nữ có sẵn (không phải giọng của bạn), độ trễ ~1-3 giây.
 */
export class GeminiRelayAdapter {
  constructor(voiceName = 'Aoede', onStatus = () => {}) {
    this.id = 'google-gemini-live';
    this.voiceName = voiceName;
    this.onStatus = onStatus;
    this.ctx = null;
    this.ws = null;
    this.nextTime = 0;
    this.sources = new Set();
    this.destinationNode = null;
  }

  async attachStream(rawMicStream) {
    this.ctx = new AudioContext({ latencyHint: 'interactive' });
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    await this.ctx.audioWorklet.addModule('/pcm-capture-worklet.js');
    this.destinationNode = this.ctx.createMediaStreamDestination();

    const token = getToken();
    const url = `${getWsBaseUrl()}/ws/gemini-voice?token=${encodeURIComponent(token)}&voice=${encodeURIComponent(this.voiceName)}`;
    this.ws = new WebSocket(url);

    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Gemini không phản hồi (quá 10 giây).')), 10000);
      this.ws.onmessage = (e) => {
        const msg = JSON.parse(e.data);
        if (msg.type === 'ready') {
          clearTimeout(timer);
          resolve();
        } else if (msg.type === 'error') {
          clearTimeout(timer);
          reject(new Error(msg.message || 'Lỗi Gemini'));
        }
      };
      this.ws.onerror = () => { clearTimeout(timer); reject(new Error('Không kết nối được máy chủ Gemini.')); };
      this.ws.onclose = () => { clearTimeout(timer); reject(new Error('Kết nối Gemini bị đóng.')); };
    });

    this.ws.onmessage = (e) => {
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      if (msg.type === 'audio_out') this.playPcm24k(msg.base64Pcm24k);
      else if (msg.type === 'interrupted') this.flush();
      else if (msg.type === 'error') this.onStatus(msg.message);
    };
    this.ws.onclose = () => this.onStatus('Mất kết nối Gemini');

    this.sourceNode = this.ctx.createMediaStreamSource(rawMicStream);
    this.captureNode = new AudioWorkletNode(this.ctx, 'pcm-capture');
    this.captureNode.port.onmessage = (e) => {
      if (this.ws?.readyState !== WebSocket.OPEN) return;
      this.ws.send(JSON.stringify({ type: 'audio_in', base64Pcm16k: int16ToB64(new Int16Array(e.data)) }));
    };
    this.sourceNode.connect(this.captureNode);
    // Nhánh im lặng để trình duyệt luôn chạy worklet
    this.silent = this.ctx.createGain();
    this.silent.gain.value = 0;
    this.captureNode.connect(this.silent).connect(this.ctx.destination);

    return this.destinationNode.stream;
  }

  playPcm24k(b64) {
    if (!this.ctx) return;
    const pcm = b64ToInt16(b64);
    const buf = this.ctx.createBuffer(1, pcm.length, 24000);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 32768;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.destinationNode);
    const now = this.ctx.currentTime;
    if (this.nextTime < now + 0.02) this.nextTime = now + 0.05;
    src.start(this.nextTime);
    this.nextTime += buf.duration;
    this.sources.add(src);
    src.onended = () => this.sources.delete(src);
  }

  flush() {
    for (const s of this.sources) { try { s.stop(); } catch {} }
    this.sources.clear();
    this.nextTime = 0;
  }

  getInputLevel() { return 0; }
  applyConfig() {}

  async destroy() {
    this.flush();
    try { this.ws?.close(); } catch {}
    this.ws = null;
    if (this.ctx) {
      try { await this.ctx.close(); } catch {}
      this.ctx = null;
    }
  }
}
