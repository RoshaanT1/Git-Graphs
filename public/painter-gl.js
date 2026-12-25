// Paints one frame with WebGL2. The stage has already worked out where everything lands on
// screen, so this file only deals with light: every disc and ball is a flat square whose
// shader works out its edge, its surface and how the light falls on it.
//
// A frame is { pool, lines, shadows, discs, colors }, in CSS pixels, furthest away first.

const HEAD = `#version 300 es
precision highp float;`;

// Positions in device pixels, y down.
const PLACE = 'vec4 place(vec2 p) { return vec4(p / size * 2.0 - 1.0, 0.0, 1.0) * vec4(1.0, -1.0, 1.0, 1.0); }';

const LINE = [`${HEAD}
uniform vec2 size;
in vec2 at; in vec2 edge; in vec4 tint;
out vec2 e; out vec4 c;
${PLACE}
void main() { e = edge; c = tint; gl_Position = place(at); }`, `${HEAD}
in vec2 e; in vec4 c; out vec4 o;
void main() { o = c * clamp(e.y + 0.5 - abs(e.x), 0.0, 1.0) * min(1.0, e.y * 2.0); }`];

const GLOW = [`${HEAD}
uniform vec2 size;
in vec2 at; in vec2 edge; in vec4 tint;
out vec2 e; out vec4 c;
${PLACE}
void main() { e = edge; c = tint; gl_Position = place(at); }`, `${HEAD}
in vec2 e; in vec4 c; out vec4 o;
float grain(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))) - 0.5; }
void main() {
  float fall = max(0.0, 1.0 - dot(e, e));
  o = c * fall * fall;
  o.rgb += grain(gl_FragCoord.xy) / 255.0 * step(0.0001, o.a); // breaks up the bands in a dark gradient
}`];

const DISC = [`${HEAD}
uniform vec2 size, centre; uniform float half_;
in vec2 at; out vec2 v;
${PLACE}
void main() { v = at * half_; gl_Position = place(centre + v); }`, `${HEAD}
in vec2 v; out vec4 o;
uniform int kind;            // 0 portrait, 1 solid ball, 2 glass ball, 3 placeholder
uniform float r, dpr, rim;   // the picture's radius, and the radius of the whole coin
uniform float alpha, fog, blur, photo, mark;
uniform vec3 tint, ground, coin, groove, ink;
uniform vec2 arcs[4]; uniform vec3 arcTint[4]; uniform int arcCount;
uniform sampler2D pic;

const float TAU = 6.2831853;
const vec3 LIGHT = normalize(vec3(-0.45, -0.75, 0.62)); // above the viewer's left shoulder

float inside(float d, float radius, float soft) { return clamp((radius - d) / soft + 0.5, 0.0, 1.0); }
void over(inout vec4 under, vec3 c, float a) {
  float sum = a + under.a * (1.0 - a);
  if (sum > 0.0) under = vec4((c * a + under.rgb * under.a * (1.0 - a)) / sum, sum);
}
vec2 dir(float turns) { return vec2(sin(turns * TAU), -cos(turns * TAU)); }

void main() {
  float d = length(v), soft = 1.0 + blur * r * 0.16;
  vec4 c = vec4(coin, 0.0);

  if (kind == 1 || kind == 2) {
    vec2 q = v / r;
    vec3 n = vec3(q, sqrt(max(0.0, 1.0 - dot(q, q))));
    float facing = dot(n, LIGHT);
    float shine = pow(max(0.0, dot(n, normalize(LIGHT + vec3(0.0, 0.0, 1.0)))), 14.0);
    if (kind == 1) {
      vec3 ball = tint * (0.88 + 0.22 * smoothstep(-0.6, 1.0, facing)) + shine * 0.07;
      ball *= 1.0 - 0.20 * smoothstep(0.6, 1.0, length(q)) * smoothstep(0.4, -0.8, facing);
      over(c, ball, inside(d, r, soft));
    } else {
      float glass = pow(1.0 - n.z, 1.7);
      over(c, mix(coin, tint, 0.10 + 0.42 * glass), inside(d, r, soft) * (0.72 + 0.28 * glass));
      c.rgb += shine * 0.08 * c.a;
      float w = max(1.3 * dpr, r * 0.045);
      over(c, tint * (0.92 + 0.16 * facing), inside(d, r, soft) - inside(d, r - w, soft));
    }
  } else {
    if (rim > r) { // the coin, with a groove for the value
      float edge = smoothstep(rim - 1.6 * dpr, rim, d);
      over(c, coin + edge * dot(v / max(d, 0.001), LIGHT.xy) * 0.10, inside(d, rim, soft));
      float mid = r * 1.165, w = r * 0.075;
      over(c, groove, inside(abs(d - mid), w, soft));
      float turn = atan(v.x, -v.y) / TAU; turn += step(turn, 0.0);
      float cap = w / mid / TAU, gapHalf = 0.45 * dpr / mid / TAU;
      for (int i = 0; i < arcCount; i++) {
        // The nearest point on the middle of the arc gives both its edge and its roundness.
        float from = arcs[i].x + cap + (i > 0 ? gapHalf : 0.0), to = arcs[i].y - cap - (i < arcCount - 1 ? gapHalf : 0.0);
        if (to < from) from = to = (arcs[i].x + max(arcs[i].y, arcs[i].x + 2.0 * cap)) * 0.5;
        vec2 near = turn > from && turn < to ? v / d * mid : distance(v, dir(from) * mid) < distance(v, dir(to) * mid) ? dir(from) * mid : dir(to) * mid;
        vec2 q = (v - near) / w;
        vec3 n = vec3(q, sqrt(max(0.0, 1.0 - dot(q, q))));
        over(c, arcTint[i] * (0.90 + 0.20 * dot(n, LIGHT)) + 0.07 * pow(max(0.0, dot(n, normalize(LIGHT + vec3(0, 0, 1)))), 16.0), inside(length(q) * w, w, soft));
      }
    }
    vec3 face = groove;
    if (photo > 0.0) face = mix(face, texture(pic, v / r * 0.5 + 0.5, blur * 3.5).rgb, photo);
    float bevel = smoothstep(r - max(2.0 * dpr, r * 0.05), r, d); // a lens edge that catches the light
    face += bevel * dot(v / max(d, 0.001), LIGHT.xy) * (kind == 3 ? 0.05 : 0.20);
    over(c, face, inside(d, r, soft));
  }
  if (mark > 0.0) over(c, ink, mark * inside(abs(d - max(r, rim) - 2.6 * dpr), dpr, 1.0));
  o = vec4(mix(c.rgb, ground, fog), 1.0) * c.a * alpha;
}`];

