const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');
const { WebSocketServer, WebSocket } = require('ws');

const PORT = process.env.PORT || 3000;
const UPLOADS_ROOT = path.join(__dirname, 'uploads');
const PUBLIC_DIR = path.join(__dirname, 'public');

if (!fs.existsSync(UPLOADS_ROOT)) {
  fs.mkdirSync(UPLOADS_ROOT, { recursive: true });
}

const app = express();
app.use(express.json({ limit: '2mb' }));
app.use(express.static(PUBLIC_DIR));

/**
 * In-memory room store.
 * roomId -> {
 *   id,
 *   createdAt,
 *   cleanupTimer,
 *   peers: Map<peerId, { id, name, ws, micOn, camOn, joinedAt }>,
 *   queue: Array<{ id, type, title, videoId?, fileId?, url?, mimeType?, isVideo?, size?, addedBy, addedAt }>,
 *   files: Map<fileId, { id, path, originalName, mimeType, size, isVideo }>,
 *   playback: { activeItemId, type, title, videoId, fileUrl, isVideo, isPlaying, position, updatedAt, updatedBy, seq },
 *   chatHistory: Array<{ id, kind, peerId?, name?, text, ts }>
 * }
 */
const rooms = new Map();

const MIME_MAP = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/opus',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
};

function sanitizeRoomId(raw) {
  if (!raw || typeof raw !== 'string') return '';
  return raw.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 24);
}

function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars[crypto.randomInt(0, chars.length)];
  }
  return rooms.has(code) ? generateRoomCode() : code;
}

function getOrCreateRoom(rawRoomId) {
  const roomId = sanitizeRoomId(rawRoomId) || generateRoomCode();
  let room = rooms.get(roomId);
  if (!room) {
    room = {
      id: roomId,
      createdAt: Date.now(),
      cleanupTimer: null,
      peers: new Map(),
      queue: [],
      files: new Map(),
      playback: {
        activeItemId: null,
        type: null,
        title: '',
        videoId: null,
        fileUrl: null,
        isVideo: false,
        isPlaying: false,
        position: 0,
        updatedAt: Date.now(),
        updatedBy: null,
        seq: 0,
      },
      chatHistory: [],
    };
    rooms.set(roomId, room);
  }
  if (room.cleanupTimer) {
    clearTimeout(room.cleanupTimer);
    room.cleanupTimer = null;
  }
  return room;
}

function scheduleRoomCleanup(room) {
  if (room.cleanupTimer) clearTimeout(room.cleanupTimer);
  // Keep empty rooms for 15 minutes so quick refreshes don't lose uploads
  room.cleanupTimer = setTimeout(() => {
    if (room.peers.size === 0) {
      const roomDir = path.join(UPLOADS_ROOT, room.id);
      fs.rm(roomDir, { recursive: true, force: true }, () => {});
      rooms.delete(room.id);
    }
  }, 15 * 60 * 1000);
}

function getLivePosition(playback) {
  if (!playback.activeItemId) return 0;
  if (!playback.isPlaying) return playback.position;
  const elapsed = Math.max(0, (Date.now() - playback.updatedAt) / 1000);
  return playback.position + elapsed;
}

function serializePlayback(room) {
  return {
    ...room.playback,
    position: getLivePosition(room.playback),
    serverTime: Date.now(),
  };
}

function serializePeers(room) {
  return Array.from(room.peers.values()).map((p) => ({
    id: p.id,
    name: p.name,
    micOn: p.micOn,
    camOn: p.camOn,
  }));
}

function sendJson(ws, payload) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function broadcast(room, payload, excludePeerId = null) {
  const raw = JSON.stringify(payload);
  for (const peer of room.peers.values()) {
    if (peer.id !== excludePeerId && peer.ws.readyState === WebSocket.OPEN) {
      peer.ws.send(raw);
    }
  }
}

function pushSystemChat(room, text) {
  const msg = {
    id: crypto.randomUUID(),
    kind: 'system',
    text,
    ts: Date.now(),
  };
  room.chatHistory.push(msg);
  if (room.chatHistory.length > 100) room.chatHistory.shift();
  broadcast(room, { type: 'chat', message: msg });
}

