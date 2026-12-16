/**
 * Browser checks of the Command Center against a real Hub (in-memory database, production bundle),
 * driven through the installed Chrome with puppeteer-core. Opt-in: `bun run test:browser`
 * (HERMES_BROWSER_TESTS=1). Plain `bun test` skips them, so machines without a browser stay green.
 * Chrome is found at CHROME_PATH, else the default macOS install.
 */
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import type AxeCore from "axe-core";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { migrate } from "../../src/db/db.ts";
import { Engine } from "../../src/hub/engine.ts";
import { startServer } from "../../src/hub/server.ts";

const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const enabled = process.env.HERMES_BROWSER_TESTS === "1" && existsSync(CHROME);

function freePort(): number {
  const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const port = probe.port;
  probe.stop(true);
  return port;
}

let url = "";
let engine: Engine | undefined;
let token = "";
let stopServer: () => void = () => {};
let browser: Browser | undefined;

async function ask(round: object): Promise<string> {
  const res = await fetch(`${url}/v1/rounds`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Hermes-Session": token },
    body: JSON.stringify({ schema: "hermes.round/v1", ...round }),
  });
  expect(res.status).toBe(201);
  return (await res.json()).round_id;
}

function textRound(title: string) {
  return {
    title,
    context: "A Round with enough content to make the Feed scroll.",
    questions: [
      { id: "pick", kind: "single", prompt: `Pick one for ${title}`, options: [{ id: "a", label: "Option A" }, { id: "b", label: "Option B" }, { id: "c", label: "Option C" }] },
      { id: "why", kind: "text", prompt: `Why, for ${title}?` },
    ],
  };
}

async function openFeed(width: number, height: number): Promise<Page> {
  const page = await browser!.newPage();
  await page.setViewport({ width, height });
  await page.goto(`${url}/`, { waitUntil: "load" });
  await page.waitForSelector(".hh-feed-item");
  return page;
}

