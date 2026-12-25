import { Table } from './table.js';
import { Network } from './network.js';
import { askGitHub } from './direct.js';
import { ghostScene, loadingScene, orbitScene, ringScene } from './layout.js';
import { followGraph, peopleGraph, projectGraph, repoGraph, repoName, starGraph } from './graph.js';
import { commitsBy, committersOf, connections, countedProjects, DRAWN, findCopies, followKey, placeOf, rankPeople, TOP } from './data.js';

const $ = (id) => document.getElementById(id);
const num = (n) => n.toLocaleString('en');
const plural = (n, one, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;
const capital = (s) => s[0].toUpperCase() + s.slice(1);
const listed = (items) => new Intl.ListFormat('en').format(items);
const avatar = (id, s = 96) => `https://avatars.githubusercontent.com/u/${id}?s=${s}`;
const same = (a, b) => a?.toLowerCase() === b?.toLowerCase();

/** Builds an element. Text always goes in as text, never as HTML. */
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  el.append(...kids.flat().filter((x) => x != null && x !== false));
  return el;
}

function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg'), use = document.createElementNS(ns, 'use');
  svg.setAttribute('class', 'icon'); svg.setAttribute('aria-hidden', 'true');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

/** Up to three headline figures. A figure can be a number or ready-made text. */
const facts = (...pairs) => h('dl', { class: 'facts' }, pairs.map(([label, value]) =>
  h('div', {}, h('dt', {}, label), h('dd', {}, typeof value === 'number' ? num(value) : value))));
const back = (label, onclick) => h('button', { class: 'back', type: 'button', 'data-key': 'back', onclick }, icon('back'), label);
const outLink = (path) => h('a', { href: `https://github.com/${path}`, target: '_blank', rel: 'noopener', 'data-key': 'out' }, 'Open on GitHub', icon('out'));

// ---------- State ----------

const VIEWS = ['overview', 'commits', 'forks', 'follows', 'stars', 'projects'];
const SCAN = 40; // projects read up front
const SCAN_DIRECT = 25; // the same, when reading with the visitor's own small allowance
const SCAN_MORE = 40; // extra reads allowed when many of those turn out to be copies
const LIST = 40; // rows shown before "Show all"

/** What the address bar asks for, plus the small choices that go with it. */
const view = { user: null, tab: 'overview', repo: null, person: null, follow: 'all', where: 'all', all: false };

/**
 * Everything known about one person. Requests write to the object they were started
 * for, so an answer that arrives late can never end up on someone else's page.
 */
const newData = (user) => ({
  user, profile: null, committers: {}, scan: [], failed: new Set(), news: [], social: null, forks: null, missing: new Set(),
  follows: {}, checking: 0, unsure: false, asking: new Map(), busy: true, limit: null, error: null,
});
let d = null;
const recent = new Map(); // the last few people, so going back is instant

// ---------- The two ways to draw it ----------

// Orbit seats the strongest people around a table. Network draws everyone, and the lines between them.
const overlays = () => [...$('identity').children, $('look'), ...document.querySelectorAll('.hero > *')];
const makeStage = {
  orbit: () => new Table($('table'), $('words'), { onHover: markRow, onPick: pick, onTurn: (away) => { $('reset').hidden = !away; }, avoid: () => [...overlays(), $('hint'), $('reset')] }),
  network: () => new Network($('canvas'), { onHover: markRow, onPick: pick, avoid: () => [...overlays(), $('zoom')] }),
};
const stages = {}; // made when first used
let look, stage;
function setLook(next) {
  look = next;
  document.body.dataset.look = next;
  for (const b of $('look').children) b.setAttribute('aria-pressed', String(b.dataset.look === next));
  stage = stages[next] ??= makeStage[next]();
}
{
  let saved = null;
  try { saved = localStorage.getItem('look'); } catch {}
  setLook(saved === 'network' ? 'network' : 'orbit');
}
const inOrbit = () => look === 'orbit';
/** The graph that is out of sight forgets the last person as soon as the page moves on. */
let owner = null;
function claim(user) {
  if (owner === user) return;
  owner = user;
  for (const s of Object.values(stages)) if (s !== stage) s.clear();
}

let sceneFor = null; // builds the current orbit scene for any size, so it can be saved larger than the screen
/** Shows an orbit scene. `name` says which view it belongs to, `idle` how the table moves by itself. */
function paint(build, name, idle = null) {
  sceneFor = build;
  stage.idle = idle;
  stage.show(build(stage.size()), name);
}
/** The legend is written after the graph is drawn. If it took another line, the graph has to fit the rest. */
function refit() {
  const { w, h: tall } = stage, now = stage.size();
  if (inOrbit() && sceneFor && (now.w !== w || now.h !== tall)) stage.show(sceneFor(now), stage.name);
}
/** Just the person, before anything is known about them. */
function drawAlone(login, picture, name) {
  if (inOrbit()) return picture ? paint((size) => ringScene({ centre: centre(), people: [], ...size }), name) : paint(ghostScene, name, 'spin');
  stage.show({ nodes: [{ id: 'me', kind: 'person', hub: true, label: login, avatar: picture, r: 25, push: 7, rank: -100 }], links: [] }, name);
}

// ---------- Address bar ----------

function readAddress() {
  const [, u, user, tab, ...rest] = location.pathname.split('/').map((s) => { try { return decodeURIComponent(s); } catch { return ''; } });
  if (u !== 'u' || !user) return { user: null };
  if (tab === 'repo' && rest.length >= 2) return { user, tab: 'projects', repo: `${rest[0]}/${rest[1]}`, person: null };
  return { user, tab: VIEWS.includes(tab) ? tab : 'overview', repo: null, person: new URLSearchParams(location.search).get('with') };
}

function address({ user, tab = 'overview', repo = null, person = null }) {
  if (!user) return '/';
  const path = `/u/${encodeURIComponent(user)}` + (repo ? `/repo/${repo.split('/').map(encodeURIComponent).join('/')}` : tab === 'overview' ? '' : `/${tab}`);
  return person ? `${path}?with=${encodeURIComponent(person)}` : path;
}

const narrow = matchMedia('(max-width: 944px)');
const scrollNow = () => (narrow.matches ? scrollY : $('panel').scrollTop);
const scrollBack = (y) => { if (narrow.matches) scrollTo(0, y); else $('panel').scrollTop = y; };

/** Goes to a page. `focus` names what should hold keyboard focus once it is drawn. */
function go(to, focus = 'heading') {
  const stay = same(to.user, view.user) && to.tab === view.tab && { follow: view.follow, where: view.where };
  const next = address(to);
  if (next !== location.pathname + location.search) {
    history.replaceState({ scroll: scrollNow(), all: view.all, follow: view.follow, where: view.where }, '');
    history.pushState(stay || null, '', next);
  }
  focusNext = focus;
  route(null, stay);
}

async function route(saved, stay = saved) {
  const before = { ...view };
  Object.assign(view, { tab: 'overview', repo: null, person: null }, readAddress(), { all: saved?.all ?? false, follow: stay?.follow ?? 'all', where: stay?.where ?? 'all' });
  clearInterval(demoTimer);
  setStatus('');
  document.body.dataset.page = view.user ? 'user' : 'home';
  claim(view.user?.toLowerCase() ?? 'home');
  if (!view.user) {
    d = null;
    document.body.dataset.state = '';
    $('views').hidden = $('save').hidden = true;
    stage.hold(null);
    document.title = 'Git Graphs';
    return demo();
  }
  if (!same(d?.user, view.user) || (d.error && !d.busy)) {
    d = recent.get(view.user.toLowerCase()) ?? null;
    if (!d || d.error) load(view.user); else $('find').elements.user.value = d.profile?.login ?? d.user;
  }
  render();
  // On phones the page scrolls, so opening a person should bring the details into view.
  if (saved) scrollBack(saved.scroll ?? 0);
  else if (narrow.matches && view.person && same(before.user, view.user)) $('panel').scrollIntoView({ block: 'start' });
  else scrollBack(0);
  if (d.profile && !d.busy) {
    say();
    fillGaps(d);
  }
}

// ---------- Loading ----------

/** Codes that mean the answer itself is no, so asking again elsewhere would not help. */
const FINAL = ['not_found', 'hidden', 'bad_request'];
let serverRests = 0; // until when to leave this site's server alone

