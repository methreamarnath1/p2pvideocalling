(() => {
  'use strict';

  // Public STUN servers help each browser discover its reachable public
  // address so the two peers can find a direct path to each other. Add a
  // TURN server here too if you need calls to work behind strict NATs/
  // corporate firewalls (STUN alone can't traverse those).
  const ICE_SERVERS = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ];

  const el = (id) => document.getElementById(id);

  // Lobby elements
  const lobbyScreen = el('lobby');
  const callScreen = el('call');
  const nameInput = el('displayName');
  const roomInput = el('roomCode');
  const joinBtn = el('joinBtn');
  const genRoomBtn = el('generateRoom');
  const lobbyStatus = el('lobbyStatus');

  // Call elements
  const localVideo = el('localVideo');
  const remoteVideo = el('remoteVideo');
  const remoteEmpty = el('remoteEmpty');
  const remoteLabel = el('remoteLabel');
  const localLabel = el('localLabel');
  const roomLabel = el('roomLabel');
  const connDot = el('connDot');
  const connText = el('connText');
  const signalMeter = el('signalMeter');
  const toggleMicBtn = el('toggleMic');
  const toggleCamBtn = el('toggleCam');
  const hangupBtn = el('hangupBtn');

  let ws = null;
  let pc = null;
  let localStream = null;
  let selfId = null;
  let isInitiator = false;
  let micOn = true;
  let camOn = true;

  // ---------- helpers ----------

  const ADJ = ['amber', 'quiet', 'rapid', 'silver', 'lunar', 'coral', 'violet', 'bold'];
  const NOUN = ['fox', 'harbor', 'signal', 'ridge', 'comet', 'delta', 'maple', 'orbit'];
  function randomRoomCode() {
    const a = ADJ[Math.floor(Math.random() * ADJ.length)];
    const n = NOUN[Math.floor(Math.random() * NOUN.length)];
    const num = Math.floor(Math.random() * 90 + 10);
    return `${a}-${n}-${num}`;
  }
  genRoomBtn.addEventListener('click', () => (roomInput.value = randomRoomCode()));

  function setStatus(msg, isError = false) {
    lobbyStatus.textContent = msg;
    lobbyStatus.style.color = isError ? 'var(--danger)' : 'var(--warn)';
  }

  function setConnUI(state) {
    // state: 'idle' | 'connecting' | 'live' | 'failed'
    connDot.className = 'dot' + (state === 'live' ? ' live' : state === 'connecting' ? ' connecting' : '');
    signalMeter.classList.toggle('active', state === 'live' || state === 'connecting');
    connText.textContent = state;
  }

  function wsUrl() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${location.host}`;
  }

  // ---------- lobby -> join flow ----------

  joinBtn.addEventListener('click', async () => {
    const name = nameInput.value.trim() || 'Guest';
    let room = roomInput.value.trim();
    if (!room) {
      room = randomRoomCode();
      roomInput.value = room;
    }

    joinBtn.disabled = true;
    setStatus('Requesting camera & microphone…');

    try {
      localStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
    } catch (err) {
      setStatus('Could not access camera/microphone: ' + err.message, true);
      joinBtn.disabled = false;
      return;
    }

    localVideo.srcObject = localStream;
    localLabel.textContent = `You (${name})`;

    setStatus('Connecting to signaling server…');
    ws = new WebSocket(wsUrl());

    ws.addEventListener('open', () => {
      ws.send(JSON.stringify({ type: 'join', room, name }));
    });

    ws.addEventListener('message', (ev) => handleSignalingMessage(JSON.parse(ev.data), room, name));

    ws.addEventListener('close', () => {
      if (!callScreen.classList.contains('hidden')) {
        setConnUI('failed');
        connText.textContent = 'disconnected';
      }
    });

    ws.addEventListener('error', () => {
      setStatus('Signaling connection failed. Is the server running?', true);
      joinBtn.disabled = false;
    });
  });

  function handleSignalingMessage(msg, room, name) {
    switch (msg.type) {
      case 'joined': {
        selfId = msg.selfId;
        isInitiator = msg.initiator;
        roomLabel.textContent = room;
        enterCallScreen();
        setConnUI(msg.peerPresent ? 'connecting' : 'idle');
        if (msg.peerPresent) {
          createPeerConnection();
          // Both peers now present: the original room-creator initiates.
          if (isInitiator) makeOffer();
        }
        break;
      }
      case 'room-full': {
        setStatus('That room already has two people in it. Try a different code.', true);
        joinBtn.disabled = false;
        ws.close();
        break;
      }
      case 'peer-joined': {
        setConnUI('connecting');
        remoteEmpty.classList.add('hidden');
        remoteLabel.textContent = 'Connecting…';
        if (!pc) createPeerConnection();
        if (isInitiator) makeOffer();
        break;
      }
      case 'signal': {
        handleSignal(msg.data);
        break;
      }
      case 'peer-left': {
        setConnUI('idle');
        connText.textContent = 'peer left';
        remoteVideo.srcObject = null;
        remoteEmpty.classList.remove('hidden');
        remoteLabel.textContent = 'Waiting for peer…';
        if (pc) { pc.close(); pc = null; }
        break;
      }
      case 'error': {
        setStatus(msg.message, true);
        joinBtn.disabled = false;
        break;
      }
      default:
        break;
    }
  }

  function enterCallScreen() {
    lobbyScreen.classList.add('hidden');
    callScreen.classList.remove('hidden');
  }

  // ---------- WebRTC ----------

  function createPeerConnection() {
    pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });

    localStream.getTracks().forEach((track) => pc.addTrack(track, localStream));

    pc.ontrack = (event) => {
      remoteVideo.srcObject = event.streams[0];
      remoteEmpty.classList.add('hidden');
      remoteLabel.textContent = 'Peer';
    };

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        sendSignal({ kind: 'candidate', candidate: event.candidate });
      }
    };

    pc.onconnectionstatechange = () => {
      const s = pc.connectionState; // new, connecting, connected, disconnected, failed, closed
      if (s === 'connected') setConnUI('live');
      else if (s === 'connecting' || s === 'new') setConnUI('connecting');
      else if (s === 'disconnected' || s === 'failed' || s === 'closed') setConnUI('failed');
    };
  }

  async function makeOffer() {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    sendSignal({ kind: 'offer', sdp: pc.localDescription });
  }

  async function handleSignal(data) {
    if (!pc) createPeerConnection();

    if (data.kind === 'offer') {
      await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      sendSignal({ kind: 'answer', sdp: pc.localDescription });
    } else if (data.kind === 'answer') {
      await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
    } else if (data.kind === 'candidate') {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(data.candidate));
      } catch (err) {
        console.warn('Failed to add ICE candidate', err);
      }
    }
  }

  function sendSignal(data) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'signal', data }));
    }
  }

  // ---------- controls ----------

  toggleMicBtn.addEventListener('click', () => {
    micOn = !micOn;
    localStream.getAudioTracks().forEach((t) => (t.enabled = micOn));
    toggleMicBtn.setAttribute('aria-pressed', String(!micOn));
  });

  toggleCamBtn.addEventListener('click', () => {
    camOn = !camOn;
    localStream.getVideoTracks().forEach((t) => (t.enabled = camOn));
    toggleCamBtn.setAttribute('aria-pressed', String(!camOn));
  });

  hangupBtn.addEventListener('click', () => {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'leave' }));
    if (pc) { pc.close(); pc = null; }
    if (ws) ws.close();
    if (localStream) localStream.getTracks().forEach((t) => t.stop());
    localVideo.srcObject = null;
    remoteVideo.srcObject = null;
    callScreen.classList.add('hidden');
    lobbyScreen.classList.remove('hidden');
    joinBtn.disabled = false;
    setStatus('Call ended.');
  });
})();
