// 過去に見つかった不具合が戻っていないかの確認
import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const CAR = fileURLToPath(new URL("./fixtures/car.jpg", import.meta.url));

test.beforeEach(async ({ page }) => {
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.setItem("nk_howto_v1", "1");
    if (!localStorage.getItem("nk_seen_ver")) localStorage.setItem("nk_seen_ver", "test");
    delete Navigator.prototype.share;
    delete Navigator.prototype.canShare;
  });
});

test.afterEach(async ({ page }) => {
  expect(page.errors).toEqual([]);
});

// opens the app without the "what's new" sheet
async function open(page, path = "/") {
  await page.goto(path);
  if (await page.locator("#news").isVisible()) await page.click("#nwOk");
  await expect(page.locator("#news")).toBeHidden();
}
const shot = (page) => page.evaluate(() => document.querySelector("#cv").toDataURL());
const leaves = (page) =>
  page.evaluate(() => {
    const e = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  });
const settled = async (page) => {
  // the photo has to be opened first: before that there is nothing to detect, and "not busy" is already true
  await expect(page.locator("#th .tb:not(.add)").first()).toBeVisible();
  await expect(page.locator("#mst")).not.toHaveClass("ld", { timeout: 60_000 });
  await expect(page.locator("#busy")).toBeHidden({ timeout: 60_000 });
};
// a point of the photo (0-1) on the screen
const at = (page, fx, fy) =>
  page.evaluate(
    ([x, y]) => {
      const r = document.querySelector("#cv").getBoundingClientRect();
      return [r.left + r.width * x, r.top + r.height * y];
    },
    [fx, fy],
  );

test("a second finger during a drag puts the mask back", async ({ page }) => {
  await open(page);
  await page.click("#demoBtn");
  // compared with nothing selected and no zoom, so the timing of the zoom animation does not matter
  const before = await shot(page);
  await page.mouse.click(...(await at(page, 0.5, 0.628)));
  await expect(page.locator("#delb")).toBeVisible();
  await expect(page.locator("#cv")).not.toHaveClass(/anim/);
  const [x, y] = await at(page, 0.5, 0.628);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 40, y + 10, { steps: 4 });
  await page.evaluate(
    ([x, y]) => {
      const v = document.querySelector("#cw");
      v.setPointerCapture = () => {};
      const ev = (t) => new PointerEvent(t, { pointerId: 77, pointerType: "touch", clientX: x + 60, clientY: y + 40, bubbles: true });
      v.dispatchEvent(ev("pointerdown"));
      v.dispatchEvent(ev("pointerup"));
    },
    [x, y],
  );
  await page.mouse.up();
  await page.click("#decb");
  await expect.poll(async () => (await shot(page)) === before).toBe(true);
});

test("undo keeps the plates that detection found in the meantime", async ({ page }) => {
  let go;
  const gate = new Promise((r) => (go = r));
  await page.route("**/model.onnx", async (r) => {
    await gate;
    await r.continue();
  });
  await open(page);
  await page.setInputFiles("#pick", CAR);
  await page.click("#tHide");
  const a = await at(page, 0.05, 0.05), b = await at(page, 0.2, 0.15);
  await page.mouse.move(...a);
  await page.mouse.down();
  await page.mouse.move(...b, { steps: 4 });
  await page.mouse.up();
  await expect(page.locator("#hint>span")).toHaveText("1か所 隠し済み");
  go();
  await settled(page);
  await expect(page.locator("#hint>span")).toHaveText("2か所 隠し済み");
  await page.click("#undo");
  await expect(page.locator("#hint>span")).toHaveText("1か所 隠し済み");
});