/** Asks this site's server and, whenever that fails, GitHub itself from the visitor's browser. */
async function get(path) {
  if (Date.now() > serverRests) {
    try { return await askServer(path); } catch (e) {
      if (FINAL.includes(e.code)) throw e;
      if (['rate_limited', 'too_many', 'no_token', 'bad_token', 'slow'].includes(e.code)) serverRests = Date.now() + 60_000;
      return askGitHub(path).catch((second) => { throw FINAL.includes(second.code) ? second : e; });
    }
  }
  return askGitHub(path);
}

async function askServer(path) {
  let res;
  try { res = await fetch(path, { signal: AbortSignal.timeout(/repo|follow\?/.test(path) ? 25_000 : 45_000) }); } catch (e) { throw Object.assign(new Error('Could not reach the site. Check your connection and try again.'), { code: e.name === 'TimeoutError' ? 'slow' : 'offline' }); }
  const body = await res.json().catch(() => null);
  if (!res.ok || !body) throw Object.assign(new Error(body?.message ?? 'The server gave an unexpected answer.'), { code: body?.error });
  return body;
}

/** Runs jobs a few at a time. */
async function inParallel(items, width, job) {
  const queue = [...items];
  await Promise.all(Array.from({ length: width }, async () => { while (queue.length) await job(queue.shift()); }));
}

const isLimit = (e) => e.code === 'rate_limited' || e.code === 'too_many';
const redraw = (data) => { if (data === d && data.profile) render(); };

async function load(user) {
  const data = d = newData(user);
  document.title = `${user} · Git Graphs`;
  $('find').elements.user.value = user;
  $('identity').replaceChildren();
  document.body.dataset.state = ''; // after an error the graph is hidden, and it can't be drawn while it is
  stage.hold(null);
  drawAlone(user, null, `new ${user}`);
  setStatus(`Finding ${user}`);
  announce(`Finding ${user} on GitHub`);
  const rest = Promise.all([readPart(data, 'social'), readPart(data, 'forks')]); // slow for popular accounts, so they start right away
  try {
    data.profile = await get(`/api/profile?user=${user.toLowerCase()}`);
    recent.delete(user.toLowerCase());
    recent.set(user.toLowerCase(), data);
    if (recent.size > 8) recent.delete(recent.keys().next().value);
    redraw(data);
    if (data === d && !data.profile.projects.length) setStatus('Reading follows and forks');
    await Promise.all([scanProjects(data), rest]);
    await checkTop(data);
  } catch (e) {
    data.error = e;
  }
  finish(data);
}

function finish(data) {
  data.busy = false;
  if (data !== d) return;
  setStatus('');
  render();
  say();
  if (data.profile) fillGaps(data);
}

/**
 * Reads who committed to the person's most active projects. If many turn out to be
 * copies of one another, it reads further down the list to make up for them.
 */
async function scanProjects(data) {
  const names = data.profile.projects.map((p) => p.repo);
  data.scan = names.slice(0, data.profile.direct ? SCAN_DIRECT : SCAN);
  await readRepos(data, data.scan);
  while (!data.profile.direct && !data.limit && data.scan.length < Math.min(names.length, SCAN + SCAN_MORE)) {
    const short = findCopies(data.profile, ranked(data)).size - (data.scan.length - SCAN);
    if (short < 4) break;
    const more = names.slice(data.scan.length, Math.min(data.scan.length + short, SCAN + SCAN_MORE));
    data.scan = [...data.scan, ...more];
    await readRepos(data, more);
  }
}

async function readRepos(data, names) {
  let left = names.filter((r) => !committersOf(data.committers, r));
  for (let round = 0; round < 2 && left.length && !data.limit; round++) {
    const missed = [];
    await inParallel(left, 12, async (repo) => {
      if (data.limit || !await readRepo(data, repo)) missed.push(repo); else data.news = [repo, ...data.news].slice(0, 5);
      if (data !== d) return;
      const { done, all } = progress(data);
      setStatus(`Reading who committed: ${done} of ${plural(all, 'project')}`, done / all);
      drawSoon();
    });
    left = missed;
  }
}

/** Reads one repo's committers. Resolves to whether it worked. */
function readRepo(data, repo) {
  const key = repo.toLowerCase();
  if (data.asking.has(key)) return data.asking.get(key);
  const [owner, name] = key.split('/');
  const job = get(`/api/repo?owner=${owner}&repo=${name}`)
    .then((answer) => { data.committers[key] = answer; data.failed.delete(key); return true; })
    .catch((e) => { if (isLimit(e) && data.scan.some((r) => same(r, repo))) data.limit = e.code; data.failed.add(key); return false; })
    .finally(() => data.asking.delete(key));
  data.asking.set(key, job);
  return job;
}

/** Reads 'social' (follows and stars) or 'forks'. */
async function readPart(data, part) {
  try {
    data[part] = await get(`/api/${part}?user=${data.user.toLowerCase()}`);
    data.missing.delete(part);
    redraw(data);
  } catch (e) {
    if (isLimit(e)) data.limit = e.code;
    data.missing.add(part);
  }
}

/** Looks up follows that were too far down a long list to have been read. */
async function checkFollows(data, people) {
  const me = data.profile.login, ask = [];
  for (const p of people) {
    if (p.theyFollow === null) ask.push([p.login, me]);
    if (p.userFollows === null) ask.push([me, p.login]);
  }
  const fresh = ask.filter(([by, user]) => !(followKey(by, user) in data.follows));
  if (!data.social || data.limit || !fresh.length) return false;
  data.checking++;
  data.missing.delete('checks');
  await inParallel(fresh, 10, async ([by, user]) => {
    if (data.limit) return;
    try {
      data.follows[followKey(by, user)] = (await get(`/api/follow?by=${by.toLowerCase()}&user=${user.toLowerCase()}`)).follows;
    } catch (e) { if (isLimit(e)) data.limit = e.code; data.missing.add('checks'); }
  });
  data.checking--;
  return true;
}

const open = (p) => Number(p.theyFollow === null) + Number(p.userFollows === null);
/** People whose unchecked follows could still lift them into the top of the ranking. */
function contenders(data) {
  const all = everyone(data), bar = all[TOP - 1]?.score.total ?? 0;
  return all.filter((p) => open(p) && p.score.total + 10 * open(p) >= bar);
}

/** Settles the top of the ranking. Checking someone can move the bar, so it looks again. */
async function checkTop(data) {
  if (!data.profile.direct) for (let i = 0; i < 3 && await checkFollows(data, contenders(data).slice(0, 40)); i++);
  data.unsure = contenders(data).length > 0;
}

/** Reads whatever the page being looked at still lacks. */
async function fillGaps(data) {
  const { repo, tab, person } = view;
  if (repo && !committersOf(data.committers, repo) && !data.failed.has(repo.toLowerCase())) {
    await readRepo(data, repo);
    if (data === d && same(view.repo, repo)) { render(); say(); }
    return;
  }
  if (repo) return;
  const chosen = person && everyone(data).find((p) => same(p.login, person));
  const lists = !chosen && tab === 'follows' && !data.profile.direct && followLists(data);
  // For mutual follows, look at everyone known to follow one way.
  const people = chosen ? [chosen] : lists ? (view.follow === 'mutual' ? lists.all.filter(open).slice(0, 30) : lists[view.follow].slice(0, TOP)) : [];
  const job = checkFollows(data, people);
  if (data.checking) redraw(data);
  if (await job && data === d) { render(); say(); }
}

async function retry() {
  const data = d;
  serverRests = 0;
  if (data.error || data.profile.missingYears.length || data.profile.missingCommits) { recent.delete(data.user.toLowerCase()); focusNext = 'heading'; load(data.user); return render(); }
  Object.assign(data, { busy: true, limit: null });
  data.missing.delete('checks'); // a check that is still needed and fails puts it back
  focusNext = 'heading';
  render();
  if (view.repo) await readRepo(data, view.repo);
  await Promise.all([scanProjects(data), ...['social', 'forks'].filter((p) => !data[p]).map((p) => readPart(data, p))]);
  await checkTop(data);
  finish(data);
}

// ---------- Words that must stay true ----------

