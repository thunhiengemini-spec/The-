import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { hashPassword, verifyPassword } from '../utils/crypto.js';

const { Pool } = pg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const useSsl =
  process.env.DATABASE_SSL === 'true' ||
  (process.env.DATABASE_URL || '').includes('sslmode=require') ||
  (process.env.DATABASE_URL || '').includes('neon.tech');

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: useSsl ? { rejectUnauthorized: false } : false,
  max: 15,
  idleTimeoutMillis: 30_000,
});

export async function query(text, params = []) {
  return pool.query(text, params);
}

export async function queryOne(text, params = []) {
  const res = await pool.query(text, params);
  return res.rows[0] || null;
}

export async function runTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function runMigrations() {
  const sqlPath = path.resolve(__dirname, '../../migrations/0001_init_postgres.sql');
  const sql = fs.readFileSync(sqlPath, 'utf8');
  await pool.query(sql);

  const defaultSettings = [
    ['registration_enabled', 'true'],
    ['ai_voice_default_adapter', '"local-dsp"'],
    ['ai_voice_strict_moderator_only', 'false'],
    ['max_image_mb', '5'],
    ['max_voice_mb', '10'],
    ['max_file_mb', '20'],
    ['call_ring_timeout_sec', '45'],
  ];
  for (const [key, val] of defaultSettings) {
    await pool.query(
      `INSERT INTO system_settings (key, value_json) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING`,
      [key, val]
    );
  }
}

export async function seedDevAccountsIfNeeded() {
  // Đổi tên đăng nhập tài khoản điều hành sample: dieuhanh -> thunhin (idempotent)
  await query(
    `UPDATE users SET username = 'thunhin', updated_at = NOW()
     WHERE id = 'usr_mod_001' AND username = 'dieuhanh'
       AND NOT EXISTS (SELECT 1 FROM users WHERE username = 'thunhin')`
  );
  // Đổi mật khẩu mặc định cũ của tài khoản điều hành thành 'thunhin' (chỉ khi vẫn là mật khẩu mặc định cũ)
  const mod = await queryOne(`SELECT password_hash, password_salt FROM users WHERE id = 'usr_mod_001'`);
  if (mod && verifyPassword('ModDev!2026', mod.password_hash, mod.password_salt)) {
    const { hash, salt } = hashPassword('thunhin');
    await query(
      `UPDATE users SET password_hash = $1, password_salt = $2, updated_at = NOW() WHERE id = 'usr_mod_001'`,
      [hash, salt]
    );
  }

  const existing = await queryOne(`SELECT COUNT(*)::int AS cnt FROM users`);
  if (existing && existing.cnt > 0) return false;

  const accounts = [
    {
      id: 'usr_admin_001',
      username: 'admin',
      email: 'admin@aiconnect.local',
      phone: '0900000001',
      pass: process.env.BOOTSTRAP_ADMIN_PASSWORD || 'AdminDev!2026',
      role: 'admin',
      displayName: 'Quản trị viên AI Connect',
      bio: 'Quản trị hệ thống AI Connect V1',
      ai: 1,
      note: 'Quyền mặc định của Quản trị viên',
    },
    {
      id: 'usr_mod_001',
      username: 'thunhin',
      email: 'mod@aiconnect.local',
      phone: '0900000002',
      pass: 'thunhin',
      role: 'moderator',
      displayName: 'Người điều hành',
      bio: 'Tài khoản điều hành có quyền AI Voice & Phòng Thử Giọng',
      ai: 1,
      note: 'Quyền mặc định của Người điều hành',
    },
    {
      id: 'usr_user_001',
      username: 'minh_nguyen',
      email: 'minh@aiconnect.local',
      phone: '0900000003',
      pass: 'User1Dev!2026',
      role: 'user',
      displayName: 'Nguyễn Minh',
      bio: 'Xin chào, tôi dùng AI Connect để liên lạc.',
      ai: 0,
      note: 'Mặc định tắt cho người dùng thường',
    },
    {
      id: 'usr_user_002',
      username: 'lan_tran',
      email: 'lan@aiconnect.local',
      phone: '0900000004',
      pass: 'User2Dev!2026',
      role: 'user',
      displayName: 'Trần Lan',
      bio: 'Kết nối nhanh và an toàn.',
      ai: 0,
      note: 'Mặc định tắt cho người dùng thường',
    },
  ];

  await runTransaction(async (client) => {
    for (const acc of accounts) {
      const { hash, salt } = hashPassword(acc.pass);
      await client.query(
        `INSERT INTO users (id, username, email, phone, password_hash, password_salt, role, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'active') ON CONFLICT (id) DO NOTHING`,
        [acc.id, acc.username, acc.email, acc.phone, hash, salt, acc.role]
      );
      await client.query(
        `INSERT INTO user_profiles (user_id, display_name, bio, voice_preset)
         VALUES ($1, $2, $3, 'standard') ON CONFLICT (user_id) DO NOTHING`,
        [acc.id, acc.displayName, acc.bio]
      );
      await client.query(
        `INSERT INTO user_permissions (user_id, can_use_ai_voice, granted_by, granted_at, notes)
         VALUES ($1, $2::smallint, $3, CASE WHEN $2::smallint = 1 THEN NOW() ELSE NULL END, $4)
         ON CONFLICT (user_id) DO NOTHING`,
        [acc.id, acc.ai, acc.ai ? 'usr_admin_001' : null, acc.note]
      );
    }

    await client.query(
      `INSERT INTO friendships (id, requester_id, addressee_id, status) VALUES
       ('fr_dev_001', 'usr_admin_001', 'usr_mod_001', 'accepted'),
       ('fr_dev_002', 'usr_mod_001', 'usr_user_001', 'accepted'),
       ('fr_dev_003', 'usr_user_001', 'usr_user_002', 'accepted')
       ON CONFLICT (id) DO NOTHING`
    );

    await client.query(
      `INSERT INTO conversations (id, type, direct_key, last_message_preview, last_message_at) VALUES
       ('conv_dev_001', 'direct', 'usr_mod_001:usr_user_001', 'Chào Minh, thử kiểm tra gọi thoại trên AI Connect nhé!', NOW()),
       ('conv_dev_002', 'direct', 'usr_user_001:usr_user_002', 'Chào Lan, tin nhắn mẫu kiểm thử.', NOW())
       ON CONFLICT (id) DO NOTHING`
    );

    await client.query(
      `INSERT INTO conversation_members (conversation_id, user_id) VALUES
       ('conv_dev_001', 'usr_mod_001'),
       ('conv_dev_001', 'usr_user_001'),
       ('conv_dev_002', 'usr_user_001'),
       ('conv_dev_002', 'usr_user_002')
       ON CONFLICT DO NOTHING`
    );

    await client.query(
      `INSERT INTO messages (id, conversation_id, sender_id, message_type, content, delivery_status) VALUES
       ('msg_dev_001', 'conv_dev_001', 'usr_mod_001', 'text', 'Chào Minh, thử kiểm tra gọi thoại trên AI Connect nhé!', 'delivered'),
       ('msg_dev_002', 'conv_dev_002', 'usr_user_001', 'text', 'Chào Lan, tin nhắn mẫu kiểm thử.', 'read')
       ON CONFLICT (id) DO NOTHING`
    );

    await client.query(`UPDATE conversations SET last_message_id = 'msg_dev_001' WHERE id = 'conv_dev_001'`);
    await client.query(`UPDATE conversations SET last_message_id = 'msg_dev_002' WHERE id = 'conv_dev_002'`);
  });

  return true;
}
