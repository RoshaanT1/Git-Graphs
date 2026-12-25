// Turns data into places on a round table. See camera.js for the coordinates.

import { FRONT, frame, project, stand } from './camera.js';

const TAU = Math.PI * 2;
const short = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
export const repoName = (repo) => repo.split('/')[1];

/** A portrait with a value ring around it reaches this many portrait radii. The painters draw to the same numbers. */
export const RING = 1.29;
export const reach = (n) => n.r * (n.arcs ? RING : 1);

/** A person's distance from the middle: the strongest closest in, the weakest at the rim. */
const CLOSEST = 0.6;

/** Tilts the table as far up as it can go without making the picture smaller. */
function aim({ w, h, lens, padFor, steepest = 56 }) {
  let best;
  for (let deg = 34; deg <= steepest; deg += 2) {
    const pitch = (deg * Math.PI) / 180;
    let rim = Math.min(w, h) / 2;
    for (let k = 0; k < 6; k++) rim *= frame({ w, h, pitch, lens, rim, pad: padFor(rim) }).zoom; // the padding depends on the size
    if (!best || rim > best.rim * 0.985) best = { pitch, lens, rim: Math.max(best?.rim ?? 0, rim) };
  }
  const pad = padFor(best.rim);
  return { ...best, pad, view: frame({ w, h, ...best, pad }) };
}

/** A disc or ball standing on the table, as a circle on screen. */
function seen(view, { a, d, r }, yaw = 0) {
  const p = project(view, a + yaw, d, stand(view, r));
  return { x: p.x, y: p.y, r: r * p.s };
}
const gap = (p, q) => Math.hypot(p.x - q.x, p.y - q.y) - p.r - q.r;

/**
 * People around a centre. The strongest stands at the front, and the rest alternate right
 * and left towards the back, so rank reads as nearness before anything is turned.
 * people: [{ id, login, avatar, segments: [{ n, color }], you }]
 * hubs:   [{ id, label, color, links: [{ id, n }] }] stand between the centre and the people
 */
export function ringScene({ centre, people, hubs = [], spokes = false, top = 0, w, h }) {
  const labels = w >= 560;
  const total = (p) => p.segments.reduce((s, x) => s + x.n, 0);
  const totals = people.map(total);
  const most = top || Math.max(1, ...totals);
  const high = Math.max(...totals), low = Math.min(...totals);
  const words = people.map((p) => ({ label: short(p.login, 17), sub: p.sub ?? total(p).toLocaleString('en') }));
  const widest = Math.min(134, Math.max(40, ...words.map((x) => x.label.length * 7.9)));

  const { view, ...pose } = aim({ w, h, lens: 2.9, padFor: (rim) => {
    const disc = rim * 0.112 * RING;
    return labels ? { x: disc + widest + 12, top: disc * 1.7 + 42, bottom: 50 } : { x: disc + 8, top: disc * 1.7 + 6, bottom: 40 };
  } });
  const { rim } = pose;
  const middle = { ...centre, a: FRONT, d: 0, r: rim * 0.18 };

  // 1 for the strongest shown, 0 for the weakest. Equal people share one circle.
  const strength = (i) => (high === low ? 0.5 : (totals[i] - low) / (high - low));
  const angle = (i) => FRONT + Math.ceil(i / 2) * (i % 2 ? -1 : 1) * (TAU / people.length);
  let size = Math.min(rim * 0.105, 50), closest = CLOSEST;
  const stood = () => people.map((_, i) => {
    const t = strength(i);
    return { a: angle(i), d: rim * (1 - (1 - closest) * t), r: size * (0.86 + 0.36 * t) };
  });
  let spots = stood();
  // Nobody may touch anybody, seen from the front, and barely from any other side.
  const crowded = () => Array.from({ length: 16 }, (_, k) => k).some((k) => {
    const on = [middle, ...spots.map((s) => ({ ...s, r: s.r * RING }))].map((s) => seen(view, s, (k * TAU) / 16));
    return on.some((p, i) => on.some((q, j) => j < i && gap(p, q) < (k ? -3 : 7)));
  });
  for (let k = 0; k < 80 && crowded(); k++) {
    size *= 0.985;
    closest = Math.min(0.9, closest + 0.016);
    spots = stood();
  }

  const nodes = [middle];
  people.forEach((p, i) => {
    let at = 0;
    nodes.push({
      ...spots[i], id: p.id, kind: 'person', avatar: p.avatar, you: p.you, rank: i, from: p.from ?? centre.id, delay: 120 + i * 34,
      ...words[i],
      arcs: p.segments.map((s) => { const from = at; at += s.n / most; return { from, to: at, color: s.color }; }).filter((s) => s.to > s.from),
    });
  });

  const links = spokes ? people.map((p) => ({ a: centre.id, b: p.id, color: 'soft', w: 1.3 })) : [];
  if (hubs.length) {
    const where = new Map(nodes.map((n) => [n.id, n]));
    const taken = nodes.map((n) => seen(view, { ...n, r: reach(n) }));
    const heaviest = Math.max(...hubs.flatMap((x) => x.links.map((l) => l.n)));
    const r = Math.max(5, rim * 0.026);
    for (const hub of hubs) {
      // As close as possible to the people it leads to, but never hidden behind anyone.
      let x = 0, z = 0;
      for (const l of hub.links) { const p = where.get(l.id); x += Math.cos(p.a) * l.n; z += Math.sin(p.a) * l.n; }
      const want = Math.atan2(z, x);
      let best;
      for (let k = 0; k < 126 && !(best?.room >= 14); k++) {
        const a = want + Math.ceil(Math.floor(k / 3) / 2) * (Math.floor(k / 3) % 2 ? -0.15 : 0.15);
        const spot = { a, d: rim * [0.36, 0.44, 0.3][k % 3], r };
        const on = seen(view, spot);
        const room = Math.min(...taken.map((t) => gap(t, on)));
        if (!best || room > best.room) best = { ...spot, on, room };
      }
      const { on, room, ...spot } = best;
      taken.push(on);
      nodes.push({ ...spot, id: hub.id, kind: 'project', color: hub.color, hollow: hub.hollow, label: hub.label, hub: true, rank: 100 + nodes.length, from: centre.id, delay: 60 });
      for (const l of hub.links) links.push({ a: hub.id, b: l.id, color: hub.color, w: 1.1 + 4.2 * Math.sqrt(l.n / heaviest) });
    }
  }
  const marks = high === low ? [1 - (1 - closest) / 2] : [closest, (1 + closest) / 2, 1];
  return { ...pose, nodes, links, rings: people.length ? marks.map((m) => ({ d: m * rim })) : [] };
}