/** Only the scanned projects count towards rankings, so opening another one never changes them. */
const ranked = (data) => Object.fromEntries(data.scan.map((r) => [r.toLowerCase(), committersOf(data.committers, r)]).filter(([, c]) => c));
const everyone = (data = d) => connections(data.profile, ranked(data), data.social, data.follows, data.forks);
const unread = () => d.scan.filter((r) => !committersOf(d.committers, r)).length;
const complete = () => !d.limit && !unread() && !d.missing.size && !d.profile.missingYears.length && !d.profile.missingCommits;
/** How far the reading has come. Follows and stars count as one step, and so do forks. */
function progress(data) {
  const done = data.scan.filter((r) => committersOf(data.committers, r)).length;
  return { done, all: data.scan.length, part: data.scan.length ? (done + Number(!!data.social) + Number(!!data.forks)) / (data.scan.length + 2) : 0 };
}

/** Says so whenever GitHub left something out, so a partial ranking never passes as a full one. */
function notice() {
  if (d.busy || complete()) return null;
  const gaps = [unread() && plural(unread(), 'project'), d.missing.has('social') && 'follows and stars', d.missing.has('forks') && 'forks', d.missing.has('checks') && 'some follows', d.profile.missingCommits && 'work in other people’s repos', d.profile.missingYears.length && `work from ${listed(d.profile.missingYears.map(String))}`].filter(Boolean);
  return h('div', { class: 'notice' }, d.limit
    ? `${d.limit === 'too_many' ? 'That was a lot of lookups in a short time' : 'GitHub’s limit is used up for now'}, so this is incomplete. Try again in a while.`
    : `GitHub didn’t return ${listed(gaps)}, so this is incomplete.`,
  h('button', { type: 'button', 'data-key': 'retry', onclick: retry }, 'Retry'));
}

/** Projects GitHub won't list committers for, and whether they are most of the person's work. */
function leftOut() {
  const huge = d.profile.projects.filter((p) => committersOf(d.committers, p.repo)?.tooBig);
  const total = d.profile.projects.reduce((s, p) => s + p.commits, 0);
  const names = listed(huge.map((p) => p.repo));
  return {
    names, main: huge.reduce((s, p) => s + p.commits, 0) > total / 2 ? `Outside ${listed(huge.map((p) => repoName(p.repo)))}, ` : '',
    note: huge.length > 0 && h('p', { class: 'note' }, `Leaves out ${names}, because GitHub doesn’t list committers for ${huge.length === 1 ? 'a repo' : 'repos'} that large.`),
  };
}

const followWords = (p) => {
  const { login } = d.profile;
  if (p.theyFollow && p.userFollows) return 'follow each other';
  if (p.theyFollow) return `follows ${login}`;
  if (p.userFollows) return `followed by ${login}`;
  return '';
};
const tieWords = (p) => capital([p.commits && `${plural(p.commits, 'commit')} across ${plural(p.shared.length, 'repo')}`, followWords(p),
  p.starred.length && `${plural(p.starred.length, 'repo')} starred`, p.forked.length && `forked ${plural(p.forked.length, 'repo')}`].filter(Boolean).join(', '));

// ---------- Panel, focus and announcements ----------

let focusNext = null;

/** Fills the panel, skipping anything falsy, and keeps the reader's place in it. */
function panel(...kids) {
  const el = $('panel');
  const active = el.contains(document.activeElement) ? document.activeElement.dataset.key : null;
  const open = el.querySelector('details')?.open;
  el.replaceChildren(...kids.flat().filter(Boolean));
  if (open && el.querySelector('details')) el.querySelector('details').open = true;
  const typing = document.activeElement?.tagName === 'INPUT'; // never pull someone out of the search box
  const want = focusNext && !d?.busy && !typing ? focusNext : active;
  if (focusNext && !d?.busy) focusNext = null;
  if (!want) return;
  const heading = el.querySelector('h2');
  if (heading) heading.tabIndex = -1;
  (want !== 'heading' && el.querySelector(`[data-key="${CSS.escape(want)}"]`) || heading)?.focus({ preventScroll: true });
}

/** The small message over the graph, with an optional progress line. For the eye only. */
function setStatus(text, progress = 0) {
  $('status').textContent = text;
  $('status').style.setProperty('--p', progress);
}

const announce = (text) => { $('live').textContent = text; };
const say = () => announce($('panel').querySelector('h2')?.textContent ?? '');

let soon = 0;
/** Answers arrive in bursts while loading, so draw at most a few times a second. */
function drawSoon() {
  soon ||= setTimeout(() => { soon = 0; if (d?.profile) render(); }, 250);
}

function render() {
  if (!d) return;
  const { profile, error } = d;
  const { repo, tab } = view;
  document.body.dataset.state = error ? 'error' : '';
  $('views').hidden = !profile;
  $('save').hidden = !profile || d.busy; // a half-read graph would be saved under the wrong name
  $('views').style.setProperty('--at', VIEWS.indexOf(tab));
  for (const b of $('views').children) b.setAttribute('aria-pressed', String(b.dataset.view === tab));
  $('caption').replaceChildren();
  if (error) {
    document.title = `${error.code === 'not_found' ? 'Not found' : 'Couldn’t load'} · Git Graphs`;
    return panel(failure(error));
  }
  if (!profile) return showLoading();
  document.title = `${repo ?? profile.login} · Git Graphs`;
  $('identity').replaceChildren(
    h('h1', { dir: 'auto', title: repo ?? profile.name }, repo ? repoName(repo) : profile.name || profile.login),
    h('p', {}, repo ? `Committers to ${repo}` : `@${profile.login}, on GitHub since ${profile.since}`));
  const show = { overview: showOverview, commits: showCommits, forks: showForks, follows: showFollows, stars: showStars, projects: showProjects };
  if (repo) showRepo(); else if (d.busy && tab !== 'projects' && !view.person) showLoading(); else show[tab]();
  refit();
}

const me = () => ({ login: d.profile.login, avatar: avatar(d.profile.id, 240) });
const key = (...items) => items.map(([style, label]) => h('span', { class: 'key' }, h('i', { class: `dot ${style}` }), label));
const centre = () => ({ id: 'centre', kind: 'person', avatar: avatar(d.profile.id, 240) });
const repoKey = () => (inOrbit() ? [['', 'Their own repo'], ['hollow', 'Someone else’s repo']] : [['square', 'Their own repo'], ['square hollow', 'Someone else’s repo']]);
const SCORE_KEY = [['', 'Working together'], ['follows', 'Follows'], ['stars', 'Stars'], ['forks', 'Forks']];
const TIE_KEY = [['line', 'Commits'], ['line forks', 'Forks'], ['line follows', 'Follows'], ['line stars', 'Stars']];
const dot = (own) => h('i', { class: `dot ${inOrbit() ? '' : 'square'} ${own ? '' : 'hollow'}` });

/** A list row. Pointing at it or focusing it lights up the same thing on the graph. */
function row({ id, lead, title, sub, value, onclick, href }) {
  const light = { onpointerenter: () => stage.hover(id), onpointerleave: () => stage.hover(null), onfocus: (e) => e.target.matches(':focus-visible') && stage.hover(id), onblur: () => stage.hover(null) };
  const inside = [h('span', { class: 'lead' }, lead), h('span', {}, h('b', { title }, title), h('small', {}, sub)), h('span', { class: 'v' }, value)];
  return h('li', {}, href
    ? h('a', { class: 'row', href, target: '_blank', rel: 'noopener', 'data-key': id, ...light }, inside)
    : h('button', { class: 'row', type: 'button', 'data-id': id, 'data-key': id, onclick, ...light }, inside));
}

const personRow = (p, i, sub, value, onclick) => row({
  id: `person:${p.login}`, title: p.login, sub, value: typeof value === 'number' ? num(value) : value, onclick,
  lead: [h('span', { class: 'n' }, String(i + 1)), h('img', { src: avatar(p.id, 160), crossorigin: 'anonymous', alt: '', loading: 'lazy', width: 34, height: 34 })] });

const openRepo = (repo) => go({ user: d.profile.login, repo });
const openPerson = (login) => go({ user: d.profile.login, tab: view.tab, person: login });
const closePerson = () => go({ user: d.profile.login, tab: view.tab }, `person:${view.person}`);

// ---------- Loading, shown live ----------

