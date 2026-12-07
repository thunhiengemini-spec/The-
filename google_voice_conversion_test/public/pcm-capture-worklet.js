class Pcm16kCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.targetSampleRate = 16000;
    this.chunkSamples = 1600;
    this.buffer = [];
  }
  process(inputs) {
    const channelData = inputs[0]?.[0];
    if (!channelData) return true;
    const ratio = sampleRate / this.targetSampleRate;
    let sumSq = 0;
    for (let i = 0; i < channelData.length; i++) sumSq += channelData[i] * channelData[i];
    const rms = Math.sqrt(sumSq / channelData.length);
    let readIndex = 0;
    while (readIndex < channelData.length) {
      const sample = Math.max(-1, Math.min(1, channelData[Math.floor(readIndex)]));
      this.buffer.push(sample < 0 ? sample * 0x8000 : sample * 0x7fff);
      readIndex += ratio;
    }
    if (this.buffer.length >= this.chunkSamples) {
      const out = new Int16Array(this.buffer.splice(0, this.chunkSamples));
      this.port.postMessage({ pcm16: out.buffer, rms }, [out.buffer]);
    }
    return true;
  }
}
registerProcessor('pcm-16k-capture', Pcm16kCaptureProcessor);
