// Everything that talks to GitHub. Runs only on the server, so the token never
// reaches the browser.

import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';

const API = 'https://api.github.com';
const LOGIN = /^[a-z\d][a-z\d_-]{0,99}$/;
const REPO = /^(?!\.{1,2}$)[a-z\d_.-]{1,100}$/;

export class ApiError extends Error {
  constructor(status, code, message, retryAfter = 0) {
    super(message);
    Object.assign(this, { status, code, retryAfter });
  }
}

/** Logins that asked not to appear, from the HIDDEN_LOGINS setting. */
const hiddenLogins = () => (process.env.HIDDEN_LOGINS ?? '').toLowerCase().split(/[\s,]+/).filter(Boolean);
const isHidden = (login) => hiddenLogins().includes(login.toLowerCase());

// ---------- Requests ----------

// GitHub counts REST and GraphQL separately. Once either limit is reached, stop
// asking until it resets: carrying on while limited can get a token banned.
const pausedUntil = { rest: 0, graphql: 0 };

function assertNotPaused(kind) {
  const wait = Math.ceil((pausedUntil[kind] - Date.now()) / 1000);
  if (wait > 0) throw new ApiError(503, 'rate_limited', 'GitHub’s request limit is used up for now.', wait);
}

function pause(kind, headers) {
  const after = Number(headers.get('retry-after'));
  const spent = headers.get('x-ratelimit-remaining') === '0';
  const reset = Number(headers.get('x-ratelimit-reset')) * 1000;
  pausedUntil[kind] = after ? Date.now() + after * 1000 : spent && reset > Date.now() ? reset : Date.now() + 60_000;
}

async function github(path, body) {
  const token = process.env.GITHUB_TOKEN;
  if (!token) throw new ApiError(500, 'no_token', 'The server has no GITHUB_TOKEN set.');
  const kind = body ? 'graphql' : 'rest';
  assertNotPaused(kind);
  charge(asking.getStore());
  // GitHub is sometimes briefly slow or answers 502, so every read gets a second try.
  let res;
  for (let attempt = 1; attempt <= 2; attempt++) {
    res = await fetch(API + path, {
      method: body ? 'POST' : 'GET',
      body,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'User-Agent': 'git-graphs',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      signal: AbortSignal.timeout(body ? 20_000 : 10_000),
    }).catch(() => null);
    if (res && res.status < 500) break;
  }
  if (!res || res.status >= 500) throw new ApiError(502, 'unreachable', 'GitHub did not answer in time.');
  if (res.status === 401) throw new ApiError(500, 'bad_token', 'GitHub rejected the server token.');
  if (res.status === 403 || res.status === 429) {
    const text = await res.text();
    if (res.status === 429 || res.headers.get('retry-after') || res.headers.get('x-ratelimit-remaining') === '0' || /rate limit/i.test(text)) {
      pause(kind, res.headers);
      assertNotPaused(kind);
    }
    return { status: 403, text };
  }
  return { status: res.status, headers: res.headers, json: res.status === 200 ? await res.json() : null };
}

async function graphql(query, variables) {
  const { status, headers, json } = await github('/graphql', JSON.stringify({ query, variables }));
  if (status !== 200) throw new ApiError(502, 'github_error', `GitHub answered with ${status}.`);
  if (json.errors?.some((e) => /RATE_?LIMIT/i.test(`${e.type} ${e.code}`))) {
    pause('graphql', headers);
    assertNotPaused('graphql');
  }
  // Any other error means part of the answer is missing, and a partial list must not pass as a full one.
  if (json.errors?.some((e) => !['NOT_FOUND', 'FORBIDDEN'].includes(e.type))) throw badAnswer();
  return json;
}

const badAnswer = () => new ApiError(502, 'github_error', 'GitHub did not answer properly.');

/** Reads one of the user's lists page by page, up to a limit. */
async function pages(login, field, args, nodes, limit) {
  const out = [];
  let after = null;
  for (let i = 0; i < limit; i++) {
    const { data } = await graphql(`query($login: String!, $after: String) {
      user(login: $login) { ${field}(first: 100, after: $after${args}) { totalCount pageInfo { hasNextPage endCursor } nodes { ${nodes} } } }
    }`, { login, after });
    const page = data?.user?.[field];
    if (!page) throw badAnswer();
    out.push(...page.nodes.filter(Boolean));
    if (!page.pageInfo.hasNextPage) return { total: page.totalCount, all: true, nodes: out };
    if (i === limit - 1) return { total: page.totalCount, all: false, nodes: out };
    after = page.pageInfo.endCursor;
  }
}