/** The projects being read, the people found so far, and what is still to come. */
function showLoading() {
  const { profile, news } = d;
  const { done, all, part } = progress(d);
  const people = profile ? rankPeople(profile, ranked(d)) : [];
  if (all) {
    // The graph itself grows while it is read: waiting projects are faint, and their people appear with them.
    const projects = new Map(profile.projects.map((p) => [p.repo, p]));
    const repos = d.scan.map((repo) => ({ repo, own: projects.get(repo).own, commits: projects.get(repo).commits, waiting: !committersOf(d.committers, repo) }));
    stage.hold(null);
    if (inOrbit()) {
      const scene = {
        centre: centre(), progress: part,
        repos: repos.map((r) => ({ repo: r.repo, own: r.own, done: !r.waiting, fresh: news.slice(0, 2).includes(r.repo) })),
        people: people.slice(0, 9).map((p) => ({ id: `person:${p.login}`, login: p.login, avatar: avatar(p.id, 160), n: p.commits, repos: p.shared.slice(0, 2).map((x) => x.repo) })),
      };
      paint((size) => loadingScene({ ...scene, ...size }), 'loading', 'spin');
    } else stage.show(peopleGraph({ me: me(), people, repos, layers: new Set(['code']), value: (p) => p.commits, sub: (p) => num(p.commits) }), `of ${profile.login}`);
  } else if (profile) drawAlone(profile.login, me().avatar, `new ${profile.login}`);
  const step = (state, title, text) => h('li', { class: state }, h('i', {}), h('b', {}, title), h('small', {}, text));
  const got = (part, text) => (d[part] ? ['done', text(d[part])] : d.missing.has(part) ? ['', 'No answer'] : ['now', 'Reading']);
  const [social, forks] = [got('social', (x) => plural(x.followers.total, 'follower')), got('forks', (x) => plural(x.total, 'fork'))];
  const last = all && done === all && !['social', 'forks'].some((p) => !d[p] && !d.missing.has(p));
  panel(h('h2', {}, profile ? `Mapping ${profile.login}’s network` : `Finding ${d.user}`),
    facts(['Projects', `${num(done)} / ${num(all)}`], ['People', people.length], ['Commits', people.reduce((s, p) => s + p.commits, 0)]),
    h('div', { class: 'meter', style: `--p:${part}` }),
    h('ul', { class: 'steps', style: `--clock:-${Math.round(performance.now()) % 800}ms` }, // spinners carry on where they were
      step(profile ? 'done' : 'now', 'Profile and projects', profile ? `${num(profile.projects.length)} found` : 'Asking GitHub'),
      step(!profile ? '' : done < all ? 'now' : 'done', 'Who committed', !profile ? 'Next' : `${done} of ${all} read`),
      step(forks[0], 'Who forked their repos', forks[1]),
      step(social[0], 'Follows and stars', social[1]),
      step(last ? 'now' : '', 'Ranking', last ? 'Checking follows' : 'Last')),
    news.length > 0 && [h('h3', {}, 'Just read'), h('ul', { class: 'feed' }, news.map((repo) => {
      const c = committersOf(d.committers, repo);
      return h('li', { 'data-new': repo === news[0] ? '' : null }, h('b', {}, repoName(repo)),
        h('span', { class: 'faces' }, c.people.slice(0, 4).map(([, id]) => h('img', { src: avatar(id, 160), crossorigin: 'anonymous', alt: '', width: 24, height: 24 }))),
        h('small', {}, c.tooBig ? 'too large to list' : `${c.more ? '100+' : num(c.people.length)} ${c.people.length === 1 ? 'person' : 'people'}`));
    }))]);
}

// ---------- People tabs ----------

/**
 * Shared shape of the people tabs: the graph, and the strongest 15 listed. `orbit` says how those
 * 15 look around the table, `network` which points and lines to draw for everyone.
 */
function showPeople({ people, orbit, network, words, value, heading, lead, figures, extra, notes, empty }) {
  const best = people.slice(0, TOP);
  const chosen = view.person && (people.find((p) => same(p.login, view.person)) ?? everyone().find((p) => same(p.login, view.person)));
  if (d.busy && !chosen) return showLoading();
  // Whoever is picked is always drawn, even from far down the list.
  if (inOrbit()) {
    const ring = chosen && people.includes(chosen) && !best.includes(chosen) ? [...best.slice(0, TOP - 1), chosen] : best;
    const scene = {
      centre: centre(), hubs: orbit.hubs?.(ring) ?? [], spokes: !orbit.hubs, top: orbit.top,
      people: ring.map((p) => ({ id: `person:${p.login}`, login: p.login, avatar: avatar(p.id, 160), segments: orbit.segments(p), sub: orbit.sub?.(p) })),
    };
    paint((size) => ringScene({ ...scene, ...size }), `${d.profile.login} ${view.tab}${view.follow}${view.where}`);
  } else {
    const at = people.indexOf(chosen);
    const all = at > 80 ? [...people.slice(0, 80), chosen, ...people.slice(80).filter((p) => p !== chosen)] : people;
    stage.show(network.graph(all), `${view.tab === 'overview' || view.tab === 'commits' ? `of ${d.profile.login}` : `${view.tab} of ${d.profile.login}`}${view.follow}${view.where}`.replace(/allall$/, ''));
  }
  if (best.length) $('caption').append(...(inOrbit() ? orbit : network).caption);
  stage.hold(chosen ? `person:${chosen.login}` : null);
  if (chosen) return showPerson(everyone().find((p) => p.login === chosen.login));
  const title = !complete() ? 'This ranking is incomplete' : best.length ? heading : empty[0];
  panel(notice(), h('h2', {}, title),
    h('p', {}, best.length ? lead : complete() ? empty[1] : 'Nothing could be read yet.'),
    best.length > 0 && facts(...figures), extra,
    h('ol', { class: 'rows' }, best.map((p, i) => personRow(p, i, words(p), value(p), () => openPerson(p.login)))),
    notes, viaBrowser());
}

/** Says so when the reading was done from the visitor's browser, which sees less. */
const viaBrowser = () => d.profile.direct && h('p', { class: 'note' }, `Read straight from GitHub by your browser, because this site’s own connection is resting. It covers less: the latest 100 commits, ${SCAN_DIRECT} projects, and the first 100 followers, followed accounts and stars.`);

const chips = (names, on, pick) => h('div', { class: 'chips', role: 'group', 'aria-label': 'Show' }, Object.entries(names).map(([k, label]) =>
  h('button', { type: 'button', 'data-key': `chip:${k}`, 'aria-pressed': String(on === k), onclick: () => pick(k) }, label)));
/** Changes a filter within a tab. */
function refine(change) {
  Object.assign(view, change, { person: null });
  history.replaceState({ follow: view.follow, where: view.where }, '', address({ user: d.profile.login, tab: view.tab }));
  render(); say(); fillGaps(d);
}

/** "18" when every follow was read, "18+" when more may exist. */
const mutualCount = (people) => {
  if (!d.social) return 'Unknown';
  const n = people.filter((p) => p.theyFollow && p.userFollows).length;
  const maybe = people.some((p) => (p.theyFollow && p.userFollows === null) || (p.userFollows && p.theyFollow === null));
  return maybe || (d.social && !d.social.followers.all && !d.social.following.all) ? `${num(n)}+` : num(n);
};

/** Why nobody is ranked: the honest reason, not just "nobody". */
function nobody() {
  const { login, projects } = d.profile;
  const lists = projects.map((p) => committersOf(d.committers, p.repo)).filter(Boolean);
  const others = lists.some((c) => c.people.some(([l]) => !same(l, login)));
  const linked = lists.some((c) => placeOf(login, c));
  const { names } = leftOut();
  if (!projects.length) return 'No public projects to read. Forks are left out.';
  if (others) return `${login} isn’t a top ${TOP} committer in the shared projects, so nobody is ranked. Open a project to see who committed.`;
  if (names) return `Nobody to rank. GitHub doesn’t list committers for ${names}.`;
  return linked ? `${login} is the only committer GitHub links to an account in these projects.` : 'No commits in these projects are linked to a GitHub account.';
}

