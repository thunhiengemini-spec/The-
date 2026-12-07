import { api, getToken, setToken } from './services/api.js';
import { realtime } from './services/realtime.js';
import { callManager } from './services/callManager.js';
import { renderAuthView } from './components/authView.js';
import { renderMessagesView } from './components/messagesView.js';
import { renderContactsView } from './components/contactsView.js';
import { renderCallsView } from './components/callsView.js';
import { renderProfileView } from './components/profileView.js';
import { mountCallOverlay } from './components/callOverlay.js';
import { renderAdminView } from './admin/adminView.js';
import { showToast } from './utils/ui.js';

const appRoot = document.getElementById('app');

const state = {
  user: null,
  tab: 'messages', // messages | contacts | calls | profile | admin
  activeConversation: null,
  openConversationId: null,
  unreadNotifications: 0,
};

let cleanupActiveView = null;
let unsubGlobalRealtime = null;

async function bootstrap() {
  const token = getToken();
  if (!token) {
    renderLogin();
    return;
  }

  try {
    const res = await api.me();
    state.user = res.user;
    callManager.setCurrentUser(state.user);
    startSessionServices();
    renderShell();
  } catch {
    setToken('');
    renderLogin();
  }
}

function renderLogin() {
  realtime.disconnectAll();
  if (cleanupActiveView) {
    cleanupActiveView();
    cleanupActiveView = null;
  }
  renderAuthView(appRoot, () => bootstrap());
}

function startSessionServices() {
  mountCallOverlay(state);
  realtime.connectPresence();

  if (unsubGlobalRealtime) unsubGlobalRealtime();
  unsubGlobalRealtime = realtime.subscribe((ev) => {
    if (ev.type === 'incoming_call' && ev.call) {
      callManager.handleIncomingCallSignal(ev.call);
      showToast(`Cuộc gọi thoại đến từ ${ev.call.caller?.displayName || 'Người liên hệ'}`);
    } else if (ev.type === 'call_answered' || ev.type === 'call_rejected' || ev.type === 'call_ended') {
      callManager.handleRemoteSignal(ev);
    } else if (ev.type === 'friend_request') {
      showToast(`${ev.fromUser?.displayName || 'Ai đó'} vừa gửi lời mời kết bạn.`);
    } else if (ev.type === 'friend_accepted') {
      showToast(`${ev.byUser?.displayName || 'Người dùng'} đã đồng ý kết bạn.`, 'success');
    } else if (ev.type === 'new_message' && ev.message?.sender_id !== state.user?.id) {
      if (state.tab !== 'messages' || state.activeConversation?.id !== ev.conversationId) {
        showToast(`Tin nhắn mới từ ${ev.message.sender_name || 'Liên hệ'}`);
      }
    }
  });
}

function renderShell() {
  const titleMap = {
    messages: 'Tin nhắn',
    contacts: 'Danh bạ',
    calls: 'Cuộc gọi',
    profile: 'Cá nhân',
    admin: 'Quản trị Admin',
  };

  appRoot.innerHTML = `
    <div class="app-shell">
      <header class="topbar">
        <h1>${titleMap[state.tab] || 'AI Connect'}</h1>
        <div class="topbar-actions">
          <button class="icon-btn" id="btn-notifications" title="Thông báo">🔔</button>
        </div>
      </header>
      <main class="app-body" id="tab-content"></main>
      <nav class="bottom-nav">
        <button class="nav-item ${state.tab === 'messages' ? 'active' : ''}" data-tab="messages">
          <span class="nav-icon">💬</span><span>Tin nhắn</span>
        </button>
        <button class="nav-item ${state.tab === 'contacts' ? 'active' : ''}" data-tab="contacts">
          <span class="nav-icon">👥</span><span>Danh bạ</span>
        </button>
        <button class="nav-item ${state.tab === 'calls' ? 'active' : ''}" data-tab="calls">
          <span class="nav-icon">📞</span><span>Cuộc gọi</span>
        </button>
        <button class="nav-item ${state.tab === 'profile' || state.tab === 'admin' ? 'active' : ''}" data-tab="profile">
          <span class="nav-icon">👤</span><span>Cá nhân</span>
        </button>
      </nav>
    </div>
  `;

  appRoot.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.tab = btn.dataset.tab;
      renderShell();
    });
  });

  appRoot.querySelector('#btn-notifications').addEventListener('click', async () => {
    try {
      const res = await api.getNotifications();
      const list = (res.notifications || []).slice(0, 8);
      if (!list.length) {
        showToast('Không có thông báo mới.');
      } else {
        alert(list.map((n) => `• [${n.title}] ${n.body}`).join('\n'));
        await api.markAllNotificationsRead();
      }
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  const bodyEl = appRoot.querySelector('#tab-content');
  if (cleanupActiveView) {
    cleanupActiveView();
    cleanupActiveView = null;
  }

  if (state.tab === 'messages') {
    cleanupActiveView = renderMessagesView(bodyEl, state, {});
  } else if (state.tab === 'contacts') {
    renderContactsView(bodyEl, state, {
      onOpenConversation: (conversationId) => {
        state.openConversationId = conversationId;
        state.tab = 'messages';
        renderShell();
      },
    });
  } else if (state.tab === 'calls') {
    renderCallsView(bodyEl, state);
  } else if (state.tab === 'admin' && state.user?.role === 'admin') {
    renderAdminView(bodyEl, {
      onBack: () => {
        state.tab = 'profile';
        renderShell();
      },
    });
  } else {
    renderProfileView(bodyEl, state, {
      onRefreshUser: async () => {
        const me = await api.me();
        state.user = me.user;
        callManager.setCurrentUser(state.user);
        renderShell();
      },
      onOpenAdmin: () => {
        state.tab = 'admin';
        renderShell();
      },
      onLogout: async () => {
        await api.logout().catch(() => {});
        await callManager.cleanup();
        setToken('');
        state.user = null;
        state.activeConversation = null;
        renderLogin();
      },
    });
  }
}

bootstrap();
