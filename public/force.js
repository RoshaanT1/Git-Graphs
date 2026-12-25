// The physics that lays a network out: things that are linked pull together, everything else
// pushes apart, and nothing may overlap. Pure, repeatable and small enough to read.

/** A steady number between 0 and 1 for a name, so the same graph always starts the same way. */
export function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

export class Force {
  nodes = [];
  links = [];
  heat = 0; // how lively things move, 1 when new and 0 at rest
  floor = 0; // heat never drops below this while someone drags
  stretch = 1; // width of the stage over its height, so the network fills it

  /**
   * Takes a new set of nodes { id, r, push, near } and links { a, b, len, pull } by id.
   * Nodes that stay keep their place. Newcomers start beside the node they are linked to.
   */
  set(nodes, links) {
    const old = new Map(this.nodes.map((n) => [n.id, n]));
    let changed = nodes.length !== old.size;
    const by = new Map();
    this.nodes = nodes.map((t) => {
      const n = old.get(t.id) ?? { id: t.id, x: 0, y: 0, vx: 0, vy: 0, fresh: true };
      changed ||= n.fresh;
      Object.assign(n, { r: t.r, push: t.push ?? 1, hub: t.hub ?? false });
      by.set(t.id, n);
      return n;
    });
    this.links = links.filter((l) => by.has(l.a) && by.has(l.b)).map((l) => ({ s: by.get(l.a), t: by.get(l.b), len: l.len ?? 60, pull: l.pull ?? 1 }));
    for (const n of this.nodes) n.ties = 0;
    for (const l of this.links) { l.s.ties++; l.t.ties++; }

    const beside = new Map();
    for (const l of this.links) { if (!beside.has(l.t)) beside.set(l.t, l.s); if (!beside.has(l.s)) beside.set(l.s, l.t); }
    for (const n of this.nodes) {
      if (!n.fresh) continue;
      const from = beside.get(n), a = hash(n.id) * Math.PI * 2, far = 24 + hash(`${n.id}~`) * 50;
      const [x, y] = from && !n.hub ? [from.x, from.y] : [0, 0];
      n.x = x + Math.cos(a) * far * (n.hub ? 0 : 1); n.y = y + Math.sin(a) * far * (n.hub ? 0 : 1);
      n.fresh = false;
    }
    if (changed) this.heat = Math.max(this.heat, old.size ? 0.55 : 1);
  }

  /** One small step in time. Returns whether anything still moves. */
  step() {
    if (this.heat < 0.004 && !this.floor) return false;
    this.heat += (this.floor - this.heat) * 0.021;
    const { nodes, links, heat, stretch } = this, n = nodes.length, across = Math.max(0.6, Math.min(2.4, stretch ** 1.8));
    for (const { s, t, len, pull } of links) {
      const dx = t.x + t.vx - s.x - s.vx || 0.01, dy = t.y + t.vy - s.y - s.vy || 0.01, d = Math.hypot(dx, dy);
      const f = ((d - len - s.r - t.r) / d) * heat * pull / Math.min(s.ties, t.ties) ** 0.75;
      const share = s.ties / (s.ties + t.ties); // the busier end moves less
      t.vx -= dx * f * share; t.vy -= dy * f * share;
      s.vx += dx * f * (1 - share); s.vy += dy * f * (1 - share);
    }
    for (let i = 0; i < n; i++) {
      const p = nodes[i];
      for (let j = i + 1; j < n; j++) {
        const q = nodes[j], dx = q.x - p.x || 0.01, dy = q.y - p.y || 0.01, d2 = Math.max(60, dx * dx + dy * dy);
        if (d2 > 640_000) continue;
        const f = (heat * 62) / d2, wide = f * across;
        p.vx -= dx * wide * q.push; p.vy -= dy * f * q.push;
        q.vx += dx * wide * p.push; q.vy += dy * f * p.push;
        const room = p.r + q.r + 4;
        if (d2 < room * room) {
          const d = Math.sqrt(d2), over = ((room - d) / d) * 0.32, m = q.r * q.r / (p.r * p.r + q.r * q.r);
          p.vx -= dx * over * m; p.vy -= dy * over * m;
          q.vx += dx * over * (1 - m); q.vy += dy * over * (1 - m);
        }
      }
    }
    const gx = 0.034 / Math.max(1, stretch) ** 1.5, gy = 0.034 * Math.min(1, stretch) ** 1.5;
    for (const p of nodes) {
      const g = p.hub ? 4 : 1;
      p.vx = (p.vx - p.x * gx * g * heat) * 0.62; p.vy = (p.vy - p.y * gy * g * heat) * 0.62;
      if (p.held) { p.x = p.held.x; p.y = p.held.y; p.vx = p.vy = 0; } else { p.x += p.vx; p.y += p.vy; }
    }
    return true;
  }
}
