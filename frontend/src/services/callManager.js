import { Room, RoomEvent, Track, LocalAudioTrack } from 'livekit-client';
import { api } from './api.js';
import { createAuthorizedAiVoiceAdapter } from '../ai-voice/provider.js';

/**
 * Quản lý cuộc gọi thoại 2 chiều thực tế qua LiveKit WebRTC (CHỈ ÂM THANH).
 * - Tuyệt đối không yêu cầu camera hay tạo video track.
 * - Khi bật AI Voice: chỉ publish track âm thanh đã qua LocalDspVoiceAdapter,
 *   unpublish hoàn toàn track micro gốc để người nhận KHÔNG BAO GIỜ nghe lẫn 2 giọng.
 */
export class CallManager {
  constructor() {
    this.room = null;
    this.activeCall = null; // { id, peer, direction, status, startedAt, connectedAt, muted, aiVoiceEnabled }
    this.rawMicStream = null;
    this.publishedAudioTrack = null;
    this.aiVoiceAdapter = null;
    this.aiVoiceEngine = localStorage.getItem('aiVoiceEngine') === 'local' ? 'local' : 'gemini';
    this.remoteAudioEls = [];
    this.listeners = new Set();
    this.currentUser = null;
  }

  setCurrentUser(user) {
    this.currentUser = user;
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  notify() {
    for (const fn of this.listeners) fn(this.activeCall ? { ...this.activeCall } : null);
  }

  async startOutgoingCall(peer, conversationId = '', useAiVoice = false) {
    if (this.activeCall) throw new Error('Bạn đang ở trong một cuộc gọi khác.');

    const res = await api.startCall({
      calleeId: peer.id,
      conversationId,
      useAiVoice: Boolean(useAiVoice && this.currentUser?.canUseAiVoice),
    });

    this.activeCall = {
      id: res.call.id,
      roomName: res.livekit.roomName,
      peer,
      direction: 'outgoing',
      status: 'ringing',
      muted: false,
      aiVoiceEnabled: Boolean(res.call.aiVoiceEnabled),
      connectedAt: null,
      reconnecting: false,
    };
    this.notify();

    await this.connectToLiveKit(res.livekit.url, res.livekit.token, this.activeCall.aiVoiceEnabled);
  }

  handleIncomingCallSignal(callPayload) {
    if (this.activeCall) return;
    this.activeCall = {
      id: callPayload.id,
      roomName: callPayload.roomName,
      peer: callPayload.caller,
      direction: 'incoming',
      status: 'incoming',
      muted: false,
      aiVoiceEnabled: false,
      connectedAt: null,
      reconnecting: false,
    };
    this.notify();
  }

  async acceptIncomingCall() {
    if (!this.activeCall || this.activeCall.status !== 'incoming') return;
    this.activeCall.status = 'connecting';
    this.notify();

    const res = await api.answerCall(this.activeCall.id);
    this.activeCall.status = 'active';
    this.activeCall.connectedAt = Date.now();
    this.notify();

    await this.connectToLiveKit(res.livekit.url, res.livekit.token, false);
  }

  async rejectIncomingCall() {
    if (!this.activeCall) return;
    const callId = this.activeCall.id;
    await api.rejectCall(callId).catch(() => {});
    await this.cleanup();
  }

  async endCall() {
    if (!this.activeCall) return;
    const callId = this.activeCall.id;
    await api.endCall(callId).catch(() => {});
    await this.cleanup();
  }

  handleRemoteSignal(event) {
    if (!this.activeCall || event.callId !== this.activeCall.id) return;
    if (event.type === 'call_answered') {
      this.activeCall.status = 'active';
      this.activeCall.connectedAt = Date.now();
      this.notify();
    } else if (event.type === 'call_rejected' || event.type === 'call_ended') {
      this.cleanup();
    }
  }

  async connectToLiveKit(url, token, enableAiVoice) {
    // 1. Xin quyền truy cập micro (tuyệt đối video: false)
    this.rawMicStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    });

    // 2. Tạo phòng LiveKit hỗ trợ tự động reconnect khi mạng yếu
    this.room = new Room({
      adaptiveStream: false,
      dynacast: false,
      audioCaptureDefaults: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });

    this.room.on(RoomEvent.TrackSubscribed, (track) => {
      if (track.kind === Track.Kind.Audio) {
        const el = track.attach();
        el.autoplay = true;
        document.body.appendChild(el);
        this.remoteAudioEls.push(el);
      }
    });

    this.room.on(RoomEvent.TrackUnsubscribed, (track) => {
      track.detach().forEach((el) => el.remove());
    });

    this.room.on(RoomEvent.Reconnecting, () => {
      if (this.activeCall) {
        this.activeCall.reconnecting = true;
        this.notify();
      }
    });

    this.room.on(RoomEvent.Reconnected, () => {
      if (this.activeCall) {
        this.activeCall.reconnecting = false;
        this.notify();
      }
    });

