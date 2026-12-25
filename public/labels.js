// Decides where every label can go without touching anything else. Pure, so it can be tested.

const overlaps = (a, b, m = 0) => a.x0 - m < b.x1 && a.x1 + m > b.x0 && a.y0 - m < b.y1 && a.y1 + m > b.y0;
export const boxAt = (x, y, w, h) => ({ x0: x - w / 2, y0: y - h / 2, x1: x + w / 2, y1: y + h / 2 });

/** How far a box's nearest edge is from a circle's edge. Negative means they touch. */
function clear(b, c) {
  return Math.hypot(Math.max(b.x0 - c.x, 0, c.x - b.x1), Math.max(b.y0 - c.y, 0, c.y - b.y1)) - c.r;
}

/**
 * The spot nearest to a circle in the direction (dx, dy) where a box just clears it.
 * It moves smoothly as the direction turns, so labels glide around instead of jumping.
 */
export function outward(c, dx, dy, w, h, space) {
  let lo = 0, hi = c.r + space + (w + h) / 2;
  for (let k = 0; k < 14; k++) {
    const t = (lo + hi) / 2;
    if (clear(boxAt(c.x + dx * t, c.y + dy * t, w, h), c) < space) lo = t; else hi = t;
  }
  return { x: c.x + dx * hi, y: c.y + dy * hi };
}

/**
 * items: [{ id, spots: [{ x, y, w, h, inside }], last, must }] with the most important first and
 *        each one's favourite spot first. `last` is the index it used before. A `must` label
 *        is always shown, on its first spot if none is free.
 * discs: [{ id, x, y, r, near }], keep: boxes that belong to something else on the page
 * Returns a map from id to { spot, box }. A label with no free spot is left out.
 */
export function placeLabels(items, discs, area, keep = []) {
  const placed = new Map(), boxes = [...keep];
  const free = (item, spot, margin) => {
    const b = boxAt(spot.x, spot.y, spot.w, spot.h);
    if (b.x0 < area.x0 || b.x1 > area.x1 || b.y0 < area.y0 || b.y1 > area.y1) return null;
    if (boxes.some((o) => overlaps(b, o, 3 + margin))) return null;
    const own = spot.inside && discs.find((d) => d.id === item.id);
    if (discs.some((d) => (own ? d !== own && d.near > own.near && clear(b, d) < 0 : d.id !== item.id && clear(b, d) < 4 + margin))) return null;
    return b;
  };
  for (const item of items) {
    let done = false;
    for (let i = 0; i < item.spots.length && !done; i++) {
      // A label only leaves the spot it has for a better one that is clearly free, so it never flickers.
      const box = free(item, item.spots[i], item.last === undefined || item.last === i ? 0 : 5);
      if (!box) continue;
      boxes.push(box);
      placed.set(item.id, { spot: i, box });
      done = true;
    }
    if (item.must && !done) {
      const s = item.spots[0], box = boxAt(s.x, s.y, s.w, s.h);
      boxes.push(box);
      placed.set(item.id, { spot: 0, box });
    }
  }
  return placed;
}
