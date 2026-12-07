import { api } from '../services/api.js';
import { escapeHtml, formatDateTime, showToast } from '../utils/ui.js';

export function renderAdminView(container, { onBack }) {
  let activeSection = 'users'; // users | activity | logs | settings
  let overview = {};
  let users = [];
  let activity = { ongoingCalls: [], activeSessions: [] };
  let logs = [];
  let settings = {};
  let searchQ = '';
  let filterAiOnly = false;

  async function loadAll() {
    try {
      const [ov, us, act, lg, st] = await Promise.all([
        api.adminOverview(),
        api.adminUsers({ q: searchQ, ...(filterAiOnly ? { aiVoice: '1' } : {}) }),
        api.adminActivity(),
        api.adminLogs(),
        api.adminGetSettings(),
      ]);
      overview = ov.overview || {};
      users = us.users || [];
      activity = act;
      logs = lg.logs || [];
      settings = st.settings || {};
      draw();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  function draw() {
    container.innerHTML = `
      <div class="page-scroll">
        <div class="container-wide">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;flex-wrap:wrap;gap:10px;">
            <h2 style="margin:0;">🛡 Trang Quản Trị Hệ Thống AI Connect</h2>
            <div style="display:flex;gap:8px;">
              <button class="btn btn-secondary btn-sm" id="adm-refresh">Làm mới</button>
              <button class="btn btn-primary btn-sm" id="adm-back">← Quay lại ứng dụng</button>
            </div>
          </div>

          <div class="stats-grid">
            <div class="stat-box"><div class="stat-val">${overview.total_users || 0}</div><div class="stat-lbl">Tổng tài khoản</div></div>
            <div class="stat-box"><div class="stat-val">${overview.active_sessions || 0}</div><div class="stat-lbl">Phiên hoạt động</div></div>
            <div class="stat-box"><div class="stat-val">${overview.ai_voice_enabled_users || 0}</div><div class="stat-lbl">Tài khoản có AI Voice</div></div>
            <div class="stat-box"><div class="stat-val">${overview.total_messages || 0}</div><div class="stat-lbl">Tổng tin nhắn</div></div>
            <div class="stat-box"><div class="stat-val">${overview.total_calls || 0}</div><div class="stat-lbl">Tổng cuộc gọi</div></div>
            <div class="stat-box"><div class="stat-val">${overview.locked_users || 0}</div><div class="stat-lbl">Đang bị khóa</div></div>
          </div>

          <div style="display:flex;gap:8px;margin-bottom:14px;flex-wrap:wrap;">
            <button class="btn btn-sm ${activeSection === 'users' ? 'btn-primary' : 'btn-secondary'}" data-sec="users">Quản lý tài khoản &amp; AI Voice</button>
            <button class="btn btn-sm ${activeSection === 'activity' ? 'btn-primary' : 'btn-secondary'}" data-sec="activity">Trạng thái hoạt động</button>
            <button class="btn btn-sm ${activeSection === 'logs' ? 'btn-primary' : 'btn-secondary'}" data-sec="logs">Nhật ký quản trị</button>
            <button class="btn btn-sm ${activeSection === 'settings' ? 'btn-primary' : 'btn-secondary'}" data-sec="settings">Thông số hệ thống</button>
          </div>

          ${activeSection === 'users' ? renderUsersSection() : ''}
          ${activeSection === 'activity' ? renderActivitySection() : ''}
          ${activeSection === 'logs' ? renderLogsSection() : ''}
          ${activeSection === 'settings' ? renderSettingsSection() : ''}
        </div>
      </div>
    `;

    bindEvents();
  }

  function renderUsersSection() {
    return `
      <div class="card">
        <div style="display:flex;gap:8px;margin-bottom:12px;flex-wrap:wrap;align-items:center;">
          <input id="adm-search" value="${escapeHtml(searchQ)}" placeholder="Tìm theo username, email, SĐT, tên..." style="flex:1;min-width:220px;padding:9px 12px;border:1px solid #d1d5db;border-radius:8px;" />
          <label style="font-size:13px;display:flex;align-items:center;gap:5px;">
            <input type="checkbox" id="adm-filter-ai" ${filterAiOnly ? 'checked' : ''} /> Chỉ hiện tài khoản có AI Voice
          </label>
          <button class="btn btn-primary btn-sm" id="adm-do-search">Tìm kiếm</button>
        </div>

        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Tài khoản</th>
                <th>Vai trò</th>
                <th>Trạng thái</th>
                <th>Quyền AI Voice</th>
                <th>Thao tác quản trị</th>
              </tr>
            </thead>
            <tbody>
              ${users
                .map(
                  (u) => `
                  <tr>
                    <td>
                      <strong>${escapeHtml(u.display_name || u.username)}</strong><br/>
                      <span style="color:#6b7280;">@${escapeHtml(u.username)} • ${escapeHtml(u.email)}</span>
                    </td>
                    <td><span class="badge ${u.role === 'admin' ? 'badge-red' : u.role === 'moderator' ? 'badge-blue' : 'badge-amber'}">${escapeHtml(u.role)}</span></td>
                    <td><span class="badge ${u.status === 'active' ? 'badge-green' : 'badge-red'}">${escapeHtml(u.status)}</span></td>
                    <td><span class="badge ${u.effective_ai_voice ? 'badge-green' : 'badge-amber'}">${u.effective_ai_voice ? 'ĐƯỢC PHÉP' : 'TẮT'}</span></td>
                    <td>
                      <div style="display:flex;gap:5px;flex-wrap:wrap;">
                        <button class="btn btn-secondary btn-sm" data-adm-detail="${escapeHtml(u.id)}">Hồ sơ</button>
                        ${
                          u.role !== 'admin'
                            ? `
                            <button class="btn btn-secondary btn-sm" data-adm-role="${escapeHtml(u.id)}" data-next-role="${u.role === 'moderator' ? 'user' : 'moderator'}">
                              ${u.role === 'moderator' ? 'Hạ về User' : 'Đặt Điều hành'}
                            </button>
                            ${
                              u.effective_ai_voice
                                ? `<button class="btn btn-secondary btn-sm" data-adm-revoke="${escapeHtml(u.id)}">Thu hồi AI Voice</button>`
                                : `<button class="btn btn-success btn-sm" data-adm-grant="${escapeHtml(u.id)}">Cấp AI Voice</button>`
                            }
                            ${
                              u.status === 'active'
                                ? `<button class="btn btn-danger btn-sm" data-adm-lock="${escapeHtml(u.id)}">Khóa</button>`
                                : `<button class="btn btn-success btn-sm" data-adm-unlock="${escapeHtml(u.id)}">Mở khóa</button>`
                            }
                            <button class="btn btn-danger btn-sm" data-adm-delete="${escapeHtml(u.id)}">Xóa</button>
                          `
                            : '<span style="font-size:12px;color:#6b7280;">Tài khoản Admin gốc</span>'
                        }
                      </div>
                    </td>
                  </tr>
                `
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  function renderActivitySection() {
    return `
      <div class="card">
        <h3>Cuộc gọi đang diễn ra (${activity.ongoingCalls.length})</h3>
        ${
          activity.ongoingCalls.length === 0
            ? '<p style="color:#6b7280;font-size:13px;">Không có cuộc gọi nào đang hoạt động.</p>'
            : activity.ongoingCalls
                .map(
                  (c) => `<div class="list-row"><div>${escapeHtml(c.caller_name)} → ${escapeHtml(c.callee_name)} (${escapeHtml(c.status)})</div><div>${c.ai_voice_used ? '<span class="badge badge-blue">AI Voice</span>' : ''}</div></div>`
                )
                .join('')
        }
      </div>
      <div class="card">
        <h3>Phiên đăng nhập đang hoạt động (${activity.activeSessions.length})</h3>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Tài khoản</th><th>Vai trò</th><th>IP</th><th>Đăng nhập lúc</th></tr></thead>
            <tbody>
              ${activity.activeSessions
                .map(
                  (s) => `<tr><td>${escapeHtml(s.display_name || s.username)} (@${escapeHtml(s.username)})</td><td>${escapeHtml(s.role)}</td><td>${escapeHtml(s.ip_address)}</td><td>${escapeHtml(formatDateTime(s.created_at))}</td></tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  function renderLogsSection() {
    return `
      <div class="card">
        <h3>Nhật ký thao tác quản trị (admin_logs)</h3>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Thời gian</th><th>Quản trị viên</th><th>Hành động</th><th>Mục tiêu</th><th>Chi tiết</th></tr></thead>
            <tbody>
              ${logs
                .map(
                  (l) => `<tr><td>${escapeHtml(formatDateTime(l.created_at))}</td><td>${escapeHtml(l.actor_username || '')}</td><td><strong>${escapeHtml(l.action)}</strong></td><td>${escapeHtml(l.target_username || '—')}</td><td style="font-family:monospace;font-size:12px;">${escapeHtml(l.details_json)}</td></tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  function renderSettingsSection() {
    return `
      <div class="card">
        <h3>Thông số hệ thống</h3>
        <form id="adm-settings-form">
          <div class="field">
            <label><input type="checkbox" name="registration_enabled" ${settings.registration_enabled !== false ? 'checked' : ''} /> Cho phép đăng ký tài khoản mới</label>
          </div>
          <div class="field">
            <label><input type="checkbox" name="ai_voice_strict_moderator_only" ${settings.ai_voice_strict_moderator_only ? 'checked' : ''} /> Khóa cứng AI Voice chỉ cho Admin &amp; Người điều hành (bỏ qua cấp lẻ cho user thường)</label>
          </div>
          <div class="field">
            <label>Bộ xử lý AI Voice mặc định</label>
            <select name="ai_voice_default_adapter">
              <option value="local-dsp" ${settings.ai_voice_default_adapter === 'local-dsp' ? 'selected' : ''}>local-dsp (Miễn phí $0 trên thiết bị)</option>
              <option value="google-gemini-live" ${settings.ai_voice_default_adapter === 'google-gemini-live' ? 'selected' : ''}>google-gemini-live (Thử nghiệm)</option>
            </select>
          </div>
          <div class="field">
            <label>Thời gian đổ chuông tối đa (giây)</label>
            <input name="call_ring_timeout_sec" type="number" min="15" max="120" value="${Number(settings.call_ring_timeout_sec || 45)}" />
          </div>
          <button class="btn btn-primary" type="submit">Lưu thông số hệ thống</button>
        </form>
      </div>
    `;
  }

  function bindEvents() {
    container.querySelector('#adm-back').addEventListener('click', onBack);
    container.querySelector('#adm-refresh').addEventListener('click', loadAll);
    container.querySelectorAll('[data-sec]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeSection = btn.dataset.sec;
        draw();
      });
    });

    container.querySelector('#adm-do-search')?.addEventListener('click', () => {
      searchQ = container.querySelector('#adm-search').value.trim();
      filterAiOnly = container.querySelector('#adm-filter-ai').checked;
      loadAll();
    });

    container.querySelectorAll('[data-adm-detail]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          const data = await api.adminUserDetail(btn.dataset.admDetail);
          const u = data.user;
          alert(
            `Hồ sơ: ${u.display_name} (@${u.username})\nEmail: ${u.email}\nVai trò: ${u.role}\nTrạng thái: ${u.status}\nAI Voice cấp lẻ: ${u.explicit_ai_voice ? 'Có' : 'Không'}\nSố phiên gần đây: ${data.recentSessions.length}`
          );
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    container.querySelectorAll('[data-adm-role]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await api.adminChangeRole(btn.dataset.admRole, btn.dataset.nextRole);
          showToast('Đã cập nhật vai trò tài khoản.', 'success');
          loadAll();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    container.querySelectorAll('[data-adm-grant]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await api.adminGrantAiVoice(btn.dataset.admGrant);
          showToast('Đã cấp quyền AI Voice.', 'success');
          loadAll();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    container.querySelectorAll('[data-adm-revoke]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await api.adminRevokeAiVoice(btn.dataset.admRevoke);
          showToast('Đã thu hồi quyền AI Voice.', 'success');
          loadAll();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    container.querySelectorAll('[data-adm-lock]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!confirm('Khóa tài khoản này và thu hồi mọi phiên đăng nhập?')) return;
        try {
          await api.adminLockUser(btn.dataset.admLock, 'Khóa từ Admin Panel');
          showToast('Đã khóa tài khoản.', 'success');
          loadAll();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    container.querySelectorAll('[data-adm-unlock]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await api.adminUnlockUser(btn.dataset.admUnlock);
          showToast('Đã mở khóa tài khoản.', 'success');
          loadAll();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    container.querySelectorAll('[data-adm-delete]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!confirm('Xác nhận xóa tài khoản theo quy trình an toàn (vô hiệu hóa vĩnh viễn)?')) return;
        try {
          await api.adminDeleteUser(btn.dataset.admDelete);
          showToast('Đã xóa tài khoản an toàn.', 'success');
          loadAll();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    container.querySelector('#adm-settings-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.target;
      try {
        await api.adminUpdateSettings({
          registration_enabled: form.registration_enabled.checked,
          ai_voice_strict_moderator_only: form.ai_voice_strict_moderator_only.checked,
          ai_voice_default_adapter: form.ai_voice_default_adapter.value,
          call_ring_timeout_sec: Number(form.call_ring_timeout_sec.value || 45),
        });
        showToast('Đã lưu thông số hệ thống.', 'success');
        loadAll();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  }

  loadAll();
}
