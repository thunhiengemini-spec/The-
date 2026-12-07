const statusEl = document.getElementById('status');
const voiceSelect = document.getElementById('voiceSelect');
const btnStart = document.getElementById('btnStart');
const btnStop = document.getElementById('btnStop');
const btnEndTurn = document.getElementById('btnEndTurn');
const inputLogEl = document.getElementById('inputTranscript');
const outputLogEl = document.getElementById('outputTranscript');
const metricsEl = document.getElementById('metrics');

let ws = null, captureCtx = null, playbackCtx = null, micStream = null, workletNode = null, nextPlayTime = 0;
let lastVoiceActiveAt = null, waitingForFirstAudio = false;
const latencySamplesMs = [];
let totalOutChunks = 0;

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function playPcm24kChunk(base64) {
  if (!playbackCtx) {
    playbackCtx = new AudioContext({ sampleRate: 24000 });
    nextPlayTime = playbackCtx.currentTime;
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const int16 = new Int16Array(bytes.buffer);
  const float32 = new Float32Array(int16.length);
  for (let i = 0; i < int16.length; i++) float32[i] = int16[i] / 32768;
  const audioBuffer = playbackCtx.createBuffer(1, float32.length, 24000);
  audioBuffer.copyToChannel(float32, 0);
  const source = playbackCtx.createBufferSource();
  source.buffer = audioBuffer;
  source.connect(playbackCtx.destination);
  const now = playbackCtx.currentTime;
  if (nextPlayTime < now) nextPlayTime = now + 0.02;
  source.start(nextPlayTime);
  nextPlayTime += audioBuffer.duration;
}

function renderMetrics() {
  const avg = latencySamplesMs.length ? Math.round(latencySamplesMs.reduce((a, b) => a + b, 0) / latencySamplesMs.length) : '—';
  const latest = latencySamplesMs.length ? latencySamplesMs[latencySamplesMs.length - 1] : '—';
  metricsEl.textContent = `Số lượt đo: ${latencySamplesMs.length}\nĐộ trễ gần nhất: ${latest} ms\nĐộ trễ trung bình: ${avg} ms\nTổng gói 24kHz đã phát: ${totalOutChunks}`;
}

async function startTest() {
  btnStart.disabled = true;
  const health = await fetch('/api/health').then((r) => r.json());
  if (!health.hasApiKey) {
    statusEl.textContent = 'BLOCKED: Thiếu GEMINI_API_KEY trong tệp .env phía máy chủ.';
    btnStart.disabled = false;
    return;
  }
  micStream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true }, video: false });
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(`${proto}//${location.host}/ws/voice-test?voice=${encodeURIComponent(voiceSelect.value)}`);
  ws.onmessage = async (event) => {
    const msg = JSON.parse(event.data);
    if (msg.type === 'ready') {
      statusEl.textContent = `Đã kết nối (${msg.model} - Giọng nữ: ${msg.voiceName}). Nói tiếng Việt vào micro.`;
      btnStop.disabled = false;
      btnEndTurn.disabled = false;
      captureCtx = new AudioContext();
      await captureCtx.audioWorklet.addModule('/pcm-capture-worklet.js');
      const src = captureCtx.createMediaStreamSource(micStream);
      workletNode = new AudioWorkletNode(captureCtx, 'pcm-16k-capture');
      workletNode.port.onmessage = (e) => {
        if (e.data.rms > 0.015) { lastVoiceActiveAt = performance.now(); waitingForFirstAudio = true; }
        if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'audio_in', base64Pcm16k: arrayBufferToBase64(e.data.pcm16) }));
      };
      src.connect(workletNode);
    } else if (msg.type === 'audio_out') {
      if (waitingForFirstAudio && lastVoiceActiveAt !== null) {
        latencySamplesMs.push(Math.round(performance.now() - lastVoiceActiveAt));
        waitingForFirstAudio = false;
      }
      totalOutChunks += 1;
      playPcm24kChunk(msg.base64Pcm24k);
      renderMetrics();
    } else if (msg.type === 'input_transcript') inputLogEl.textContent += msg.text;
    else if (msg.type === 'output_transcript') outputLogEl.textContent += msg.text;
    else if (msg.type === 'turn_complete') { inputLogEl.textContent += '\n'; outputLogEl.textContent += '\n'; }
    else if (msg.type === 'error') statusEl.textContent = `LỖI [${msg.code}]: ${msg.message}`;
  };
  ws.onclose = stopTest;
}

function stopTest() {
  workletNode?.disconnect(); workletNode = null;
  captureCtx?.close(); captureCtx = null;
  playbackCtx?.close(); playbackCtx = null;
  micStream?.getTracks().forEach((t) => t.stop()); micStream = null;
  if (ws?.readyState === WebSocket.OPEN) ws.close();
  ws = null;
  btnStart.disabled = false; btnStop.disabled = true; btnEndTurn.disabled = true;
}

btnStart.addEventListener('click', () => startTest().catch((e) => { statusEl.textContent = e.message; btnStart.disabled = false; }));
btnStop.addEventListener('click', stopTest);
btnEndTurn.addEventListener('click', () => {
  if (ws?.readyState === WebSocket.OPEN) {
    lastVoiceActiveAt = performance.now();
    waitingForFirstAudio = true;
    ws.send(JSON.stringify({ type: 'audio_stream_end' }));
  }
});
renderMetrics();