describe.skipIf(!enabled)("Command Center in Chrome", () => {
  beforeAll(async () => {
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const port = freePort();
    url = `http://127.0.0.1:${port}`;
    engine = new Engine(db, url);
    const server = await startServer(engine, port);
    stopServer = () => void server.stop(true);
    token = engine.upsertSession({ kind: "claude-code", session_key: "focus-test", label: "api", cwd: "/tmp/api" }).token;
    browser = await puppeteer.launch({ executablePath: CHROME, headless: true });
  });

  afterAll(async () => {
    await browser?.close();
    stopServer();
  });

  test("a live Round arriving while the Human types never moves focus or scroll", async () => {
    const first = await ask(textRound("First Round"));
    const second = await ask(textRound("Second Round"));
    const page = await openFeed(1440, 900);
    await page.waitForSelector(`#${second}`);

    // Type into the second Round's free-text field, scrolled into the middle of the page.
    const field = `#${second}-why-t`;
    await page.$eval(field, (el) => el.scrollIntoView({ block: "center" }));
    await page.click(field);
    await page.keyboard.type("hello");
    const before = await page.evaluate(() => ({ active: document.activeElement?.id, scrollY: window.scrollY, scrollX: window.scrollX }));
    expect(before.active).toBe(`${second}-why-t`);
    expect(before.scrollY).toBeGreaterThan(0);

    // A new Round arrives through the Agent API while the Human keeps typing.
    const third = await ask(textRound("Third Round"));
    await page.waitForSelector(`#${third}`);
    await page.waitForFunction((t) => document.querySelector('[role="status"][aria-live="polite"]')?.textContent?.includes(t), {}, "Third Round");
    await page.keyboard.type(" world");

    const after = await page.evaluate((f) => ({
      active: document.activeElement?.id,
      scrollY: window.scrollY,
      scrollX: window.scrollX,
      value: (document.querySelector(f) as HTMLTextAreaElement).value,
      order: [...document.querySelectorAll(".hh-feed-list > .hh-feed-item")].map((el) => el.id),
      toast: document.querySelector(".hh-toast-region")?.textContent ?? "",
    }), field);
    expect(after.active).toBe(before.active);
    expect(after.scrollY).toBe(before.scrollY);
    expect(after.scrollX).toBe(before.scrollX);
    expect(after.value).toBe("hello world");
    expect(after.order).toEqual([first, second, third]); // appended at the end, arrival order
    expect(after.toast).toContain("Third Round");
    await page.close();
  });

  test("keys answer and send the Round in view; focus then advances to the next Pending Round", async () => {
    for (const view of engine!.feed()) if (view.status === "pending") engine!.dismiss(view.id, {});
    const a = await ask({ title: "Keys A", questions: [{ id: "q", kind: "single", prompt: "A?", options: [{ id: "x", label: "X" }, { id: "y", label: "Y" }] }] });
    const b = await ask({ title: "Keys B", questions: [{ id: "q", kind: "approve", prompt: "B?" }] });
    const page = await openFeed(1440, 900);
    await page.waitForSelector(`#${b}`);
    await page.click("#feed-h");
    await page.keyboard.press("2"); // option 2 of the current Question of the Round in view
    expect(await page.$eval(`#${a} input[value="y"]`, (el) => (el as HTMLInputElement).checked)).toBe(true);
    await page.click("#feed-h");
    await page.keyboard.down("Meta");
    await page.keyboard.press("Enter");
    await page.keyboard.up("Meta");
    await page.waitForFunction((id) => !document.getElementById(id), {}, a);
    await page.waitForFunction((id) => document.activeElement?.id === `${id}-h`, {}, b);
    expect(engine!.roundDetail(a).view.answer).toMatchObject({ outcome: "answered", questions: { q: { value: { selected: "y" } } } });

    // Single keys never fire inside a text field; `r` rejects the approve Question once focus leaves it.
    await page.click(`#${b} .hh-notes-summary`);
    await page.click(`#${b}-notes`);
    await page.keyboard.type("r");
    expect(await page.$eval(`#${b} input[value="reject"]`, (el) => (el as HTMLInputElement).checked)).toBe(false);
    await page.click(`#${b}-h`);
    await page.keyboard.press("r");
    expect(await page.$eval(`#${b} input[value="reject"]`, (el) => (el as HTMLInputElement).checked)).toBe(true);
    await page.close();
  });

  test("the layout switch stacks each answer below its prompt, and the choice survives a reload", async () => {
    const id = await ask(textRound("Layout Round"));
    const page = await openFeed(1440, 900);
    await page.waitForSelector(`#${id}`);
    const place = () =>
      page.$eval(`#${id}-pick`, (q) => {
        const prompt = q.querySelector(".hh-question-call")!.getBoundingClientRect();
        const answer = q.querySelector(".hh-question-response")!.getBoundingClientRect();
        return { beside: answer.left >= prompt.right, below: answer.top >= prompt.bottom, fullWidth: answer.width >= prompt.width };
      });
    const pressed = () => page.$$eval(".hh-feed-layout button", (bs) => bs.map((b) => `${b.textContent}:${b.getAttribute("aria-pressed")}`));

    expect(await pressed()).toEqual(["Two columns:true", "Wide:false"]);
    expect(await place()).toMatchObject({ beside: true, below: false });

    await page.click(".hh-feed-layout button:last-child");
    expect(await pressed()).toEqual(["Two columns:false", "Wide:true"]);
    expect(await place()).toEqual({ beside: false, below: true, fullWidth: true });

    await page.reload({ waitUntil: "load" });
    await page.waitForSelector(`#${id}`);
    expect(await place()).toEqual({ beside: false, below: true, fullWidth: true });

    await page.click(".hh-feed-layout button:first-child");
    expect(await place()).toMatchObject({ beside: true, below: false });
    await page.close();
  });

  test("the app bar's theme toggle steps through the themes, saves each, and puts the theme back when a save fails", async () => {
    const page = await openFeed(1440, 900);
    const theme = () => page.evaluate(() => document.documentElement.dataset.theme);
    const label = () => page.$eval('button[aria-describedby="tip-theme"]', (b) => b.getAttribute("aria-label"));
    const saved = () => engine!.settings().theme;
    const toggle = async (to: string) => {
      await page.click('button[aria-describedby="tip-theme"]');
      await page.waitForFunction((t) => document.documentElement.dataset.theme === t, { polling: 50 }, to);
    };

    expect(await theme()).toBe("hermes-flight-director");
    expect(await label()).toBe("Theme: Flight Director 2169. Switch to Dark");
    // Its tooltip opens below the app bar's button, on screen.
    await page.hover('button[aria-describedby="tip-theme"]');
    const tip = await page.$eval("#tip-theme", (el) => {
      const r = el.getBoundingClientRect();
      return { onScreen: r.top >= 0 && r.right <= innerWidth, text: el.textContent };
    });
    expect(tip).toEqual({ onScreen: true, text: "Flight Director 2169 · switch to Dark" });
    await toggle("hermes-dark");
    expect(await label()).toBe("Theme: Dark. Switch to Light");
    await toggle("hermes-light");
    for (let i = 0; i < 50 && saved() !== "hermes-light"; i++) await Bun.sleep(20);
    expect(saved()).toBe("hermes-light");

    await page.reload({ waitUntil: "load" });
    await page.waitForFunction(() => document.documentElement.dataset.theme === "hermes-light", { polling: 50 });

    // The Hub refuses the save: the toggle shows Flight Director at once, then puts Light back.
    await page.setRequestInterception(true);
    page.on("request", (req) => void (req.method() === "PUT" && req.url().endsWith("/cc/settings") ? req.abort() : req.continue()));
    await page.click('button[aria-describedby="tip-theme"]');
    await page.waitForFunction(() => document.querySelector('[role="status"][aria-live="polite"]')?.textContent?.includes("Theme not saved"), { polling: 50 });
    expect(await theme()).toBe("hermes-light");
    expect(saved()).toBe("hermes-light");

    await fetch(`${url}/cc/settings`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ theme: "hermes-flight-director" }) });
    await page.close();
  });

  test("choosing Other, by click or by its number key, opens a full-width field that takes the typing", async () => {
    for (const view of engine!.feed()) if (view.status === "pending") engine!.dismiss(view.id, {});
    const id = await ask({
      title: "Other Round",
      questions: [
        { id: "m", kind: "multi", prompt: "What was wrong?", allow_other: true, options: [{ id: "a", label: "A", detail: "Some detail" }, { id: "b", label: "B" }] },
      ],
    });
    const page = await openFeed(1440, 900);
    await page.waitForSelector(`#${id}`);
    const field = (q: string) => `#${id}-${q} input[type="text"]`;
    const state = (q: string) =>
      page.$eval(`#${id}-${q}`, (el) => {
        const input = el.querySelector<HTMLInputElement>('input[type="text"]')!;
        const option = input.closest(".hh-option-text")!.getBoundingClientRect();
        return { focused: document.activeElement === input, fills: input.getBoundingClientRect().width >= option.width - 1, value: input.value };
      });

    // Multi: a click on Other; the next keys are the answer, not the Feed's single-key shortcuts.
    await page.click(`#${id}-m input[value="__other"]`);
    await page.waitForSelector(field("m"));
    await page.keyboard.type("a 1 note");
    expect(await state("m")).toEqual({ focused: true, fills: true, value: "a 1 note" });
    expect(await page.$eval(`#${id}-m input[value="a"]`, (el) => (el as HTMLInputElement).checked)).toBe(false);

    // Single, alone in the Feed: its number key (3) chooses Other.
    engine!.dismiss(id, {});
    await page.waitForFunction((r) => !document.getElementById(r), {}, id);
    const single = await ask({ title: "Other by key", questions: [{ id: "s", kind: "single", prompt: "Pick one", allow_other: true, options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] }] });
    await page.waitForSelector(`#${single}`);
    await page.click("#feed-h");
    await page.keyboard.press("3");
    await page.waitForSelector(`#${single}-s input[type="text"]`);
    await page.waitForFunction((r) => document.activeElement?.matches(`#${r}-s input[type="text"]`), {}, single);
    await page.keyboard.type("something else");
    expect(await page.$eval(`#${single}-s input[type="text"]`, (el) => (el as HTMLInputElement).value)).toBe("something else");
    await page.close();
  });

  test("reduced motion collapses every --hh-motion-* token", async () => {
    const page = await openFeed(1440, 900);
    const read = () =>
      page.evaluate(() => {
        const style = getComputedStyle(document.documentElement);
        return Object.fromEntries(
          ["fast", "standard", "panel", "signature", "pulse", "stagger"].map((n) => [n, style.getPropertyValue(`--hh-motion-${n}`).trim()]),
        );
      });
    const normal = await read();
    expect(normal.panel).toBe(".24s"); // 240ms in themes.css, as the minified bundle writes it
    await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
    const reduced = await read();
    for (const value of Object.values(reduced)) expect(value).toBe("1ms");
    await page.close();
  });

  test("axe-core (WCAG 2.2 AA tags) reports no violations on any surface", async () => {
    const pending = await ask({
      title: "Axe Round",
      context: "Checks **every** Question kind with `code`, [a link](https://example.com) and Attachments.",
      policy: { on_timeout: "apply_recommended", after_seconds: 45 },
      questions: [
        { id: "one", kind: "single", prompt: "One?", recommended: "a", allow_other: true, options: [{ id: "a", label: "A", detail: "The *first*" }, { id: "b", label: "B" }] },
        { id: "many", kind: "multi", prompt: "Many?", recommended: ["a"], options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] },
        { id: "text", kind: "text", prompt: "Text?", recommended: "Use this", required: false, policy: { on_timeout: "wait" } },
        {
          id: "ok",
          kind: "approve",
          prompt: "Run it?",
          recommended: "approve",
          proposal: { format: "command", value: "make deploy", editable: true },
          attachments: [{ kind: "diff", path: "a.txt", content: [" a", ...Array.from({ length: 9 }, (_, i) => ` same ${i}`), "-old", "+new"].join("\n") }],
        },
      ],
    });
    const axeSource = await Bun.file(require.resolve("axe-core/axe.min.js")).text();
    const answered = engine!.log()[0]!.meta.round_id;
    for (const path of ["/", `/rounds/${pending}`, `/rounds/${answered}`, "/log", "/agents", "/settings"]) {
      const page = await browser!.newPage();
      await page.setViewport({ width: 1440, height: 900 });
      await page.goto(`${url}${path}`, { waitUntil: "load" });
      await page.waitForSelector("main section");
      await page.waitForFunction(() => !document.querySelector('[aria-busy="true"]'), { timeout: 10_000 }).catch(async () => {
        throw new Error(`${path} still loading: ${await page.$eval("main", (m) => m.textContent)}`);
      });
      await page.evaluate(axeSource);
      const violations = await page.evaluate(async () => {
        // axe-core was injected as a page global just above; the page has no types for it.
        const injected = window as unknown as { axe: typeof AxeCore };
        const result = await injected.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] } });
        return result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
      });
      expect({ path, violations }).toEqual({ path, violations: [] });
      await page.close();
    }
  }, 60_000);
});
