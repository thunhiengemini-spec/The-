/**
 * Adapter thử nghiệm kết nối proxy Google Gemini Live API (xem module google_voice_conversion_test/).
 * Ghi chú kỹ thuật (Giai đoạn 1): Gemini Live là mô hình hội thoại theo lượt (turn-based),
 * không phải Voice Conversion tầng âm học nguyên bản; chỉ dùng khi người dùng muốn thử nghiệm.
 */
export class GoogleGeminiLiveAdapter {
  constructor(proxyWsUrl, voiceName = 'Aoede') {
    this.id = 'google-gemini-live';
    this.proxyWsUrl = proxyWsUrl;
    this.voiceName = voiceName;
  }

  async attachStream() {
    throw new Error(
      'GoogleGeminiLiveAdapter đang ở chế độ thử nghiệm độc lập. Hãy chạy module google_voice_conversion_test để đo độ trễ tiếng Việt trước khi kích hoạt cho cuộc gọi.'
    );
  }

  async destroy() {}
}
