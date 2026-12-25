import test from 'node:test';
import assert from 'node:assert/strict';

process.env.GITHUB_TOKEN = 'test';
const real = globalThis.fetch;

/** A fresh copy of the server code with a stand-in for GitHub. */
let copy = 0;
async function server(t, reply) {
  const calls = [];
  t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = async (url, init) => {
    const query = init.body && JSON.parse(init.body).query;
    calls.push(query ?? String(url));
    const answer = reply(query, String(url));
    return answer instanceof Response ? answer : Response.json(answer);
  };
  return { ...await import(`../lib/github.js?${copy++}`), calls };
}

const repo = (nameWithOwner, extra = {}) => ({ nameWithOwner, isPrivate: false, isFork: false, description: '', stargazerCount: 0, owner: { login: nameWithOwner.split('/')[0] }, primaryLanguage: null, ...extra });
const page = (nodes, hasNextPage = false, totalCount = nodes.length) => ({ totalCount, nodes, pageInfo: { hasNextPage, endCursor: 'x' } });
const USER = { login: 'me', databaseId: 1, createdAt: '2025-01-01', contributionsCollection: { contributionYears: [2026] } };
const github = ({ rows = [], owned = page([]) }) => (query) => {
  if (query.includes('contributionYears')) return { data: { user: USER } };
  if (query.includes('repositories(')) return { data: { user: { repositories: owned } } };
  return { data: { user: { y2026: { commitContributionsByRepository: rows } } } };
};
const PUBLIC = { data: { repository: { isPrivate: false } } };
const ask = (api, path, init) => api.fetch(new Request(`http://x${path}`, init));

test('private repos never leave the server', async (t) => {
  const s = await server(t, github({ rows: [
    { contributions: { totalCount: 3 }, repository: repo('me/open') },
    { contributions: { totalCount: 9 }, repository: repo('me/secret', { isPrivate: true }) }] }));
  assert.deepEqual((await s.getProfile('me')).projects.map((p) => p.repo), ['me/open']);
});

test('committers of a private repo are never requested', async (t) => {
  const s = await server(t, () => ({ data: { repository: { isPrivate: true } } }));
  await assert.rejects(s.getRepo('me', 'secret'), { code: 'not_found' });
  assert.equal(s.calls.length, 1);
});

test('starred private repos and organisations never leave the server', async (t) => {
  const star = (name, isPrivate, type) => ({ nameWithOwner: name, isPrivate, owner: { __typename: type, login: name.split('/')[0], databaseId: 1 } });
  const s = await server(t, (query) => {
    const field = ['followers', 'following', 'starredRepositories'].find((f) => query.includes(`${f}(`));
    return { data: { user: { [field]: page(field === 'starredRepositories' ? [star('ann/x', false, 'User'), star('ann/secret', true, 'User'), star('corp/y', false, 'Organization')] : []) } } };
  });
  assert.deepEqual((await s.getSocial('me')).stars.repos.map((x) => x[0]), ['ann/x']);
});

test('says how many own repos were read when there are too many', async (t) => {
  const s = await server(t, github({ owned: page([repo('me/a', { pushedAt: '2026-01-01' })], true, 900) }));
  assert.deepEqual((await s.getProfile('me')).ownRepos, { total: 900, read: 5 });
});

test('a GitHub hiccup is not reported as a missing user', async (t) => {
  const s = await server(t, () => ({ data: { user: null }, errors: [{ message: 'Something went wrong while executing your query.' }] }));
  await assert.rejects(s.getProfile('me'), { status: 502 });
});

test('tells a huge repo apart from a rate limit, though both answer 403', async (t) => {
  const answer = (message) => (query) => (query ? PUBLIC : new Response(JSON.stringify({ message }), { status: 403, headers: { 'x-ratelimit-remaining': '4000' } }));
  const huge = await server(t, answer('The history or contributor list is too large to list contributors for this repository via the API.'));
  assert.equal((await huge.getRepo('a', 'b')).tooBig, true);
  const busy = await server(t, answer('You have exceeded a secondary rate limit.'));
  await assert.rejects(busy.getRepo('a', 'b'), { code: 'rate_limited' });
});

test('stops calling GitHub once the limit is reached', async (t) => {
  const s = await server(t, () => new Response('{}', { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 600) } }));
  await assert.rejects(s.getFollow('a', 'b'), { code: 'rate_limited' });
  await assert.rejects(s.getFollow('c', 'd'), (e) => e.retryAfter > 500);
  assert.equal(s.calls.length, 1);
});

test('each question has exactly one address', async (t) => {
  const s = await server(t, () => new Response(null, { status: 204 }));
  const api = s.endpoint(['by', 'user'], 24, s.getFollow);
  assert.deepEqual(await (await ask(api, '/?by=a&user=b')).json(), { follows: true });
  for (const other of ['?user=b&by=a', '?by=A&user=b', '?by=a&user=b&x=1', '?by=a&by=a&user=b', '?by=%61&user=b', '?by=../x&user=b', '']) {
    assert.equal((await ask(api, `/${other}`)).status, 400, other);
  }
  assert.equal((await ask(api, '/?by=a&user=b', { method: 'POST' })).status, 405);
  assert.equal(s.calls.length, 1);
});

test('one visitor cannot spend everyone’s share', async (t) => {
  const s = await server(t, () => new Response(null, { status: 404 }));
  const api = s.endpoint(['by', 'user'], 24, s.getFollow);
  const from = (ip, i) => ask(api, `/?by=a${i}&user=b`, { headers: { 'x-real-ip': ip } }).then((r) => r.status);
  let last;
  for (let i = 0; i < 1501; i++) last = await from('1.1.1.1', i);
  assert.equal(last, 429);
  assert.equal(await from('2.2.2.2', 9999), 200);
});

