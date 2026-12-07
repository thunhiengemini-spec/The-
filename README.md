# AI CONNECT V1 — PHIÊN BẢN RAILWAY (NODE.JS + POSTGRESQL)

Ứng dụng liên lạc thời gian thực giữa **người thật với người thật** (nhắn tin trực tiếp, gửi ảnh/tệp/tin nhắn thoại, gọi thoại WebRTC hai chiều bằng LiveKit Cloud, chỉnh giọng AI Voice miễn phí $0 kèm **Phòng Thử Giọng** dành cho Quản trị viên & Người điều hành, và **Trang quản trị Admin 12 chức năng**).

Phiên bản này được đóng gói gộp thành **1 dịch vụ duy nhất** cho **Railway** (tự build giao diện `frontend/dist`, tự chạy migration 15 bảng PostgreSQL khi khởi động, phục vụ cả API + WebSocket + giao diện trên cùng 1 đường link).

## Phạm vi & Nguyên tắc bất biến
- **Có:** Đăng ký/đăng nhập PBKDF2-SHA256, hồ sơ cá nhân, tìm kiếm & kết bạn, nhắn tin realtime (đã gửi/đã nhận/đã đọc, đang nhập, trạng thái trực tuyến), gửi ảnh/tệp/tin nhắn thoại (có nghe trước khi gửi), gọi thoại WebRTC audio-only (LiveKit Cloud), AI Voice DSP 4 tầng ($0, độ trễ < 35ms) + Phòng Thử Giọng, và Trang Quản Trị Admin 12 chức năng kèm nhật ký `admin_logs`.
- **Tuyệt đối không có:** Gọi video, camera, livestream, chatbot AI, nhân vật AI, mạng xã hội.
- **Phân quyền AI Voice:** Chỉ **Admin (`admin`)**, **Người điều hành (`moderator`)** và tài khoản được Admin cấp quyền riêng mới dùng được Phòng Thử Giọng và AI Voice. Máy chủ kiểm tra ở mọi API (`403 Forbidden` cho tài khoản thường).

## Triển khai miễn phí trên Railway (làm được trực tiếp trên điện thoại)
Xem hướng dẫn chi tiết từng bước tại `docs/DEPLOY_RAILWAY.md`.

Tóm tắt 5 bước nhanh:
1. Giải nén ZIP và đưa thư mục `ai-connect-v1-railway/` lên một kho **GitHub Private**.
2. Vào `https://railway.com` (gói Free $0, không cần thẻ ngân hàng) → **New Project** → **Deploy from GitHub repo**.
3. Trong cùng dự án Railway, bấm **+ Create → Database → Add PostgreSQL**.
4. Bấm vào dịch vụ AI Connect → tab **Volumes** → gắn mount path `/data`.
5. Vào tab **Variables** → dán:
   ```dotenv
   NODE_ENV=production
   DATABASE_URL=${{Postgres.DATABASE_URL}}
   UPLOAD_DIR=/data/uploads
   SESSION_SECRET=<chuoi-ngau-nhien-64-ky-tu>
   AUTO_MIGRATE=true
   SEED_DEV_ACCOUNTS=true
   ```
   Sau đó vào **Settings → Networking → Generate Domain** để lấy link mở trên iPhone/Android.

## Tài khoản mẫu (khi bật `SEED_DEV_ACCOUNTS=true`)
- **Admin (có AI Voice + Phòng Thử Giọng + Trang Quản Trị):** `admin` / `AdminDev!2026`
- **Người điều hành (có AI Voice + Phòng Thử Giọng):** `dieuhanh` / `ModDev!2026`
- **Người dùng thường (KHÔNG có AI Voice):** `minh_nguyen` / `User1Dev!2026` và `lan_tran` / `User2Dev!2026`

*(Hãy đổi mật khẩu ngay sau lần đăng nhập đầu tiên và chuyển `SEED_DEV_ACCOUNTS=false`.)*
