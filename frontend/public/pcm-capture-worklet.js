/** Thu mic, hạ tần số lấy mẫu về 16 kHz và gửi PCM16 về luồng chính (~100 ms mỗi gói). */
class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;
    this.pos = 0;
    this.out = [];
    this.last = 0;
  }

  process(inputs) {
    const input = inputs[0]?.[0];
    if (!input) return true;
    for (let i = 0; i < input.length; i++) {
      // Hạ mẫu bằng nội suy tuyến tính đơn giản (giọng nói, không cần chất lượng cao)
      this.pos += 1;
      if (this.pos >= this.ratio) {
        this.pos -= this.ratio;
        const s = Math.max(-1, Math.min(1, input[i]));
        this.out.push(s < 0 ? s * 0x8000 : s * 0x7fff);
      }
    }
    if (this.out.length >= 1600) {
      const pcm = new Int16Array(this.out);
      this.out = [];
      this.port.postMessage(pcm.buffer, [pcm.buffer]);
    }
    return true;
  }
}
registerProcessor('pcm-capture', PcmCaptureProcessor);
