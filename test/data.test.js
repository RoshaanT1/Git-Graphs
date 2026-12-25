import test from 'node:test';
import assert from 'node:assert/strict';
import { commitsBy, connections, countedProjects, findCopies, followKey, placeOf, rankPeople, scoreOf } from '../public/data.js';

const project = (repo, own, extra = {}) => ({ repo, own, stars: 0, commits: 5, last: 2026, ...extra });
const ids = new Map();
const idOf = (login) => { const k = login.toLowerCase(); if (!ids.has(k)) ids.set(k, ids.size + 1); return ids.get(k); };
const list = (...people) => ({ people: people.map(([l, n]) => [l, idOf(l), n]), more: false });
const logins = (people) => people.map((p) => p.login);
const social = (followers, following, stars = [], all = true) => ({
  followers: { all, people: followers.map((l) => [l, idOf(l)]) },
  following: { all, people: following.map((l) => [l, idOf(l)]) },
  stars: { repos: stars.map((r) => [r, r.split('/')[0], idOf(r.split('/')[0])]) },
});

test('sums a person across shared repos and leaves the user out', () => {
  const profile = { login: 'Me', projects: [project('Me/A', true), project('x/b', false)] };
  const people = rankPeople(profile, { 'me/a': list(['me', 9], ['ann', 4], ['bob', 6]), 'x/b': list(['Me', 3], ['ann', 5]) });
  assert.deepEqual(people.map((p) => [p.login, p.commits, p.shared.length]), [['ann', 9, 2], ['bob', 6, 1]]);
});

test('ignores a big project where the user is not a top 15 committer', () => {
  const crowd = Array.from({ length: 20 }, (_, i) => [`p${i}`, 100 - i]);
  const profile = { login: 'me', projects: [project('big/one', false)] };
  assert.deepEqual(rankPeople(profile, { 'big/one': list(...crowd, ['me', 1]) }), []);
});

test('an owned repo the user never committed to does not make its authors teammates', () => {
  const profile = { login: 'me', projects: [project('me/clone', true, { commits: 0 })] };
  assert.deepEqual(rankPeople(profile, { 'me/clone': list(['famous', 4000], ['other', 900]) }), []);
});

test('counts a mirror and a translation of the same history once', () => {
  const base = [['me', 900], ['a', 481], ['b', 461], ['c', 285]];
  const profile = { login: 'me', projects: [project('x/docs-ru', false, { stars: 1 }), project('x/docs', false, { stars: 9 })] };
  const committers = { 'x/docs': list(...base), 'x/docs-ru': list(['me', 990], ['lex', 687], ['a', 482], ['b', 461], ['kim', 388], ['c', 284]) };
  assert.deepEqual([...findCopies(profile, committers)], [['x/docs-ru', 'x/docs']]);
  assert.deepEqual(countedProjects(profile, committers).map((p) => p.repo), ['x/docs']);
});

test('a teammate’s identical copy of a small repo counts once', () => {
  const profile = { login: 'me', projects: [project('ann/bot', false), project('me/bot', true), project('me/other', true)] };
  const committers = { 'ann/bot': list(['me', 43], ['ann', 8]), 'me/bot': list(['me', 43], ['ann', 8]), 'me/other': list(['me', 43], ['ann', 8]) };
  assert.deepEqual([...findCopies(profile, committers)], [['ann/bot', 'me/bot']]);
});

test('spots a hard fork whose counts have drifted apart', () => {
  // Real numbers from elk-zone/elk and nimbus-town/nimbus.
  const profile = { login: 'me', projects: [project('elk/elk', false, { stars: 9 }), project('nimbus/nimbus', false)] };
  const committers = {
    'elk/elk': list(['me', 900], ['sxzz', 371], ['patak', 299], ['userquin', 233], ['shin', 55], ['dan', 289]),
    'nimbus/nimbus': list(['me', 700], ['sxzz', 371], ['patak', 315], ['userquin', 241], ['shin', 52], ['dan', 263]),
  };
  assert.equal(findCopies(profile, committers).get('nimbus/nimbus'), 'elk/elk');
});

