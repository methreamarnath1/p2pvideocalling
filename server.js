/**
 * Signaling server for the WebRTC P2P video calling app.
 *
 * This server does NOT touch any audio/video/data — it only relays small
 * JSON messages (room join/leave, SDP offers/answers, ICE candidates)
 * between the two browsers so they can negotiate a direct P2P connection.
 * Once that connection is up, video/audio flows browser-to-browser.
 */

const express = require('express');
const http = require('http');
const { WebSocketServer } = require('ws');
const path = require('path');
const crypto = require('crypto');

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server });

app.use(express.static(path.join(__dirname, 'public')));

// room code -> Map(clientId -> ws)
const rooms = new Map();

function send(ws, msg) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}

function roomPeerCount(room) {
  return rooms.has(room) ? rooms.get(room).size : 0;
}

wss.on('connection', (ws) => {
  const clientId = crypto.randomUUID();
  let currentRoom = null;

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return; // ignore malformed messages
    }

    switch (msg.type) {
      case 'join': {
        const room = String(msg.room || '').trim();
        if (!room) return send(ws, { type: 'error', message: 'Room code required' });

        if (!rooms.has(room)) rooms.set(room, new Map());
        const peers = rooms.get(room);

        // This demo caps rooms at 2 peers (1:1 call). Remove this check
        // and broadcast to all peers instead of "the other peer" to turn
        // it into a mesh group call.
        if (peers.size >= 2) {
          return send(ws, { type: 'room-full', room });
        }

        currentRoom = room;
        peers.set(clientId, ws);

        // Tell the newcomer who is already in the room (so it knows
        // whether it should create the offer or wait for one).
        const existingPeerId = [...peers.keys()].find((id) => id !== clientId);
        send(ws, {
          type: 'joined',
          room,
          selfId: clientId,
          initiator: peers.size === 1, // first one in creates the offer once #2 arrives
          peerPresent: Boolean(existingPeerId),
        });

        // Tell the existing peer someone joined.
        if (existingPeerId) {
          send(peers.get(existingPeerId), { type: 'peer-joined', peerId: clientId });
        }
        break;
      }

      case 'signal': {
        // Relay SDP offers/answers and ICE candidates to the other peer(s) in the room.
        if (!currentRoom || !rooms.has(currentRoom)) return;
        const peers = rooms.get(currentRoom);
        for (const [id, peerWs] of peers) {
          if (id !== clientId) {
            send(peerWs, { type: 'signal', from: clientId, data: msg.data });
          }
        }
        break;
      }

      case 'leave': {
        cleanup();
        break;
      }

      default:
        break;
    }
  });

  ws.on('close', cleanup);
  ws.on('error', cleanup);

  function cleanup() {
    if (!currentRoom || !rooms.has(currentRoom)) return;
    const peers = rooms.get(currentRoom);
    peers.delete(clientId);
    for (const [, peerWs] of peers) {
      send(peerWs, { type: 'peer-left', peerId: clientId });
    }
    if (peers.size === 0) rooms.delete(currentRoom);
    currentRoom = null;
  }
});

const PORT = process.env.PORT || 3000;
// Bind explicitly to 0.0.0.0 so hosting platforms (Render, etc.) can route
// public traffic to this container.
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Signaling server + client listening on port ${PORT}`);
});
