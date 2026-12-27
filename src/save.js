// 保存・共有
import { MAXPX, QL } from "./config.js";
import { $ } from "./dom.js";
import { ensureBmp, trimBmps } from "./files.js";
import { tr } from "./i18n.js";
import { crop, paint } from "./render/paint.js";
import { state } from "./state.js";
import { msg } from "./ui/toast.js";
import { ui } from "./ui/ui.js";
const CAN_SHARE = (() => {
  try {
    return !!(navigator.canShare && navigator.canShare({ files: [new File(["x"], "a.jpg", { type: "image/jpeg" })] }));
  } catch (_) {
    return false;
  }
})();
// i, n: which photo of how many (for the file name)
async function render(it, i, n) {
  await ensureBmp(it);
  it.busy = true;
  try {
    return await render0(it, i, n);
  } finally {
    it.busy = false;
    trimBmps();
  }
}
async function render0(it, i, n) {
  const L = QL[state.qual], lim = L.max ? Math.min(1, L.max / Math.max(it.bmp.width, it.bmp.height)) : 1;
  const s = Math.min(lim, Math.sqrt(MAXPX / (it.bmp.width * it.bmp.height)), 1), c = document.createElement("canvas");
  paint(it, c, s, -1, false);
  const [x, y, w, h] = crop(c.width, c.height, it), o = document.createElement("canvas");
  o.width = w;
  o.height = h;
  const g = o.getContext("2d");
  // JPEG has no transparency: without this the see-through parts of a PNG turn black
  if (state.fmt == "image/jpeg") {
    g.fillStyle = "#fff";
    g.fillRect(0, 0, w, h);
  }
  g.drawImage(c, x, y, w, h, 0, 0, w, h);
  c.width = c.height = 0;
  const blob = await new Promise((r) => o.toBlob(r, state.fmt, L.q));
  o.width = o.height = 0;
  // out of memory: the browser gives nothing
  if (!blob) throw new Error("toBlob");
  const ext = { "image/png": "png", "image/webp": "webp" }[blob.type] || "jpg";
  return { blob, scaled: s < lim, name: outName(i, n) + "." + ext };
}
let saveAt = /* @__PURE__ */ new Date();
const outName = (i, n) => stamp(saveAt) + (n > 1 ? "_" + String(i + 1).padStart(2, "0") : "");
function stamp(d = /* @__PURE__ */ new Date()) {
  const p = (v) => String(v).padStart(2, "0");
  return "NumberOFF_" + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + "_" + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
}
// opens the share sheet with files that are ready; true when they were shared
async function shareFiles(fs, list) {
  try {
    await navigator.share({ files: fs });
    // a photo edited in the meantime is not the one that was shared
    list.forEach((q) => q.saved = q.ok);
    return true;
  } catch (err) {
    // preparing many photos took longer than the browser allows after a tap: ask for one more tap
    if (err && err.name == "NotAllowedError") msg(tr("準備ができました"), { label: tr("共有"), fn: async () => {
      if (await shareFiles(fs, list)) msg(tr("{n}枚 共有しました", { n: fs.length }));
    } });
    else if (!(err && err.name == "AbortError")) msg(tr("共有できませんでした"));
    return false;
  }
}
async function save(kind) {
  saveAt = /* @__PURE__ */ new Date();
  const bs = ["#go", "#sv", "#sh"].map((q) => $(q));
  bs.forEach((b) => b.disabled = true);
  let done = 0, sc = false, failed = false;
  const list = state.items.filter((q) => q.ok), fs = [];
  try {
    if (kind == "share") msg(tr("準備中…"));
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      try {
        const r = await render(it, i, list.length);
        if (kind == "share") fs.push(new File([r.blob], r.name, { type: r.blob.type }));
        else {
          // the photo may be edited while it is being saved; then it still has to be saved again
          const ok = it.ok;
          if (state.dl) await state.dl.save({ filename: r.name, data: r.blob });
          else await download(r);
          done++;
          it.saved = ok;
        }
        sc = sc || r.scaled;
      } catch (err) {
        if (err && err.code == "declined") break;
        failed = true;
        break;
      }
    }
    if (kind == "share" && !failed && fs.length && await shareFiles(fs, list)) done = fs.length;
    if (failed) msg(tr(kind == "share" ? "共有できませんでした" : done ? "{n}枚だけ保存しました。残りは保存できませんでした" : "保存できませんでした", { n: done }));
    else if (done) msg(tr(kind == "share" ? "{n}枚 共有しました" : "{n}枚 保存しました", { n: done }) + (sc ? tr("（端末の上限で縮小あり）") : ""));
  } finally {
    bs.forEach((b) => b.disabled = false);
    trimBmps();
    ui();
  }
}
async function download(r) {
  const u = URL.createObjectURL(r.blob), a = document.createElement("a");
  a.href = u;
  a.download = r.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(u), 4e3);
  await new Promise((r2) => setTimeout(r2, 400));
}
addEventListener("beforeunload", (e) => {
  // (an edit after saving takes the OK away, so that photo counts as unsaved again; the samples never count)
  if (state.items.some((q) => !q.demo && !(q.saved && q.ok))) {
    e.preventDefault();
    e.returnValue = "";
  }
});
export {
  CAN_SHARE,
  download,
  save,
  shareFiles,
  stamp
};
