import 'dotenv/config';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { query, runMigrations, seedDevAccountsIfNeeded } from './db/pool.js';
import { requireAuth } from './middleware/auth.js';
import { checkRateLimit } from './middleware/rateLimit.js';
import { attachWebSocketHub, isUserOnline } from './realtime/hub.js';
import { getClientIp, sendError } from './utils/response.js';
import authRoutes from './auth/routes.js';
import userRoutes from './users/routes.js';
import messagingRoutes from './messaging/routes.js';
import storageRoutes from './storage/routes.js';
import callRoutes from './calls/routes.js';
import aiVoiceRoutes from './ai-voice/routes.js';
import adminRoutes from './admin/routes.js';
import notificationRoutes from './notifications/routes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const FRONTEND_DIST = path.resolve(__dirname, '../../frontend/dist');

const app = express();
app.set('trust proxy', 1);

// Security headers (khóa tuyệt đối camera, chỉ cho phép micro cùng nguồn)
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), geolocation=(), microphone=(self)');

  const origin = req.headers.origin;
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Vary', 'Origin');
  }
  if (req.method === 'OPTIONS') return res.status(204).end();
  return next();
});

app.use(express.json({ limit: '2mb' }));

// Global API rate limit
app.use('/api', (req, res, next) => {
  if (req.path === '/health') return next();
  const ip = getClientIp(req);
  const rl = checkRateLimit(`api:${ip}`, 200, 60 * 1000);
  if (!rl.allowed) {
    return sendError(res, `Vượt giới hạn tần suất yêu cầu. Thử lại sau ${rl.retryAfterSec} giây.`, 429, 'RATE_LIMITED');
  }
  return next();
});

// Healthcheck cho Railway
app.get('/api/health', async (_req, res) => {
  let dbOk = false;
  try {
    await query('SELECT 1');
    dbOk = true;
  } catch {}
  return res.status(dbOk ? 200 : 503).json({
    service: 'ai-connect-v1-railway',
    status: dbOk ? 'ok' : 'degraded',
    database: dbOk ? 'connected' : 'disconnected',
    audioOnlyCalls: true,
    livekitConfigured: Boolean(process.env.LIVEKIT_URL && process.env.LIVEKIT_API_KEY && process.env.LIVEKIT_API_SECRET),
    ts: new Date().toISOString(),
  });
});

// Kiểm tra trạng thái online cho danh sách người dùng
app.post('/api/presence/check', requireAuth, (req, res) => {
  const ids = Array.isArray(req.body?.userIds) ? req.body.userIds.slice(0, 50) : [];
  const onlineMap = {};
  for (const uid of ids) {
    onlineMap[String(uid)] = isUserOnline(String(uid));
  }
  return res.json({ onlineMap });
});

// Mount API routes (100% tương thích frontend/src/services/api.js)
app.use('/api/auth', authRoutes);
app.use('/api', userRoutes);
app.use('/api', messagingRoutes);
app.use('/api', storageRoutes);
app.use('/api', callRoutes);
app.use('/api', aiVoiceRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api', notificationRoutes);

app.use('/api', (_req, res) => {
  return sendError(res, 'Đường dẫn API không tồn tại.', 404, 'NOT_FOUND');
});

// Phục vụ trực tiếp giao diện Frontend đã build (1 đường link duy nhất trên Railway)
if (fs.existsSync(FRONTEND_DIST)) {
  app.use(express.static(FRONTEND_DIST, { index: false }));
  app.get('*', (req, res) => {
    res.sendFile(path.join(FRONTEND_DIST, 'index.html'));
  });
} else {
  app.get('/', (_req, res) => {
    res.status(200).send('AI Connect V1 API đang chạy. Hãy chạy "npm run build" để biên dịch giao diện frontend.');
  });
}

// Central error handler
app.use((err, _req, res, _next) => {
  if (err && err.code === 'LIMIT_FILE_SIZE') {
    return sendError(res, 'Tệp tải lên vượt quá dung lượng cho phép.', 413, 'FILE_TOO_LARGE');
  }
  console.error('[AI-CONNECT-RAILWAY-ERROR]', err?.message || err);
  return sendError(res, 'Đã xảy ra lỗi xử lý phía máy chủ.', 500, 'INTERNAL_ERROR');
});

async function start() {
  if (!process.env.DATABASE_URL) {
    console.error('[AI-CONNECT] THIẾU BIẾN MÔI TRƯỜNG DATABASE_URL. Hãy thêm PostgreSQL trên Railway và gắn DATABASE_URL=${{Postgres.DATABASE_URL}}.');
    process.exit(1);
  }

  if (process.env.AUTO_MIGRATE !== 'false') {
    await runMigrations();
    console.log('[AI-CONNECT] PostgreSQL migrations (15 bảng) sẵn sàng.');
  }

  if (process.env.SEED_DEV_ACCOUNTS === 'true') {
    const seeded = await seedDevAccountsIfNeeded();
    if (seeded) console.log('[AI-CONNECT] Đã nạp 4 tài khoản mẫu (admin, dieuhanh, minh_nguyen, lan_tran).');
  }

  const httpServer = http.createServer(app);
  attachWebSocketHub(httpServer);

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`[AI-CONNECT] Máy chủ Railway đang chạy tại cổng ${PORT}`);
  });
}

start().catch((err) => {
  console.error('[AI-CONNECT] Không thể khởi động máy chủ:', err);
  process.exit(1);
});
