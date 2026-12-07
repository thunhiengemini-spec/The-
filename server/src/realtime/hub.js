import { WebSocketServer, WebSocket } from 'ws';
import { handleGeminiRelay } from '../ai-voice/geminiRelay.js';
import { query, queryOne } from '../db/pool.js';
import { authenticateToken } from '../middleware/auth.js';

const presenceSockets = new Map(); // userId -> Set<WebSocket>
const roomClients = new Map();     // conversationId -> Set<{ ws, userId }>

export function isUserOnline(userId) {
  const set = presenceSockets.get(userId);
  return Boolean(set && set.size > 0);
}

export function pushRealtimeEvent(userId, event) {
  const set = presenceSockets.get(userId);
  if (!set) return;
  const data = JSON.stringify(event);
  for (const ws of [...set]) {
    if (ws.readyState === WebSocket.OPEN) {
      try { ws.send(data); } catch { set.delete(ws); }
    }
  }
}

export function pushConversationEvent(conversationId, event, excludeWs = null) {
  const set = roomClients.get(conversationId);
  if (!set) return;
  const data = JSON.stringify(event);
  for (const client of [...set]) {
    if (excludeWs && client.ws === excludeWs) continue;
    if (client.ws.readyState === WebSocket.OPEN) {
      try { client.ws.send(data); } catch { set.delete(client); }
    }
  }
}

export function attachWebSocketHub(httpServer) {
  const wss = new WebSocketServer({ noServer: true });

  httpServer.on('upgrade', async (req, socket, head) => {
    try {
      const url = new URL(req.url || '/', 'http://localhost');
      const pathname = url.pathname;
      const token = url.searchParams.get('token') || '';

      const isPresence = pathname === '/ws/presence';
      const convPrefix = '/ws/conversations/';
      const convIdRaw = pathname.startsWith(convPrefix) ? pathname.slice(convPrefix.length) : '';
      const convMatch = convIdRaw && !convIdRaw.includes('/') ? [pathname, convIdRaw] : null;
      const isGeminiVoice = pathname === '/ws/gemini-voice';
      if (!isPresence && !convMatch && !isGeminiVoice) {
        socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
        socket.destroy();
        return;
      }

      const auth = await authenticateToken(token);
      if (!auth || !auth.user) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }

      if (isGeminiVoice) {
        if (!auth.user.canUseAiVoice) {
          socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
          socket.destroy();
          return;
        }
        const voice = url.searchParams.get('voice') || '';
        wss.handleUpgrade(req, socket, head, (ws) => {
          handleGeminiRelay(ws, voice);
        });
        return;
      }

      if (convMatch) {
        const conversationId = decodeURIComponent(convMatch[1]);
        const member = await queryOne(
          `SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2 LIMIT 1`,
          [conversationId, auth.user.id]
        );
        if (!member) {
          socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
          socket.destroy();
          return;
        }
        wss.handleUpgrade(req, socket, head, (ws) => {
          handleConversationSocket(ws, conversationId, auth.user.id);
        });
      } else {
        wss.handleUpgrade(req, socket, head, (ws) => {
          handlePresenceSocket(ws, auth.user.id);
        });
      }
    } catch {
      socket.write('HTTP/1.1 500 Internal Server Error\r\n\r\n');
      socket.destroy();
    }
  });
}

function handlePresenceSocket(ws, userId) {
  if (!presenceSockets.has(userId)) presenceSockets.set(userId, new Set());
  presenceSockets.get(userId).add(ws);

  query(`UPDATE user_profiles SET last_seen_at = NOW() WHERE user_id = $1`, [userId]).catch(() => {});
  ws.send(JSON.stringify({ type: 'presence_connected', ts: Date.now() }));

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString('utf8'));
      if (msg.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
      }
    } catch {}
  });

  const cleanup = () => {
    const set = presenceSockets.get(userId);
    if (set) {
      set.delete(ws);
      if (set.size === 0) {
        presenceSockets.delete(userId);
        query(`UPDATE user_profiles SET last_seen_at = NOW() WHERE user_id = $1`, [userId]).catch(() => {});
      }
    }
  };
  ws.on('close', cleanup);
  ws.on('error', cleanup);
}

function handleConversationSocket(ws, conversationId, userId) {
  if (!roomClients.has(conversationId)) roomClients.set(conversationId, new Set());
  const client = { ws, userId };
  roomClients.get(conversationId).add(client);

  ws.send(JSON.stringify({ type: 'room_joined', userId, ts: Date.now() }));

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString('utf8'));
      if (msg.type === 'typing') {
        pushConversationEvent(
          conversationId,
          { type: 'typing', userId, isTyping: Boolean(msg.isTyping), ts: Date.now() },
          ws
        );
      } else if (msg.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
      }
    } catch {}
  });

  const cleanup = () => {
    const set = roomClients.get(conversationId);
    if (set) {
      set.delete(client);
      if (set.size === 0) roomClients.delete(conversationId);
    }
  };
  ws.on('close', cleanup);
  ws.on('error', cleanup);
}
