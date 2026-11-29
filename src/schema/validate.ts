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
  design?: { overall?: { verdict?: "approve" | "reject" | null; note?: string } };
}

const verdictSchema = { enum: ["approve", "reject", null] };
const overallInput = {
  type: "object",
  properties: { verdict: verdictSchema, note: noteSchema },
  additionalProperties: false,
};

export const isDraft = ajv.compile<Draft>({
  type: "object",
  properties: {
    questions: questionInputs,
    note: noteSchema,
    message: noteSchema,
    design: { type: "object", properties: { overall: overallInput }, additionalProperties: false },
  },
  additionalProperties: false,
});

/** What the Command Center posts when the Human sends a Revision (design-review spec: Verdicts). */
export interface RevisionSendInput {
  overall: { verdict: "approve" | "reject" | null; note?: string };
  note?: string;
}

export const isRevisionSendInput = ajv.compile<RevisionSendInput>({
  type: "object",
  required: ["overall"],
  properties: { overall: { ...overallInput, required: ["verdict"] }, note: noteSchema },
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
