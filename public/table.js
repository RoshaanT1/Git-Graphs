// The table: keeps every node gliding to its place, turns with the pointer, and writes the labels.
// layout.js says where things stand, camera.js how that looks from here, and a painter lights it.

import { FRONT, frame, nearest, project, spring, stand } from './camera.js';
import { outward, placeLabels } from './labels.js';
import { reach } from './layout.js';
import { createPainter as createGL } from './painter-gl.js';
import { createPainter as create2D } from './painter-2d.js';

const FONT = 'Archivo, system-ui, sans-serif';
const DARK = '#14161a'; // text on a solid gold ball, in both themes
const KIND = { person: 0, solid: 1, glass: 2, ghost: 3 };
const PITCH = [0.32, 1.36]; // how flat and how steep the view can get

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const rest = (v) => ({ v, u: 0 });
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);

export class Table {
  /**
   * surface is the canvas with the picture, words the one above it with the labels.
   * onHover(id) and onPick(id) report the pointer, onTurn(away) whether the view was moved by hand.
   * avoid() lists the page elements lying over the stage, which labels must leave alone.
   */
  constructor(surface, words, { onHover, onPick, onTurn, avoid }) {
    this.surface = surface;
    this.words = words;
    this.ctx = words.getContext('2d');
    this.painter = createGL(surface) ?? create2D(surface);
    surface.addEventListener('webglcontextrestored', () => this.wake());
    this.on = { onHover, onPick, onTurn };
    this.avoid = avoid;
    this.keep = [];
    this.nodes = new Map();
    this.links = [];
    this.rings = [];
    this.images = new Map();
    this.widths = new Map();
    this.hot = null; // under the pointer
    this.held = null; // picked
    this.cam = null;
    this.idle = null; // 'sway' on the home page, 'spin' while loading
    this.still = matchMedia('(prefers-reduced-motion: reduce)');
    this.readColors();
    this.listen();
    document.addEventListener('visibilitychange', () => { if (!document.hidden) this.wake(); });
  }

  readColors() {
    const s = getComputedStyle(document.documentElement);
    const names = ['ground', 'raised', 'line', 'ink', 'soft', 'code', 'follows', 'stars', 'forks', 'pool', 'coin', 'groove', 'shade'];
    this.css = Object.fromEntries(names.map((k) => [k, s.getPropertyValue(`--${k}`).trim()]));
    this.c = Object.fromEntries(names.map((k) => [k, rgb(this.css[k])]));
    this.shadow = Number(s.getPropertyValue('--shadow-strength'));
    this.wake();
  }

  size() {
    const b = this.surface.getBoundingClientRect();
    const dpr = Math.min(devicePixelRatio || 1, 2);
    if (b.width !== this.w || b.height !== this.h || dpr !== this.dpr) {
      Object.assign(this, { w: b.width, h: b.height, dpr });
      this.painter.resize(this.w, this.h, dpr);
      this.words.width = Math.round(this.w * dpr);
      this.words.height = Math.round(this.h * dpr);
      this.wake();
    }
    this.measureCover();
    return { w: this.w, h: this.h };
  }

  /** Notes where other page elements lie over the stage. */
  measureCover() {
    const b = this.surface.getBoundingClientRect();
    this.keep = (this.avoid?.() ?? []).map((el) => el.getBoundingClientRect()).filter((r) => r.width)
      .map((r) => ({ x0: r.left - b.left - 4, y0: r.top - b.top, x1: r.right - b.left + 6, y1: r.bottom - b.top }));
  }

  // ---------- What to show ----------

