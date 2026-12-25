// Turns what is known about someone into a network: which points to draw, and which lines.
// A line's colour says what kind of tie it is. Pure, so it can be tested.

import { hash } from './force.js';

export const repoName = (repo) => repo.split('/')[1];

const MOST_PEOPLE = 160; // points for people. Everyone beyond that is still counted in the lists
const NAMED = 15; // people drawn with their picture and name
const log = (n, most) => Math.log1p(n) / Math.log1p(Math.max(1, most));

const meNode = (me) => ({ id: 'me', kind: 'person', hub: true, label: me.login, avatar: me.avatar, r: 25, push: 7, rank: -100 });

function repoNode(repo, own, weight, extra) {
  return { id: `repo:${repo}`, kind: 'repo', label: repoName(repo), own, r: 5 + 6 * weight, push: 2.4 + 2 * weight, rank: 20 - 18 * weight, ...extra };
}

/** Strong connections are large and carry a picture. The rest are points. */
function personNode(p, i, strength, sub) {
  const top = i < NAMED;
  return { id: `person:${p.login}`, kind: 'person', label: p.login, sub, avatar: p.id, r: top ? 11 + 9 * strength : 3 + 2.5 * strength, push: top ? 2.6 : 0.8, rank: top ? i - 30 : 40 + i, face: top };
}

/** Points tied only to the middle sit at uneven distances, so they never line up in a ring. */
const loose = (id) => 60 + hash(id) * 190;

const width = (n, most) => 0.6 + 2.6 * log(n, most) ** 2;

/**
 * The whole network, or one kind of tie. `layers` is a set of code, forks, follows and stars.
 * people: ranked, strongest first. repos: [{ repo, own, commits, waiting }]
 * commitsOf(repo) sizes the user's repos that were forked but aren't among `repos`.
 */
export function peopleGraph({ me, people, repos, layers, value, sub, commitsOf = () => 0 }) {
  const shown = people.slice(0, MOST_PEOPLE);
  if (layers.has('forks')) {
    const have = new Set(repos.map((r) => r.repo));
    const more = [...new Set(shown.flatMap((p) => p.forked))].filter((repo) => !have.has(repo));
    repos = [...repos, ...more.map((repo) => ({ repo, own: true, commits: commitsOf(repo), color: commitsOf(repo) ? 'code' : 'line' }))];
  }
  const strongest = Math.max(1, ...shown.map(value));
  const nodes = [meNode(me)], links = [];
  const known = new Map();
  const most = Math.max(1, ...repos.map((r) => r.commits));
  const addRepo = (repo, own, commits, extra) => {
    if (known.has(repo)) return known.get(repo);
    const node = repoNode(repo, own, log(commits, most), extra);
    known.set(repo, node); nodes.push(node);
    return node;
  };
  for (const r of repos) {
    const node = addRepo(r.repo, r.own, r.commits, { waiting: r.waiting });
    links.push({ a: 'me', b: node.id, color: r.waiting ? 'line' : r.color ?? 'code', w: width(r.commits, most), n: r.commits, len: 95, pull: 0.55 });
  }
  const heaviest = Math.max(1, ...shown.flatMap((p) => p.shared.map((s) => s.commits)));
  shown.forEach((p, i) => {
    const node = personNode(p, i, value(p) / strongest, sub?.(p));
    const mine = [];
    if (layers.has('code')) for (const s of p.shared) if (known.has(s.repo)) mine.push({ a: `repo:${s.repo}`, b: node.id, color: 'code', w: width(s.commits, heaviest), n: s.commits, len: 34, pull: 0.5 + 0.5 * log(s.commits, heaviest) });
    if (layers.has('forks')) for (const repo of p.forked) mine.push({ a: `repo:${repo}`, b: node.id, color: 'forks', w: 1.1, len: 40, pull: 0.6 });
    if (layers.has('follows') && (p.theyFollow || p.userFollows)) {
      const both = p.theyFollow && p.userFollows, unsure = p.theyFollow === null || p.userFollows === null;
      // Beside other kinds of ties a line only says that there is a follow. On its own it says which way.
      const way = layers.size > 1 || both ? {} : unsure ? { dotted: true } : { dashed: true };
      mine.push({ a: 'me', b: node.id, color: 'follows', w: both ? 1.5 : 0.9, ...way, len: 150, pull: 0.12 });
    }
    if (layers.has('stars') && p.starred.length) mine.push({ a: 'me', b: node.id, color: 'stars', w: 0.8 + Math.min(4, p.starred.length) * 0.35, n: p.starred.length, len: 165, pull: 0.12 });
    if (!mine.length) return;
    if (mine.every((l) => l.a === 'me')) mine.forEach((l) => { l.pull = 0.4; l.len = loose(node.id); }); // nothing else holds them
    nodes.push(node); links.push(...mine);
  });
  return tidy(nodes, links);
}

