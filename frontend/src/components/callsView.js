import { api } from '../services/api.js';
import { callManager } from '../services/callManager.js';
import { escapeHtml, formatDateTime, formatDuration, initials, showToast } from '../utils/ui.js';

export function renderCallsView(container, state) {
  let calls = [];

  async function loadCalls() {
    try {
      const res = await api.getCalls();
      calls = res.calls || [];
      draw();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  function statusLabel(c) {
    const outgoing = c.caller_id === state.user.id;
    if (c.status === 'missed') return outgoing ? 'Không trả lời' : 'Cuộc gọi nhỡ';
    if (c.status === 'rejected') return 'Đã từ chối';
    if (c.status === 'ended') return `${outgoing ? 'Gọi đi' : 'Gọi đến'} • ${formatDuration(c.duration_sec)}`;
    return c.status;
  }

  function draw() {
    container.innerHTML = `
      <div class="page-scroll">
        <div class="container-narrow">
          <div class="card">
            <h2>Lịch sử cuộc gọi thoại</h2>
            ${
              calls.length === 0
                ? `<p style="color:#6b7280;font-size:14px;">Chưa có lịch sử cuộc gọi thoại nào.</p>`
                : calls
                    .map(
                      (c) => `
                      <div class="list-row">
                        <div style="display:flex;align-items:center;gap:10px;">
                          <div class="avatar" style="width:42px;height:42px;">${escapeHtml(initials(c.peer_display_name))}</div>
                          <div>
                            <div style="font-weight:600;">${escapeHtml(c.peer_display_name)}</div>
                            <div style="font-size:12px;color:${c.status === 'missed' ? '#dc2626' : '#6b7280'};">
                              ${escapeHtml(statusLabel(c))} • ${escapeHtml(formatDateTime(c.started_at))}
                            </div>
                          </div>
                        </div>
                        <button class="btn btn-primary btn-sm" data-recall="${escapeHtml(c.peer_id)}">📞 Gọi lại</button>
                      </div>
                    `
                    )
                    .join('')
            }
          </div>
        </div>
      </div>
    `;

    container.querySelectorAll('[data-recall]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const c = calls.find((x) => x.peer_id === btn.dataset.recall);
        if (!c) return;
        try {
          await callManager.startOutgoingCall({
            id: c.peer_id,
            displayName: c.peer_display_name,
            avatarKey: c.peer_avatar_key,
          });
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });
  }

  loadCalls();
}
