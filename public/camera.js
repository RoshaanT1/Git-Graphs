// The maths of looking at the table: a flat surface seen from above at an angle.
// Everything here is pure, so both the layout and the renderer can use it.
//
// Places on the table are polar: `a` is the angle (a quarter turn faces the viewer)
// and `d` the distance from the middle. Sizes are pixels at the middle of the table.

export const FRONT = Math.PI / 2;

/**
 * Fits a round table of radius `rim` into the stage, whatever the pitch.
 * `lens` is how far away the viewer stands, in table radii: a small number is a
 * wide angle with strong perspective, a large one a long lens with hardly any.
 * `pad` is the room to leave outside the rim, in pixels.
 */
export function frame({ w, h, pitch, lens, rim, pad }) {
  const sin = Math.sin(pitch), cos = Math.cos(pitch), k = cos / lens;
  // How far the rim reaches on screen, for a table of radius 1.
  const wide = 1 / Math.sqrt(1 - k * k), back = sin / (1 + k), front = sin / (1 - k);
  const zoom = Math.max(0.05, Math.min((w / 2 - pad.x) / (wide * rim), (h - pad.top - pad.bottom) / ((back + front) * rim)));
  const spare = h - pad.top - pad.bottom - (back + front) * rim * zoom;
  return { sin, cos, zoom, far: lens * rim, x: w / 2, y: pad.top + spare / 2 + back * rim * zoom };
}

/** Where a point `up` above the table lands on screen, how much it is scaled, and how near it is. */
export function project(view, a, d, up = 0) {
  const x = Math.cos(a) * d, z = Math.sin(a) * d;
  const near = z * view.cos + up * view.sin;
  const s = (view.zoom * view.far) / (view.far - near);
  return { x: view.x + x * s, y: view.y + (z * view.sin - up * view.cos) * s, s, near };
}

/** How high to hold the middle of a disc that faces the viewer, so its lower edge touches the table. */
export const stand = (view, r) => r * Math.min(1.8, 1 / view.cos);

/** Moves a value towards its target like a well damped spring. `s` is { v, u }: value and speed. */
export function spring(s, to, dt, stiffness, eps = 0.001) {
  const off = s.v - to, pull = s.u + stiffness * off, fade = Math.exp(-stiffness * dt);
  s.v = to + (off + pull * dt) * fade;
  s.u = (s.u - stiffness * pull * dt) * fade;
  if (Math.abs(s.v - to) < eps && Math.abs(s.u) < eps * 8) { s.v = to; s.u = 0; return false; }
  return true;
}

/** The angle equal to `a` that is closest to `near`, so nothing takes the long way round. */
export const nearest = (a, near) => a + Math.round((near - a) / (Math.PI * 2)) * Math.PI * 2;
