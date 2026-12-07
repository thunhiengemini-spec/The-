import { api, setToken } from '../services/api.js';
import { showToast } from '../utils/ui.js';

export function renderAuthView(container, onAuthenticated) {
  let mode = 'login';

  function draw() {
    container.innerHTML = `
      <div class="auth-wrapper">
        <div class="auth-card">
          <div class="brand-mark">
            <div class="brand-badge">AC</div>
            <div>
              <h1 class="brand-title">AI Connect</h1>
              <p class="brand-sub">Ứng dụng nhắn tin &amp; gọi thoại trực tiếp</p>
            </div>
          </div>

          <div class="auth-tabs">
            <button class="auth-tab ${mode === 'login' ? 'active' : ''}" data-mode="login">Đăng nhập</button>
            <button class="auth-tab ${mode === 'register' ? 'active' : ''}" data-mode="register">Đăng ký</button>
          </div>

          <form id="auth-form">
            ${
              mode === 'login'
                ? `
              <div class="field">
                <label>Tên đăng nhập, Email hoặc Số điện thoại</label>
                <input name="identifier" required autocomplete="username" placeholder="vd: minh_nguyen hoặc email@..." />
              </div>
              <div class="field">
                <label>Mật khẩu</label>
                <input name="password" type="password" required autocomplete="current-password" placeholder="Nhập mật khẩu" />
              </div>
              <button class="btn btn-primary btn-block" type="submit">Đăng nhập</button>
            `
                : `
              <div class="field">
                <label>Tên hiển thị</label>
                <input name="displayName" required placeholder="vd: Nguyễn Văn A" />
              </div>
              <div class="field">
                <label>Tên đăng nhập (chữ thường, số, _)</label>
                <input name="username" required placeholder="vd: nguyen_van_a" />
              </div>
              <div class="field">
                <label>Email</label>
                <input name="email" type="email" required placeholder="vd: a@example.com" />
              </div>
              <div class="field">
                <label>Số điện thoại (không bắt buộc)</label>
                <input name="phone" placeholder="vd: 0912345678" />
              </div>
              <div class="field">
                <label>Mật khẩu (tối thiểu 8 ký tự)</label>
                <input name="password" type="password" required minlength="8" autocomplete="new-password" placeholder="Ít nhất 8 ký tự" />
              </div>
              <button class="btn btn-primary btn-block" type="submit">Tạo tài khoản mới</button>
            `
            }
          </form>
        </div>
      </div>
    `;

    container.querySelectorAll('.auth-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        mode = btn.dataset.mode;
        draw();
      });
    });

    container.querySelector('#auth-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const submitBtn = e.target.querySelector('button[type="submit"]');
      submitBtn.disabled = true;
      const fd = new FormData(e.target);
      try {
        let res;
        if (mode === 'login') {
          res = await api.login({
            identifier: fd.get('identifier'),
            password: fd.get('password'),
          });
        } else {
          res = await api.register({
            displayName: fd.get('displayName'),
            username: fd.get('username'),
            email: fd.get('email'),
            phone: fd.get('phone'),
            password: fd.get('password'),
          });
        }
        setToken(res.token);
        showToast(mode === 'login' ? 'Đăng nhập thành công.' : 'Đăng ký tài khoản thành công.', 'success');
        onAuthenticated();
      } catch (err) {
        showToast(err.message, 'error');
        submitBtn.disabled = false;
      }
    });
  }

  draw();
}