/**
 * The table while it is being filled. Every project circles on the rim, waiting its turn.
 * One that has been read lights up, and its people step out of it into the inner circle.
 * repos: [{ repo, own, done, fresh }]   people: [{ id, login, avatar, n, repos: [names] }]
 */
export function loadingScene({ centre, repos, people, progress, w, h }) {
  const { view, ...pose } = aim({ w, h, lens: 2.9, padFor: (rim) => ({ x: rim * 0.09 + (w >= 560 ? 40 : 8), top: rim * 0.12 + 30, bottom: 34 }) });
  const { rim } = pose;
  const inner = rim * 0.6;
  const nodes = [{ ...centre, a: FRONT, d: 0, r: rim * 0.16, arcs: progress > 0 ? [{ from: 0, to: progress, color: 'code' }] : [] }];
  const size = Math.min(rim * 0.055, (rim * 2.2) / Math.max(1, repos.length));
  repos.forEach((p, i) => nodes.push({
    id: `repo:${p.repo}`, kind: p.done ? 'project' : 'ghost', color: 'code', hollow: !p.own, phase: i, a: FRONT + (i * TAU) / repos.length, d: rim,
    r: size * (p.fresh ? 1.5 : p.done ? 1.1 : 0.8), from: centre.id, delay: i * 22, ...(p.fresh && { label: repoName(p.repo), hub: true, rank: -1 }),
  }));
  const most = Math.max(1, ...people.map((p) => p.n));
  const links = [];
  people.forEach((p, i) => {
    nodes.push({
      id: p.id, kind: 'person', avatar: p.avatar, a: FRONT + Math.ceil(i / 2) * (i % 2 ? -1 : 1) * (TAU / people.length), d: inner, r: rim * 0.085,
      label: short(p.login, 17), sub: p.n.toLocaleString('en'), rank: i, from: `repo:${p.repos[0]}`, arcs: [{ from: 0, to: p.n / most, color: 'code' }],
    });
    for (const r of p.repos) links.push({ a: p.id, b: `repo:${r}`, color: 'code', w: 1.6 });
  });
  return { ...pose, nodes, links, rings: [{ d: inner }, { d: rim }] };
}

