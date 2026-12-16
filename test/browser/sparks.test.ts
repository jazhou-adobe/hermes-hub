/**
 * Sparks S1 in Chrome (sparks spec; issue #79): the empty /sparks with the capture field focused,
 * Enter capturing a Spark that appears at the top as Captured and counts in the side nav, a row
 * opening the Spark page (breadcrumbs, status, times, rendered note, project), Not found, and axe
 * on each page. Opt-in: `HERMES_BROWSER_TESTS=1 bun test test/browser/sparks.test.ts`.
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

let url = "";
let home = "";
let stopServer: () => void = () => {};
let browser: Browser | undefined;
const previousHome = process.env.HERMES_HUB_HOME;

describe.skipIf(!enabled)("Sparks (Chrome)", () => {
  beforeAll(async () => {
    home = mkdtempSync(join(tmpdir(), "hermes-sparks-browser-"));
    process.env.HERMES_HUB_HOME = home;
    writeFileSync(join(home, "projects.json"), JSON.stringify({ projects: [{ root: PROJECT, committed: false }] }));
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const port = freePort();
    url = `http://127.0.0.1:${port}`;
    const server = await startServer(new Engine(db, url), port);
    stopServer = () => void server.stop(true);
    browser = await puppeteer.launch({ executablePath: CHROME, headless: true });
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
      expect(Object.fromEntries(facts)).toMatchObject({ Project: "No project", Status: "Captured", Handoffs: "0" });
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
      const project = await page.$eval(".hh-dl dd", (el) => el.textContent);
      expect(project).toContain("naplango");
      expect(project).toContain(PROJECT);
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
});
