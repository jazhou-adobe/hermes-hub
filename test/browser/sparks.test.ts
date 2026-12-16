/**
 * Sparks in Chrome (sparks spec; issues #79, #80): the empty /sparks with the capture field focused,
 * Enter capturing a Spark that appears at the top as Captured and counts in the side nav, a row
 * opening the Spark page (breadcrumbs, status, times, rendered note, project), Not found; the title
 * edited in place, the note editor (⌘↵, Esc, "Changed on another device"), the project select, Drop,
 * Restore, Set back to Captured and Delete with two pages in step; the Handoff menu (#81: order, Last used,
 * the preview, the clipboard written inside the click, the toasts, Retry, the history and its snapshots, the
 * copy-by-hand dialog when the clipboard refuses or is missing, no menu while Dropped); and axe on each page.
 * Opt-in: `HERMES_BROWSER_TESTS=1 bun test test/browser/sparks.test.ts`.
 */
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type AxeCore from "axe-core";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { migrate } from "../../src/db/db.ts";
import { Engine } from "../../src/hub/engine.ts";
import { startServer } from "../../src/hub/server.ts";

const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const enabled = process.env.HERMES_BROWSER_TESTS === "1" && existsSync(CHROME);
const PROJECT = "/Users/me/projects/naplango";
const OTHER = "/Users/me/projects/hermes-hub";

function freePort(): number {
  const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const port = probe.port;
  probe.stop(true);
  return port;
}

async function axe(page: Page): Promise<string[]> {
  // Contrast is measured once overlays have finished popping in (a dialog enters from opacity 0). An animation cancelled
  // meanwhile (its element left the page) rejects `finished` with AbortError; it is over either way.
  await page.evaluate(() => Promise.allSettled(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished)));
  await page.evaluate(await Bun.file(require.resolve("axe-core/axe.min.js")).text());
  return page.evaluate(async () => {
    const injected = window as unknown as { axe: typeof AxeCore };
    const result = await injected.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] } });
    return result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  });
}

const navCount = (page: Page) => page.$eval('#side-nav a[href="/sparks"] .hh-side-nav-count', (el) => el.textContent!.trim());
const selectedProject = (page: Page) => page.$eval("#spark-project option:checked", (el) => el.textContent);
/** The Spark page's status actions, in order. */
const buttons = (page: Page) => page.$$eval("[role=group][aria-label='Spark actions'] button", (bs) => bs.map((b) => b.textContent!.trim()));

async function clickButton(page: Page, label: string): Promise<void> {
  const handle = await page.waitForSelector(`xpath/.//button[normalize-space(.)='${label}' and not(@disabled)]`);
  await handle!.click();
}

/**
 * Replaces `navigator.clipboard`: "ok" accepts each write, "refuse" rejects it, "missing" takes the clipboard away.
 * Each write is kept with the event it ran in: `click` only when it was written synchronously inside the click.
 */
async function stubClipboard(page: Page, mode: "ok" | "refuse" | "missing"): Promise<void> {
  await page.evaluate((mode) => {
    const w = window as unknown as { copies: { text: string; during: string | undefined }[] };
    w.copies = [];
    const clipboard =
      mode === "missing"
        ? undefined
        : {
            writeText(text: string): Promise<void> {
              w.copies.push({ text, during: window.event?.type });
              return mode === "ok" ? Promise.resolve() : Promise.reject(new DOMException("Write permission denied.", "NotAllowedError"));
            },
          };
    Object.defineProperty(navigator, "clipboard", { value: clipboard, configurable: true });
  }, mode);
}
const copies = (page: Page) => page.evaluate(() => (window as unknown as { copies: { text: string; during: string | undefined }[] }).copies);
const menuItems = (page: Page) => page.$$eval("#handoff-menu [role=menuitem]", (els) => els.map((el) => el.textContent!.replace(/\s+/g, " ").trim()));
const focusedText = (page: Page) => page.evaluate(() => document.activeElement?.textContent?.replace(/\s+/g, " ").trim());
const preview = (page: Page) => page.$eval("#handoff-preview", (el) => el.textContent!);
/** The Handoff history's rows, newest first: Form and Project (Copied is a time). */
const historyRows = (page: Page) => page.$$eval("tr[data-handoff]", (trs) => trs.map((tr) => [...tr.querySelectorAll("td")].slice(1).map((td) => td.textContent!.trim())));
const toastText = (page: Page) => page.$eval(".hh-toast-region", (el) => el.textContent ?? "").catch(() => "");
const statusWord = (page: Page) => page.$eval(".hh-page-head .hh-badge", (el) => el.textContent!.trim());
/** The agent command a Handoff copies for `markdown`: any fresh SPARK_ delimiter, the markdown byte for byte. */
function commandFor(agent: string, markdown: string): RegExp {
  const literal = markdown.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${agent} "\\$\\(cat <<'(SPARK_[0-9a-z]{6})'\\n${literal}\\n\\1\\n\\)"$`);
}
async function openMenu(page: Page): Promise<void> {
  await page.click("#handoff-btn");
  await page.waitForSelector("#handoff-menu");
}
async function chooseItem(page: Page, label: string): Promise<void> {
  const item = await page.waitForSelector(`xpath/.//*[@id='handoff-menu']/button[starts-with(normalize-space(.), '${label}')]`);
  await item!.click();
}

function writeProjects(roots: string[]): void {
  writeFileSync(join(home, "projects.json"), JSON.stringify({ projects: roots.map((root) => ({ root, committed: false })) }));
}

