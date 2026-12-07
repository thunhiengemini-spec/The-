export const VOICE_PRESETS = {
  warm: { label: 'Nữ tự nhiên (Trầm ấm)', pitchSemitones: 6.0, formantShift: 1.22, highpassHz: 190, presenceDb: 3.0 },
  standard: { label: 'Nữ dịu dàng (Tiêu chuẩn)', pitchSemitones: 7.5, formantShift: 1.28, highpassHz: 210, presenceDb: 4.0 },
  bright: { label: 'Nữ trong trẻo (Cao)', pitchSemitones: 9.0, formantShift: 1.36, highpassHz: 230, presenceDb: 5.0 },
};

export class LocalDspVoiceAdapter {
  constructor(initialConfig = VOICE_PRESETS.standard) {
    this.id = 'local-dsp';
    this.config = { ...VOICE_PRESETS.standard, ...initialConfig };
    this.ctx = null;
    this.sourceNode = null;
    this.highpassNode = null;
    this.workletNode = null;
    this.presenceNode = null;
    this.compressorNode = null;
    this.analyserNode = null;
    this.destinationNode = null;
    this.enabled = true;
  }

  async attachStream(rawMicStream) {
    this.ctx = new AudioContext({ latencyHint: 'interactive' });
    if (this.ctx.state === 'suspended' || this.ctx.state === 'interrupted') {
      await this.ctx.resume();
    }
    await this.ctx.audioWorklet.addModule('/dsp-pitch-formant-worklet.js');

    this.sourceNode = this.ctx.createMediaStreamSource(rawMicStream);
    this.rawAnalyser = this.ctx.createAnalyser();
    this.rawAnalyser.fftSize = 2048;
    this.sourceNode.connect(this.rawAnalyser);

    this.highpassNode = this.ctx.createBiquadFilter();
    this.highpassNode.type = 'highpass';
    this.highpassNode.frequency.value = this.config.highpassHz;
    this.highpassNode.Q.value = 0.8;

    this.workletNode = new AudioWorkletNode(this.ctx, 'dsp-female-voice');

    this.presenceNode = this.ctx.createBiquadFilter();
    this.presenceNode.type = 'peaking';
    this.presenceNode.frequency.value = 3800;
    this.presenceNode.Q.value = 1.1;
    this.presenceNode.gain.value = this.config.presenceDb;

    this.compressorNode = this.ctx.createDynamicsCompressor();
    this.compressorNode.threshold.value = -18;
    this.compressorNode.knee.value = 12;
    this.compressorNode.ratio.value = 4;
    this.compressorNode.attack.value = 0.005;
    this.compressorNode.release.value = 0.12;

    this.analyserNode = this.ctx.createAnalyser();
    this.analyserNode.fftSize = 256;

    this.destinationNode = this.ctx.createMediaStreamDestination();
    // Nối thêm một nhánh im lặng tới loa để trình duyệt (Safari) luôn chạy đồ thị âm thanh khi ghi.
    this.silentNode = this.ctx.createGain();
    this.silentNode.gain.value = 0;

    this.sourceNode
      .connect(this.highpassNode)
      .connect(this.workletNode)
      .connect(this.presenceNode)
      .connect(this.compressorNode)
      .connect(this.analyserNode)
      .connect(this.destinationNode);
    this.analyserNode.connect(this.silentNode).connect(this.ctx.destination);

    this.applyConfig(this.config);
    return this.destinationNode.stream;
  }

  connectToSpeaker(enableSpeaker) {
    if (!this.compressorNode || !this.ctx) return;
    try {
      this.compressorNode.disconnect(this.ctx.destination);
    } catch {}
    if (enableSpeaker) {
      this.compressorNode.connect(this.ctx.destination);
    }
  }

  /** Đo cao độ giọng gốc (Hz) bằng tự tương quan; trả null nếu đang im lặng/không rõ. */
  detectPitchHz() {
    if (!this.rawAnalyser || !this.ctx) return null;
    const buf = new Float32Array(this.rawAnalyser.fftSize);
    this.rawAnalyser.getFloatTimeDomainData(buf);
    let rms = 0;
    for (let i = 0; i < buf.length; i++) rms += buf[i] * buf[i];
    rms = Math.sqrt(rms / buf.length);
    if (rms < 0.012) return null;
    const sr = this.ctx.sampleRate;
    const minLag = Math.floor(sr / 400);
    const maxLag = Math.floor(sr / 70);
    let best = 0;
    let bestLag = -1;
    const n = buf.length - maxLag;
    let energy0 = 0;
    for (let i = 0; i < n; i++) energy0 += buf[i] * buf[i];
    for (let lag = minLag; lag <= maxLag; lag++) {
      let sum = 0;
      for (let i = 0; i < n; i++) sum += buf[i] * buf[i + lag];
      if (sum > best) { best = sum; bestLag = lag; }
    }
    if (bestLag < 0 || best / (energy0 || 1) < 0.45) return null;
    return sr / bestLag;
  }

  getInputLevel() {
    if (!this.analyserNode) return 0;
    const data = new Uint8Array(this.analyserNode.frequencyBinCount);
    this.analyserNode.getByteTimeDomainData(data);
    let sum = 0;
    for (let i = 0; i < data.length; i++) {
      const v = (data[i] - 128) / 128;
      sum += v * v;
    }
    return Math.min(1, Math.sqrt(sum / data.length) * 3.5);
  }

  applyConfig(partial) {
    this.config = { ...this.config, ...partial };
    if (!this.ctx || !this.workletNode) return;
    const now = this.ctx.currentTime;
    this.highpassNode.frequency.setTargetAtTime(this.config.highpassHz, now, 0.02);
    this.presenceNode.gain.setTargetAtTime(this.config.presenceDb, now, 0.02);
    this.workletNode.parameters.get('pitchSemitones').setTargetAtTime(this.config.pitchSemitones, now, 0.02);
    this.workletNode.parameters.get('formantShift').setTargetAtTime(this.config.formantShift, now, 0.02);
  }

  setEnabled(isEnabled) {
    this.enabled = Boolean(isEnabled);
    if (this.workletNode && this.ctx) {
      this.workletNode.parameters.get('enabled').setTargetAtTime(this.enabled ? 1 : 0, this.ctx.currentTime, 0.015);
    }
  }

  async destroy() {
    if (this.ctx) {
      try { await this.ctx.close(); } catch {}
      this.ctx = null;
    }
  }
}