// ---------- The four things the site asks for ----------

const REPO_FIELDS = `nameWithOwner isPrivate isFork description stargazerCount
  owner { login } primaryLanguage { name }`;

const YEAR = (y) => `y${y}: contributionsCollection(from: "${y}-01-01T00:00:00Z", to: "${y}-12-31T23:59:59Z") {
  commitContributionsByRepository(maxRepositories: 100) { contributions { totalCount } repository { ${REPO_FIELDS} } }
}`;

/** Commits per repo for each year: { 2024: [row, ...] }. Years GitHub fails to answer get a second try. */
async function commitYears(login, years) {
  const found = {};
  const ask = async (list) => {
    const { data } = await graphql(`query($login: String!) { user(login: $login) { ${list.map(YEAR).join('\n')} } }`, { login });
    for (const y of list) {
      const rows = data?.user?.[`y${y}`]?.commitContributionsByRepository;
      if (rows) found[y] = rows;
    }
  };
  const chunks = [];
  for (let i = 0; i < years.length; i += 3) chunks.push(years.slice(i, i + 3));
  await Promise.all(chunks.map((c) => ask(c).catch((e) => { if (e.code === 'rate_limited') throw e; })));
  await Promise.all(years.filter((y) => !found[y]).map((y) => ask([y]).catch(() => {})));
  return found;
}

/** The person, and every public project they own or have committed to. */
export async function getProfile(login) {
  const { data, errors } = await graphql(`query($login: String!) {
    user(login: $login) { login name bio databaseId createdAt contributionsCollection { contributionYears } }
  }`, { login });
  const user = data?.user;
  if (!user && !errors?.some((e) => e.type === 'NOT_FOUND')) throw badAnswer();
  if (!user) throw new ApiError(404, 'not_found', `There is no personal GitHub account called ${login}.`);

  const years = user.contributionsCollection.contributionYears;
  const [owned, commits] = await Promise.all([
    pages(login, 'repositories', ', ownerAffiliations: OWNER, privacy: PUBLIC, isFork: false, orderBy: { field: PUSHED_AT, direction: DESC }',
      `${REPO_FIELDS} pushedAt isEmpty`, 5),
    commitYears(login, years),
  ]);

  const projects = new Map();
  const add = (repo) => {
    // A token may be able to see private repos. They must never leave the server.
    if (!repo || repo.isPrivate !== false || repo.isFork || isHidden(repo.owner.login)) return null;
    const key = repo.nameWithOwner.toLowerCase();
    if (!projects.has(key)) {
      projects.set(key, {
        repo: repo.nameWithOwner,
        own: repo.owner.login.toLowerCase() === user.login.toLowerCase(),
        about: repo.description ?? '',
        stars: repo.stargazerCount,
        language: repo.primaryLanguage?.name ?? null,
        commits: 0,
        first: null,
        last: null,
      });
    }
    return projects.get(key);
  };
  for (const [year, rows] of Object.entries(commits)) {
    const y = Number(year);
    for (const row of rows) {
      const p = add(row.repository);
      if (!p) continue;
      p.commits += row.contributions.totalCount;
      p.first = Math.min(p.first ?? y, y);
      p.last = Math.max(p.last ?? y, y);
    }
  }
  for (const repo of owned.nodes) {
    const p = repo.isEmpty ? null : add(repo);
    if (p && !p.last) p.first = p.last = new Date(repo.pushedAt).getUTCFullYear();
  }

  return {
    login: user.login,
    id: user.databaseId,
    name: user.name ?? '',
    bio: user.bio ?? '',
    since: new Date(user.createdAt).getUTCFullYear(),
    ownRepos: { total: owned.total, read: owned.nodes.length },
    missingYears: years.filter((y) => !commits[y]).sort(),
    fullYears: years.filter((y) => commits[y]?.length === 100).sort(), // GitHub stops at 100 repos a year
    projects: [...projects.values()].sort((a, b) =>
      b.commits - a.commits || b.stars - a.stars || a.repo.localeCompare(b.repo)),
  };
}

