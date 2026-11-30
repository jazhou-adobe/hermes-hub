import Ajv2020, { type ErrorObject } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import schema from "../../docs/specs/round.schema.json" with { type: "json" };
import revisionSchema from "../../docs/specs/round.v2.schema.json" with { type: "json" };
import answerV2Schema from "../../docs/specs/answer.v2.schema.json" with { type: "json" };

/** The spec's JSON Schema is the single source of truth for documents. */
const ajv = new Ajv2020({ allErrors: true, strict: false });
addFormats(ajv);
ajv.addSchema(schema);
ajv.addSchema(revisionSchema);
ajv.addSchema(answerV2Schema);

const roundValidator = ajv.getSchema(`${schema.$id}#/$defs/Round`)!;
const answerValidator = ajv.getSchema(`${schema.$id}#/$defs/Answer`)!;
const revisionValidator = ajv.getSchema(revisionSchema.$id)!;
const answerV2Validator = ajv.getSchema(answerV2Schema.$id)!;
const reviewValidator = ajv.getSchema(`${answerV2Schema.$id}#/$defs/Review`)!;

export interface ValidationIssue {
  pointer: string;
  message: string;
}

function issues(errors: ErrorObject[] | null | undefined): ValidationIssue[] {
  return (errors ?? []).map((e) => ({ pointer: e.instancePath || "/", message: e.message ?? "invalid" }));
}

export function validateRound(doc: unknown): ValidationIssue[] {
  return roundValidator(doc) ? [] : issues(roundValidator.errors);
}

export function validateAnswer(doc: unknown): ValidationIssue[] {
  return answerValidator(doc) ? [] : issues(answerValidator.errors);
}

/** A `hermes.round/v2` document (a Revision; design-review spec). */
export function validateRevision(doc: unknown): ValidationIssue[] {
  return revisionValidator(doc) ? [] : issues(revisionValidator.errors);
}

/** A `hermes.answer/v2` document. */
export function validateRevisionAnswer(doc: unknown): ValidationIssue[] {
  return answerV2Validator(doc) ? [] : issues(answerV2Validator.errors);
}

/** The `REVIEW` document (`review show`, `review close`). */
export function validateReview(doc: unknown): ValidationIssue[] {
  return reviewValidator(doc) ? [] : issues(reviewValidator.errors);
}

export interface SessionRequest {
  kind: string;
  session_key: string;
  label?: string | null;
  cwd?: string | null;
  git?: { root?: string; branch?: string; head?: string; remote?: string } | null;
  host?: string | null;
  client_version?: string | null;
  detection?: { step: number; source: string; documented: boolean } | null;
  signals?: Record<string, unknown> | null;
}

const nullableString = { type: ["string", "null"], maxLength: 4096 };

export const isSessionRequest = ajv.compile<SessionRequest>({
  type: "object",
  required: ["kind", "session_key"],
  properties: {
    kind: { type: "string", pattern: "^[a-z][a-z-]{0,31}$" },
    session_key: { type: "string", minLength: 1, maxLength: 256 },
    label: { type: ["string", "null"], maxLength: 80 },
    cwd: nullableString,
    git: { type: ["object", "null"] },
    host: nullableString,
    client_version: nullableString,
    detection: { type: ["object", "null"] },
    signals: { type: ["object", "null"] },
  },
});

const noteSchema = { type: "string", maxLength: 16384 };
const questionInputs = {
  type: "object",
  additionalProperties: {
    type: "object",
    properties: { value: {}, note: noteSchema },
    additionalProperties: false,
  },
};

/** What the Command Center posts when the Human sends a Round. */
export interface SendInput {
  note?: string;
  questions: Record<string, { value?: unknown; note?: string }>;
}

export const isSendInput = ajv.compile<SendInput>({
  type: "object",
  required: ["questions"],
  properties: { note: noteSchema, questions: questionInputs },
});
/** The Human's unsent work on a Round, saved as they type. `design` is a Revision's Round Draft. */
export interface Draft {
  questions?: Record<string, { value?: unknown; note?: string }>;
  note?: string;
  message?: string;
  design?: DesignDraftValue;
}

