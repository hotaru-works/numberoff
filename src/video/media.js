// 動画ファイルの読み込み・ナンバー探し・書き出し（すべて端末の中）
import { ALL_FORMATS, BlobSource, BufferTarget, Conversion, Input, Mp4OutputFormat, Output, VideoSampleSink, canEncodeAudio, getFirstEncodableVideoCodec } from "mediabunny";
import { findPlates } from "../detect/plates.js";
import { bbq, qpath } from "../geometry.js";
import { state } from "../state.js";
import { Tracker, finish, followAll, frameAt } from "./track.js";
const GRAY = 720; // long side of the small gray frames used for following plates
const LOOK = 2560; // long side of the frames that are searched for plates
const MAXSEC = 300;
const canvas = (w, h, opt) => {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return { c, g: c.getContext("2d", opt) };
};
class VideoError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}
async function open(file) {
  if (!("VideoDecoder" in window && "VideoEncoder" in window)) throw new VideoError("browser");
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  let track;
  try {
    track = await input.getPrimaryVideoTrack();
  } catch (_) {
    throw new VideoError("format");
  }
  if (!track) throw new VideoError("format");
  if (!await track.canDecode()) throw new VideoError("codec");
  const dur = await track.computeDuration();
  if (dur > MAXSEC) throw new VideoError("long");
  const st = await track.computePacketStats(300), W = await track.getDisplayWidth(), H = await track.getDisplayHeight();
  const k = Math.min(1, GRAY / Math.max(W, H)), l = Math.min(1, LOOK / Math.max(W, H));
  return { file, input, track, dur, W, H, fps: st.averagePacketRate, rate: st.averageBitrate, codec: await track.getCodec(), times: [], gray: canvas(Math.max(2, Math.round(W * k)), Math.max(2, Math.round(H * k)), { willReadFrequently: true }), look: canvas(Math.max(2, Math.round(W * l)), Math.max(2, Math.round(H * l))) };
}
function toGray(v, s) {
  const { c, g } = v.gray;
  s.draw(g, 0, 0, c.width, c.height);
  const d = g.getImageData(0, 0, c.width, c.height).data, o = new Uint8Array(c.width * c.height);
  for (let i = 0, p = 0; i < o.length; i++, p += 4) o[i] = d[p] * 77 + d[p + 1] * 150 + d[p + 2] * 29 >> 8;
  return { w: c.width, h: c.height, d: o };
}
// the bright part of the plate, like the automatic color of the photo editor
const patch = canvas(32, 16, { willReadFrequently: true });
function plateColor(c, b) {
  const x = Math.max(0, b.x), y = Math.max(0, b.y), w = Math.min(c.width, b.x + b.w) - x, h = Math.min(c.height, b.y + b.h) - y;
  if (w < 1 || h < 1) return [235, 235, 232];
  patch.g.drawImage(c, x, y, w, h, 0, 0, 32, 16);
  const d = patch.g.getImageData(0, 0, 32, 16).data, P = [];
  for (let i = 0; i < d.length; i += 4) P.push([d[i], d[i + 1], d[i + 2]]);
  const L = (p) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];
  P.sort((a, e) => L(e) - L(a));
  const top = P.slice(0, 128), m = [0, 1, 2].map((k) => top.reduce((s, p) => s + p[k], 0) / top.length), l = L(m) || 1;
  // white-based, only a slight tint (yellow and green plates become white as well)
  return m.map((e) => Math.min(255, l * Math.min(1.08, Math.max(0.92, e / l))));
}
let uid = 0;
const LONELY = 0.6;
// looks through the whole video. on(progress 0-1), stop(): true to give up. Returns the plates, or null when stopped
async function scan(v, on, stop) {
  const tk = new Tracker(), sink = new VideoSampleSink(v.track), first = await v.track.getFirstTimestamp(), k = v.look.c.width / v.gray.c.width;
  let seg = [], next = -Infinity, step = 0.2, spent = 0, n = 0;
  v.times = [];
  for await (const s of sink.samples()) {
    try {
      if (stop()) return null;
      const t = s.timestamp, f = { i: v.times.length, t, g: toGray(v, s) };
      v.times.push(t);
      seg.push(f);
      if (state.sess && t >= next) {
        s.draw(v.look.g, 0, 0, v.look.c.width, v.look.c.height);
        const t0 = performance.now();
        const found = await findPlates(v.look.c, { fast: true, maxCars: 5 });
        spent += performance.now() - t0;
        // a slow phone searches a little less often; the frames in between are followed anyway
        if (++n >= 4) step = spent / n > 1500 ? 0.4 : spent / n > 800 ? 0.3 : 0.2;
        next = t + step - 1e-3;
        tk.add(seg, found.map((d) => ({ s: d.s, c: plateColor(v.look.c, bbq(d.q)), q: d.q.map(([x, y]) => [x / k, y / k]) })));
        seg = [f];
      } else if (!state.sess) seg = [];
      on(Math.min(1, (t - first) / Math.max(0.1, v.dur - first)));
    } finally {
      s.close();
    }
    if (v.times.length % 4 == 0) await new Promise((r) => setTimeout(r, 0));
  }
  if (!v.times.length) throw new VideoError("codec");
  if (seg.length > 1) tk.add(seg, null);
  return tk.end().filter((t) => t.hits > 1 || t.s >= LONELY).map((t) => ({ id: ++uid, ...finish(t, v.times.length, v.gray.c.width, v.gray.c.height) }));
}
// a place drawn by hand in frame i, followed in both directions. q: corners in 0-1
async function trackFrom(v, i, q, stop) {
  const { width: gw, height: gh } = v.gray.c, Q = q.map(([x, y]) => [x * gw, y * gh]), b0 = bbq(Q), sink = new VideoSampleSink(v.track), T = v.times;
  let c = null;
  // frames a..b (inclusive) as small gray pictures
  const grab = async (a, b) => {
    const o = [];
    for await (const s of sink.samples(T[a], b + 1 < T.length ? T[b + 1] : Infinity)) {
      try {
        const n = frameAt(T, s.timestamp);
        if (n < a || n > b) continue;
        if (n == i && !c) {
          s.draw(v.look.g, 0, 0, v.look.c.width, v.look.c.height);
          c = plateColor(v.look.c, bbq(q.map(([x, y]) => [x * v.look.c.width, y * v.look.c.height])));
        }
        o.push({ i: n, t: s.timestamp, g: toGray(v, s) });
      } finally {
        s.close();
      }
    }
    return o;
  };
  const N = 45, fw = [], bw = [];
  for (let a = i, b = b0, m = [0, 0]; a < T.length - 1 && !stop(); a += N) {
    const F = await grab(a, Math.min(T.length - 1, a + N)), r = followAll(F, 0, 1, b, m, 0.5);
    fw.push(...r.out);
    if (r.out.length < F.length - 1 || !r.out.length) break;
    b = r.out[r.out.length - 1];
    m = r.v;
  }
  for (let a = i, b = b0, m = [0, 0]; a > 0 && !stop(); a -= N) {
    const F = await grab(Math.max(0, a - N), a), r = followAll(F, F.length - 1, -1, b, m, 0.5);
    bw.push(...r.out);
    if (r.out.length < F.length - 1 || !r.out.length) break;
    b = r.out[r.out.length - 1];
    m = r.v;
  }
  if (!c) await grab(i, i);
  const rel = Q.map(([x, y]) => [(x - b0.x) / b0.w, (y - b0.y) / b0.h]);
  return { id: ++uid, manual: true, ...finish({ f0: i - bw.length, b: [...bw.reverse(), b0, ...fw], keys: [{ i, o: rel, c }] }, T.length, gw, gh, 1.04, 0) };
}
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
// paints every plate of frame i. color: "auto" or #rrggbb
function paintMasks(g, tracks, i, W, H, color, alpha = () => 1) {
  for (const t of tracks) {
    const q = t.q[i - t.f0];
    if (!q) continue;
    const c = color == "auto" ? t.c[i - t.f0] : hex(color);
    g.globalAlpha = alpha(t);
    g.fillStyle = g.strokeStyle = `rgb(${c.map(Math.round).join(",")})`;
    g.lineWidth = Math.max(1.5, W / 900);
    g.lineJoin = "round";
    qpath(g, q.map(([x, y]) => [x * W, y * H]));
    g.fill();
    g.stroke();
  }
  g.globalAlpha = 1;
}
const CODECS = ["avc", "hevc", "vp9", "av1"];
const even = (n) => Math.max(2, Math.round(n / 2) * 2);
// writes the MP4. onStart gets the running conversion (to cancel it)
async function render(v, tracks, color, on, onStart) {
  const long = Math.max(v.W, v.H), want = state.qual == "lo" ? 1280 : long;
  let codec = null, W = 0, H = 0, bitrate = 0;
  // smaller sizes are for devices that cannot write the original one
  for (const m of [want, 1920, 1280, 854]) {
    if (m > want) continue;
    const k = Math.min(1, m / long);
    W = even(v.W * k);
    H = even(v.H * k);
    // newer formats need fewer bits for the same picture, so writing H.264 from them needs more
    const px = W * H * Math.min(60, v.fps || 30), src = v.rate * (["hevc", "av1", "vp9"].includes(v.codec) ? 1.6 : 1.1) * k ** 1.5;
    bitrate = Math.min(6e7, Math.max(px * 0.08, Math.min(px * 0.3, src))) * (state.qual == "hi" ? 1.4 : 1);
    // the finished file is kept in memory until it is saved
    bitrate = Math.round(Math.min(bitrate, 5e8 * 8 / Math.max(1, v.dur)));
    codec = await getFirstEncodableVideoCodec(CODECS, { width: W, height: H, bitrate });
    if (codec) break;
  }
  if (!codec) throw new VideoError("encode");
  // AAC plays everywhere; sound that is already AAC is copied as it is
  const au = await v.input.getPrimaryAudioTrack(), aac = au && await au.getCodec() != "aac" && await canEncodeAudio("aac").catch(() => false);
  const { c, g } = canvas(W, H, { alpha: false }), target = new BufferTarget(), output = new Output({ format: new Mp4OutputFormat({ fastStart: "in-memory" }), target });
  const conv = await Conversion.init({
    input: v.input,
    output,
    // only the picture and the sound: other tracks could show the plate
    tracks: "primary",
    trim: { start: 0 },
    // no title, cover picture or place where the video was taken
    tags: {},
    showWarnings: false,
    audio: aac ? { codec: "aac" } : {},
    video: {
      codec,
      bitrate,
      forceTranscode: true,
      allowTransformationMetadata: false,
      processedWidth: W,
      processedHeight: H,
      process: (s) => {
        s.draw(g, 0, 0, W, H);
        paintMasks(g, tracks, frameAt(v.times, s.timestamp), W, H, color);
        return c;
      },
    },
  });
  if (!conv.isValid || !conv.utilizedTracks.some((t) => t.type == "video")) throw new VideoError("encode");
  const mute = conv.discardedTracks.some((d) => d.track.type == "audio" && d.reason != "discarded_by_user");
  conv.onProgress = on;
  onStart(conv);
  await conv.execute();
  c.width = c.height = 0;
  return { blob: new Blob([target.buffer], { type: "video/mp4" }), W, H, codec, small: want == long && Math.max(W, H) < long - 2, mute };
}
export {
  MAXSEC,
  open,
  paintMasks,
  render,
  scan,
  trackFrom
};
