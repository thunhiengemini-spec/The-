# Biên bản Kiểm thử Thực nghiệm Google Gemini Live (Tiếng Việt)

- Ngày kiểm thử: ____/____/2026
- Người thực hiện: ________________
- Mô hình kiểm thử: `gemini-2.5-flash-native-audio-preview-09-2025`
- Giọng nữ chọn: `Aoede` / `Kore` / `Leda` / `Zephyr`

| Câu tiếng Việt thử nghiệm | Đầu ra ghi nhận | Giữ nguyên văn? | Độ trễ (ms) | Hiện tượng méo/mất/trùng tiếng |
|---|---|---|---|---|
| "Alo, chiều nay 5 giờ gặp nhau ở quán cà phê nhé." | | | | |
| "Bạn gửi giúp mình tệp báo cáo qua tin nhắn." | | | | |
| "Mạng hơi yếu, bạn nghe rõ giọng mình không?" | | | | |

## Kết luận đánh giá
- Độ trễ trung bình đo được: ______ ms
- Đạt chuẩn thoại hai chiều (< 400ms): [ ] Có / [ ] Không
- Ghi chú: Nếu độ trễ vượt ngưỡng thoại trực tiếp, giữ `LocalDspVoiceAdapter` ($0, < 35ms) làm bộ xử lý chính trong AI Connect V1.
