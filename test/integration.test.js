import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const base = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const key = process.env.TEST_KEY || fs.readFileSync(process.env.TEST_KEY_FILE || new URL('../data/admin-key.txt', import.meta.url), 'utf8').trim();

test('вход, подписка Happ, QR и отзыв ссылки', async () => {
  const login = await fetch(`${base}/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key })
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const headers = { cookie, 'content-type': 'application/json' };
  const sessionResponse = await fetch(base + '/api/sessions', { headers });
  assert.equal(sessionResponse.status, 200);
  const sessionData = await sessionResponse.json();
  assert.equal(sessionData.sessions.length, 1);
  assert.equal(sessionData.sessions[0].current, true);
  const create = await fetch(`${base}/api/profiles`, {
    method: 'POST', headers,
    body: JSON.stringify({ name: 'Тест', uri: 'vless://00000000-0000-0000-0000-000000000000@example.test:443#test', packageId: 'com.dts.freefiremax' })
  });
  assert.equal(create.status, 201);
  const { profile } = await create.json();
  let iosProfile;
  try {
    const subscription = await fetch(profile.subscriptionUrl);
    assert.equal(subscription.status, 200);
    const content = await subscription.text();
    assert.match(content, /#per-app-proxy-mode: on/);
    assert.match(content, /#per-app-proxy-list-set: com\.dts\.freefiremax/);
    assert.match(content, /vless:\/\//);
    const qr = await fetch(`${base}/api/profiles/${profile.id}/qr`, { headers });
    assert.equal(qr.status, 200);
    assert.match(await qr.text(), /<svg/);
    const rotated = await fetch(`${base}/api/profiles/${profile.id}/rotate`, { method: 'POST', headers });
    assert.equal(rotated.status, 200);
    assert.equal((await fetch(profile.subscriptionUrl)).status, 404);
    const iosCreate = await fetch(`${base}/api/profiles`, {
      method: 'POST', headers,
      body: JSON.stringify({ name: 'iPhone тест', uri: 'vless://00000000-0000-0000-0000-000000000000@example.test:443#test', platform: 'ios', packageId: 'com.dts.freefireth' })
    });
    assert.equal(iosCreate.status, 201);
    iosProfile = (await iosCreate.json()).profile;
    const iosContent = await (await fetch(iosProfile.subscriptionUrl)).text();
    assert.doesNotMatch(iosContent, /per-app-proxy/);
    assert.match(iosContent, /vless:\/\//);
  } finally {
    if (iosProfile) await fetch(`${base}/api/profiles/${iosProfile.id}`, { method: 'DELETE', headers });
    const deleted = await fetch(`${base}/api/profiles/${profile.id}`, { method: 'DELETE', headers });
    assert.equal(deleted.status, 200);
  }
});
