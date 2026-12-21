import { test, expect } from "@playwright/test";
import { fileURLToPath } from "node:url";

const CAR = fileURLToPath(new URL("./fixtures/car.jpg", import.meta.url));

test.beforeEach(async ({ page }) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // the preview server sends the production CSP; any violation is a bug
  page.on("console", (m) => /Content Security Policy/i.test(m.text()) && errors.push(m.text()));
  page.errors = errors;
  // use the plain download path (no Web Share) so the test can catch saved files
  await page.addInitScript(() => {
    delete Navigator.prototype.share;
    delete Navigator.prototype.canShare;
  });
  await page.goto("/");
});

test.afterEach(async ({ page }) => {
  expect(page.errors).toEqual([]);
});

test("first visit shows the guide, then the empty screen", async ({ page }) => {
  await expect(page).toHaveTitle(/NumberOFF/);
  await expect(page.locator("#ob")).toBeVisible();
  await page.click("#obSkip");
  await expect(page.locator("#ob")).toBeHidden();
  await expect(page.locator("#empty")).toBeVisible();
});

test("detection model loads", async ({ page }) => {
  await expect(page.locator("#mst")).toHaveClass("on", { timeout: 60_000 });
});

test("open a photo, mark it OK and save it", async ({ page }) => {
  await page.click("#obSkip");
  await page.setInputFiles("#pick", CAR);
  await expect(page.locator("#work")).toBeVisible();
  await expect(page.locator("#th .tb:not(.add)")).toHaveCount(1);
  // wait until detection has finished (or was skipped)
  await expect(page.locator("#mst")).not.toHaveClass("ld", { timeout: 60_000 });
  await expect(page.locator("#busy")).toBeHidden({ timeout: 60_000 });
  await expect(page.locator("#go")).toBeEnabled();

  await page.click("#go");
  const download = page.waitForEvent("download");
  await page.click("#sv");
  expect((await download).suggestedFilename()).toMatch(/^NumberOFF_\d{8}_\d{6}\.jpg$/);
});

test("the runtime's WebAssembly is downloaded once, together with the model", async ({ page }) => {
  const wasm = [];
  page.on("response", (r) => /\/ort\/[^/?]*\.wasm(\?|$)/.test(r.url()) && wasm.push(r.url().split("/").pop() + " " + r.status()));
  await page.reload();
  await expect(page.locator("#mst")).toHaveClass("on", { timeout: 60_000 });
  expect(wasm).toEqual(["ort-wasm-simd-threaded.wasm 200"]);
});

test("people who used the app before see what's new once per version", async ({ page }) => {
  // first visit: the guide, not the news
  await expect(page.locator("#ob")).toBeVisible();
  await expect(page.locator("#news")).toBeHidden();
  // someone who used an older version
  await page.evaluate(() => {
    localStorage.setItem("nk_howto_v1", "1");
    localStorage.setItem("nk_seen_ver", "1.0.0");
  });
  await page.reload();
  await expect(page.locator("#news")).toBeVisible();
  await expect(page.locator("#news .dev").first()).toHaveAttribute("href", "https://www.instagram.com/kaito_camaro5/");
  await expect(page.locator("#news .dev").nth(1)).toHaveAttribute("href", /^mailto:hotaruworks\.dev@gmail\.com/);
  await page.click("#nwOk");
  await expect(page.locator("#news")).toBeHidden();
  // only once
  await page.reload();
  await page.waitForTimeout(500);
  await expect(page.locator("#news")).toBeHidden();
});

test("the English page is English for people and search engines", async ({ page }) => {
  await page.goto("/en/");
  await expect(page).toHaveTitle(/hide or blur license plates/i);
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", "https://numberoff.pages.dev/en/");
  // the static HTML (what a crawler reads first) is already in English
  const raw = await (await page.request.get("/en/")).text();
  expect(raw).toContain("Choose photos");
  expect(raw).toContain('hreflang="ja"');
  expect(raw).not.toContain("写真を選ぶ<");
  // and the app works there
  await page.click("#obSkip");
  await expect(page.locator(".cta")).toContainText("Choose photos");
  await expect(page.locator("#mst")).toHaveClass("on", { timeout: 60_000 });
});

test("the Japanese page has the katakana name and points to the English one", async ({ page }) => {
  await expect(page).toHaveTitle(/ナンバーオフ/);
  await expect(page.locator('link[hreflang="en"]')).toHaveAttribute("href", "https://numberoff.pages.dev/en/");
});

test("the menu can share the app link", async ({ page }) => {
  await page.click("#obSkip");
  await page.evaluate(() => {
    delete Navigator.prototype.share;
    window.__copied = null;
    navigator.clipboard.writeText = async (s) => {
      window.__copied = s;
    };
  });
  await page.click("#more");
  await page.click("#shareApp");
  await expect.poll(() => page.evaluate(() => window.__copied)).toMatch(/\/$/);
});

test("the privacy policy page is served", async ({ page }) => {
  const r = await page.request.get("/privacy.html");
  expect(r.ok()).toBeTruthy();
  expect(await r.text()).toContain("Privacy Policy");
});

test("language can be switched to English", async ({ page }) => {
  await page.click("#obSkip");
  await page.click("#more");
  await page.click('#lseg [data-l="en"]');
  await page.click("#mclose");
  await expect(page.locator("#s1")).toHaveText("Choose");
});

test("works offline after the first visit", async ({ page, context }) => {
  await expect(page.locator("#mst")).toHaveClass("on", { timeout: 60_000 });
  // the service worker is registered shortly after the model has loaded
  await page.evaluate(() => navigator.serviceWorker.ready);
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator("#s1")).toHaveText("選ぶ");
  // the scripts, the runtime and the model all come from the service worker cache
  await expect(page.locator("#mst")).toHaveClass("on", { timeout: 60_000 });
  await context.setOffline(false);
});

