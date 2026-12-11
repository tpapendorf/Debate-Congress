'use strict';
// The "My online time" phone app syncs one private copy of its data per user.
const test = require('node:test');
const assert = require('node:assert/strict');
const { open } = require('../server/db');
const { createApp } = require('../server/app');

let app, server, base;
test.before(async () => {
  app = createApp(open(':memory:'));
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { app.locals.close(); server.close(); });

const call = async (method, path, body, token, origin = 'https://localhost') => {
  const res = await fetch(base + path, {
    method,
    headers: { Origin: origin, ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, headers: res.headers };
};

test('phone app signs in with a token and syncs private data', async () => {
  let cookie = '';
  const setup = await fetch(base + '/api/setup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', display_name: 'Parli', password: 'secret1' }) });
  cookie = setup.headers.get('set-cookie').split(';')[0];
  const add = async (name) => (await (await fetch(base + '/api/users', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ display_name: name, role: 'competitor' }) })).json()).user;
  const kid = await add('Kid K'), other = await add('Other O');

  const pre = await fetch(base + '/api/online-time', { method: 'OPTIONS', headers: { Origin: 'https://localhost', 'Access-Control-Request-Method': 'PUT' } });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-origin'), 'https://localhost');
  assert.equal((await call('GET', '/api/online-time', null, null, 'https://evil.example')).headers.get('access-control-allow-origin'), null);

  assert.equal((await call('GET', '/api/online-time')).status, 401);
  assert.equal((await call('POST', '/api/online-time/login', { username: kid.username, password: 'nope' })).status, 401);
  const { token } = (await call('POST', '/api/online-time/login', { username: kid.username, password: kid.password })).data;
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.equal((await call('GET', '/api/me', null, token)).data.user, null, 'the token only works for online-time routes');

  assert.deepEqual((await call('GET', '/api/online-time', null, token)).data, { display_name: 'Kid K', data: null, mt: 0 });
  const s1 = await call('PUT', '/api/online-time', { data: { nudges: [1] }, mt: 1000, base: 0 }, token);
  assert.equal(s1.status, 200); assert.equal(s1.data.mt, 1000);

  // A second phone that hasn't seen that save gets the newer copy back instead of overwriting it.
  const { token: t2 } = (await call('POST', '/api/online-time/login', { username: kid.username, password: kid.password })).data;
  const stale = await call('PUT', '/api/online-time', { data: { nudges: [] }, mt: 2000, base: 0 }, t2);
  assert.equal(stale.status, 409); assert.deepEqual(stale.data, { data: { nudges: [1] }, mt: 1000 });
  assert.equal((await call('PUT', '/api/online-time', { data: { nudges: [1, 2] }, mt: 2000, base: 1000 }, t2)).data.mt, 2000);
  assert.deepEqual((await call('GET', '/api/online-time', null, token)).data.data, { nudges: [1, 2] });

  // Other users, admins included, can't read it through the app.
  const { token: t3 } = (await call('POST', '/api/online-time/login', { username: other.username, password: other.password })).data;
  assert.equal((await call('GET', '/api/online-time', null, t3)).data.data, null);
  const adminGet = await (await fetch(base + '/api/online-time', { headers: { Cookie: cookie } })).json();
  assert.equal(adminGet.data, null);

  await call('POST', '/api/online-time/logout', null, token);
  assert.equal((await call('GET', '/api/online-time', null, token)).status, 401);
});
