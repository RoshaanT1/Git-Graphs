// The network on screen: a camera that pans and zooms, the physics that moves the points, and
// the drawing. graph.js decides what is on it, force.js where it goes.

import { Force } from './force.js';

const FONT = 'Archivo, system-ui, sans-serif';
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const ZOOM = [0.12, 5];

export class Network {
  /** avoid() lists the page elements lying over the stage, which names must leave alone. */
  constructor(canvas, { onHover, onPick, avoid }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.on = { onHover, onPick };
    this.avoid = avoid;
    this.force = new Force();
    this.seen = new Map(); // id -> how each node looks right now
    this.links = [];
    this.images = new Map();
    this.widths = new Map();
    this.cam = { x: 0, y: 0, k: 1 };
    this.free = false; // moved by hand, so the camera no longer follows
    this.hot = null; // under the pointer
    this.held = null; // picked
    this.keep = [];
    this.still = matchMedia('(prefers-reduced-motion: reduce)');
    this.readColors();
    this.listen();
    document.addEventListener('visibilitychange', () => { if (!document.hidden) this.wake(); });
  }

  readColors() {
    const s = getComputedStyle(document.documentElement);
    this.c = Object.fromEntries(['ground', 'raised', 'line', 'ink', 'soft', 'code', 'follows', 'stars', 'forks', 'point', 'grid'].map((k) => [k, s.getPropertyValue(`--${k}`).trim()]));
    this.wake();
  }

  size() {
    const b = this.canvas.getBoundingClientRect(), dpr = Math.min(devicePixelRatio || 1, 2);
    if (b.width !== this.w || b.height !== this.h || dpr !== this.dpr) {
      Object.assign(this, { w: b.width, h: b.height, dpr });
      this.canvas.width = Math.round(b.width * dpr); this.canvas.height = Math.round(b.height * dpr);
      this.force.stretch = b.width / Math.max(1, b.height);
      this.force.heat = Math.max(this.force.heat, 0.12);
      this.wake();
    }
    this.keep = (this.avoid?.() ?? []).map((el) => el.getBoundingClientRect()).filter((r) => r.width)
      .map((r) => ({ x0: r.left - b.left - 6, y0: r.top - b.top - 2, x1: r.right - b.left + 8, y1: r.bottom - b.top + 4 }));
    return { w: this.w, h: this.h };
  }

  // ---------- What to show ----------

  /** `name` says which view this is. A new one gets the camera back. */
  show({ nodes, links }, name = '') {
    this.size();
    const first = !this.force.nodes.length, turned = this.name !== name;
    this.force.set(nodes, links);
    const keep = new Set();
    for (const t of nodes) {
      keep.add(t.id);
      const v = this.seen.get(t.id) ?? { r: 0, alpha: 0, dim: 0, tag: 0, photo: 0 };
      if (v.t?.waiting && !t.waiting) v.ping = 1; // this project has just been read
      v.t = t;
      this.seen.set(t.id, v);
    }
    for (const id of this.seen.keys()) if (!keep.has(id)) this.seen.delete(id);
    this.links = links.filter((l) => keep.has(l.a) && keep.has(l.b));
    this.near = new Map();
    for (const l of this.links) for (const [p, q] of [[l.a, l.b], [l.b, l.a]]) { const n = l.color === 'code' || l.color === 'soft' ? l.n ?? 0 : 0; // only commits are shown as a count
      if (!this.near.has(p)) this.near.set(p, new Map()); this.near.get(p).set(q, Math.max(n, this.near.get(p).get(q) ?? 0)); }
    if (this.hot && !keep.has(this.hot)) this.hot = null;
    if (this.held && !keep.has(this.held)) this.held = null;
    if (turned) { this.name = name; this.free = false; if (!first) this.force.heat = Math.max(this.force.heat, 0.7); }
    if (this.still.matches) { for (let i = 0; i < 320 && this.force.step(); i++); this.snap(); } else if (first) { for (let i = 0; i < 12; i++) this.force.step(); this.snap(); }
    this.wake();
  }