test("unknown pages return 404 instead of the app", async ({ page }) => {
  const r = await page.goto("/no-such-page");
  expect(r.status()).toBe(404);
});

test("a very large photo is shrunk to the size limit without distortion", async ({ page }) => {
  await page.click("#obSkip");
  // a 6000x4000 (24 MP) JPEG, above the 16 MP limit
  const jpg = await page.evaluate(async () => {
    const c = new OffscreenCanvas(6000, 4000);
    const g = c.getContext("2d");
    g.fillStyle = "#3a7";
    g.fillRect(0, 0, 6000, 4000);
    const b = await c.convertToBlob({ type: "image/jpeg", quality: 0.8 });
    return [...new Uint8Array(await b.arrayBuffer())];
  });
  await page.setInputFiles("#pick", { name: "big.jpg", mimeType: "image/jpeg", buffer: Buffer.from(jpg) });
  await expect(page.locator("#th .tb:not(.add)")).toHaveCount(1);
  await expect(page.locator("#busy")).toBeHidden({ timeout: 60_000 });
  await page.click("#go");
  const download = page.waitForEvent("download");
  await page.click("#sv");
  const buf = await (await download).createReadStream().then(async (s) => {
    const parts = [];
    for await (const p of s) parts.push(p);
    return Buffer.concat(parts);
  });
  // read the saved JPEG's size from its frame header
  let o = 2, w = 0, h = 0;
  while (o < buf.length) {
    const m = buf[o + 1], len = buf.readUInt16BE(o + 2);
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) {
      h = buf.readUInt16BE(o + 5);
      w = buf.readUInt16BE(o + 7);
      break;
    }
    o += 2 + len;
  }
  expect(w * h).toBeLessThanOrEqual(16e6);
  expect(w * h).toBeGreaterThan(15e6);
  expect(Math.abs(w / h - 1.5)).toBeLessThan(0.01);
});

test("search and share information is in the page", async ({ page, request }) => {
  await expect(page.locator('meta[property="og:image"]')).toHaveAttribute("content", "https://numberoff.pages.dev/og.jpg");
  expect((await request.get("/og.jpg")).ok()).toBe(true);
  // folded by default: the text is in the HTML for search engines, the start screen stays quiet
  await expect(page.locator("#about summary")).toBeVisible();
  await expect(page.locator("#about h2")).toBeHidden();
  await expect(page.locator("#about h2")).toHaveText("ナンバー隠し・ナンバープレート隠しを自動で。無料のWebアプリ");
  // the introduction is only on the start screen
  await page.click("#obSkip");
  await page.setInputFiles("#pick", CAR);
  await expect(page.locator("#about")).toBeHidden();
});

test.describe("search engine crawler", () => {
  test.use({ locale: "en-US", userAgent: "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)" });
  test("sees the Japanese page", async ({ page }) => {
    await expect(page).toHaveTitle("NumberOFF（ナンバーオフ）｜ナンバー隠しアプリ・写真のナンバープレートを自動で隠す（無料）");
    await expect(page.locator("html")).toHaveAttribute("lang", "ja");
  });
});

test("after choosing a size, editing shows only the cropped area", async ({ page }) => {
  await page.click("#obSkip");
  await page.setInputFiles("#pick", CAR);
  await expect(page.locator("#busy")).toBeHidden({ timeout: 60_000 });
  await page.click("#tSize");
  await page.click('#chips [data-r="4:5"]');
  // OK finishes resizing
  await page.click("#go");
  const r = await page.locator("#cw").boundingBox();
  expect(Math.abs(r.width / r.height - 0.8)).toBeLessThan(0.02);
  // back to the original size: the whole photo again (1200x800)
  await page.click("#tSize");
  await page.click('#chips [data-r=""]');
  await page.click("#tSize");
  const r2 = await page.locator("#cw").boundingBox();
  expect(Math.abs(r2.width / r2.height - 1.5)).toBeLessThan(0.02);
});

test("full screen button shows the photo over the whole screen", async ({ page }) => {
  await page.click("#obSkip");
  await page.setInputFiles("#pick", CAR);
  await expect(page.locator("#busy")).toBeHidden({ timeout: 60_000 });
  await page.click("#fs");
  const vp = page.viewportSize(), r = await page.locator("#vw").boundingBox();
  expect(Math.round(r.width)).toBe(vp.width);
  expect(Math.round(r.height)).toBe(vp.height);
  await page.click("#fs");
  await expect(page.locator("body")).not.toHaveClass(/\bfs\b/);
});

test("a window height change (phone keyboard) keeps the zoom", async ({ page }) => {
  await page.click("#obSkip");
  await page.setInputFiles("#pick", CAR);
  await expect(page.locator("#busy")).toBeHidden({ timeout: 60_000 });
  await page.click("#zp");
  const z0 = await page.locator("#zl").textContent();
  const vp = page.viewportSize();
  await page.setViewportSize({ width: vp.width, height: Math.round(vp.height * 0.6) });
  await page.waitForTimeout(400);
  await page.setViewportSize(vp);
  await page.waitForTimeout(400);
  await expect(page.locator("#zl")).toHaveText(z0);
});

test("the developer's email is in the settings sheet and the privacy policy", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator('#menu .dev[href^="mailto:hotaruworks.dev@gmail.com"]')).toHaveCount(1);
  await page.goto("/privacy.html");
  await expect(page.locator('a[href^="mailto:hotaruworks.dev@gmail.com"]')).toHaveCount(2);
});
