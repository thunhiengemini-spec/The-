# Cấu hình API & Chi phí — AI Connect V1 (Railway Edition)

| Dịch vụ | Biến môi trường | Chi phí | Ghi chú |
|---|---|---|---|
| **Railway (Node.js + PostgreSQL + Volume)** | `PORT`, `DATABASE_URL`, `UPLOAD_DIR` | **$0/tháng** (Gói Free tặng $5 tài nguyên/tháng, không cần thẻ) | Tự ngủ khi không có người dùng, tự bật lại khi truy cập. |
| **LiveKit Cloud (Gọi thoại 2 chiều)** | `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | **$0/tháng** (Gói Build miễn phí) | Khóa JWT chỉ cho phép nguồn `microphone` (audio-only). |
| **AI Voice + Phòng Thử Giọng (`local-dsp`)** | `DEFAULT_AI_VOICE_ADAPTER=local-dsp` | **$0 vĩnh viễn** | Xử lý trực tiếp trên thiết bị người gọi (độ trễ < 35ms), không cần GPU hay API key. |
| **Google Gemini Live (Tùy chọn kiểm thử)** | `GEMINI_API_KEY` (chỉ dùng trong `google_voice_conversion_test/`) | Có giới hạn Free tier | Không bao giờ đưa vào mã frontend. |