async function captured(body: { title: string; note?: string; project?: string }): Promise<{ id: string }> {
  const res = await fetch(`${url}/cc/sparks`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  expect(res.status).toBe(201);
  return res.json();
}

let url = "";
let home = "";
let db: Database;
let stopServer: () => void = () => {};
let browser: Browser | undefined;
const previousHome = process.env.HERMES_HUB_HOME;

describe.skipIf(!enabled)("Sparks (Chrome)", () => {
  beforeAll(async () => {
    home = mkdtempSync(join(tmpdir(), "hermes-sparks-browser-"));
    process.env.HERMES_HUB_HOME = home;
    writeProjects([PROJECT]);
    db = new Database(":memory:", { strict: true });
    migrate(db);
    const port = freePort();
    url = `http://127.0.0.1:${port}`;
    const server = await startServer(new Engine(db, url), port);
    stopServer = () => void server.stop(true);
    // Two pages stay live side by side: a background page keeps its timers and rendering.
    browser = await puppeteer.launch({
      executablePath: CHROME,
      headless: true,
      args: ["--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows"],
    });
  });

  afterAll(async () => {
    await browser?.close();
    stopServer();
    rmSync(home, { recursive: true, force: true });
    if (previousHome === undefined) delete process.env.HERMES_HUB_HOME;
    else process.env.HERMES_HUB_HOME = previousHome;
  });

  test(
    "capture on /sparks: the row appears at the top and counts in the nav, and it opens the Spark page",
    async () => {
      const page = await browser!.newPage();
      await page.setViewport({ width: 1440, height: 900 });
      await page.goto(`${url}/sparks`, { waitUntil: "load" });

      // Empty: the words, the capture field focused, the nav entry current with 0 Captured.
      await page.waitForFunction(() => document.body.textContent!.includes("No Sparks yet."));
      expect(await page.evaluate(() => document.activeElement?.id)).toBe("cap-title");
      expect(await page.title()).toBe("Sparks · Hermes Hub");
      expect(await page.$eval('#side-nav a[href="/sparks"]', (a) => a.getAttribute("aria-current"))).toBe("page");
      await page.waitForFunction(() => document.querySelector('#side-nav a[href="/sparks"] .hh-side-nav-count')?.textContent?.trim() === "0 Captured");
      expect(await axe(page)).toEqual([]);

      // A Spark captured elsewhere earlier (with a note and project) is in the list once the page loads.
      const earlier = await fetch(`${url}/cc/sparks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Offline mode for practice tests", note: "Kids lose signal.\n\n- Cache the **next 3** tests", project: PROJECT }),
      });
      expect(earlier.status).toBe(201);
      const earlierId: string = (await earlier.json()).id;
      await page.reload({ waitUntil: "load" });
      await page.waitForSelector(`li[data-spark="${earlierId}"]`);
      expect(await navCount(page)).toBe("1 Captured");

      // Enter captures: the new Spark lands at the top as Captured, the field clears and keeps focus, the nav counts it.
      await page.click("#cap-title");
      await page.type("#cap-title", "Group Feed Rounds by project");
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.querySelectorAll("li[data-spark]").length === 2);
      expect(await page.$$eval("li[data-spark] .hh-spark-card-title", (hs) => hs.map((h) => h.textContent!.trim()))).toEqual([
        "Group Feed Rounds by project",
        "Offline mode for practice tests",
      ]);
      expect(await page.$eval("li[data-spark]:first-child .hh-badge", (el) => el.textContent!.trim())).toBe("Captured");
      const second = await page.$eval(`li[data-spark="${earlierId}"]`, (li) => [li.querySelector(".hh-spark-card-note")!.textContent, li.textContent]);
      expect(second[0]).toBe("Kids lose signal. · Cache the next 3 tests");
      expect(second[1]).toContain("naplango");
      expect(await page.$eval("#cap-title", (el) => (el as HTMLInputElement).value)).toBe("");
      expect(await page.evaluate(() => document.activeElement?.id)).toBe("cap-title");
      expect(await navCount(page)).toBe("2 Captured");
      expect(await page.$eval(".hh-page-head [role=status]", (el) => el.textContent)).toContain("2 Sparks · 2 Captured");
      expect(await axe(page)).toEqual([]);

      // An empty title is refused in place, nothing captured.
      await page.keyboard.press("Enter");
      await page.waitForSelector("#cap-err");
      expect(await page.$$eval("li[data-spark]", (lis) => lis.length)).toBe(2);

      // The card opens the Spark page: breadcrumbs, title, status word, times, "No note", no project.
      await page.click("li[data-spark]:first-child a.hh-link");
      await page.waitForSelector("#spark-note-h");
      const newId = new URL(page.url()).pathname.split("/").at(-1)!;
      expect(newId).toMatch(/^sp_[0-9a-z]{12}$/);
      expect(await page.$eval(".hh-breadcrumbs", (el) => [...el.querySelectorAll("li")].map((li) => li.textContent!.trim()))).toEqual([
        "Sparks",
        "Group Feed Rounds by project",
      ]);
      expect(await page.$eval("#spark-h", (el) => el.textContent)).toBe("Group Feed Rounds by project");
      expect(await page.$eval(".hh-page-head .hh-badge", (el) => el.textContent!.trim())).toBe("Captured");
      const facts = await page.$eval(".hh-dl", (dl) => [...dl.querySelectorAll("dt")].map((dt) => [dt.textContent, dt.nextElementSibling!.textContent!.trim()]));
      expect(Object.fromEntries(facts)).toMatchObject({ Status: "Captured", Handoffs: "0" });
      expect(await selectedProject(page)).toBe("No project");
      expect(Object.fromEntries(facts).Captured).toMatch(/\d\d:\d\d/);
      expect(Object.fromEntries(facts).Updated).toMatch(/\d\d:\d\d/);
      expect(await page.$eval("[aria-labelledby=spark-note-h]", (el) => el.textContent)).toContain("No note");
      expect(await page.title()).toBe("Spark · Hermes Hub");
      expect(await page.$eval('#side-nav a[href="/sparks"]', (a) => a.getAttribute("aria-current"))).toBe("page");
      expect(await axe(page)).toEqual([]);

      // The earlier Spark's page renders its note as markdown and shows the project's folder and root.
      await page.goto(`${url}/sparks/${earlierId}`, { waitUntil: "load" });
      await page.waitForSelector("#spark-note-h");
      expect(await page.$eval("[aria-labelledby=spark-note-h] .hh-prose strong", (el) => el.textContent)).toBe("next 3");
      expect(await page.$eval("[aria-labelledby=spark-note-h] .hh-prose li", (el) => el.textContent)).toBe("Cache the next 3 tests");
      await page.waitForFunction(() => document.querySelectorAll("#spark-project option").length === 2);
      expect(await selectedProject(page)).toBe("naplango");
      expect(await page.$eval("#spark-project-hint", (el) => el.textContent)).toBe(PROJECT);
      expect(await axe(page)).toEqual([]);

      // The breadcrumb leads back to the list.
      await page.click(".hh-breadcrumbs a");
      await page.waitForSelector("li[data-spark]");
      expect(new URL(page.url()).pathname).toBe("/sparks");
      await page.close();
    },
    60_000,
  );

  test(
    "Cards | Projects | Table: Cards by default, empty facts left out, the whole card opens the Spark, Projects groups, Table survives a reload",
    async () => {
      const bare = await captured({ title: "Card view default check" });
      const full = await captured({ title: "Card with a project", note: "First line\n\n- item **one**\n- item two", project: PROJECT });
      const page = await browser!.newPage();
      try {
        await page.setViewport({ width: 1440, height: 900 });
        await page.goto(`${url}/sparks`, { waitUntil: "load" });
        await page.waitForSelector(`li[data-spark="${bare.id}"]`);
        const pressed = () => page.$$eval(".hh-spark-view button", (bs) => bs.map((b) => [b.textContent!.trim(), b.getAttribute("aria-pressed")]));
        expect(await pressed()).toEqual([
          ["Cards", "true"],
          ["Projects", "false"],
          ["Table", "false"],
        ]);
        expect(await page.$("tr[data-spark]")).toBeNull();

        // A card leaves out what a Spark does not have: no "No project", no "No Handoff yet", no note line.
        const card = (id: string) =>
          page.$eval(`li[data-spark="${id}"]`, (li) => ({ note: li.querySelector(".hh-spark-card-note")?.textContent ?? null, text: li.textContent! }));
        const b = await card(bare.id);
        expect(b.note).toBeNull();
        expect(b.text).toContain("Captured today");
        for (const absent of ["No project", "No Handoff yet", "Last Handoff"]) expect(b.text).not.toContain(absent);
        const f = await card(full.id);
        expect(f.note).toBe("First line · item one · item two");
        expect(f.text).toContain("naplango");
        expect(await axe(page)).toEqual([]);

        // The whole card is the link: a click in its corner, away from the title, opens the Spark.
        const box = (await (await page.$(`li[data-spark="${full.id}"]`))!.boundingBox())!;
        await page.mouse.click(box.x + box.width - 8, box.y + box.height - 8);
        await page.waitForFunction((id) => location.pathname === `/sparks/${id}`, {}, full.id);
        await page.goBack();

        // The title link is the card's one tab stop; Enter on it opens the Spark.
        await page.waitForSelector(`li[data-spark="${bare.id}"]`);
        expect(await page.$$eval(`li[data-spark="${bare.id}"] :is(a, button, [tabindex])`, (els) => els.length)).toBe(1);
        await page.focus(`li[data-spark="${bare.id}"] a`);
        await page.keyboard.press("Enter");
        await page.waitForFunction((id) => location.pathname === `/sparks/${id}`, {}, bare.id);
        await page.goBack();

        // Projects: one group per project in use, roots A–Z with No project last; a grouped card leaves out its project.
        await (await page.waitForSelector("xpath/.//*[contains(@class, 'hh-spark-view')]/button[normalize-space(.)='Projects']"))!.click();
        await page.waitForSelector(`section[data-spark-project="none"] li[data-spark="${bare.id}"]`);
        const groups = await page.$$eval("section[data-spark-project]", (ss) =>
          ss.map((s) => ({ project: s.getAttribute("data-spark-project"), head: s.querySelector("h2")!.textContent!, ids: [...s.querySelectorAll("li[data-spark]")].map((li) => li.getAttribute("data-spark")) })),
        );
        expect(groups.at(-1)!.project).toBe("none");
        expect(groups.map((g) => g.project)).toEqual([...groups.map((g) => g.project).slice(0, -1).sort(), "none"]);
        const mine = groups.find((g) => g.project === PROJECT)!;
        expect(mine.ids).toContain(full.id);
        expect(mine.head).toMatch(/^naplango · \d+ Sparks?$/);
        expect(groups.flatMap((g) => g.ids).filter((id) => id === full.id)).toHaveLength(1);
        expect(await page.$eval(`li[data-spark="${full.id}"]`, (li) => li.querySelector("h3") !== null && !li.querySelector(".hh-spark-card-fact[title]"))).toBe(true);
        expect(await axe(page)).toEqual([]);

        // Table: the compact rows with their empty words, kept across a reload.
        await (await page.waitForSelector("xpath/.//*[contains(@class, 'hh-spark-view')]/button[normalize-space(.)='Table']"))!.click();
        await page.waitForSelector(`tr[data-spark="${bare.id}"]`);
        expect(await page.$("li[data-spark]")).toBeNull();
        const cells = await page.$$eval(`tr[data-spark="${bare.id}"] td`, (tds) => tds.map((td) => td.textContent!.trim()));
        expect(cells.slice(1, 4)).toEqual(["No project", "Captured", "No Handoff yet"]);
        expect(await axe(page)).toEqual([]);
        await page.reload({ waitUntil: "load" });
        await page.waitForSelector(`tr[data-spark="${bare.id}"]`);
        expect(await pressed()).toEqual([
          ["Cards", "false"],
          ["Projects", "false"],
          ["Table", "true"],
        ]);
      } finally {
        await page.evaluate(() => localStorage.removeItem("hermes-hub.sparks-view"));
        await page.close();
      }
    },
    60_000,
  );

  test(
    "an unknown Spark id shows Not found with a link to Sparks",
    async () => {
      const page = await browser!.newPage();
      await page.goto(`${url}/sparks/sp_000000000000`, { waitUntil: "load" });
      await page.waitForFunction(() => document.body.textContent!.includes("No Spark sp_000000000000 on this Hub"));
      expect(await page.$eval("#spark-h", (el) => el.textContent)).toBe("Not found");
      expect(await page.$eval("main a.hh-link[href='/sparks']", (a) => a.textContent)).toBeTruthy();
      expect(await axe(page)).toEqual([]);
      await page.close();
    },
    30_000,
  );

  test(
    "edit the title and note, change the project, Drop, Restore and Delete: two pages stay in step",
    async () => {
      writeProjects([PROJECT, OTHER]);
      const spark = await captured({ title: "Weekly mileage chart", note: "First note", project: PROJECT });
      const [one, two] = [await browser!.newPage(), await browser!.newPage()];
      for (const page of [one, two]) {
        await page.setViewport({ width: 1440, height: 900 });
        await page.goto(`${url}/sparks/${spark.id}`, { waitUntil: "load" });
        await page.waitForSelector("#spark-note-edit");
        await page.waitForFunction(() => document.querySelector(".hh-connection")?.textContent?.includes("Live"), { polling: 100 });
      }
      const captured0 = Number((await navCount(two)).split(" ")[0]);

      // The title, edited in place on one page: Enter saves, the other page follows.
      await one.bringToFront();
      await one.click("#spark-title-edit");
      await one.waitForSelector("#spark-title");
      expect(await one.evaluate(() => document.activeElement?.id)).toBe("spark-title");
      await one.$eval("#spark-title", (el) => (el as HTMLInputElement).select());
      await one.type("#spark-title", "Weekly mileage heatmap");
      await one.keyboard.press("Enter");
      await one.waitForFunction(() => document.querySelector("#spark-h:not(.hh-visually-hidden)")?.textContent === "Weekly mileage heatmap", { polling: 100 });
      await two.waitForFunction(() => document.querySelector("#spark-h")?.textContent === "Weekly mileage heatmap", { polling: 100 });
      // Esc cancels a title edit.
      await one.click("#spark-title-edit");
      await one.waitForSelector("#spark-title");
      await one.type("#spark-title", " not kept");
      await one.keyboard.press("Escape");
      await one.waitForSelector("#spark-title-edit");
      expect(await one.$eval("#spark-h", (el) => el.textContent)).toBe("Weekly mileage heatmap");

      // Page two starts editing the note; page one edits and saves it with ⌘↵ (Ctrl+Enter here).
      await two.bringToFront();
      await two.click("#spark-note-edit");
      await two.waitForSelector("#spark-note");
      await two.type("#spark-note", " · draft on two");
      await one.bringToFront();
      await one.click("#spark-note-edit");
      await one.waitForSelector("#spark-note");
      expect(await one.evaluate(() => document.activeElement?.id)).toBe("spark-note");
      expect(await axe(one)).toEqual([]);
      await one.$eval("#spark-note", (el) => (el as HTMLTextAreaElement).select());
      await one.type("#spark-note", "## Shape\n\n- **by week**");
      await one.keyboard.down("Control");
      await one.keyboard.press("Enter");
      await one.keyboard.up("Control");
      await one.waitForSelector("[aria-labelledby=spark-note-h] .hh-prose strong");
      expect(await one.$eval("[aria-labelledby=spark-note-h] .hh-prose li strong", (el) => el.textContent)).toBe("by week");
      expect(await one.evaluate(() => document.activeElement?.id)).toBe("spark-note-edit");

      // Page two keeps its draft and says the note changed elsewhere; Reload takes the saved note.
      await two.bringToFront();
      await two.waitForFunction(() => document.body.textContent!.includes("Changed on another device"), { polling: 100 });
      expect(await two.$eval("#spark-note", (el) => (el as HTMLTextAreaElement).value)).toBe("First note · draft on two");
      expect(await axe(two)).toEqual([]);
      const reload = await two.$$("xpath/.//button[contains(., 'Reload')]");
      await reload[0]!.click();
      await two.waitForFunction(() => !document.body.textContent!.includes("Changed on another device"), { polling: 100 });
      expect(await two.$eval("#spark-note", (el) => (el as HTMLTextAreaElement).value)).toBe("## Shape\n\n- **by week**");
      // Esc cancels the note edit, leaving the saved note rendered.
      await two.focus("#spark-note");
      await two.type("#spark-note", " unsaved");
      await two.keyboard.press("Escape");
      await two.waitForSelector("[aria-labelledby=spark-note-h] .hh-prose strong");
      expect(await two.$("#spark-note")).toBeNull();

      // The project select: the root under it; another project; a root that left projects.json.
      await one.bringToFront();
      await one.waitForFunction(() => document.querySelectorAll("#spark-project option").length === 3, { polling: 100 });
      await one.select("#spark-project", OTHER);
      await two.waitForFunction((root) => document.querySelector("#spark-project-hint")?.textContent === root, { polling: 100 }, OTHER);
      expect(await selectedProject(two)).toBe("hermes-hub");
      writeProjects([PROJECT]);
      await two.bringToFront();
      await two.reload({ waitUntil: "load" });
      await two.waitForFunction(() => document.querySelector("#spark-project option:checked")?.textContent?.includes("not in projects.json"), { polling: 100 });
      expect(await selectedProject(two)).toBe("hermes-hub · not in projects.json");
      expect(await two.$eval("#spark-project-hint", (el) => el.textContent)).toBe(`${OTHER} · not in projects.json`);
      expect(await axe(two)).toEqual([]);
      await two.waitForFunction(() => document.querySelector(".hh-connection")?.textContent?.includes("Live"), { polling: 100 });

      // Drop on one: both pages read Dropped and read-only, with Restore and Delete…; the nav count drops.
      await one.bringToFront();
      await clickButton(one, "Drop");
      for (const page of [one, two]) {
        await page.waitForFunction(() => document.querySelector(".hh-page-head .hh-badge")?.textContent?.trim() === "Dropped", { polling: 100 });
        expect(await page.$("#spark-title-edit")).toBeNull();
        expect(await page.$("#spark-note-edit")).toBeNull();
        expect(await page.$eval("#spark-project", (el) => (el as HTMLSelectElement).disabled)).toBe(true);
        expect(await buttons(page)).toEqual(["Restore", "Delete…"]);
      }
      await two.waitForFunction((n) => document.querySelector('#side-nav a[href="/sparks"] .hh-side-nav-count')?.textContent?.trim() === `${n} Captured`, { polling: 100 }, captured0 - 1);
      expect(await axe(one)).toEqual([]);

      // Restore on two: Captured again on both.
      await two.bringToFront();
      await clickButton(two, "Restore");
      for (const page of [one, two]) {
        await page.waitForFunction(() => document.querySelector(".hh-page-head .hh-badge")?.textContent?.trim() === "Captured", { polling: 100 });
        expect(await buttons(page)).toEqual(["Handoff", "Drop"]);
      }
      await one.waitForFunction((n) => document.querySelector('#side-nav a[href="/sparks"] .hh-side-nav-count')?.textContent?.trim() === `${n} Captured`, { polling: 100 }, captured0);

      // Delete…: the alert dialog with Keep Spark focused; Esc keeps it; Delete Spark removes it and goes back to Sparks.
      await one.bringToFront();
      await clickButton(one, "Drop");
      await one.waitForFunction(() => document.querySelector(".hh-page-head .hh-badge")?.textContent?.trim() === "Dropped", { polling: 100 });
      await clickButton(one, "Delete…");
      await one.waitForSelector("dialog[open][role=alertdialog]");
      expect(await one.$eval("#spark-delete-h", (el) => el.textContent)).toBe("Delete Weekly mileage heatmap?");
      expect(await one.$eval("#spark-delete-d", (el) => el.textContent)).toBe("It and its Handoff history are removed from this Hub.");
      expect(await one.evaluate(() => document.activeElement?.textContent?.trim())).toBe("Keep Spark");
      expect(await axe(one)).toEqual([]);
      await one.keyboard.press("Escape");
      await one.waitForFunction(() => !document.querySelector("dialog[open]"), { polling: 100 });
      expect(await one.evaluate(() => document.activeElement?.textContent?.trim())).toBe("Delete…");
      await clickButton(one, "Delete…");
      await one.waitForSelector("dialog[open][role=alertdialog]");
      await clickButton(one, "Delete Spark");
      await one.waitForFunction(() => location.pathname === "/sparks", { polling: 100 });
      await one.waitForSelector("li[data-spark], .hh-empty-state");
      expect(await one.$(`[data-spark="${spark.id}"]`)).toBeNull();

      // Page two, still open on the Spark, shows Not found.
      await two.waitForFunction((id) => document.body.textContent!.includes(`No Spark ${id} on this Hub`), { polling: 100 }, spark.id);
      expect(await two.$eval("#spark-h", (el) => el.textContent)).toBe("Not found");
      await one.close();
      await two.close();
    },
    90_000,
  );

  test(
    "a Handed off Spark offers Set back to Captured and Drop; its Handoff history stays",
    async () => {
      const spark = await captured({ title: "Group Feed Rounds by project" });
      db.query(
        "INSERT INTO spark_handoffs (spark_id, at, form, agent, title, note, project) SELECT id, '2026-12-16T09:00:00.000Z', 'markdown', NULL, title, note, project FROM sparks WHERE id = ?",
      ).run(spark.id);
      db.query("UPDATE sparks SET status = 'handed_off' WHERE id = ?").run(spark.id);
      const page = await browser!.newPage();
      await page.setViewport({ width: 1440, height: 900 });
      await page.goto(`${url}/sparks/${spark.id}`, { waitUntil: "load" });
      await page.waitForFunction(() => document.querySelector(".hh-page-head .hh-badge")?.textContent?.trim() === "Handed off");
      expect(await buttons(page)).toEqual(["Handoff", "Set back to Captured", "Drop"]);
      expect(await page.$("#spark-note-edit")).not.toBeNull();
      expect(await axe(page)).toEqual([]);
      await clickButton(page, "Set back to Captured");
      await page.waitForFunction(() => document.querySelector(".hh-page-head .hh-badge")?.textContent?.trim() === "Captured");
      expect(await buttons(page)).toEqual(["Handoff", "Drop"]);
      const facts = await page.$eval(".hh-dl", (dl) => [...dl.querySelectorAll("dt")].map((dt) => [dt.textContent, dt.nextElementSibling!.textContent!.trim()]));
      expect(Object.fromEntries(facts)).toMatchObject({ Status: "Captured", Handoffs: "1" });
      await page.close();
    },
    30_000,
  );
  test(
    "the Handoff menu: order and Last used, the preview, the clipboard written in the click, the toast, Handed off, history and snapshot",
    async () => {
      const title = "Group Feed Rounds by project";
      const note = "One column per project; it costs `$5` and \"quotes\" stay.";
      const markdown = `# ${title}\n\n${note}\n\nProject: ${PROJECT}`;
      const spark = await captured({ title, note, project: PROJECT });
      const page = await browser!.newPage();
      await page.setViewport({ width: 1440, height: 900 });
      await page.goto(`${url}/sparks/${spark.id}`, { waitUntil: "load" });
      await page.evaluate(() => localStorage.removeItem("hermes-hub.spark-last-agent"));
      await page.reload({ waitUntil: "load" });
      await page.waitForSelector("#handoff-btn");
      await page.waitForFunction(() => document.querySelector(".hh-connection")?.textContent?.includes("Live"), { polling: 100 });
      await stubClipboard(page, "ok");

      // Captured: Handoff leads the actions as the primary button; no history yet.
      expect(await buttons(page)).toEqual(["Handoff", "Drop"]);
      expect(await page.$eval("#handoff-btn", (b) => [b.getAttribute("data-variant"), b.getAttribute("aria-haspopup"), b.getAttribute("aria-expanded")])).toEqual(["primary", "menu", "false"]);
      expect(await page.$eval("[aria-labelledby=spark-hist-h]", (el) => el.textContent)).toContain("No Handoffs yet. Copy the Spark from Handoff to record the first.");

      // The menu: Claude Code, Codex, omp, then markdown; the first item focused, its exact text previewed.
      await openMenu(page);
      expect(await page.$eval("#handoff-btn", (b) => b.getAttribute("aria-expanded"))).toBe("true");
      expect(await menuItems(page)).toEqual(["Copy Claude Code command", "Copy Codex command", "Copy omp command", "Copy as markdown"]);
      await page.waitForFunction(() => document.activeElement?.getAttribute("role") === "menuitem", { polling: 100 });
      expect(await focusedText(page)).toBe("Copy Claude Code command");
      expect(await page.$eval("#handoff-preview-h", (el) => el.textContent)).toBe("Copies · Claude Code command");
      expect(await preview(page)).toMatch(commandFor("claude", markdown));
      expect(await axe(page)).toEqual([]);
      // Arrow keys move the highlight and the preview with it; Escape closes back to the button.
      await page.keyboard.press("ArrowUp");
      await page.waitForFunction(() => document.querySelector("#handoff-preview-h")?.textContent === "Copies · Markdown", { polling: 100 });
      expect(await preview(page)).toBe(markdown);
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector("#handoff-menu"), { polling: 100 });
      expect(await page.evaluate(() => document.activeElement?.id)).toBe("handoff-btn");

      // Enter on Codex copies exactly the previewed command, inside the event; the toast confirms the Handoff.
      await openMenu(page);
      await page.waitForFunction(() => document.activeElement?.getAttribute("role") === "menuitem", { polling: 100 });
      await page.keyboard.press("ArrowDown");
      await page.waitForFunction(() => document.querySelector("#handoff-preview-h")?.textContent === "Copies · Codex command", { polling: 100 });
      const codex = await preview(page);
      expect(codex).toMatch(commandFor("codex", markdown));
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.querySelector(".hh-toast-region")?.textContent?.includes("Codex command copied · Handoff recorded"), { polling: 100 });
      expect(await copies(page)).toEqual([{ text: codex, during: "click" }]);
      expect(await page.$("#handoff-menu")).toBeNull();
      expect(await page.evaluate(() => document.activeElement?.id)).toBe("handoff-btn");

      // Captured → Handed off; the history has the entry; the menu stays for another Handoff.
      await page.waitForFunction(() => document.querySelector(".hh-page-head .hh-badge")?.textContent?.trim() === "Handed off", { polling: 100 });
      expect(await buttons(page)).toEqual(["Handoff", "Set back to Captured", "Drop"]);
      await page.waitForSelector("tr[data-handoff]");
      expect(await historyRows(page)).toEqual([["Codex command", "naplango"]]);
      expect(await axe(page)).toEqual([]);

      // Again: Codex leads, marked Last used; the mouse chooses Copy as markdown.
      await openMenu(page);
      expect(await menuItems(page)).toEqual(["Copy Codex command Last used", "Copy Claude Code command", "Copy omp command", "Copy as markdown"]);
      await chooseItem(page, "Copy as markdown");
      await page.waitForFunction(() => document.querySelector(".hh-toast-region")?.textContent?.includes("Markdown copied · Handoff recorded"), { polling: 100 });
      expect((await copies(page))[1]).toEqual({ text: markdown, during: "click" });
      await page.waitForFunction(() => document.querySelectorAll("tr[data-handoff]").length === 2, { polling: 100 });
      expect(await historyRows(page)).toEqual([
        ["Markdown", "naplango"],
        ["Codex command", "naplango"],
      ]);
      expect(await page.$eval("#spark-hist-h", (el) => el.textContent)).toBe("Handoff history · 2");

      // An edit after the copies: the Codex Handoff's snapshot keeps the title and note as they were copied.
      const edited = await fetch(`${url}/cc/sparks/${spark.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Group the Feed", note: "Changed after the copies" }),
      });
      expect(edited.status).toBe(200);
      await page.waitForFunction(() => document.querySelector("#spark-h")?.textContent === "Group the Feed", { polling: 100 });
      const summary = 'tr[data-handoff="0"] + tr summary';
      expect(await page.$eval(summary, (el) => el.textContent)).toContain("Show snapshot");
      await page.click(summary);
      await page.waitForFunction((s) => document.querySelector(s)?.textContent?.includes("Hide snapshot"), { polling: 100 }, summary);
      const snapshot = await page.$eval('tr[data-handoff="0"] + tr .hh-dl', (dl) =>
        Object.fromEntries([...dl.querySelectorAll("dt")].map((dt) => [dt.textContent, dt.nextElementSibling!.textContent])),
      );
      expect(snapshot).toEqual({ Title: title, Project: PROJECT, Note: note });
      expect(await axe(page)).toEqual([]);

      // The list's card shows the last Handoff.
      await page.goto(`${url}/sparks`, { waitUntil: "load" });
      await page.waitForSelector(`li[data-spark="${spark.id}"]`);
      expect(await page.$eval(`li[data-spark="${spark.id}"] .hh-badge`, (el) => el.textContent!.trim())).toBe("Handed off");
      expect(await page.$eval(`li[data-spark="${spark.id}"] .hh-spark-card-foot`, (el) => el.textContent!.replace(/\s+/g, " "))).toContain(
        "Last Handoff · Markdown · today",
      );
      expect(await axe(page)).toEqual([]);
      await page.close();
    },
    60_000,
  );

  test(
    "a Handoff not recorded offers Retry; a refused or missing clipboard opens the copy-by-hand dialog, which records the Handoff",
    async () => {
      const spark = await captured({ title: "Offline mode" });
      const page = await browser!.newPage();
      await page.setViewport({ width: 1440, height: 900 });
      await page.goto(`${url}/sparks/${spark.id}`, { waitUntil: "load" });
      await page.waitForSelector("#handoff-btn");
      await page.waitForFunction(() => document.querySelector(".hh-connection")?.textContent?.includes("Live"), { polling: 100 });
      await stubClipboard(page, "ok");

      // The post fails: the text was copied, the toast says the Handoff was not recorded, with Retry.
      await page.setRequestInterception(true);
      const failHandoffs = (req: import("puppeteer-core").HTTPRequest) =>
        void (req.method() === "POST" && req.url().endsWith("/handoffs") ? req.abort() : req.continue());
      page.on("request", failHandoffs);
      await openMenu(page);
      await chooseItem(page, "Copy omp command");
      await page.waitForFunction(() => document.querySelector(".hh-toast-region")?.textContent?.includes("Copied, but the Handoff was not recorded"), { polling: 100 });
      expect((await copies(page)).map((c) => c.during)).toEqual(["click"]);
      expect((await copies(page))[0]!.text).toMatch(commandFor("omp", "# Offline mode"));
      expect(await statusWord(page)).toBe("Captured");
      expect(await page.$("tr[data-handoff]")).toBeNull();
      expect(await axe(page)).toEqual([]);
      page.off("request", failHandoffs);
      await page.setRequestInterception(false);
      const retry = await page.waitForSelector("xpath/.//section[contains(@class, 'hh-toast-region')]//button[normalize-space(.)='Retry']");
      await retry!.click();
      await page.waitForFunction(() => document.querySelector(".hh-toast-region")?.textContent?.includes("omp command copied · Handoff recorded"), { polling: 100 });
      await page.waitForFunction(() => document.querySelector(".hh-page-head .hh-badge")?.textContent?.trim() === "Handed off", { polling: 100 });
      expect(await historyRows(page)).toEqual([["omp command", "No project"]]);

      // The clipboard refuses: the dialog shows the exact text, selected, with the ⌘C hint and Done; the Handoff is recorded.
      await stubClipboard(page, "refuse");
      await openMenu(page);
      expect((await menuItems(page))[0]).toBe("Copy omp command Last used");
      await chooseItem(page, "Copy Claude Code command");
      await page.waitForSelector("dialog[open] #handoff-hand-text");
      const shown = await page.$eval("#handoff-hand-text", (el) => {
        const field = el as HTMLTextAreaElement;
        return { value: field.value, readOnly: field.readOnly, focused: document.activeElement === field, start: field.selectionStart, end: field.selectionEnd };
      });
      expect(shown.value).toMatch(commandFor("claude", "# Offline mode"));
      expect(shown).toMatchObject({ readOnly: true, focused: true, start: 0, end: shown.value.length });
      expect(await copies(page)).toEqual([{ text: shown.value, during: "click" }]);
      expect(await page.$eval("dialog[open]", (el) => el.textContent)).toContain("Copy it with ⌘C (or Ctrl+C)");
      expect(await page.$eval("#handoff-hand-h", (el) => el.textContent)).toBe("Copy the Claude Code command");
      await page.waitForFunction(() => document.querySelector("dialog[open]")?.textContent?.includes("Handoff recorded."), { polling: 100 });
      await page.waitForFunction(() => document.querySelectorAll("tr[data-handoff]").length === 2, { polling: 100 });
      expect((await historyRows(page))[0]).toEqual(["Claude Code command", "No project"]);
      expect(await toastText(page)).not.toContain("Claude Code command copied");
      expect(await axe(page)).toEqual([]);
      await clickButton(page, "Done");
      await page.waitForFunction(() => !document.querySelector("dialog[open]"), { polling: 100 });
      expect(await page.evaluate(() => document.activeElement?.id)).toBe("handoff-btn");

      // No clipboard at all (plain HTTP on another device): the same dialog, here for markdown; Escape closes it.
      await stubClipboard(page, "missing");
      await openMenu(page);
      await page.waitForFunction(() => document.activeElement?.getAttribute("role") === "menuitem", { polling: 100 });
      await page.keyboard.press("End");
      await page.waitForFunction(() => document.activeElement?.textContent?.includes("Copy as markdown"), { polling: 100 });
      await page.keyboard.press("Enter");
      await page.waitForSelector("dialog[open] #handoff-hand-text");
      expect(await page.$eval("#handoff-hand-text", (el) => (el as HTMLTextAreaElement).value)).toBe("# Offline mode");
      await page.waitForFunction(() => document.querySelectorAll("tr[data-handoff]").length === 3, { polling: 100 });
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector("dialog[open]"), { polling: 100 });
      expect(await page.evaluate(() => document.activeElement?.id)).toBe("handoff-btn");
      await page.close();
    },
    60_000,
  );

  test(
    "a Dropped Spark has no Handoff menu; its empty history says to restore it",
    async () => {
      const spark = await captured({ title: "Set aside for now" });
      const dropped = await fetch(`${url}/cc/sparks/${spark.id}/status`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ to: "dropped" }) });
      expect(dropped.status).toBe(200);
      const page = await browser!.newPage();
      await page.setViewport({ width: 1440, height: 900 });
      await page.goto(`${url}/sparks/${spark.id}`, { waitUntil: "load" });
      await page.waitForFunction(() => document.querySelector(".hh-page-head .hh-badge")?.textContent?.trim() === "Dropped");
      expect(await page.$("#handoff-btn")).toBeNull();
      expect(await buttons(page)).toEqual(["Restore", "Delete…"]);
      expect(await page.$eval("[aria-labelledby=spark-hist-h]", (el) => el.textContent)).toContain("Restore the Spark to hand it off.");
      expect(await axe(page)).toEqual([]);
      await clickButton(page, "Restore");
      await page.waitForSelector("#handoff-btn");
      expect(await page.$eval("[aria-labelledby=spark-hist-h]", (el) => el.textContent)).toContain("No Handoffs yet. Copy the Spark from Handoff to record the first.");
      await page.close();
    },
    30_000,
  );

  test(
    "quick capture: i on the Feed captures a Spark with a note and project, focus returns, Open goes to it, Esc cancels",
    async () => {
      writeProjects([PROJECT, OTHER]);
      const page = await browser!.newPage();
      await page.setViewport({ width: 1440, height: 900 });
      await page.goto(`${url}/`, { waitUntil: "load" });
      await page.waitForFunction(() => /\d+ Captured/.test(document.querySelector('#side-nav a[href="/sparks"] .hh-side-nav-count')?.textContent ?? ""));
      const before = Number((await navCount(page)).split(" ")[0]);
      const open = () => page.$eval("#capture", (d) => (d as HTMLDialogElement).open);

      // The key map lists i.
      expect(await page.$eval("dialog[aria-labelledby=keymap-h]", (d) => d.textContent)).toContain("Capture a Spark, from any page");

      // i opens it with the title focused; axe is clean with it open.
      await page.focus('#side-nav a[href="/log"]');
      await page.keyboard.press("i");
      await page.waitForFunction(() => (document.getElementById("capture") as HTMLDialogElement).open);
      expect(await page.evaluate(() => document.activeElement?.id)).toBe("capture-title");
      await page.waitForFunction(() => document.querySelectorAll("#capture-project option").length === 3);
      expect(await axe(page)).toEqual([]);

      // An empty title is refused in place.
      await page.keyboard.press("Enter");
      await page.waitForSelector("#capture-err");
      expect(await open()).toBe(true);
      expect(await page.$eval("#capture-title", (el) => el.getAttribute("aria-invalid"))).toBe("true");

      // Title, a markdown note, a project; ⌘↵ from the note captures.
      await page.type("#capture-title", "Pin a Round to the top of the Feed");
      await page.type("#capture-note", "Keep the **one** I care about in view.");
      await page.select("#capture-project", OTHER);
      expect(await page.$eval("#capture-project-hint", (el) => el.textContent)).toBe(OTHER);
      await page.focus("#capture-note");
      await page.keyboard.down("Meta");
      await page.keyboard.press("Enter");
      await page.keyboard.up("Meta");
      await page.waitForFunction(() => !(document.getElementById("capture") as HTMLDialogElement).open);

      // Focus is back on the link; the toast offers Open; the nav counts it at once.
      expect(await page.evaluate(() => document.activeElement?.getAttribute("href"))).toBe("/log");
      await page.waitForFunction(() => document.querySelector(".hh-toast-region")?.textContent?.includes("Spark captured"));
      expect(await navCount(page)).toBe(`${before + 1} Captured`);
      const list = (await (await fetch(`${url}/cc/sparks`)).json()) as { sparks: { id: string; title: string; note: string; project: string | null }[] };
      const spark = list.sparks[0]!;
      expect(spark).toMatchObject({ title: "Pin a Round to the top of the Feed", note: "Keep the **one** I care about in view.", project: OTHER });

      // Opened again, the fields are empty; Esc cancels and captures nothing.
      await page.keyboard.press("i");
      await page.waitForFunction(() => (document.getElementById("capture") as HTMLDialogElement).open);
      expect(await page.$eval("#capture-title", (el) => (el as HTMLInputElement).value)).toBe("");
      expect(await page.$eval("#capture-note", (el) => (el as HTMLTextAreaElement).value)).toBe("");
      expect(await page.$$("#capture-err")).toHaveLength(0);
      await page.type("#capture-title", "Never mind");
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !(document.getElementById("capture") as HTMLDialogElement).open);
      expect(await page.evaluate(() => document.activeElement?.getAttribute("href"))).toBe("/log");
      expect(((await (await fetch(`${url}/cc/sparks`)).json()) as { sparks: unknown[] }).sparks).toHaveLength(list.sparks.length);

      // The toast's Open goes to the Spark page.
      await clickButton(page, "Open");
      await page.waitForSelector("#spark-note-h");
      expect(new URL(page.url()).pathname).toBe(`/sparks/${spark.id}`);
      expect(await page.$eval("#spark-h", (el) => el.textContent)).toBe("Pin a Round to the top of the Feed");

      // i typed into a text field just types.
      await page.goto(`${url}/sparks`, { waitUntil: "load" });
      await page.waitForSelector("#cap-title");
      await page.click("#cap-title");
      await page.keyboard.type("ink");
      expect(await page.$eval("#cap-title", (el) => (el as HTMLInputElement).value)).toBe("ink");
      expect(await open()).toBe(false);
      await page.close();
      writeProjects([PROJECT]);
    },
    60_000,
  );

  test(
    "quick capture: with single-key shortcuts off, i opens nothing",
    async () => {
      const put = (shortcuts: boolean) => fetch(`${url}/cc/settings`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ shortcuts }) });
      expect((await put(false)).status).toBe(200);
      const page = await browser!.newPage();
      try {
        await page.goto(`${url}/`, { waitUntil: "load" });
        await page.waitForFunction(() => document.querySelector("dialog[aria-labelledby=keymap-h]")?.textContent?.includes("Single-key shortcuts are off"));
        await page.keyboard.press("i");
        await new Promise((r) => setTimeout(r, 200));
        expect(await page.$eval("#capture", (d) => (d as HTMLDialogElement).open)).toBe(false);
      } finally {
        await page.close();
        await put(true);
      }
    },
    30_000,
  );
  test(
    "list filters: Dropped hidden by default, the Dropped chip shows it, search marks matches, the URL keeps the filters, Clear filters",
    async () => {
      const kept = await captured({ title: "Zebra crossing filter", note: "Stripes for every quokka on the page", project: PROJECT });
      const gone = await captured({ title: "Quokka dashboard" });
      expect((await fetch(`${url}/cc/sparks/${gone.id}/status`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ to: "dropped" }) })).status).toBe(200);
      const page = await browser!.newPage();
      try {
        await page.setViewport({ width: 1440, height: 900 });
        await page.goto(`${url}/sparks`, { waitUntil: "load" });
        await page.waitForSelector(`li[data-spark="${kept.id}"]`);
        const dropped = "xpath/.//*[@role='group' and @aria-labelledby='f-status']/button[contains(., 'Dropped')]";
        expect(await page.$(`li[data-spark="${gone.id}"]`)).toBeNull();
        expect(await (await page.waitForSelector(dropped))!.evaluate((b) => b.getAttribute("aria-pressed"))).toBe("false");

        await (await page.waitForSelector(dropped))!.click();
        await page.waitForSelector(`li[data-spark="${gone.id}"]`);
        expect(new URL(page.url()).searchParams.getAll("status")).toEqual(["captured", "handed_off", "dropped"]);

        await page.type("#sparks-search", "quokka");
        await page.waitForFunction(() => document.querySelectorAll("li[data-spark]").length === 2);
        expect(await page.$$eval("li[data-spark] mark.hh-match", (ms) => ms.map((m) => m.textContent))).toEqual(["Quokka", "quokka"]);
        expect(await page.$eval(".hh-filter-tray-actions [role=status]", (el) => el.textContent)).toMatch(/^Showing 2 of \d+$/);
        expect(new URL(page.url()).searchParams.get("q")).toBe("quokka");
        expect(await axe(page)).toEqual([]);

        // Reload and Back from a Spark page keep the filters.
        await page.reload({ waitUntil: "load" });
        await page.waitForFunction(() => document.querySelectorAll("li[data-spark] mark.hh-match").length === 2);
        expect(await page.$eval("#sparks-search", (el) => (el as HTMLInputElement).value)).toBe("quokka");
        await page.click(`li[data-spark="${kept.id}"] a`);
        await page.waitForFunction(() => location.pathname.startsWith("/sparks/sp_"));
        await page.goBack();
        await page.waitForFunction(() => document.querySelectorAll("li[data-spark] mark.hh-match").length === 2);
        expect(await (await page.waitForSelector(dropped))!.evaluate((b) => b.getAttribute("aria-pressed"))).toBe("true");

        // Filtered empty, distinct from No Sparks yet, and Clear filters back to the default.
        await page.click("#sparks-search", { count: 3 });
        await page.type("#sparks-search", '"(NEAR nomatch*');
        await page.waitForFunction(() => document.body.textContent!.includes("No Sparks match"));
        expect(await page.$eval(".hh-filter-tray-actions [role=status]", (el) => el.textContent)).toBe("No Sparks match · Clear filters");
        expect(await page.evaluate(() => document.body.textContent!.includes("No Sparks yet."))).toBe(false);
        expect(await axe(page)).toEqual([]);
        await page.click(".hh-empty-state button");
        await page.waitForSelector(`li[data-spark="${kept.id}"]`);
        expect(await page.$(`li[data-spark="${gone.id}"]`)).toBeNull();
        expect(await page.$eval("#sparks-search", (el) => (el as HTMLInputElement).value)).toBe("");
        await page.waitForFunction(() => location.search === "");
      } finally {
        await page.close();
      }
    },
    60_000,
  );
});
