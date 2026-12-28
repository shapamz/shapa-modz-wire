import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { spawn } from 'node:child_process';
import net from 'node:net';
import QRCode from 'qrcode';
import pg from 'pg';
import { DripBridge } from './dripwire.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const dataDir = process.env.DATA_DIR || path.join(root, 'data');
const storePath = path.join(dataDir, 'store.json');
const keyPath = path.join(dataDir, 'admin-key.txt');
const publicDir = path.join(root, 'public');
const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '0.0.0.0';
const sessions = new Map();
const attempts = new Map();
const dripBridge = new DripBridge();
const MAX_BODY = 16 * 1024;
const packages = ['com.dts.freefireth', 'com.dts.freefiremax'];
const pool = process.env.DATABASE_URL ? new pg.Pool({ connectionString: process.env.DATABASE_URL }) : null;

fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
function hashKey(key, salt) { return scryptSync(key, salt, 64).toString('hex'); }
let writeQueue = Promise.resolve();
function save() {
  const snapshot = JSON.stringify(store);
  writeQueue = writeQueue.catch(() => {}).then(async () => {
    if (pool) {
      await pool.query('INSERT INTO shapa_store (id, payload) VALUES (1, $1::jsonb) ON CONFLICT (id) DO UPDATE SET payload = EXCLUDED.payload', [snapshot]);
    } else {
      const tmp = `${storePath}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, snapshot, { mode: 0o600 });
      fs.renameSync(tmp, storePath);
    }
  });
  return writeQueue;
}
let store;
if (pool) {
  await pool.query('CREATE TABLE IF NOT EXISTS shapa_store (id smallint PRIMARY KEY, payload jsonb NOT NULL)');
  const result = await pool.query('SELECT payload FROM shapa_store WHERE id = 1');
  if (result.rows.length) store = result.rows[0].payload;
} else if (fs.existsSync(storePath)) {
  store = JSON.parse(fs.readFileSync(storePath, 'utf8'));
}
if (!store) {
  const key = process.env.ADMIN_KEY || randomBytes(18).toString('base64url');
  const salt = randomBytes(16).toString('hex');
  store = { version: 1, salt, keyHash: hashKey(key, salt), profiles: [] };
  await save();
  if (!process.env.ADMIN_KEY) fs.writeFileSync(keyPath, `${key}\n`, { mode: 0o600 });
}

function reply(res, status, data, headers = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers });
  res.end(body);
}
function fail(res, status, message) { reply(res, status, { error: message }); }
function parseCookies(req) {
  return Object.fromEntries((req.headers.cookie || '').split(';').map(x => x.trim().split('=').slice(0, 2)).filter(x => x.length === 2));
}
function currentSession(req) {
  const id = parseCookies(req).session;
  const session = id && sessions.get(id);
  if (!session) return null;
  if (session.expires < Date.now()) { sessions.delete(id); return null; }
  return session;
}
function authorized(req) { return Boolean(currentSession(req)); }
function failedLogin(ip, record) {
  record.count++;
  if (record.count >= 5) { record.until = Date.now() + 60_000; record.count = 0; }
  attempts.set(ip, record);
}
async function bodyJson(req) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > MAX_BODY) throw Object.assign(new Error('Request is too large'), { status: 413 });
  }
  try { return JSON.parse(body || '{}'); }
  catch { throw Object.assign(new Error('Invalid JSON'), { status: 400 }); }
}
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try { return new URL(origin).host === req.headers.host; }
  catch { return false; }
}
function cleanProfile(input, current = {}) {
  const name = String(input.name ?? current.name ?? '').trim();
  const uri = String(input.uri ?? current.uri ?? '').trim();
  const platform = String(input.platform ?? current.platform ?? 'android');
  const packageId = String(input.packageId ?? current.packageId ?? packages[0]);
  if (!name || name.length > 60) throw Object.assign(new Error('Name must be 1 to 60 characters'), { status: 400 });
  if (!['android', 'ios'].includes(platform)) throw Object.assign(new Error('Unknown platform'), { status: 400 });
  if (!packages.includes(packageId)) throw Object.assign(new Error('Unknown Free Fire package'), { status: 400 });
  if (uri.length > 8192 || !/^(vless|vmess|ss|trojan|socks|hysteria2|hy2):\/\/\S+$/i.test(uri)) {
    throw Object.assign(new Error('Enter a VLESS, VMess, Shadowsocks, Trojan, SOCKS or Hysteria2 link'), { status: 400 });
  }
  return { name, uri, platform, packageId };
}
function publicProfile(profile) {
  const { uri, ...safe } = profile;
  return { ...safe, uri };
}
function subscriptionUrl(req, profile) {
  const scheme = req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';
  return `${scheme}://${req.headers.host}/sub/${profile.token}`;
}
function findProfile(id) { return store.profiles.find(p => p.id === id); }
async function seedVpnProfile(req) {
  const uuid = process.env.VPN_UUID;
  if (!uuid || store.profiles.length) return;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(uuid)) return;
  const domain = String(process.env.PUBLIC_DOMAIN || req.headers.host || '').split(':')[0];
  if (!/^[a-z0-9.-]+$/i.test(domain) || domain === 'localhost') return;
  const uri = `vless://${uuid}@${domain}:443?encryption=none&security=tls&type=ws&host=${domain}&path=%2Fvpn&sni=${domain}#SHAPA%20WIRE`;
  for (const [name, platform] of [['Free Fire / Android', 'android'], ['Free Fire / iPhone', 'ios']]) {
    const secret = process.env.SUBSCRIPTION_SECRET || process.env.ADMIN_KEY;
    const token = secret ? createHmac('sha256', secret).update(`shapa-wire:${platform}:${uuid}`).digest('hex').slice(0, 48) : randomBytes(24).toString('hex');
    store.profiles.push({ id: randomBytes(8).toString('hex'), token, name, uri, platform, packageId: packages[0], createdAt: new Date().toISOString() });
  }
  await save();
}
function startXray() {
  const uuid = process.env.VPN_UUID;
  if (!uuid) return;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(uuid)) throw new Error('VPN_UUID must be a valid UUID');
  const config = { log: { loglevel: 'warning' }, inbounds: [{ listen: '127.0.0.1', port: 10086, protocol: 'vless', settings: { clients: [{ id: uuid }], decryption: 'none' }, streamSettings: { network: 'ws', wsSettings: { path: '/vpn' } } }], outbounds: [{ protocol: 'freedom', tag: 'direct' }] };
  const configPath = path.join(dataDir, 'xray.json');
  fs.writeFileSync(configPath, JSON.stringify(config), { mode: 0o600 });
  const child = spawn(process.env.XRAY_BINARY || '/usr/local/bin/xray', ['run', '-c', configPath], { stdio: 'inherit' });
  child.on('error', error => { console.error('Xray start failed:', error); process.exitCode = 1; server.close(); });
  child.on('exit', code => { console.error('Xray exited:', code); process.exitCode = 1; server.close(); });
  process.on('SIGTERM', () => { child.kill('SIGTERM'); server.close(); });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const method = req.method;
    if (method !== 'GET' && !sameOrigin(req)) return fail(res, 403, 'Cross-origin request rejected');
    if (url.pathname === '/api/health' && method === 'GET') return reply(res, 200, { ok: true });
    if (url.pathname === '/api/me' && method === 'GET') {
      const session = currentSession(req);
      return reply(res, 200, { authorized: Boolean(session), role: session?.role || null, vpnEnabled: session?.role === 'admin' && Boolean(process.env.VPN_UUID), expiresAt: session?.role === 'drip' ? session.licenseExpiresAt : process.env.LICENSE_EXPIRES_AT || null });
    }
    if (url.pathname === '/api/login' && method === 'POST') {
      const ip = req.socket.remoteAddress || 'unknown';
      const record = attempts.get(ip) || { count: 0, until: 0 };
      if (record.until > Date.now()) return fail(res, 429, 'Too many attempts. Try again later');
      const { key } = await bodyJson(req);
      const candidate = hashKey(String(key || ''), store.salt);
      const good = timingSafeEqual(Buffer.from(candidate, 'hex'), Buffer.from(store.keyHash, 'hex'));
      const session = { role: good ? 'admin' : 'drip', expires: Date.now() + 24 * 3600_000, createdAt: new Date().toISOString(), userAgent: String(req.headers['user-agent'] || 'Browser').slice(0, 160) };
      if (!good) {
        if (!/^\d{6,32}$/.test(String(key || ''))) {
          failedLogin(ip, record);
          return fail(res, 401, 'Invalid key');
        }
        let dripState;
        try { dripState = await dripBridge.connect(session, String(key)); }
        catch (error) {
          if (error.status === 401 || error.status === 400) failedLogin(ip, record);
          throw error;
        }
        const licenseExpiry = Date.parse(dripState.me?.expires_at);
        if (!Number.isFinite(licenseExpiry) || licenseExpiry <= Date.now()) {
          failedLogin(ip, record);
          return fail(res, 401, 'Key has expired');
        }
        session.licenseExpiresAt = dripState.me.expires_at;
        session.expires = Math.min(session.expires, licenseExpiry);
      }
      attempts.delete(ip);
      const id = randomBytes(32).toString('hex');
      sessions.set(id, session);
      const maxAge = Math.max(1, Math.floor((session.expires - Date.now()) / 1000));
      return reply(res, 200, { ok: true, role: session.role }, { 'set-cookie': `session=${id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''}` });
    }
    if (url.pathname === '/api/logout' && method === 'POST') {
      sessions.delete(parseCookies(req).session);
      return reply(res, 200, { ok: true }, { 'set-cookie': 'session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' });
    }
    const sub = url.pathname.match(/^\/sub\/([a-f0-9]{48})$/);
    if (sub && method === 'GET') {
      await seedVpnProfile(req);
      const profile = store.profiles.find(p => p.token === sub[1]);
      if (!profile) return fail(res, 404, 'Subscription not found');
      const appRouting = (profile.platform || 'android') === 'android' ? `#per-app-proxy-mode: on\n#per-app-proxy-list-set: ${profile.packageId}\n` : '';
      const text = `#profile-title: SHAPA WIRE - ${profile.name}\n#profile-update-interval: 6\n${appRouting}${profile.uri}\n`;
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      return res.end(text);
    }
    if (url.pathname.startsWith('/api/')) {
      if (!authorized(req)) return fail(res, 401, 'Sign in required');
      const session = currentSession(req);
      if (url.pathname === '/api/drip/connect' && method === 'POST') {
        if (session.role !== 'admin') return fail(res, 403, 'Sign out before changing the key');
        const { key: dripKey } = await bodyJson(req);
        return reply(res, 200, await dripBridge.connect(session, dripKey));
      }
      if (url.pathname === '/api/drip/state' && method === 'GET') {
        return reply(res, 200, await dripBridge.state(session));
      }
      if (url.pathname === '/api/drip/variant' && method === 'PUT') {
        const { variant } = await bodyJson(req);
        return reply(res, 200, await dripBridge.variant(session, variant));
      }
      if (url.pathname === '/api/drip/server' && method === 'PUT') {
        const { region } = await bodyJson(req);
        return reply(res, 200, await dripBridge.server(session, region));
      }
      if (url.pathname === '/api/drip/features' && method === 'PUT') {
        return reply(res, 200, await dripBridge.features(session, await bodyJson(req)));
      }
      if (url.pathname === '/api/drip/qr' && method === 'GET') {
        const config = await dripBridge.authorized(session, '/config');
        if (!config?.deep_link) return fail(res, 404, 'Configuration link not found');
        const svg = await QRCode.toString(config.deep_link, { type: 'svg', margin: 2, width: 240 });
        res.writeHead(200, { 'content-type': 'image/svg+xml; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'", 'x-content-type-options': 'nosniff' });
        return res.end(svg);
      }
      if (url.pathname === '/api/drip/disconnect' && method === 'POST') {
        if (session.role !== 'admin') return fail(res, 403, 'Use the Log out button to leave');
        session.drip = null;
        return reply(res, 200, { connected: false });
      }
      if (url.pathname === '/api/sessions' && method === 'GET') {
        const currentId = parseCookies(req).session;
        const active = session.role === 'admin'
          ? [...sessions].filter(([, item]) => item.expires >= Date.now() && item.role === 'admin')
          : [[currentId, session]];
        return reply(res, 200, { sessions: active.map(([id, session]) => ({ current: id === currentId, createdAt: session.createdAt, expiresAt: new Date(session.expires).toISOString(), userAgent: session.userAgent })) });
      }
      if (url.pathname.startsWith('/api/profiles') && session.role !== 'admin') return fail(res, 403, 'SHAPA WIRE owner access required');
      if (url.pathname === '/api/profiles' && method === 'GET') {
        await seedVpnProfile(req);
        return reply(res, 200, { profiles: store.profiles.map(p => ({ ...publicProfile(p), subscriptionUrl: subscriptionUrl(req, p) })) });
      }
      if (url.pathname === '/api/profiles' && method === 'POST') {
        const fields = cleanProfile(await bodyJson(req));
        const profile = { id: randomBytes(8).toString('hex'), token: randomBytes(24).toString('hex'), ...fields, createdAt: new Date().toISOString() };
        store.profiles.unshift(profile); await save();
        return reply(res, 201, { profile: { ...publicProfile(profile), subscriptionUrl: subscriptionUrl(req, profile) } });
      }
      const match = url.pathname.match(/^\/api\/profiles\/([a-f0-9]{16})(?:\/(qr|rotate))?$/);
      if (match) {
        const profile = findProfile(match[1]);
        if (!profile) return fail(res, 404, 'Config not found');
        if (match[2] === 'qr' && method === 'GET') {
          const svg = await QRCode.toString(subscriptionUrl(req, profile), { type: 'svg', margin: 2, width: 240 });
          res.writeHead(200, { 'content-type': 'image/svg+xml; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'", 'x-content-type-options': 'nosniff' });
          return res.end(svg);
        }
        if (match[2] === 'rotate' && method === 'POST') {
          profile.token = randomBytes(24).toString('hex'); await save();
          return reply(res, 200, { profile: { ...publicProfile(profile), subscriptionUrl: subscriptionUrl(req, profile) } });
        }
        if (!match[2] && method === 'PUT') {
          Object.assign(profile, cleanProfile(await bodyJson(req), profile)); await save();
          return reply(res, 200, { profile: { ...publicProfile(profile), subscriptionUrl: subscriptionUrl(req, profile) } });
        }
        if (!match[2] && method === 'DELETE') {
          store.profiles = store.profiles.filter(p => p.id !== profile.id); await save();
          return reply(res, 200, { ok: true });
        }
      }
      return fail(res, 404, 'API route not found');
    }
    if (method !== 'GET') return fail(res, 405, 'Method not allowed');
    const relative = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
    const filePath = path.resolve(publicDir, relative);
    if (!filePath.startsWith(publicDir + path.sep)) return fail(res, 403, 'Access denied');
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return fail(res, 404, 'File not found');
    const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png' };
    res.writeHead(200, { 'content-type': `${types[path.extname(filePath)] || 'application/octet-stream'}; charset=utf-8`, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' });
    fs.createReadStream(filePath).pipe(res);
  } catch (error) {
    fail(res, error.status || 500, error.status ? error.message : 'Server error');
    if (!error.status) console.error(error);
  }
});

server.on('upgrade', (req, socket, head) => {
  if (!process.env.VPN_UUID || !req.url || new URL(req.url, 'http://localhost').pathname !== '/vpn') { socket.destroy(); return; }
  const upstream = net.connect(10086, '127.0.0.1');
  upstream.on('connect', () => {
    upstream.write(`${req.method} ${req.url} HTTP/${req.httpVersion}\r\n${req.rawHeaders.reduce((lines, item, i) => lines + (i % 2 ? `${item}\r\n` : `${item}: `), '')}\r\n`);
    if (head.length) upstream.write(head);
    socket.pipe(upstream).pipe(socket);
  });
  upstream.on('error', () => socket.destroy());
  socket.on('error', () => upstream.destroy());
});
startXray();
server.listen(port, host, () => console.log(`SHAPA WIRE: http://${host}:${port} (key file: ${keyPath})`));