/** Placeholder shown until it is known who to show. */
export function ghostScene({ w, h }) {
  const { view, ...pose } = aim({ w, h, lens: 2.9, padFor: (rim) => (w >= 560 ? { x: rim * 0.12 + 90, top: rim * 0.21 + 42, bottom: 50 } : { x: rim * 0.12 + 6, top: rim * 0.21 + 6, bottom: 40 }) });
  const { rim } = pose;
  const nodes = [{ id: 'centre', kind: 'ghost', a: FRONT, d: 0, r: rim * 0.17, phase: 0 }];
  for (let i = 0; i < 15; i++) nodes.push({ id: `ghost:${i}`, kind: 'ghost', a: FRONT + (i * TAU) / 15, d: rim * 0.9, r: rim * 0.085, phase: i, from: 'centre', delay: i * 30 });
  return { ...pose, nodes, links: [], rings: [{ d: rim * 0.9 }] };
}

/** Projects in orbits by the last year the user committed, newest closest in. Area shows commits. */
export function orbitScene({ centre, projects, w, h }) {
  // A long lens, so a project is nearly the same size at the front as at the back.
  const { view, ...pose } = aim({ w, h, lens: 6, steepest: w < 560 ? 66 : 56, padFor: () => ({ x: 14, top: 26, bottom: 14 }) });
  const { rim } = pose;
  const years = [...new Set(projects.map((p) => p.last))].sort((a, b) => b - a);
  const bands = years.slice(0, years.length > 4 ? 3 : 4).map((y) => ({ label: String(y), items: projects.filter((p) => p.last === y) }));
  if (years.length > 4) bands.push({ label: `${years[3]} and before`, items: projects.filter((p) => p.last <= years[3]) });

  const r0 = rim * 0.115, hole = r0 * 1.2;
  const most = Math.max(1, ...projects.map((p) => p.commits));
  let size = Math.min(rim * 0.14, 66);
  const air = Math.max(3.5, Math.min(9, rim * 0.022)); // the least space around a ball
  let edges, scale;
  const radius = (p) => Math.max(Math.min(5, rim * 0.02), size * Math.sqrt(p.commits / most));
  // Shrink the balls until every orbit has room for its projects.
  for (let k = 0; k < 50; k++) {
    let inner = hole;
    edges = [inner];
    for (const b of bands) {
      const rs = b.items.map(radius);
      const need = (rs.reduce((s, r) => s + (r + air) ** 2, 0) * 1.9) / view.sin;
      inner = Math.max(Math.sqrt(inner ** 2 + need), inner + (2 * Math.max(...rs) + 14) / view.sin);
      edges.push(inner);
    }
    scale = (rim - hole) / (inner - hole);
    if (scale >= 1) break;
    size *= 0.94;
  }
  edges = edges.map((e) => hole + (e - hole) * scale);

  const nodes = [{ ...centre, a: FRONT, d: 0, r: r0 }];
  const taken = [seen(view, nodes[0])];
  for (const e of edges.slice(1)) { // room for the year labels
    const p = project(view, -FRONT, e);
    for (const x of [-24, 0, 24]) taken.push({ x: p.x + x, y: p.y, r: 11 });
  }
  const order = new Map([...projects].sort((p, q) => q.commits - p.commits).map((p, i) => [p, i]));
  bands.forEach((b, i) => {
    [...b.items].sort((p, q) => q.commits - p.commits).forEach((p, j) => {
      const r = radius(p);
      const lo = edges[i] + Math.min(r * 0.8, (edges[i + 1] - edges[i]) / 2), hi = Math.max(lo, edges[i + 1] - r);
      let best;
      for (let k = 0; k < 260; k++) {
        const spot = { a: i * 1.9 + 0.7 + (j + k) * 2.39996, d: lo + (hi - lo) * ((k * 0.618 + 0.5) % 1), r };
        const on = seen(view, spot);
        const room = Math.min(99, ...taken.map((t) => gap(t, on)));
        if (!best || room > best.room) best = { spot, on, room };
        if (room >= air * 1.8) break;
      }
      taken.push(best.on);
      nodes.push({
        ...best.spot, a: best.spot.a % TAU, id: `repo:${p.repo}`, kind: 'project', color: 'code', hollow: !p.own, rank: order.get(p),
        from: 'centre', delay: (i * 5 + j) * 16, label: repoName(p.repo), sub: p.commits.toLocaleString('en'),
      });
    });
  });
  return { ...pose, nodes, links: [], rings: bands.map((b, i) => ({ d: edges[i + 1], label: b.label })) };
}