const verdictSchema = { enum: ["approve", "reject", null] };
const overallInput = {
  type: "object",
  properties: { verdict: verdictSchema, note: noteSchema },
  additionalProperties: false,
};
const scoreEntrySchema = {
  type: "object",
  required: ["criterion", "value"],
  properties: { criterion: { type: "string" }, value: { type: "integer" }, note: noteSchema },
  additionalProperties: false,
};
/** Dev-server Revisions: the HMR change counter the Human saw (revision-contents spec §7). */
const hmrGenerationSchema = { type: "integer", minimum: 0 };
/** A Verdict and/or Rubric scores drafted for one page × state (design-review spec: Verdicts, Rubric). */
const scopeDraftSchema = {
  type: "object",
  required: ["page", "state"],
  properties: {
    page: { type: "string" },
    state: { type: "string" },
    verdict: verdictSchema,
    scores: { type: "array", items: scoreEntrySchema },
    hmr_generation: hmrGenerationSchema,
  },
  additionalProperties: false,
};
const pickSchema = {
  oneOf: [
    { type: "null" },
    { type: "object", required: ["variant"], properties: { variant: { type: "string" } }, additionalProperties: false },
    { type: "object", required: ["mix", "note"], properties: { mix: { type: "array", items: { type: "string" }, minItems: 2 }, note: { ...noteSchema, minLength: 1 } }, additionalProperties: false },
  ],
};
const variantScoreSchema = {
  type: "object",
  required: ["variant", "criterion", "value"],
  properties: { variant: { type: "string" }, criterion: { type: "string" }, value: { type: "integer" }, note: noteSchema },
  additionalProperties: false,
};

export interface ScopeDraft {
  page: string;
  state: string;
  verdict?: "approve" | "reject" | null;
  scores?: { criterion: string; value: number; note?: string }[];
  /** Stamped with the Verdict on a Dev-server source. */
  hmr_generation?: number;
}
export type PickDraft = { variant: string } | { mix: string[]; note: string } | null;
export interface VariantScoreDraft {
  variant: string;
  criterion: string;
  value: number;
  note?: string;
}
/** What a Revision's Round Draft, and a Send, carry (design-review spec: Verdicts, Pick, Rubric). */
export interface DesignDraftValue {
  overall?: { verdict?: "approve" | "reject" | null; note?: string };
  scopes?: ScopeDraft[];
  pick?: PickDraft;
  variant_scores?: VariantScoreDraft[];
}
const designDraftSchema = {
  type: "object",
  properties: {
    overall: overallInput,
    scopes: { type: "array", items: scopeDraftSchema },
    pick: pickSchema,
    variant_scores: { type: "array", items: variantScoreSchema },
  },
  additionalProperties: false,
};

export const isDraft = ajv.compile<Draft>({
  type: "object",
  properties: {
    questions: questionInputs,
    note: noteSchema,
    message: noteSchema,
    design: designDraftSchema,
  },
  additionalProperties: false,
});

/** What the Command Center posts when the Human sends a Revision (design-review spec: Verdicts). */
export interface RevisionSendInput extends DesignDraftValue {
  overall: { verdict: "approve" | "reject" | null; note?: string };
  note?: string;
}

export const isRevisionSendInput = ajv.compile<RevisionSendInput>({
  type: "object",
  required: ["overall"],
  properties: {
    overall: { ...overallInput, required: ["verdict"] },
    scopes: designDraftSchema.properties.scopes,
    pick: designDraftSchema.properties.pick,
    variant_scores: designDraftSchema.properties.variant_scores,
    note: noteSchema,
  },
  additionalProperties: false,
});

/** The Human's unsent new Comments, Reopens and Withdrawals, on the Design Review (design-review spec: Drafts). */
export interface CommentDraftsDoc {
  new: { page: string; state: string; variant?: string | null; text: string; viewport: 1440 | 834 | 390; theme: "light" | "dark"; hmr_generation?: number }[];
  resolve: string[];
  reopen: { comment: string; reason: string }[];
  withdraw: string[];
}

export const isCommentDrafts = ajv.compile<CommentDraftsDoc>({
  type: "object",
  required: ["new", "resolve", "reopen", "withdraw"],
  properties: {
    new: {
      type: "array",
      items: {
        type: "object",
        required: ["page", "state", "text", "viewport", "theme"],
        properties: {
          page: { type: "string" },
          state: { type: "string" },
          variant: { type: ["string", "null"] },
          text: { type: "string", minLength: 1 },
          viewport: { enum: [1440, 834, 390] },
          theme: { enum: ["light", "dark"] },
          hmr_generation: hmrGenerationSchema,
        },
        additionalProperties: false,
      },
    },
    resolve: { type: "array", items: { type: "string" } },
    reopen: {
      type: "array",
      items: {
        type: "object",
        required: ["comment", "reason"],
        properties: { comment: { type: "string" }, reason: { type: "string", minLength: 1 } },
        additionalProperties: false,
      },
    },
    withdraw: { type: "array", items: { type: "string" } },
  },
  additionalProperties: false,
});
export interface DismissInput {
  note?: string;
}

export const isDismissInput = ajv.compile<DismissInput>({
  type: "object",
  properties: { note: noteSchema },
  additionalProperties: false,
});

export interface RedirectInput {
  message: string;
  note?: string;
}

export const isRedirectInput = ajv.compile<RedirectInput>({
  type: "object",
  required: ["message"],
  properties: { message: { ...noteSchema, minLength: 1, pattern: "\\S" }, note: noteSchema },
  additionalProperties: false,
});

export { issues as validationIssues };
