import { getToken, getWsBaseUrl } from './api.js';

export class RealtimeClient {
  constructor() {
    this.presenceWs = null;
    this.roomWs = null;
    this.activeConvId = null;
    this.listeners = new Set();
    this.reconnectTimer = null;
    this.heartbeatTimer = null;
    this.shouldRun = false;
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(event) {
    for (const fn of this.listeners) {
      try {
        fn(event);
      } catch (err) {
        console.error('[Realtime listener error]', err);
      }
    }
  }

  connectPresence() {
    const token = getToken();
    if (!token) return;
    this.shouldRun = true;
    this.closePresenceOnly();

    const url = `${getWsBaseUrl()}/ws/presence?token=${encodeURIComponent(token)}`;
    const ws = new WebSocket(url);
    this.presenceWs = ws;

    ws.onopen = () => {
      this.heartbeatTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'ping' }));
      }, 25000);
    };

    ws.onmessage = (e) => {
      try {
        this.emit(JSON.parse(e.data));
      } catch {}
    };

    ws.onclose = () => {
      clearInterval(this.heartbeatTimer);
      if (this.shouldRun && getToken()) {
        this.reconnectTimer = setTimeout(() => this.connectPresence(), 3000);
      }
    };
  }

  joinConversation(conversationId) {
    if (this.activeConvId === conversationId && this.roomWs?.readyState === WebSocket.OPEN) return;
    this.leaveConversation();
    const token = getToken();
    if (!token || !conversationId) return;

    this.activeConvId = conversationId;
    const url = `${getWsBaseUrl()}/ws/conversations/${encodeURIComponent(conversationId)}?token=${encodeURIComponent(token)}`;
    const ws = new WebSocket(url);
    this.roomWs = ws;

    ws.onmessage = (e) => {
      try {
        this.emit(JSON.parse(e.data));
      } catch {}
    };
  }

  sendTyping(isTyping) {
    if (this.roomWs && this.roomWs.readyState === WebSocket.OPEN) {
      this.roomWs.send(JSON.stringify({ type: 'typing', isTyping: Boolean(isTyping) }));
    }
  }

  leaveConversation() {
    this.activeConvId = null;
    if (this.roomWs) {
      try { this.roomWs.close(); } catch {}
      this.roomWs = null;
    }
  }

  closePresenceOnly() {
    clearTimeout(this.reconnectTimer);
    clearInterval(this.heartbeatTimer);
    if (this.presenceWs) {
      try { this.presenceWs.close(); } catch {}
      this.presenceWs = null;
    }
  }

  disconnectAll() {
    this.shouldRun = false;
    this.closePresenceOnly();
    this.leaveConversation();
  }
}

export const realtime = new RealtimeClient();
