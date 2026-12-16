/**
 * HTTP status per error code (transports spec; `hub_unavailable` is client-side only).
 * `invalid_answer` and `internal` belong to the Command Center endpoints.
 */
export const HTTP_STATUS: Record<string, number> = {
  invalid_round: 422,
  too_large: 413,
  unsupported_schema: 422,
  idempotency_conflict: 409,
  round_ended: 409,
  not_found: 404,
  flood_cap: 429,
  unknown_session: 401,
  forbidden: 403,
  auth_required: 401,
  advisor_cannot_ask: 403,
  advisor_not_found: 404,
  invalid_answer: 422,
  invalid_settings: 422,
  invalid_project: 422,
  internal: 500,
  // Design Reviews (design-review spec: Errors)
  revision_pending: 409,
  source_unreachable: 422,
  unsupported_source: 422,
  review_not_closed: 409,
  // Sparks (sparks spec: Errors)
  invalid_spark: 400,
  unknown_project: 400,
  spark_not_found: 404,
  spark_dropped: 409,
  spark_not_dropped: 409,
  invalid_transition: 409,
  // Messages to Agents (agent-identity spec: Messages)
  invalid_message: 422,
  agent_not_running: 409,
  mesh_unavailable: 503,
  message_not_delivered: 502,
};

/** CLI exit codes (transports spec). */
export function exitCodeFor(code: string): number {
  if (code === "hub_unavailable") return 3;
  if (code === "unknown_session" || code === "forbidden" || code === "auth_required") return 5;
  return 4;
}

export class HubError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}
