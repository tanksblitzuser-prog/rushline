// Chiziq Poyga: statik server + multiplayer WebSocket (/ws). Qo'shimcha paket kerak emas.
const http = require('http'), fs = require('fs'), path = require('path'), zlib = require('zlib'), crypto = require('crypto');
const PORT = process.env.PORT || 3000;
const html = fs.readFileSync(path.join(__dirname, 'public', 'index.html'));
const gz = zlib.gzipSync(html, { level: 9 });

const server = http.createServer((req, res) => {
  try { handle(req, res); } catch (e) { try { res.writeHead(500); res.end('xato'); } catch (x) {} }
});
function handle(req, res) {
  const url = (req.url || '/').split('?')[0];
  if (url === '/healthz') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok'); }
  const ST = { '/manifest.webmanifest': 'application/manifest+json', '/icon-192.png': 'image/png', '/icon-512.png': 'image/png', '/sw.js': 'text/javascript' };
  if (ST[url]) { const f = path.join(__dirname, 'public', url.slice(1)); res.writeHead(200, { 'Content-Type': ST[url], 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' }); return fs.createReadStream(f).pipe(res); }
  if (url.startsWith('/models/')) {
    let n; try { n = path.basename(decodeURIComponent(url)); } catch (e) { res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Noto\'g\'ri URL'); }
    const f = path.join(__dirname, 'public', 'models', n);
    if (!/^[\w.\-]+\.glb$/.test(n) || !fs.existsSync(f)) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Topilmadi'); }
    res.writeHead(200, { 'Content-Type': 'model/gltf-binary', 'Cache-Control': 'public, max-age=86400', 'Content-Length': fs.statSync(f).size, 'X-Content-Type-Options': 'nosniff' });
    return fs.createReadStream(f).pipe(res);
  }
  if (url !== '/' && url !== '/index.html') { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Topilmadi'); }
  const h = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', Vary: 'Accept-Encoding' };
  if (/\bgzip\b/.test(req.headers['accept-encoding'] || '')) { h['Content-Encoding'] = 'gzip'; res.writeHead(200, h); return res.end(gz); }
  res.writeHead(200, h); res.end(html);
}
process.on('uncaughtException', e => console.error('uncaught:', e && e.message));
process.on('unhandledRejection', e => console.error('unhandled:', e && e.message));

// ---------- WebSocket (RFC 6455) + xonalar, server tekshiruvi ----------
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11', MAXC = 160, MAXIP = +process.env.MAXIP || 10, MAXMSG = 8192, MAXROOMS = 200;
const ROOM_MAX = 8, GRACE = 30000, HIDE = 8000, CD = 7, RACE_MAX = 20 * 60 * 1000;
const TOPS = [38, 39, 40, 41, 43, 60, 78, 95, 110];            // mashina top tezliklari (CARS bilan bir xil)
const capOf = car => TOPS[car] * 1.6 + 25;                      // ruxsat etilgan eng katta tezlik (nitro/modlar bilan)
const players = new Map(), rooms = new Map(), ipCount = new Map(); let nextId = 1, dirty = false;
const isNum = v => typeof v === 'number' && Number.isFinite(v);
const rnd = n => crypto.randomBytes(n).toString('hex');

function frame(op, buf) {
  const n = buf.length; let head;
  if (n < 126) head = Buffer.from([0x80 | op, n]);
  else if (n < 65536) { head = Buffer.alloc(4); head[0] = 0x80 | op; head[1] = 126; head.writeUInt16BE(n, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x80 | op; head[1] = 127; head.writeBigUInt64BE(BigInt(n), 2); }
  return Buffer.concat([head, buf]);
}
const sendC = (cn, obj) => { if (cn && !cn.dead) try { cn.sock.write(frame(1, Buffer.from(JSON.stringify(obj)))); } catch (e) { closeConn(cn); } };
const send = (pl, obj) => sendC(pl.conn, obj);
function closeConn(cn) {
  if (cn.dead) return; cn.dead = true;
  const n = (ipCount.get(cn.ip) || 1) - 1; if (n > 0) ipCount.set(cn.ip, n); else ipCount.delete(cn.ip);
  try { cn.sock.destroy(); } catch (e) {}
  const pl = cn.pl; if (pl && pl.conn === cn) { pl.conn = null; pl.dcAt = Date.now(); dirty = true; }
}

// ---- xonalar ----
const visible = (pl, now) => !pl.dcAt || now - pl.dcAt < HIDE;
function roomMembers(r) { return r.members.map(id => players.get(id)).filter(Boolean); }
function leaveRoom(pl) {
  const r = pl.room && rooms.get(pl.room); pl.room = null; pl.lastS = null; pl.p.s = null; pl.p.oil = null;
  if (!r) return;
  r.members = r.members.filter(id => id !== pl.id); r.fin.delete(pl.id);
  if (!r.members.length) { rooms.delete(r.code); return; }
  if (r.host === pl.id) migrate(r);
  dirty = true;
}
function migrate(r) {            // host migration: eng eski ko'rinadigan a'zo
  const now = Date.now(), nh = roomMembers(r).find(p => visible(p, now));
  if (nh) { r.host = nh.id; r.out = []; dirty = true; if (nh.conn) send(nh, { t: 'host', code: r.code }); }
}
function newRoom(pl, pub) {
  let code; do { code = String(100000 + crypto.randomInt(900000)); } while (rooms.has(code));
  const r = { code, host: pl.id, members: [pl.id], pub: !!pub, cfg: null, out: [], rid: 0, st: 'lobby', start: 0, fin: new Map(), created: Date.now() };
  rooms.set(code, r); pl.room = code; return r;
}

function validCfg(r, c, hostId) {
  if (!c || typeof c !== 'object' || !isNum(c.rid)) return null;
  const ids = new Set(roomMembers(r).map(p => p.id));
  if (!Array.isArray(c.order) || c.order.length < 2 || c.order.length > ROOM_MAX || !c.order.every(x => typeof x === 'string' && ids.has(x)) || !c.order.includes(hostId)) return null;
  const trk = c.trk === null || c.trk === undefined ? null : c.trk;
  if (trk !== null && !(Number.isInteger(trk) && trk >= 0 && trk < 60)) return null;
  let p = null;
  if (trk === null) { if (!Array.isArray(c.p) || c.p.length < 40 || c.p.length > 520 || !c.p.every(isNum)) return null; p = c.p.map(v => Math.max(0, Math.min(600, Math.round(v)))); }
  const laps = Math.floor(c.laps); if (!(laps >= 1 && laps <= 6)) return null;
  const mode = ['race', 'kd', 'tt', 'champ'].includes(c.mode) ? c.mode : 'race';
  const kdt = [20, 30, 45, 60].includes(c.kdt) ? c.kdt : 30;
  return { rid: Math.floor(c.rid), trk, p, laps, mode, kdt, order: c.order.slice() };
}
function validS(s, pl, r, now) {   // [rid,x,z,h,vx,vz,y,prog,boost,drift,gas,br,st,ft]
  if (!Array.isArray(s) || s.length !== 14 || !s.every(isNum) || s[0] !== r.rid || r.st !== 'racing') return null;
  s = s.slice(); const cap = capOf(pl.p.car);
  for (let i = 1; i <= 7; i++) if (Math.abs(s[i]) > 20000) return null;
  const sp = Math.hypot(s[4], s[5]);
  if (sp > cap) { pl.viol += 1; const k = cap / sp; s[4] *= k; s[5] *= k; }
  const L = pl.lastS;
  if (L && L.rid === r.rid) { const dt = Math.max(.02, (now - L.t) / 1000), d = Math.hypot(s[1] - L.x, s[2] - L.z); if (d > cap * dt * 1.6 + 60) pl.viol += 1; }
  pl.lastS = { rid: r.rid, t: now, x: s[1], z: s[2] };
  if (!(s[7] >= 0)) s[7] = 0;
  // poyga vaqti: server o'lchaydi (soxta tez natija mumkin emas)
  if (s[13] > 0) {
    if (!r.fin.has(pl.id)) {
      const srv = (now - r.start) / 1000 - CD; let ft = s[13];
      if (ft < 5 || ft < srv - 4) { pl.viol += 3; ft = Math.max(5, srv); }
      r.fin.set(pl.id, Math.round(ft * 100) / 100);
    }
    s[13] = r.fin.get(pl.id);
  } else if (r.fin.has(pl.id)) s[13] = r.fin.get(pl.id);
  for (const i of [8, 9]) s[i] = s[i] ? 1 : 0;
  s[12] = Math.max(-1, Math.min(1, s[12]));
  return s;
}
function validOil(o) {
  if (!Array.isArray(o)) return null;
  return o.slice(0, 4).filter(a => Array.isArray(a) && a.length === 5 && a.every(isNum));
}

function onPresence(pl, p, now) {
  if (p.car !== undefined && Number.isInteger(p.car) && p.car >= 0 && p.car < TOPS.length) pl.p.car = p.car;
  if (p.m !== undefined) { if (p.m === null || (Array.isArray(p.m) && p.m.length <= 24 && JSON.stringify(p.m).length < 400 && p.m.every(v => isNum(v) || (typeof v === 'string' && v.length <= 9)))) pl.p.m = p.m; }
  const r = pl.room && rooms.get(pl.room); if (!r) return;
  if ('s' in p) { if (p.s === null) pl.p.s = null; else { const s = validS(p.s, pl, r, now); if (s) pl.p.s = s; } }
  if ('oil' in p) { const o = validOil(p.oil); pl.p.oil = o; }
  if (r.host === pl.id) {
    if (p.cfg && typeof p.cfg === 'object') {
      if (r.st === 'racing' && now - r.start < 3000) return;
      const c = validCfg(r, p.cfg, pl.id);
      if (c) { r.cfg = c; r.rid = c.rid; r.st = 'racing'; r.start = now; r.out = []; r.fin = new Map(); for (const m of roomMembers(r)) { m.p.s = null; m.p.oil = null; m.lastS = null; } }
      else send(pl, { t: 'err', e: "Noto'g'ri poyga sozlamasi" });
    }
    if (Array.isArray(p.out)) { const ids = new Set(r.members); r.out = p.out.filter(x => typeof x === 'string' && ids.has(x)).slice(0, ROOM_MAX); }
  }
}

function onMessage(cn, text) {
  const now = Date.now(); if (now - cn.win > 1000) { cn.win = now; cn.cnt = 0; } if (++cn.cnt > 80) return;
  let m; try { m = JSON.parse(text); } catch (e) { return; }
  if (!m || typeof m !== 'object' || typeof m.t !== 'string') return;
  if (m.t === 'k') return;
  if (!cn.pl) {                                      // birinchi xabar: hello yoki re (reconnect)
    if (m.t === 're' && typeof m.token === 'string') {
      const old = [...players.values()].find(p => p.token === m.token && p.id === m.id);
      if (old && old.dcAt && now - old.dcAt < GRACE) {
        if (old.conn) closeConn(old.conn);
        old.conn = cn; cn.pl = old; old.dcAt = 0; dirty = true;
        send(old, { t: 'hi', id: old.id, token: old.token, re: 1 });
        const r = old.room && rooms.get(old.room); if (r) send(old, { t: 'room', code: r.code, host: r.host === old.id });
        return;
      }
    }
    const pl = { id: 'p' + (nextId++), token: rnd(12), conn: cn, room: null, p: { car: 0, m: null, s: null, oil: null }, dcAt: 0, viol: 0, lastS: null, lastMk: 0 };
    players.set(pl.id, pl); cn.pl = pl; send(pl, { t: 'hi', id: pl.id, token: pl.token }); dirty = true; return;
  }
  const pl = cn.pl;
  switch (m.t) {
    case 'p': if (m.p && typeof m.p === 'object') { onPresence(pl, m.p, now); dirty = true; } break;
    case 'mk': {
      if (now - pl.lastMk < 2000) { send(pl, { t: 'err', e: 'Biroz kuting' }); break; }
      if (rooms.size >= MAXROOMS) { send(pl, { t: 'err', e: 'Serverda xonalar to\'la' }); break; }
      pl.lastMk = now; leaveRoom(pl); const r = newRoom(pl, !!m.pub); send(pl, { t: 'room', code: r.code, host: true }); dirty = true; break;
    }
    case 'jn': {
      const r = typeof m.code === 'string' && /^\d{4,6}$/.test(m.code) ? rooms.get(m.code) : null;
      if (!r) { send(pl, { t: 'err', e: 'Xona topilmadi' }); break; }
      if (pl.room === r.code) { send(pl, { t: 'room', code: r.code, host: r.host === pl.id }); break; }
      if (r.members.length >= ROOM_MAX) { send(pl, { t: 'err', e: "Xona to'la (8/8)" }); break; }
      if (r.st === 'racing') { send(pl, { t: 'err', e: 'Poyga ketmoqda, kuting' }); break; }
      leaveRoom(pl); r.members.push(pl.id); pl.room = r.code; send(pl, { t: 'room', code: r.code, host: r.host === pl.id }); dirty = true; break;
    }
    case 'lv': leaveRoom(pl); break;
    case 'ls': {
      const list = [...rooms.values()].filter(r => r.pub && r.st === 'lobby' && r.members.length < ROOM_MAX).slice(0, 30).map(r => ({ code: r.code, n: r.members.length, max: ROOM_MAX }));
      send(pl, { t: 'rooms', list }); break;
    }
  }
}

function parse(cn) {
  for (;;) {
    const b = cn.buf; if (b.length < 2) return;
    const op = b[0] & 15, fin = b[0] & 128, masked = b[1] & 128; let len = b[1] & 127, off = 2;
    if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); off = 4; }
    else if (len === 127) { if (b.length < 10) return; const big = b.readBigUInt64BE(2); if (big > BigInt(MAXMSG)) return closeConn(cn); len = Number(big); off = 10; }
    if (!masked || len > MAXMSG) return closeConn(cn);
    if (b.length < off + 4 + len) return;
    const mask = b.subarray(off, off + 4), data = Buffer.from(b.subarray(off + 4, off + 4 + len));
    for (let i = 0; i < len; i++) data[i] ^= mask[i & 3];
    cn.buf = b.subarray(off + 4 + len);
    if (op === 8) { try { cn.sock.write(frame(8, Buffer.alloc(0))); } catch (e) {} return closeConn(cn); }
    if (op === 9) { try { cn.sock.write(frame(10, data)); } catch (e) {} continue; }
    if (op === 10) continue;
    if (op === 1 || op === 0) {
      cn.msg = op === 1 ? data : Buffer.concat([cn.msg || Buffer.alloc(0), data]);
      if (cn.msg.length > MAXMSG) return closeConn(cn);
      if (fin) { const t = cn.msg.toString('utf8'); cn.msg = null; try { onMessage(cn, t); } catch (e) { console.error('msg xato:', e.message); } }
    }
  }
}

server.on('upgrade', (req, sock) => {
  const key = req.headers['sec-websocket-key'], url = (req.url || '').split('?')[0];
  const origin = req.headers.origin; let okOrigin = true;
  const allow = (process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);   // itch.io kabi boshqa originlar uchun
  if (origin) { try { const u = new URL(origin); okOrigin = u.host === req.headers.host || allow.includes(u.origin) || allow.includes(u.host) || allow.some(a => a.startsWith('*.') && u.host.endsWith(a.slice(1))); } catch (e) { okOrigin = false; } }
  const ip = ((req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || sock.remoteAddress || '?';
  if (url !== '/ws' || !key || !okOrigin || players.size >= MAXC || (ipCount.get(ip) || 0) >= MAXIP) { sock.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
  const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
  sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  sock.setNoDelay(true);
  ipCount.set(ip, (ipCount.get(ip) || 0) + 1);
  const cn = { sock, ip, buf: Buffer.alloc(0), msg: null, win: 0, cnt: 0, dead: false, alive: true, pl: null };
  sock.on('data', d => { cn.alive = true; cn.buf = Buffer.concat([cn.buf, d]); if (cn.buf.length > MAXMSG * 2) return closeConn(cn); parse(cn); });
  sock.on('close', () => closeConn(cn)); sock.on('error', () => closeConn(cn));
  setTimeout(() => { if (!cn.pl) closeConn(cn); }, 10000);        // hello yubormagan ulanish yopiladi
});

// 20 marta/soniya: faqat o'z xonasidagilarga yuboradi
setInterval(() => {
  if (!dirty) return; dirty = false; const now = Date.now();
  for (const r of rooms.values()) {
    const mem = roomMembers(r), vis = mem.filter(p => visible(p, now));
    const list = vis.map(x => ({ peer: x.id, presence: { g: 'cp', code: r.code, host: r.host === x.id, car: x.p.car, m: x.p.m, cfg: r.host === x.id ? r.cfg : null, s: x.p.s, oil: x.p.oil, out: r.host === x.id ? r.out : null, rt: r.st === 'racing' ? Math.round((now - r.start) / 100) / 10 : null } }));
    for (const p of vis) if (p.conn) send(p, { t: 'peers', list });
  }
  for (const p of players.values()) if (!p.room && p.conn) send(p, { t: 'peers', list: [{ peer: p.id, presence: {} }] });
}, 50);

// har soniya: uzilganlar, host migration, poyga yakuni, buzg'unchilar
setInterval(() => {
  const now = Date.now();
  for (const p of [...players.values()]) {
    if (p.viol > 0) p.viol = Math.max(0, p.viol - .5);
    if (p.viol >= 25) { send(p, { t: 'err', e: 'Qoidabuzarlik: xonadan chiqarildingiz' }); leaveRoom(p); p.viol = 0; continue; }
    if (p.dcAt && now - p.dcAt > GRACE) { leaveRoom(p); players.delete(p.id); dirty = true; }
  }
  for (const r of [...rooms.values()]) {
    const hp = players.get(r.host);
    if (!hp || !visible(hp, now)) { migrate(r); }
    if (r.st === 'racing') {
      const mem = r.cfg ? r.cfg.order.filter(id => r.members.includes(id)) : [];
      const done = mem.length === 0 || mem.every(id => r.fin.has(id) || !visible(players.get(id) || { dcAt: 1 }, now));
      if (now - r.start > RACE_MAX || (done && r.fin.size && now - r.start > 15000)) { r.st = 'lobby'; r.cfg = null; for (const p of roomMembers(r)) { p.p.s = null; p.p.oil = null; } dirty = true; }
    }
    if (!roomMembers(r).length) rooms.delete(r.code);
  }
}, 1000);
// ulanishni tirik tutish (Render ~55 s jim ulanishni uzadi)
setInterval(() => { for (const p of players.values()) { const cn = p.conn; if (!cn) continue; if (!cn.alive) { closeConn(cn); continue; } cn.alive = false; try { cn.sock.write(frame(9, Buffer.alloc(0))); } catch (e) { closeConn(cn); } } }, 25000);

server.listen(PORT, '0.0.0.0', () => console.log('Chiziq Poyga ishlayapti: port ' + PORT));
