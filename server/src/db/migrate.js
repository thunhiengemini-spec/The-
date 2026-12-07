import 'dotenv/config';
import { pool, runMigrations } from './pool.js';

runMigrations()
  .then(() => {
    console.log('[DB] Đã áp dụng migration PostgreSQL (15 bảng) thành công.');
    return pool.end();
  })
  .catch((err) => {
    console.error('[DB] Lỗi migration:', err);
    process.exit(1);
  });
