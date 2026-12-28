import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { DripBridge } from '../dripwire.js';

test('licensed key controls only allowed settings and is not stored in the session', async () => {
  let selected = null;
  let region = 'br';
  const features = { aimbot: 0, aim_height: 90, freeze_fire: 0, freeze_scope: 0, ghost: 0 };
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const input = body ? JSON.parse(body) : {};
    let result;
    if (req.url === '/login' && req.method === 'POST') {
      assert.equal(input.key, '1234567890');
      result = { access_token: 'access', refresh_token: 'refresh' };
    } else if (req.headers.authorization !== 'Bearer access') {
      res.writeHead(401); res.end('{}'); return;
    } else if (req.url === '/me') result = { activated_at: '2026-12-28T00:00:00Z', expires_at: '2026-12-28T03:00:00Z', device_bound: false };
    else if (req.url === '/variants') {
      if (req.method === 'PUT') selected = input.variant;
      result = { selected, variants: [
        { id: 'ff_android', platform: 'Android', allowed: ['aim_freeze', 'ghost'], maintenance: false },
        { id: 'ff_ios', platform: 'iOS', allowed: ['aimbot', 'aim_freeze'], maintenance: false }
      ] };
    } else if (req.url === '/features') {
      if (req.method === 'PUT') Object.assign(features, input);
      result = features;
    } else if (req.url === '/servers') {
      if (req.method === 'PUT') region = input.region;
      result = { selected: region, servers: [{ id: 'br', name: 'Brazil' }, { id: 'eu', name: 'Europe' }] };
    } else if (req.url === '/config') result = { deep_link: 'happ://test', sub_url: 'https://example.test/sub' };
    else { res.writeHead(404); res.end('{}'); return; }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(result));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const bridge = new DripBridge(`http://127.0.0.1:${server.address().port}`);
    const session = {};
    const connected = await bridge.connect(session, '1234567890');
    assert.equal(connected.connected, true);
    assert.equal(JSON.stringify(session).includes('1234567890'), false);
    await bridge.variant(session, 'ff_ios');
    const updated = await bridge.features(session, { aimbot: 1, aim_height: 73 });
    assert.equal(updated.features.aimbot, 1);
    assert.equal(updated.features.aim_height, 73);
    assert.equal((await bridge.server(session, 'eu')).servers.selected, 'eu');
    await assert.rejects(() => bridge.server(session, 'unknown'), /Unknown region/);
    await assert.rejects(() => bridge.features(session, { ghost: 1 }), /unavailable/);
    await assert.rejects(() => bridge.features(session, { aim_height: 101 }), /Invalid value/);
  } finally {
    server.close();
  }
});