function showOverview() {
  const { login } = d.profile;
  const all = everyone(), [first] = all;
  const out = leftOut();
  showPeople({
    people: all, value: (p) => p.score.total,
    words: (p) => (p.commits ? `${plural(p.commits, 'commit')} across ${plural(p.shared.length, 'repo')}` : tieWords(p)), // the graph shows the rest
    orbit: {
      segments: (p) => [{ n: p.score.code, color: 'code' }, { n: p.score.follows, color: 'follows' }, { n: p.score.stars, color: 'stars' }, { n: p.score.forks, color: 'forks' }],
      caption: [...key(...SCORE_KEY), 'A fuller ring, closer in, is a stronger connection.'],
    },
    network: {
      graph: (all) => peopleGraph({ me: me(), people: all, repos: reposOf(), layers: new Set(['code', 'forks', 'follows', 'stars']), commitsOf: ownCommits(), value: (p) => p.score.total, sub: (p) => String(p.score.total) }),
      caption: [...key(...TIE_KEY, ...repoKey()), 'Larger people have a stronger connection.'],
    },
    heading: first && `${first.commits ? out.main : ''}${first.login} is ${login}’s strongest connection`,
    lead: first && `${tieWords(first)}.`,
    figures: [['People', all.length], ['Worked with', all.filter((p) => p.commits).length], ['Mutual follows', mutualCount(all)]],
    empty: ['No connections yet', `Nobody has forked ${login}’s repos or follows them, and they haven’t followed or starred anyone. ${nobody()}`],
    notes: [out.note, d.unsure && h('p', { class: 'note' }, 'Not every follow could be checked, so people near the bottom may be a few points short.'), h('details', { class: 'how' }, h('summary', { 'data-key': 'how' }, 'How the score works'), h('ul', {},
      h('li', {}, 'Commits: up to 45 points. 10 commits is about 15, 100 is about 30, and 1,000 or more is 45.'),
      h('li', {}, 'Shared repos: 5 points each, up to 15.'),
      h('li', {}, 'Follows: 10 points for each direction.'),
      h('li', {}, `Stars: 5 points for each of their repos ${login} starred, up to 10. GitHub doesn’t reveal who starred ${login}’s repos.`),
      h('li', {}, `Forks: 5 points for each of ${login}’s repos they forked, up to 10.`)))],
  });
}

/** The projects on the graph, copies left out. `only` narrows them to own or other people's repos. */
const reposOf = (only = () => true) => countedProjects(d.profile, ranked(d)).filter((p) => only(p.own))
  .map((p) => ({ repo: p.repo, own: p.own, commits: commitsBy(d.profile.login, p, committersOf(d.committers, p.repo)) }));

/** How many commits the user has in a project that isn't counted above. Copies say 0. */
function ownCommits() {
  const copies = findCopies(d.profile, ranked(d)), projects = new Map(d.profile.projects.map((p) => [p.repo, p]));
  return (repo) => (projects.has(repo) && !copies.has(repo) ? projects.get(repo).commits : 0);
}

function showCommits() {
  const { profile } = d;
  const { login } = profile;
  const { where } = view;
  const here = (own) => where === 'all' || own === (where === 'own');
  const people = everyone().filter((p) => p.commits).map((p) => { const shared = p.shared.filter((s) => here(s.own)); return { ...p, shared, commits: shared.reduce((n, s) => n + s.commits, 0) }; })
    .filter((p) => p.commits).sort((a, b) => b.commits - a.commits || b.shared.length - a.shared.length);
  const [first] = people;
  const out = leftOut();
  const counted = countedProjects(profile, ranked(d)).filter((p) => here(p.own));
  const place = { all: '', own: `, in ${login}’s own repos`, others: ', in other people’s repos' }[where];
  showPeople({
    people, value: (p) => p.commits,
    orbit: {
      segments: (p) => [{ n: p.commits, color: 'code' }],
      hubs: (ring) => {
        // Three lines a person at most, and only the busiest repos, or the lines hide one another.
        const mine = new Map(ring.map((p) => [p.login, new Set(p.shared.slice(0, 3).map((s) => s.repo))]));
        const names = new Map(ring.map((p) => [p.login.toLowerCase(), p.login]));
        const mains = new Set(ring.map((p) => p.shared[0].repo));
        const weight = (x) => x.links.reduce((s, l) => s + l.n, 0);
        return counted.map((p) => ({
          id: `repo:${p.repo}`, label: repoName(p.repo), color: 'code', hollow: !p.own,
          links: committersOf(d.committers, p.repo).people.filter(([l]) => mine.get(names.get(l.toLowerCase()))?.has(p.repo)).map(([l, , n]) => ({ id: `person:${names.get(l.toLowerCase())}`, n })),
        })).filter((x) => x.links.length).sort((a, b) => weight(b) - weight(a)).filter((x, i) => i < 8 || mains.has(x.id.slice(5)));
      },
      caption: [...key(...repoKey()), 'A fuller ring means more commits. Lines lead to the main repos they share.'],
    },
    network: {
      graph: (all) => peopleGraph({ me: me(), people: all, repos: reposOf(here), layers: new Set(['code']), value: (p) => p.commits, sub: (p) => num(p.commits) }),
      caption: [...key(...repoKey()), 'Thicker lines and larger people mean more commits.'],
    },
    words: (p) => (p.shared.length > 1 ? `across ${p.shared.length} repos` : `in ${repoName(p.shared[0].repo)}`),
    extra: chips({ all: 'All repos', own: 'Their own', others: 'Other people’s' }, where, (k) => refine({ where: k })),
    heading: first && (where === 'own' ? `${first.login} has committed most to ${login}’s own repos` : `${out.main}${first.login} has worked with ${login} most${place}`),
    lead: first && `${plural(first.commits, 'commit')} across ${plural(first.shared.length, 'repo')} they share.`,
    figures: [['People', people.length], ['Commits', people.reduce((s, p) => s + p.commits, 0)], ['Shared repos', new Set(people.flatMap((p) => p.shared.map((s) => s.repo))).size]],
    empty: where === 'all' ? ['Nobody to rank yet', nobody()] : ['Nobody here', `No one else has linked commits in ${where === 'own' ? `${login}’s own repos` : `other people’s repos where ${login} is a top ${TOP} committer`}.`],
    notes: [out.note, h('p', { class: 'note' }, `${people.length > TOP ? `Showing the top ${TOP} of ${num(people.length)}. ` : ''}` +
      `Counts the ${plural(counted.length, 'project')} ${login} has committed to and ${{ all: `either owns or is a top ${TOP} committer in`, own: 'owns', others: `is a top ${TOP} committer in, without owning them` }[where]}` +
      `${d.scan.length < profile.projects.length ? `, out of their ${d.scan.length} most active` : ''}. Copies of the same history count once.`)],
  });
}

function showForks() {
  const { profile: { login }, forks } = d;
  const people = everyone().filter((p) => p.forked.length).sort((a, b) => b.forked.length - a.forked.length || b.score.total - a.score.total);
  const [first] = people;
  const repos = [...new Set(people.flatMap((p) => p.forked))].map((repo) => ({ repo, own: true, commits: people.filter((p) => p.forked.includes(repo)).length, color: 'soft' }));
  showPeople({
    people, value: (p) => p.forked.length,
    orbit: {
      segments: (p) => [{ n: p.forked.length, color: 'forks' }],
      hubs: (ring) => [...new Set(ring.flatMap((p) => p.forked))].slice(0, 8).map((repo) => ({
        id: `repo:${repo}`, label: repoName(repo), color: 'forks', hollow: false,
        links: ring.filter((p) => p.forked.includes(repo)).map((p) => ({ id: `person:${p.login}`, n: 1 })),
      })),
      caption: [...key(['forks', 'Forked repos']), 'A fuller ring means they forked more repos. Lines lead to what they forked.'],
    },
    network: {
      graph: (all) => peopleGraph({ me: me(), people: all, repos, layers: new Set(['forks']), value: (p) => p.forked.length, sub: (p) => plural(p.forked.length, 'fork') }),
      caption: [...key(['line forks', 'Forked'], ['square', 'Their own repo']), 'Every point is someone with their own copy.'],
    },
    words: (p) => (p.forked.length > 1 ? `${repoName(p.forked[0])} and ${p.forked.length - 1} more` : repoName(p.forked[0])),
    heading: first && (people.length === 1 ? `${first.login} has forked ${login}’s work` : first.forked.length > 1 ? `${first.login} has forked ${login}’s repos most` : `${forks?.all ? '' : 'At least '}${plural(people.length, 'person has', 'people have')} forked ${login}’s repos`),
    lead: 'Anyone who also works with them comes first among equals.',
    figures: forks ? [['Forks', forks.total], ['People', forks.all ? people.length : `${num(people.length)}+`], ['Repos forked', new Set(forks.forks.map(([r]) => r)).size]] : [],
    empty: ['No forks yet', `Nobody has a public fork of ${login}’s repos.`],
    notes: h('p', { class: 'note' }, `Counts public forks owned by people. ${forks && !forks.all ? `Covers the latest 100 forks of each of their ${forks.read} most starred repos. ` : ''}Private forks and organisations are left out.`),
  });
}

