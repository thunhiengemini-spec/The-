import { callManager } from '../services/callManager.js';
import { escapeHtml, formatDuration, initials, showToast } from '../utils/ui.js';

export function mountCallOverlay(state) {
  const root = document.getElementById('call-overlay-root');
  let timerInterval = null;

  function render(call) {
    clearInterval(timerInterval);
    if (!call) {
      root.innerHTML = '';
      return;
    }

    const canUseAiVoice = Boolean(state.user?.canUseAiVoice);
    let statusText = 'Đang kết nối...';
    if (call.reconnecting) statusText = 'Mạng yếu — Đang tự động kết nối lại...';
    else if (call.status === 'incoming') statusText = 'Cuộc gọi thoại đến';
    else if (call.status === 'ringing') statusText = 'Đang đổ chuông...';
    else if (call.status === 'active') statusText = 'Đang trò chuyện thoại';

    root.innerHTML = `
      <div class="call-overlay">
        <div style="text-align:center;">
          <div class="call-avatar-lg" style="margin:0 auto 14px;">${escapeHtml(initials(call.peer?.displayName))}</div>
          <h2 style="margin:0;font-size:24px;">${escapeHtml(call.peer?.displayName || 'Người liên hệ')}</h2>
          <div class="call-status-pill">${escapeHtml(statusText)}</div>
          <div class="call-timer" id="call-timer-val">${call.connectedAt ? formatDuration((Date.now() - call.connectedAt) / 1000) : '00:00'}</div>
          ${
            canUseAiVoice && call.aiVoiceEnabled
              ? `<div style="margin-top:8px;font-size:13px;color:#93c5fd;">AI Voice: ĐANG BẬT (${callManager.aiVoiceEngine === 'gemini' ? 'Giọng nữ Gemini' : 'Giọng nữ chỉnh nhanh'} — đã chặn giọng gốc)</div>`
              : ''
          }
        </div>

        <div class="call-controls">
          ${
            call.status === 'incoming'
              ? `
              <button class="call-btn hangup" id="btn-call-reject">✕<span>Từ chối</span></button>
              <button class="call-btn answer" id="btn-call-accept">📞<span>Nghe máy</span></button>
            `
              : `
              <button class="call-btn ${call.muted ? 'active' : ''}" id="btn-call-mute">
                ${call.muted ? '🔇' : '🎙'}
                <span>${call.muted ? 'Mở mic' : 'Tắt mic'}</span>
              </button>
              ${
                canUseAiVoice
                  ? `
                  <button class="call-btn ${call.aiVoiceEnabled ? 'active' : ''}" id="btn-call-aivoice">
                    ✨
                    <span>${call.aiVoiceEnabled ? 'AI: BẬT' : 'AI: TẮT'}</span>
                  </button>
                `
                  : ''
              }
              ${
                canUseAiVoice
                  ? `
                  <button class="call-btn" id="btn-call-engine">
                    🎚
                    <span>${callManager.aiVoiceEngine === 'gemini' ? 'Gemini' : 'Nhanh'}</span>
                  </button>
                `
                  : ''
              }
              <button class="call-btn hangup" id="btn-call-end">📵<span>Kết thúc</span></button>
            `
          }
        </div>
      </div>
    `;

    if (call.connectedAt) {
      timerInterval = setInterval(() => {
        const el = root.querySelector('#call-timer-val');
        if (el) el.textContent = formatDuration((Date.now() - call.connectedAt) / 1000);
      }, 1000);
    }

    root.querySelector('#btn-call-accept')?.addEventListener('click', () => {
      callManager.acceptIncomingCall().catch((e) => showToast(e.message, 'error'));
    });
    root.querySelector('#btn-call-reject')?.addEventListener('click', () => {
      callManager.rejectIncomingCall();
    });
    root.querySelector('#btn-call-end')?.addEventListener('click', () => {
      callManager.endCall();
    });
    root.querySelector('#btn-call-mute')?.addEventListener('click', () => {
      callManager.toggleMute();
    });
    root.querySelector('#btn-call-engine')?.addEventListener('click', () => {
      callManager.toggleAiVoiceEngine().catch((e) => showToast(`Gemini lỗi, đã quay về giọng nhanh: ${e.message}`, 'error'));
    });
    root.querySelector('#btn-call-aivoice')?.addEventListener('click', () => {
      callManager.toggleAiVoice().catch((e) => showToast(e.message, 'error'));
    });
  }

  return callManager.subscribe(render);
}
