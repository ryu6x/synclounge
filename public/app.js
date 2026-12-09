(() => {
  'use strict';

  // ================= STATE =================
  const state = {
    ws: null,
    roomId: null,
    myPeerId: null,
    myName: '',
    micOn: false,
    camOn: false,
    localAudioTrack: null,
    localVideoTrack: null,
    localStream: new MediaStream(),
    peers: new Map(), // peerId -> { id, name, micOn, camOn, pc, makingOffer, ignoreOffer, remoteAudioStream, remoteVideoStream, audioEl, pendingIce, mutedByMe, speaking, iceState }
    queue: [],
    playback: null,
    playbackReceivedAt: 0,
    activeTab: 'chat',
    ytReady: false,
    ytPlayer: null,
    ytLoadedVideoId: null,
    ytWatchdogTimer: null,
    ignoreYtUntil: 0,
    localLoadedItemId: null,
    ignoreLocalEventsUntil: 0,
    audioCtx: null,
    visualizerCtx: null,
    visualizerAnalyser: null,
    visualizerSourceCreated: false,
    visualizerRaf: null,
    micAnalyserCtx: null,
    selfSpeaking: false,
    pendingAutoplayAction: null,
    autoMutedFallback: false,
    audioUnlocked: false,
  };

  const ICE_SERVERS = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ];

  // ================= DOM REFS =================
  const $ = (id) => document.getElementById(id);

  const lobbyView = $('lobby-view');
  const roomView = $('room-view');
  const lobbyVideo = $('lobby-video');
  const lobbyAvatar = $('lobby-avatar');
  const lobbyAvatarLetter = $('lobby-avatar-letter');
  const lobbyPreviewStatus = $('lobby-preview-status');
  const lobbyMicBtn = $('lobby-mic-btn');
  const lobbyCamBtn = $('lobby-cam-btn');
  const displayNameInput = $('display-name');
  const roomCodeInput = $('room-code-input');
  const createRoomBtn = $('create-room-btn');
  const joinForm = $('join-form');

  const headerRoomId = $('header-room-id');
  const copyLinkBtn = $('copy-link-btn');
  const copyInvitePanelBtn = $('copy-invite-panel-btn');
  const inviteUrlInput = $('invite-url-input');
  const connPill = $('conn-pill');
  const connLabel = $('conn-label');
  const peerCountNum = $('peer-count-num');
  const leaveRoomBtn = $('leave-room-btn');

  const mediaStage = $('media-stage');
  const stageEmpty = $('stage-empty');
  const stageSourceBadge = $('stage-source-badge');
  const stageTitle = $('stage-title');
  const resyncBtn = $('resync-btn');

  const ytContainer = $('yt-container');
  const localAudioContainer = $('local-audio-container');
  const localVideoContainer = $('local-video-container');
  const localAudioEl = $('local-audio-el');
  const localVideoEl = $('local-video-el');
  const vinylDisc = $('vinyl-disc');
  const localAudioTitle = $('local-audio-title');
  const localAudioSub = $('local-audio-sub');
  const audioVisualizer = $('audio-visualizer');
  const localPlayBtn = $('local-play-btn');
  const localPrevBtn = $('local-prev-btn');
  const localNextBtn = $('local-next-btn');
  const localSeekBar = $('local-seek-bar');
  const localCurrentTime = $('local-current-time');
  const localDurationTime = $('local-duration-time');
  const localAudioVol = $('local-audio-vol');

  const autoplayOverlay = $('autoplay-overlay');
  const autoplayUnlockBtn = $('autoplay-unlock-btn');
  const unmutePillBtn = $('unmute-pill-btn');
  const dropOverlay = $('drop-overlay');
  const reactionsLayer = $('reactions-layer');
  const remoteAudioBin = $('remote-audio-bin');

  const ytForm = $('yt-form');
  const ytUrlInput = $('yt-url-input');
  const ytQueueBtn = $('yt-queue-btn');
  const localFileInput = $('local-file-input');
  const uploadLocalBtn = $('upload-local-btn');
  const emptyUploadBtn = $('empty-upload-btn');
  const uploadProgressBar = $('upload-progress-bar');
  const uploadStatusLabel = $('upload-status-label');
  const uploadPercentLabel = $('upload-percent-label');
  const uploadProgressFill = $('upload-progress-fill');

  const videoGrid = $('video-grid');
  const micToggleBtn = $('mic-toggle-btn');
  const camToggleBtn = $('cam-toggle-btn');

  const chatMessages = $('chat-messages');
  const chatForm = $('chat-form');
  const chatInput = $('chat-input');
  const chatUnreadDot = $('chat-unread-dot');
  const queueList = $('queue-list');
  const queueCountBadge = $('queue-count-badge');
  const queuePlayAllBtn = $('queue-play-all-btn');
  const queuePrevBtn = $('queue-prev-btn');
  const queueNextBtn = $('queue-next-btn');
  const peopleList = $('people-list');
  const peopleCountBadge = $('people-count-badge');

  // ================= UTILITIES =================
  function toast(message, kind = 'info', duration = 3400) {
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    el.textContent = message;
    $('toast-container').appendChild(el);
    setTimeout(() => el.remove(), duration);
  }

  function formatTime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
    const s = Math.floor(seconds);
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const secs = s % 60;
    if (hrs > 0) {
      return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    }
    return `${mins}:${String(secs).padStart(2, '0')}`;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function extractYouTubeId(input) {
    const raw = String(input || '').trim();
    if (!raw) return null;
    if (/^[a-zA-Z0-9_-]{11}$/.test(raw)) return raw;
    try {
      const url = new URL(raw.startsWith('http') ? raw : `https://${raw}`);
      const host = url.hostname.replace(/^www\./, '').toLowerCase();
      if (host === 'youtu.be') {
        const seg = url.pathname.split('/').filter(Boolean)[0];
        return seg && /^[a-zA-Z0-9_-]{6,20}$/.test(seg) ? seg : null;
      }
      if (host.endsWith('youtube.com') || host.endsWith('youtube-nocookie.com')) {
        const v = url.searchParams.get('v');
        if (v && /^[a-zA-Z0-9_-]{6,20}$/.test(v)) return v;
        const parts = url.pathname.split('/').filter(Boolean);
        if (parts.length >= 2 && ['shorts', 'live', 'embed', 'v'].includes(parts[0])) {
          return /^[a-zA-Z0-9_-]{6,20}$/.test(parts[1]) ? parts[1] : null;
        }
      }
    } catch {
      return null;
    }
    return null;
  }

  function sendWs(payload) {
    if (state.ws && state.ws.readyState === WebSocket.OPEN) {
      state.ws.send(JSON.stringify(payload));
    }
  }

  // Unlock Web Audio & HTMLMediaElements during user gestures
  function unlockAudioOnGesture() {
    state.audioUnlocked = true;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (Ctx) {
      if (!state.micAnalyserCtx) state.micAnalyserCtx = new Ctx();
      if (state.micAnalyserCtx.state === 'suspended') {
        state.micAnalyserCtx.resume().catch(() => {});
      }
      if (!state.audioCtx) state.audioCtx = new Ctx();
      if (state.audioCtx.state === 'suspended') {
        state.audioCtx.resume().catch(() => {});
      }
      try {
        const buf = state.audioCtx.createBuffer(1, 1, 22050);
        const src = state.audioCtx.createBufferSource();
        src.buffer = buf;
        src.connect(state.audioCtx.destination);
        src.start(0);
      } catch {}
    }

    // Resume any remote peer voice audio elements
    for (const peer of state.peers.values()) {
      if (peer.audioEl && peer.remoteAudioStream && !peer.mutedByMe) {
        peer.audioEl.muted = false;
        peer.audioEl.play().catch(() => {});
      }
    }

    // If media was auto-started muted by browser policy, unmute it now
    if (state.autoMutedFallback) {
      unmuteMediaPlayback();
    }
  }

  function unmuteMediaPlayback() {
    state.autoMutedFallback = false;
    unmutePillBtn.classList.add('hidden');
    if (state.playback?.type === 'youtube' && state.ytPlayer?.unMute) {
      state.ytPlayer.unMute();
      state.ytPlayer.setVolume?.(100);
    } else if (state.playback?.type === 'local') {
      const el = getActiveLocalElement();
      if (el) {
        el.muted = false;
        el.play().catch(() => {});
      }
    }
  }

  unmutePillBtn.addEventListener('click', () => {
    unlockAudioOnGesture();
    unmuteMediaPlayback();
    if (state.playback?.type === 'youtube' && state.ytPlayer?.seekTo) {
      const expected = getExpectedPosition();
      if (Math.abs((state.ytPlayer.getCurrentTime?.() || 0) - expected) > 1.5) {
        state.ignoreYtUntil = Date.now() + 900;
        state.ytPlayer.seekTo(expected, true);
      }
    }
  });

  // Unlock on first touch/click anywhere in room
  document.addEventListener('pointerdown', () => {
    if (state.myPeerId) {
      unlockAudioOnGesture();
    }
  }, { passive: true });

  // ================= MEDIA DEVICES (MIC & CAM) =================
  async function toggleMic() {
    unlockAudioOnGesture();
    if (!state.micOn) {
      try {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
          throw new Error('Microphone requires HTTPS or localhost.');
        }
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
        const track = stream.getAudioTracks()[0];
        if (!track) throw new Error('No microphone track available');
        track.enabled = true;
        if (state.localAudioTrack) {
          state.localAudioTrack.stop();
          state.localStream.removeTrack(state.localAudioTrack);
        }
        state.localAudioTrack = track;
        state.localStream.addTrack(track);
        state.micOn = true;
        setupSelfVoiceDetector();
      } catch (err) {
        toast(`Mic error: ${err.message || 'Permission denied'}`, 'error', 4500);
        return;
      }
    } else {
      if (state.localAudioTrack) {
        state.localAudioTrack.stop();
        state.localStream.removeTrack(state.localAudioTrack);
        state.localAudioTrack = null;
      }
      state.micOn = false;
      state.selfSpeaking = false;
    }

    await replaceTrackOnAllPeers('audio', state.localAudioTrack);
    updateMediaButtonsUI();
    if (state.myPeerId) {
      sendWs({ type: 'media-status', micOn: state.micOn, camOn: state.camOn });
      renderParticipantsGrid();
      renderPeopleList();
    }
  }

  async function toggleCam() {
    unlockAudioOnGesture();
    if (!state.camOn) {
      try {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
          throw new Error('Camera requires HTTPS or localhost.');
        }
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 640 }, height: { ideal: 360 }, facingMode: 'user' },
        });
        const track = stream.getVideoTracks()[0];
        if (!track) throw new Error('No camera track available');
        track.enabled = true;
        if (state.localVideoTrack) {
          state.localVideoTrack.stop();
          state.localStream.removeTrack(state.localVideoTrack);
        }
        state.localVideoTrack = track;
        state.localStream.addTrack(track);
        state.camOn = true;
      } catch (err) {
        toast(`Camera error: ${err.message || 'Permission denied'}`, 'error', 4500);
        return;
      }
    } else {
      if (state.localVideoTrack) {
        state.localVideoTrack.stop();
        state.localStream.removeTrack(state.localVideoTrack);
        state.localVideoTrack = null;
      }
      state.camOn = false;
    }

    await replaceTrackOnAllPeers('video', state.localVideoTrack);
    updateMediaButtonsUI();
    updateLobbyPreview();
    if (state.myPeerId) {
      sendWs({ type: 'media-status', micOn: state.micOn, camOn: state.camOn });
      renderParticipantsGrid();
      renderPeopleList();
    }
  }

  function updateMediaButtonsUI() {
    const syncBtn = (btn, active, onLabel, offLabel) => {
      if (!btn) return;
      btn.dataset.active = String(active);
      const labelEl = btn.querySelector('.label, .ctrl-label');
      if (labelEl) labelEl.textContent = active ? onLabel : offLabel;
    };
    syncBtn(lobbyMicBtn, state.micOn, 'Mic On', 'Mic Off');
    syncBtn(lobbyCamBtn, state.camOn, 'Cam On', 'Cam Off');
    syncBtn(micToggleBtn, state.micOn, 'Mic On', 'Mic Off');
    syncBtn(camToggleBtn, state.camOn, 'Cam On', 'Cam Off');
  }

  function updateLobbyPreview() {
    const name = displayNameInput.value.trim();
    lobbyAvatarLetter.textContent = name ? name[0].toUpperCase() : '?';
    if (state.camOn && state.localVideoTrack) {
      lobbyVideo.srcObject = new MediaStream([state.localVideoTrack]);
      lobbyAvatar.classList.add('hidden');
    } else {
      lobbyVideo.srcObject = null;
      lobbyAvatar.classList.remove('hidden');
      lobbyPreviewStatus.textContent = state.micOn ? 'Camera off • Mic ready' : 'Camera is off';
    }
  }

  // ================= WEBRTC MESH =================
  function ensurePeerAudioEl(peer) {
    if (peer.audioEl) return peer.audioEl;
    const audioEl = document.createElement('audio');
    audioEl.autoplay = true;
    audioEl.playsInline = true;
    audioEl.volume = 1.0;
    audioEl.muted = Boolean(peer.mutedByMe);
    remoteAudioBin.appendChild(audioEl);
    peer.audioEl = audioEl;
    return audioEl;
  }

  function playPeerAudio(peer) {
    const audioEl = ensurePeerAudioEl(peer);
    if (!peer.remoteAudioStream) return;
    if (audioEl.srcObject !== peer.remoteAudioStream) {
      audioEl.srcObject = peer.remoteAudioStream;
    }
    audioEl.muted = Boolean(peer.mutedByMe);
    if (!peer.mutedByMe) {
      audioEl.play().catch((err) => {
        if (err && err.name === 'NotAllowedError') {
          showAutoplayPrompt(() => {
            unlockAudioOnGesture();
            audioEl.play().catch(() => {});
          });
        }
      });
    }
  }

  async function renegotiatePeer(peer) {
    if (!peer.pc || peer.pc.signalingState !== 'stable') return;
    try {
      peer.makingOffer = true;
      const offer = await peer.pc.createOffer();
      await peer.pc.setLocalDescription(offer);
      sendWs({
        type: 'webrtc-signal',
        toPeerId: peer.id,
        signalType: 'offer',
        data: peer.pc.localDescription,
      });
    } catch (err) {
      console.warn('Renegotiation error:', err);
    } finally {
      peer.makingOffer = false;
    }
  }

  async function replaceTrackOnAllPeers(kind, newTrack) {
    for (const peer of state.peers.values()) {
      if (!peer.pc) continue;
      const transceivers = peer.pc.getTransceivers();
      const t = transceivers.find(
        (tr) => tr.receiver?.track?.kind === kind || tr.sender?.track?.kind === kind
      );
      if (t && t.sender) {
        try {
          t.direction = 'sendrecv';
          await t.sender.replaceTrack(newTrack || null);
          if (
            newTrack &&
            t.currentDirection &&
            t.currentDirection !== 'sendrecv' &&
            t.currentDirection !== 'sendonly'
          ) {
            await renegotiatePeer(peer);
          }
        } catch (err) {
          console.warn('replaceTrack error:', err);
        }
      }
    }
  }

  async function createPeerConnection(remotePeerId, isInitiator) {
    const peer = state.peers.get(remotePeerId);
    if (!peer) return null;
    if (peer.pc) {
      peer.pc.close();
    }

    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    peer.pc = pc;
    peer.makingOffer = false;
    peer.ignoreOffer = false;
    peer.isPolite = state.myPeerId < remotePeerId;
    peer.pendingIce = [];
    peer.remoteAudioStream = new MediaStream();
    peer.remoteVideoStream = new MediaStream();
    peer.iceState = 'checking';

    ensurePeerAudioEl(peer);

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        sendWs({
          type: 'webrtc-signal',
          toPeerId: remotePeerId,
          signalType: 'ice',
          data: event.candidate,
        });
      }
    };

    pc.oniceconnectionstatechange = () => {
      peer.iceState = pc.iceConnectionState;
      updatePeerConnectionBadge(peer);
      if (pc.iceConnectionState === 'failed' && isInitiator) {
        pc.restartIce?.();
      }
    };

    pc.ontrack = (event) => {
      const track = event.track;
      if (track.kind === 'audio') {
        peer.remoteAudioStream = new MediaStream([track]);
        playPeerAudio(peer);
        setupRemoteVoiceDetector(peer);
        track.onunmute = () => {
          playPeerAudio(peer);
          setupRemoteVoiceDetector(peer);
        };
      } else if (track.kind === 'video') {
        peer.remoteVideoStream = new MediaStream([track]);
        attachRemoteStreamToCard(peer);
        track.onunmute = () => attachRemoteStreamToCard(peer);
      }
    };

    if (isInitiator) {
      if (state.localAudioTrack) {
        pc.addTransceiver(state.localAudioTrack, { direction: 'sendrecv', streams: [state.localStream] });
      } else {
        pc.addTransceiver('audio', { direction: 'sendrecv' });
      }

      if (state.localVideoTrack) {
        pc.addTransceiver(state.localVideoTrack, { direction: 'sendrecv', streams: [state.localStream] });
      } else {
        pc.addTransceiver('video', { direction: 'sendrecv' });
      }

      await renegotiatePeer(peer);
    }

    return pc;
  }

  async function handleWebRtcSignal(msg) {
    const { fromPeerId, signalType, data } = msg;
    const peer = state.peers.get(fromPeerId);
    if (!peer) return;

    if (signalType === 'offer') {
      let pc = peer.pc;
      if (!pc) {
        pc = await createPeerConnection(fromPeerId, false);
      }

      const offerCollision = peer.makingOffer || pc.signalingState !== 'stable';
      peer.ignoreOffer = !peer.isPolite && offerCollision;
      if (peer.ignoreOffer) return;

      try {
        await pc.setRemoteDescription(new RTCSessionDescription(data));

        for (const t of pc.getTransceivers()) {
          const kind = t.receiver?.track?.kind;
          if (kind === 'audio') {
            t.direction = 'sendrecv';
            if (state.localAudioTrack) await t.sender.replaceTrack(state.localAudioTrack);
          } else if (kind === 'video') {
            t.direction = 'sendrecv';
            if (state.localVideoTrack) await t.sender.replaceTrack(state.localVideoTrack);
          }
        }

        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        sendWs({
          type: 'webrtc-signal',
          toPeerId: fromPeerId,
          signalType: 'answer',
          data: pc.localDescription,
        });

        await flushPendingIce(peer);
      } catch (err) {
        console.error('Error handling WebRTC offer:', err);
      }
    } else if (signalType === 'answer') {
      if (!peer.pc) return;
      try {
        await peer.pc.setRemoteDescription(new RTCSessionDescription(data));
        await flushPendingIce(peer);
      } catch (err) {
        console.error('Error handling WebRTC answer:', err);
      }
    } else if (signalType === 'ice') {
      if (peer.ignoreOffer) return;
      if (!peer.pc || !peer.pc.remoteDescription) {
        peer.pendingIce.push(data);
      } else {
        try {
          await peer.pc.addIceCandidate(new RTCIceCandidate(data));
        } catch (err) {
          console.warn('ICE candidate error:', err);
        }
      }
    }
  }

  async function flushPendingIce(peer) {
    if (!peer.pc || !peer.pc.remoteDescription || !peer.pendingIce.length) return;
    const items = peer.pendingIce.splice(0);
    for (const c of items) {
      try {
        await peer.pc.addIceCandidate(new RTCIceCandidate(c));
      } catch (err) {
        console.warn('Flush ICE error:', err);
      }
    }
  }

  // Voice Activity Detection
  function getMicAudioCtx() {
    if (!state.micAnalyserCtx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (Ctx) state.micAnalyserCtx = new Ctx();
    }
    if (state.micAnalyserCtx && state.micAnalyserCtx.state === 'suspended' && state.audioUnlocked) {
      state.micAnalyserCtx.resume().catch(() => {});
    }
    return state.micAnalyserCtx;
  }

  function createStreamVolumeMonitor(stream, onLevel) {
    const ctx = getMicAudioCtx();
    if (!ctx || !stream || stream.getAudioTracks().length === 0) return null;
    try {
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);
      let stopped = false;

      const tick = () => {
        if (stopped) return;
        analyser.getByteFrequencyData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) sum += data[i];
        const avg = sum / data.length;
        onLevel(avg > 10);
        setTimeout(tick, 140);
      };
      tick();
      return () => {
        stopped = true;
        try { source.disconnect(); } catch {}
      };
    } catch {
      return null;
    }
  }

  let stopSelfMonitor = null;
  function setupSelfVoiceDetector() {
    if (stopSelfMonitor) stopSelfMonitor();
    if (!state.localAudioTrack) return;
    stopSelfMonitor = createStreamVolumeMonitor(new MediaStream([state.localAudioTrack]), (speaking) => {
      const next = state.micOn && speaking;
      if (next !== state.selfSpeaking) {
        state.selfSpeaking = next;
        const selfCard = document.querySelector('.peer-card.is-self');
        if (selfCard) selfCard.classList.toggle('speaking', next);
      }
    });
  }

  function setupRemoteVoiceDetector(peer) {
    if (peer.stopVoiceMonitor) peer.stopVoiceMonitor();
    if (!peer.remoteAudioStream || peer.remoteAudioStream.getAudioTracks().length === 0) return;
    peer.stopVoiceMonitor = createStreamVolumeMonitor(peer.remoteAudioStream, (speaking) => {
      const next = peer.micOn && !peer.mutedByMe && speaking;
      if (next !== peer.speaking) {
        peer.speaking = next;
        const card = document.querySelector(`.peer-card[data-peer-id="${peer.id}"]`);
        if (card) card.classList.toggle('speaking', next);
      }
    });
  }

  // ================= PARTICIPANTS UI =================
  function updatePeerConnectionBadge(peer) {
    const card = document.querySelector(`.peer-card[data-peer-id="${peer.id}"]`);
    if (!card) return;
    const netEl = card.querySelector('.peer-net-status');
    if (!netEl) return;
    if (peer.iceState === 'connected' || peer.iceState === 'completed') {
      netEl.className = 'peer-net-status ok';
      netEl.textContent = '';
    } else if (peer.iceState === 'failed' || peer.iceState === 'disconnected') {
      netEl.className = 'peer-net-status warn';
      netEl.textContent = '⚠ Reconnecting';
    } else {
      netEl.className = 'peer-net-status';
      netEl.textContent = '•••';
    }
  }

  function attachRemoteStreamToCard(peer) {
    const card = document.querySelector(`.peer-card[data-peer-id="${peer.id}"]`);
    if (!card) return;
    const videoEl = card.querySelector('video');
    if (videoEl && peer.remoteVideoStream) {
      if (videoEl.srcObject !== peer.remoteVideoStream) {
        videoEl.srcObject = peer.remoteVideoStream;
      }
      videoEl.muted = true; // Audio is always played via dedicated peer.audioEl
      videoEl.play().catch(() => {});
    }
  }

  function renderParticipantsGrid() {
    videoGrid.innerHTML = '';

    // 1. Self card
    const selfCard = document.createElement('div');
    selfCard.className = `peer-card is-self${state.selfSpeaking ? ' speaking' : ''}`;
    selfCard.innerHTML = `
      <video autoplay muted playsinline class="${state.camOn ? '' : 'hidden'}"></video>
      <div class="peer-avatar ${state.camOn ? 'hidden' : ''}">
        <div class="peer-avatar-circle">${escapeHtml((state.myName[0] || '?').toUpperCase())}</div>
      </div>
      <div class="peer-overlay-bottom">
        <span class="peer-name-pill">${escapeHtml(state.myName)} (You)</span>
        <div class="peer-badges">
          <span class="mini-badge ${state.micOn ? '' : 'off'}">${state.micOn ? '🎙️' : '🔇'}</span>
          <span class="mini-badge ${state.camOn ? '' : 'off'}">${state.camOn ? '📷' : '🚫'}</span>
        </div>
      </div>
    `;
    const selfVideo = selfCard.querySelector('video');
    if (state.camOn && state.localVideoTrack) {
      selfVideo.srcObject = new MediaStream([state.localVideoTrack]);
    }
    videoGrid.appendChild(selfCard);

    // 2. Remote peer cards
    for (const peer of state.peers.values()) {
      const card = document.createElement('div');
      card.className = `peer-card${peer.speaking ? ' speaking' : ''}`;
      card.dataset.peerId = peer.id;
      card.innerHTML = `
        <video autoplay muted playsinline class="${peer.camOn ? '' : 'hidden'}"></video>
        <div class="peer-avatar ${peer.camOn ? 'hidden' : ''}">
          <div class="peer-avatar-circle">${escapeHtml((peer.name[0] || '?').toUpperCase())}</div>
        </div>
        <span class="peer-net-status"></span>
        <div class="peer-overlay-bottom">
          <span class="peer-name-pill">${escapeHtml(peer.name)}</span>
          <div class="peer-badges">
            <button type="button" class="peer-mute-btn" title="Mute/Unmute for you">
              ${peer.mutedByMe ? '🔇' : '🔊'}
            </button>
            <span class="mini-badge ${peer.micOn ? '' : 'off'}">${peer.micOn ? '🎙️' : '🔇'}</span>
          </div>
        </div>
      `;
      const muteBtn = card.querySelector('.peer-mute-btn');
      muteBtn.addEventListener('click', () => {
        peer.mutedByMe = !peer.mutedByMe;
        if (peer.audioEl) {
          peer.audioEl.muted = peer.mutedByMe;
          if (!peer.mutedByMe) peer.audioEl.play().catch(() => {});
        }
        muteBtn.textContent = peer.mutedByMe ? '🔇' : '🔊';
      });
      videoGrid.appendChild(card);
      attachRemoteStreamToCard(peer);
      updatePeerConnectionBadge(peer);
    }

    const total = 1 + state.peers.size;
    peerCountNum.textContent = String(total);
    peopleCountBadge.textContent = String(total);
  }

  function renderPeopleList() {
    peopleList.innerHTML = '';
    const rows = [
      { name: `${state.myName} (You)`, micOn: state.micOn, camOn: state.camOn },
      ...Array.from(state.peers.values()),
    ];
    for (const p of rows) {
      const row = document.createElement('div');
      row.className = 'person-row';
      row.innerHTML = `
        <div class="person-left">
          <div class="person-dot">${escapeHtml((p.name[0] || '?').toUpperCase())}</div>
          <span>${escapeHtml(p.name)}</span>
        </div>
        <div class="peer-badges">
          <span class="mini-badge ${p.micOn ? '' : 'off'}">${p.micOn ? '🎙️' : '🔇'}</span>
          <span class="mini-badge ${p.camOn ? '' : 'off'}">${p.camOn ? '📷' : '🚫'}</span>
        </div>
      `;
      peopleList.appendChild(row);
    }
  }

  // ================= YOUTUBE PLAYER & SYNC =================
  window.onYouTubeIframeAPIReady = () => {
    state.ytReady = true;
    if (state.playback && state.playback.type === 'youtube') {
      applyPlaybackState(state.playback);
    }
  };

  function runYouTubeAutoplayWatchdog(player) {
    if (state.ytWatchdogTimer) clearTimeout(state.ytWatchdogTimer);
    state.ytWatchdogTimer = setTimeout(() => {
      if (!state.playback || state.playback.type !== 'youtube' || !state.playback.isPlaying) return;
      if (!player || typeof player.getPlayerState !== 'function') return;
      const st = player.getPlayerState();
      // If unmuted autoplay was blocked by browser (UNSTARTED=-1, CUED=5, PAUSED=2), start muted in sync
      if (st !== window.YT.PlayerState.PLAYING && st !== window.YT.PlayerState.BUFFERING) {
        state.ignoreYtUntil = Date.now() + 1200;
        player.mute?.();
        player.playVideo?.();
        state.autoMutedFallback = true;
        unmutePillBtn.classList.remove('hidden');
      }
    }, 850);
  }

  function ensureYouTubePlayer(videoId, startSeconds, autoPlay) {
    return new Promise((resolve) => {
      if (state.ytPlayer) {
        resolve(state.ytPlayer);
        return;
      }
      if (!window.YT || !window.YT.Player) {
        setTimeout(() => ensureYouTubePlayer(videoId, startSeconds, autoPlay).then(resolve), 350);
        return;
      }
      state.ignoreYtUntil = Date.now() + 1600;
      state.ytLoadedVideoId = videoId;
      state.ytPlayer = new window.YT.Player('yt-player', {
        videoId,
        playerVars: {
          autoplay: autoPlay ? 1 : 0,
          start: Math.floor(startSeconds || 0),
          rel: 0,
          modestbranding: 1,
          playsinline: 1,
        },
        events: {
          onReady: (e) => {
            if (startSeconds > 1) {
              e.target.seekTo(startSeconds, true);
            }
            if (autoPlay) {
              e.target.playVideo();
              runYouTubeAutoplayWatchdog(e.target);
            } else {
              e.target.pauseVideo();
            }
            resolve(e.target);
          },
          onStateChange: handleYtStateChange,
          onError: (e) => {
            if (e.data === 101 || e.data === 150 || e.data === 153) {
              toast('This YouTube video does not allow embedded playback. Try another link!', 'error', 5000);
            } else {
              toast('YouTube video failed to load.', 'error');
            }
          },
        },
      });
    });
  }

  function handleYtStateChange(event) {
    if (!state.playback || state.playback.type !== 'youtube') return;
    if (Date.now() < state.ignoreYtUntil) return;

    const ytState = event.data;
    const pos = state.ytPlayer?.getCurrentTime ? state.ytPlayer.getCurrentTime() : 0;

    if (ytState === window.YT.PlayerState.PLAYING) {
      const expected = getExpectedPosition();
      const wasPaused = !state.playback.isPlaying;
      const jumped = Math.abs(pos - expected) > 1.8;
      if (wasPaused || jumped) {
        state.playback.isPlaying = true;
        state.playback.position = pos;
        state.playbackReceivedAt = Date.now();
        sendWs({
          type: 'playback-sync',
          action: wasPaused ? 'play' : 'seek',
          itemId: state.playback.activeItemId,
          position: pos,
        });
      }
    } else if (ytState === window.YT.PlayerState.PAUSED) {
      if (state.playback.isPlaying) {
        state.playback.isPlaying = false;
        state.playback.position = pos;
        state.playbackReceivedAt = Date.now();
        sendWs({
          type: 'playback-sync',
          action: 'pause',
          itemId: state.playback.activeItemId,
          position: pos,
        });
      }
    } else if (ytState === window.YT.PlayerState.ENDED) {
      sendWs({
        type: 'playback-sync',
        action: 'ended',
        itemId: state.playback.activeItemId,
        position: pos,
      });
    }
  }

  // ================= LOCAL AUDIO / VIDEO & VISUALIZER =================
  function ensureAudioVisualizer() {
    if (state.visualizerSourceCreated) {
      if (state.audioCtx && state.audioCtx.state === 'suspended' && state.audioUnlocked) {
        state.audioCtx.resume().catch(() => {});
      }
      return;
    }
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    if (!state.audioCtx) state.audioCtx = new Ctx();
    // Never hijack localAudioEl into a suspended AudioContext (that would silence audio on Peer B)
    if (state.audioCtx.state !== 'running') {
      drawIdleVisualizer();
      return;
    }
    try {
      const source = state.audioCtx.createMediaElementSource(localAudioEl);
      const analyser = state.audioCtx.createAnalyser();
      analyser.fftSize = 128;
      source.connect(analyser);
      analyser.connect(state.audioCtx.destination);
      state.visualizerAnalyser = analyser;
      state.visualizerCtx = audioVisualizer.getContext('2d');
      state.visualizerSourceCreated = true;
      drawVisualizerLoop();
    } catch (err) {
      console.warn('Audio visualizer unavailable:', err);
    }
  }

  function drawIdleVisualizer() {
    const ctx = audioVisualizer.getContext('2d');
    if (!ctx || state.visualizerSourceCreated) return;
    ctx.clearRect(0, 0, audioVisualizer.width, audioVisualizer.height);
    const barCount = 44;
    const gap = 4;
    const barWidth = (audioVisualizer.width - gap * (barCount - 1)) / barCount;
    for (let i = 0; i < barCount; i++) {
      const h = 10 + Math.sin(i * 0.45) * 6;
      const x = i * (barWidth + gap);
      const y = audioVisualizer.height - h;
      ctx.fillStyle = 'rgba(0, 210, 211, 0.38)';
      ctx.beginPath();
      ctx.roundRect(x, y, barWidth, h, 3);
      ctx.fill();
    }
  }

  function drawVisualizerLoop() {
    if (!state.visualizerAnalyser || !state.visualizerCtx) return;
    const canvas = audioVisualizer;
    const ctx = state.visualizerCtx;
    const analyser = state.visualizerAnalyser;
    const bufferLength = analyser.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);

    const render = () => {
      state.visualizerRaf = requestAnimationFrame(render);
      analyser.getByteFrequencyData(dataArray);
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      const barCount = 44;
      const gap = 4;
      const barWidth = (canvas.width - gap * (barCount - 1)) / barCount;

      for (let i = 0; i < barCount; i++) {
        const val = dataArray[i] || 0;
        const h = Math.max(4, (val / 255) * (canvas.height - 6));
        const x = i * (barWidth + gap);
        const y = canvas.height - h;
        const grad = ctx.createLinearGradient(0, y, 0, canvas.height);
        grad.addColorStop(0, '#00d2d3');
        grad.addColorStop(1, '#6c5ce7');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.roundRect(x, y, barWidth, h, 3);
        ctx.fill();
      }
    };
    render();
  }

  function getActiveLocalElement() {
    if (!state.playback || state.playback.type !== 'local') return null;
    return state.playback.isVideo ? localVideoEl : localAudioEl;
  }

  localAudioEl.volume = Number(localAudioVol.value);
  localAudioVol.addEventListener('input', () => {
    localAudioEl.volume = Number(localAudioVol.value);
  });

  localPlayBtn.addEventListener('click', () => {
    if (!state.playback || state.playback.type !== 'local') return;
    unlockAudioOnGesture();
    ensureAudioVisualizer();
    if (localAudioEl.paused) {
      state.playback.isPlaying = true;
      state.playback.position = localAudioEl.currentTime;
      state.playbackReceivedAt = Date.now();
      localAudioEl.muted = false;
      localAudioEl.play().catch(() => {});
      sendWs({
        type: 'playback-sync',
        action: 'play',
        itemId: state.playback.activeItemId,
        position: localAudioEl.currentTime,
      });
    } else {
      state.playback.isPlaying = false;
      state.playback.position = localAudioEl.currentTime;
      state.playbackReceivedAt = Date.now();
      localAudioEl.pause();
      sendWs({
        type: 'playback-sync',
        action: 'pause',
        itemId: state.playback.activeItemId,
        position: localAudioEl.currentTime,
      });
    }
  });

  let isDraggingSeek = false;
  localSeekBar.addEventListener('input', () => {
    isDraggingSeek = true;
    localCurrentTime.textContent = formatTime(Number(localSeekBar.value));
  });
  localSeekBar.addEventListener('change', () => {
    isDraggingSeek = false;
    if (!state.playback || state.playback.type !== 'local') return;
    const t = Number(localSeekBar.value);
    state.ignoreLocalEventsUntil = Date.now() + 700;
    state.playback.position = t;
    state.playbackReceivedAt = Date.now();
    localAudioEl.currentTime = t;
    sendWs({
      type: 'playback-sync',
      action: 'seek',
      itemId: state.playback.activeItemId,
      position: t,
    });
  });

  localAudioEl.addEventListener('timeupdate', () => {
    if (!isDraggingSeek && Number.isFinite(localAudioEl.duration)) {
      localSeekBar.max = localAudioEl.duration || 100;
      localSeekBar.value = localAudioEl.currentTime;
      localCurrentTime.textContent = formatTime(localAudioEl.currentTime);
      localDurationTime.textContent = formatTime(localAudioEl.duration);
    }
  });

  localAudioEl.addEventListener('play', () => {
    localPlayBtn.textContent = '⏸';
    vinylDisc.classList.add('spinning');
    ensureAudioVisualizer();
  });
  localAudioEl.addEventListener('pause', () => {
    localPlayBtn.textContent = '▶';
    vinylDisc.classList.remove('spinning');
  });
  localAudioEl.addEventListener('ended', () => {
    if (!state.playback || state.playback.type !== 'local' || state.playback.isVideo) return;
    sendWs({
      type: 'playback-sync',
      action: 'ended',
      itemId: state.playback.activeItemId,
      position: localAudioEl.duration || 0,
    });
  });

  // Local Video element events
  localVideoEl.addEventListener('play', () => {
    if (!state.playback || state.playback.type !== 'local' || !state.playback.isVideo) return;
    if (Date.now() < state.ignoreLocalEventsUntil) return;
    if (!state.playback.isPlaying) {
      state.playback.isPlaying = true;
      state.playback.position = localVideoEl.currentTime;
      state.playbackReceivedAt = Date.now();
      sendWs({
        type: 'playback-sync',
        action: 'play',
        itemId: state.playback.activeItemId,
        position: localVideoEl.currentTime,
      });
    }
  });

  localVideoEl.addEventListener('pause', () => {
    if (!state.playback || state.playback.type !== 'local' || !state.playback.isVideo) return;
    if (Date.now() < state.ignoreLocalEventsUntil) return;
    if (state.playback.isPlaying && !localVideoEl.ended) {
      state.playback.isPlaying = false;
      state.playback.position = localVideoEl.currentTime;
      state.playbackReceivedAt = Date.now();
      sendWs({
        type: 'playback-sync',
        action: 'pause',
        itemId: state.playback.activeItemId,
        position: localVideoEl.currentTime,
      });
    }
  });

  localVideoEl.addEventListener('seeked', () => {
    if (!state.playback || state.playback.type !== 'local' || !state.playback.isVideo) return;
    if (Date.now() < state.ignoreLocalEventsUntil) return;
    state.playback.position = localVideoEl.currentTime;
    state.playbackReceivedAt = Date.now();
    sendWs({
      type: 'playback-sync',
      action: 'seek',
      itemId: state.playback.activeItemId,
      position: localVideoEl.currentTime,
    });
  });

  localVideoEl.addEventListener('ended', () => {
    if (!state.playback || state.playback.type !== 'local' || !state.playback.isVideo) return;
    sendWs({
      type: 'playback-sync',
      action: 'ended',
      itemId: state.playback.activeItemId,
      position: localVideoEl.duration || 0,
    });
  });

  // ================= UNIFIED PLAYBACK SYNC ENGINE =================
  function getExpectedPosition() {
    if (!state.playback || !state.playback.activeItemId) return 0;
    if (!state.playback.isPlaying) return state.playback.position || 0;
    const elapsed = Math.max(0, (Date.now() - state.playbackReceivedAt) / 1000);
    return (state.playback.position || 0) + elapsed;
  }

  function showAutoplayPrompt(unlockFn) {
    state.pendingAutoplayAction = unlockFn;
    autoplayOverlay.classList.remove('hidden');
  }

  autoplayUnlockBtn.addEventListener('click', () => {
    unlockAudioOnGesture();
    autoplayOverlay.classList.add('hidden');
    if (state.pendingAutoplayAction) {
      const fn = state.pendingAutoplayAction;
      state.pendingAutoplayAction = null;
      fn();
    }
  });

  async function applyPlaybackState(playback) {
    state.playback = playback;
    state.playbackReceivedAt = Date.now();
    autoplayOverlay.classList.add('hidden');

    if (!playback || !playback.activeItemId) {
      stageEmpty.classList.remove('hidden');
      ytContainer.classList.add('hidden');
      localAudioContainer.classList.add('hidden');
      localVideoContainer.classList.add('hidden');
      stageSourceBadge.classList.add('hidden');
      resyncBtn.classList.add('hidden');
      unmutePillBtn.classList.add('hidden');
      stageTitle.textContent = 'Nothing playing yet — paste a YouTube link or drop local songs!';
      localAudioEl.pause();
      localVideoEl.pause();
      if (state.ytPlayer?.pauseVideo) {
        state.ignoreYtUntil = Date.now() + 800;
        state.ytPlayer.pauseVideo();
      }
      renderQueue();
      return;
    }

    stageEmpty.classList.add('hidden');
    resyncBtn.classList.remove('hidden');
    stageSourceBadge.classList.remove('hidden');
    stageTitle.textContent = playback.title || 'Now Playing';

    if (playback.type === 'youtube') {
      stageSourceBadge.textContent = 'YOUTUBE';
      stageSourceBadge.classList.remove('local');
      ytContainer.classList.remove('hidden');
      localAudioContainer.classList.add('hidden');
      localVideoContainer.classList.add('hidden');
      localAudioEl.pause();
      localVideoEl.pause();

      const targetPos = getExpectedPosition();
      const playerAlreadyExisted = Boolean(state.ytPlayer);
      const player = await ensureYouTubePlayer(playback.videoId, targetPos, playback.isPlaying);
      if (!player) return;

      if (playerAlreadyExisted) {
        state.ignoreYtUntil = Date.now() + 1300;
        if (state.ytLoadedVideoId !== playback.videoId) {
          state.ytLoadedVideoId = playback.videoId;
          if (playback.isPlaying) {
            player.loadVideoById({ videoId: playback.videoId, startSeconds: targetPos });
            runYouTubeAutoplayWatchdog(player);
          } else {
            player.cueVideoById({ videoId: playback.videoId, startSeconds: targetPos });
          }
        } else {
          const current = player.getCurrentTime ? player.getCurrentTime() : 0;
          if (Math.abs(current - targetPos) > 1.6) {
            player.seekTo(targetPos, true);
          }
          if (playback.isPlaying) {
            player.playVideo();
            runYouTubeAutoplayWatchdog(player);
          } else {
            player.pauseVideo();
          }
        }
      }
    } else if (playback.type === 'local') {
      stageSourceBadge.textContent = playback.isVideo ? 'LOCAL VIDEO' : 'LOCAL SONG';
      stageSourceBadge.classList.add('local');
      ytContainer.classList.add('hidden');
      if (state.ytPlayer?.pauseVideo) {
        state.ignoreYtUntil = Date.now() + 800;
        state.ytPlayer.pauseVideo();
      }

      const activeEl = playback.isVideo ? localVideoEl : localAudioEl;
      const inactiveEl = playback.isVideo ? localAudioEl : localVideoEl;
      inactiveEl.pause();
      if (inactiveEl.hasAttribute('src')) {
        inactiveEl.removeAttribute('src');
        inactiveEl.load();
      }

      localVideoContainer.classList.toggle('hidden', !playback.isVideo);
      localAudioContainer.classList.toggle('hidden', playback.isVideo);

      if (!playback.isVideo) {
        localAudioTitle.textContent = playback.title || 'Local Song';
        localAudioSub.textContent = `Shared by ${playback.updatedBy || 'Room'}`;
      }

      const isNewItem = state.localLoadedItemId !== playback.activeItemId || !activeEl.getAttribute('src');

      const syncTimeAndPlay = () => {
        state.ignoreLocalEventsUntil = Date.now() + 900;
        const desired = getExpectedPosition();
        if (Math.abs(activeEl.currentTime - desired) > 1.1) {
          try {
            activeEl.currentTime = desired;
          } catch {}
        }
        if (playback.isPlaying) {
          if (!playback.isVideo) ensureAudioVisualizer();
          activeEl.muted = false;
          activeEl.play().catch(() => {
            // Auto-start muted in sync so second device never stays paused, then 1 tap unmutes
            activeEl.muted = true;
            state.autoMutedFallback = true;
            unmutePillBtn.classList.remove('hidden');
            activeEl.play().catch(() => {
              showAutoplayPrompt(() => {
                if (!playback.isVideo) ensureAudioVisualizer();
                activeEl.muted = false;
                try { activeEl.currentTime = getExpectedPosition(); } catch {}
                activeEl.play().catch(() => {});
              });
            });
          });
        } else {
          activeEl.pause();
        }
      };

      if (isNewItem) {
        state.localLoadedItemId = playback.activeItemId;
        state.ignoreLocalEventsUntil = Date.now() + 1200;
        activeEl.src = playback.fileUrl;
        activeEl.load();
        activeEl.addEventListener('loadedmetadata', syncTimeAndPlay, { once: true });
      } else {
        syncTimeAndPlay();
      }
    }

    renderQueue();
  }

  // Periodic drift correction every 3s
  setInterval(() => {
    if (!state.playback || !state.playback.isPlaying || !state.playback.activeItemId) return;
    const expected = getExpectedPosition();
    if (state.playback.type === 'youtube' && state.ytPlayer?.getCurrentTime) {
      const cur = state.ytPlayer.getCurrentTime();
      if (Math.abs(cur - expected) > 2.2) {
        state.ignoreYtUntil = Date.now() + 900;
        state.ytPlayer.seekTo(expected, true);
      }
    } else if (state.playback.type === 'local') {
      const el = getActiveLocalElement();
      if (el && !el.paused && Math.abs(el.currentTime - expected) > 2.0) {
        state.ignoreLocalEventsUntil = Date.now() + 700;
        el.currentTime = expected;
      }
    }
  }, 3000);

  // ================= QUEUE & UPLOADS =================
  async function addYouTubeMedia(playNow) {
    unlockAudioOnGesture();
    const raw = ytUrlInput.value.trim();
    const videoId = extractYouTubeId(raw);
    if (!videoId) {
      toast('Please paste a valid YouTube video, song, or shorts URL.', 'error');
      return;
    }

    let title = `YouTube (${videoId})`;
    try {
      const res = await fetch(`/api/yt-info?videoId=${encodeURIComponent(videoId)}`);
      if (res.ok) {
        const info = await res.json();
        if (info.title) title = info.title;
      }
    } catch {}

    sendWs({
      type: 'queue-add',
      mediaType: 'youtube',
      videoId,
      title,
      playNow,
    });
    ytUrlInput.value = '';
    toast(playNow ? `Playing "${title}"` : `Added "${title}" to queue`, 'success');
  }

  function uploadLocalFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length || !state.roomId) return;
    unlockAudioOnGesture();

    const formData = new FormData();
    formData.append('addedBy', state.myName || 'Guest');
    formData.append('playNow', !state.playback?.activeItemId ? 'true' : 'false');
    for (const f of files) {
      formData.append('files', f);
    }

    uploadProgressBar.classList.remove('hidden');
    uploadStatusLabel.textContent =
      files.length === 1 ? `Uploading "${files[0].name}"...` : `Uploading ${files.length} files...`;
    uploadPercentLabel.textContent = '0%';
    uploadProgressFill.style.width = '0%';

    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/rooms/${encodeURIComponent(state.roomId)}/upload`);

    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) {
        const pct = Math.round((e.loaded / e.total) * 100);
        uploadPercentLabel.textContent = `${pct}%`;
        uploadProgressFill.style.width = `${pct}%`;
      }
    };

    xhr.onload = () => {
      setTimeout(() => uploadProgressBar.classList.add('hidden'), 600);
      if (xhr.status >= 200 && xhr.status < 300) {
        toast(
          files.length === 1
            ? `Shared "${files[0].name}" with the room!`
            : `Shared ${files.length} tracks with the room!`,
          'success'
        );
      } else {
        let errMsg = 'Upload failed';
        try {
          errMsg = JSON.parse(xhr.responseText).error || errMsg;
        } catch {}
        toast(errMsg, 'error');
      }
    };

    xhr.onerror = () => {
      uploadProgressBar.classList.add('hidden');
      toast('Network error while uploading file.', 'error');
    };

    xhr.send(formData);
  }

  function playQueueOffset(delta) {
    if (!state.queue.length) return;
    unlockAudioOnGesture();
    const currentIdx = state.queue.findIndex((q) => q.id === state.playback?.activeItemId);
    const nextIdx =
      currentIdx === -1
        ? 0
        : (currentIdx + delta + state.queue.length) % state.queue.length;
    sendWs({ type: 'queue-play', itemId: state.queue[nextIdx].id });
  }

  function renderQueue() {
    queueCountBadge.textContent = String(state.queue.length);
    if (!state.queue.length) {
      queueList.innerHTML = '<div class="queue-empty">Queue is empty. Add a YouTube link or local song!</div>';
      return;
    }

    queueList.innerHTML = '';
    for (const item of state.queue) {
      const isActive = state.playback?.activeItemId === item.id;
      const el = document.createElement('div');
      el.className = `queue-item${isActive ? ' active' : ''}`;
      el.innerHTML = `
        <span class="queue-type-tag ${item.type === 'youtube' ? 'yt' : 'local'}">
          ${item.type === 'youtube' ? 'YT' : item.isVideo ? 'VID' : 'MP3'}
        </span>
        <div class="queue-item-info">
          <div class="queue-item-title">${escapeHtml(item.title)}</div>
          <div class="queue-item-sub">Added by ${escapeHtml(item.addedBy || 'Someone')}${isActive ? ' • Playing' : ''}</div>
        </div>
        <button type="button" class="queue-remove-btn" title="Remove">✕</button>
      `;
      el.addEventListener('click', (e) => {
        if (e.target.closest('.queue-remove-btn')) return;
        unlockAudioOnGesture();
        sendWs({ type: 'queue-play', itemId: item.id });
      });
      el.querySelector('.queue-remove-btn').addEventListener('click', () => {
        sendWs({ type: 'queue-remove', itemId: item.id });
      });
      queueList.appendChild(el);
    }
  }

  // ================= CHAT & REACTIONS =================
  function appendChatMessage(msg) {
    if (msg.kind === 'system') {
      const div = document.createElement('div');
      div.className = 'chat-system';
      div.textContent = msg.text;
      chatMessages.appendChild(div);
    } else {
      const isSelf = msg.peerId === state.myPeerId;
      const wrap = document.createElement('div');
      wrap.className = `chat-bubble-wrap${isSelf ? ' self' : ''}`;
      const time = new Date(msg.ts || Date.now()).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
      });
      wrap.innerHTML = `
        <div class="chat-meta">${escapeHtml(isSelf ? 'You' : msg.name)} • ${time}</div>
        <div class="chat-bubble">${escapeHtml(msg.text)}</div>
      `;
      chatMessages.appendChild(wrap);
      if (state.activeTab !== 'chat') {
        chatUnreadDot.classList.remove('hidden');
      }
    }
    chatMessages.scrollTop = chatMessages.scrollHeight;
  }

  function spawnFloatingReaction(emoji, name) {
    const el = document.createElement('div');
    el.className = 'floating-emoji';
    el.textContent = emoji;
    el.title = name || '';
    el.style.left = `${12 + Math.random() * 76}%`;
    reactionsLayer.appendChild(el);
    setTimeout(() => el.remove(), 2200);
  }

  // ================= ROOM CONNECTION =================
  function cleanupAllPeers() {
    for (const p of state.peers.values()) {
      p.pc?.close();
      p.stopVoiceMonitor?.();
      p.audioEl?.remove();
    }
    state.peers.clear();
    remoteAudioBin.innerHTML = '';
  }

  function connectToRoom(roomId, name) {
    state.roomId = roomId;
    state.myName = name;
    localStorage.setItem('synclounge_name', name);

    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/ws`);
    state.ws = ws;

    connPill.classList.add('disconnected');
    connLabel.textContent = 'Connecting...';

    ws.onopen = () => {
      connPill.classList.remove('disconnected');
      connLabel.textContent = 'Connected';
      sendWs({
        type: 'join',
        roomId: state.roomId,
        name: state.myName,
        micOn: state.micOn,
        camOn: state.camOn,
      });
    };

    ws.onmessage = async (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }

      switch (msg.type) {
        case 'error':
          toast(msg.message || 'Server error', 'error');
          break;

        case 'joined': {
          state.myPeerId = msg.peerId;
          state.roomId = msg.roomId;
          state.queue = msg.queue || [];

          const newUrl = `${location.origin}/?room=${encodeURIComponent(state.roomId)}`;
          history.replaceState(null, '', `/?room=${encodeURIComponent(state.roomId)}`);
          headerRoomId.textContent = state.roomId;
          inviteUrlInput.value = newUrl;

          lobbyView.classList.add('hidden');
          roomView.classList.remove('hidden');

          cleanupAllPeers();

          for (const p of msg.peers || []) {
            if (p.id !== state.myPeerId) {
              state.peers.set(p.id, {
                ...p,
                pc: null,
                makingOffer: false,
                ignoreOffer: false,
                remoteAudioStream: null,
                remoteVideoStream: null,
                audioEl: null,
                pendingIce: [],
                mutedByMe: false,
                speaking: false,
                iceState: 'checking',
              });
            }
          }

          renderParticipantsGrid();
          renderPeopleList();

          for (const peerId of state.peers.keys()) {
            createPeerConnection(peerId, true);
          }

          chatMessages.innerHTML = '';
          for (const c of msg.chatHistory || []) {
            appendChatMessage(c);
          }

          renderQueue();
          if (msg.playback) {
            applyPlaybackState(msg.playback);
          }
          break;
        }

        case 'peer-joined': {
          const p = msg.peer;
          if (!p || p.id === state.myPeerId) break;
          state.peers.set(p.id, {
            ...p,
            pc: null,
            makingOffer: false,
            ignoreOffer: false,
            remoteAudioStream: null,
            remoteVideoStream: null,
            audioEl: null,
            pendingIce: [],
            mutedByMe: false,
            speaking: false,
            iceState: 'checking',
          });
          renderParticipantsGrid();
          renderPeopleList();
          break;
        }

        case 'peer-left': {
          const p = state.peers.get(msg.peerId);
          if (p) {
            p.pc?.close();
            p.stopVoiceMonitor?.();
            p.audioEl?.remove();
            state.peers.delete(msg.peerId);
            renderParticipantsGrid();
            renderPeopleList();
          }
          break;
        }

        case 'peer-media-status': {
          const p = state.peers.get(msg.peerId);
          if (p) {
            p.micOn = Boolean(msg.micOn);
            p.camOn = Boolean(msg.camOn);
            renderParticipantsGrid();
            renderPeopleList();
          }
          break;
        }

        case 'webrtc-signal':
          await handleWebRtcSignal(msg);
          break;

        case 'chat':
          appendChatMessage(msg.message);
          break;

        case 'reaction':
          spawnFloatingReaction(msg.emoji, msg.name);
          break;

        case 'queue-updated':
          state.queue = msg.queue || [];
          renderQueue();
          break;

        case 'playback-updated':
          applyPlaybackState(msg.playback);
          break;

        default:
          break;
      }
    };

    ws.onclose = () => {
      connPill.classList.add('disconnected');
      connLabel.textContent = 'Disconnected';
    };
  }

  function leaveRoom() {
    if (state.ws) {
      state.ws.close();
      state.ws = null;
    }
    cleanupAllPeers();
    state.myPeerId = null;
    localAudioEl.pause();
    localVideoEl.pause();
    if (state.ytPlayer?.pauseVideo) {
      state.ignoreYtUntil = Date.now() + 800;
      state.ytPlayer.pauseVideo();
    }
    roomView.classList.add('hidden');
    lobbyView.classList.remove('hidden');
    history.replaceState(null, '', '/');
  }

  // ================= EVENT LISTENERS =================
  displayNameInput.addEventListener('input', updateLobbyPreview);
  lobbyMicBtn.addEventListener('click', toggleMic);
  lobbyCamBtn.addEventListener('click', toggleCam);
  micToggleBtn.addEventListener('click', toggleMic);
  camToggleBtn.addEventListener('click', toggleCam);

  createRoomBtn.addEventListener('click', async () => {
    try {
      const res = await fetch('/api/rooms', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const data = await res.json();
      roomCodeInput.value = data.roomId || '';
      toast(`Room ${data.roomId} ready!`, 'success');
    } catch {
      toast('Could not generate room code', 'error');
    }
  });

  joinForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    unlockAudioOnGesture();
    // Prime local media elements inside user gesture for mobile autoplay compatibility
    try {
      localAudioEl.muted = true;
      localAudioEl.play().then(() => localAudioEl.pause()).catch(() => {});
      localAudioEl.muted = false;
      localVideoEl.muted = true;
      localVideoEl.play().then(() => localVideoEl.pause()).catch(() => {});
      localVideoEl.muted = false;
    } catch {}

    const name = displayNameInput.value.trim();
    if (!name) {
      toast('Please enter your name.', 'error');
      return;
    }
    let roomId = roomCodeInput.value.trim().toUpperCase();
    if (!roomId) {
      try {
        const res = await fetch('/api/rooms', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        const data = await res.json();
        roomId = data.roomId;
      } catch {
        toast('Failed to create room.', 'error');
        return;
      }
    }
    connectToRoom(roomId, name);
  });

  leaveRoomBtn.addEventListener('click', leaveRoom);

  const copyInvite = async () => {
    const url = inviteUrlInput.value || location.href;
    try {
      await navigator.clipboard.writeText(url);
      toast('Invite link copied! Share it with friends.', 'success');
    } catch {
      inviteUrlInput.select();
      document.execCommand('copy');
      toast('Invite link copied!', 'success');
    }
  };
  copyLinkBtn.addEventListener('click', copyInvite);
  copyInvitePanelBtn.addEventListener('click', copyInvite);

  resyncBtn.addEventListener('click', () => {
    unlockAudioOnGesture();
    sendWs({ type: 'request-sync' });
    toast('Synced to room time!', 'info', 1800);
  });

  ytForm.addEventListener('submit', (e) => {
    e.preventDefault();
    addYouTubeMedia(true);
  });
  ytQueueBtn.addEventListener('click', () => addYouTubeMedia(false));

  uploadLocalBtn.addEventListener('click', () => localFileInput.click());
  emptyUploadBtn.addEventListener('click', () => localFileInput.click());
  localFileInput.addEventListener('change', (e) => {
    uploadLocalFiles(e.target.files);
    e.target.value = '';
  });

  // Drag & drop local songs/videos onto the stage
  let dragDepth = 0;
  mediaStage.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragDepth++;
    dropOverlay.classList.remove('hidden');
  });
  mediaStage.addEventListener('dragover', (e) => e.preventDefault());
  mediaStage.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dropOverlay.classList.add('hidden');
  });
  mediaStage.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    dropOverlay.classList.add('hidden');
    if (e.dataTransfer?.files?.length) {
      uploadLocalFiles(e.dataTransfer.files);
    }
  });

  localPrevBtn.addEventListener('click', () => playQueueOffset(-1));
  localNextBtn.addEventListener('click', () => playQueueOffset(1));
  queuePrevBtn.addEventListener('click', () => playQueueOffset(-1));
  queueNextBtn.addEventListener('click', () => playQueueOffset(1));
  queuePlayAllBtn.addEventListener('click', () => {
    if (!state.queue.length) {
      toast('Add songs or YouTube links first!', 'info');
      return;
    }
    unlockAudioOnGesture();
    sendWs({ type: 'queue-play', itemId: state.queue[0].id });
    toast('Auto-playing full queue for everyone!', 'success');
  });

  chatForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = chatInput.value.trim();
    if (!text) return;
    sendWs({ type: 'chat', text });
    chatInput.value = '';
  });

  document.querySelectorAll('.react-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      sendWs({ type: 'reaction', emoji: btn.dataset.emoji });
    });
  });

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.tab;
      state.activeTab = target;
      document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${target}`));
      if (target === 'chat') {
        chatUnreadDot.classList.add('hidden');
      }
    });
  });

  // ================= INIT =================
  const savedName = localStorage.getItem('synclounge_name');
  if (savedName) displayNameInput.value = savedName;

  const urlRoom = new URLSearchParams(location.search).get('room');
  if (urlRoom) {
    roomCodeInput.value = urlRoom.toUpperCase();
  }
  updateLobbyPreview();
  updateMediaButtonsUI();
})();
