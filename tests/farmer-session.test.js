// Run from the repository root: node --test tests/farmer-session.test.js
// Exercise the actual browser client offline. No DB, Render or credentials needed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const filename = path.resolve(__dirname, '../frontend/js/api.js');
const client = new vm.Script(fs.readFileSync(filename, 'utf8') + '\nAgroLinkAPI;', { filename });
const key = 'agrolink_farmer_session';
const session = { access_token: 'test-session' };

function portal(...responses) {
  const location = { hostname: 'localhost', href: 'dashboard.html' };
  const storage = new Map();
  const calls = [];
  const api = client.runInNewContext({
    window: { location },
    localStorage: {
      getItem: k => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: k => storage.delete(k),
    },
    async fetch(url, options) {
      calls.push({ path: new URL(url).pathname, ...options });
      assert.ok(responses.length, 'Unexpected request');
      const [status, body] = responses.shift();
      return { status, ok: status >= 200 && status < 300,
        headers: { get: name => name.toLowerCase() === 'content-type' ? 'application/json' : null },
        json: async () => body };
    },
  });
  return { api, location, storage, calls };
}

test('Login saves the farmer session and sends a bearer token on the next request', async () => {
  const { api, calls, storage } = portal([200, session], [200, { active: true }]);
  await api.login('test-claim');
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].path, '/auth/login');
  assert.deepEqual(JSON.parse(calls[0].body), { external_subject_claim: 'test-claim' });
  assert.deepEqual(JSON.parse(storage.get(key)), session);
  assert.equal((await api.get('/auth/session/current')).active, true);
  assert.equal(calls[1].headers.Authorization, 'Bearer test-session');
});

test('A binding challenge is never saved as a signed-in session', async () => {
  const { api, storage } = portal([403, { error: 'binding_required', bind_token: 'test-bind' }]);
  await assert.rejects(api.login('test-claim'), { status: 403, message: 'binding_required' });
  assert.equal(storage.has(key), false);
});

test('Missing, malformed and incomplete sessions return to login', () => {
  for (const raw of [undefined, '{', '{}']) {
    const { api, storage, location } = portal();
    if (raw !== undefined) storage.set(key, raw);
    assert.equal(api.requireSessionOrRedirect(), null);
    assert.equal(location.href, 'farmer-login.html');
  }
});

test('401 clears the expired farmer session and redirects to login', async () => {
  const { api, storage, location } = portal([401, { error: 'token_expired' }]);
  storage.set(key, JSON.stringify(session));
  await assert.rejects(api.get('/auth/session/current'), /session_expired/);
  assert.equal(storage.has(key), false);
  assert.equal(location.href, 'farmer-login.html?reason=session_expired');
});

test('403 reports insufficient permissions without ending the session', async () => {
  const { api, storage, location } = portal([403, { error: 'forbidden' }]);
  storage.set(key, JSON.stringify(session));
  await assert.rejects(api.get('/restricted'), { status: 403, message: 'forbidden' });
  assert.deepEqual(JSON.parse(storage.get(key)), session);
  assert.equal(location.href, 'dashboard.html');
});

test('Farmer logout removes only the farmer session', () => {
  const { api, storage, location } = portal();
  storage.set(key, JSON.stringify(session));
  storage.set('agrolink_buyer_session', 'other-session');
  api.logout();
  assert.equal(storage.has(key), false);
  assert.equal(storage.get('agrolink_buyer_session'), 'other-session');
  assert.equal(location.href, 'farmer-login.html');
});