function activateQueueItem(room, item, actorName, autoPlay = true) {
  room.playback = {
    activeItemId: item.id,
    type: item.type,
    title: item.title,
    videoId: item.type === 'youtube' ? item.videoId : null,
    fileUrl: item.type === 'local' ? item.url : null,
    isVideo: Boolean(item.isVideo),
    isPlaying: Boolean(autoPlay),
    position: 0,
    updatedAt: Date.now(),
    updatedBy: actorName || 'Room',
    seq: room.playback.seq + 1,
  };
}

// Multer configuration for local audio/video uploads
const storage = multer.diskStorage({
  destination(req, file, cb) {
    const roomId = sanitizeRoomId(req.params.roomId);
    if (!roomId) return cb(new Error('Invalid room ID'));
    const dir = path.join(UPLOADS_ROOT, roomId);
    fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename(req, file, cb) {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const safeExt = /^[a-z0-9.]+$/i.test(ext) ? ext : '';
    cb(null, `${crypto.randomUUID()}${safeExt}`);
  },
});

const upload = multer({
  storage,
  limits: {
    fileSize: 500 * 1024 * 1024, // 500 MB per file
    files: 20,
  },
  fileFilter(req, file, cb) {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const mime = (file.mimetype || '').toLowerCase();
    if (
      mime.startsWith('audio/') ||
      mime.startsWith('video/') ||
      Object.prototype.hasOwnProperty.call(MIME_MAP, ext)
    ) {
      cb(null, true);
    } else {
      cb(new Error('Unsupported file type. Please upload audio or video files (MP3, WAV, OGG, M4A, FLAC, MP4, WebM).'));
    }
  },
});

// Health & room endpoints
app.get('/api/health', (req, res) => {
  res.json({ ok: true, activeRooms: rooms.size });
});

app.post('/api/rooms', (req, res) => {
  const customId = sanitizeRoomId(req.body?.roomId);
  const room = getOrCreateRoom(customId || generateRoomCode());
  res.json({ roomId: room.id });
});

app.get('/api/rooms/:roomId', (req, res) => {
  const roomId = sanitizeRoomId(req.params.roomId);
  if (!roomId) return res.status(400).json({ error: 'Invalid room ID' });
  const room = rooms.get(roomId);
  res.json({
    roomId,
    exists: Boolean(room),
    peerCount: room ? room.peers.size : 0,
  });
});

// YouTube metadata lookup via oEmbed
app.get('/api/yt-info', async (req, res) => {
  const videoId = String(req.query.videoId || '').trim();
  if (!/^[a-zA-Z0-9_-]{6,20}$/.test(videoId)) {
    return res.status(400).json({ error: 'Invalid YouTube video ID' });
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(
      `https://www.youtube.com/watch?v=${videoId}`
    )}&format=json`;
    const resp = await fetch(oembedUrl, { signal: controller.signal });
    clearTimeout(timer);
    if (!resp.ok) throw new Error('oEmbed lookup failed');
    const data = await resp.json();
    res.json({
      videoId,
      title: data.title || `YouTube (${videoId})`,
      author: data.author_name || '',
      thumbnail: data.thumbnail_url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    });
  } catch {
    res.json({
      videoId,
      title: `YouTube Video (${videoId})`,
      author: '',
      thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    });
  }
});

// Upload local song(s) / video(s) into a room
app.post('/api/rooms/:roomId/upload', (req, res) => {
  const roomId = sanitizeRoomId(req.params.roomId);
  if (!roomId) return res.status(400).json({ error: 'Invalid room ID' });

  upload.array('files', 20)(req, res, (err) => {
    if (err) {
      return res.status(400).json({ error: err.message || 'Upload failed' });
    }
    const uploadedFiles = req.files || [];
    if (uploadedFiles.length === 0) {
      return res.status(400).json({ error: 'No files uploaded' });
    }

    const room = getOrCreateRoom(roomId);
    const addedBy = String(req.body?.addedBy || 'Someone').trim().slice(0, 32) || 'Someone';
    const playNow = req.body?.playNow === 'true' || req.query.playNow === '1';

    const newItems = [];
    for (const file of uploadedFiles) {
      const fileId = crypto.randomUUID();
      const ext = path.extname(file.originalname || '').toLowerCase();
      const mimeType =
        (file.mimetype && file.mimetype !== 'application/octet-stream' && file.mimetype) ||
        MIME_MAP[ext] ||
        'audio/mpeg';
      const isVideo = mimeType.startsWith('video/');
      const cleanTitle = path
        .basename(file.originalname || 'Local Track', ext)
        .replace(/[_]+/g, ' ')
        .trim()
        .slice(0, 120) || 'Local Track';

      const fileRecord = {
        id: fileId,
        path: file.path,
        originalName: file.originalname,
        mimeType,
        size: file.size,
        isVideo,
      };
      room.files.set(fileId, fileRecord);

      const item = {
        id: crypto.randomUUID(),
        type: 'local',
        title: cleanTitle,
        fileId,
        url: `/api/rooms/${room.id}/media/${fileId}`,
        mimeType,
        isVideo,
        size: file.size,
        addedBy,
        addedAt: Date.now(),
      };
      room.queue.push(item);
      newItems.push(item);
    }

    broadcast(room, { type: 'queue-updated', queue: room.queue });

    const shouldAutoActivate = !room.playback.activeItemId || playNow;
    if (shouldAutoActivate && newItems.length > 0) {
      activateQueueItem(room, newItems[0], addedBy, true);
      broadcast(room, {
        type: 'playback-updated',
        playback: serializePlayback(room),
        senderPeerId: null,
      });
    }

    const label =
      newItems.length === 1
        ? `${addedBy} added "${newItems[0].title}" (local ${newItems[0].isVideo ? 'video' : 'song'})`
        : `${addedBy} added ${newItems.length} local tracks`;
    pushSystemChat(room, label);

    res.json({ ok: true, items: newItems });
  });
});

// Stream uploaded local audio/video with full HTTP Range support for seeking
app.get('/api/rooms/:roomId/media/:fileId', (req, res) => {
  const roomId = sanitizeRoomId(req.params.roomId);
  const fileId = String(req.params.fileId || '');
  const room = rooms.get(roomId);
  if (!room) return res.status(404).send('Room not found');

  const fileRecord = room.files.get(fileId);
  if (!fileRecord || !fs.existsSync(fileRecord.path)) {
    return res.status(404).send('Media file not found');
  }

  const stat = fs.statSync(fileRecord.path);
  const fileSize = stat.size;
  const range = req.headers.range;

  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', fileRecord.mimeType);
  res.setHeader('Cache-Control', 'no-store');

  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match) {
      return res.status(416).setHeader('Content-Range', `bytes */${fileSize}`).end();
    }
    const start = match[1] ? parseInt(match[1], 10) : 0;
    const end = match[2] ? Math.min(parseInt(match[2], 10), fileSize - 1) : fileSize - 1;
    if (start >= fileSize || end < start) {
      return res.status(416).setHeader('Content-Range', `bytes */${fileSize}`).end();
    }
    const chunkSize = end - start + 1;
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${fileSize}`,
      'Content-Length': chunkSize,
    });
    fs.createReadStream(fileRecord.path, { start, end }).pipe(res);
  } else {
    res.writeHead(200, {
      'Content-Length': fileSize,
    });
    fs.createReadStream(fileRecord.path).pipe(res);
  }
});