  /** `name` says which view this is, so the table turns back to the front when it changes. */
  show(scene, name = '') {
    const now = performance.now();
    const keep = new Set();
    for (const t of scene.nodes) {
      keep.add(t.id);
      let n = this.nodes.get(t.id);
      const colors = (t.arcs ?? []).map((a) => a.color).join();
      if (!n) {
        // Newcomers slide out from whatever they belong to, along their own line.
        const o = this.nodes.get(t.from);
        n = { a: rest(o && o.d.v > 1 ? nearest(o.a.v, t.a) : t.a), d: rest(o?.d.v ?? 0), r: rest(0), alpha: rest(0), dim: rest(0), photo: rest(0), tag: rest(0), lx: rest(0), ly: rest(0), arcs: [], start: now + (t.delay ?? 0) };
        this.nodes.set(t.id, n);
      }
      if (n.colors !== colors) { n.colors = colors; n.arcs = (t.arcs ?? []).map(() => ({ from: rest(0), to: rest(0) })); }
      n.t = t;
      n.goal = nearest(t.a, n.a.v);
      n.gone = false;
      if (t.avatar) this.image(t.avatar);
    }
    for (const [id, n] of this.nodes) if (!keep.has(id)) n.gone = true;
    this.links = scene.links;
    // The same circles slide to their new size; different ones fade in.
    const alike = this.rings.length === scene.rings.length && this.rings.every((r, i) => r.label === scene.rings[i].label);
    this.rings = scene.rings.map((r, i) => ({ label: r.label, to: r.d, d: alike ? this.rings[i].d : rest(r.d) }));
    if (!alike || !this.fade) this.fade = rest(0);
    if (this.hot && !keep.has(this.hot)) this.hot = null;

    const { rim, lens, pitch, pad } = scene;
    this.home = { yaw: 0, pitch, lens, rim, x: pad.x, top: pad.top, bottom: pad.bottom };
    if (!this.cam) { // the first time, settle down onto the table
      this.cam = Object.fromEntries(Object.entries(this.home).map(([k, v]) => [k, rest(v)]));
      if (!this.still.matches) { this.cam.yaw.v = 0.6; this.cam.pitch.v = pitch + 0.3; }
      this.toYaw = 0; this.toPitch = pitch;
    }
    if (this.name !== name) { this.name = name; this.goHome(); }
    if (this.held && !keep.has(this.held)) { this.held = null; this.goHome(); }
    if (!this.turned) { // whoever is picked stays at the front, even when places change
      if (this.held) this.toYaw = nearest(FRONT - this.nodes.get(this.held).t.a, this.cam.yaw.v);
      this.toPitch = pitch;
    }
    this.wake();
  }

  image(url) {
    if (this.images.has(url)) return;
    const img = new Image();
    img.crossOrigin = 'anonymous'; // keeps the picture exportable
    img.done = new Promise((done) => {
      img.onload = () => { img.ready = true; this.wake(); done(); };
      img.onerror = done;
    });
    img.src = url;
    this.images.set(url, img);
  }

  hover(id) { this.hot = id === 'centre' || !this.nodes.has(id) ? null : id; this.wake(); }

  /** Forgets everything, so nothing of one person can show up on another's page. */
  clear() {
    cancelAnimationFrame(this.raf);
    this.setTurned(false);
    Object.assign(this, { raf: 0, nodes: new Map(), links: [], rings: [], fade: null, cam: null, hot: null, held: null, name: null, placed: null });
  }

  /** Picks someone and turns the table until they stand at the front. */
  hold(id) {
    if (id === this.held) return;
    const n = this.nodes.get(id);
    this.held = n ? id : null;
    if (!n) return this.goHome();
    this.toYaw = nearest(FRONT - n.t.a, this.cam.yaw.v);
    this.toPitch = this.home.pitch;
    this.setTurned(false);
    this.wake();
  }

  /** Back to the view where the strongest person stands at the front. */
  goHome() {
    if (!this.cam) return;
    this.toYaw = nearest(0, this.cam.yaw.v);
    this.toPitch = this.home.pitch;
    this.setTurned(false);
    this.wake();
  }

  setTurned(v) {
    if (this.turned === v) return;
    this.turned = v;
    this.on.onTurn?.(v);
    this.measureCover();
  }

  // ---------- Pointer ----------

