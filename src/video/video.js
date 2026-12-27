// 動画の画面：読み込み → ナンバー探し → 確認・手直し → 書き出し → 保存・共有
import { $ } from "../dom.js";
import { inPoly } from "../geometry.js";
import { tr } from "../i18n.js";
import { saveSet } from "../ui/menu.js";
import { CAN_SHARE, download, shareFiles, stamp } from "../save.js";
import { state } from "../state.js";
import { IC } from "../ui/icons.js";
import { msg } from "../ui/toast.js";
import { open, paintMasks, render, scan, trackFrom } from "./media.js";
import { frameAt } from "./track.js";
const vv = $("#vv"), vo = $("#vo"), stage = $("#vstage"), seek = $("#vseek");
const EASE = 0.75; // seconds before and after a correction that move along with it
let V = null, // the open video
  run = 0, // changes when the work in progress is given up
  phase = "", // load, scan, edit, track, render, done
  tracks = [], hist = [], sel = null, hand = false, colors = false, drag = null, out = null, conv = null, lock = null, url = "", prog = 0, t0 = 0;
const ERR = {
  browser: "このブラウザは動画に対応していません。最新のChromeかSafariで開いてください",
  format: "この動画は開けませんでした",
  codec: "この端末では開けない形式の動画です",
  long: "動画は5分までです",
  encode: "この端末では動画を書き出せません",
};
const busy = () => ["load", "scan", "track", "render"].includes(phase);
const cur = () => V && V.times.length ? frameAt(V.times, vv.currentTime) : 0;
async function awake(on) {
  try {
    if (on && !lock) lock = await navigator.wakeLock.request("screen");
    else if (!on && lock) {
      const l = lock;
      lock = null;
      await l.release();
    }
  } catch (_) {
    lock = null;
  }
}
// the browser drops the wake lock when the page is hidden
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState == "visible" && busy() && V) {
    lock = null;
    awake(true);
  }
});
function setSrc(blob) {
  if (url) URL.revokeObjectURL(url);
  url = blob ? URL.createObjectURL(blob) : "";
  vv.pause();
  if (url) vv.src = url;
  else {
    vv.removeAttribute("src");
    vv.load();
  }
}
function fit() {
  if (!V) return;
  const wide = document.body.classList.contains("wide"), room = Math.max(180, innerHeight - (wide ? 350 : 372)), full = $("#vid").clientWidth;
  const w = Math.min(full, room * V.W / V.H), d = Math.min(2, devicePixelRatio || 1);
  stage.style.width = w + "px";
  stage.style.height = w * V.H / V.W + "px";
  vo.width = Math.round(w * d);
  vo.height = Math.round(w * V.H / V.W * d);
  const c = $("#vcov"), cw = c.clientWidth;
  c.width = Math.max(1, Math.round(cw * d));
  c.height = Math.round(6 * d);
  paint();
  cover();
}
addEventListener("resize", fit);
function paint(i = cur()) {
  if (!V) return;
  const g = vo.getContext("2d"), W = vo.width, H = vo.height, d = W / Math.max(1, vo.clientWidth);
  g.clearRect(0, 0, W, H);
  if (phase == "done" || phase == "scan" || phase == "load") return;
  paintMasks(g, tracks, i, W, H, state.dCl, (t) => t.id === sel ? 0.45 : 1);
  const t = tracks.find((e) => e.id === sel), q = t && t.q[i - t.f0];
  if (q) {
    g.strokeStyle = "#c9e86a";
    g.lineWidth = 2 * d;
    g.beginPath();
    q.forEach(([x, y], k) => k ? g.lineTo(x * W, y * H) : g.moveTo(x * W, y * H));
    g.closePath();
    g.stroke();
    for (const [x, y] of q) {
      g.beginPath();
      g.arc(x * W, y * H, 6 * d, 0, 7);
      g.fillStyle = "#c9e86a";
      g.fill();
      g.strokeStyle = "#0d1821";
      g.stroke();
    }
  }
  if (drag && drag.kind == "new") {
    g.setLineDash([6 * d, 4 * d]);
    g.strokeStyle = "#c9e86a";
    g.lineWidth = 2 * d;
    g.strokeRect(drag.a[0] * W, drag.a[1] * H, (drag.p[0] - drag.a[0]) * W, (drag.p[1] - drag.a[1]) * H);
    g.setLineDash([]);
  }
}
// bar above the slider: the parts of the video where something is hidden
function cover() {
  const c = $("#vcov"), g = c.getContext("2d"), n = V ? V.times.length : 0;
  g.clearRect(0, 0, c.width, c.height);
  if (!n || phase == "scan" || phase == "load") return;
  const col = getComputedStyle(document.documentElement).getPropertyValue("--ac");
  for (const t of tracks) {
    g.globalAlpha = sel == null || t.id === sel ? 1 : 0.35;
    g.fillStyle = col;
    g.fillRect(t.f0 / n * c.width, 0, Math.max(2, t.q.length / n * c.width), c.height);
  }
  g.globalAlpha = 1;
}
const clock = (s) => Math.floor(s / 60) + ":" + String(Math.floor(s % 60)).padStart(2, "0");
const ICP = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15l12.5-7.5z"/></svg>', ICS = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6.5 5h4v14h-4zM13.5 5h4v14h-4z"/></svg>';
function vui() {
  document.body.classList.toggle("vid", !!V || phase == "load");
  $("#vid").hidden = !(V || phase == "load");
  $("#vbar").hidden = $("#vid").hidden;
  if ($("#vid").hidden) return;
  const b = busy(), ed = phase == "edit", dn = phase == "done";
  $("#s1").className = "st dn";
  $("#s2").className = "st" + (dn ? " dn" : " on");
  $("#s3").className = "st" + (dn ? " on" : "");
  $("#vbusy").hidden = !b;
  if (b) {
    const wait = phase == "scan" && state.mstate == "loading", p = wait ? state.mprog : prog, el = (performance.now() - t0) / 1e3;
    const left = !wait && phase != "track" && p > 0.05 && el > 4 ? el / p * (1 - p) : 0;
    $("#vbusy span").textContent = (phase == "load" ? tr("動画を開いています…") : wait ? tr("検出の準備中… ") : phase == "scan" ? tr("ナンバーを探しています… ") : phase == "track" ? tr("動きを追いかけています…") : tr("動画を書き出しています… ")) + (phase == "load" || phase == "track" ? "" : Math.round(p * 100) + "%") + (left ? " " + tr("あと約{n}", { n: left > 90 ? tr("{n}分", { n: Math.round(left / 60) }) : tr("{n}秒", { n: Math.max(5, Math.ceil(left / 5) * 5) }) }) : "");
    $("#vbusy u").style.width = Math.round(p * 100) + "%";
  }
  $("#vplay").innerHTML = vv.paused ? ICP : ICS;
  $("#vplay").disabled = seek.disabled = b;
  $("#vtime").textContent = clock(vv.currentTime) + " / " + clock(vv.duration || 0);
  if (!seek.matches(":active")) seek.value = vv.duration ? vv.currentTime / vv.duration * 1e3 : 0;
  $("#vhint").className = b ? "run" : tracks.length || dn ? "ok" : "";
  $("#vhint span").textContent = b ? tr("終わるまで、この画面を開いたままにしてください") : dn ? tr("最後まで再生して、隠し漏れがないか確認してください") : hand ? tr("隠したい場所を指で囲んでください") : sel != null ? tr("角で形、内側で位置を直せます") : tracks.length ? tr("{n}か所 隠し済み。再生して確認してください", { n: tracks.length }) : tr("ナンバーは見つかりませんでした。「手動で隠す」で囲めます");
  $("#vtools").hidden = !ed && phase != "track";
  $("#vHand").className = "tl" + (hand ? " on" : "");
  $("#vCol").className = "tl" + (colors ? " on" : "");
  $("#vUndo").disabled = !hist.length;
  $("#vDel").disabled = sel == null;
  document.querySelectorAll("#vtools button").forEach((e) => {
    if (b) e.disabled = true;
    else if (e.id != "vUndo" && e.id != "vDel") e.disabled = false;
  });
  $("#vcols").hidden = !(ed && colors);
  document.querySelectorAll("#vcols [data-c]").forEach((e) => e.classList.toggle("on", e.dataset.c == state.dCl));
  $("#vStop").hidden = !["scan", "render"].includes(phase);
  $("#vBack").hidden = !(ed || dn);
  $("#vBack").textContent = tr(dn ? "手直しに戻る" : "閉じる");
  $("#vGo").hidden = !ed;
  $("#vSave").hidden = !dn;
  $("#vShare").hidden = !dn || !CAN_SHARE;
  $("#vGo").innerHTML = tr("動画を書き出す") + IC.next;
  $("#vSave").innerHTML = IC.save + tr("保存");
  $("#vShare").innerHTML = IC.share + tr("共有");
}
function setPhase(p) {
  phase = p;
  prog = 0;
  t0 = performance.now();
  awake(busy());
  vui();
  paint();
  cover();
}
function close() {
  run++;
  if (conv) conv.cancel().catch(() => {
  });
  conv = null;
  setSrc(null);
  if (V) V.input.dispose?.();
  V = out = sel = drag = null;
  tracks = [];
  hist = [];
  hand = colors = false;
  phase = "";
  awake(false);
  vui();
  // give the top bar back to the photos
  document.dispatchEvent(new Event("nk:sel"));
}
async function openVideo(file) {
  if (V || phase) return msg(tr("動画は1本ずつ開いてください"));
  const me = ++run;
  setPhase("load");
  try {
    const v = await open(file);
    if (me != run) return;
    V = v;
    V.saved = true;
    setSrc(file);
    fit();
    setPhase("scan");
    // the detection model may still be on its way; without it the video can be covered by hand
    while (state.mstate == "loading") {
      await new Promise((r) => setTimeout(r, 200));
      if (me != run) return;
      vui();
    }
    t0 = performance.now();
    const r = await scan(V, (p) => {
      prog = p;
      vui();
    }, () => me != run);
    if (!r || me != run) return;
    tracks = r;
    V.saved = false;
    vv.currentTime = 0;
    setPhase("edit");
    if (!state.sess) msg(tr("自動検出が使えません"));
  } catch (e) {
    if (me != run) return;
    close();
    msg(tr(ERR[e.code] || ERR.format));
  }
}
const push = () => {
  hist.push(tracks.slice());
  if (hist.length > 30) hist.shift();
};
const changed = () => {
  V.saved = false;
  vui();
  paint();
  cover();
};
const at = (e) => {
  const r = vo.getBoundingClientRect();
  return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))];
};
vo.addEventListener("pointerdown", (e) => {
  if (phase != "edit" || e.button || drag) return;
  e.preventDefault();
  const p = at(e), i = cur(), r = vo.getBoundingClientRect();
  vv.pause();
  try {
    vo.setPointerCapture(e.pointerId);
  } catch (_) {
  }
  if (hand) {
    drag = { kind: "new", id: e.pointerId, a: p, p, i };
    return;
  }
  const t = tracks.find((k) => k.id === sel), q = t && t.q[i - t.f0];
  if (q) {
    let c = -1, bd = 24;
    q.forEach(([x, y], k) => {
      const d = Math.hypot((x - p[0]) * r.width, (y - p[1]) * r.height);
      if (d < bd) {
        bd = d;
        c = k;
      }
    });
    if (c >= 0 || inPoly(q, p)) {
      drag = { kind: "fix", id: e.pointerId, a: p, p, i, t, c, moved: false };
      return;
    }
  }
  // the smallest one under the finger; a little room around it for small plates
  const m = [14 / r.width, 14 / r.height], hit = tracks.filter((k) => {
    const Q = k.q[i - k.f0];
    if (!Q) return false;
    const xs = Q.map((v) => v[0]), ys = Q.map((v) => v[1]);
    return p[0] > Math.min(...xs) - m[0] && p[0] < Math.max(...xs) + m[0] && p[1] > Math.min(...ys) - m[1] && p[1] < Math.max(...ys) + m[1];
  });
  sel = hit.length ? hit[hit.length - 1].id : null;
  vui();
  paint();
  cover();
});
vo.addEventListener("pointermove", (e) => {
  if (!drag || drag.id != e.pointerId) return;
  drag.p = at(e);
  if (drag.kind == "fix") {
    const dx = drag.p[0] - drag.a[0], dy = drag.p[1] - drag.a[1], r = vo.getBoundingClientRect();
    if (!drag.moved && Math.hypot(dx * r.width, dy * r.height) < 3) return;
    if (!drag.moved) push();
    drag.moved = true;
    const o = drag.t, T = V.times, n = { ...o, q: o.q.map((q, k) => {
      const f = 1 - Math.abs(T[o.f0 + k] - T[drag.i]) / EASE;
      return f <= 0 ? q : q.map(([x, y], c) => drag.c < 0 || c == drag.c ? [x + dx * f, y + dy * f] : [x, y]);
    }) };
    tracks = tracks.map((t) => t.id === o.id ? n : t);
  }
  paint(drag.i);
});
const up = async (e) => {
  if (!drag || drag.id != e.pointerId) return;
  const d = drag, r = vo.getBoundingClientRect();
  drag = null;
  if (d.kind == "fix") {
    if (d.moved) changed();
    return;
  }
  const x = Math.min(d.a[0], d.p[0]), y = Math.min(d.a[1], d.p[1]), w = Math.abs(d.a[0] - d.p[0]), h = Math.abs(d.a[1] - d.p[1]);
  if (e.type == "pointercancel" || w * r.width < 8 || h * r.height < 6) return paint();
  const me = run;
  hand = false;
  setPhase("track");
  let t = null;
  try {
    t = await trackFrom(V, d.i, [[x, y], [x + w, y], [x + w, y + h], [x, y + h]], () => me != run);
  } catch (_) {
  }
  if (me != run) return;
  setPhase("edit");
  if (!t) return msg(tr("追いかけられませんでした"));
  push();
  tracks = [...tracks, t];
  sel = t.id;
  changed();
  const T = V.times;
  msg(tr("{a}〜{b}秒を隠しました", { a: T[t.f0].toFixed(1), b: T[t.f0 + t.q.length - 1].toFixed(1) }));
};
vo.addEventListener("pointerup", up);
vo.addEventListener("pointercancel", up);
// the masks follow the frame that is really on the screen
const loop = (_, m) => {
  if (V && !vv.paused) paint(V.times.length ? frameAt(V.times, m.mediaTime) : 0);
  vv.requestVideoFrameCallback(loop);
};
if (vv.requestVideoFrameCallback) vv.requestVideoFrameCallback(loop);
else vv.addEventListener("timeupdate", () => paint());
["play", "pause", "timeupdate", "seeked", "loadedmetadata", "ended"].forEach((k) => vv.addEventListener(k, () => {
  if (!V) return;
  vui();
  if (vv.paused && !drag) paint();
}));
vv.addEventListener("play", () => {
  sel = null;
  cover();
});
$("#vplay").onclick = () => vv.paused ? vv.play().catch(() => {
}) : vv.pause();
seek.oninput = () => {
  vv.pause();
  if (vv.duration) vv.currentTime = seek.value / 1e3 * vv.duration;
};
$("#vHand").onclick = () => {
  vv.pause();
  hand = !hand;
  colors = false;
  sel = null;
  vui();
  paint();
};
$("#vCol").onclick = () => {
  colors = !colors;
  hand = false;
  vui();
};
$("#vUndo").onclick = () => {
  if (!hist.length) return;
  tracks = hist.pop();
  if (!tracks.some((t) => t.id === sel)) sel = null;
  changed();
};
$("#vDel").onclick = () => {
  if (sel == null) return;
  push();
  tracks = tracks.filter((t) => t.id !== sel);
  sel = null;
  changed();
  msg(tr("削除しました"));
};
for (const b of document.querySelectorAll("#cseg [data-c]")) {
  const n = b.cloneNode(true);
  n.classList.remove("on");
  n.onclick = () => {
    state.dCl = n.dataset.c;
    saveSet();
    changed();
  };
  $("#vcols>div").appendChild(n);
}
$("#vStop").onclick = () => {
  if (phase == "scan") return close();
  if (conv) conv.cancel().catch(() => {
  });
};
$("#vBack").onclick = () => {
  if (phase == "done") {
    setSrc(V.file);
    out = null;
    return setPhase("edit");
  }
  const keep = !V.saved && tracks.length;
  if (keep && !confirm(tr("保存していない動画です。閉じますか？"))) return;
  close();
};
$("#vGo").onclick = async () => {
  const me = run;
  sel = null;
  hand = colors = false;
  vv.pause();
  setPhase("render");
  try {
    const r = await render(V, tracks, state.dCl, (p) => {
      prog = p;
      vui();
    }, (c) => {
      conv = c;
      if (me != run) c.cancel().catch(() => {
      });
    });
    if (me != run) return;
    conv = null;
    out = { ...r, name: stamp() + ".mp4" };
    setSrc(r.blob);
    setPhase("done");
    if (r.mute) msg(tr("この動画の音は書き出せませんでした"));
    else if (r.small) msg(tr("端末に合わせて{w}×{h}に縮小しました", { w: r.W, h: r.H }));
  } catch (e) {
    conv = null;
    if (me != run) return;
    setPhase("edit");
    msg(tr(e.name == "ConversionCanceledError" ? "書き出しを中止しました" : ERR[e.code] || "動画を書き出せませんでした"));
  }
};
$("#vSave").onclick = async () => {
  const r = out;
  try {
    if (state.dl) await state.dl.save({ filename: r.name, data: r.blob });
    else await download(r);
    if (V) V.saved = true;
    msg(tr("動画を保存しました"));
  } catch (e) {
    if (!(e && e.code == "declined")) msg(tr("保存できませんでした"));
  }
};
$("#vShare").onclick = async () => {
  if (await shareFiles([new File([out.blob], out.name, { type: "video/mp4" })], []) && V) V.saved = true;
};
addEventListener("beforeunload", (e) => {
  if (V && !V.saved && (tracks.length || busy())) {
    e.preventDefault();
    e.returnValue = "";
  }
});
// language change in the "…" menu
$("#lseg").addEventListener("click", () => setTimeout(vui));
export {
  openVideo
};
