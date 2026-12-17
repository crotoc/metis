export const AI_APPROVAL_STATUSES = ["waiting", "declined", "running", "done", "expired"] as const;
export type AiApprovalStatus = (typeof AI_APPROVAL_STATUSES)[number];

export const APPROVAL_TTL_MS = 30 * 60_000;

export const APPROVAL_EXPIRED =
  "Not run: nobody answered this approval within 30 minutes, so it was withdrawn.";
export const APPROVAL_SUPERSEDED =
  "Not run: a new message was sent instead of answering this approval, so it was withdrawn.";