    this.room.on(RoomEvent.Disconnected, async () => {
      // Nếu cuộc gọi vẫn đang active mà bị rớt kết nối, tự xin lại token từ backend 1 lần
      if (this.activeCall && this.activeCall.status === 'active') {
        try {
          const refreshed = await api.refreshCallToken(this.activeCall.id);
          await this.room.connect(refreshed.livekit.url, refreshed.livekit.token);
          return;
        } catch {
          await this.cleanup();
        }
      }
    });

    await this.room.connect(url, token);
    await this.publishCurrentAudioTrack(enableAiVoice);
  }

  async publishCurrentAudioTrack(useAiVoice) {
    if (!this.room || !this.rawMicStream) return;

    // Gỡ hoàn toàn track cũ để tuyệt đối không gửi song song giọng gốc + giọng chuyển đổi
    if (this.publishedAudioTrack) {
      try {
        await this.room.localParticipant.unpublishTrack(this.publishedAudioTrack, false);
      } catch {}
      this.publishedAudioTrack = null;
    }

    if (this.aiVoiceAdapter) {
      await this.aiVoiceAdapter.destroy();
      this.aiVoiceAdapter = null;
    }

    let trackToSend;
    if (useAiVoice && this.currentUser?.canUseAiVoice) {
      this.aiVoiceAdapter = await createAuthorizedAiVoiceAdapter(this.currentUser, 'call', this.activeCall?.id, this.aiVoiceEngine);
      const processedStream = await this.aiVoiceAdapter.attachStream(this.rawMicStream);
      trackToSend = processedStream.getAudioTracks()[0];
    } else {
      trackToSend = this.rawMicStream.getAudioTracks()[0];
    }

    if (this.activeCall?.muted) {
      trackToSend.enabled = false;
    }

    this.publishedAudioTrack = new LocalAudioTrack(trackToSend, undefined, false);
    await this.room.localParticipant.publishTrack(this.publishedAudioTrack, {
      source: Track.Source.Microphone,
    });
  }

  async toggleMute() {
    if (!this.activeCall) return;
    this.activeCall.muted = !this.activeCall.muted;
    if (this.publishedAudioTrack?.mediaStreamTrack) {
      this.publishedAudioTrack.mediaStreamTrack.enabled = !this.activeCall.muted;
    }
    this.notify();
  }

  async toggleAiVoiceEngine() {
    this.aiVoiceEngine = this.aiVoiceEngine === 'gemini' ? 'local' : 'gemini';
    localStorage.setItem('aiVoiceEngine', this.aiVoiceEngine);
    if (this.activeCall?.aiVoiceEnabled) {
      try {
        await this.publishCurrentAudioTrack(true);
      } catch (err) {
        // Gemini lỗi thì quay về giọng chỉnh nhanh để cuộc gọi không bị câm
        this.aiVoiceEngine = 'local';
        localStorage.setItem('aiVoiceEngine', 'local');
        await this.publishCurrentAudioTrack(true);
        this.notify();
        throw err;
      }
    }
    this.notify();
  }

  async toggleAiVoice() {
    if (!this.activeCall) return;
    if (!this.currentUser?.canUseAiVoice) {
      throw new Error('Chỉ Quản trị viên, Người điều hành hoặc tài khoản được cấp quyền mới được bật AI Voice.');
    }
    const nextState = !this.activeCall.aiVoiceEnabled;
    // Bắt buộc xác thực lại quyền phía backend trước khi bật/tắt
    await api.authorizeAiVoiceSession({ mode: 'call', callId: this.activeCall.id, enabled: nextState });
    try {
      await this.publishCurrentAudioTrack(nextState);
    } catch (err) {
      if (nextState && this.aiVoiceEngine === 'gemini') {
        // Gemini lỗi: quay về giọng chỉnh nhanh để cuộc gọi không bị câm
        this.aiVoiceEngine = 'local';
        localStorage.setItem('aiVoiceEngine', 'local');
        await this.publishCurrentAudioTrack(true);
        this.activeCall.aiVoiceEnabled = true;
        this.notify();
        throw new Error(`Gemini lỗi (${err.message}). Đã chuyển sang giọng nhanh.`);
      }
      throw err;
    }
    this.activeCall.aiVoiceEnabled = nextState;
    this.notify();
  }

  async cleanup() {
    if (this.aiVoiceAdapter) {
      await this.aiVoiceAdapter.destroy();
      this.aiVoiceAdapter = null;
    }
    if (this.room) {
      try { await this.room.disconnect(); } catch {}
      this.room = null;
    }
    if (this.rawMicStream) {
      this.rawMicStream.getTracks().forEach((t) => t.stop());
      this.rawMicStream = null;
    }
    this.publishedAudioTrack = null;
    this.remoteAudioEls.forEach((el) => el.remove());
    this.remoteAudioEls = [];
    this.activeCall = null;
    this.notify();
  }
}

export const callManager = new CallManager();