function followLists(data) {
  const all = everyone(data).filter((p) => p.theyFollow || p.userFollows);
  const mutual = all.filter((p) => p.theyFollow && p.userFollows);
  const following = all.filter((p) => p.userFollows), followers = all.filter((p) => p.theyFollow);
  return { all: [...mutual, ...following.filter((p) => !p.theyFollow), ...followers.filter((p) => !p.userFollows)], mutual, following, followers };
}

function showFollows() {
  const { profile: { login }, social } = d;
  const lists = followLists(d);
  const { follow } = view;
  const people = lists[follow];
  const names = { all: 'All', mutual: 'Mutual', following: 'Following', followers: 'Followers' };
  const mutual = mutualCount(lists.all), n = lists.mutual.length;
  const cut = social && [!social.followers.all && `the latest ${num(social.followers.people.length)} of ${num(social.followers.total)} followers`,
    !social.following.all && `${num(social.following.people.length)} of ${num(social.following.total)} followed accounts`].filter(Boolean);
  showPeople({
    people, value: () => '', words: (p) => capital(followWords(p)) + (p.theyFollow === null || p.userFollows === null ? ', other direction not checked' : ''),
    orbit: {
      top: 2,
      segments: (p) => [{ n: Number(p.theyFollow === true), color: 'follows' }, { n: Number(p.userFollows === true), color: 'follows' }],
      sub: (p) => (p.theyFollow && p.userFollows ? 'Mutual' : p.userFollows ? 'Following' : 'Follower'),
      caption: [...key(['follows', 'Follows']), 'A full ring means they follow each other. Half a ring means one way.'],
    },
    network: {
      graph: (all) => followGraph({ me: me(), people: all, repos: reposOf() }),
      caption: [...key(['line follows', 'Follow each other'], ['line follows dashed', 'One way only'], ...(people.some((p) => p.theyFollow === null || p.userFollows === null) ? [['line follows dotted', 'Other way not checked']] : []), ['line soft', 'Commit to the same repo']), 'Larger people have a stronger connection overall.'],
    },
    heading: follow !== 'all' ? `${names[follow]}: ${follow === 'mutual' ? mutual : num(social?.[follow]?.total ?? 0)}`
      : d.checking && !n ? 'Checking who follows back'
      : n ? `${login} and ${mutual.endsWith('+') ? 'at least ' : ''}${plural(n, 'person', 'people')} follow each other` : `No mutual follows found for ${login}`,
    lead: 'Those with the strongest overall connection come first.',
    figures: social ? [['Followers', social.followers.total], ['Following', social.following.total], ['Mutual', mutual]] : [],
    extra: social && chips(names, follow, (k) => refine({ follow: k })),
    empty: follow === 'all' ? ['No follows yet', `${login} doesn’t follow anyone, and nobody follows them yet.`] : follow === 'mutual' && mutual.endsWith('+') ? [d.checking ? 'Checking who follows back' : 'None found so far', 'Not every follow could be checked.'] : ['Nobody here', `${login} has nobody in this group.`],
    notes: cut?.length > 0 && h('p', { class: 'note' }, `Read ${listed(cut)}.${people.length && !d.profile.direct ? ' The people listed here were then checked one by one.' : ''}`),
  });
}

function showStars() {
  const { profile: { login }, social } = d;
  const people = everyone().filter((p) => p.starred.length).sort((a, b) => b.starred.length - a.starred.length || b.score.total - a.score.total);
  const [first] = people;
  const part = social && !social.stars.all;
  showPeople({
    people, value: (p) => p.starred.length,
    orbit: { segments: (p) => [{ n: p.starred.length, color: 'stars' }], caption: [...key(['stars', 'Repos starred']), `A fuller ring means ${login} starred more of their repos.`] },
    network: { graph: (all) => starGraph({ me: me(), people: all }), caption: [...key(['square hollow stars', 'Starred repo']), 'Each starred repo leads to the person who owns it.'] },
    words: (p) => (p.starred.length > 1 ? `${repoName(p.starred[0])} and ${p.starred.length - 1} more` : repoName(p.starred[0])),
    heading: first && (people[1]?.starred.length === first.starred.length ? `${login} has ${part ? 'lately ' : ''}starred work by ${plural(people.length, 'person', 'people')}` : `${login} has ${part ? 'lately ' : ''}starred ${first.login}’s work most`),
    lead: first && (people[1]?.starred.length === first.starred.length ? `At most ${plural(first.starred.length, 'repo')} each.` : `${plural(first.starred.length, 'repo')} starred.`),
    figures: social ? [['Stars given', social.stars.total ?? `${num(social.stars.read)}+`], ['People', people.length], ['Their repos', people.reduce((s, p) => s + p.starred.length, 0)]] : [],
    empty: ['No starred people yet', `${login} hasn’t ${part ? 'lately ' : ''}starred a repo that belongs to another person.`],
    notes: h('p', { class: 'note' }, `Organisations are left out. ${part ? `Covers the latest ${num(social.stars.read)}${social.stars.total ? ` of ${num(social.stars.total)}` : ''} stars. ` : ''}GitHub doesn’t reveal who starred ${login}’s own repos.`),
  });
}

/** One person, with everything that ties them to the user and what each part is worth. */
function showPerson(p) {
  const { profile: { login }, social } = d;
  const { code, follows, stars, forks, total } = p.score;
  const line = (style, title, text, points) => h('li', {}, h('i', { class: `dot ${style}` }), h('span', {}, h('b', {}, title), h('small', {}, text)), h('span', { class: 'v' }, String(points)));
  const checking = p.theyFollow === null || p.userFollows === null;
  const followText = !social ? (d.busy ? 'Not read yet' : 'GitHub didn’t return this') : followWords(p) ? capital(followWords(p)) + (checking ? ', other direction not checked' : '') : checking ? 'Not checked' : 'Not following each other';
  const starText = !social ? (d.busy ? 'Not read yet' : 'GitHub didn’t return this') : p.starred.length ? `${login} starred ${plural(p.starred.length, 'repo')} of theirs`
    : social.stars.all ? `${login} hasn’t starred their repos` : `None in ${login}’s latest ${num(social.stars.read)} stars`;
  const forkText = p.forked.length ? `Forked ${plural(p.forked.length, 'repo')} of ${login}’s` : !d.forks ? (d.busy ? 'Not read yet' : 'GitHub didn’t return this') : d.forks.all ? 'Has no public fork of their repos' : 'None among the forks read';
  panel(notice(),
    back('Everyone', closePerson),
    h('h2', {}, p.login),
    h('p', {}, `Connection to ${login}: ${total} of 100.`),
    h('div', { class: 'links' }, h('button', { class: 'main', type: 'button', 'data-key': 'theirs', onclick: () => go({ user: p.login }) }, 'See their graph'), outLink(p.login)),
    h('ul', { class: 'sums' },
      line('', 'Working together', p.commits ? `${plural(p.commits, 'commit')} across ${plural(p.shared.length, 'repo')}` : 'No shared commits found', code),
      line('follows', 'Follows', followText, follows),
      line('stars', 'Stars', starText, stars),
      line('forks', 'Forks', forkText, forks)),
    p.shared.length > 0 && [h('h3', {}, 'Repos they share'), h('ol', { class: 'rows' }, p.shared.map((s) => row({ id: `repo:${s.repo}`, lead: dot(s.own),
      title: s.own ? repoName(s.repo) : s.repo, sub: 'See everyone who committed', value: num(s.commits), onclick: () => openRepo(s.repo) })))],
    p.starred.length > 0 && [h('h3', {}, `Starred by ${login}`), h('ol', { class: 'rows' }, p.starred.slice(0, 10).map((r) => row({ id: `repo:${r}`, lead: h('i', { class: 'dot stars' }),
      title: repoName(r), sub: 'Open on GitHub', value: '', href: `https://github.com/${r}` })))],
    p.forked.length > 0 && [h('h3', {}, `Forked from ${login}`), h('ol', { class: 'rows' }, p.forked.slice(0, 10).map((r) => row({ id: `repo:${r}`, lead: h('i', { class: 'dot forks' }),
      title: repoName(r), sub: 'See everyone who committed', value: '', onclick: () => openRepo(r) })))]);
}

