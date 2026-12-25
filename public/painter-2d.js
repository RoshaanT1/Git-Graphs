// The same frame as painter-gl.js, for browsers without WebGL2. Simpler light, no blur.

const css = ([r, g, b], a = 1) => `rgb(${r * 255} ${g * 255} ${b * 255} / ${a})`;
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const TAU = Math.PI * 2;

export function createPainter(canvas) {
  const ctx = canvas.getContext('2d');
  let width = 1, height = 1, dpr = 1;
  const circle = (x, y, r) => { ctx.beginPath(); ctx.arc(x, y, Math.max(0, r), 0, TAU); };

  function glow({ x, y, rx, ry, rgb, alpha }) {
    ctx.save();
    ctx.translate(x, y); ctx.scale(rx, ry);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    for (const t of [0, 0.25, 0.5, 0.75, 1]) g.addColorStop(t, css(rgb, alpha * (1 - t * t) ** 2));
    ctx.fillStyle = g; ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
  }

  function line({ points: p, rgb }) {
    ctx.lineCap = 'butt';
    for (let i = 4; i < p.length; i += 4) {
      ctx.lineWidth = p[i + 2]; ctx.strokeStyle = css(rgb, (p[i - 1] + p[i + 3]) / 2);
      ctx.beginPath(); ctx.moveTo(p[i - 4], p[i - 3]); ctx.lineTo(p[i], p[i + 1]); ctx.stroke();
    }
  }

  /** A gradient lit from the top left, from lighter to darker. */
  const lit = (x, y, r, rgb, up, down) => {
    const g = ctx.createRadialGradient(x - r * 0.35, y - r * 0.5, r * 0.1, x, y, r * 1.15);
    g.addColorStop(0, css(mix(rgb, [1, 1, 1], up))); g.addColorStop(0.55, css(rgb)); g.addColorStop(1, css(mix(rgb, [0, 0, 0], down)));
    return g;
  };

  function disc(n, c) {
    const { x, y, r, rim } = n;
    if (r < 0.3 || n.alpha < 0.004) return;
    const far = (rgb) => mix(rgb, c.ground, n.fog);
    ctx.globalAlpha = n.alpha;
    if (n.kind === 1) {
      circle(x, y, r); ctx.fillStyle = lit(x, y, r, far(n.rgb), 0.12, 0.2); ctx.fill();
    } else if (n.kind === 2) {
      circle(x, y, r); ctx.fillStyle = css(far(mix(c.coin, n.rgb, 0.12)), 0.8); ctx.fill();
      const w = Math.max(1.3, r * 0.045);
      circle(x, y, r - w / 2); ctx.lineWidth = w; ctx.strokeStyle = css(far(n.rgb)); ctx.stroke();
    } else {
      if (rim > r) {
        circle(x, y, rim); ctx.fillStyle = css(far(c.coin)); ctx.fill();
        const mid = r * 1.165, w = r * 0.15, cap = w / 2 / mid;
        circle(x, y, mid); ctx.lineWidth = w; ctx.strokeStyle = css(far(c.groove)); ctx.stroke();
        ctx.lineCap = 'round';
        n.arcs.forEach((a, i) => {
          const from = a.from * TAU + cap + (i ? 0.5 / mid : 0);
          const to = Math.max(from + 0.001, a.to * TAU - cap - (i < n.arcs.length - 1 ? 0.5 / mid : 0));
          ctx.beginPath(); ctx.arc(x, y, mid, from - TAU / 4, to - TAU / 4);
          ctx.strokeStyle = css(far(a.rgb)); ctx.stroke();
        });
      }
      circle(x, y, r); ctx.fillStyle = css(far(c.groove)); ctx.fill();
      if (n.pic) {
        ctx.save(); ctx.clip();
        ctx.globalAlpha = n.alpha * n.photo * (1 - n.fog); ctx.drawImage(n.pic, x - r, y - r, r * 2, r * 2);
        ctx.restore();
      }
    }
    if (n.mark) {
      ctx.globalAlpha = n.alpha * n.mark;
      circle(x, y, Math.max(r, rim) + 2.6); ctx.lineWidth = 2; ctx.strokeStyle = css(c.ink); ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  return {
    canvas,
    resize(w, h, scale) {
      width = w; height = h; dpr = scale;
      canvas.width = Math.round(w * scale); canvas.height = Math.round(h * scale);
    },
    draw({ pool, lines, shadows, discs, colors }) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      pool.forEach(glow); lines.forEach(line); shadows.forEach(glow);
      for (const n of discs) disc(n, colors);
    },
  };
}
