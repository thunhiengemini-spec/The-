import { api } from '../services/api.js';
import { LocalDspVoiceAdapter, VOICE_PRESETS } from './local-dsp-adapter.js';

// Chọn định dạng ghi âm mà trình duyệt thực sự hỗ trợ (Safari/iPhone không có webm).
function pickRecordingMime() {
  if (typeof MediaRecorder === 'undefined') return '';
  const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
  return candidates.find((m) => MediaRecorder.isTypeSupported(m)) || '';
}

/**
 * Phòng Thử Giọng & Tinh Chỉnh Cá Nhân (Voice Studio)
 * Chỉ nạp cho tài khoản Admin / Người điều hành (hoặc tài khoản được cấp quyền).
 * Hỗ trợ 2 chế độ:
 *   1. Ghi thử 5 giây & tự động phát lại bản đã đổi sang giọng nữ (không cần tai nghe, không vọng)
 *   2. Nghe trực tiếp thời gian thực (Live Monitor)
 */
export function renderVoiceStudioModal({ initialPreset = 'standard', initialConfig = VOICE_PRESETS.standard, onSaved }) {
  const modalRoot = document.getElementById('modal-root');
  let config = { ...VOICE_PRESETS.standard, ...initialConfig };
  let preset = initialPreset || 'standard';

  let adapter = null;
  let micStream = null;
  let recorder = null;
  let recordedChunks = [];
  let recordedUrl = null;
  let liveMonitorOn = false;
  let vuRaf = null;
  let recordTimer = null;

  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="vs-backdrop">
      <div class="modal-card">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
          <h2 style="margin:0;">Phòng Thử &amp; Tinh Chỉnh Giọng AI</h2>
          <button class="icon-btn" id="vs-close" title="Đóng">✕</button>
        </div>
        <p style="font-size:13px;color:#4b5563;margin:0 0 12px;">
          Xử lý trực tiếp trên thiết bị (miễn phí $0, độ trễ &lt; 35ms). Tinh chỉnh khớp chất giọng gốc của bạn rồi lưu lại để dùng khi gọi thoại hoặc gửi tin nhắn thoại.
        </p>

        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px;" id="vs-presets">
          ${Object.entries(VOICE_PRESETS)
            .map(
              ([key, p]) =>
                `<button class="btn btn-sm ${preset === key ? 'btn-primary' : 'btn-secondary'}" data-preset="${key}">${p.label}</button>`
            )
            .join('')}
        </div>

        <div class="slider-row">
          <div class="slider-head"><span>Cao độ (Pitch)</span><span id="lbl-pitch">+${config.pitchSemitones} bán cung</span></div>
          <input id="sl-pitch" type="range" min="0" max="12" step="0.1" value="${config.pitchSemitones}" />
        </div>
        <div class="slider-row">
          <div class="slider-head"><span>Độ mảnh / Cộng hưởng họng (Formant)</span><span id="lbl-formant">${config.formantShift}x</span></div>
          <input id="sl-formant" type="range" min="0.95" max="1.5" step="0.01" value="${config.formantShift}" />
        </div>
        <div class="slider-row">
          <div class="slider-head"><span>Cắt âm trầm ồm (High-pass EQ)</span><span id="lbl-hp">${config.highpassHz} Hz</span></div>
          <input id="sl-hp" type="range" min="80" max="260" step="5" value="${config.highpassHz}" />
        </div>
        <div class="slider-row">
          <div class="slider-head"><span>Độ sáng &amp; rõ dấu tiếng Việt (Presence)</span><span id="lbl-pres">+${config.presenceDb} dB</span></div>
          <input id="sl-pres" type="range" min="0" max="8" step="0.5" value="${config.presenceDb}" />
        </div>

        <div class="vu-bar-wrap"><div class="vu-bar-fill" id="vs-vu"></div></div>
        <div id="vs-status" style="font-size:13px;color:#0068ff;min-height:20px;margin-bottom:10px;">
          Sẵn sàng. Bấm "Ghi thử 5 giây" để nghe chính xác giọng nữ mà đầu dây bên kia sẽ nghe.
        </div>

        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;">
          <button class="btn btn-primary" id="vs-record-5s">🎙 Ghi thử 5 giây &amp; Nghe lại</button>
          <button class="btn btn-secondary" id="vs-gemini-test">🤖 Thử giọng Gemini</button>
          <button class="btn btn-secondary" id="vs-live-toggle">🔊 Nghe trực tiếp</button>
        </div>

        <div id="vs-playback-wrap" style="display:none;margin-bottom:14px;background:#f8fafc;padding:10px;border-radius:10px;border:1px solid #e2e8f0;">
          <div style="font-size:12px;font-weight:600;margin-bottom:6px;">Bản ghi đã chuyển sang giọng nữ:</div>
          <audio id="vs-audio" controls style="width:100%;height:36px;"></audio>
        </div>

        <div style="display:flex;justify-content:flex-end;gap:8px;border-top:1px solid #e5e7eb;padding-top:12px;">
          <button class="btn btn-secondary" id="vs-cancel">Hủy</button>
          <button class="btn btn-success" id="vs-save">Lưu cấu hình của tôi</button>
        </div>
      </div>
    </div>
  `;

  const statusEl = modalRoot.querySelector('#vs-status');
  const vuEl = modalRoot.querySelector('#vs-vu');
  const audioEl = modalRoot.querySelector('#vs-audio');
  const playbackWrap = modalRoot.querySelector('#vs-playback-wrap');
  const btnRecord = modalRoot.querySelector('#vs-record-5s');
  const btnLive = modalRoot.querySelector('#vs-live-toggle');
  const btnGemini = modalRoot.querySelector('#vs-gemini-test');

  async function ensurePipeline() {
    if (adapter && micStream) return adapter.destinationNode.stream;
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    });
    adapter = new LocalDspVoiceAdapter(config);
    const outStream = await adapter.attachStream(micStream);
    const tickVu = () => {
      if (!adapter) return;
      vuEl.style.width = `${Math.round(adapter.getInputLevel() * 100)}%`;
      vuRaf = requestAnimationFrame(tickVu);
    };
    tickVu();
    return outStream;
  }

  function syncSliders() {
    modalRoot.querySelector('#sl-pitch').value = config.pitchSemitones;
    modalRoot.querySelector('#sl-formant').value = config.formantShift;
    modalRoot.querySelector('#sl-hp').value = config.highpassHz;
    modalRoot.querySelector('#sl-pres').value = config.presenceDb;
    modalRoot.querySelector('#lbl-pitch').textContent = `+${config.pitchSemitones} bán cung`;
    modalRoot.querySelector('#lbl-formant').textContent = `${config.formantShift}x`;
    modalRoot.querySelector('#lbl-hp').textContent = `${config.highpassHz} Hz`;
    modalRoot.querySelector('#lbl-pres').textContent = `+${config.presenceDb} dB`;
    if (adapter) adapter.applyConfig(config);
  }

  modalRoot.querySelector('#vs-presets').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-preset]');
    if (!btn) return;
    preset = btn.dataset.preset;
    config = { ...VOICE_PRESETS[preset] };
    delete config.label;
    modalRoot.querySelectorAll('[data-preset]').forEach((b) => {
      b.className = `btn btn-sm ${b.dataset.preset === preset ? 'btn-primary' : 'btn-secondary'}`;
    });
    syncSliders();
  });

  ['#sl-pitch', '#sl-formant', '#sl-hp', '#sl-pres'].forEach((sel) => {
    modalRoot.querySelector(sel).addEventListener('input', () => {
      preset = 'custom';
      config = {
        pitchSemitones: Number(modalRoot.querySelector('#sl-pitch').value),
        formantShift: Number(modalRoot.querySelector('#sl-formant').value),
        highpassHz: Number(modalRoot.querySelector('#sl-hp').value),
        presenceDb: Number(modalRoot.querySelector('#sl-pres').value),
      };
      syncSliders();
    });
  });

  const TARGET_FEMALE_HZ = 215;

  // Nghe ~1,5 giây giọng thật, đo cao độ rồi tự đặt cao độ/formant sao cho ra giọng nữ phù hợp.
  async function autoTuneToFemale() {
    statusEl.textContent = 'Đang phân tích giọng của bạn... hãy nói một câu tiếng Việt (1,5 giây)';
    const samples = [];
    const t0 = performance.now();
    while (performance.now() - t0 < 1500) {
      await new Promise((r) => setTimeout(r, 60));
      const f0 = adapter.detectPitchHz();
      if (f0) samples.push(f0);
    }
    if (samples.length < 4) {
      statusEl.textContent = 'Chưa nghe rõ giọng nên dùng cấu hình hiện tại. Hãy nói to và gần micro hơn.';
      return;
    }
    samples.sort((a, b) => a - b);
    const f0 = samples[Math.floor(samples.length / 2)];
    const semis = Math.min(12, Math.max(1.5, 12 * Math.log2(TARGET_FEMALE_HZ / f0)));
    preset = 'custom';
    config = {
      pitchSemitones: Number(semis.toFixed(1)),
      formantShift: Number(Math.min(1.5, 1.12 + 0.025 * semis).toFixed(2)),
      highpassHz: f0 < 150 ? 200 : 170,
      presenceDb: 4,
    };
    modalRoot.querySelectorAll('[data-preset]').forEach((b) => { b.className = 'btn btn-sm btn-secondary'; });
    syncSliders();
    statusEl.textContent = `Giọng gốc ~${Math.round(f0)} Hz, đã tự chỉnh +${config.pitchSemitones} bán cung cho giọng nữ.`;
    await new Promise((r) => setTimeout(r, 400));
  }

  btnRecord.addEventListener('click', async () => {
    try {
      btnRecord.disabled = true;
      if (liveMonitorOn && adapter) {
        liveMonitorOn = false;
        adapter.connectToSpeaker(false);
        btnLive.textContent = '🔊 Nghe trực tiếp';
      }
      const processedStream = await ensurePipeline();
      await autoTuneToFemale();
      recordedChunks = [];
      if (typeof MediaRecorder === 'undefined') throw new Error('Trình duyệt này không hỗ trợ ghi âm (MediaRecorder).');
      const mime = pickRecordingMime();
      recorder = new MediaRecorder(processedStream, mime ? { mimeType: mime } : undefined);
      recorder.ondataavailable = (ev) => { if (ev.data.size > 0) recordedChunks.push(ev.data); };
      recorder.onstop = () => {
        if (recordedUrl) URL.revokeObjectURL(recordedUrl);
        const blob = new Blob(recordedChunks, { type: recorder.mimeType || mime || 'audio/webm' });
        recordedUrl = URL.createObjectURL(blob);
        audioEl.src = recordedUrl;
        playbackWrap.style.display = 'block';
        audioEl.play().catch(() => {});
        statusEl.textContent = 'Đang phát lại bản ghi giọng nữ. Kéo thanh trượt và thử lại nếu cần.';
        btnRecord.disabled = false;
      };

      recorder.start();
      let left = 5;
      statusEl.textContent = `Đang ghi âm thử giọng... Còn ${left} giây (hãy nói một câu tiếng Việt tự nhiên)`;
      recordTimer = setInterval(() => {
        left -= 1;
        if (left > 0) {
          statusEl.textContent = `Đang ghi âm thử giọng... Còn ${left} giây`;
        } else {
          clearInterval(recordTimer);
          if (recorder && recorder.state === 'recording') recorder.stop();
        }
      }, 1000);
    } catch (err) {
      statusEl.textContent = `Không ghi âm được: ${err.message}`;
      btnRecord.disabled = false;
    }
  });

  // Thử giọng nữ Gemini: nói ~5 giây, chờ Gemini đọc lại, rồi phát lại bản thu giọng nữ.
  btnGemini.addEventListener('click', async () => {
    let gem = null;
    try {
      btnGemini.disabled = true;
      btnRecord.disabled = true;
      statusEl.textContent = 'Đang kết nối Gemini...';
      if (!micStream) {
        micStream = await navigator.mediaDevices.getUserMedia({
          audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
          video: false,
        });
      }
      const { GeminiRelayAdapter } = await import('./gemini-relay-adapter.js');
      gem = new GeminiRelayAdapter();
      const outStream = await gem.attachStream(micStream);
      const mime = pickRecordingMime();
      const chunks = [];
      const rec = new MediaRecorder(outStream, mime ? { mimeType: mime } : undefined);
      rec.ondataavailable = (ev) => { if (ev.data.size > 0) chunks.push(ev.data); };
      const done = new Promise((resolve) => { rec.onstop = resolve; });
      rec.start();
      let left = 10;
      statusEl.textContent = `Hãy nói một câu tiếng Việt, Gemini sẽ đọc lại bằng giọng nữ... (${left}s)`;
      await new Promise((resolve) => {
        const t = setInterval(() => {
          left -= 1;
          statusEl.textContent = left > 5
            ? `Hãy nói một câu tiếng Việt, Gemini sẽ đọc lại bằng giọng nữ... (${left}s)`
            : `Đang chờ Gemini đọc lại... (${left}s)`;
          if (left <= 0) { clearInterval(t); resolve(); }
        }, 1000);
      });
      rec.stop();
      await done;
      const blob = new Blob(chunks, { type: rec.mimeType || mime || 'audio/webm' });
      if (recordedUrl) URL.revokeObjectURL(recordedUrl);
      recordedUrl = URL.createObjectURL(blob);
      audioEl.src = recordedUrl;
      playbackWrap.style.display = 'block';
      audioEl.play().catch(() => {});
      statusEl.textContent = 'Đang phát giọng nữ do Gemini đọc lại. Nếu im lặng hoặc sai lời, Gemini chưa hoạt động tốt với giọng bạn.';
    } catch (err) {
      statusEl.textContent = `Gemini lỗi: ${err.message}`;
    } finally {
      if (gem) await gem.destroy();
      btnGemini.disabled = false;
      btnRecord.disabled = false;
    }
  });

  btnLive.addEventListener('click', async () => {
    try {
      await ensurePipeline();
      liveMonitorOn = !liveMonitorOn;
      adapter.connectToSpeaker(liveMonitorOn);
      btnLive.className = liveMonitorOn ? 'btn btn-danger' : 'btn btn-secondary';
      btnLive.textContent = liveMonitorOn ? '⏹ Tắt nghe trực tiếp' : '🔊 Nghe trực tiếp';
      statusEl.textContent = liveMonitorOn
        ? 'Đang nghe trực tiếp qua loa. Kéo thanh trượt để nghe thay đổi tức thì.'
        : 'Đã tắt nghe trực tiếp.';
    } catch (err) {
      statusEl.textContent = `Lỗi micro: ${err.message}`;
    }
  });

  async function cleanupAndClose() {
    clearInterval(recordTimer);
    cancelAnimationFrame(vuRaf);
    if (recorder && recorder.state === 'recording') {
      try { recorder.stop(); } catch {}
    }
    if (adapter) {
      await adapter.destroy();
      adapter = null;
    }
    if (micStream) {
      micStream.getTracks().forEach((t) => t.stop());
      micStream = null;
    }
    if (recordedUrl) URL.revokeObjectURL(recordedUrl);
    modalRoot.innerHTML = '';
  }

  modalRoot.querySelector('#vs-save').addEventListener('click', async () => {
    try {
      statusEl.textContent = 'Đang lưu cấu hình lên máy chủ...';
      const saved = await api.saveAiVoiceConfig(preset, config);
      if (onSaved) onSaved(saved);
      await cleanupAndClose();
    } catch (err) {
      statusEl.textContent = `Lỗi khi lưu: ${err.message}`;
    }
  });

  modalRoot.querySelector('#vs-close').addEventListener('click', cleanupAndClose);
  modalRoot.querySelector('#vs-cancel').addEventListener('click', cleanupAndClose);
}
