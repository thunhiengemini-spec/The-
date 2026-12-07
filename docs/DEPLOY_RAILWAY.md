# Hướng dẫn triển khai AI Connect V1 miễn phí trên Railway (iPhone / Android / Máy tính)

## Bước 1: Đưa mã nguồn lên GitHub
1. Giải nén tệp `AI_CONNECT_V1_RAILWAY.zip` để lấy thư mục `ai-connect-v1-railway`.
2. Tạo 1 kho lưu trữ mới dạng **Private** trên `https://github.com` (ví dụ tên `ai-connect-railway`) và đưa toàn bộ nội dung bên trong thư mục `ai-connect-v1-railway` lên kho đó (`package.json`, `railway.json`, `nixpacks.toml`, `server/`, `frontend/` nằm ngay ở thư mục gốc của kho).

## Bước 2: Kết nối GitHub với Railway (Gói Free $0, không cần thẻ)
1. Truy cập `https://railway.com`, đăng nhập bằng tài khoản GitHub.
2. Chọn **New Project** → **Deploy from GitHub repo** → chọn kho `ai-connect-railway`.
3. Railway sẽ tự đọc `railway.json` và `nixpacks.toml` để cài Node.js 20, chạy `npm install`, `npm run build` và `npm start`.

## Bước 3: Thêm Cơ sở dữ liệu PostgreSQL
1. Ở màn hình dự án Railway, bấm **+ Create** → **Database** → **Add PostgreSQL**.
2. Đợi 15–20 giây để khối `Postgres` chuyển sang trạng thái **Online**.

## Bước 4: Gắn ổ đĩa Volume lưu ảnh, tệp và tin nhắn thoại
1. Bấm vào khối dịch vụ **ai-connect-railway** → chọn tab **Volumes** (hoặc bấm **+ Create → Volume** rồi nối vào dịch vụ).
2. Đặt **Mount Path** là `/data`.
3. Mục đích: giữ ảnh đại diện, ảnh chat, tệp đính kèm và tin nhắn thoại không bị mất khi Railway khởi động lại ứng dụng.

## Bước 5: Cấu hình Biến môi trường (Tab Variables)
Bấm vào dịch vụ **ai-connect-railway** → chọn tab **Variables** → bấm **Raw Editor** và dán:

```dotenv
NODE_ENV=production
DATABASE_URL=${{Postgres.DATABASE_URL}}
UPLOAD_DIR=/data/uploads
SESSION_SECRET=thay-bang-chuoi-ngau-nhien-toi-thieu-64-ky-tu-bi-mat
AUTO_MIGRATE=true
SEED_DEV_ACCOUNTS=true
DEFAULT_AI_VOICE_ADAPTER=local-dsp
LIVEKIT_URL=
LIVEKIT_API_KEY=
LIVEKIT_API_SECRET=
```

Bấm **Update Variables** → Railway tự triển khai lại, tự tạo đủ **15 bảng PostgreSQL** và nạp sẵn 4 tài khoản mẫu.

## Bước 6: Lấy đường link và ghim ra màn hình chính điện thoại
1. Vào tab **Settings** của dịch vụ `ai-connect-railway` → mục **Networking** → bấm **Generate Domain**.
2. Mở đường link `https://...up.railway.app` vừa tạo trên Safari (iPhone) hoặc Chrome (Android).
3. Kiểm tra `https://...up.railway.app/api/health` thấy `"status":"ok"` và `"database":"connected"`.
4. Đăng nhập bằng `admin` / `AdminDev!2026` hoặc `dieuhanh` / `ModDev!2026` để kiểm tra đủ 4 tab, **Phòng Thử Giọng** và **Trang Quản Trị Admin**.
5. Vào mục **Cá nhân → Đổi mật khẩu** để đổi mật khẩu mạnh, sau đó đổi `SEED_DEV_ACCOUNTS=false` trong Railway Variables.

## Bước 7 (Khi muốn bật gọi thoại 2 chiều): Điền khóa LiveKit Cloud miễn phí
1. Đăng ký tài khoản miễn phí tại `https://cloud.livekit.io` (Gói Build miễn phí, không cần thẻ).
2. Tạo 1 Project mới → vào mục **Settings → Keys** để lấy `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`.
3. Dán 3 giá trị đó vào tab **Variables** trên Railway và bấm lưu.