  listen() {
    const el = this.surface;
    const at = (e) => { const b = el.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top, e.pointerType === 'touch' ? 14 : 4]; };
    const over = (id) => {
      el.style.cursor = id && id !== 'centre' ? 'pointer' : '';
      if (id !== this.hot) { this.hover(id); this.on.onHover?.(id); }
    };
    let drag = null;
    el.addEventListener('pointerdown', (e) => {
      if (e.button || !this.cam) return;
      this.swallow = false; // a touch drag ends without a click
      drag = { x: e.clientX, y: e.clientY, touch: e.pointerType === 'touch', moved: false, t: e.timeStamp, vx: 0, vy: 0 };
      this.cam.yaw.u = this.cam.pitch.u = 0; // a finger on the table stops it
      if (this.turned) { this.toYaw = this.toPitch = null; }
    });
    el.addEventListener('pointermove', (e) => {
      if (drag && !drag.touch && !e.buttons) drop(e); // the button was let go outside the graph
      if (!drag) { if (e.pointerType !== 'touch') over(this.hit(...at(e))); return; }
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!drag.moved) {
        if (Math.hypot(dx, dy) < 5) return;
        if (drag.touch && Math.abs(dy) > Math.abs(dx)) { drag = null; return; } // a finger moving up or down scrolls the page
        drag.moved = true;
        el.setPointerCapture(e.pointerId);
        over(null);
        el.style.cursor = 'grabbing';
        this.toYaw = this.toPitch = null;
        this.dragging = true;
        this.setTurned(true);
      }
      // Scaled so the front edge of the table keeps up with the pointer.
      const yaw = -dx / Math.max(120, (this.w / 2 - this.cam.x.v) * 1.25), pitch = drag.touch ? 0 : dy * 0.0045;
      this.cam.yaw.v += yaw;
      this.cam.pitch.v = clamp(this.cam.pitch.v + pitch, ...PITCH);
      const dt = Math.max(4, e.timeStamp - drag.t) / 1000;
      drag.vx += (yaw / dt - drag.vx) * 0.4; drag.vy += (pitch / dt - drag.vy) * 0.4;
      Object.assign(drag, { x: e.clientX, y: e.clientY, t: e.timeStamp });
      this.wake();
    });
    const drop = (e) => {
      if (drag?.moved) {
        const fresh = e.timeStamp - drag.t < 60 && !this.still.matches; // no glide after a pause
        this.cam.yaw.u = fresh ? clamp(drag.vx, -7, 7) : 0;
        this.cam.pitch.u = fresh ? clamp(drag.vy, -3, 3) : 0;
        el.style.cursor = '';
        this.swallow = e.type === 'pointerup';
        this.wake();
      }
      drag = null;
      this.dragging = false;
    };
    el.addEventListener('pointerup', drop);
    el.addEventListener('pointercancel', drop);
    el.addEventListener('pointerleave', () => { if (!drag) over(null); });
    el.addEventListener('click', (e) => {
      if (this.swallow) { this.swallow = false; return; }
      this.on.onPick?.(this.hit(...at(e)));
    });
  }

  /** The node at a point: the nearest one to the viewer, or the owner of the label there. */
  hit(x, y, slack) {
    let best = null, close = slack;
    for (const p of this.seen ?? []) { // furthest first, so later ones win
      if (p.n.gone) continue;
      const d = Math.hypot(p.x - x, p.y - y) - p.rim;
      if (d <= 0) { best = p.id; close = 0; } else if (d < close) { best = p.id; close = d; }
    }
    if (best) return best;
    for (const [id, { box }] of this.placed ?? []) if (this.nodes.has(id) && x > box.x0 && x < box.x1 && y > box.y0 && y < box.y1) return id;
    return null;
  }

  // ---------- Motion ----------

  wake() {
    if (this.raf || !this.cam) return;
    this.then = performance.now();
    this.raf = requestAnimationFrame((t) => this.tick(t));
  }

  tick(now) {
    this.raf = 0;
    const dt = clamp((now - this.then) / 1000, 0.001, 0.1); // the springs are exact, so a slow screen only drops frames
    this.then = now;
    const moving = this.step(now, dt);
    this.draw(this.ctx, this.dpr);
    if (moving && !document.hidden && this.surface.clientWidth) this.raf = requestAnimationFrame((t) => this.tick(t));
  }

  step(now, dt) {
    const still = this.still.matches;
    let moving = this.dragging;
    const go = (s, to, stiffness, eps) => {
      if (still) { s.v = to; s.u = 0; } else if (spring(s, to, dt, stiffness, eps)) moving = true;
    };

    const { cam, home } = this;
    for (const k of ['lens', 'rim', 'x', 'top', 'bottom']) go(cam[k], home[k], 6);
    if (this.idle && !still && !this.turned && !this.held && !this.hot) { // hold still for a pointer
      moving = true;
      if (this.idle === 'spin') { cam.yaw.v += dt * 0.22; this.toYaw = null; cam.yaw.u = 0; }
      else this.toYaw = nearest(0, cam.yaw.v) + Math.sin(now / 3600) * 0.2;
    }
    for (const [k, to] of [['yaw', this.toYaw], ['pitch', this.toPitch]]) {
      if (to != null) go(cam[k], to, 4.6, 0.0004);
      else if (!this.dragging && Math.abs(cam[k].u) > 0.002) { // coast to a stop
        cam[k].v += cam[k].u * dt; cam[k].u *= Math.exp(-dt * 2.6);
        if (k === 'pitch' && (cam.pitch.v < PITCH[0] || cam.pitch.v > PITCH[1])) { cam.pitch.v = clamp(cam.pitch.v, ...PITCH); cam.pitch.u = 0; }
        moving = true;
      }
    }
    if (this.fade) go(this.fade, 1, 5);
    for (const ring of this.rings) go(ring.d, ring.to, 5.2, 0.05);

    const lit = this.lit();
    for (const [id, n] of this.nodes) {
      if (n.gone) {
        go(n.alpha, 0, 12, 0.01); go(n.r, 0, 9, 0.2); go(n.tag, 0, 20, 0.02);
        if (n.alpha.v === 0) this.nodes.delete(id);
        continue;
      }
      if (n.start > now && !still) { moving = true; continue; }
      const { t } = n;
      if (t.kind === 'ghost' && !still) moving = true;
      go(n.a, n.goal, 5.2, 0.0005); go(n.d, t.d, 5.2, 0.05); go(n.r, t.r, 7, 0.03);
      go(n.alpha, 1, 8); go(n.dim, lit && !lit.has(id) ? (this.held ? 1 : 0.7) : 0, 11);
      if (this.images.get(t.avatar)?.ready) go(n.photo, 1, 9);
      n.arcs.forEach((s, i) => { go(s.from, t.arcs[i].from, 4.2, 0.0005); go(s.to, t.arcs[i].to, 4.2, 0.0005); });
    }
    if (this.look(dt)) moving = true;
    return moving;
  }

  /** Whoever is pointed at or picked, with everyone linked to them. */
  lit() {
    const focus = this.hot ?? this.held;
    if (!focus) return null;
    const lit = new Set([focus, 'centre']);
    for (const l of this.links) { if (l.a === focus) lit.add(l.b); if (l.b === focus) lit.add(l.a); }
    return lit;
  }

  // ---------- Where it all lands on screen ----------

  /** Projects the nodes and finds room for the labels. Returns true while labels are still moving. */
  look(dt) {
    const { cam, w, h } = this;
    const view = this.view = frame({ w, h, pitch: cam.pitch.v, lens: cam.lens.v, rim: cam.rim.v, pad: { x: cam.x.v, top: cam.top.v, bottom: cam.bottom.v } });
    this.seen = [...this.nodes].map(([id, n]) => {
      const a = n.a.v + cam.yaw.v, tall = reach({ ...n.t, r: n.r.v });
      const p = project(view, a, n.d.v, stand(view, tall));
      return { id, n, a, x: p.x, y: p.y, s: p.s, near: p.near, r: n.r.v * p.s, rim: tall * p.s, foot: project(view, a, n.d.v) };
    }).sort((p, q) => p.near - q.near);

    const focus = this.hot ?? this.held;
    const items = [];
    this.rings.forEach((ring, i) => {
      if (!ring.label) return;
      const spots = [0, 0.13, -0.13, 0.26, -0.26, 0.4, -0.4, 0.6, -0.6].map((turn) => {
        const p = project(view, turn - FRONT, ring.d.v);
        return { x: p.x, y: p.y, w: this.width(ring.label, 12.5, 550) + 14, h: 17 };
      });
      items.push({ id: `ring ${i}`, spots, rank: -Infinity, last: this.placed?.get(`ring ${i}`)?.spot, text: ring.label });
    });
    for (const p of this.seen) {
      const { n, id } = p, { t } = n;
      if (!t.label || n.gone || p.r < 3) continue;
      if (w < 560 && id !== focus && t.kind !== 'person' && t.rank >= 16) continue; // a phone only names the first few
      let spots = t.kind === 'person' ? this.besidePerson(p) : t.hub ? this.besideHub(p) : this.besideProject(p);
      const must = id === focus && !t.fixed;
      // Pointing at a project gives its full name, unless the ball already does.
      if (must && t.kind === 'project' && !(spots[0].inside && spots[0].lines.at(-1)[0] === t.sub)) spots = this.fullName(p);
      items.push({ id, p, spots, must, rank: must ? -Infinity : t.rank ?? 0, last: n.tag.v > 0.3 ? n.spot : undefined });
    }
    items.sort((a, b) => (a.rank === b.rank ? 0 : a.rank - b.rank));
    this.items = items;
    this.placed = placeLabels(items, this.seen.map((p) => ({ id: p.id, x: p.x, y: p.y, r: p.rim, near: p.near })), { x0: 4, y0: 2, x1: w - 4, y1: h - 2 }, this.keep);

    let moving = false;
    const named = new Set(items.map((i) => i.id));
    for (const { id, n } of this.seen) { // names that are no longer wanted fade out
      if (named.has(id) || !n.tag.v) continue;
      if (this.still.matches) n.tag.v = 0; else if (spring(n.tag, 0, dt, 16, 0.01)) moving = true;
    }
    for (const { id, p, spots } of items) {
      if (!p) continue;
      const { n } = p, got = this.placed.get(id);
      if (got) {
        const spot = spots[got.spot], hidden = n.tag.v < 0.05, jumped = n.spot !== got.spot;
        n.spot = got.spot; n.words = spot;
        if (jumped) n.slide = 1;
        // Labels stick to their node, and only glide when they change sides.
        if (hidden) n.slide = 0;
        n.slide = n.slide > 0.02 && !this.still.matches ? n.slide * Math.exp(-dt * 13) : 0;
        for (const [k, to] of [['lx', spot.x - p.x], ['ly', spot.y - p.y]]) n[k].v = n.slide ? n[k].v + (to - n[k].v) * (1 - n.slide) : to;
        if (n.slide) moving = true;
      }
      const show = got && Math.abs(n.d.v - n.t.d) < cam.rim.v * 0.05 ? 1 : 0; // names wait until their owner has arrived
      if (this.still.matches) n.tag.v = show; else if (spring(n.tag, show, dt, 16, 0.01)) moving = true;
    }
    return moving;
  }

  /** The width of a text, remembered, because it is needed on every frame. */
  width(text, size, weight) {
    const k = `${weight} ${text}`;
    let w = this.widths.get(k);
    if (w === undefined) {
      this.ctx.font = `${weight} 100px ${FONT}`;
      w = this.ctx.measureText(text).width / 100;
      this.widths.set(k, w);
    }
    return w * size;
  }
  forgetWidths() { this.widths.clear(); this.wake(); }

  /** Name and value on the side facing away from the middle, so no line ever crosses them. */
  besidePerson(p) {
    const { t } = p.n;
    const big = clamp(this.cam.rim.v / 380, 1, 1.18); // larger type on a larger table
    const size = clamp(13.6 * p.s * big, 12.5, 17 * big), small = clamp(12.6 * p.s * big, 12, 15 * big);
    const w = Math.max(this.width(t.label, size, 570), this.width(t.sub, small, 450)), h = size + small + 3;
    const dx = Math.cos(p.a), dy = Math.sin(p.a);
    const sides = [[dx, dy], [0, Math.sign(dy) || 1], [Math.sign(dx) || 1, 0], [0, -Math.sign(dy) || -1]];
    // A small stage has no room for names inside the circle: they would seem to belong to someone else.
    return sides.slice(0, this.w < 560 ? 2 : 4).map(([x, y]) =>
      ({ ...outward({ x: p.x, y: p.y, r: p.rim }, x, y, w, h, 6), w, h, lean: x, lines: [[t.label, size, 570, 'ink'], [t.sub, small, 450, 'soft']] }));
  }

  /** Inside the ball when the name fits there, otherwise close beside it. */
  besideProject(p) {
    const { t } = p.n, spots = [], { x, y, r } = p;
    if (r > 17) {
      const ink = t.hollow ? 'ink' : 'dark', soft = t.hollow ? 'soft' : 'dark';
      const top = clamp(r * 0.3, 12, 17);
      for (const lines of [[t.label], halves(t.label)]) {
        const across = r * (lines.length > 1 ? 1.6 : 1.84) - 5; // lines further from the middle have less room
        const size = Math.min(top, ...lines.map((s) => across / this.width(s, 1, 600)));
        if (size < 11) continue;
        const rows = lines.map((s) => [s, size, 600, ink]);
        if (t.sub && r > 26 && this.width(t.sub, 12.5, 450) < r * 1.5) rows.push([t.sub, Math.max(12, size * 0.92), 480, soft]);
        const w = Math.max(...rows.map((l) => this.width(l[0], l[1], l[2]))), h = rows.reduce((s, l) => s + l[1] + 2.5, -2.5);
        spots.push({ x, y, w, h, inside: true, lean: 0, lines: rows });
        break;
      }
      if (t.fixed) return spots;
    }
    for (const most of t.label.length > 15 ? [22, 14] : [22]) { // a shorter name if the long one fits nowhere
      const s = cut(t.label, most), w = this.width(s, 12.5, 470);
      spots.push(...around(p, w, 14, 4).map((o) => ({ ...o, w, h: 14, lean: 0, lines: [[s, 12.5, 470, 'soft']] })));
    }
    return spots;
  }

  /** A shared repo gets a small plate, because lines run under its name. */
  besideHub(p) {
    const s = cut(p.n.t.label, 18), w = this.width(s, 12.5, 550) + 14, h = 21;
    return around(p, w, h, 4.5).map((o) => ({ ...o, w, h, lean: 0, plate: 'coin', lines: [[s, 12.5, 550, 'ink']] }));
  }

  /** Name and commits of the project under the pointer. */
  fullName(p) {
    const { x, y, rim, n: { t } } = p, most = Math.floor((this.w - 90) / 7.4);
    const s = t.sub ? `${cut(t.label, most)}, ${t.sub}` : cut(t.label, most);
    const w = this.width(s, 13, 600) + 22, h = 28, lines = [[s, 13, 600, 'ground']];
    const at = clamp(x, w / 2 + 4, this.w - w / 2 - 4);
    const spots = [{ x: at, y: y + rim + 22 }, { x: at, y: y - rim - 22 }].map((o) => ({ ...o, w, h, lines, plate: 'ink', lean: 0 }));
    return spots[0].y + h > this.h ? spots.reverse() : spots;
  }

  // ---------- Drawing ----------

  draw(ctx, scale) {
    this.painter.draw(this.compose());
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, this.w, this.h);
    this.write(ctx);
  }

  /** Everything the painter needs, in screen pixels, furthest away first. */
  compose() {
    const { c, view, cam, seen } = this;
    const rim = cam.rim.v, by = new Map(seen.map((p) => [p.id, p]));
    const depth = (near) => clamp(0.5 - near / (2 * rim * view.cos), 0, 1); // 0 at the front, 1 at the back
    const focus = this.hot ?? this.held, fade = this.fade?.v ?? 1;

    const mid = project(view, FRONT, 0);
    // The light on the table fades out before the edge of the stage, so the stage has no visible edge.
    const wide = Math.min(this.w / 2, rim * mid.s * 1.55), tall = Math.min(mid.y, this.h - mid.y, wide * Math.max(view.sin, 0.62));
    const pool = [{ x: mid.x, y: mid.y, rx: wide, ry: tall, rgb: c.pool, alpha: 1 }];

    const lines = this.rings.map((ring) => {
      const points = [];
      for (let i = 0; i <= 120; i++) {
        const p = project(view, (i / 120) * Math.PI * 2, ring.d.v);
        points.push(p.x, p.y, 1.1, fade * (1 - 0.6 * depth(p.near)));
      }
      return { points, rgb: c.line };
    });
    for (const l of this.links) {
      const from = by.get(l.a), to = by.get(l.b);
      if (!from || !to) continue;
      const on = focus && (l.a === focus || l.b === focus);
      const strength = Math.min(from.n.alpha.v, to.n.alpha.v) * (on ? 1 : focus ? 0.07 : l.color === 'soft' ? 0.3 : 0.42);
      lines.push({ points: this.strand(from, to, l.w * (on ? 1.25 : 1), strength, depth), rgb: c[l.color] });
    }
    // Links under the pointer go on top of the rest.
    if (focus) lines.sort((p, q) => p.points[3] - q.points[3]);

    const shadows = [], discs = [];
    for (const p of seen) {
      const { n, x, y, r, rim: tall, foot } = p, { t } = n;
      if (n.alpha.v <= 0) continue;
      const dark = this.shadow * n.alpha.v * (1 - 0.6 * n.dim.v), flat = Math.max(0.3, view.sin * 0.62);
      // Light from the upper left: a long soft shadow to the right, and a tight one where it touches.
      shadows.push({ x: foot.x + tall * 0.34, y: foot.y + tall * 0.1, rx: tall * 1.75, ry: tall * 1.35 * flat, rgb: c.shade, alpha: dark * 0.62 });
      shadows.push({ x: foot.x + tall * 0.04, y: foot.y, rx: tall * 0.95, ry: tall * 0.62 * flat, rgb: c.shade, alpha: dark });
      const pulse = t.kind === 'ghost' && !this.still.matches ? 0.62 + 0.38 * Math.sin(this.then / 300 - t.phase * 0.42) : 1;
      const img = this.images.get(t.avatar);
      discs.push({
        x, y, r, rim: t.arcs ? tall : 0,
        kind: t.kind === 'project' ? (t.hollow ? KIND.glass : KIND.solid) : KIND[t.kind],
        rgb: c[t.color ?? 'line'], alpha: n.alpha.v,
        fog: t.kind === 'ghost' ? 1 - pulse : 0.2 * depth(p.near) * (1 - n.dim.v) * (n.id === 'centre' ? 0 : 1) + 0.66 * n.dim.v, blur: n.dim.v * 0.8,
        pic: img?.ready ? img : null, photo: n.photo.v,
        mark: p.id === focus || t.you ? 1 : 0,
        arcs: n.arcs.map((s, i) => ({ from: s.from.v, to: s.to.v, rgb: c[t.arcs[i]?.color ?? 'line'] })),
      });
    }
    return { pool, lines, shadows, discs, colors: c };
  }

  /** A link along the table. It spirals outwards, so lines from different repos cross but never run together. */
  strand(from, to, width, alpha, depth) {
    const { view } = this, points = [];
    const d0 = from.n.d.v, d1 = to.n.d.v, a1 = to.a, a0 = d0 < 1 ? a1 : from.a;
    const turn = nearest(a1, a0) - a0, steps = d0 < 1 ? 2 : 30;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const p = project(view, a0 + turn * t * t * (3 - 2 * t), d0 + (d1 - d0) * t);
      points.push(p.x, p.y, width * p.s, alpha * (1 - 0.35 * depth(p.near)));
    }
    return points;
  }

  write(ctx) {
    const { css } = this, lit = this.lit();
    const color = { ink: css.ink, soft: css.soft, dark: DARK, ground: css.ground };
    const text = (s, x, y, size, weight, fill) => {
      ctx.font = `${weight} ${size}px ${FONT}`; ctx.fillStyle = fill;
      ctx.fillText(s, x, y);
    };
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (const { id, spots, text: s } of this.items ?? []) {
      const got = s && this.placed.get(id);
      if (!got) continue;
      ctx.globalAlpha = this.fade.v;
      text(s, spots[got.spot].x, spots[got.spot].y + 1, 12.5, 550, css.soft);
    }
    for (const p of this.seen ?? []) {
      const { n, id } = p;
      if (!n.words || n.tag.v < 0.02 || n.gone) continue;
      const { w, h, lean, inside, lines } = n.words, dimmed = lit && !lit.has(id);
      let y = p.y + n.ly.v - h / 2;
      ctx.globalAlpha = n.tag.v * n.alpha.v;
      if (n.words.plate) {
        ctx.fillStyle = css[n.words.plate];
        ctx.beginPath(); ctx.roundRect(p.x + n.lx.v - w / 2, y, w, h, 6); ctx.fill();
        y += (h - lines[0][1]) / 2;
      }
      for (const [s, size, weight, tone] of lines) {
        const slack = (w - this.width(s, size, weight)) / 2;
        // On the right side lines start at the same place, on the left they end at it.
        text(s, p.x + n.lx.v - Math.sign(lean) * clamp((Math.abs(lean) - 0.5) * 12, 0, 1) * slack, y + size / 2 + 0.5, size, weight, dimmed && !(inside && tone === 'dark') ? css.soft : color[tone]);
        y += size + (inside ? 2.5 : 3);
      }
    }
    ctx.globalAlpha = 1;
  }

  // ---------- Saving ----------

  /**
   * A PNG of a scene seen from the front, always at the same size, so a phone saves the same
   * picture as a computer. keys explain the colours, site says where it came from.
   */
  async export(build, title, sub, keys, site) {
    const w = 1200, h = 800, top = 84, foot = 52, scale = 2;
    const scene = build({ w, h });
    scene.nodes.forEach((n) => n.avatar && this.image(n.avatar));
    const pictures = scene.nodes.filter((n) => n.avatar).map((n) => this.images.get(n.avatar).done);
    await Promise.race([Promise.all(pictures), new Promise((r) => setTimeout(r, 5000))]);

    const el = document.createElement('canvas');
    el.width = w * scale; el.height = (h + top + foot) * scale;
    const ctx = el.getContext('2d');
    ctx.scale(scale, scale);
    ctx.fillStyle = this.css.ground; ctx.fillRect(0, 0, w, h + top + foot);

    // Set the table for the photo, then put everything back. No frame is shown in between.
    const { nodes, links, rings, fade, cam, home, hot, held, name, turned, toYaw, toPitch, keep, still, idle, seen, items, placed, view, raf, dragging } = this;
    const mine = { nodes, links, rings, fade, cam, home, hot, held, name, turned, toYaw, toPitch, keep, still, idle, seen, items, placed, view, raf, dragging, w: this.w, h: this.h, dpr: this.dpr };
    Object.assign(this, { nodes: new Map(), links: [], rings: [], fade: null, cam: null, hot: null, held: null, name: null, turned: false, keep: [], placed: null, idle: null, dragging: false, still: { matches: true }, raf: -1, w, h, dpr: scale });
    try {
      this.show(scene);
      this.step(performance.now(), 0.016);
      this.painter.resize(w, h, scale);
      let painter = this.painter;
      if (painter.lost?.()) { painter = create2D(document.createElement('canvas')); painter.resize(w, h, scale); } // the graphics card is busy elsewhere
      painter.draw(this.compose());
      ctx.drawImage(painter.canvas, 0, top, w, h);
      ctx.save(); ctx.translate(0, top); this.write(ctx); ctx.restore();
    } finally {
      Object.assign(this, mine);
      this.painter.resize(this.w, this.h, this.dpr);
      this.painter.draw(this.compose());
    }

    const text = (s, x, y, font, color, align = 'left') => {
      ctx.font = `${font} ${FONT}`; ctx.fillStyle = color; ctx.textAlign = align; ctx.textBaseline = 'alphabetic';
      ctx.fillText(s, x, y, w - 56);
      return ctx.measureText(s).width;
    };
    text(title, 28, 48, '620 28px', this.css.ink);
    text(sub, 28, 73, '400 16px', this.css.soft);
    const base = h + top + foot - 26;
    let x = 28;
    for (const k of keys) {
      ctx.beginPath(); ctx.arc(x + 6, base - 5, k.hollow ? 5 : 6, 0, 7);
      ctx.fillStyle = ctx.strokeStyle = this.css[k.color]; ctx.lineWidth = 2;
      if (k.hollow) ctx.stroke(); else ctx.fill();
      x += 20 + text(k.text, x + 20, base, '500 15px', this.css.ink) + 22;
    }
    text(`Git Graphs  ${site}`, w - 28, base, '500 15px', this.css.soft, 'right');
    return new Promise((done) => el.toBlob(done, 'image/png'));
  }
}

const cut = (s, most) => (s.length > most ? s.slice(0, most - 1) + '…' : s);

/** Places for a box beside a ball, best first: below, above, to the sides, then below and above but shifted. */
function around({ x, y, r }, w, h, space) {
  const down = r + space + h / 2, side = r + space + 1 + w / 2, shift = Math.max(0, w / 2 - r);
  return [[0, down], [0, -down], [side, 0], [-side, 0], [shift, down], [-shift, down], [shift, -down], [-shift, -down]].map(([dx, dy]) => ({ x: x + dx, y: y + dy }));
}

/** Breaks a long name at the hyphen nearest its middle. */
function halves(s) {
  const cuts = [...s.matchAll(/[-_.]/g)].map((m) => m.index + 1).filter((i) => i < s.length);
  if (!cuts.length) return [s];
  const at = cuts.reduce((a, b) => (Math.abs(b - s.length / 2) < Math.abs(a - s.length / 2) ? b : a));
  return [s.slice(0, at), s.slice(at)];
}
