import test from 'node:test';
import assert from 'node:assert/strict';
import { Force } from '../public/force.js';
import { followGraph, peopleGraph, projectGraph, repoGraph, starGraph } from '../public/graph.js';

const me = { login: 'me', avatar: 'x.png' };
const person = (login, more) => ({ login, id: 1, commits: 0, shared: [], forked: [], starred: [], theyFollow: false, userFollows: false, score: { total: 10 }, ...more });
const repos = [{ repo: 'me/app', own: true, commits: 50 }, { repo: 'org/lib', own: false, commits: 5 }];
const ann = person('ann', { commits: 30, shared: [{ repo: 'me/app', commits: 20 }, { repo: 'org/lib', commits: 10 }], forked: ['me/app'], theyFollow: true, userFollows: true });
const bob = person('bob', { commits: 5, shared: [{ repo: 'org/lib', commits: 5 }], theyFollow: true });
const cat = person('cat', { starred: ['cat/toy'] });
const all = new Set(['code', 'forks', 'follows', 'stars']);
const value = (p) => p.score.total;
/** Every line joins two points that exist, and no point is listed twice. */
const sound = ({ nodes, links }) => {
  const ids = new Set(nodes.map((n) => n.id));
  assert.equal(ids.size, nodes.length);
  for (const l of links) assert.ok(ids.has(l.a) && ids.has(l.b), `${l.a} to ${l.b}`);
};

test('every kind of tie gets its own line', () => {
  const g = peopleGraph({ me, people: [ann, bob, cat], repos, layers: all, value });
  sound(g);
  const of = (id) => g.links.filter((l) => l.b === id).map((l) => l.color).sort();
  assert.deepEqual(of('person:ann'), ['code', 'code', 'follows', 'forks']);
  assert.deepEqual(of('person:bob'), ['code', 'follows']);
  assert.deepEqual(of('person:cat'), ['stars']);
  const twice = g.links.filter((l) => l.a === 'repo:me/app' && l.b === 'person:ann');
  assert.notEqual(twice[0].bend, twice[1].bend);
});

test('follows say which way they go, and when nobody checked', () => {
  const eve = person('eve', { theyFollow: true, userFollows: null });
  const { links } = followGraph({ me, people: [ann, bob, eve], repos: [] });
  const of = (who) => links.find((l) => l.b === `person:${who}`);
  assert.deepEqual([of('ann').dashed, of('ann').dotted], [undefined, undefined]);
  assert.equal(of('bob').dashed, true);
  assert.deepEqual([of('eve').dashed, of('eve').dotted], [undefined, true]);
});

test('a forked repo outside the ranking keeps its size and its owner', () => {
  const g = peopleGraph({ me, people: [person('fan', { forked: ['me/huge'] })], repos, layers: all, value, commitsOf: () => 9000 });
  sound(g);
  const r = (id) => g.nodes.find((n) => n.id === `repo:${id}`).r;
  assert.ok(r('me/huge') > r('me/app'));
  assert.ok(g.links.some((l) => l.a === 'me' && l.b === 'repo:me/huge'));
});

test('a tab shows only its own kind of tie, and nobody without one', () => {
  const g = peopleGraph({ me, people: [ann, bob, cat], repos, layers: new Set(['code']), value });
  sound(g);
  assert.ok(g.links.every((l) => l.color === 'code'));
  assert.ok(!g.nodes.some((n) => n.id === 'person:cat'));
});

test('the other views join up too', () => {
  sound(followGraph({ me, people: [ann, bob], repos }));
  sound(starGraph({ me, people: [cat] }));
  const committers = { 'me/app': { people: [['me', 1, 50], ['ann', 2, 20]] }, 'org/lib': { people: [['ann', 2, 10], ['bob', 3, 5]] } };
  const g = projectGraph({ me, projects: repos, committers });
  sound(g);
  assert.equal(g.links.filter((l) => l.color === 'soft').length, 1);
  sound(repoGraph({ repo: 'org/lib', own: false, login: 'me', people: [{ login: 'ann', id: 2, commits: 10 }, { login: 'bob', id: 3, commits: 5 }], others: [{ repo: 'me/app', own: true, people: [['ann', 2, 20], ['bob', 3, 1]] }] }));
});

const settle = (f) => { let n = 0; while (f.step() && n < 2000) n++; return n; };
const big = () => {
  const nodes = [{ id: 'me', r: 25, push: 7, hub: true }], links = [];
  for (let i = 0; i < 30; i++) { nodes.push({ id: `r${i}`, r: 8, push: 3 }); links.push({ a: 'me', b: `r${i}`, len: 95, pull: 0.5 }); }
  for (let i = 0; i < 160; i++) { nodes.push({ id: `p${i}`, r: 4, push: 0.8 }); links.push({ a: `r${i % 30}`, b: `p${i}`, len: 34, pull: 0.8 }); }
  return [nodes, links];
};

test('the layout comes to rest, stays finite and repeats exactly', () => {
  const [a, b] = [new Force(), new Force()];
  for (const f of [a, b]) { f.set(...big()); assert.ok(settle(f) < 600); }
  assert.ok(a.nodes.every((n) => Number.isFinite(n.x) && Math.abs(n.x) < 5000 && Math.abs(n.y) < 5000));
  assert.deepEqual(a.nodes.map((n) => [n.x, n.y]), b.nodes.map((n) => [n.x, n.y]));
});

test('points do not cover each other, and teams end up near their repo', () => {
  const f = new Force();
  f.set(...big()); settle(f);
  const by = Object.fromEntries(f.nodes.map((n) => [n.id, n])), far = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);
  let covered = 0;
  f.nodes.forEach((p, i) => f.nodes.slice(i + 1).forEach((q) => { if (far(p, q) < (p.r + q.r) * 0.8) covered++; }));
  assert.equal(covered, 0);
  for (let i = 0; i < 30; i++) assert.ok(far(by[`p${i}`], by[`r${i}`]) < far(by[`p${i}`], by[`r${(i + 15) % 30}`]));
});

test('points that stay keep their place when more arrive', () => {
  const f = new Force(), [nodes, links] = big();
  f.set(nodes.slice(0, 20), links); settle(f);
  const { x, y } = f.nodes[5];
  f.set(nodes, links);
  assert.deepEqual([f.nodes[5].x, f.nodes[5].y], [x, y]);
});