test('small teams with similar commit counts are not mistaken for copies', () => {
  const profile = { login: 'me', projects: [project('me/a', true), project('me/b', true)] };
  const committers = { 'me/a': list(['me', 9], ['a', 7], ['b', 6], ['c', 5], ['e', 5]), 'me/b': list(['me', 9], ['a', 6], ['b', 6], ['c', 6], ['e', 5]) };
  assert.equal(countedProjects(profile, committers).length, 2);
});

test('keeps the user’s own hard fork when they hardly touched the original', () => {
  const crowd = Array.from({ length: 16 }, (_, i) => [`p${i}`, 900 - i]);
  const profile = { login: 'me', projects: [project('me/fork', true), project('big/orig', false, { stars: 99 })] };
  const people = rankPeople(profile, { 'me/fork': list(['me', 800], ['ann', 600], ...crowd), 'big/orig': list(...crowd, ['me', 1]) });
  assert.ok(logins(people).includes('ann'));
});

test('hides a helper bot but not a person whose name ends the same way', () => {
  const run = (login, other) => logins(rankPeople({ login, projects: [project('o/r', true)] }, { 'o/r': list([login, 9], [other, 5]) }));
  assert.deepEqual(run('antfu', 'antfubot'), []);
  assert.deepEqual(run('tal', 'talbot'), ['talbot']);
});

test('uses the repo’s own commit count when the user is listed', () => {
  assert.equal(commitsBy('me', project('me/a', true), list(['ME', 31])), 31);
  assert.equal(commitsBy('me', project('me/a', true), undefined), 5);
  assert.equal(placeOf('me', undefined), 0);
});

const person = (extra = {}) => ({ commits: 0, shared: [], theyFollow: false, userFollows: false, starred: [], forked: [], ...extra });

test('the score adds up as described and never passes 100', () => {
  assert.equal(scoreOf(person()).total, 0);
  assert.equal(scoreOf(person({ theyFollow: true, userFollows: true })).total, 20);
  assert.equal(scoreOf(person({ theyFollow: null, userFollows: true })).total, 10);
  assert.equal(scoreOf(person({ starred: Array(9).fill('a/b') })).stars, 10);
  assert.equal(scoreOf(person({ forked: ['me/a'] })).forks, 5);
  const near = (n, want) => assert.ok(Math.abs(scoreOf(person({ commits: n })).code - want) <= 1, `${n} commits`);
  near(10, 15); near(100, 30); near(1000, 45);
  assert.equal(scoreOf(person({ commits: 1e6, shared: [1, 2, 3, 4], theyFollow: true, userFollows: true, starred: Array(9), forked: Array(9) })).total, 100);
});

const team = { login: 'me', projects: [project('me/a', true)] };

test('merges every kind of tie into one person, whatever the letter case', () => {
  const [ann, ...rest] = connections(team, { 'me/a': list(['ann', 10], ['me', 3]) }, social(['ANN', 'fan'], ['ann'], ['Ann/x', 'me/y']));
  assert.deepEqual([ann.login, ann.commits, ann.theyFollow, ann.userFollows, ann.starred.length], ['ann', 10, true, true, 1]);
  assert.deepEqual(logins(rest), ['fan']);
});

test('a follow that was never read is unknown, not false', () => {
  const read = (all, checked) => connections(team, { 'me/a': list(['ann', 10], ['me', 3]) }, social([], [], [], all), checked)[0].theyFollow;
  assert.equal(read(true), false);
  assert.equal(read(false), null);
  assert.equal(read(false, { [followKey('Ann', 'Me')]: true }), true);
  assert.equal(read(false, { [followKey('Ann', 'Me')]: false }), false);
});

test('still ranks teammates when follows and stars are missing', () => {
  assert.equal(connections(team, { 'me/a': list(['ann', 10], ['me', 1]) }, null).length, 1);
});

test('people who forked the user’s repos count as connections, once per repo', () => {
  const forks = { forks: [['me/a', 'Ann', idOf('ann')], ['me/a', 'ann', idOf('ann')], ['me/b', 'ann', idOf('ann')], ['me/a', 'zoe', idOf('zoe')]] };
  const people = connections(team, { 'me/a': list(['ann', 10], ['me', 1]) }, social([], []), {}, forks);
  assert.deepEqual(people.map((p) => [p.login, p.forked.length, p.score.forks]), [['ann', 2, 10], ['zoe', 1, 5]]);
});
