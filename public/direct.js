// Plan B. When this site's server can't answer, the visitor's own browser asks GitHub's public
// API instead. Every visitor has a small allowance of their own (60 requests an hour), so this
// reads less than the server does. The answers have the same shape as the server's.

const API = 'https://api.github.com';
const fail = (code, message) => Object.assign(new Error(message), { code });

async function ask(path) {
  const res = await fetch(API + path, { headers: { Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(12_000) })
    .catch(() => { throw fail('unreachable', 'GitHub did not answer in time.'); });
  const broken = () => { throw fail('github_error', 'GitHub did not answer properly.'); };
  if (res.ok) return res.status === 204 ? [] : res.json().catch(broken);
  const text = await res.text().catch(() => '');
  if (res.status === 404) throw fail('not_found', 'GitHub has nothing public by that name.');
  if (/too large/i.test(text)) throw fail('too_big', 'GitHub does not list committers for this repo.');
  if (res.status === 403 || res.status === 429) throw fail('rate_limited', 'GitHub’s request limit is used up for now.');
  throw fail('github_error', 'GitHub did not answer properly.');
}

/** People who asked not to appear on this site. Only fingerprints of their names are published. */
let hidden;
async function isHidden(login) {
  hidden ??= fetch('/api/hidden', { signal: AbortSignal.timeout(10_000) })
    .then(async (r) => {
      const list = r.ok && (await r.json()).hidden;
      if (!Array.isArray(list)) throw new Error(); // when unsure, nobody is shown
      return new Set(list);
    })
    .catch(() => { hidden = undefined; throw fail('unreachable', 'The site did not answer.'); });
  const list = await hidden;
  if (!list.size) return false;
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(login.toLowerCase()));
  return list.has([...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join(''));
}
async function visible(list, loginOf) {
  const out = await Promise.all(list.map((x) => isHidden(loginOf(x))));
  return list.filter((_, i) => !out[i]);
}

const users = new Map(), repoLists = new Map(); // several answers need these, so ask once
const once = (map, key, load) => {
  if (!map.has(key)) map.set(key, load().catch((e) => { map.delete(key); throw e; }));
  return map.get(key);
};
const userOf = (user) => once(users, user, () => ask(`/users/${user}`));
const reposOf = (user) => once(repoLists, user, () => ask(`/users/${user}/repos?per_page=100&sort=pushed`));

const routes = {
  async profile({ user }) {
    const [u, repos, latest] = await Promise.all([userOf(user), reposOf(user),
      ask(`/search/commits?q=${encodeURIComponent(`author:${user} is:public`)}&sort=author-date&per_page=100`).catch(() => ({ items: null }))]);
    if (u.type !== 'User') throw fail('not_found', `There is no personal GitHub account called ${user}.`);
    const projects = new Map();
    const add = (r, more) => {
      if (r.private || r.fork) return null;
      const key = r.full_name.toLowerCase();
      if (!projects.has(key)) {
        projects.set(key, { repo: r.full_name, own: r.owner.id === u.id, about: r.description ?? '', stars: r.stargazers_count ?? 0, language: r.language ?? null, commits: 0, first: null, last: null, ...more });
      }
      return projects.get(key);
    };
    for (const r of repos) if (r.size) add(r, { first: new Date(r.pushed_at).getUTCFullYear(), last: new Date(r.pushed_at).getUTCFullYear() });
    for (const c of await visible(latest.items ?? [], (x) => x.repository.owner.login)) {
      const p = add(c.repository), year = new Date(c.commit.author.date).getUTCFullYear();
      if (!p) continue;
      p.commits++;
      p.first = Math.min(p.first ?? year, year);
      p.last = Math.max(p.last ?? year, year);
    }
    return {
      direct: true, login: u.login, id: u.id, name: u.name ?? '', bio: u.bio ?? '', since: new Date(u.created_at).getUTCFullYear(),
      ownRepos: { total: u.public_repos, read: repos.length }, missingYears: [], fullYears: [], missingCommits: !latest.items,
      projects: [...projects.values()].sort((a, b) => b.commits - a.commits || b.stars - a.stars || a.repo.localeCompare(b.repo)),
    };
  },
  async repo({ owner, repo }) {
    const list = await ask(`/repos/${owner}/${repo}/contributors?per_page=100`).catch((e) => { if (e.code === 'too_big') return null; throw e; });
    if (!list) return { people: [], more: false, tooBig: true };
    const people = list.filter((r) => r.type !== 'Bot' && !/(\[|[-_])bot\]?$/i.test(r.login));
    return { people: (await visible(people, (r) => r.login)).map((r) => [r.login, r.id, r.contributions]), more: list.length === 100 };
  },
  async social({ user }) {
    const [u, ...lists] = await Promise.all([userOf(user), ...['followers', 'following', 'starred'].map((l) => ask(`/users/${user}/${l}?per_page=100`))]);
    const [followers, following, starred] = lists;
    const people = async (list, total) => ({ total, all: list.length >= total, people: (await visible(list, (p) => p.login)).map((p) => [p.login, p.id]) });
    const theirs = starred.filter((r) => !r.private && r.owner.type === 'User' && r.owner.id !== u.id);
    return {
      followers: await people(followers, u.followers), following: await people(following, u.following),
      stars: { total: null, all: starred.length < 100, read: starred.length, repos: (await visible(theirs, (r) => r.owner.login)).map((r) => [r.full_name, r.owner.login, r.owner.id]) },
    };
  },
  async forks({ user }) {
    const repos = await reposOf(user);
    const forked = repos.filter((r) => !r.fork && r.forks_count).sort((a, b) => b.stargazers_count - a.stargazers_count);
    const lists = await Promise.all(forked.slice(0, 5).map(async (r) => {
      const found = await ask(`/repos/${r.full_name}/forks?sort=newest&per_page=100`);
      return { full: found.length === 100, rows: (await visible(found.filter((f) => f.owner.type === 'User'), (f) => f.owner.login)).map((f) => [r.full_name, f.owner.login, f.owner.id]) };
    }));
    return { total: forked.reduce((s, r) => s + r.forks_count, 0), read: lists.length, all: repos.length < 100 && forked.length <= 5 && !lists.some((l) => l.full), forks: lists.flatMap((l) => l.rows) };
  },
  async follow({ by, user }) {
    return { follows: await ask(`/users/${by}/following/${user}`).then(() => true, (e) => { if (e.code === 'not_found') return false; throw e; }) };
  },
};

/** Answers a question for this site's server, such as "/api/repo?owner=a&repo=b", from the browser. */
export async function askGitHub(path) {
  const url = new URL(path, 'http://localhost');
  const asked = Object.fromEntries(url.searchParams);
  if (asked.user && await isHidden(asked.user)) throw fail('hidden', 'This person asked not to be shown here.');
  if (asked.owner && await isHidden(asked.owner)) throw fail('hidden', 'This person asked not to be shown here.');
  return routes[url.pathname.split('/').at(-1)](asked);
}
