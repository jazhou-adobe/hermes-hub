import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import type { Server } from "bun";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate } from "../src/db/db.ts";
import { Engine } from "../src/hub/engine.ts";
import { startServer } from "../src/hub/server.ts";
import { validateRevisionAnswer, validateReview } from "../src/schema/validate.ts";

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "hermes-drf-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

function freePort(): number {
  const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const { port } = probe;
  probe.stop(true);
  return port;
}

async function up(): Promise<{ url: string; dir: string; token: string }> {
  const dir = tempDir();
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  const port = freePort();
  const url = `http://127.0.0.1:${port}`;
  const server: Server<undefined> = await startServer(new Engine(db, url, undefined, undefined, undefined, join(dir, "contents")), port);
  cleanups.push(() => server.stop(true));
  const res = await fetch(`${url}/v1/sessions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind: "script", session_key: crypto.randomUUID(), label: "designer" }),
  });
  return { url, dir, token: (await res.json()).token };
}

async function submitRevision(url: string, token: string, doc: unknown): Promise<Response> {
  return fetch(`${url}/v1/revisions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Hermes-Session": token },
    body: JSON.stringify(doc),
  });
}

const post = (url: string, path: string, body: unknown) =>
  fetch(`${url}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const put = (url: string, path: string, body: unknown) =>
  fetch(`${url}${path}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** `notebook/{index,pricing}.html` and `topo/{index,pricing}.html`: two variants of a two-page bundle. */
function bundle(dir: string): string {
  const root = join(dir, "site");
  for (const v of ["notebook", "topo"]) {
    mkdirSync(join(root, v), { recursive: true });
    writeFileSync(join(root, v, "index.html"), `<html>${v} home</html>`);
    writeFileSync(join(root, v, "pricing.html"), `<html>${v} pricing</html>`);
  }
  return root;
}

const PAGES = [
  { id: "home", states: [{ id: "default", targets: { A: "notebook/index.html", B: "topo/index.html" } }] },
  {
    id: "pricing",
    states: [
      { id: "monthly", targets: { A: "notebook/pricing.html", B: "topo/pricing.html" } },
      { id: "annual", targets: { A: "notebook/pricing.html?billing=annual", B: "topo/pricing.html?billing=annual" } },
    ],
  },
];
const VARIANTS = [
  { id: "A", label: "Field Notebook" },
  { id: "B", label: "Topographic Survey" },
];
const RUBRIC = { scale: { min: 1, max: 5, labels: { "1": "Poor", "5": "Great" } }, criteria: [{ id: "hierarchy", label: "Clear hierarchy" }] };
/** No `targets` map, so no variants are required. */
const SIMPLE_PAGES = [{ id: "home", states: [{ id: "default", target: "notebook/index.html" }] }];

describe("R4 · Feedback: Comments, Carry, Verdicts, Pick, Rubric and Drafts", () => {
  test("the worked example end to end: Rev 1 comments, Rev 2 carry/changed/pick/scores, every Answer valid against answer.v2.schema.json", async () => {
    const { url, dir, token } = await up();
    const site = bundle(dir);

    // Rev 1: pages × variants, a rubric, no changed[] yet (Rev 1).
    const first = await (
      await submitRevision(url, token, { schema: "hermes.round/v2", source: { path: site }, review_title: "Pricing", pages: PAGES, variants: VARIANTS, rubric: RUBRIC })
    ).json();
    expect(first.status).toBe("pending");
    const drId = first.design_review_id;

    // Four Comments drafted before Send: three on pricing scopes, one on home.
    const commentDraft = {
      new: [
        { page: "pricing", state: "monthly", variant: "B", text: "The Pro CTA should be primary.", viewport: 1440, theme: "light" },
        { page: "pricing", state: "annual", variant: null, text: "Keep the serif headings?", viewport: 1440, theme: "light" },
        { page: "pricing", state: "monthly", variant: null, text: "Annual price per month, or per year?", viewport: 390, theme: "dark" },
        { page: "home", state: "default", variant: null, text: "Hero feels heavy.", viewport: 1440, theme: "light" },
      ],
      resolve: [],
      reopen: [],
      withdraw: [],
    };
    expect((await put(url, `/cc/design-reviews/${drId}/comment-drafts`, commentDraft)).status).toBe(200);

    // The Draft persists on the Design Review view before Send.
    const feedBefore = (await (await fetch(`${url}/cc/rounds`)).json()).rounds[0];
    expect(feedBefore.revision.comment_drafts.new).toHaveLength(4);

    const sendRev1 = await post(url, `/cc/rounds/${first.round_id}/send`, {
      overall: { verdict: null },
      scopes: [{ page: "home", state: "default", verdict: "approve" }],
      variant_scores: [{ variant: "A", criterion: "hierarchy", value: 4, note: "CTA reads first" }],
    });
    expect(sendRev1.status).toBe(200);
    const answer1 = await sendRev1.json();
    expect(validateRevisionAnswer(answer1)).toEqual([]);
    expect(answer1.design.scopes).toEqual([
      { page: "home", state: "default", verdict: "approve", verdict_revision: 1, changed: false, scores: [] },
      { page: "pricing", state: "monthly", verdict: null, verdict_revision: null, changed: false, scores: [] },
      { page: "pricing", state: "annual", verdict: null, verdict_revision: null, changed: false, scores: [] },
    ]);
    expect(answer1.design.variant_scores).toEqual([{ variant: "A", criterion: "hierarchy", value: 4, note: "CTA reads first" }]);
    // Every Comment is new this Send, so every one comes back, with ids in order.
    const ids1 = answer1.design.comments.map((c: { id: string; change: string }) => [c.id, c.change]);
    expect(ids1).toEqual([
      ["c1", "new"],
      ["c2", "new"],
      ["c3", "new"],
      ["c4", "new"],
    ]);
    // The Draft was applied and cleared.
    const feedAfterSend1 = (await (await fetch(`${url}/cc/rounds`)).json()).rounds; // Rev 1 already left the Feed (answered)
    expect(feedAfterSend1).toEqual([]);

    // Rev 2: changed[] resets every scope; carry resolves/declines/replies against the four Comments.
    const second = await (
      await submitRevision(url, token, {
        schema: "hermes.round/v2",
        source: { path: site },
        design_review_id: drId,
        pages: PAGES,
        variants: VARIANTS,
        changed: [
          { page: "home", state: "default" },
          { page: "pricing", state: "monthly" },
          { page: "pricing", state: "annual" },
        ],
        carry: [
          { comment: "c1", disposition: "resolved", note: "The Pro CTA is the primary button in both variants." },
          { comment: "c2", disposition: "declined", note: "Kept the serif headings: they are the brand type." },
          { comment: "c3", disposition: "reply", note: "Annual price per month, or per year with the saving?" },
          { comment: "c4", disposition: "resolved", note: "Cut the hero image to 60vh." },
        ],
      })
    ).json();
    expect(second.revision).toBe(2);

    // The Human reopens c4 in the Draft (wins over the Agent's Carry this Send) and adds a new Comment.
    await put(url, `/cc/design-reviews/${drId}/comment-drafts`, {
      new: [{ page: "pricing", state: "annual", variant: "B", text: "Make the Pro CTA the primary button.", viewport: 834, theme: "dark" }],
      resolve: [],
      reopen: [{ comment: "c4", reason: "Still heavy: it's the type weight." }],
      withdraw: [],
    });

    const sendRev2 = await post(url, `/cc/rounds/${second.round_id}/send`, {
      overall: { verdict: null, note: "Close. Fix pricing, then I'll approve." },
      pick: { mix: ["A", "B"], note: "A's layout with B's colours" },
      scopes: [
        { page: "pricing", state: "annual", verdict: "reject" },
        { page: "home", state: "default", verdict: "approve" },
      ],
    });
    expect(sendRev2.status).toBe(200);
    const answer2 = await sendRev2.json();
    expect(validateRevisionAnswer(answer2)).toEqual([]);
    expect(answer2.design).toMatchObject({
      design_review_id: drId,
      revision: 2,
      status: "open",
      overall: { verdict: null, note: "Close. Fix pricing, then I'll approve." },
      pick: { mix: ["A", "B"], note: "A's layout with B's colours" },
    });
    expect(answer2.design.scopes).toEqual([
      { page: "home", state: "default", verdict: "approve", verdict_revision: 2, changed: true, scores: [] },
      { page: "pricing", state: "monthly", verdict: null, verdict_revision: null, changed: true, scores: [] }, // reset, no new verdict this Send
      { page: "pricing", state: "annual", verdict: "reject", verdict_revision: 2, changed: true, scores: [] },
    ]);
    const byId = Object.fromEntries(answer2.design.comments.map((c: { id: string }) => [c.id, c]));
    expect(Object.keys(byId).sort()).toEqual(["c3", "c4", "c5"]); // c1 resolved, c2 declined: the Agent already knows; c3 is still open (a reply)
    expect(byId.c3).toMatchObject({ status: "open", change: null });
    expect(byId.c3.thread.map((t: { action: string }) => t.action)).toEqual(["comment", "reply"]);
    expect(byId.c4).toMatchObject({ status: "open", change: "reopened" });
    expect(byId.c4.thread.map((t: { action: string }) => t.action)).toEqual(["comment", "resolved", "reopened"]);
    expect(byId.c5).toMatchObject({ status: "open", change: "new", text: "Make the Pro CTA the primary button." });

    // home/default approved on this Send: the Revision got an Approve even though overall didn't.
    const dr = await (await fetch(`${url}/v1/design-reviews/${drId}`, { headers: { "Hermes-Session": token } })).json();
    expect(validateReview(dr)).toEqual([]);
    expect(dr).toMatchObject({ status: "open", latest_revision: 2 });
    expect(dr.scopes).toEqual([
      { page: "home", state: "default", verdict: "approve", verdict_revision: 2 },
      { page: "pricing", state: "monthly", verdict: null, verdict_revision: null },
      { page: "pricing", state: "annual", verdict: "reject", verdict_revision: 2 },
    ]);
    // Only the open/reopened Comments show through show: c3 (open, carried) and c4/c5.
    expect(dr.comments.map((c: { id: string }) => c.id).sort()).toEqual(["c3", "c4", "c5"]);
  });

  test("Comment Drafts survive dismiss and Supersede; a carry on an unknown or already-closed Comment is refused", async () => {
    const { url, dir, token } = await up();
    const site = bundle(dir);
    const first = await (await submitRevision(url, token, { schema: "hermes.round/v2", source: { path: site }, review_title: "Pricing", pages: SIMPLE_PAGES })).json();
    const drId = first.design_review_id;

    await put(url, `/cc/design-reviews/${drId}/comment-drafts`, { new: [{ page: "home", state: "default", text: "Draft comment", viewport: 1440, theme: "light" }], resolve: [], reopen: [], withdraw: [] });
    await post(url, `/cc/rounds/${first.round_id}/dismiss`, { note: "not yet" });

    const afterDismiss = (await (await fetch(`${url}/cc/rounds`)).json()).rounds; // dismissed leaves the Feed, but the DR's draft is unaffected
    expect(afterDismiss).toEqual([]);

    const unknownCarry = await submitRevision(url, token, {
      schema: "hermes.round/v2",
      source: { path: site },
      design_review_id: drId,
      pages: SIMPLE_PAGES,
      changed: [],
      carry: [{ comment: "c99", disposition: "resolved", note: "n/a" }],
    });
    expect(await unknownCarry.json()).toMatchObject({ code: "invalid_round", errors: [{ pointer: "/carry/0/comment", message: "unknown Comment" }] });

    const second = await (
      await submitRevision(url, token, { schema: "hermes.round/v2", source: { path: site }, design_review_id: drId, pages: SIMPLE_PAGES, changed: [] })
    ).json();
    // The Draft from before the dismiss is still there, now on the new pending Revision's Design Review.
    const feed = (await (await fetch(`${url}/cc/rounds`)).json()).rounds[0];
    expect(feed.revision.comment_drafts.new).toHaveLength(1);

    await post(url, `/cc/rounds/${second.round_id}/send`, { overall: { verdict: null } });
    const closedCarry = await submitRevision(url, token, {
      schema: "hermes.round/v2",
      source: { path: site },
      design_review_id: drId,
      pages: SIMPLE_PAGES,
      changed: [],
      carry: [
        { comment: "c1", disposition: "resolved", note: "first" },
        { comment: "c1", disposition: "declined", note: "twice" },
      ],
    });
    expect(await closedCarry.json()).toMatchObject({ code: "invalid_round", errors: [{ pointer: "/carry/1/comment", message: "the same Comment twice" }] });
  });

  test("Pick and scores are refused off-spec: no variants, an undeclared variant, no rubric, an unknown criterion, a value outside the scale", async () => {
    const { url, dir, token } = await up();
    const site = bundle(dir);
    const noVariants = await (await submitRevision(url, token, { schema: "hermes.round/v2", source: { path: site }, review_title: "Pricing", pages: SIMPLE_PAGES })).json();
    const pickWithoutVariants = await post(url, `/cc/rounds/${noVariants.round_id}/send`, { overall: { verdict: null }, pick: { variant: "A" } });
    expect(pickWithoutVariants.status).toBe(422);
    expect(await pickWithoutVariants.json()).toMatchObject({ code: "invalid_answer", errors: [{ pointer: "/pick" }] });

    const scoreWithoutRubric = await post(url, `/cc/rounds/${noVariants.round_id}/send`, { overall: { verdict: null }, scopes: [{ page: "home", state: "default", scores: [{ criterion: "hierarchy", value: 3 }] }] });
    expect(await scoreWithoutRubric.json()).toMatchObject({ code: "invalid_answer", errors: [{ pointer: "/scopes/0/scores/0", message: "this Revision has no rubric" }] });
    expect((await post(url, `/cc/rounds/${noVariants.round_id}/send`, { overall: { verdict: null } })).status).toBe(200);

    const withVariants = await (
      await submitRevision(url, token, { schema: "hermes.round/v2", source: { path: site }, design_review_id: noVariants.design_review_id, pages: PAGES, variants: VARIANTS, changed: [], rubric: RUBRIC })
    ).json();
    const badPick = await post(url, `/cc/rounds/${withVariants.round_id}/send`, { overall: { verdict: null }, pick: { variant: "Z" } });
    expect(await badPick.json()).toMatchObject({ code: "invalid_answer", errors: [{ pointer: "/pick", message: "unknown variant: Z" }] });

    const badCriterion = await post(url, `/cc/rounds/${withVariants.round_id}/send`, { overall: { verdict: null }, variant_scores: [{ variant: "A", criterion: "nope", value: 3 }] });
    expect(await badCriterion.json()).toMatchObject({ code: "invalid_answer", errors: [{ pointer: "/variant_scores/0/criterion", message: "unknown criterion" }] });

    const outOfRange = await post(url, `/cc/rounds/${withVariants.round_id}/send`, { overall: { verdict: null }, variant_scores: [{ variant: "A", criterion: "hierarchy", value: 9 }] });
    expect(await outOfRange.json()).toMatchObject({ code: "invalid_answer", errors: [{ pointer: "/variant_scores/0/value", message: "outside the scale 1..5" }] });
  });

  test("Hub checks on pages, targets, variants and the rubric scale", async () => {
    const { url, dir, token } = await up();
    const site = bundle(dir);
    const code = async (extra: Record<string, unknown>) => (await submitRevision(url, token, { schema: "hermes.round/v2", source: { path: site }, review_title: "T", ...extra })).json();

    expect(await code({ pages: [{ id: "home", states: [{ id: "default", target: "missing.html" }] }] })).toMatchObject({ code: "invalid_round", errors: [{ pointer: "/pages/0/states/0/target" }] });
    const noVariantsDeclared = await code({ pages: PAGES });
    expect(noVariantsDeclared.code).toBe("invalid_round");
    expect(noVariantsDeclared.errors[0]).toMatchObject({ pointer: "/pages/0/states/0/targets/A", message: "names an undeclared variant" }); // no variants declared
    expect(await code({ pages: PAGES, variants: VARIANTS, recommended: "C" })).toMatchObject({ code: "invalid_round", errors: [{ pointer: "/recommended" }] });
    expect(await code({ rubric: { scale: { min: 5, max: 1 }, criteria: [{ id: "x", label: "X" }] } })).toMatchObject({ code: "invalid_round", errors: [{ pointer: "/rubric/scale" }] });
    expect(await code({ rubric: { scale: { min: 1, max: 5, labels: { "9": "nope" } }, criteria: [{ id: "x", label: "X" }] } })).toMatchObject({ code: "invalid_round", errors: [{ pointer: "/rubric/scale/labels/9" }] });

    const ok = await code({ pages: PAGES, variants: VARIANTS });
    expect(ok.status).toBe("pending");
    expect((await post(url, `/cc/rounds/${ok.round_id}/send`, { overall: { verdict: null } })).status).toBe(200);
    const badChanged = await submitRevision(url, token, { schema: "hermes.round/v2", source: { path: site }, design_review_id: ok.design_review_id, pages: PAGES, variants: VARIANTS, changed: [{ page: "nope", state: "default" }] });
    expect(await badChanged.json()).toMatchObject({ code: "invalid_round", errors: [{ pointer: "/changed/0" }] });
  });
});

describe("R5 · the viewer's read and the Human's Close review", () => {
  test("renders per page × state × variant, every thread, Carries only while pending, Page removed; Close cancels as the Human", async () => {
    const { url, dir, token } = await up();
    const site = bundle(dir);
    const viewer = async (id: string) => (await fetch(`${url}/cc/design-reviews/${id}`)).json();

    const rev1 = await (await submitRevision(url, token, { schema: "hermes.round/v2", source: { path: site }, review_title: "Site", pages: PAGES, variants: VARIANTS, recommended: "B" })).json();
    const dr = rev1.design_review_id;
    const at = (page: string, state: string, text: string) => ({ page, state, variant: null, text, viewport: 1440, theme: "dark" });
    expect((await put(url, `/cc/design-reviews/${dr}/comment-drafts`, { new: [at("home", "default", "Bigger hero"), at("pricing", "annual", "Show the saving")], resolve: [], reopen: [], withdraw: [] })).status).toBe(200);

    let v = await viewer(dr);
    expect(v.pending.id).toBe(rev1.round_id);
    expect(v.comment_drafts.new).toHaveLength(2);
    expect(v.scopes.map((s: { page: string; state: string }) => `${s.page}/${s.state}`)).toEqual(["home/default", "pricing/monthly", "pricing/annual"]);
    const annual = v.scopes[2].frames;
    expect(annual.map((f: { variant: string }) => f.variant)).toEqual(["A", "B"]);
    expect(annual[1].src).toMatch(/^\/r\/[^/]+\/topo\/pricing\.html\?billing=annual$/);
    const served = await fetch(`${url}${annual[1].src}`);
    expect(served.status).toBe(200);
    expect(await served.text()).toEndWith("<html>topo pricing</html>"); // after the injected Storage shim
    expect(v.revision).toMatchObject({ n: 1, recommended: "B", carry: [] });

    expect((await post(url, `/cc/rounds/${rev1.round_id}/send`, { overall: { verdict: null }, scopes: [{ page: "home", state: "default", verdict: "approve" }] })).status).toBe(200);
    v = await viewer(dr);
    expect(v.pending).toBeNull();
    expect(v.status).toBe("open");
    expect(v.scopes[0]).toMatchObject({ verdict: "approve", verdict_revision: 1, changed: false });
    expect(v.comments.map((c: { id: string; status: string }) => [c.id, c.status])).toEqual([["c1", "open"], ["c2", "open"]]);

    // Rev 2 drops pricing/annual (c2 stays open there), proposes a Carry on c1 and changes home/default.
    const rev2 = await (
      await submitRevision(url, token, {
        schema: "hermes.round/v2",
        source: { path: site },
        design_review_id: dr,
        pages: [PAGES[0], { id: "pricing", states: [PAGES[1]!.states[0]] }],
        variants: VARIANTS,
        changed: [{ page: "home", state: "default" }],
        carry: [{ comment: "c1", disposition: "resolved", note: "Hero is 2x now" }],
      })
    ).json();
    v = await viewer(dr);
    expect(v.revision).toMatchObject({ n: 2, carry: [{ comment: "c1", disposition: "resolved" }] });
    expect(v.pending.id).toBe(rev2.round_id);
    expect(v.removed).toEqual([{ page: "pricing", state: "annual" }]);
    expect(v.scopes[0]).toMatchObject({ verdict: "approve", verdict_revision: 1, changed: true });
    expect(v.comments.find((c: { id: string }) => c.id === "c1").status).toBe("open"); // a Carry applies only on Send

    const detail1 = await (await fetch(`${url}/cc/rounds/${rev1.round_id}`)).json();
    const detail2 = await (await fetch(`${url}/cc/rounds/${rev2.round_id}`)).json();
    expect([detail1.view.revision.latest, detail2.view.revision.latest]).toEqual([false, true]);

    const closed = await post(url, `/cc/design-reviews/${dr}/close`, {});
    expect(await closed.json()).toMatchObject({ status: "closed", pending: null });
    const answer = await (await fetch(`${url}/v1/rounds/${rev2.round_id}?wait=5`, { headers: { "Hermes-Session": token } })).json();
    expect(answer).toMatchObject({ schema: "hermes.answer/v2", outcome: "cancelled", cancelled_by: "human", design: null });
    v = await viewer(dr);
    expect(v).toMatchObject({ status: "closed", pending: null, revision: { carry: [] } });
    expect(v.comments.find((c: { id: string }) => c.id === "c1").status).toBe("open"); // the unsent Carry never applied
    expect((await fetch(`${url}/cc/design-reviews/dr_missing`)).status).toBe(404);
  });

  test("the Design Reviews list, the Feed card's counts, and History with what was sent and what was not", async () => {
    const { url, dir, token } = await up();
    const site = bundle(dir);
    const list = async () => (await (await fetch(`${url}/cc/design-reviews`)).json()).reviews;
    const viewer = async (id: string) => (await fetch(`${url}/cc/design-reviews/${id}`)).json();

    const rev1 = await (await submitRevision(url, token, { schema: "hermes.round/v2", source: { path: site }, review_title: "Site", pages: PAGES, variants: VARIANTS })).json();
    const dr = rev1.design_review_id;
    const card = (await (await fetch(`${url}/cc/rounds`)).json()).rounds[0].revision;
    expect(card).toMatchObject({ source: expect.stringMatching(/site$/), open_comments: 0 });
    expect(card.scopes.map((s: { page: string; state: string; state_label: string }) => `${s.page}/${s.state}`)).toEqual(["home/default", "pricing/monthly", "pricing/annual"]);
    expect(card.frame).toBeUndefined(); // the compact card has no render (command-center spec)
    expect(await list()).toMatchObject([{ design_review_id: dr, status: "in_review", latest_revision: 1, approved: 0, pages: 2, drafts: 0, pending: { round_id: rev1.round_id, callsign: expect.any(String) } }]);

    // "N of M pages approved" counts the pending Revision's Round Draft; Drafts count the Comment Drafts.
    await put(url, `/cc/rounds/${rev1.round_id}/draft`, { design: { scopes: [{ page: "home", state: "default", verdict: "approve" }], pick: { variant: "B" } } });
    await put(url, `/cc/design-reviews/${dr}/comment-drafts`, { new: [{ page: "home", state: "default", variant: "A", text: "Tighter", viewport: 1440, theme: "light" }], resolve: [], reopen: [], withdraw: [] });
    expect((await list())[0]).toMatchObject({ approved: 1, drafts: 1 });
    expect((await viewer(dr)).history).toEqual([]);
    expect((await post(url, `/cc/rounds/${rev1.round_id}/send`, { overall: { verdict: null, note: "Close" }, scopes: [{ page: "home", state: "default", verdict: "approve" }], pick: { variant: "B" } })).status).toBe(200);

    // Rev 2 is dismissed with a Draft left in it: History keeps it as Not sent, newest first.
    const other = await (await submitRevision(url, token, { schema: "hermes.round/v2", source: { path: site }, review_title: "Other" })).json();
    const rev2 = await (await submitRevision(url, token, { schema: "hermes.round/v2", source: { path: site }, design_review_id: dr, pages: PAGES, variants: VARIANTS, changed: [], carry: [{ comment: "c1", disposition: "resolved", note: "Done" }] })).json();
    await put(url, `/cc/rounds/${rev2.round_id}/draft`, { design: { scopes: [{ page: "pricing", state: "monthly", verdict: "reject" }] } });
    expect((await post(url, `/cc/rounds/${rev2.round_id}/dismiss`, { note: "Later" })).status).toBe(200);

    const v = await viewer(dr);
    expect(v.history.map((h: { n: number; answer: { outcome: string } }) => [h.n, h.answer.outcome])).toEqual([
      [2, "dismissed"],
      [1, "answered"],
    ]);
    expect(v.history[0]).toMatchObject({ round_id: rev2.round_id, answer: { note: "Later", design: null }, carry: [{ comment: "c1", disposition: "resolved" }], not_sent: { scopes: [{ page: "pricing", state: "monthly", verdict: "reject" }] } });
    expect(v.history[1]).toMatchObject({ round_id: rev1.round_id, not_sent: null, carry: [], answer: { design: { overall: { verdict: null, note: "Close" }, pick: { variant: "B" } } } });
    expect(v.comments.find((c: { id: string }) => c.id === "c1").status).toBe("open"); // the dismissed Revision's Carry never applied

    // Most recent activity first: Rev 2's dismissal is newer than the other Design Review's arrival.
    const rows = await list();
    expect(rows.map((r: { design_review_id: string }) => r.design_review_id)).toEqual([dr, other.design_review_id]);
    expect(rows[0]).toMatchObject({ status: "open", latest_revision: 2, approved: 1, open_comments: 1, drafts: 0, pending: null });
  });

  test("Delete: only a Closed Design Review; its Rounds, Comments and unshared Contents go, another Review's files stay", async () => {
    const { url, dir, token } = await up();
    const site = bundle(dir);
    const doc = { schema: "hermes.round/v2", source: { path: site }, pages: PAGES, variants: VARIANTS };
    const gone = await (await submitRevision(url, token, { ...doc, review_title: "Gone" })).json();
    const kept = await (await submitRevision(url, token, { ...doc, review_title: "Kept" })).json();
    await put(url, `/cc/design-reviews/${gone.design_review_id}/comment-drafts`, { new: [{ page: "home", state: "default", variant: "A", text: "Tighter", viewport: 1440, theme: "light" }], resolve: [], reopen: [], withdraw: [] });
    expect((await post(url, `/cc/rounds/${gone.round_id}/send`, { overall: { verdict: null } })).status).toBe(200);

    // Open (changes requested) is refused: the Agent may still send the next Revision.
    const refused = await post(url, `/cc/design-reviews/${gone.design_review_id}/delete`, {});
    expect(refused.status).toBe(409);
    expect((await refused.json()).code).toBe("review_not_closed");

    expect((await post(url, `/cc/design-reviews/${gone.design_review_id}/close`, {})).status).toBe(200);
    expect((await post(url, `/cc/design-reviews/${gone.design_review_id}/delete`, {})).status).toBe(200);
    expect((await fetch(`${url}/cc/design-reviews/${gone.design_review_id}`)).status).toBe(404);
    expect((await (await fetch(`${url}/cc/design-reviews`)).json()).reviews.map((r: { design_review_id: string }) => r.design_review_id)).toEqual([kept.design_review_id]);
    expect((await fetch(`${url}/cc/rounds/${gone.round_id}`)).status).toBe(404);

    // The same files back the other Design Review, so they are still served.
    const v = await (await fetch(`${url}/cc/design-reviews/${kept.design_review_id}`)).json();
    const frame = await fetch(`${url}${v.scopes[0].frames[0].src}`);
    expect(frame.status).toBe(200);
    expect(await frame.text()).toContain("<html>notebook home</html>");

    // Once no Revision refers to them, the files are unlinked.
    await post(url, `/cc/design-reviews/${kept.design_review_id}/close`, {});
    expect((await (await post(url, `/cc/design-reviews/${kept.design_review_id}/delete`, {})).json()).bytes_unlinked).toBeGreaterThan(0);
    expect((await fetch(`${url}${v.scopes[0].frames[0].src}`)).status).toBe(404);
  });

  test("screenshots render as images with their pixel width", async () => {
    const { url, dir, token } = await up();
    const shots = join(dir, "shots");
    mkdirSync(shots);
    const u32 = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
    writeFileSync(join(shots, "home@2x.png"), new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, ...u32(2880), ...u32(1800), 8, 6, 0, 0, 0]));
    // A JPEG with an APP0 segment before its SOF0: height 844, width 390.
    writeFileSync(join(shots, "phone.jpg"), new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 17, 8, 0x03, 0x4c, 0x01, 0x86, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]));
    const rev = await (
      await submitRevision(url, token, {
        schema: "hermes.round/v2",
        source: { path: shots },
        review_title: "Shots",
        pages: [{ id: "home", states: [{ id: "desktop", target: "home@2x.png" }, { id: "phone", target: "phone.jpg" }] }],
      })
    ).json();
    const v = await (await fetch(`${url}/cc/design-reviews/${rev.design_review_id}`)).json();
    expect(v.revision.source_kind).toBe("screenshots");
    expect(v.scopes.map((s: { frames: { kind: string; width: number }[] }) => s.frames[0])).toMatchObject([
      { kind: "image", width: 2880 },
      { kind: "image", width: 390 },
    ]);
  });
});