// Fallback to SPA index.html
app.get('*', (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.on('pong', () => {
    ws.isAlive = true;
  });

  let currentRoom = null;
  let currentPeer = null;

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (msg.type === 'join') {
      const room = getOrCreateRoom(msg.roomId);
      if (room.peers.size >= 8) {
        sendJson(ws, { type: 'error', message: 'Room is full (max 8 participants).' });
        return;
      }

      // If this socket was already in a room, clean up first
      if (currentRoom && currentPeer) {
        currentRoom.peers.delete(currentPeer.id);
        broadcast(currentRoom, { type: 'peer-left', peerId: currentPeer.id });
      }

      const peerId = crypto.randomUUID();
      const name = String(msg.name || 'Guest').trim().slice(0, 28) || 'Guest';
      const peer = {
        id: peerId,
        name,
        ws,
        micOn: Boolean(msg.micOn),
        camOn: Boolean(msg.camOn),
        joinedAt: Date.now(),
      };

      currentRoom = room;
      currentPeer = peer;
      room.peers.set(peerId, peer);

      sendJson(ws, {
        type: 'joined',
        peerId,
        roomId: room.id,
        peers: serializePeers(room),
        queue: room.queue,
        playback: serializePlayback(room),
        chatHistory: room.chatHistory,
      });

      broadcast(
        room,
        {
          type: 'peer-joined',
          peer: { id: peer.id, name: peer.name, micOn: peer.micOn, camOn: peer.camOn },
        },
        peerId
      );
      pushSystemChat(room, `${peer.name} joined the room`);
      return;
    }

    if (!currentRoom || !currentPeer) return;

    switch (msg.type) {
      case 'webrtc-signal': {
        const target = currentRoom.peers.get(msg.toPeerId);
        if (target) {
          sendJson(target.ws, {
            type: 'webrtc-signal',
            fromPeerId: currentPeer.id,
            signalType: msg.signalType,
            data: msg.data,
          });
        }
        break;
      }

      case 'media-status': {
        currentPeer.micOn = Boolean(msg.micOn);
        currentPeer.camOn = Boolean(msg.camOn);
        broadcast(
          currentRoom,
          {
            type: 'peer-media-status',
            peerId: currentPeer.id,
            micOn: currentPeer.micOn,
            camOn: currentPeer.camOn,
          },
          currentPeer.id
        );
        break;
      }

      case 'chat': {
        const text = String(msg.text || '').trim().slice(0, 1000);
        if (!text) return;
        const chatMsg = {
          id: crypto.randomUUID(),
          kind: 'chat',
          peerId: currentPeer.id,
          name: currentPeer.name,
          text,
          ts: Date.now(),
        };
        currentRoom.chatHistory.push(chatMsg);
        if (currentRoom.chatHistory.length > 100) currentRoom.chatHistory.shift();
        broadcast(currentRoom, { type: 'chat', message: chatMsg });
        break;
      }

      case 'reaction': {
        const emoji = String(msg.emoji || '').slice(0, 8);
        if (!emoji) return;
        broadcast(currentRoom, {
          type: 'reaction',
          peerId: currentPeer.id,
          name: currentPeer.name,
          emoji,
        });
        break;
      }

      case 'queue-add': {
        if (msg.mediaType !== 'youtube') return;
        const videoId = String(msg.videoId || '').trim();
        if (!/^[a-zA-Z0-9_-]{6,20}$/.test(videoId)) return;
        const title = String(msg.title || `YouTube (${videoId})`).trim().slice(0, 120);
        const item = {
          id: crypto.randomUUID(),
          type: 'youtube',
          title,
          videoId,
          isVideo: true,
          addedBy: currentPeer.name,
          addedAt: Date.now(),
        };
        currentRoom.queue.push(item);
        broadcast(currentRoom, { type: 'queue-updated', queue: currentRoom.queue });

        if (!currentRoom.playback.activeItemId || msg.playNow) {
          activateQueueItem(currentRoom, item, currentPeer.name, true);
          broadcast(currentRoom, {
            type: 'playback-updated',
            playback: serializePlayback(currentRoom),
            senderPeerId: null,
          });
        }
        pushSystemChat(currentRoom, `${currentPeer.name} added "${title}" (YouTube)`);
        break;
      }

      case 'queue-play': {
        const item = currentRoom.queue.find((q) => q.id === msg.itemId);
        if (!item) return;
        activateQueueItem(currentRoom, item, currentPeer.name, true);
        broadcast(currentRoom, {
          type: 'playback-updated',
          playback: serializePlayback(currentRoom),
          senderPeerId: null,
        });
        pushSystemChat(currentRoom, `${currentPeer.name} started playing "${item.title}"`);
        break;
      }

      case 'queue-remove': {
        const idx = currentRoom.queue.findIndex((q) => q.id === msg.itemId);
        if (idx === -1) return;
        const [removed] = currentRoom.queue.splice(idx, 1);
        broadcast(currentRoom, { type: 'queue-updated', queue: currentRoom.queue });

        // If the removed item was active, advance or clear
        if (currentRoom.playback.activeItemId === removed.id) {
          const nextItem = currentRoom.queue[idx] || currentRoom.queue[0] || null;
          if (nextItem) {
            activateQueueItem(currentRoom, nextItem, currentPeer.name, true);
          } else {
            currentRoom.playback = {
              activeItemId: null,
              type: null,
              title: '',
              videoId: null,
              fileUrl: null,
              isVideo: false,
              isPlaying: false,
              position: 0,
              updatedAt: Date.now(),
              updatedBy: currentPeer.name,
              seq: currentRoom.playback.seq + 1,
            };
          }
          broadcast(currentRoom, {
            type: 'playback-updated',
            playback: serializePlayback(currentRoom),
            senderPeerId: null,
          });
        }

        // Delete uploaded file after removing from queue if not active
        if (removed.type === 'local' && removed.fileId) {
          const fileRec = currentRoom.files.get(removed.fileId);
          if (fileRec) {
            currentRoom.files.delete(removed.fileId);
            fs.unlink(fileRec.path, () => {});
          }
        }
        break;
      }

      case 'playback-sync': {
        const pb = currentRoom.playback;
        if (!pb.activeItemId) return;
        if (msg.itemId && msg.itemId !== pb.activeItemId) return;

        const pos = typeof msg.position === 'number' && Number.isFinite(msg.position)
          ? Math.max(0, msg.position)
          : getLivePosition(pb);

        if (msg.action === 'play') {
          pb.isPlaying = true;
          pb.position = pos;
          pb.updatedAt = Date.now();
          pb.updatedBy = currentPeer.name;
          pb.seq += 1;
        } else if (msg.action === 'pause') {
          pb.isPlaying = false;
          pb.position = pos;
          pb.updatedAt = Date.now();
          pb.updatedBy = currentPeer.name;
          pb.seq += 1;
        } else if (msg.action === 'seek') {
          pb.position = pos;
          pb.updatedAt = Date.now();
          pb.updatedBy = currentPeer.name;
          pb.seq += 1;
        } else if (msg.action === 'ended') {
          const idx = currentRoom.queue.findIndex((q) => q.id === pb.activeItemId);
          const nextItem = idx >= 0 && idx + 1 < currentRoom.queue.length ? currentRoom.queue[idx + 1] : null;
          if (nextItem) {
            activateQueueItem(currentRoom, nextItem, 'Auto-Next', true);
            broadcast(currentRoom, {
              type: 'playback-updated',
              playback: serializePlayback(currentRoom),
              senderPeerId: null,
            });
            pushSystemChat(currentRoom, `Up next: "${nextItem.title}"`);
            return;
          } else {
            pb.isPlaying = false;
            pb.position = pos;
            pb.updatedAt = Date.now();
            pb.seq += 1;
          }
        } else {
          return;
        }

        broadcast(
          currentRoom,
          {
            type: 'playback-updated',
            playback: serializePlayback(currentRoom),
            senderPeerId: currentPeer.id,
          },
          currentPeer.id
        );
        break;
      }

      case 'request-sync': {
        sendJson(ws, {
          type: 'playback-updated',
          playback: serializePlayback(currentRoom),
          senderPeerId: null,
        });
        break;
      }

      default:
        break;
    }
  });

  ws.on('close', () => {
    if (currentRoom && currentPeer) {
      currentRoom.peers.delete(currentPeer.id);
      broadcast(currentRoom, { type: 'peer-left', peerId: currentPeer.id });
      pushSystemChat(currentRoom, `${currentPeer.name} left the room`);
      if (currentRoom.peers.size === 0) {
        scheduleRoomCleanup(currentRoom);
      }
    }
  });
});

// Keepalive ping for WebSocket clients
const pingInterval = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    ws.ping();
  }
}, 25000);

wss.on('close', () => clearInterval(pingInterval));

server.listen(PORT, () => {
  console.log(`SyncLounge server running at http://localhost:${PORT}`);
});
