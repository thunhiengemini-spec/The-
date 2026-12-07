import { api, getMediaUrl } from '../services/api.js';
import { callManager } from '../services/callManager.js';
import { escapeHtml, initials, showToast } from '../utils/ui.js';

export function renderContactsView(container, state, { onOpenConversation }) {
  let friendsData = { friends: [], incomingRequests: [], outgoingRequests: [] };
  let searchResults = [];
  let searchQuery = '';

  async function loadFriends() {
    try {
      friendsData = await api.getFriends();
      draw();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  function draw() {
    container.innerHTML = `
      <div class="page-scroll">
        <div class="container-narrow">
          <div class="card">
            <h2>Tìm kiếm người dùng</h2>
            <div style="display:flex;gap:8px;">
              <input id="inp-search-user" value="${escapeHtml(searchQuery)}" placeholder="Nhập tên đăng nhập, tên hiển thị, email hoặc SĐT..." style="flex:1;padding:10px 12px;border:1px solid #d1d5db;border-radius:10px;" />
              <button class="btn btn-primary" id="btn-search-user">Tìm</button>
            </div>
            <div style="margin-top:10px;">
              ${searchResults
                .map(
                  (u) => `
                  <div class="list-row">
                    <div style="display:flex;align-items:center;gap:10px;">
                      <div class="avatar" style="width:40px;height:40px;">${escapeHtml(initials(u.display_name))}</div>
                      <div>
                        <div style="font-weight:600;">${escapeHtml(u.display_name)}</div>
                        <div style="font-size:12px;color:#6b7280;">@${escapeHtml(u.username)}</div>
                      </div>
                    </div>
                    <div>
                      ${
                        u.friendship_status === 'accepted'
                          ? `<span class="badge badge-green">Bạn bè</span>`
                          : u.friendship_status === 'pending'
                          ? `<span class="badge badge-amber">Đang chờ</span>`
                          : `<button class="btn btn-primary btn-sm" data-add-friend="${escapeHtml(u.id)}">Kết bạn</button>`
                      }
                    </div>
                  </div>
                `
                )
                .join('')}
            </div>
          </div>

          ${
            friendsData.incomingRequests.length
              ? `
              <div class="card">
                <h2>Lời mời kết bạn đến (${friendsData.incomingRequests.length})</h2>
                ${friendsData.incomingRequests
                  .map(
                    (req) => `
                    <div class="list-row">
                      <div>
                        <div style="font-weight:600;">${escapeHtml(req.display_name)}</div>
                        <div style="font-size:12px;color:#6b7280;">@${escapeHtml(req.username)}</div>
                      </div>
                      <div style="display:flex;gap:6px;">
                        <button class="btn btn-success btn-sm" data-respond="${escapeHtml(req.friendship_id)}" data-act="accept">Đồng ý</button>
                        <button class="btn btn-secondary btn-sm" data-respond="${escapeHtml(req.friendship_id)}" data-act="decline">Từ chối</button>
                      </div>
                    </div>
                  `
                  )
                  .join('')}
              </div>
            `
              : ''
          }

          <div class="card">
            <h2>Danh bạ bạn bè (${friendsData.friends.length})</h2>
            ${
              friendsData.friends.length === 0
                ? `<p style="color:#6b7280;font-size:14px;">Bạn chưa có liên hệ nào. Hãy tìm kiếm người dùng ở trên để kết bạn.</p>`
                : friendsData.friends
                    .map(
                      (f) => `
                      <div class="list-row">
                        <div style="display:flex;align-items:center;gap:10px;">
                          <div class="avatar" style="width:42px;height:42px;">
                            ${f.avatar_key ? `<img src="${escapeHtml(getMediaUrl(f.avatar_key))}" alt="" />` : escapeHtml(initials(f.display_name))}
                          </div>
                          <div>
                            <div style="font-weight:600;">${escapeHtml(f.display_name)}</div>
                            <div style="font-size:12px;color:#6b7280;">@${escapeHtml(f.username)}</div>
                          </div>
                        </div>
                        <div style="display:flex;gap:6px;">
                          <button class="btn btn-primary btn-sm" data-chat-user="${escapeHtml(f.id)}">Nhắn tin</button>
                          <button class="btn btn-secondary btn-sm" data-call-user="${escapeHtml(f.id)}">📞 Gọi</button>
                          <button class="btn btn-secondary btn-sm" data-unfriend="${escapeHtml(f.friendship_id)}" title="Xóa bạn">✕</button>
                        </div>
                      </div>
                    `
                    )
                    .join('')
            }
          </div>
        </div>
      </div>
    `;

    const doSearch = async () => {
      searchQuery = container.querySelector('#inp-search-user').value.trim();
      if (searchQuery.length < 2) {
        showToast('Nhập ít nhất 2 ký tự để tìm kiếm.', 'error');
        return;
      }
      try {
        const res = await api.searchUsers(searchQuery);
        searchResults = res.users || [];
        if (searchResults.length === 0) showToast('Không tìm thấy tài khoản phù hợp.');
        draw();
      } catch (err) {
        showToast(err.message, 'error');
      }
    };

    container.querySelector('#btn-search-user').addEventListener('click', doSearch);
    container.querySelector('#inp-search-user').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') doSearch();
    });

    container.querySelectorAll('[data-add-friend]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await api.sendFriendRequest(btn.dataset.addFriend);
          showToast('Đã gửi lời mời kết bạn.', 'success');
          doSearch();
          loadFriends();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    container.querySelectorAll('[data-respond]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await api.respondFriendRequest(btn.dataset.respond, btn.dataset.act);
          showToast(btn.dataset.act === 'accept' ? 'Đã kết bạn thành công.' : 'Đã từ chối lời mời.', 'success');
          loadFriends();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    container.querySelectorAll('[data-chat-user]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          const res = await api.openDirectConversation(btn.dataset.chatUser);
          onOpenConversation(res.conversationId);
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    container.querySelectorAll('[data-call-user]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const f = friendsData.friends.find((x) => x.id === btn.dataset.callUser);
        if (!f) return;
        try {
          await callManager.startOutgoingCall({ id: f.id, displayName: f.display_name, avatarKey: f.avatar_key });
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    container.querySelectorAll('[data-unfriend]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!confirm('Xóa người này khỏi danh bạ?')) return;
        try {
          await api.removeFriend(btn.dataset.unfriend);
          showToast('Đã xóa liên hệ.');
          loadFriends();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });
  }

  loadFriends();
}