test("brightness can be undone on the sample photos", async ({ page }) => {
  await open(page);
  await page.click("#demoBtn");
  const before = await shot(page);
  await page.click("#tBr");
  await page.locator("#br").evaluate((e) => {
    e.value = -120;
    e.dispatchEvent(new Event("input", { bubbles: true }));
    e.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await page.waitForTimeout(100);
  expect(await shot(page)).not.toBe(before);
  await page.click("#undo");
  expect(await shot(page)).toBe(before);
});

test("color can be undone on the sample photos", async ({ page }) => {
  await open(page);
  await page.click("#demoBtn");
  const before = await shot(page);
  await page.click("#tBr");
  await page.locator('#cseg [data-c^="#"]').nth(1).click();
  expect(await shot(page)).not.toBe(before);
  await page.click("#undo");
  expect(await shot(page)).toBe(before);
});

test("a failed save is reported", async ({ page }) => {
  await open(page);
  await page.click("#demoBtn");
  await page.click("#go");
  await page.evaluate(() => (HTMLCanvasElement.prototype.toBlob = (f) => f(null)));
  await page.click("#sv");
  await expect(page.locator("#toast")).toContainText("保存できませんでした");
  await expect(page.locator("#sv")).toBeEnabled();
});

test("closing the page warns again after a saved photo is edited", async ({ page }) => {
  await open(page);
  await page.setInputFiles("#pick", CAR);
  await settled(page);
  expect(await leaves(page)).toBe(true);
  await page.click("#go");
  const d = page.waitForEvent("download");
  await page.click("#sv");
  await d;
  await expect(page.locator("#toast")).toContainText("1枚 保存しました");
  expect(await leaves(page)).toBe(false);
  await page.click("#tTx");
  await page.click('#xseg [data-x="gloss"]');
  expect(await leaves(page)).toBe(true);
});

test("a see-through PNG is saved as JPEG on white, not black", async ({ page }) => {
  await open(page);
  const png = await page.evaluate(async () => {
    const c = new OffscreenCanvas(300, 200);
    c.getContext("2d");
    const b = await c.convertToBlob({ type: "image/png" });
    return [...new Uint8Array(await b.arrayBuffer())];
  });
  await page.setInputFiles("#pick", { name: "clear.png", mimeType: "image/png", buffer: Buffer.from(png) });
  await settled(page);
  await page.evaluate(() => {
    const f = URL.createObjectURL;
    URL.createObjectURL = (b) => ((window.__b = b), f.call(URL, b));
  });
  await page.click("#go");
  await page.click("#sv");
  await expect.poll(() => page.evaluate(() => !!window.__b)).toBe(true);
  const px = await page.evaluate(async () => {
    const c = new OffscreenCanvas(300, 200), g = c.getContext("2d");
    g.drawImage(await createImageBitmap(window.__b), 0, 0);
    return [...g.getImageData(150, 100, 1, 1).data];
  });
  expect(px).toEqual([255, 255, 255, 255]);
});

test("a sideways swipe does not zoom, and small wheel steps zoom a little", async ({ page }) => {
  await open(page);
  await page.click("#demoBtn");
  await page.click("#zp");
  const z = () => page.locator("#zl").textContent().then(parseFloat);
  const z0 = await z();
  const wheel = (o) => page.evaluate((o) => document.querySelector("#cw").dispatchEvent(new WheelEvent("wheel", { cancelable: true, clientX: 200, clientY: 300, ...o })), o);
  await wheel({ deltaX: 40, deltaY: 0 });
  expect(await z()).toBe(z0);
  await wheel({ deltaY: -4 });
  expect(await z()).toBeGreaterThanOrEqual(z0);
  expect(await z()).toBeLessThan(z0 * 1.05);
});

test("a right click does not draw or select", async ({ page }) => {
  await open(page);
  await page.click("#demoBtn");
  await page.mouse.click(...(await at(page, 0.5, 0.628)), { button: "right" });
  await expect(page.locator("#delb")).toBeHidden();
});

test("the last photo tapped is the one that opens", async ({ page }) => {
  await open(page);
  const buffer = readFileSync(CAR);
  await page.setInputFiles("#pick", ["first", "slow", "quick"].map((n) => ({ name: n + ".jpg", mimeType: "image/jpeg", buffer })));
  await expect(page.locator("#th .tb:not(.add)")).toHaveCount(3);
  await settled(page);
  await expect(page.locator("#th .sp")).toHaveCount(0, { timeout: 60_000 });
  await page.evaluate(() => {
    const f = window.createImageBitmap;
    window.createImageBitmap = async (...a) => {
      await new Promise((r) => setTimeout(r, a[0].name == "slow.jpg" ? 600 : 50));
      return f(...a);
    };
    const t = document.querySelectorAll("#th .tb:not(.add)");
    t[1].click();
    t[2].click();
  });
  await page.waitForTimeout(1200);
  await expect(page.locator("#th .tb").nth(2)).toHaveClass(/\bon\b/);
});

test("in English, nothing in the update notice or the full screen button is Japanese", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("nk_seen_ver", "0"));
  await page.goto("/en/");
  await expect(page.locator("#news")).toBeVisible();
  expect(await page.locator("#news").innerText()).not.toMatch(/[ぁ-んァ-ヶ一-龠]/);
  await page.click("#nwOk");
  await page.click("#demoBtn");
  await page.click("#fs");
  await expect(page.locator("#fs")).toHaveAttribute("aria-label", "Exit full screen");
});

test("when the browser blocks sharing after a long preparation, one more tap shares", async ({ page }) => {
  await page.addInitScript(() => {
    let n = 0;
    window.__shared = 0;
    navigator.canShare = () => true;
    navigator.share = async (o) => {
      if (!n++) throw new DOMException("no gesture", "NotAllowedError");
      window.__shared = o.files.length;
    };
  });
  await open(page);
  await page.click("#demoBtn");
  await page.click("#go");
  await page.click("#sh");
  await page.click("#toast button");
  await expect.poll(() => page.evaluate(() => window.__shared)).toBe(1);
  await expect(page.locator("#toast")).toContainText("1枚 共有しました");
});
