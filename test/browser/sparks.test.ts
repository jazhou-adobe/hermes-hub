/**
 * Sparks in Chrome (sparks spec; issues #79, #80): the empty /sparks with the capture field focused,
 * Enter capturing a Spark that appears at the top as Captured and counts in the side nav, a row
 * opening the Spark page (breadcrumbs, status, times, rendered note, project), Not found; the title
 * edited in place, the note editor (⌘↵, Esc, "Changed on another device"), the project select, Drop,
 * Restore, Set back to Captured and Delete with two pages in step; and axe on each page.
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
      await page.waitForSelector(`tr[data-spark="${earlierId}"]`);
      expect(await navCount(page)).toBe("1 Captured");

      // Enter captures: the new Spark lands at the top as Captured, the field clears and keeps focus, the nav counts it.
      await page.click("#cap-title");
      await page.type("#cap-title", "Group Feed Rounds by project");
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.querySelectorAll("tbody tr[data-spark]").length === 2);
      expect(await page.$$eval("tbody tr[data-spark] td:first-child", (tds) => tds.map((td) => td.textContent!.trim()))).toEqual([
        "Group Feed Rounds by project",
        "Offline mode for practice tests",
      ]);
      const first = await page.$$eval("tbody tr[data-spark]:first-child td", (tds) => tds.map((td) => td.textContent!.trim()));
      expect(first.slice(1, 4)).toEqual(["No project", "Captured", "No Handoff yet"]);
      const second = await page.$$eval(`tr[data-spark="${earlierId}"] td`, (tds) => tds.map((td) => td.textContent!.trim()));
      expect(second[1]).toBe("naplango");
      expect(await page.$eval("#cap-title", (el) => (el as HTMLInputElement).value)).toBe("");
      expect(await page.evaluate(() => document.activeElement?.id)).toBe("cap-title");
      expect(await navCount(page)).toBe("2 Captured");
      expect(await page.$eval(".hh-page-head [role=status]", (el) => el.textContent)).toContain("2 Sparks · 2 Captured");
      expect(await axe(page)).toEqual([]);

      // An empty title is refused in place, nothing captured.
      await page.keyboard.press("Enter");
      await page.waitForSelector("#cap-err");
      expect(await page.$$eval("tbody tr[data-spark]", (trs) => trs.length)).toBe(2);

      // The row opens the Spark page: breadcrumbs, title, status word, times, "No note", no project.
      await page.click("tbody tr[data-spark]:first-child a.hh-link");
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
      await page.waitForSelector("tbody tr[data-spark]");
      expect(new URL(page.url()).pathname).toBe("/sparks");
      await page.close();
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
        expect(await buttons(page)).toEqual(["Drop"]);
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
      await one.waitForSelector("tbody tr[data-spark], .hh-empty-state");
      expect(await one.$(`tr[data-spark="${spark.id}"]`)).toBeNull();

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
      expect(await buttons(page)).toEqual(["Set back to Captured", "Drop"]);
      expect(await page.$("#spark-note-edit")).not.toBeNull();
      expect(await axe(page)).toEqual([]);
      await clickButton(page, "Set back to Captured");
      await page.waitForFunction(() => document.querySelector(".hh-page-head .hh-badge")?.textContent?.trim() === "Captured");
      expect(await buttons(page)).toEqual(["Drop"]);
      const facts = await page.$eval(".hh-dl", (dl) => [...dl.querySelectorAll("dt")].map((dt) => [dt.textContent, dt.nextElementSibling!.textContent!.trim()]));
      expect(Object.fromEntries(facts)).toMatchObject({ Status: "Captured", Handoffs: "1" });
      await page.close();
    },
    30_000,
  );
});
