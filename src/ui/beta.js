// ベータ機能（動画）の切り替え。「…」メニューでオンにした端末だけ動画を選べる
import { $ } from "../dom.js";
import { state } from "../state.js";
const KEY = "nk_video";
function setVideo(on, keep = true) {
  state.VIDEO = on;
  $("#vbeta").checked = on;
  $("#pick").accept = on ? "image/*,video/*" : "image/*";
  document.body.classList.toggle("vbeta", on);
  if (!keep) return;
  try {
    localStorage.setItem(KEY, on ? "1" : "0");
  } catch (_) {
  }
}
let was = null;
try {
  was = localStorage.getItem(KEY);
} catch (_) {
}
setVideo(was == "1", false);
$("#vbeta").onchange = (e) => setVideo(e.target.checked);
export {
  setVideo
};
