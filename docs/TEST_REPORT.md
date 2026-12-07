# Báo cáo Kiểm thử — AI Connect V1 (Railway Edition)

- **Ngày lập báo cáo:** 2026-12-07
- **Phân loại trung thực:** `PASS` (đã chạy kiểm định thực tế), `FAIL` (không đạt), `BLOCKED` (chưa có môi trường Node.js/PostgreSQL/LiveKit thật để chạy runtime).

## Phần A — Kiểm định tĩnh & hợp đồng API đã chạy thực tế (Trước & Sau khi giải nén ZIP)
- Cấu trúc tệp bản Railway (`server/`, `frontend/`, `railway.json`, `nixpacks.toml`): **PASS**
- Cú pháp toàn bộ tệp JSON / Webmanifest: **PASS**
- PostgreSQL Schema `0001_init_postgres.sql` (đủ 14 bảng bắt buộc + `system_settings`): **PASS**
- Biểu đồ import nội bộ Server JS & Frontend JS: **PASS (0 lỗi)**
- Đối khớp hợp đồng 42 endpoint REST + WebSocket (`/ws/presence`, `/ws/conversations/:id`) giữa `frontend/` và `server/`: **PASS**
- Quét bảo mật (0 API key thật, 0 ElevenLabs, 0 camera/video/chatbot, 0 `node_modules`): **PASS**
- Đóng gói & giải nén kiểm thử `AI_CONNECT_V1_RAILWAY.zip`: **PASS**

## Phần B — Kiểm thử Runtime trên Railway / Local (Trạng thái hiện tại: `BLOCKED`)
- Toàn bộ 17 kịch bản tích hợp trong `tests/integration/api-scenarios.test.mjs`, `npm run test:unit`, `npm run build` và cuộc gọi thoại LiveKit 2 tài khoản thật đang ở trạng thái **`BLOCKED`** do môi trường tạo tệp ZIP không có Node.js 20, PostgreSQL đang chạy, khóa LiveKit và micro vật lý.
- Sau khi triển khai trên Railway (hoặc máy cài Node.js 20 + PostgreSQL), chạy:
  ```bash
  npm install && npm run build && npm run test:unit
  ```
  và kiểm tra `/api/health` để xác nhận toàn bộ các hạng mục chuyển sang `PASS`.
