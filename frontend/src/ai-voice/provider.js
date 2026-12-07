/**
 * Cổng nạp động (Dynamic Loader) AI Voice — chỉ nạp mã xử lý giọng và Voice Studio
 * khi máy chủ xác nhận tài khoản là Quản trị viên, Người điều hành hoặc được cấp quyền.
 */
import { api } from '../services/api.js';

export async function createAuthorizedAiVoiceAdapter(user, mode = 'call', callId = null, engine = 'local') {
  if (!user || !user.canUseAiVoice) {
    throw new Error('Tài khoản của bạn không có quyền sử dụng tính năng AI Voice.');
  }
  const session = await api.authorizeAiVoiceSession({
    mode,
    callId,
    enabled: true,
    adapter: engine === 'gemini' ? 'google-gemini-live' : 'local-dsp',
  });
  if (!session.authorized) {
    throw new Error('Máy chủ từ chối kích hoạt phiên AI Voice.');
  }

  if (engine === 'gemini') {
    const { GeminiRelayAdapter } = await import('./gemini-relay-adapter.js');
    return new GeminiRelayAdapter();
  }

  const { LocalDspVoiceAdapter } = await import('./local-dsp-adapter.js');
  return new LocalDspVoiceAdapter(session.voiceConfig);
}

export async function openAuthorizedVoiceStudio(user, onSaved) {
  if (!user || !user.canUseAiVoice) {
    throw new Error('Phòng Thử Giọng chỉ dành cho tài khoản Quản trị viên hoặc Người điều hành.');
  }
  // Xác minh lại trực tiếp trên backend (không dựa vào trạng thái client)
  const configData = await api.getAiVoiceConfig();
  const { renderVoiceStudioModal } = await import('./voiceStudio.js');
  renderVoiceStudioModal({
    initialPreset: configData.voicePreset,
    initialConfig: configData.voiceConfig,
    onSaved,
  });
}