  /** Forgets everything, so nothing of one person can show up on another's page. */
  clear() {
    cancelAnimationFrame(this.raf);
    Object.assign(this, { raf: 0, force: new Force(), seen: new Map(), links: [], near: new Map(), names: [], hot: null, held: null, name: null, free: false, cam: { x: 0, y: 0, k: 1 } });
    this.w = 0; // measured again when it is next shown
  }

  hover(id) { this.hot = this.seen.has(id) ? id : null; this.wake(); }
  hold(id) {
    const next = this.seen.has(id) ? id : null;
    if (next === this.held) return;
    this.held = next;
    this.free = false;
    this.wake();
  }
  /** The whole network in view again. */
  goHome() { this.free = false; this.whole = true; this.wake(); }
  zoom(by, x = this.w / 2, y = this.h / 2) {
    const { cam } = this, k = clamp(cam.k * by, ...ZOOM);
    cam.x += (x - this.w / 2) * (1 / cam.k - 1 / k); cam.y += (y - this.h / 2) * (1 / cam.k - 1 / k);
    cam.k = k; this.free = true; this.wake();
  }

  // ---------- Camera ----------

  /** Where the camera should be: around everything, or around whoever is picked. */
  aim() {
    let of = this.force.nodes;
    if (this.held) { const near = this.near.get(this.held); of = of.filter((n) => n.id === this.held || near?.has(n.id)); }
    if (!of.length) return this.cam;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const n of of) { x0 = Math.min(x0, n.x - n.r); x1 = Math.max(x1, n.x + n.r); y0 = Math.min(y0, n.y - n.r); y1 = Math.max(y1, n.y + n.r); }
    const padX = this.w < 560 ? 26 : 64, padY = this.w < 560 ? 26 : 44;
    const k = clamp(Math.min((this.w - padX * 2) / Math.max(60, x1 - x0), (this.h - padY * 2) / Math.max(60, y1 - y0)), ZOOM[0], this.held ? 1.7 : 1.9);
    return { x: (x0 + x1) / 2, y: (y0 + y1) / 2, k };
  }
  snap() { this.cam = { ...this.aim() }; }
  place = (n) => ({ x: (n.x - this.cam.x) * this.cam.k + this.w / 2, y: (n.y - this.cam.y) * this.cam.k + this.h / 2 });
  /** Points grow more slowly than the space between them, so zooming in opens a cluster up. */
  scale() { return this.cam.k ** 0.62; }

  // ---------- Pointer ----------

  listen() {
    const el = this.canvas, touches = new Map();
    const at = (e) => { const b = el.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; };
    const over = (id) => { el.style.cursor = id ? 'pointer' : ''; if (id !== this.hot) { this.hover(id); this.on.onHover?.(id); } };
    let drag = null, pinch = 0, swallow = false;
    const drop = () => {
      if (drag?.node) { drag.node.held = null; this.force.floor = 0; }
      if (drag?.moved) { swallow = true; el.style.cursor = ''; }
      drag = null;
    };
    el.addEventListener('pointerdown', (e) => {
      if (e.button) return;
      swallow = false;
      touches.set(e.pointerId, at(e));
      if (touches.size === 2) { drop(); const [p, q] = [...touches.values()]; pinch = Math.hypot(p.x - q.x, p.y - q.y); swallow = true; return; }
      const p = at(e), id = this.hit(p.x, p.y, 4);
      drag = { ...p, touch: e.pointerType === 'touch', node: e.pointerType === 'touch' ? null : this.force.nodes.find((n) => n.id === id) };
    });
    el.addEventListener('pointermove', (e) => {
      const p = at(e);
      if (touches.has(e.pointerId)) touches.set(e.pointerId, p);
      if (touches.size === 2) {
        const [a, b] = [...touches.values()], d = Math.hypot(a.x - b.x, a.y - b.y);
        if (pinch) this.zoom(d / pinch, (a.x + b.x) / 2, (a.y + b.y) / 2);
        pinch = d;
        return;
      }
      if (drag && !drag.touch && !e.buttons) drop(); // let go outside the graph
      if (!drag) { if (e.pointerType !== 'touch') over(this.hit(p.x, p.y, 5)); return; }
      const dx = p.x - drag.x, dy = p.y - drag.y;
      if (!drag.moved) {
        if (Math.hypot(dx, dy) < 4) return;
        if (drag.touch && Math.abs(dy) > Math.abs(dx)) { drag = null; return; } // that finger scrolls the page
        drag.moved = true;
        el.setPointerCapture(e.pointerId);
        el.style.cursor = 'grabbing';
        this.free = true;
        if (drag.node) this.force.floor = 0.22; else over(null);
      }
      if (drag.node) {
        drag.node.held = { x: (p.x - this.w / 2) / this.cam.k + this.cam.x, y: (p.y - this.h / 2) / this.cam.k + this.cam.y };
        this.force.heat = Math.max(this.force.heat, 0.2);
      } else { this.cam.x -= dx / this.cam.k; this.cam.y -= dy / this.cam.k; }
      drag.x = p.x; drag.y = p.y;
      this.wake();
    });
    const up = (e) => { touches.delete(e.pointerId); if (touches.size < 2) pinch = 0; drop(); };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('pointerleave', (e) => { if (!drag && e.pointerType !== 'touch') over(null); });
    el.addEventListener('wheel', (e) => {
      const p = at(e);
      e.preventDefault();
      this.zoom(Math.exp(-clamp(e.deltaY * (e.deltaMode ? 24 : 1), -120, 120) * 0.0022), p.x, p.y);
    }, { passive: false });
    el.addEventListener('click', (e) => {
      if (swallow) { swallow = false; return; }
      const p = at(e);
      this.on.onPick?.(this.hit(p.x, p.y, e.pointerType === 'touch' ? 14 : 5));
    });
  }

  /** The point nearest to the pointer, or the one whose name is under it. */
  hit(x, y, slack) {
    const s = this.scale();
    let best = null, close = slack;
    for (const n of this.force.nodes) {
      const p = this.place(n), d = Math.hypot(p.x - x, p.y - y) - n.r * s;
      if (d < close) { close = d; best = n.id; }
    }
    if (best) return best;
    for (const { id, box } of this.names ?? []) if (x > box.x0 && x < box.x1 && y > box.y0 && y < box.y1) return id;
    return null;
  }

  // ---------- Motion ----------

  wake() {
    if (this.raf || !this.w) return;
    this.then = performance.now();
    this.raf = requestAnimationFrame((t) => this.tick(t));
  }

  tick(now) {
    this.raf = 0;
    const dt = clamp((now - this.then) / 1000, 0.001, 0.05);
    this.then = now;
    let moving = false;
    this.owed = Math.min(3, (this.owed ?? 0) + dt * 75); // the same speed on any screen
    while (this.owed >= 1) { this.owed--; if (this.force.step()) moving = true; }
    if (this.force.heat >= 0.004) moving = true;
    if (this.look(dt)) moving = true;
    this.draw(this.ctx, this.dpr);
    if (moving && !document.hidden && this.canvas.clientWidth) this.raf = requestAnimationFrame((t) => this.tick(t));
  }

  /** Whoever is pointed at or picked, with everyone linked to them. */
  lit() {
    const focus = this.hot ?? this.held;
    return focus ? new Set([focus, ...(this.near.get(focus)?.keys() ?? [])]) : null;
  }

  look(dt) {
    let moving = false;
    const go = (o, k, to, speed) => {
      if (this.still.matches || Math.abs(to - o[k]) < 0.004) { o[k] = to; return; }
      o[k] += (to - o[k]) * (1 - Math.exp(-dt * speed)); moving = true;
    };
    if (!this.free) {
      const to = this.aim(), { cam } = this, f = this.still.matches ? 1 : 1 - Math.exp(-dt * 4.5);
      if (Math.abs(to.k / cam.k - 1) > 0.002 || Math.hypot(to.x - cam.x, to.y - cam.y) * cam.k > 0.3) moving = true;
      cam.x += (to.x - cam.x) * f; cam.y += (to.y - cam.y) * f; cam.k *= (to.k / cam.k) ** f;
    }
    const lit = this.lit(), s = this.scale();
    for (const [id, v] of this.seen) {
      go(v, 'r', v.t.r, 9); go(v, 'alpha', v.t.waiting ? 0.45 : 1, 7); go(v, 'dim', lit && !lit.has(id) ? 1 : 0, 12);
      if (v.t.avatar && (v.t.face || v.t.hub || v.t.r * s > 7)) go(v, 'photo', this.image(v.t.avatar) ? 1 : 0, 8);
      if (v.ping) { v.ping = this.still.matches ? 0 : Math.max(0, v.ping - dt * 1.3); moving = true; }
    }
    this.nameThem(lit);
    const named = new Set(this.names.map((n) => n.id));
    for (const [id, v] of this.seen) go(v, 'tag', named.has(id) ? 1 : 0, 14);
    return moving;
  }

  image(avatar) {
    const url = typeof avatar === 'number' ? `https://avatars.githubusercontent.com/u/${avatar}?s=160` : avatar;
    let img = this.images.get(url);
    if (!img) {
      img = new Image();
      img.crossOrigin = 'anonymous'; // keeps the picture exportable
      img.done = new Promise((done) => { img.onload = () => { img.ready = true; this.wake(); done(); }; img.onerror = done; });
      img.src = url;
      this.images.set(url, img);
    }
    return img.ready ? img : null;
  }

  // ---------- Names ----------

  width(text, size, weight) {
    const key = `${weight} ${text}`;
    let w = this.widths.get(key);
    if (w === undefined) { this.ctx.font = `${weight} 100px ${FONT}`; w = this.ctx.measureText(text).width / 100; this.widths.set(key, w); }
    return w * size;
  }
  forgetWidths() { this.widths.clear(); this.wake(); }

  /** Gives names to as many points as fit, the most important first. None may touch another. */
  nameThem(lit) {
    const focus = this.hot ?? this.held, s = this.scale(), ties = focus && this.near.get(focus);
    const all = this.force.nodes.map((n) => ({ n, v: this.seen.get(n.id), p: this.place(n) })).filter((o) => o.p.x > -20 && o.p.x < this.w + 20 && o.p.y > -20 && o.p.y < this.h + 20);
    const boxes = [...this.keep];
    const discs = all.map((o) => ({ id: o.n.id, x: o.p.x, y: o.p.y, r: o.v.t.r * s }));
    const weight = (o) => (o.n.id === focus ? -1000 : lit?.has(o.n.id) ? -500 + o.v.t.rank : o.v.t.rank) - (o.v.tag > 0.5 ? 1.5 : 0); // a name that shows tends to stay
    const reach = lit ? 0 : 38 * this.cam.k ** 1.6; // closer in, more names
    this.names = [];
    for (const o of all.sort((a, b) => weight(a) - weight(b))) {
      const { t } = o.v, isLit = lit?.has(o.n.id);
      if (this.names.length > 90) break;
      if (lit ? !isLit && !t.hub : t.rank > reach && !t.hub) continue;
      const big = t.kind === 'person' && (t.face || t.hub), size = o.n.id === focus ? 14 : big ? 13 : 12, bold = big || o.n.id === focus ? 600 : 500;
      const text = t.label.length > 30 && o.n.id !== focus ? `${t.label.slice(0, 29)}…` : t.label;
      const count = isLit && o.n.id !== focus ? ties?.get(o.n.id) : 0;
      const sub = count ? count.toLocaleString('en') : (big || o.n.id === focus) && !t.hub ? t.sub : '';
      const w1 = this.width(text, size, bold), w2 = sub ? this.width(sub, 12, 500) + 6 : 0, w = w1 + w2, h = size + 4, r = o.v.t.r * s;
      const lean = r * 0.72 + 4, spots = [[o.p.x + r + 6, o.p.y - h / 2], [o.p.x - w / 2, o.p.y + r + 4], [o.p.x - r - 6 - w, o.p.y - h / 2], [o.p.x - w / 2, o.p.y - r - 4 - h],
        [o.p.x + lean, o.p.y + lean - 4], [o.p.x + lean, o.p.y - lean - h + 4], [o.p.x - lean - w, o.p.y + lean - 4], [o.p.x - lean - w, o.p.y - lean - h + 4]];
      // People with a picture may cover small points if there is no other way, never another picture.
      for (const [x, y, tight] of t.face || t.hub || o.n.id === focus ? [...spots, ...spots.map((q) => [...q, true])] : spots) {
        const box = { x0: x, y0: y, x1: x + w, y1: y + h };
        if (x < 4 || y < 2 || box.x1 > this.w - 4 || box.y1 > this.h - 2) continue;
        if (boxes.some((b) => box.x0 - 4 < b.x1 && box.x1 + 4 > b.x0 && box.y0 - 1 < b.y1 && box.y1 + 1 > b.y0)) continue;
        if (discs.some((d) => d.id !== o.n.id && !(tight && d.r < 5.5) && Math.hypot(Math.max(x - d.x, 0, d.x - box.x1), Math.max(y - d.y, 0, d.y - box.y1)) < d.r + (d.id === focus ? 7 : 1))) continue;
        boxes.push(box);
        this.names.push({ id: o.n.id, box, text, sub, size, bold, w1 });
        break;
      }
    }
  }

  // ---------- Drawing ----------

  draw(ctx, dpr) {
    const { c, w, h, cam } = this, s = this.scale();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = c.ground; ctx.fillRect(0, 0, w, h);
    this.grid(ctx);
    const at = new Map(this.force.nodes.map((n) => [n.id, this.place(n)]));
    const focus = this.hot ?? this.held;

    // Lines, faint ones first.
    ctx.lineCap = 'butt';
    const line = (l, alpha, extra) => {
      const p = at.get(l.a), q = at.get(l.b), shown = Math.min(this.seen.get(l.a).alpha, this.seen.get(l.b).alpha, clamp(this.seen.get(l.b).r / l.rb, 0, 1));
      ctx.globalAlpha = alpha * shown;
      ctx.strokeStyle = c[l.color];
      ctx.lineWidth = (l.w + extra) * clamp(s, 0.6, 1.5);
      ctx.setLineDash(l.dashed ? [4, 4] : l.dotted ? [1.5, 5] : []);
      ctx.beginPath(); ctx.moveTo(p.x, p.y);
      if (l.bend) ctx.quadraticCurveTo((p.x + q.x) / 2 - (q.y - p.y) * 0.12 * l.bend, (p.y + q.y) / 2 + (q.x - p.x) * 0.12 * l.bend, q.x, q.y); else ctx.lineTo(q.x, q.y);
      ctx.stroke();
    };
    const rest = (l) => (l.color === 'line' ? 0.9 : l.color === 'soft' ? 0.28 : clamp(0.2 + l.w * 0.13, 0.2, 0.62));
    for (const l of this.links) { l.rb = this.seen.get(l.b).t.r; if (!focus) line(l, rest(l), 0); else if (l.a !== focus && l.b !== focus) line(l, rest(l) * 0.16, 0); }
    if (focus) for (const l of this.links) if (l.a === focus || l.b === focus) line(l, 0.95, 0.5);
    ctx.setLineDash([]);

    // Points, small ones first, so nobody important is covered.
    for (const n of [...this.force.nodes].sort((a, b) => a.r - b.r)) {
      const v = this.seen.get(n.id), { t } = v, p = at.get(n.id), r = v.r * s;
      if (r < 0.2 || p.x < -60 || p.y < -60 || p.x > w + 60 || p.y > h + 60) continue;
      ctx.globalAlpha = v.alpha * (1 - 0.8 * v.dim);
      const color = c[t.color ?? 'code'], on = n.id === focus || t.you;
      if (v.ping) { // a ripple when a project has just been read
        ctx.globalAlpha = v.ping * 0.7; ctx.strokeStyle = color; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.arc(p.x, p.y, r + (1 - v.ping) * 34, 0, 7); ctx.stroke();
        ctx.globalAlpha = v.alpha;
      }
      if (t.kind === 'repo') {
        const q = r * 0.89, round = Math.min(4, q * 0.35);
        ctx.beginPath(); ctx.roundRect(p.x - q, p.y - q, q * 2, q * 2, round);
        ctx.fillStyle = t.own && !t.waiting ? color : c.ground;
        if (v.dim) { const a = ctx.globalAlpha; ctx.globalAlpha = 1; ctx.fillStyle = c.ground; ctx.fill(); ctx.globalAlpha = a; ctx.fillStyle = t.own && !t.waiting ? color : c.ground; }
        ctx.fill();
        ctx.lineWidth = 1.5; ctx.strokeStyle = t.waiting || t.muted ? c.soft : color; ctx.stroke();
      } else {
        ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, 7);
        if (r > 7) { const a = ctx.globalAlpha; ctx.globalAlpha = 1; ctx.fillStyle = c.ground; ctx.fill(); ctx.globalAlpha = a; }
        ctx.fillStyle = r > 7 ? c.line : c.point; ctx.fill();
        const img = v.photo && this.image(t.avatar);
        if (r > 7 && v.photo < 1) { // an initial until the picture is there
          ctx.font = `600 ${r}px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillStyle = c.soft;
          ctx.fillText(t.label[0].toUpperCase(), p.x, p.y + r * 0.06);
          ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, 7);
        }
        if (img && r > 5) {
          ctx.save(); ctx.clip(); ctx.globalAlpha *= v.photo; ctx.drawImage(img, p.x - r, p.y - r, r * 2, r * 2); ctx.restore();
          ctx.lineWidth = t.hub ? 2.5 : 1.5; ctx.strokeStyle = t.hub ? c.ink : c.soft; ctx.stroke();
        }
      }
      if (on) {
        ctx.globalAlpha = 1; ctx.strokeStyle = c.ink; ctx.lineWidth = 2; ctx.beginPath();
        if (t.kind === 'repo') ctx.roundRect(p.x - r - 3, p.y - r - 3, r * 2 + 6, r * 2 + 6, 6); else ctx.arc(p.x, p.y, r + 4, 0, 7);
        ctx.stroke();
      }
    }

    // Names, with an edge in the ground colour so lines never run through them.
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
    for (const { id, box, text, sub, size, bold, w1 } of this.names ?? []) {
      const v = this.seen.get(id), y = (box.y0 + box.y1) / 2 + 0.5;
      if (!v) continue;
      ctx.globalAlpha = v.tag * v.alpha;
      const write = (str, x, font, color) => { ctx.font = font; ctx.strokeStyle = c.ground; ctx.lineWidth = 4; ctx.strokeText(str, x, y); ctx.fillStyle = color; ctx.fillText(str, x, y); };
      write(text, box.x0, `${bold} ${size}px ${FONT}`, bold === 600 || id === focus ? c.ink : v.t.kind === 'repo' && !v.t.muted ? c.ink : c.soft);
      if (sub) write(sub, box.x0 + w1 + 6, `500 12px ${FONT}`, c.soft);
    }
    ctx.globalAlpha = 1;
  }

  /** A quiet grid of dots that moves with the network, so panning and zooming can be felt. */
  grid(ctx) {
    const { cam, w, h, c } = this;
    let gap = 44 * cam.k;
    while (gap < 26) gap *= 2;
    while (gap > 62) gap /= 2;
    ctx.fillStyle = c.grid;
    const x0 = (((w / 2 - cam.x * cam.k) % gap) + gap) % gap, y0 = (((h / 2 - cam.y * cam.k) % gap) + gap) % gap;
    for (let x = x0; x < w; x += gap) for (let y = y0; y < h; y += gap) ctx.fillRect(x - 0.6, y - 0.6, 1.2, 1.2);
  }

  // ---------- Saving ----------

  /** The whole network as a PNG, always the same size. keys explain the colours, site says where it came from. */
  async export(title, sub, keys, site) {
    const w = 1600, h = 940, top = 92, foot = 56, scale = 2;
    // What is on screen now is what gets saved, even if the page moves on while pictures load.
    const now = { force: Object.assign(new Force(), { nodes: this.force.nodes.map((n) => ({ ...n })) }), links: this.links, near: this.near, seen: new Map([...this.seen].map(([id, v]) => [id, { ...v }])) };
    await Promise.race([Promise.all([...now.seen.values()].filter((v) => v.t.avatar && (v.t.face || v.t.hub)).map((v) => { this.image(v.t.avatar); return [...this.images.values()].at(-1).done; }).concat([...this.images.values()].map((i) => i.done))), new Promise((r) => setTimeout(r, 5000))]);
    const el = document.createElement('canvas');
    el.width = w * scale; el.height = (h + top + foot) * scale;
    const ctx = el.getContext('2d');
    ctx.scale(scale, scale);
    ctx.fillStyle = this.c.ground; ctx.fillRect(0, 0, w, h + top + foot);
    // Borrow the stage for one frame that is never shown, then put everything back.
    const mine = { w: this.w, h: this.h, cam: this.cam, hot: this.hot, held: this.held, keep: this.keep, names: this.names, seen: this.seen, force: this.force, links: this.links, near: this.near };
    const sheet = document.createElement('canvas');
    sheet.width = w * scale; sheet.height = h * scale;
    try {
      Object.assign(this, now, { w, h, hot: null, held: null, keep: [], seen: new Map([...now.seen].map(([id, v]) => [id, { ...v, r: v.t.r, alpha: 1, dim: 0, tag: 1, ping: 0, photo: v.t.avatar && this.image(v.t.avatar) && (v.t.face || v.t.hub) ? 1 : v.photo }])) });
      this.snap();
      this.nameThem(null);
      this.draw(sheet.getContext('2d'), scale);
    } finally { Object.assign(this, mine); }
    ctx.drawImage(sheet, 0, top, w, h);
    const text = (s, x, y, font, color, align = 'left') => {
      ctx.font = `${font} ${FONT}`; ctx.fillStyle = color; ctx.textAlign = align; ctx.textBaseline = 'alphabetic';
      ctx.fillText(s, x, y, w - 64);
      return ctx.measureText(s).width;
    };
    text(title, 32, 52, '620 30px', this.c.ink);
    text(sub, 32, 79, '400 17px', this.c.soft);
    const base = h + top + foot - 26;
    let x = 32;
    for (const k of keys) {
      ctx.strokeStyle = ctx.fillStyle = this.c[k.color]; ctx.lineWidth = k.square ? 2 : 3; ctx.beginPath(); ctx.setLineDash(k.dashed ? [5, 4] : k.dotted ? [2, 4] : []);
      if (k.square) { ctx.roundRect(x + 4, base - 11, 12, 12, 3); if (!k.hollow) ctx.fill(); } else { ctx.moveTo(x, base - 5); ctx.lineTo(x + 20, base - 5); }
      ctx.stroke(); ctx.setLineDash([]);
      x += 28 + text(k.text, x + 28, base, '500 16px', this.c.ink) + 24;
    }
    text(`Git Graphs  ${site}`, w - 32, base, '500 16px', this.c.soft, 'right');
    return new Promise((done) => el.toBlob(done, 'image/png'));
  }
}
