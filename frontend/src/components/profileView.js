import { api, getMediaUrl } from '../services/api.js';
import { openAuthorizedVoiceStudio } from '../ai-voice/provider.js';
import { escapeHtml, initials, showToast } from '../utils/ui.js';

export function renderProfileView(container, state, { onRefreshUser, onOpenAdmin, onLogout }) {
  const user = state.user;
  const roleLabel =
    user.role === 'admin'
      ? 'Quản trị viên (Admin)'
      : user.role === 'moderator'
      ? 'Người điều hành'
      : 'Thành viên';

  container.innerHTML = `
    <div class="page-scroll">
      <div class="container-narrow">
        <div class="card" style="display:flex;align-items:center;gap:14px;flex-wrap:wrap;">
          <div class="avatar" style="width:68px;height:68px;font-size:22px;">
            ${user.avatarKey ? `<img src="${escapeHtml(getMediaUrl(user.avatarKey))}" alt="" />` : escapeHtml(initials(user.displayName))}
          </div>
          <div style="flex:1;min-width:180px;">
            <div style="font-size:18px;font-weight:700;">${escapeHtml(user.displayName)}</div>
            <div style="font-size:13px;color:#6b7280;">@${escapeHtml(user.username)} • ${escapeHtml(user.email)}</div>
            <div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap;">
              <span class="badge badge-blue">${roleLabel}</span>
              ${user.canUseAiVoice ? `<span class="badge badge-green">Có quyền AI Voice</span>` : ''}
            </div>
          </div>
          <div>
            <input type="file" id="inp-avatar" accept="image/*" style="display:none;" />
            <button class="btn btn-secondary btn-sm" id="btn-change-avatar">Đổi ảnh đại diện</button>
          </div>
        </div>

        ${
          user.canUseAiVoice
            ? `
            <div class="card" style="border-color:#93c5fd;background:#f8fbff;">
              <h2>AI Voice &amp; Phòng Thử Giọng (Dành cho Quản trị / Điều hành)</h2>
              <p style="font-size:13px;color:#4b5563;margin:0 0 12px;">
                Ghi âm 5 giây để nghe thử và tinh chỉnh trực tiếp giọng nữ phù hợp với chất giọng của bạn (xử lý DSP cục bộ $0, độ trễ &lt; 35ms).
              </p>
              <button class="btn btn-primary" id="btn-open-voice-studio">🎙 Mở Phòng Thử &amp; Tinh Chỉnh Giọng</button>
            </div>
          `
            : ''
        }

        ${
          user.role === 'admin'
            ? `
            <div class="card" style="border-color:#fca5a5;">
              <h2>Quản trị hệ thống</h2>
              <p style="font-size:13px;color:#4b5563;margin:0 0 12px;">
                Quản lý tài khoản, vai trò Người điều hành, cấp/thu hồi quyền AI Voice, xem nhật ký quản trị và cấu hình hệ thống.
              </p>
              <button class="btn btn-danger" id="btn-open-admin">🛡 Mở Trang Quản Trị Admin</button>
            </div>
          `
            : ''
        }

        <div class="card">
          <h2>Chỉnh sửa hồ sơ cá nhân</h2>
          <form id="form-profile">
            <div class="field">
              <label>Tên hiển thị</label>
              <input name="displayName" value="${escapeHtml(user.displayName)}" required />
            </div>
            <div class="field">
              <label>Giới thiệu ngắn</label>
              <textarea name="bio" rows="2" placeholder="Giới thiệu ngắn về bạn...">${escapeHtml(user.bio || '')}</textarea>
            </div>
            <button class="btn btn-primary" type="submit">Lưu hồ sơ</button>
          </form>
        </div>

        <div class="card">
          <h2>Đổi mật khẩu</h2>
          <form id="form-password">
            <div class="field">
              <label>Mật khẩu hiện tại</label>
              <input name="currentPassword" type="password" required />
            </div>
            <div class="field">
              <label>Mật khẩu mới (tối thiểu 8 ký tự)</label>
              <input name="newPassword" type="password" minlength="8" required />
            </div>
            <button class="btn btn-secondary" type="submit">Cập nhật mật khẩu</button>
          </form>
        </div>

        <div class="card">
          <button class="btn btn-danger btn-block" id="btn-logout">Đăng xuất</button>
        </div>
      </div>
    </div>
  `;

  container.querySelector('#btn-change-avatar').addEventListener('click', () => {
    container.querySelector('#inp-avatar').click();
  });

  container.querySelector('#inp-avatar').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const up = await api.uploadFile('avatar', file);
      await api.updateProfile({ avatarKey: up.r2Key });
      showToast('Đã cập nhật ảnh đại diện.', 'success');
      onRefreshUser();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  container.querySelector('#btn-open-voice-studio')?.addEventListener('click', async () => {
    try {
      await openAuthorizedVoiceStudio(state.user, () => {
        showToast('Đã lưu cấu hình giọng AI Voice cá nhân.', 'success');
        onRefreshUser();
      });
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  container.querySelector('#btn-open-admin')?.addEventListener('click', onOpenAdmin);

  container.querySelector('#form-profile').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await api.updateProfile({ displayName: fd.get('displayName'), bio: fd.get('bio') });
      showToast('Đã lưu hồ sơ.', 'success');
      onRefreshUser();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  container.querySelector('#form-password').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const res = await api.changePassword({
        currentPassword: fd.get('currentPassword'),
        newPassword: fd.get('newPassword'),
      });
      e.target.reset();
      showToast(res.message || 'Đã đổi mật khẩu.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  container.querySelector('#btn-logout').addEventListener('click', onLogout);
}
