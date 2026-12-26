'use strict';
// Usage: npm run load -- https://your-app.example.com 50
const base = (process.argv[2] || 'http://localhost:3000').replace(/\/$/, '');
const clients = Number(process.argv[3] || 50);
const SECONDS = 20;

const arrivals = new Map(); // seq -> arrival times
const seen = Array.from({ length: clients }, () => []);
const sockets = seen.map((list) => {
  const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/ws?matchId=demo`);
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type !== 'ball') return;
    list.push(m.seq);
    arrivals.set(m.seq, [...(arrivals.get(m.seq) || []), performance.now()]);
  };
  ws.onerror = () => console.error('connection error');
  return ws;
});

setTimeout(() => {
  sockets.forEach((s) => s.close());
  // Ignore balls at the edges, when not every client was connected.
  const first = Math.max(...seen.map((l) => l[0] ?? Infinity));
  const last = Math.min(...seen.map((l) => l.at(-1) ?? 0));
  let missed = 0;
  let spread = 0;
  for (let seq = first; seq <= last; seq += 1) {
    const times = arrivals.get(seq) || [];
    missed += clients - times.length;
    if (times.length) spread = Math.max(spread, Math.max(...times) - Math.min(...times));
  }
  const balls = last - first + 1;
  const ok = balls > 0 && missed === 0 && spread < 1000;
  console.log(`${clients} clients, ${Math.max(0, balls)} balls, missed ${missed}, worst spread between clients ${spread.toFixed(0)} ms: ${ok ? 'PASS' : 'FAIL'}`);
  process.exit(ok ? 0 : 1);
}, SECONDS * 1000);