/** Who has committed to a repo, most commits first: [[login, id, commits], ...] */
export async function getRepo(owner, repo) {
  const name = `${owner}/${repo}`;
  const { data, errors } = await graphql('query($owner: String!, $repo: String!) { repository(owner: $owner, name: $repo) { isPrivate } }', { owner, repo });
  if (!data?.repository && !errors?.some((e) => e.type === 'NOT_FOUND')) throw badAnswer();
  if (data?.repository?.isPrivate !== false) throw new ApiError(404, 'not_found', `There is no public repo called ${name}.`);

  const res = await github(`/repos/${name}/contributors?per_page=100`);
  if (res.status === 204) return { people: [], more: false };
  // GitHub refuses this list for repos with an enormous history, such as Linux.
  if (res.status === 403 && /too large/i.test(res.text)) return { people: [], more: false, tooBig: true };
  if (res.status !== 200) throw badAnswer();
  return {
    people: res.json
      .filter((r) => r.type !== 'Bot' && !/(\[|[-_])bot\]?$/i.test(r.login) && !isHidden(r.login))
      .map((r) => [r.login, r.id, r.contributions]),
    more: res.json.length === 100,
  };
}

/** Who the user follows, who follows them, and whose repos they starred. */
export async function getSocial(login) {
  const [followers, following, stars] = await Promise.all([
    pages(login, 'followers', '', 'login databaseId', 5),
    pages(login, 'following', '', 'login databaseId', 10),
    pages(login, 'starredRepositories', ', orderBy: { field: STARRED_AT, direction: DESC }',
      'nameWithOwner isPrivate owner { __typename login ... on User { databaseId } }', 3),
  ]);
  const people = ({ total, all, nodes }) => ({ total, all, people: nodes.filter((n) => !isHidden(n.login)).map((n) => [n.login, n.databaseId]) });
  return {
    followers: people(followers),
    following: people(following),
    stars: {
      total: stars.total, all: stars.all, read: stars.nodes.length,
      repos: stars.nodes
        .filter((r) => r.isPrivate === false && r.owner.__typename === 'User' && r.owner.login.toLowerCase() !== login && !isHidden(r.owner.login))
        .map((r) => [r.nameWithOwner, r.owner.login, r.owner.databaseId]),
    },
  };
}

const FORKED = 10; // most starred repos whose forks are read

/** Who made their own copy of the user's repos, newest first: [[repo, login, id], ...] */
export async function getForks(login) {
  const { data } = await graphql(`query($login: String!) {
    user(login: $login) { repositories(first: 100, ownerAffiliations: OWNER, privacy: PUBLIC, isFork: false, orderBy: { field: STARGAZERS, direction: DESC }) {
      pageInfo { hasNextPage } nodes { name nameWithOwner forkCount }
    } }
  }`, { login });
  const own = data?.user?.repositories;
  if (!own) throw badAnswer();
  const forked = own.nodes.filter((r) => r.forkCount);
  let all = !own.pageInfo.hasNextPage && forked.length <= FORKED;
  const lists = await Promise.all(forked.slice(0, FORKED).map(async (r) => {
    const { data: found } = await graphql(`query($login: String!, $name: String!) {
      repository(owner: $login, name: $name) { isPrivate forks(first: 100, privacy: PUBLIC, orderBy: { field: CREATED_AT, direction: DESC }) {
        pageInfo { hasNextPage } nodes { owner { __typename login ... on User { databaseId } } }
      } }
    }`, { login, name: r.name });
    if (found?.repository?.isPrivate !== false) throw badAnswer();
    if (found.repository.forks.pageInfo.hasNextPage) all = false;
    return found.repository.forks.nodes.filter((n) => n?.owner.__typename === 'User' && !isHidden(n.owner.login))
      .map((n) => [r.nameWithOwner, n.owner.login, n.owner.databaseId]);
  }));
  return { total: forked.reduce((s, r) => s + r.forkCount, 0), read: lists.length, all, forks: lists.flat() };
}

/** Whether one person follows another. Used where a list was too long to read in full. */
export async function getFollow(by, user) {
  const { status } = await github(`/users/${by}/following/${user}`);
  if (status !== 204 && status !== 404) throw badAnswer();
  return { follows: status === 204 };
}

