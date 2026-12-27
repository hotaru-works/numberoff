// 動画のナンバーを追いかける計算（画面にも動画の読み込みにも依存しない）
// Coordinates here are pixels of the small gray frame: { w, h, d } with one byte per pixel.
import { bbq, iou, med } from "../geometry.js";
const GX = 26, GY = 16; // sampling grid of a template
const LOST = 0.55; // below this similarity the plate is no longer followed
const KEEP = 1; // seconds a plate is followed (or bridged) without being detected again
const EPS = 1e-6;
const boxAt = (b, x, y) => ({ x, y, w: b.w, h: b.h });
const center = (b) => [b.x + b.w / 2, b.y + b.h / 2];
const lerpBox = (a, b, k) => ({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, w: a.w + (b.w - a.w) * k, h: a.h + (b.h - a.h) * k });
// the plate with some of the car around it, so that small plates still have something to hold on to
function sample(g, b, out) {
  const ex = b.w * 0.25, ey = b.h * 0.5, x0 = b.x - ex, y0 = b.y - ey, sx = (b.w + 2 * ex) / GX, sy = (b.h + 2 * ey) / GY;
  let k = 0, m = 0;
  for (let j = 0; j < GY; j++) {
    const y = Math.min(g.h - 1.001, Math.max(0, y0 + (j + 0.5) * sy - 0.5)), yi = y | 0, fy = y - yi;
    for (let i = 0; i < GX; i++) {
      const x = Math.min(g.w - 1.001, Math.max(0, x0 + (i + 0.5) * sx - 0.5)), xi = x | 0, fx = x - xi, p = yi * g.w + xi;
      const v = (g.d[p] * (1 - fx) + g.d[p + 1] * fx) * (1 - fy) + (g.d[p + g.w] * (1 - fx) + g.d[p + g.w + 1] * fx) * fy;
      out[k++] = v;
      m += v;
    }
  }
  m /= k;
  let n = 0;
  for (let i = 0; i < k; i++) {
    out[i] -= m;
    n += out[i] * out[i];
  }
  return Math.sqrt(n);
}
const TA = new Float32Array(GX * GY), TB = new Float32Array(GX * GY);
function similar(na, g, b) {
  const nb = sample(g, b, TB);
  if (na < 20 || nb < 20) return 0;
  let s = 0;
  for (let i = 0; i < TA.length; i++) s += TA[i] * TB[i];
  return s / (na * nb);
}
// where the box of frame a went in frame b; v: movement expected from the frames before
function follow(a, b, box, v = [0, 0]) {
  const na = sample(a, box, TA);
  let best = { s: -1, x: box.x, y: box.y };
  const seen = new Map(), at = (x, y) => {
    const k = x.toFixed(2) + "," + y.toFixed(2);
    let s = seen.get(k);
    if (s == null) seen.set(k, s = similar(na, b, boxAt(box, x, y)));
    if (s > best.s) best = { s, x, y };
    return s;
  };
  const R = Math.max(6, Math.min(40, box.w * 0.7)), st = Math.max(1, Math.min(3, box.h / 8));
  const around = (cx, cy, r, step) => {
    for (let dy = -r; dy <= r + EPS; dy += step) for (let dx = -r; dx <= r + EPS; dx += step) at(cx + dx, cy + dy);
  };
  around(box.x + v[0], box.y + v[1], Math.min(R, st * 3), st);
  if (best.s < 0.8) around(box.x + v[0], box.y + v[1], R, st);
  if (best.s < 0.7 && Math.hypot(v[0], v[1]) > R / 2) around(box.x, box.y, R, st);
  for (let q = st / 2; q > 0.2; q /= 2) around(best.x, best.y, q, q);
  // size: the car comes closer or drives away
  let size = 1, ss = best.s;
  const [cx, cy] = center(boxAt(box, best.x, best.y));
  for (const k of [0.97, 1.03]) {
    const s = similar(na, b, { x: cx - box.w * k / 2, y: cy - box.h * k / 2, w: box.w * k, h: box.h * k });
    if (s > ss + 0.004) {
      ss = s;
      size = k;
    }
  }
  return { box: { x: cx - box.w * size / 2, y: cy - box.h * size / 2, w: box.w * size, h: box.h * size }, s: ss };
}
const outside = (b, g) => {
  const [x, y] = center(b);
  return x < 0 || y < 0 || x > g.w || y > g.h;
};
// follows a box through frames[from], frames[from + dir], ... until it is lost; returns the boxes after the first frame
function followAll(frames, from, dir, box, v = [0, 0], limit = LOST) {
  const out = [];
  let b = box;
  for (let i = from + dir; i >= 0 && i < frames.length; i += dir) {
    const r = follow(frames[i - dir].g, frames[i].g, b, v);
    if (r.s < limit || outside(r.box, frames[i].g)) break;
    const [x0, y0] = center(b), [x1, y1] = center(r.box);
    v = [x1 - x0, y1 - y0];
    b = r.box;
    out.push(b);
  }
  return { out, v };
}
const relShape = (q) => {
  const b = bbq(q);
  return q.map(([x, y]) => [(x - b.x) / Math.max(EPS, b.w), (y - b.y) / Math.max(EPS, b.h)]);
};
// keeps the plates of a whole video; frames arrive in groups that start and end with a frame that was searched
class Tracker {
  constructor() {
    this.live = [];
    this.done = [];
    this.old = []; // frames of about the last second, to look back from a new plate
  }
  // frames: [{ i, t, g }], the first one is the last frame of the group before.
  // dets: plates in the last frame, [{ q, s, c }]; null when the last frame was not searched
  add(frames, dets) {
    const last = frames[frames.length - 1], n = frames.length - 1, D = (dets || []).map((d) => ({ ...d, b: bbq(d.q) })), used = new Set();
    const L = this.live.map((t) => {
      const b = t.b[t.b.length - 1], lost = t.lost != null;
      const r = lost ? { out: [], v: t.v } : followAll(frames, 0, 1, b, t.v);
      const steps = last.i - (t.f0 + t.b.length - 1), full = !lost && r.out.length == n;
      const p = full ? r.out[n - 1] || b : { ...b, x: b.x + r.v[0] * steps, y: b.y + r.v[1] * steps };
      return { t, b, r, full, p };
    });
    // which detection belongs to which plate: near the expected place first, then further away
    const pairs = [];
    L.forEach((l, li) => D.forEach((d, di) => {
      const [x, y] = center(l.p), [X, Y] = center(d.b), far = Math.hypot(x - X, y - Y) / Math.max(l.p.w, d.b.w), rs = d.b.w / l.b.w;
      if (iou(l.p, d.b) > 0.1 || far < 0.7) pairs.push([far, li, di]);
      else if (!l.full && far < 3 && rs > 0.6 && rs < 1.6) pairs.push([far + 10, li, di]);
    }));
    pairs.sort((a, b) => a[0] - b[0]);
    const mate = new Map();
    for (const [, li, di] of pairs) if (!mate.has(li) && !used.has(di)) {
      mate.set(li, di);
      used.add(di);
    }
    L.forEach((l, li) => {
      const { t, r } = l;
      if (mate.has(li)) {
        const d = D[mate.get(li)], end = l.full && n ? r.out[n - 1] : null, from = t.f0 + t.b.length - 1, gap = last.i - from;
        for (let k = 1; k <= gap; k++) {
          // followed all the way: spread the small difference; otherwise go straight to the detected place
          if (end) {
            const o = r.out[k - 1], f = k / gap;
            t.b.push({ x: o.x + (d.b.x - end.x) * f, y: o.y + (d.b.y - end.y) * f, w: o.w + (d.b.w - end.w) * f, h: o.h + (d.b.h - end.h) * f });
          } else t.b.push(lerpBox(l.b, d.b, k / gap));
        }
        t.v = end ? r.v : gap ? [(d.b.x - l.b.x) / gap, (d.b.y - l.b.y) / gap] : t.v;
        t.lost = null;
        t.seen = last.t;
        t.hits++;
        t.s = Math.max(t.s, d.s);
        t.keys.push({ i: last.i, o: relShape(d.q), c: d.c });
        return;
      }
      t.b.push(...r.out);
      t.v = r.v;
      if (!l.full && t.lost == null) t.lost = frames[r.out.length].t;
    });
    // plates that were not there before: look back to where they first came into view
    const all = [...this.old, ...frames.filter((f) => !this.old.some((o) => o.i == f.i))];
    D.forEach((d, di) => {
      if (used.has(di)) return;
      const back = all.length > 1 ? followAll(all, all.length - 1, -1, d.b).out : [], taken = (i, b) => [...this.live, ...this.done].some((t) => t.b[i - t.f0] && iou(t.b[i - t.f0], b) > 0.3);
      const pre = [];
      for (let k = 0; k < back.length && !taken(last.i - 1 - k, back[k]); k++) pre.unshift(back[k]);
      const p = pre[pre.length - 1];
      this.live.push({ f0: last.i - pre.length, b: [...pre, d.b], v: p ? [d.b.x - p.x, d.b.y - p.y] : [0, 0], lost: null, seen: last.t, hits: 1, s: d.s, keys: [{ i: last.i, o: relShape(d.q), c: d.c }] });
    });
    const keep = [];
    for (const t of this.live) (last.t - t.seen > KEEP ? this.done : keep).push(t);
    this.live = keep;
    this.old = all.filter((f) => last.t - f.t <= KEEP);
  }
  end() {
    this.done.push(...this.live);
    this.live = [];
    return this.done;
  }
}
const near = (keys, i) => {
  let b = 0;
  while (b < keys.length && keys[b].i < i) b++;
  if (!b) return [keys[0], keys[0], 0];
  if (b == keys.length) return [keys[b - 1], keys[b - 1], 0];
  return [keys[b - 1], keys[b], (i - keys[b - 1].i) / (keys[b].i - keys[b - 1].i)];
};
// the four corners and the color for every frame, in 0-1 of the picture.
// n: number of frames in the video. W, H: size of the small gray frame. grow: safety margin around the plate
function finish(t, n, W, H, grow = 1.1, hold = 3) {
  // steady shape: the corners measured in single frames jump a little
  const keys = t.keys.map((k, i) => {
    const a = t.keys.slice(Math.max(0, i - 2), i + 3);
    return { i: k.i, o: k.o.map((_, p) => [0, 1].map((x) => med(a.map((e) => e.o[p][x])))), c: k.c && [0, 1, 2].map((x) => a.reduce((s, e) => s + (e.c || k.c)[x], 0) / a.length) };
  });
  const B = t.b.map((b, i) => {
    const r = Math.min(4, i, t.b.length - 1 - i);
    let w = 0, h = 0;
    for (let k = i - r; k <= i + r; k++) {
      w += t.b[k].w;
      h += t.b[k].h;
    }
    w /= 2 * r + 1;
    h /= 2 * r + 1;
    // never smaller than what was measured in this frame
    w = Math.max(w, b.w);
    h = Math.max(h, b.h);
    return { x: b.x + (b.w - w) / 2, y: b.y + (b.h - h) / 2, w, h };
  });
  let f0 = t.f0;
  // a few extra frames at both ends: a plate is often readable just before it is found
  for (let k = 0; k < hold && f0 > 0; k++) {
    const a = B[0], b = B[1] || a;
    B.unshift({ ...a, x: 2 * a.x - b.x, y: 2 * a.y - b.y });
    f0--;
  }
  for (let k = 0; k < hold && f0 + B.length < n; k++) {
    const a = B[B.length - 1], b = B[B.length - 2] || a;
    B.push({ ...a, x: 2 * a.x - b.x, y: 2 * a.y - b.y });
  }
  const q = [], c = [];
  B.forEach((b, k) => {
    const [A, Z, f] = near(keys, f0 + k), cx = b.x + b.w / 2, cy = b.y + b.h / 2;
    q.push(A.o.map(([u, v], p) => {
      const x = b.x + b.w * (u + (Z.o[p][0] - u) * f), y = b.y + b.h * (v + (Z.o[p][1] - v) * f);
      return [(cx + (x - cx) * grow) / W, (cy + (y - cy) * grow) / H];
    }));
    c.push(A.c ? A.c.map((v, p) => v + (Z.c[p] - v) * f) : [235, 235, 232]);
  });
  return { f0, q, c };
}
// index of the frame shown at a time (times are sorted)
function frameAt(times, t) {
  let a = 0, b = times.length - 1;
  while (a < b) {
    const m = a + b + 1 >> 1;
    if (times[m] <= t + 1e-3) a = m;
    else b = m - 1;
  }
  return a;
}
export {
  Tracker,
  finish,
  followAll,
  frameAt
};
