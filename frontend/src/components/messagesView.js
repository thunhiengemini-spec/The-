import { api, getMediaUrl } from '../services/api.js';
import { realtime } from '../services/realtime.js';
import { callManager } from '../services/callManager.js';
import { createAuthorizedAiVoiceAdapter } from '../ai-voice/provider.js';
import { escapeHtml, formatDuration, formatTimeShort, initials, showToast } from '../utils/ui.js';

export function renderMessagesView(container, state, callbacks) {
  let conversations = [];
  let onlineMap = {};
  let activeConv = state.activeConversation || null;
  let messages = [];
  let peerTyping = false;
  let typingTimeout = null;

  // Trạng thái ghi âm tin nhắn thoại (có nghe thử trước khi gửi & tùy chọn AI Voice riêng)
  let recording = false;
  let recordAiMode = false;
  let recorder = null;
  let recordStream = null;
  let recordAdapter = null;
  let recordChunks = [];
  let recordStartedAt = 0;
  let pendingVoice = null; // { blob, url, durationMs, mimeType, aiVoiceApplied }

  async function loadConversations() {
    try {
      const res = await api.getConversations();
      conversations = res.conversations || [];
      if (conversations.length) {
        const peerIds = conversations.map((c) => c.peer_id);
        const pres = await api.checkPresence(peerIds).catch(() => ({ onlineMap: {} }));
        onlineMap = pres.onlineMap || {};
      }
      if (state.openConversationId) {
        const target = conversations.find((c) => c.id === state.openConversationId);
        if (target) {
          activeConv = target;
          state.activeConversation = target;
          state.openConversationId = null;
          await loadMessages(target.id);
        }
      }
      draw();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function loadMessages(convId) {
    try {
      const res = await api.getMessages(convId);
      messages = res.messages || [];
      realtime.joinConversation(convId);
      await api.markConversationRead(convId).catch(() => {});
      draw();
      scrollToBottom();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  function scrollToBottom() {
    const box = container.querySelector('#chat-messages-box');
    if (box) box.scrollTop = box.scrollHeight;
  }

  function renderDeliveryLabel(status) {
    if (status === 'read') return 'Đã đọc';
    if (status === 'delivered') return 'Đã nhận';
    return 'Đã gửi';
  }

  function draw() {
    const canUseAiVoice = Boolean(state.user?.canUseAiVoice);

    container.innerHTML = `
      <div class="messages-layout ${activeConv ? 'chat-open' : ''}">
        <div class="conv-list-pane">
          ${
            conversations.length === 0
              ? `<div class="chat-empty">Chưa có cuộc trò chuyện nào.<br/>Hãy vào tab <strong>Danh bạ</strong> để tìm bạn và nhắn tin.</div>`
              : conversations
                  .map((c) => {
                    const isOnline = Boolean(onlineMap[c.peer_id]);
                    const isActive = activeConv?.id === c.id;
                    return `
                      <div class="conv-item ${isActive ? 'active' : ''}" data-conv-id="${escapeHtml(c.id)}">
                        <div class="avatar">
                          ${
                            c.peer_avatar_key
                              ? `<img src="${escapeHtml(getMediaUrl(c.peer_avatar_key))}" alt="" />`
                              : escapeHtml(initials(c.peer_display_name))
                          }
                          ${isOnline ? '<span class="online-dot" title="Đang trực tuyến"></span>' : ''}
                        </div>
                        <div class="conv-meta">
                          <div class="conv-top">
                            <span class="conv-name">${escapeHtml(c.peer_display_name)}</span>
                            <span class="conv-time">${escapeHtml(formatTimeShort(c.last_message_at))}</span>
                          </div>
                          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                            <span class="conv-preview">${escapeHtml(c.last_message_preview || 'Bắt đầu cuộc trò chuyện')}</span>
                            ${c.unread_count > 0 ? `<span class="unread-pill">${c.unread_count}</span>` : ''}
                          </div>
                        </div>
                      </div>
                    `;
                  })
                  .join('')
          }
        </div>

        <div class="chat-pane">
          ${
            !activeConv
              ? `<div class="chat-empty"><h3>AI Connect</h3><p>Chọn một cuộc hội thoại để nhắn tin, gửi tệp, tin nhắn thoại hoặc gọi thoại trực tiếp.</p></div>`
              : `
                <div class="chat-header">
                  <div class="chat-peer">
                    <button class="icon-btn" id="btn-back-list" title="Quay lại">←</button>
                    <div class="avatar" style="width:40px;height:40px;">
                      ${
                        activeConv.peer_avatar_key
                          ? `<img src="${escapeHtml(getMediaUrl(activeConv.peer_avatar_key))}" alt="" />`
                          : escapeHtml(initials(activeConv.peer_display_name))
                      }
                      ${onlineMap[activeConv.peer_id] ? '<span class="online-dot"></span>' : ''}
                    </div>
                    <div>
                      <div class="chat-peer-name">${escapeHtml(activeConv.peer_display_name)}</div>
                      <div class="chat-peer-status">${onlineMap[activeConv.peer_id] ? 'Đang trực tuyến' : 'Ngoại tuyến'}</div>
                    </div>
                  </div>
                  <div>
                    <button class="btn btn-primary btn-sm" id="btn-call-peer" title="Gọi thoại">📞 Gọi thoại</button>
                  </div>
                </div>

                <div class="chat-messages" id="chat-messages-box">
                  ${messages
                    .map((m) => {
                      const mine = m.sender_id === state.user.id;
                      let bodyHtml = '';
                      if (m.message_type === 'image' && m.attachment_key) {
                        bodyHtml = `<img class="msg-image" src="${escapeHtml(getMediaUrl(m.attachment_key))}" alt="Hình ảnh" />`;
                        if (m.content) bodyHtml += `<div>${escapeHtml(m.content)}</div>`;
                      } else if (m.message_type === 'file' && m.attachment_key) {
                        const kb = Math.max(1, Math.round((m.attachment_size || 0) / 1024));
                        bodyHtml = `<a class="msg-file-link" href="${escapeHtml(getMediaUrl(m.attachment_key))}" target="_blank" rel="noopener">📎 ${escapeHtml(m.file_name || 'Tệp đính kèm')} (${kb} KB)</a>`;
                      } else if (m.message_type === 'voice' && m.voice_key) {
                        bodyHtml = `
                          <div class="voice-player">
                            <audio controls preload="none" src="${escapeHtml(getMediaUrl(m.voice_key))}"></audio>
                            <span style="font-size:11px;color:#4b5563;">Tin nhắn thoại • ${formatDuration((m.duration_ms || 0) / 1000)}${m.ai_voice_applied ? ' • AI Voice' : ''}</span>
                          </div>
                        `;
                      } else {
                        bodyHtml = escapeHtml(m.content);
                      }

                      return `
                        <div class="msg-row ${mine ? 'mine' : 'theirs'}">
                          <div class="msg-bubble">${bodyHtml}</div>
                          <div class="msg-meta">
                            <span>${escapeHtml(formatTimeShort(m.created_at))}</span>
                            ${mine ? `<span>• ${renderDeliveryLabel(m.delivery_status)}</span>` : ''}
                          </div>
                        </div>
                      `;
                    })
                    .join('')}
                </div>

                <div class="typing-bar">${peerTyping ? `${escapeHtml(activeConv.peer_display_name)} đang nhập...` : ''}</div>

                ${
                  pendingVoice
                    ? `
                    <div class="voice-preview-bar">
                      <div style="font-size:13px;font-weight:600;">Nghe thử tin nhắn thoại trước khi gửi (${formatDuration(pendingVoice.durationMs / 1000)})${pendingVoice.aiVoiceApplied ? ' — Đã áp dụng AI Voice' : ' — Giọng gốc'}</div>
                      <audio controls src="${escapeHtml(pendingVoice.url)}" style="width:100%;height:34px;"></audio>
                      <div style="display:flex;gap:8px;justify-content:flex-end;">
                        <button class="btn btn-secondary btn-sm" id="btn-voice-discard">Hủy bỏ</button>
                        <button class="btn btn-primary btn-sm" id="btn-voice-send">Gửi tin nhắn thoại</button>
                      </div>
                    </div>
                  `
                    : ''
                }

                <div class="chat-composer">
                  <input type="file" id="inp-image" accept="image/*" style="display:none;" />
                  <input type="file" id="inp-file" style="display:none;" />
                  <button class="icon-btn" id="btn-pick-image" title="Gửi hình ảnh">🖼</button>
                  <button class="icon-btn" id="btn-pick-file" title="Gửi tệp">📎</button>
                  <button class="icon-btn" id="btn-record-voice" title="${recording ? 'Dừng ghi âm' : 'Ghi âm giọng gốc'}" style="${recording && !recordAiMode ? 'background:#ef4444;color:#fff;' : ''}">🎙</button>
                  ${
                    canUseAiVoice
                      ? `<button class="icon-btn" id="btn-record-ai-voice" title="${recording && recordAiMode ? 'Dừng ghi âm AI Voice' : 'Ghi âm tin nhắn thoại AI Voice'}" style="${recording && recordAiMode ? 'background:#ef4444;color:#fff;' : 'background:#e8f1ff;color:#0068ff;'}">✨</button>`
                      : ''
                  }
                  <input type="text" id="inp-message" placeholder="${recording ? 'Đang ghi âm tin nhắn thoại...' : 'Nhập tin nhắn...'}" ${recording ? 'disabled' : ''} />
                  <button class="btn btn-primary btn-sm" id="btn-send-text" ${recording ? 'disabled' : ''}>Gửi</button>
                </div>
              `
          }
        </div>
      </div>
    `;

    bindEvents();
  }

  function bindEvents() {
    container.querySelectorAll('.conv-item').forEach((el) => {
      el.addEventListener('click', () => {
        const conv = conversations.find((c) => c.id === el.dataset.convId);
        if (!conv) return;
        activeConv = conv;
        state.activeConversation = conv;
        conv.unread_count = 0;
        loadMessages(conv.id);
      });
    });

    const backBtn = container.querySelector('#btn-back-list');
    if (backBtn) {
      backBtn.addEventListener('click', () => {
        activeConv = null;
        state.activeConversation = null;
        realtime.leaveConversation();
        draw();
      });
    }

    const callBtn = container.querySelector('#btn-call-peer');
    if (callBtn && activeConv) {
      callBtn.addEventListener('click', async () => {
        try {
          await callManager.startOutgoingCall(
            { id: activeConv.peer_id, displayName: activeConv.peer_display_name, avatarKey: activeConv.peer_avatar_key },
            activeConv.id,
            false
          );
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    }

    const msgInput = container.querySelector('#inp-message');
    const sendBtn = container.querySelector('#btn-send-text');
    const sendText = async () => {
      if (!activeConv || !msgInput) return;
      const text = msgInput.value.trim();
      if (!text) return;
      msgInput.value = '';
      realtime.sendTyping(false);
      try {
        const res = await api.sendMessage(activeConv.id, { messageType: 'text', content: text });
        if (!messages.some((m) => m.id === res.message.id)) {
          messages.push(res.message);
          activeConv.last_message_preview = text;
          activeConv.last_message_at = res.message.created_at;
          draw();
          scrollToBottom();
        }
      } catch (err) {
        showToast(err.message, 'error');
      }
    };

    if (sendBtn) sendBtn.addEventListener('click', sendText);
    if (msgInput) {
      msgInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') sendText();
      });
      msgInput.addEventListener('input', () => {
        realtime.sendTyping(true);
        clearTimeout(typingTimeout);
        typingTimeout = setTimeout(() => realtime.sendTyping(false), 1800);
      });
    }

    // Upload Image & File
    const pickImage = container.querySelector('#btn-pick-image');
    const inpImage = container.querySelector('#inp-image');
    if (pickImage && inpImage) {
      pickImage.addEventListener('click', () => inpImage.click());
      inpImage.addEventListener('change', async () => {
        const file = inpImage.files?.[0];
        if (!file || !activeConv) return;
        try {
          const uploaded = await api.uploadFile('image', file, activeConv.id);
          const res = await api.sendMessage(activeConv.id, { messageType: 'image', attachment: uploaded });
          if (!messages.some((m) => m.id === res.message.id)) messages.push(res.message);
          draw();
          scrollToBottom();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    }

    const pickFile = container.querySelector('#btn-pick-file');
    const inpFile = container.querySelector('#inp-file');
    if (pickFile && inpFile) {
      pickFile.addEventListener('click', () => inpFile.click());
      inpFile.addEventListener('change', async () => {
        const file = inpFile.files?.[0];
        if (!file || !activeConv) return;
        try {
          const uploaded = await api.uploadFile('file', file, activeConv.id);
          const res = await api.sendMessage(activeConv.id, { messageType: 'file', attachment: uploaded });
          if (!messages.some((m) => m.id === res.message.id)) messages.push(res.message);
          draw();
          scrollToBottom();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    }

    // Voice Recording (Original + Optional AI Voice for entitled accounts)
    const startOrStopVoice = async (useAi) => {
      if (recording) {
        if (recorder && recorder.state === 'recording') recorder.stop();
        return;
      }
      try {
        recordAiMode = Boolean(useAi && state.user?.canUseAiVoice);
        recordStream = await navigator.mediaDevices.getUserMedia({
          audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
          video: false,
        });

        let streamToRecord = recordStream;
        if (recordAiMode) {
          recordAdapter = await createAuthorizedAiVoiceAdapter(state.user, 'voice_message');
          streamToRecord = await recordAdapter.attachStream(recordStream);
        }

        const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
        recordChunks = [];
        recorder = new MediaRecorder(streamToRecord, { mimeType: mime });
        recorder.ondataavailable = (ev) => { if (ev.data.size > 0) recordChunks.push(ev.data); };
        recorder.onstop = async () => {
          const durationMs = Math.max(600, Date.now() - recordStartedAt);
          const blob = new Blob(recordChunks, { type: mime });
          if (pendingVoice?.url) URL.revokeObjectURL(pendingVoice.url);
          pendingVoice = {
            blob,
            url: URL.createObjectURL(blob),
            durationMs,
            mimeType: 'audio/webm',
            aiVoiceApplied: recordAiMode,
          };
          recording = false;
          if (recordAdapter) {
            await recordAdapter.destroy();
            recordAdapter = null;
          }
          if (recordStream) {
            recordStream.getTracks().forEach((t) => t.stop());
            recordStream = null;
          }
          draw();
        };

        recordStartedAt = Date.now();
        recording = true;
        recorder.start();
        draw();
      } catch (err) {
        recording = false;
        showToast(`Không thể ghi âm: ${err.message}`, 'error');
      }
    };

    const btnVoice = container.querySelector('#btn-record-voice');
    if (btnVoice) btnVoice.addEventListener('click', () => startOrStopVoice(false));

    const btnAiVoice = container.querySelector('#btn-record-ai-voice');
    if (btnAiVoice) btnAiVoice.addEventListener('click', () => startOrStopVoice(true));

    const btnDiscard = container.querySelector('#btn-voice-discard');
    if (btnDiscard) {
      btnDiscard.addEventListener('click', () => {
        if (pendingVoice?.url) URL.revokeObjectURL(pendingVoice.url);
        pendingVoice = null;
        draw();
      });
    }

    const btnSendVoice = container.querySelector('#btn-voice-send');
    if (btnSendVoice) {
      btnSendVoice.addEventListener('click', async () => {
        if (!pendingVoice || !activeConv) return;
        btnSendVoice.disabled = true;
        try {
          const file = new File([pendingVoice.blob], `voice_${Date.now()}.webm`, { type: 'audio/webm' });
          const uploaded = await api.uploadFile('voice', file, activeConv.id);
          const res = await api.sendMessage(activeConv.id, {
            messageType: 'voice',
            voice: {
              r2Key: uploaded.r2Key,
              mimeType: uploaded.mimeType,
              fileSize: uploaded.fileSize,
              durationMs: pendingVoice.durationMs,
              aiVoiceApplied: pendingVoice.aiVoiceApplied,
              voiceAdapter: pendingVoice.aiVoiceApplied ? 'local-dsp' : undefined,
            },
          });
          URL.revokeObjectURL(pendingVoice.url);
          pendingVoice = null;
          if (!messages.some((m) => m.id === res.message.id)) messages.push(res.message);
          draw();
          scrollToBottom();
        } catch (err) {
          showToast(err.message, 'error');
          btnSendVoice.disabled = false;
        }
      });
    }
  }

  // Lắng nghe sự kiện realtime cho hội thoại đang mở
  const unsub = realtime.subscribe((ev) => {
    if (ev.type === 'new_message' && ev.message) {
      if (activeConv && ev.message.conversation_id === activeConv.id) {
        if (!messages.some((m) => m.id === ev.message.id)) {
          messages.push(ev.message);
          if (ev.message.sender_id !== state.user.id) {
            api.markConversationRead(activeConv.id).catch(() => {});
          }
          draw();
          scrollToBottom();
        }
      } else {
        loadConversations();
      }
    } else if (ev.type === 'typing' && activeConv && ev.userId !== state.user.id) {
      peerTyping = Boolean(ev.isTyping);
      const bar = container.querySelector('.typing-bar');
      if (bar) bar.textContent = peerTyping ? `${activeConv.peer_display_name} đang nhập...` : '';
    } else if (ev.type === 'messages_read' && activeConv && ev.conversationId === activeConv.id) {
      messages.forEach((m) => {
        if (m.sender_id === state.user.id) m.delivery_status = 'read';
      });
      draw();
    }
  });

  loadConversations();
  return () => {
    unsub();
    if (pendingVoice?.url) URL.revokeObjectURL(pendingVoice.url);
  };
}
