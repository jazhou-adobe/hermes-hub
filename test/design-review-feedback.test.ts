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
