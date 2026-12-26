'use strict';
// Sends events to local fans, and to other instances through Redis pub/sub when REDIS_URL is set.
const net = require('node:net');
const tls = require('node:tls');
const crypto = require('node:crypto');
const config = require('./config');
const hub = require('./ws');

const CHANNEL = 'krikbuzz';
const me = crypto.randomUUID();
let publisher = null;

const resp = (...args) => `*${args.length}\r\n${args.map((a) => `$${Buffer.byteLength(a)}\r\n${a}\r\n`).join('')}`;

function connect(url, onReady, onData) {
  const u = new URL(url);
  const opts = { host: u.hostname, port: Number(u.port || 6379), servername: u.hostname };
  const ready = () => {
    if (u.password) socket.write(resp('AUTH', ...(u.username ? [decodeURIComponent(u.username)] : []), decodeURIComponent(u.password)));
    onReady(socket);
  };
  const socket = u.protocol === 'rediss:' ? tls.connect(opts, ready) : net.connect(opts, ready);
  socket.on('data', onData);
  socket.on('error', (err) => console.error('redis:', err.message));
  socket.on('close', () => setTimeout(() => connect(url, onReady, onData), 1000));
}

// Parse complete RESP values out of a buffer. Returns [value, nextOffset] or null if incomplete.
function parse(buf, at = 0) {
  const end = buf.indexOf('\r\n', at);
  if (end < 0) return null;
  const type = String.fromCharCode(buf[at]);
  const line = buf.toString('utf8', at + 1, end);
  let next = end + 2;
  if (type === '$') {
    const len = Number(line);
    if (len < 0) return [null, next];
    if (buf.length < next + len + 2) return null;
    return [buf.toString('utf8', next, next + len), next + len + 2];
  }
  if (type === '*') {
    const items = [];
    for (let i = 0; i < Number(line); i += 1) {
      const item = parse(buf, next);
      if (!item) return null;
      items.push(item[0]);
      next = item[1];
    }
    return [items, next];
  }
  return [line, next];
}

function local({ matchId, message }) {
  if (message.type === 'ball') hub.deliverBalls(matchId);
  else hub.broadcast(matchId, message);
}

function publish(matchId, message) {
  local({ matchId, message });
  if (publisher?.writable) {
    // For balls only a signal is sent: each instance reads the ball from the shared database.
    const slim = message.type === 'ball' ? { type: 'ball' } : message;
    publisher.write(resp('PUBLISH', CHANNEL, JSON.stringify({ from: me, matchId, message: slim })));
  }
}

function start() {
  if (!config.redisUrl) return;
  connect(config.redisUrl, (s) => { publisher = s; }, () => {});
  let pending = Buffer.alloc(0);
  connect(config.redisUrl, (s) => { pending = Buffer.alloc(0); s.write(resp('SUBSCRIBE', CHANNEL)); }, (chunk) => {
    pending = Buffer.concat([pending, chunk]);
    let item;
    while ((item = parse(pending))) {
      pending = pending.subarray(item[1]);
      const [kind, , payload] = Array.isArray(item[0]) ? item[0] : [];
      if (kind !== 'message') continue;
      const event = JSON.parse(payload);
      if (event.from !== me) local(event);
    }
  });
  // Safety net if a Redis message is lost.
  setInterval(() => hub.deliverBalls('demo'), 1000).unref();
}

module.exports = { publish, start, parse };