// ---------- Projects ----------

function showProjects() {
  const { profile } = d;
  const { login } = profile;
  stage.hold(null);
  if (!profile.projects.length) {
    drawAlone(login, me().avatar, `projects of ${login}`);
    return panel(notice(), h('h2', {}, 'No projects to show'), h('p', {}, profile.missingYears.length ? 'Nothing could be read yet.' : `GitHub lists no public work for ${login}. Forks are left out, and private work never appears here.`));
  }
  const copies = findCopies(profile, ranked(d));
  const all = profile.projects
    .map((p) => ({ ...p, commits: commitsBy(login, p, committersOf(d.committers, p.repo)), people: Math.min(TOP, committersOf(d.committers, p.repo)?.people.length ?? 0) }))
    .sort((a, b) => copies.has(a.repo) - copies.has(b.repo) || b.commits - a.commits || b.stars - a.stars);
  const real = all.filter((p) => !copies.has(p.repo));
  const drawn = real.slice(0, DRAWN);
  const [top] = real, away = real.find((p) => !p.own && p.commits);
  if (inOrbit()) paint((size) => orbitScene({ centre: centre(), projects: drawn, ...size }), `projects of ${login}`);
  else stage.show(projectGraph({ me: me(), projects: drawn, committers: d.committers }), `projects of ${login}`);
  $('caption').append(...key(...repoKey(), ...(inOrbit() ? [] : [['line soft', 'Same people commit']])), inOrbit() ? 'Bigger means more commits. Newest work is closest in.' : 'Larger means more commits.');
  const { ownRepos, fullYears } = profile;
  const notes = [
    all.length > drawn.length && `The graph draws ${drawn.length} of them.`,
    copies.size > 0 && `${plural(copies.size, 'project')} that ${copies.size === 1 ? 'copies' : 'copy'} another repo’s history ${copies.size === 1 ? 'is' : 'are'} listed last and not counted.`,
    profile.direct && 'Read by your browser, so commits are counted from each repo’s list and the latest 100 only.',
    ownRepos.read < ownRepos.total && `Read the latest ${num(ownRepos.read)} of ${num(ownRepos.total)} own repos.`,
    fullYears.length > 0 && `GitHub lists at most 100 repos a year, so ${listed(fullYears.map(String))} may be missing some.`,
  ].filter(Boolean);
  panel(notice(),
    d.busy ? [h('h2', {}, 'Still counting'), h('p', {}, 'The order can still change.')] : top.commits ? [h('h2', {}, `${login} has worked on ${repoName(top.repo)} most`),
      h('p', {}, `${plural(top.commits, 'commit')}.${away && away !== top ? ` Outside their own repos, it’s ${away.repo} with ${num(away.commits)}.` : ''}`)]
      : h('h2', {}, plural(real.length, 'project')),
    facts(['Projects', real.length], ['Commits', real.reduce((s, p) => s + p.commits, 0)], ['Not their own', real.filter((p) => !p.own).length]),
    notes.length > 0 && h('p', { class: 'note' }, notes.join(' ')),
    h('ol', { class: 'rows' }, (view.all ? all : all.slice(0, LIST)).map((p) => {
      const c = committersOf(d.committers, p.repo);
      const others = c?.people.filter(([l]) => !same(l, login)).length;
      const who = !c ? null : c.tooBig ? 'too large to list people' : c.more ? '100+ people' : others ? plural(others, 'other person', 'other people') : 'no other linked accounts';
      return row({ id: `repo:${p.repo}`, lead: dot(p.own), title: p.own ? repoName(p.repo) : p.repo,
        sub: copies.has(p.repo) ? `Shares history with ${copies.get(p.repo)}` : [p.language, who].filter(Boolean).join(', ') || p.about || 'No details', value: num(p.commits), onclick: () => openRepo(p.repo) });
    })),
    !view.all && all.length > LIST && h('button', { class: 'more', type: 'button', onclick: () => { view.all = true; focusNext = `repo:${all[LIST].repo}`; render(); } }, `Show all ${num(all.length)}`));
}

function showRepo() {
  const { profile } = d, { repo } = view, { login } = profile;
  const c = committersOf(d.committers, repo);
  const p = profile.projects.find((x) => same(x.repo, repo));
  const name = p?.repo ?? repo;
  const top = (c?.people ?? []).slice(0, TOP).map(([who, id, commits]) => ({ login: who, id, commits }));
  const place = placeOf(login, c);
  const failed = !c && d.failed.has(repo.toLowerCase()) && !d.asking.has(repo.toLowerCase());
  stage.hold(null);
  if (inOrbit()) {
    const scene = {
      centre: { id: `repo:${name}`, kind: 'project', color: 'code', hollow: !same(repo.split('/')[0], login), label: repoName(name), sub: p?.language ?? '', fixed: true },
      people: top.map((x) => ({ id: `person:${x.login}`, login: x.login, avatar: avatar(x.id, 160), you: same(x.login, login), segments: [{ n: x.commits, color: 'code' }] })),
    };
    paint((size) => ringScene({ ...scene, ...size }), `repo ${repo}`);
  } else stage.show(repoGraph({
    repo: name, own: same(repo.split('/')[0], login), login,
    people: (c?.people ?? []).map(([who, id, commits]) => ({ login: who, id, commits })),
    others: countedProjects(profile, ranked(d)).filter((x) => !same(x.repo, repo)).map((x) => ({ ...x, people: committersOf(d.committers, x.repo).people })),
  }), `repo ${repo}`);
  if (top.length) $('caption').append(...(inOrbit() ? ['A fuller ring means more commits. '] : [...key(['line', 'Commits here'], ['line soft', 'Another repo they share']), 'Larger means more commits. ']), place && place <= (inOrbit() ? TOP : 100) ? `${login} is ringed.` : '');

  const total = c?.people.reduce((s, x) => s + x[2], 0);
  const note = failed ? 'GitHub didn’t return the committers for this repo.'
    : !c ? 'Reading who committed'
      : c.tooBig ? 'GitHub doesn’t list committers for this repo because its history is too large.'
        : !top.length ? 'No commits here are linked to a GitHub account.'
          : top.length === 1 ? `${top[0].login} is the only committer GitHub links to an account.`
            : (c.people.length > TOP ? `Top ${TOP} of ${c.more ? '100+' : c.people.length} people, by commits.` : `${top.length} people, by commits.`) + (place > TOP ? ` ${login} is number ${place}.` : '');
  panel(
    back(`All of ${login}’s projects`, () => go({ user: login, tab: 'projects' }, `repo:${name}`)),
    h('h2', {}, name),
    p?.about && h('p', { dir: 'auto' }, p.about),
    h('p', {}, note),
    h('div', { class: 'links' }, failed && h('button', { class: 'main', type: 'button', 'data-key': 'retry', onclick: retry }, 'Retry'), outLink(name)),
    h('ol', { class: 'rows' }, top.map((x, i) => {
      const share = (x.commits / total) * 100;
      return personRow(x, i, `${share < 1 ? 'under 1' : Math.round(share)}% of listed commits`, x.commits, () => go({ user: x.login }));
    })),
    top.length > 1 && h('p', { class: 'note' }, 'Pick a person to see their graph.'));
}

function failure(e) {
  const tips = {
    not_found: 'Check the spelling. Organisations don’t work here, only personal accounts.',
    rate_limited: 'Too many people are looking things up right now. GitHub’s limit resets every hour, so try again a little later.',
    no_token: 'If you run this site, add a GitHub token. The README explains how.',
    bad_token: 'If you run this site, replace the GitHub token. The README explains how.',
    hidden: 'Their page is switched off.', offline: 'Nothing was lost.', bad_request: 'Usernames use letters, numbers and hyphens.',
  };
  return [h('h2', {}, e.message), h('p', {}, tips[e.code] ?? 'Try again in a moment.'),
    e.code !== 'hidden' && h('div', { class: 'links' }, h('button', { class: 'main', type: 'button', 'data-key': 'retry', onclick: retry }, 'Try again'))];
}

