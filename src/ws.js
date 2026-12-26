'use strict';
// Minimal server-side WebSocket (RFC 6455): server -> client text, plus ping/pong/close.
const crypto = require('node:crypto');
const match = require('./match');

const rooms = new Map(); // matchId -> Set of clients

function frame(payload, opcode = 0x1) {
  const data = Buffer.from(payload);
  let head;
  if (data.length < 126) head = Buffer.from([0x80 | opcode, data.length]);
  else if (data.length < 65536) { head = Buffer.from([0x80 | opcode, 126, 0, 0]); head.writeUInt16BE(data.length, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x80 | opcode; head[1] = 127; head.writeBigUInt64BE(BigInt(data.length), 2); }
  return Buffer.concat([head, data]);
}

function drop(client) {
  rooms.get(client.matchId)?.delete(client);
  client.socket.destroy();
}

function write(client, buf) {
  if (client.socket.destroyed) return drop(client);
  if (client.socket.writableLength > 4e6) return drop(client); // too slow: it reconnects with ?since=
  client.socket.write(buf);
}

// Balls are always read from the database after client.lastSeq, so there are no gaps or duplicates.
function deliverBalls(matchId) {
  const cache = new Map();
  for (const client of rooms.get(matchId) || []) {
    if (!cache.has(client.lastSeq)) {
      const balls = match.ballsSince(matchId, client.lastSeq);
      cache.set(client.lastSeq, { buf: Buffer.concat(balls.map((b) => frame(JSON.stringify(b)))), last: balls.at(-1)?.seq });
    }
    const { buf, last } = cache.get(client.lastSeq);
    if (last) { write(client, buf); client.lastSeq = last; }
  }
}

function broadcast(matchId, message) {
  const buf = frame(JSON.stringify(message));
  for (const client of rooms.get(matchId) || []) write(client, buf);
}

function upgrade(req, socket) {
  socket.on('error', () => socket.destroy());
  const url = new URL(req.url, 'http://x');
  const matchId = url.searchParams.get('matchId');
  const key = req.headers['sec-websocket-key'];
  if (url.pathname !== '/ws' || !key || !match.getMatch(matchId)) return socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
  const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  socket.setNoDelay(true);

  const since = url.searchParams.get('since');
  const client = { socket, matchId, alive: true, lastSeq: since === null ? match.lastSeq(matchId) : Math.max(0, parseInt(since, 10) || 0) };
  if (!rooms.has(matchId)) rooms.set(matchId, new Set());
  rooms.get(matchId).add(client);
  deliverBalls(matchId); // replay runs synchronously, so it always finishes before any live ball

  let pending = Buffer.alloc(0);
  socket.on('data', (chunk) => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 6) {
      const opcode = pending[0] & 0x0f;
      const len = pending[1] & 0x7f;
      if (!(pending[1] & 0x80) || len > 125) return drop(client); // clients only send small control frames
      if (pending.length < 6 + len) return;
      const mask = pending.subarray(2, 6);
      const body = Buffer.from(pending.subarray(6, 6 + len)).map((byte, i) => byte ^ mask[i % 4]);
      pending = pending.subarray(6 + len);
      if (opcode === 0x8) { socket.end(frame(body, 0x8)); rooms.get(matchId).delete(client); return; }
      if (opcode === 0x9) write(client, frame(body, 0xa));
      if (opcode === 0xa) client.alive = true;
    }
  });
  socket.on('error', () => drop(client));
  socket.on('close', () => drop(client));
}

setInterval(() => {
  for (const room of rooms.values()) {
    for (const client of room) {
      if (!client.alive) { drop(client); continue; }
      client.alive = false;
      write(client, frame('', 0x9));
    }
  }
}, 30000).unref();

const watchers = (matchId) => rooms.get(matchId)?.size || 0;

module.exports = { upgrade, broadcast, deliverBalls, watchers };
