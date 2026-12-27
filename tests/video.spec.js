import { test, expect } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const file = (n) => fileURLToPath(new URL("./fixtures/" + n, import.meta.url));
const CLIP = file("car.webm"); // the drawn car of car.jpg, moving, with sound, a title and a place

test.describe.configure({ timeout: 240_000 });
test.beforeEach(async ({ page }) => {
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push(e.message));
  page.on("console", (m) => /Content Security Policy/i.test(m.text()) && page.errors.push(m.text()));
  await page.addInitScript((ver) => {
    delete Navigator.prototype.share;
    delete Navigator.prototype.canShare;
    // no guide and no "what's new" sheet over the screen
    localStorage.setItem("nk_howto_v1", "1");
    localStorage.setItem("nk_seen_ver", ver);
    // the beta feature is on, except in the tests that turn it on themselves
    if (localStorage.getItem("nk_video") == null) localStorage.setItem("nk_video", "1");
  }, VERSION);
  await page.goto("/");
});
test.afterEach(async ({ page }) => {
  expect(page.errors).toEqual([]);
});

const open = async (page) => {
  await page.setInputFiles("#pick", CLIP);
  await expect(page.locator("#vGo")).toBeVisible({ timeout: 200_000 });
};
// how much white the preview paints
const painted = (page) =>
  page.evaluate(() => {
    const c = document.querySelector("#vo"), d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 200) n++;
    return n / (c.width * c.height);
  });
const box = async (page, x0, y0, x1, y1) => {
  const r = await page.locator("#vo").boundingBox(), p = (x, y) => [r.x + r.width * x, r.y + r.height * y];
  await page.mouse.move(...p(x0, y0));
  await page.mouse.down();
  await page.mouse.move(...p((x0 + x1) / 2, (y0 + y1) / 2));
  await page.mouse.move(...p(x1, y1));
  await page.mouse.up();
};

test("a video: the plate is found, hidden in the whole clip and saved as MP4", async ({ page }) => {
  await open(page);
  await expect(page.locator("#vhint")).toContainText("1か所 隠し済み");
  expect(await painted(page)).toBeGreaterThan(0.0005);
  await page.click("#vGo");
  await expect(page.locator("#vSave")).toBeVisible({ timeout: 200_000 });
  const dl = page.waitForEvent("download");
  await page.click("#vSave");
  const d = await dl;
  await expect(page.locator("#toast")).toContainText("動画を保存しました");
  expect(d.suggestedFilename()).toMatch(/^NumberOFF_\d{8}_\d{6}\.mp4$/);
  const b = readFileSync(await d.path());
  expect(b.subarray(4, 8).toString()).toBe("ftyp");
  // the title and the place of the original are gone
  expect(b.includes("SECRET")).toBe(false);
  expect(b.includes("+36.99")).toBe(false);
  // the same length as the original, and sound
  const [len, was] = await page.evaluate(async () => [document.querySelector("#vv").duration, 2.5]);
  expect(Math.abs(len - was)).toBeLessThan(0.2);
  expect(b.includes("soun")).toBe(true);
  // back to editing, then close: the photo screen is back
  await page.click("#vBack");
  await expect(page.locator("#vGo")).toBeVisible();
  await page.click("#vBack");
  await expect(page.locator("#empty")).toBeVisible();
});

test("a video: delete, undo, and hide by hand", async ({ page }) => {
  await open(page);
  const before = await painted(page);
  // tap the plate (its place in the first frame), delete it, undo
  await box(page, 0.327, 0.547, 0.327, 0.547);
  await expect(page.locator("#vDel")).toBeEnabled();
  await page.click("#vDel");
  expect(await painted(page)).toBe(0);
  await page.click("#vUndo");
  expect(await painted(page)).toBeCloseTo(before, 3);
  // cover the plate by hand: it is followed over most of the clip
  await box(page, 0.327, 0.547, 0.327, 0.547);
  await page.click("#vDel");
  await page.click("#vHand");
  await box(page, 0.3, 0.51, 0.36, 0.58);
  await expect(page.locator("#toast")).toContainText("秒を隠しました", { timeout: 60_000 });
  const [a, b] = (await page.locator("#toast").textContent()).match(/[\d.]+/g).map(Number);
  expect(a).toBeLessThan(0.1);
  expect(b).toBeGreaterThan(2);
});

test("stopping the search closes the video", async ({ page }) => {
  await page.setInputFiles("#pick", CLIP);
  await page.click("#vStop", { timeout: 60_000 });
  await expect(page.locator("#empty")).toBeVisible();
  await expect(page.locator("#vid")).toBeHidden();
});

test("a broken video is reported", async ({ page }) => {
  await page.setInputFiles("#pick", { name: "x.mp4", mimeType: "video/mp4", buffer: Buffer.from("not a video") });
  await expect(page.locator("#toast")).toContainText("この動画は開けませんでした");
  await expect(page.locator("#empty")).toBeVisible();
});

test("the video part is only downloaded when a video is chosen", async ({ page }) => {
  const got = [];
  page.on("request", (r) => /assets\/video-/.test(r.url()) && got.push(r.url()));
  await page.reload();
  await expect(page.locator("#mst")).toHaveClass("on", { timeout: 60_000 });
  expect(got.filter((u) => !u.includes("sw"))).toEqual([]);
});

test.describe("beta switch", () => {
  test.beforeEach(async ({ page }) => {
    await page.evaluate(() => localStorage.setItem("nk_video", "0"));
    await page.reload();
  });

  test("videos are off at first, and the switch in the menu turns them on for good", async ({ page }) => {
    await expect(page.locator("#pick")).toHaveAttribute("accept", "image/*");
    await expect(page.locator(".cta")).toHaveText("写真を選ぶ", { useInnerText: true });
    await page.click("#more");
    await page.locator("label[for=vbeta]").click();
    await expect(page.locator("#vbeta")).toBeChecked();
    await page.reload();
    await expect(page.locator("#pick")).toHaveAttribute("accept", "image/*,video/*");
    await expect(page.locator(".cta")).toHaveText("写真・動画を選ぶ", { useInnerText: true });
  });

  test("a video that arrives while it is off offers to turn it on", async ({ page }) => {
    await page.locator("#pick").evaluate((e) => (e.accept = ""));
    await page.setInputFiles("#pick", CLIP);
    await expect(page.locator("#toast")).toContainText("動画はベータ機能です");
    await expect(page.locator("#vid")).toBeHidden();
    await page.locator("#toast button").click();
    await expect(page.locator("#vid")).toBeVisible();
    await expect(page.locator("#vbeta")).toBeChecked();
  });
});