test('credentials are refused, because they skip the cache', async (t) => {
  const s = await server(t, () => new Response(null, { status: 204 }));
  const res = await ask(s.endpoint(['by', 'user'], 24, s.getFollow), '/?by=a&user=b', { headers: { authorization: 'Basic eDp5' } });
  assert.equal(res.status, 400);
  assert.equal(s.calls.length, 0);
});

test('every address the page asks for survives being rebuilt by the host', async (t) => {
  const s = await server(t, (query) => (query ? PUBLIC : []));
  const { search } = new URL('http://x/?owner=some-one&repo=my.repo_1-x');
  const res = await ask(s.endpoint(['owner', 'repo'], 24, s.getRepo), `/?${new URLSearchParams(search)}`);
  assert.equal(res.status, 200);
});

test('a repeat is answered from memory, and an old answer stands in when GitHub fails', async (t) => {
  let up = true;
  const s = await server(t, () => new Response(null, { status: up ? 204 : 502 }));
  const [day, now] = [s.endpoint(['by', 'user'], 24, s.getFollow), s.endpoint(['by', 'user'], 0, s.getFollow)];
  await ask(day, '/?by=a&user=b');
  await ask(day, '/?by=a&user=b');
  assert.equal(s.calls.length, 1);
  up = false;
  assert.deepEqual(await (await ask(now, '/?by=a&user=b')).json(), { follows: true });
  assert.equal((await ask(now, '/?by=new&user=b')).status, 502);
});

for (const type of ['RATE_LIMIT', 'RATE_LIMITED']) {
  test(`pauses until the reset when GraphQL answers ${type}`, async (t) => {
    const s = await server(t, () => Response.json({ errors: [{ type }] }, { headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 600) } }));
    await assert.rejects(s.getProfile('me'), (e) => e.code === 'rate_limited' && e.retryAfter > 500);
    await assert.rejects(s.getProfile('me'), { code: 'rate_limited' });
    assert.equal(s.calls.length, 1);
  });
}

test('commit years that fail together are asked for one by one', async (t) => {
  const user = { ...USER, contributionsCollection: { contributionYears: [2026, 2025] } };
  const s = await server(t, (query) => {
    if (query.includes('contributionYears')) return { data: { user } };
    if (query.includes('repositories(')) return { data: { user: { repositories: page([]) } } };
    if (query.includes('y2026') && query.includes('y2025')) return new Response('', { status: 502 });
    const y = query.includes('y2026') ? 'y2026' : 'y2025';
    return { data: { user: { [y]: { commitContributionsByRepository: [{ contributions: { totalCount: 2 }, repository: repo('me/a') }] } } } };
  });
  const profile = await s.getProfile('me');
  assert.deepEqual([profile.missingYears, profile.projects[0].commits], [[], 4]);
});

test('lists who forked the user’s repos, without organisations or hidden people', async (t) => {
  process.env.HIDDEN_LOGINS = 'zed';
  t.after(() => { delete process.env.HIDDEN_LOGINS; });
  const owner = (login, type = 'User') => ({ owner: { __typename: type, login, databaseId: 7 } });
  const s = await server(t, (query) => (query.includes('forkCount')
    ? { data: { user: { repositories: page([{ name: 'a', nameWithOwner: 'me/a', forkCount: 3 }, { name: 'b', nameWithOwner: 'me/b', forkCount: 0 }]) } } }
    : { data: { repository: { isPrivate: false, forks: page([owner('ann'), owner('corp', 'Organization'), owner('zed')]) } } }));
  assert.deepEqual(await s.getForks('me'), { total: 3, read: 1, all: true, forks: [['me/a', 'ann', 7]] });
});

test('failures are not cached, so Retry really retries', async (t) => {
  const s = await server(t, (query) => (query ? PUBLIC : new Response('', { status: 502 })));
  const res = await ask(s.endpoint(['owner', 'repo'], 24, s.getRepo), '/?owner=a&repo=b');
  assert.equal(res.status, 502);
  assert.equal(res.headers.get('cache-control'), 'no-store');
});

test('people who opted out appear nowhere', async (t) => {
  process.env.HIDDEN_LOGINS = 'Ann, zed';
  t.after(() => { delete process.env.HIDDEN_LOGINS; });
  const s = await server(t, (query) => (query ? PUBLIC : [{ login: 'ann', id: 1, contributions: 5 }, { login: 'bob', id: 2, contributions: 4 }]));
  assert.deepEqual((await s.getRepo('a', 'b')).people, [['bob', 2, 4]]);
  const p = await server(t, github({ rows: [{ contributions: { totalCount: 3 }, repository: repo('ann/x') }] }));
  assert.deepEqual((await p.getProfile('me')).projects, []);
  assert.equal((await ask(p.endpoint(['user'], 6, p.getProfile), '/?user=ann')).status, 404);
  assert.equal(p.getHidden().hidden.length, 2);
});

test('a partly failed answer is refused, not passed off as complete', async (t) => {
  const s = await server(t, (query) => {
    const a = github({ rows: [{ contributions: { totalCount: 900 }, repository: null }, { contributions: { totalCount: 3 }, repository: repo('me/small') }] })(query);
    return query.includes('commitContributionsByRepository') ? { ...a, errors: [{ type: 'RESOURCE_LIMITS_EXCEEDED' }] } : a;
  });
  assert.deepEqual((await s.getProfile('me')).missingYears, [2026]);
});
