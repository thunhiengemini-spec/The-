/**
 * Bộ xử lý chỉnh giọng gốc DSP thời gian thực (Pitch + Formant Shifting)
 * Chạy trên AudioWorklet thread riêng biệt — độ trễ < 35ms, chi phí $0.
 */
class DspFemaleVoiceProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'pitchSemitones', defaultValue: 7.5, minValue: 0, maxValue: 12 },
      { name: 'formantShift', defaultValue: 1.28, minValue: 0.9, maxValue: 1.5 },
      { name: 'enabled', defaultValue: 1, minValue: 0, maxValue: 1 },
    ];
  }

  constructor() {
    super();
    this.bufferSize = 4096;
    this.mask = this.bufferSize - 1;
    this.ring = new Float32Array(this.bufferSize);
    this.writeIndex = 0;
    this.grainSize = 1024;
    this.phaseA = 0;
    this.phaseB = 0.5;
    this.z1 = 0;
    this.z2 = 0;
  }

  hann(phase) {
    return 0.5 * (1 - Math.cos(2 * Math.PI * phase));
  }

  readInterpolated(delaySamples) {
    let readPos = this.writeIndex - delaySamples;
    while (readPos < 0) readPos += this.bufferSize;
    const i0 = Math.floor(readPos) & this.mask;
    const i1 = (i0 + 1) & this.mask;
    const frac = readPos - Math.floor(readPos);
    return this.ring[i0] * (1 - frac) + this.ring[i1] * frac;
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0]?.[0];
    const output = outputs[0]?.[0];
    if (!input || !output) return true;

    const enabled = parameters.enabled[0] >= 0.5;
    if (!enabled) {
      output.set(input);
      return true;
    }

    const semitones = parameters.pitchSemitones[0];
    const formant = parameters.formantShift[0];
    const pitchRatio = Math.pow(2, semitones / 12);
    const phaseStep = (pitchRatio - 1.0) / this.grainSize;
    const alpha = Math.min(0.85, Math.max(0.15, (formant - 0.85) * 1.35));

    for (let i = 0; i < input.length; i++) {
      this.ring[this.writeIndex] = input[i];

      const delayA = this.phaseA * this.grainSize + 32;
      const delayB = this.phaseB * this.grainSize + 32;
      const mixed =
        this.readInterpolated(delayA) * this.hann(this.phaseA) +
        this.readInterpolated(delayB) * this.hann(this.phaseB);

      const highEmphasis = mixed - alpha * this.z1;
      this.z1 = mixed;
      const smoothed = 0.72 * highEmphasis + 0.28 * this.z2;
      this.z2 = smoothed;

      output[i] = Math.max(-0.98, Math.min(0.98, smoothed));

      this.writeIndex = (this.writeIndex + 1) & this.mask;
      this.phaseA += phaseStep;
      this.phaseB += phaseStep;

      if (this.phaseA >= 1) this.phaseA -= 1;
      if (this.phaseA < 0) this.phaseA += 1;
      if (this.phaseB >= 1) this.phaseB -= 1;
      if (this.phaseB < 0) this.phaseB += 1;
    }

    return true;
  }
}

registerProcessor('dsp-female-voice', DspFemaleVoiceProcessor);