// ---------- Interaction ----------

function markRow(id) {
  for (const b of $('panel').querySelectorAll('[data-id]')) b.classList.toggle('on', b.dataset.id === id);
}

/** Something on the graph was clicked. */
function pick(id) {
  if (id === 'me' || id === 'centre') { // the person in the middle
    if (d) { if (view.person) closePerson(); } else if (demoUser) go({ user: demoUser });
    return;
  }
  const at = id?.indexOf(':') ?? -1;
  const kind = id?.slice(0, at), name = id?.slice(at + 1);
  if (!d) { if (kind === 'person') go({ user: name }); return; } // the home page's sample graph
  if (!d.profile) return;
  if (!kind) { if (view.person) closePerson(); return stage.hover(null); }
  if (kind === 'repo') { if (!same(name, view.repo)) openRepo(name); return; }
  if (view.repo) { if (!same(name, d.profile.login)) go({ user: name }); return; }
  if (same(view.person, name)) closePerson(); else openPerson(name);
}

for (const id of ['find', 'start']) {
  $(id).addEventListener('submit', (e) => {
    e.preventDefault();
    const user = e.target.elements.user.value.trim().replace(/^(https?:\/\/)?(www\.)?github\.com\//i, '').replace(/^@/, '').split(/[/?#]/)[0];
    if (!user) return;
    document.activeElement?.blur(); // so the answer can take the focus, unless someone starts typing again
    go({ user, tab: e.submitter?.value || view.tab });
  });
}
document.addEventListener('click', (e) => { // in-app links stay on the page
  const a = e.target.closest('a[href^="/"]');
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey) return;
  e.preventDefault();
  const user = /^\/u\/([^/]+)$/.exec(a.getAttribute('href'))?.[1];
  go({ user });
});
$('views').addEventListener('click', (e) => {
  const tab = e.target.closest('button')?.dataset.view;
  if (tab && d?.profile) go({ user: d.profile.login, tab }, null);
});
history.scrollRestoration = 'manual';
addEventListener('popstate', (e) => { focusNext = 'heading'; route(e.state ?? { scroll: 0 }); });
addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !d?.profile) return;
  if (view.person) closePerson(); else if (view.repo) go({ user: d.profile.login, tab: 'projects' }, `repo:${view.repo}`);
});

function labelTheme() {
  const day = document.documentElement.dataset.theme === 'day';
  const label = `Switch to ${day ? 'dark' : 'light'} mode`;
  $('theme').replaceChildren(icon(day ? 'moon' : 'sun'));
  $('theme').setAttribute('aria-label', label);
  $('theme').title = label;
}
$('theme').addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'day' ? 'night' : 'day';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('theme', next); } catch {}
  labelTheme(); for (const s of Object.values(stages)) s.readColors();
});

$('save').addEventListener('click', async () => {
  const { login } = d.profile, { repo, tab } = view;
  const titles = { overview: [`${login}’s strongest connections`, 'Commits, follows, stars and forks combined'], commits: [`Who ${login} works with`, 'By number of commits'],
    follows: [`${login}’s follows`, inOrbit() ? 'A full ring is mutual' : 'Solid lines are mutual'], forks: [`Who forked ${login}’s repos`, 'By number of repos'], stars: [`Whose work ${login} stars`, 'By number of repos'], projects: [`What ${login} works on`, 'By number of commits'] };
  const [title, all] = repo ? [`Who commits to ${repo}`, 'By number of commits'] : titles[tab];
  // A filtered graph says so, or it would pass for the whole one.
  const only = repo ? '' : tab === 'commits' ? { own: 'their own repos only', others: 'other people’s repos only' }[view.where] : tab === 'follows' ? { mutual: 'mutual follows only', following: 'people they follow only', followers: 'followers only' }[view.follow] : '';
  const sub = only ? `${all}, ${only}` : all;
  const keys = [...$('caption').querySelectorAll('.key')].map((k) => {
    const has = (c) => k.firstChild.classList.contains(c);
    return { text: k.textContent, color: ['follows', 'stars', 'forks', 'soft'].find(has) ?? 'code', square: has('square'), hollow: has('hollow'), dashed: has('dashed'), dotted: has('dotted') };
  });
  const blob = await stage.export(...(inOrbit() ? [sceneFor] : []), title, !d.busy && complete() ? sub : `${sub}. Incomplete: some data couldn’t be read`, keys, location.host);
  const a = h('a', { href: URL.createObjectURL(blob), download: `git-graphs-${(repo ?? `${login}-${tab}${only ? `-${tab === 'commits' ? view.where : view.follow}` : ''}`).replace('/', '-')}.png` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

// ---------- Home page: real examples, saved in demo.json and demo-network.json ----------

const examples = {};
let demoTimer = 0, demoAt = 0, demoUser = null;
async function demo() {
  const kind = look, file = kind === 'orbit' ? '/demo.json' : '/demo-network.json';
  clearInterval(demoTimer);
  if (!examples[kind]) { // an empty stage until the example is here
    demoUser = null;
    $('caption').replaceChildren();
    if (inOrbit()) paint(ghostScene, 'waiting'); else stage.show({ nodes: [], links: [] }, 'waiting');
  }
  examples[kind] ??= await fetch(file).then((r) => r.json()).catch(() => null);
  if (!examples[kind] || document.body.dataset.page !== 'home' || kind !== look) return;
  drawDemo();
  clearInterval(demoTimer);
  // Hold still while someone is pointing at it, so nothing moves out from under them.
  if (inOrbit() && !stage.still.matches) demoTimer = setInterval(() => { if (!document.hidden && !stage.hot && !$('table').matches(':hover')) { demoAt++; drawDemo(); } }, 7000);
}
function drawDemo() {
  const data = examples[look];
  if (!data) return;
  if (!inOrbit()) {
    demoUser = data.user;
    $('caption').replaceChildren(...key(...TIE_KEY), `${data.user}’s network, as of ${data.date}`);
    stage.show(data, 'demo');
    stage.hold(null);
    return refit();
  }
  const s = data.scenes[demoAt % data.scenes.length];
  demoUser = s.user;
  const colors = s.user ? ['code', 'follows', 'stars', 'forks'] : ['code'];
  const scene = {
    centre: s.user ? { id: 'centre', kind: 'person', avatar: avatar(s.id, 240) } : { id: `repo:${s.repo}`, kind: 'project', color: 'code', label: repoName(s.repo), sub: s.language, fixed: true },
    spokes: !!s.user,
    people: s.people.map(([login, id, ...points]) => ({ id: `person:${login}`, login, avatar: avatar(id, 160), segments: points.map((n, i) => ({ n, color: colors[i] })) })),
  };
  paint((size) => ringScene({ ...scene, ...size }), 'demo', 'sway');
  stage.hold(null);
  $('caption').replaceChildren(...(s.user ? [...key(...SCORE_KEY), `${s.user}’s strongest connections, as of ${data.date}`] : [`The top ${s.people.length} committers to ${s.repo}, as of ${data.date}`]));
  refit();
}

/** Draws whatever the page is showing once more, for a new size or a new look. */
function redrawStage() {
  if (!d) drawDemo(); else if (d.profile) render(); else drawAlone(d.user, null, `new ${d.user}`);
}
$('look').addEventListener('click', (e) => {
  const next = e.target.closest('button')?.dataset.look;
  if (!next || next === look) return;
  try { localStorage.setItem('look', next); } catch {}
  stage.hover(null);
  setLook(next);
  if (d) redrawStage(); else demo();
});

const plot = $('canvas').parentElement; // always there, whichever graph is showing
let resizing = 0;
new ResizeObserver(() => {
  cancelAnimationFrame(resizing);
  resizing = requestAnimationFrame(() => {
    if (!plot.clientWidth) return; // hidden
    if (inOrbit()) redrawStage(); else stage.size();
  });
}).observe(plot);

labelTheme();
document.fonts?.load('600 14px Archivo').then(() => { for (const s of Object.values(stages)) s.forgetWidths(); });
$('reset').addEventListener('click', () => { if (view.person) closePerson(); stage.goHome(); });
$('zoom').addEventListener('click', (e) => {
  const by = e.target.closest('button')?.dataset.zoom;
  if (by === 'fit') { if (view.person) closePerson(); stage.goHome(); } else if (by) stage.zoom(Number(by));
});
route(history.state);
