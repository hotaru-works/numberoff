// アプリ全体で共有する状態
import { PL0 } from "./config.js";
const state = {
  LANG: (() => {
    // the English page (/en/) always opens in English
    if (/^\/en(\/|$)/.test(location.pathname)) return "en";
    try {
      const v = localStorage.getItem("nk_lang");
      if (v) return v;
    } catch (_) {
    }
    // search engine crawlers run in English; keep them on the Japanese page so it is indexed in Japanese
    if (/bot|crawl|spider|slurp|lighthouse/i.test(navigator.userAgent)) return "ja";
    return /^ja/i.test(navigator.language || "ja") ? "ja" : "en";
  })(),
  items: [],
  cur: -1,
  sess: null,
  csess: null,
  carP: null,
  drag: null,
  dl: null,
  ratio: "",
  lastCur: -2,
  z: 1,
  tx: 0,
  ty: 0,
  pan: false,
  g0: null,
  sel: -1,
  cf: false,
  mode: "",
  panel: "",
  qual: "md",
  fmt: "image/jpeg",
  peek: false,
  mstate: "loading",
  dBr: 0,
  dTx: "matte",
  dCl: "auto",
  BC: null,
  BETA: true,
  // hiding plates in videos: a beta feature, off until it is turned on in the "…" menu
  VIDEO: false,
  dPl: { ...PL0 },
  mprog: 0
};
export {
  state
};
