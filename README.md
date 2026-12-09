# SyncLounge

Real-time watch party & music hangout web app where 2–3+ friends can join a room with mic, webcam, live text chat, synced YouTube playback, and shared local songs/videos.

*Developed By Ryu</>*

## Features
- **Multi-user Rooms (WebRTC + WebSockets):** Live microphone & webcam video grid for 2–3+ participants, with mute/cam toggles, speaking indicators, and per-peer mute.
- **Live Text Chat & Reactions:** Real-time room chat with join/leave alerts and floating emoji reactions.
- **Synced YouTube Player:** Paste any YouTube song, movie, or shorts URL to watch together with synced play, pause, seek, and drift correction.
- **Shared Local Songs & Videos:** Drag & drop or upload MP3, WAV, OGG, M4A, FLAC, MP4, or WebM files so everyone in the room hears/watches them in sync with an audio visualizer.
- **Shared Playlist / Queue:** Queue up YouTube links and local tracks together.

## Run Locally
```bash
npm install
npm start
```
Then open `http://localhost:3000`.

## Hosting Notes
Requires a persistent Node.js host with WebSocket and HTTPS support (such as **Render**, **Railway**, **Fly.io**, or a VPS).
