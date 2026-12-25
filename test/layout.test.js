import test from 'node:test';
import assert from 'node:assert/strict';
import { FRONT, frame, project, spring, stand } from '../public/camera.js';
import { placeLabels } from '../public/labels.js';
import { orbitScene, reach, ringScene } from '../public/layout.js';

/** A scene as circles on screen, the way the stage shows it. */
function seen(scene, w, h, yaw = 0) {
  const view = frame({ ...scene, w, h });
  return scene.nodes.map((n) => {
    const p = project(view, n.a + yaw, n.d, stand(view, reach(n)));
    return { id: n.id, x: p.x, y: p.y, r: reach(n) * p.s, near: p.near };
  });
}
function onStage(on, w, h, what) {
  for (const c of on) assert.ok(c.x - c.r > -1 && c.x + c.r < w + 1 && c.y - c.r > -1 && c.y + c.r < h + 1, `${what}: ${c.id} off stage`);
}
function apart(on, what) {
  let worst = Infinity;
  for (let i = 0; i < on.length; i++) for (let j = 0; j < i; j++) worst = Math.min(worst, Math.hypot(on[i].x - on[j].x, on[i].y - on[j].y) - on[i].r - on[j].r);
  assert.ok(worst > -0.5, `${what}: overlap of ${-worst}`);
}
const crew = (values) => values.map((n, i) => ({ id: `p${i}`, login: `person-${i}`, segments: [{ n, color: 'code' }] }));

test('orbit layout keeps projects apart and on stage', () => {
  for (const [count, w, h] of [[1, 900, 700], [17, 900, 700], [60, 900, 700], [60, 360, 360]]) {
    const projects = Array.from({ length: count }, (_, i) => ({ repo: `o/r${i}`, own: i % 2 === 0, commits: Math.round(2000 / (i + 1) ** 1.3), last: 2026 - (i % 7) }));
    const scene = orbitScene({ centre: { id: 'centre' }, projects, w, h });
    const on = seen(scene, w, h);
    assert.equal(on.length, count + 1);
    onStage(on, w, h, `${count} at ${w}`);
    apart(on, `${count} at ${w}`);
  }
});

test('value rings are proportional to commits', () => {
  const { nodes } = ringScene({ centre: { id: 'centre' }, people: crew([100, 50]), w: 900, h: 700 });
  assert.deepEqual(nodes.slice(1).map((n) => n.arcs[0].to), [1, 0.5]);
});

test('people never cover each other, and the strongest stands closest and in front', () => {
  for (const values of [[5], [9, 9], [31, 21, 21, 14, 12, 5, 5], [100, 100, 85, 80, 80, 80, 78, 77, 76, 76, 75, 75, 73, 71, 71], Array(15).fill(2), [31343, ...Array(14).fill(700)]]) {
    for (const [w, h] of [[1056, 744], [796, 604], [390, 398], [1536, 964]]) {
      const scene = ringScene({ centre: { id: 'centre' }, people: crew(values), w, h }), on = seen(scene, w, h);
      onStage(on, w, h, `${values.length} at ${w}`);
      apart(on, `${values.length} at ${w}`);
      assert.equal(scene.nodes[1].a, FRONT);
      assert.ok(scene.nodes.slice(2).every((n) => n.d >= scene.nodes[1].d - 1e-9));
    }
  }
});

test('shared repos are never hidden behind a person', () => {
  const people = crew([90, 70, 50, 40, 30, 20, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
  const hubs = Array.from({ length: 14 }, (_, i) => ({ id: `h${i}`, label: 'x', links: [{ id: `p${i}`, n: 3 }, { id: 'p0', n: 9 }] }));
  apart(seen(ringScene({ centre: { id: 'centre' }, people, hubs, w: 1056, h: 744 }), 1056, 744), 'hubs');
});

test('the table fits the stage at every angle it can be tilted to', () => {
  for (let pitch = 0.32; pitch <= 1.36; pitch += 0.08) {
    const view = frame({ w: 900, h: 600, pitch, lens: 2.9, rim: 300, pad: { x: 100, top: 60, bottom: 40 } });
    for (let a = 0; a < 7; a += 0.1) {
      const p = project(view, a, 300);
      assert.ok(p.x > 99 && p.x < 801 && p.y > 59 && p.y < 561, `pitch ${pitch}`);
    }
  }
});

test('springs land exactly on target, however slow the screen', () => {
  for (const dt of [0.004, 0.016, 0.1]) {
    const s = { v: 0, u: 0 };
    for (let t = 0; t < 4; t += dt) spring(s, 10, dt, 5);
    assert.deepEqual(s, { v: 10, u: 0 });
  }
});

test('labels take a free spot, give way to more important ones, or stay out', () => {
  const area = { x0: 0, y0: 0, x1: 300, y1: 200 }, spot = (x, y) => ({ x, y, w: 40, h: 10 });
  const disc = { id: 'a', x: 100, y: 100, r: 20, near: 0 };
  const placed = placeLabels([
    { id: 'first', spots: [spot(100, 100), spot(100, 140)] }, // the disc is in the way of the first choice
    { id: 'second', spots: [spot(110, 142)] },
    { id: 'edge', spots: [spot(295, 100)] },
    { id: 'pointed at', spots: [spot(100, 100)], must: true },
  ], [disc], area);
  assert.deepEqual([...placed].map(([id, p]) => [id, p.spot]), [['first', 1], ['pointed at', 0]]);
});