/** Fingerprints of the people who asked not to appear, for the browser's own route to GitHub. */
export const getHidden = () => ({ hidden: hiddenLogins().map((login) => createHash('sha256').update(login).digest('hex')) });

// ---------- Serving ----------

const HOUR = 3600;
const RULES = { user: LOGIN, by: LOGIN, owner: LOGIN, repo: REPO };

// The CDN answers repeats, so mostly new questions arrive here. This stops one visitor
// from spending everyone's share of the GitHub limit. It counts calls to GitHub.
const WINDOW = HOUR * 1000, PER_WINDOW = 1500;
const asking = new AsyncLocalStorage();
const visitors = new Map();
function visitorOf(request) {
  const ip = request.headers.get('x-real-ip') ?? 'local';
  const now = Date.now();
  if (visitors.size > 5000) for (const [k, v] of visitors) if (v.until < now) visitors.delete(k);
  if (!(visitors.get(ip)?.until > now)) visitors.set(ip, { calls: 0, until: now + WINDOW });
  return visitors.get(ip);
}
function charge(visitor) {
  if (visitor && ++visitor.calls > PER_WINDOW) {
    throw new ApiError(429, 'too_many', 'That’s a lot of lookups. Give it a while.', Math.ceil((visitor.until - Date.now()) / 1000));
  }
}

// Good answers are remembered here as well, for as long as this copy of the function lives.
// Fresh ones save a trip to GitHub, and old ones stand in when GitHub can't answer.
const answers = new Map();
function remember(key, body) {
  answers.delete(key);
  answers.set(key, { body, at: Date.now() });
  if (answers.size > 400) answers.delete(answers.keys().next().value);
}

/**
 * Wraps a loader as a web-standard handler with CDN caching. Each question has
 * exactly one accepted address: any other spelling, order or extra parameter is
 * refused before GitHub is asked, so the cache can't be sidestepped.
 */
export const endpoint = (names, hours, load) => ({
  async fetch(request) {
    const reply = (status, body, headers) => Response.json(body, { status, headers });
    if (request.method !== 'GET' && request.method !== 'HEAD') return reply(405, { error: 'method', message: 'Only GET works here.' }, { Allow: 'GET, HEAD', 'Cache-Control': 'no-store' });
    const { pathname, search, searchParams } = new URL(request.url, 'http://localhost');
    const values = names.map((n) => searchParams.get(n) ?? '');
    const address = names.length ? `?${names.map((n, i) => `${n}=${values[i]}`).join('&')}` : '';
    // A request with credentials skips the CDN cache, and nothing here needs them.
    if (search !== address || request.headers.has('authorization') || !names.every((n, i) => RULES[n].test(values[i]))) {
      return reply(400, { error: 'bad_request', message: 'That is not a valid GitHub name.' }, { 'Cache-Control': 'no-store' });
    }
    // The CDN keeps a good answer for a month and falls back to it whenever this function fails.
    const good = (body) => reply(200, body, { 'Cache-Control': body.missingYears?.length
      ? 'public, s-maxage=60'
      : `public, max-age=300, s-maxage=${hours * HOUR}, stale-while-revalidate=${hours * HOUR}, stale-if-error=${30 * 24 * HOUR}` });
    const key = pathname + address, known = answers.get(key);
    try {
      if (names.some((n, i) => n !== 'repo' && isHidden(values[i]))) throw new ApiError(404, 'hidden', 'This person asked not to be shown here.');
      if (known && Date.now() - known.at < hours * HOUR * 1000) return good(known.body);
      const body = await asking.run(visitorOf(request), () => load(...values));
      if (!body.missingYears?.length) remember(key, body); else if (known) return reply(200, known.body, { 'Cache-Control': 'public, s-maxage=300' });
      return good(body);
    } catch (e) {
      if (known && e.status !== 404) return reply(200, known.body, { 'Cache-Control': 'public, s-maxage=300' });
      if (!(e instanceof ApiError)) {
        console.error(e);
        return reply(500, { error: 'internal', message: 'Something broke on the server.' }, { 'Cache-Control': 'no-store' });
      }
      return reply(e.status, { error: e.code, message: e.message }, {
        'Cache-Control': e.status === 404 ? 'public, s-maxage=600' : 'no-store',
        ...(e.retryAfter && { 'Retry-After': String(e.retryAfter) }),
      });
    }
  },
});
