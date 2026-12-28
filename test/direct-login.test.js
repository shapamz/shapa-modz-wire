import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

test('licensed key opens features while owner key opens profiles', async () => {
  const mock = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    if (req.url === '/login' && JSON.parse(body).key !== '1234567890') {
      res.writeHead(401); res.end('{}'); return;
    }
    const data = req.url === '/login' ? { access_token: 'access', refresh_token: 'refresh' }
      : req.url === '/me' ? { expires_at: new Date(Date.now() + 3600000).toISOString(), activated_at: new Date().toISOString(), device_bound: false }
      : req.url === '/variants' ? { selected: 'ff_ios', variants: [{ id: 'ff_ios', platform: 'iOS', allowed: ['aimbot', 'aim_freeze'], maintenance: false }] }
      : req.url === '/features' ? { aimbot: 0, aim_height: 90, freeze_fire: 0, freeze_scope: 0 }
      : req.url === '/servers' ? { selected: 'br', servers: [{ id: 'br', name: 'Brazil' }] }
      : req.url === '/config' ? { deep_link: 'happ://example', sub_url: 'https://example.test/sub' }
      : null;
    if (!data) { res.writeHead(404); res.end('{}'); return; }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(data));
  });
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
  const dataDir = mkdtempSync(path.join(tmpdir(), 'shapa-direct-login-'));
  const app = spawn(process.execPath, ['server.js'], {
    cwd: new URL('..', import.meta.url).pathname,
    env: { ...process.env, PORT: '3018', ADMIN_KEY: 'local-admin-key', DATA_DIR: dataDir,
      DRIP_API_BASE: `http://127.0.0.1:${mock.address().port}` },
    stdio: 'ignore'
  });
  try {
    const base = 'http://127.0.0.1:3018';
    let ready = false;
    for (let i = 0; i < 50; i++) {
      try { ready = (await fetch(base + '/api/health')).ok; } catch { /* app starting */ }
      if (ready) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(ready, true);
    async function login(key) {
      const response = await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key }) });
      assert.equal(response.status, 200);
      return { role: (await response.json()).role, cookie: response.headers.get('set-cookie').split(';')[0] };
    }
    const drip = await login('1234567890');
    assert.equal(drip.role, 'drip');
    assert.equal((await (await fetch(base + '/api/me', { headers: { cookie: drip.cookie } })).json()).role, 'drip');
    assert.equal((await fetch(base + '/api/profiles', { headers: { cookie: drip.cookie } })).status, 403);
    const dripSessions = await (await fetch(base + '/api/sessions', { headers: { cookie: drip.cookie } })).json();
    assert.equal(dripSessions.sessions.length, 1);
    assert.equal(dripSessions.sessions[0].current, true);
    assert.equal((await (await fetch(base + '/api/drip/state', { headers: { cookie: drip.cookie } })).json()).connected, true);
    const qr = await fetch(base + '/api/drip/qr', { headers: { cookie: drip.cookie } });
    assert.equal(qr.status, 200);
    assert.match(await qr.text(), /<svg/);
    const admin = await login('local-admin-key');
    assert.equal(admin.role, 'admin');
    assert.equal((await fetch(base + '/api/profiles', { headers: { cookie: admin.cookie } })).status, 200);
  } finally {
    app.kill('SIGTERM');
    mock.close();
  }
});