/** Who follows whom. People who commit to the same repos are held together by them, so groups show. */
export function followGraph({ me, people, repos }) {
  const own = new Map(repos.map((r) => [r.repo, r.own]));
  const { nodes, links } = peopleGraph({ me, people, repos: [], layers: new Set(['follows']), value: (p) => p.score.total });
  const here = new Set(nodes.map((n) => n.id)), teams = new Map();
  for (const p of people) {
    if (!here.has(`person:${p.login}`)) continue;
    for (const s of p.shared.slice(0, 3)) if (own.has(s.repo)) teams.set(s.repo, [...(teams.get(s.repo) ?? []), [`person:${p.login}`, s.commits]]);
  }
  for (const [repo, team] of teams) {
    if (team.length < 2) continue;
    nodes.push(repoNode(repo, own.get(repo), 0, { muted: true, rank: 30 - Math.min(10, team.length) }));
    for (const [b, n] of team) links.push({ a: `repo:${repo}`, b, color: 'soft', w: 0.9, n, len: 26, pull: 0.8 });
  }
  return tidy(nodes, links);
}

/** Whose repos someone stars: a line to every starred repo, and from there to its owner. */
export function starGraph({ me, people }) {
  const nodes = [meNode(me)], links = [], shown = people.slice(0, 90);
  const most = Math.max(1, ...shown.map((p) => p.starred.length));
  shown.forEach((p, i) => {
    const node = personNode(p, i, p.starred.length / most, String(p.starred.length));
    nodes.push(node);
    for (const repo of p.starred.slice(0, 12)) {
      const r = repoNode(repo, false, 0, { color: 'stars', rank: 60 + i });
      nodes.push(r);
      links.push({ a: 'me', b: r.id, color: 'stars', w: 0.9, len: loose(node.id), pull: 0.4 }, { a: r.id, b: node.id, color: 'line', w: 1, len: 16, pull: 1 });
    }
  });
  return tidy(nodes, links);
}

/** Every project, tied together where the same people commit. */
export function projectGraph({ me, projects, committers }) {
  const nodes = [meNode(me)], links = [], most = Math.max(1, ...projects.map((p) => p.commits));
  const teams = [];
  for (const p of projects) {
    const weight = log(p.commits, most);
    nodes.push(repoNode(p.repo, p.own, weight, { r: 4 + 15 * weight ** 1.6, sub: p.commits.toLocaleString('en'), rank: 20 - 20 * weight }));
    links.push({ a: 'me', b: `repo:${p.repo}`, color: 'code', w: width(p.commits, most), n: p.commits, len: loose(p.repo), pull: 0.22 });
    const team = committers[p.repo.toLowerCase()]?.people.filter(([login, , n]) => n > 2 && login.toLowerCase() !== me.login.toLowerCase()).slice(0, 25).map(([l]) => l) ?? [];
    if (team.length) teams.push([p.repo, new Set(team)]);
  }
  teams.forEach(([repo, team], i) => {
    // Each project is tied to the few that share most people with it.
    const kin = teams.slice(0, i).map(([other, set]) => [other, [...team].filter((l) => set.has(l)).length]).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]).slice(0, 3);
    for (const [other, n] of kin) links.push({ a: `repo:${other}`, b: `repo:${repo}`, color: 'soft', w: 0.6 + Math.min(8, n) * 0.22, people: n, len: 34, pull: Math.min(1, 0.25 + n * 0.12) });
  });
  return tidy(nodes, links);
}

/** One repo and everyone who commits to it, with the other known repos they share. */
export function repoGraph({ repo, own, people, others, login }) {
  const nodes = [{ id: `repo:${repo}`, kind: 'repo', hub: true, label: repoName(repo), own, r: 20, push: 7, rank: -100 }], links = [];
  const most = Math.max(1, ...people.map((p) => p.commits));
  people.slice(0, 100).forEach((p, i) => {
    const node = personNode(p, i, p.commits / most, p.commits.toLocaleString('en'));
    if (p.login.toLowerCase() === login.toLowerCase()) node.you = true;
    nodes.push(node);
    links.push({ a: `repo:${repo}`, b: node.id, color: 'code', w: width(p.commits, most), n: p.commits, len: loose(p.login) * 0.7, pull: 0.5 });
  });
  const here = new Set(nodes.map((n) => n.id));
  for (const { repo: other, own: mine, people: theirs } of others) {
    const both = theirs.filter(([l]) => here.has(`person:${l}`));
    if (both.length < 2) continue;
    nodes.push(repoNode(other, mine, 0, { rank: 32, muted: true }));
    for (const [l, , n] of both) links.push({ a: `repo:${other}`, b: `person:${l}`, color: 'soft', w: 0.7, n, len: 45, pull: 0.12 });
  }
  return tidy(nodes, links);
}

/** Bends lines that join the same two points, so each stays visible, and drops doubles. */
function tidy(nodes, links) {
  const pairs = new Map(), seen = new Set();
  for (const l of links) {
    const key = [l.a, l.b].sort().join(' ');
    pairs.set(key, (pairs.get(key) ?? 0) + 1);
    l.bend = pairs.get(key) - 1;
  }
  return { nodes: nodes.filter((n) => !seen.has(n.id) && seen.add(n.id)), links };
}
