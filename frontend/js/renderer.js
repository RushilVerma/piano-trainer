// Canvas renderer: falling note bars, glowing hit line with particles, and the keyboard.
import { layoutKeys, pitchClass, isBlack } from "./keyboard.js";

const COLORS = {
  R: { white: "#17c48a", black: "#0b6e4c", key: "#16e09b", keyBlack: "#0d8a5e", glow: "25,230,160" },
  L: { white: "#0bbfe0", black: "#076a80", key: "#12d8ff", keyBlack: "#0a8aa6", glow: "20,210,255" },
};
const WRONG = "#ff6b5b";
const FREE = "#f2c14e";

function roundRect(ctx, x, y, w, h, r) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  if (!(w > 0 && h > 0)) { ctx.beginPath(); return; } // empty path: fill() draws nothing
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.particles = [];
    this.range = { low: 21, high: 108 };
    this.showLabels = true;
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
  }

  resize() {
    const r = this.canvas.getBoundingClientRect();
    this.dpr = window.devicePixelRatio || 1;
    this.W = Math.max(1, r.width);
    this.H = Math.max(1, r.height);
    this.canvas.width = Math.round(this.W * this.dpr);
    this.canvas.height = Math.round(this.H * this.dpr);
    this._relayout();
  }

  setRange(low, high) {
    this.range = { low, high };
    this._relayout();
  }

  _relayout() {
    this.layout = layoutKeys(this.range.low, this.range.high, this.W);
    this.keyH = Math.min(this.H * 0.26, this.layout.whiteW * 5.2);
    this.hitY = this.H - this.keyH;
  }

  /** x-range on screen for a MIDI note (for mouse hit-testing, etc.) */
  keyAt(x, y) {
    if (y < this.hitY) return null;
    const blackH = this.keyH * 0.62;
    let found = null;
    for (const [m, k] of this.layout.keys) {
      if (x < k.x || x > k.x + k.w) continue;
      if (k.black && y <= this.hitY + blackH) return m;
      if (!k.black) found = m;
    }
    return found;
  }

  /**
   * state: { notes, time, lookahead, maxLen, active: Map<midi,note>, pressed: Map<midi,src>,
   *          practice: Set<"L"|"R">, waiting, dt }
   */
  draw(s) {
    const { ctx, W, H, hitY, layout } = this;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = "#121212";
    ctx.fillRect(0, 0, W, H);

    // octave guides at every C and F
    ctx.strokeStyle = "rgba(255,255,255,0.07)";
    ctx.lineWidth = 1;
    for (const [m, k] of layout.keys) {
      const pc = m % 12;
      if (pc === 0 || pc === 5) {
        ctx.beginPath();
        ctx.moveTo(Math.round(k.x) + 0.5, 0);
        ctx.lineTo(Math.round(k.x) + 0.5, hitY);
        ctx.stroke();
      }
    }

    // ambient glow rising from the keyboard
    const amb = ctx.createLinearGradient(0, hitY - 160, 0, hitY);
    amb.addColorStop(0, "rgba(20,200,150,0)");
    amb.addColorStop(1, "rgba(20,200,150,0.10)");
    ctx.fillStyle = amb;
    ctx.fillRect(0, hitY - 160, W, 160);

    // falling notes
    const pps = hitY / s.lookahead; // pixels per second
    const t = s.time;
    const notes = s.notes;
    let i = lowerBound(notes, t - s.maxLen - 0.1);
    for (; i < notes.length; i++) {
      const n = notes[i];
      if (n.time > t + s.lookahead) break;
      if (n.end < t) continue;
      const k = layout.keys.get(n.midi);
      if (!k) continue;
      const yBot = Math.min(hitY, hitY - (n.time - t) * pps);
      const yTop = hitY - (n.end - t) * pps;
      if (yBot - yTop < 1) continue;
      const pad = k.black ? 1 : Math.max(2, k.w * 0.1);
      const c = COLORS[n.hand];
      const dim = s.practice.size && !s.practice.has(n.hand);
      ctx.globalAlpha = dim ? 0.45 : 1;
      ctx.fillStyle = k.black ? c.black : c.white;
      roundRect(ctx, k.x + pad, yTop, k.w - pad * 2, yBot - yTop, Math.min(6, k.w * 0.25));
      ctx.fill();
      if (n.shifted) { // folded into range by octaves: mark with a dashed edge
        ctx.setLineDash([4, 3]);
        ctx.strokeStyle = "rgba(255,255,255,0.55)";
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.globalAlpha = 1;
    }

    this._drawHitLine(s);
    this._drawParticles(s);
    this._drawKeyboard(s);
  }

  _drawHitLine(s) {
    const { ctx, W, hitY, layout } = this;
    ctx.save();
    ctx.shadowColor = "rgba(120,255,220,0.9)";
    ctx.shadowBlur = 10;
    ctx.fillStyle = "rgba(200,255,240,0.85)";
    ctx.fillRect(0, hitY - 1.5, W, 3);
    ctx.restore();

    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    for (const [m, n] of s.active) {
      const k = layout.keys.get(m);
      if (!k) continue;
      const cx = k.x + k.w / 2;
      const r = Math.min(70, Math.max(28, layout.whiteW * 1.6));
      const g = ctx.createRadialGradient(cx, hitY, 0, cx, hitY, r);
      g.addColorStop(0, "rgba(255,255,255,0.9)");
      g.addColorStop(0.25, `rgba(${COLORS[n.hand].glow},0.55)`);
      g.addColorStop(1, `rgba(${COLORS[n.hand].glow},0)`);
      ctx.fillStyle = g;
      ctx.fillRect(cx - r, hitY - r, r * 2, r * 2);
      if (!s.paused) this._spawn(cx, k.w, n.hand, s.dt);
    }
    ctx.restore();
  }

  _spawn(cx, w, hand, dt) {
    const count = Math.min(6, Math.round(90 * dt));
    for (let i = 0; i < count; i++) {
      this.particles.push({
        x: cx + (Math.random() - 0.5) * w,
        y: this.hitY - 2,
        vx: (Math.random() - 0.5) * 40,
        vy: -40 - Math.random() * 110,
        life: 0,
        max: 0.35 + Math.random() * 0.45,
        size: 0.8 + Math.random() * 1.8,
        rgb: COLORS[hand].glow,
      });
    }
    if (this.particles.length > 1500) this.particles.splice(0, this.particles.length - 1500);
  }

  _drawParticles(s) {
    const { ctx } = this;
    const dt = s.paused ? 0 : s.dt;
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    this.particles = this.particles.filter((p) => (p.life += dt) < p.max);
    for (const p of this.particles) {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy *= 0.98;
      const a = 1 - p.life / p.max;
      ctx.fillStyle = `rgba(${p.rgb},${a})`;
      ctx.fillRect(p.x, p.y, p.size, p.size);
    }
    ctx.restore();
  }

  _drawKeyboard(s) {
    const { ctx, hitY, keyH, layout } = this;
    const blackH = keyH * 0.62;
    const fill = (m, k) => {
      const exp = s.active.get(m);
      const src = s.pressed.get(m);
      if (exp) return k.black ? COLORS[exp.hand].keyBlack : COLORS[exp.hand].key;
      if (src) return s.hasSong && s.practiceActive && !s.soon?.has(m) ? WRONG : FREE;
      return null;
    };

    ctx.fillStyle = "#222";
    ctx.fillRect(0, hitY, this.W, keyH);

    // white keys
    for (const [m, k] of layout.keys) {
      if (k.black) continue;
      const f = fill(m, k);
      if (f) {
        ctx.fillStyle = f;
      } else {
        const g = ctx.createLinearGradient(0, hitY, 0, hitY + keyH);
        g.addColorStop(0, "#d9d9d9");
        g.addColorStop(0.12, "#f4f4f4");
        g.addColorStop(1, "#e8e8e8");
        ctx.fillStyle = g;
      }
      roundRect(ctx, k.x + 0.5, hitY + 2, k.w - 1, keyH - 2, 3);
      ctx.fill();
      // correct press on top of an expected note: white inner ring
      if (s.active.has(m) && s.pressed.has(m)) {
        ctx.strokeStyle = "rgba(255,255,255,0.95)";
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    }

    // black keys
    for (const [m, k] of layout.keys) {
      if (!k.black) continue;
      const f = fill(m, k);
      if (f) {
        ctx.fillStyle = f;
      } else {
        const g = ctx.createLinearGradient(0, hitY, 0, hitY + blackH);
        g.addColorStop(0, "#0b0b0b");
        g.addColorStop(0.85, "#2b2f36");
        g.addColorStop(1, "#40444c");
        ctx.fillStyle = g;
      }
      roundRect(ctx, k.x, hitY + 2, k.w, blackH, 2.5);
      ctx.fill();
      if (s.active.has(m) && s.pressed.has(m)) {
        ctx.strokeStyle = "rgba(255,255,255,0.95)";
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    }

    if (!this.showLabels) return;
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    const fs = Math.max(8, Math.min(15, layout.whiteW * 0.42));
    ctx.font = `600 ${fs}px system-ui, sans-serif`;
    for (const [m, k] of layout.keys) {
      if (k.black) continue;
      ctx.fillStyle = s.active.has(m) ? "#ffffff" : "#3c4655";
      ctx.fillText(pitchClass(m), k.x + k.w / 2, hitY + keyH - fs * 0.6);
    }
    const bfs = Math.max(6, Math.min(10, layout.whiteW * 0.26));
    if (layout.whiteW > 16) {
      ctx.font = `600 ${bfs}px system-ui, sans-serif`;
      for (const [m, k] of layout.keys) {
        if (!k.black) continue;
        ctx.fillStyle = "rgba(255,255,255,0.75)";
        ctx.fillText(pitchClass(m), k.x + k.w / 2, hitY + 2 + bfs * 1.6);
      }
    }
  }
}

/** First index whose note.time >= t (notes sorted by time). */
function lowerBound(notes, t) {
  let lo = 0, hi = notes.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (notes[mid].time < t) lo = mid + 1; else hi = mid;
  }
  return lo;
}
export { lowerBound, isBlack };
