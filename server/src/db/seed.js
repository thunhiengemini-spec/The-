import 'dotenv/config';
import { pool, runMigrations, seedDevAccountsIfNeeded } from './pool.js';

runMigrations()
  .then(() => seedDevAccountsIfNeeded())
  .then((seeded) => {
    console.log(seeded ? '[DB] Đã nạp 4 tài khoản mẫu dev (admin, dieuhanh, minh_nguyen, lan_tran).' : '[DB] CSDL đã có tài khoản, bỏ qua bước seed.');
    return pool.end();
  })
  .catch((err) => {
    console.error('[DB] Lỗi seed:', err);
    process.exit(1);
  });