export function createPainter(canvas) {
  const gl = canvas.getContext('webgl2', { antialias: false, premultipliedAlpha: true, powerPreference: 'low-power' });
  if (!gl) return null;

  const build = ([vert, frag]) => {
    const p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, vert], [gl.FRAGMENT_SHADER, frag]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    ['at', 'edge', 'tint'].forEach((name, i) => gl.bindAttribLocation(p, i, name));
    gl.linkProgram(p);
    const u = {};
    for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) {
      const name = gl.getActiveUniform(p, i).name.replace('[0]', '');
      u[name] = gl.getUniformLocation(p, name);
    }
    return { p, u };
  };

  let line, glow, disc, strip, square, stripBuffer, pictures;
  let width = 1, height = 1, dpr = 1;

  function setUp() {
    line = build(LINE); glow = build(GLOW); disc = build(DISC);
    pictures = new Map();
    stripBuffer = gl.createBuffer();
    strip = gl.createVertexArray();
    gl.bindVertexArray(strip); gl.bindBuffer(gl.ARRAY_BUFFER, stripBuffer);
    [[2, 0], [2, 8], [4, 16]].forEach(([n, from], i) => { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, gl.FLOAT, false, 32, from); });
    square = gl.createVertexArray();
    gl.bindVertexArray(square); gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  // Lines and glows are gathered into one list of triangles each.
  let data = new Float32Array(1 << 15), used = 0;
  const put = (x, y, ex, ey, [r, g, b], a) => {
    if (used + 8 > data.length) { const more = new Float32Array(data.length * 2); more.set(data); data = more; }
    data[used++] = x * dpr; data[used++] = y * dpr; data[used++] = ex; data[used++] = ey;
    data[used++] = r * a; data[used++] = g * a; data[used++] = b * a; data[used++] = a;
  };
  const flush = (program) => {
    if (used) {
      gl.useProgram(program.p); gl.uniform2f(program.u.size, width * dpr, height * dpr);
      gl.bindVertexArray(strip); gl.bindBuffer(gl.ARRAY_BUFFER, stripBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, used), gl.STREAM_DRAW);
      gl.drawArrays(gl.TRIANGLES, 0, used / 8);
    }
    used = 0;
  };

  function addLine({ points: p, rgb }) {
    const n = p.length / 4;
    let last = null;
    for (let i = 0; i < n; i++) {
      const b = Math.max(0, i - 1) * 4, f = Math.min(n - 1, i + 1) * 4, k = i * 4;
      const dx = p[f] - p[b], dy = p[f + 1] - p[b + 1], len = Math.hypot(dx, dy) || 1;
      const half = p[k + 2] / 2, out = half + 1 / dpr; // a little wider than the line, to soften its edge
      const ox = (-dy / len) * out, oy = (dx / len) * out;
      const now = [p[k] + ox, p[k + 1] + oy, p[k] - ox, p[k + 1] - oy, out * dpr, half * dpr, p[k + 3]];
      if (last) {
        const [ax, ay, bx, by, ae, ah, aa] = last, [cx, cy, ex, ey, ce, ch, ca] = now;
        put(ax, ay, ae, ah, rgb, aa); put(bx, by, -ae, ah, rgb, aa); put(cx, cy, ce, ch, rgb, ca);
        put(cx, cy, ce, ch, rgb, ca); put(bx, by, -ae, ah, rgb, aa); put(ex, ey, -ce, ch, rgb, ca);
      }
      last = now;
    }
  }
  function addGlow({ x, y, rx, ry, rgb, alpha }) {
    for (const [i, j] of [[-1, -1], [1, -1], [-1, 1], [-1, 1], [1, -1], [1, 1]]) put(x + i * rx, y + j * ry, i, j, rgb, alpha);
  }

  function picture(img) {
    let t = pictures.get(img);
    if (!t) {
      t = gl.createTexture();
      pictures.set(img, t);
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB8, gl.RGB, gl.UNSIGNED_BYTE, img);
      gl.generateMipmap(gl.TEXTURE_2D); // smaller copies: crisp when far away, and blurred when out of focus
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    gl.bindTexture(gl.TEXTURE_2D, t);
  }

  function drawDiscs(discs, colors) {
    const { p, u } = disc;
    gl.useProgram(p); gl.bindVertexArray(square);
    gl.uniform2f(u.size, width * dpr, height * dpr); gl.uniform1f(u.dpr, dpr);
    for (const name of ['ground', 'coin', 'groove', 'ink']) gl.uniform3fv(u[name], colors[name]);
    for (const n of discs) {
      if (n.r < 0.3 || n.alpha < 0.004) continue;
      const full = Math.max(n.r, n.rim) + 5 + n.blur * n.r * 0.1;
      gl.uniform2f(u.centre, n.x * dpr, n.y * dpr); gl.uniform1f(u.half_, full * dpr);
      gl.uniform1i(u.kind, n.kind); gl.uniform1f(u.r, n.r * dpr); gl.uniform1f(u.rim, n.rim * dpr);
      gl.uniform1f(u.alpha, n.alpha); gl.uniform1f(u.fog, n.fog); gl.uniform1f(u.blur, n.blur); gl.uniform1f(u.mark, n.mark);
      gl.uniform1f(u.photo, n.pic ? n.photo : 0); gl.uniform3fv(u.tint, n.rgb);
      if (n.pic) picture(n.pic);
      const arcs = n.arcs.slice(0, 4);
      gl.uniform1i(u.arcCount, arcs.length);
      if (arcs.length) { gl.uniform2fv(u.arcs, arcs.flatMap((a) => [a.from, a.to])); gl.uniform3fv(u.arcTint, arcs.flatMap((a) => a.rgb)); }
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
  }

  setUp();
  canvas.addEventListener('webglcontextlost', (e) => e.preventDefault()); // lets the browser give it back
  canvas.addEventListener('webglcontextrestored', setUp);

  return {
    canvas,
    lost: () => gl.isContextLost(),
    resize(w, h, scale) {
      width = w; height = h; dpr = scale;
      canvas.width = Math.round(w * scale); canvas.height = Math.round(h * scale);
    },
    draw({ pool, lines, shadows, discs, colors }) {
      if (gl.isContextLost()) return;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(...colors.ground, 1); // opaque, so gradients stay smooth
      gl.clear(gl.COLOR_BUFFER_BIT);
      pool.forEach(addGlow); flush(glow);
      lines.forEach(addLine); flush(line);
      shadows.forEach(addGlow); flush(glow);
      drawDiscs(discs, colors);
    },
  };
}
