import "server-only";
import type { MastraDBMessage } from "@mastra/core/agent/message-list";
import { and, eq, inArray, isNotNull, lt } from "drizzle-orm";

import { db } from "@/db";
import { aiApproval } from "@/db/schema";
import { isRecord } from "@/lib/guards";
import { storage } from "@/mastra/storage";
import { APPROVAL_EXPIRED, APPROVAL_TTL_MS, type AiApprovalStatus } from "@/types/ai-approval";

interface CallKey {
  userId: string;
  toolCallId: string;
}

export async function recordApprovalRequest(
  call: CallKey & { threadId: string; toolName: string },
): Promise<void> {
  const now = new Date();
  await db
    .insert(aiApproval)
    .values({ ...call, status: "waiting", requestedAt: now, updatedAt: now })
    .onConflictDoNothing();
}

export async function approvalStatuses(
  userId: string,
  toolCallIds: string[],
): Promise<Map<string, AiApprovalStatus>> {
  if (toolCallIds.length === 0) return new Map();
  const rows = await db
    .select({ toolCallId: aiApproval.toolCallId, status: aiApproval.status })
    .from(aiApproval)
    .where(and(eq(aiApproval.userId, userId), inArray(aiApproval.toolCallId, toolCallIds)));
  return new Map(rows.map((row) => [row.toolCallId, row.status]));
}

export async function markDeclined(userId: string, toolCallIds: string[]): Promise<void> {
  if (toolCallIds.length === 0) return;
  await db
    .update(aiApproval)
    .set({ status: "declined", updatedAt: new Date() })
    .where(
      and(
        eq(aiApproval.userId, userId),
        inArray(aiApproval.toolCallId, toolCallIds),
        eq(aiApproval.status, "waiting"),
      ),
    );
}

const REFUSALS: Record<Exclude<AiApprovalStatus, "waiting" | "done">, string> = {
  declined: "Not run: this action was declined.",
  running: "Not run again: this approved action is already running.",
  expired: APPROVAL_EXPIRED,
};

export async function runOnce(
  call: CallKey & { toolName: string; threadId?: string },
  run: () => Promise<unknown>,
): Promise<unknown> {
  const now = new Date();
  await db
    .insert(aiApproval)
    .values({
      userId: call.userId,
      toolCallId: call.toolCallId,
      threadId: call.threadId ?? null,
      toolName: call.toolName,
      status: "waiting",
      requestedAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();
  const claimed = await db
    .update(aiApproval)
    .set({ status: "running", updatedAt: now })
    .where(
      and(
        eq(aiApproval.userId, call.userId),
        eq(aiApproval.toolCallId, call.toolCallId),
        eq(aiApproval.status, "waiting"),
      ),
    )
    .returning({ toolCallId: aiApproval.toolCallId });
  if (claimed.length === 0) {
    const [row] = await db
      .select({ status: aiApproval.status, result: aiApproval.result })
      .from(aiApproval)
      .where(and(eq(aiApproval.userId, call.userId), eq(aiApproval.toolCallId, call.toolCallId)));
    if (row?.status === "done") return row.result;
    return { error: REFUSALS[row?.status === "waiting" || !row ? "running" : row.status] };
  }
  const result = await run();
  await db
    .update(aiApproval)
    .set({ status: "done", result: result ?? null, updatedAt: new Date() })
    .where(and(eq(aiApproval.userId, call.userId), eq(aiApproval.toolCallId, call.toolCallId)));
  return result;
}

type StoredPart = MastraDBMessage["content"]["parts"][number];

function withdrawn(part: StoredPart, runIds: Map<string, string>, reason: string): StoredPart {
  if (part.type !== "tool-invocation" || part.toolInvocation.state !== "call") return part;
  const { toolCallId } = part.toolInvocation;
  const runId = runIds.get(toolCallId);
  return {
    ...part,
    toolInvocation: {
      ...part.toolInvocation,
      state: "output-denied",
      approval: {
        id: runId ? `${runId}::${toolCallId}` : toolCallId,
        approved: false,
        reason,
      },
    },
  };
}

function pendingRunIds(message: MastraDBMessage): Map<string, string> {
  const pending = message.content.metadata?.pendingToolApprovals;
  const runIds = new Map<string, string>();
  if (!pending || typeof pending !== "object") return runIds;
  for (const entry of Object.values(pending)) {
    if (!isRecord(entry)) continue;
    const { toolCallId, runId } = entry;
    if (typeof toolCallId === "string" && typeof runId === "string") runIds.set(toolCallId, runId);
  }
  return runIds;
}

export async function withdrawApprovals(
  userId: string,
  threadId: string,
  reason: string,
): Promise<number> {
  await db
    .update(aiApproval)
    .set({ status: "expired", updatedAt: new Date() })
    .where(
      and(
        eq(aiApproval.userId, userId),
        eq(aiApproval.threadId, threadId),
        eq(aiApproval.status, "waiting"),
      ),
    );
  const memory = await storage.getStore("memory");
  if (!memory) return 0;
  const { messages } = await memory.listMessages({
    threadId,
    resourceId: userId,
    perPage: false,
  });
  const changed = messages.flatMap((message) => {
    if (message.role !== "assistant") return [];
    const parts = message.content.parts.map((part) =>
      withdrawn(part, pendingRunIds(message), reason),
    );
    const pending = message.content.metadata?.pendingToolApprovals;
    const hasPending = !!pending && Object.keys(pending).length > 0;
    if (!hasPending && parts.every((part, i) => part === message.content.parts[i])) return [];
    const content: MastraDBMessage["content"] = {
      ...message.content,
      parts,
      metadata: { ...message.content.metadata, pendingToolApprovals: {} },
    };
    return [{ id: message.id, content }];
  });
  if (changed.length > 0) await memory.updateMessages({ messages: changed });
  return changed.length;
}

export async function expireStaleApprovals(
  now: Date,
  threadBusy: (threadId: string) => boolean,
): Promise<void> {
  const stale = await db
    .selectDistinct({ userId: aiApproval.userId, threadId: aiApproval.threadId })
    .from(aiApproval)
    .where(
      and(
        eq(aiApproval.status, "waiting"),
        isNotNull(aiApproval.threadId),
        lt(aiApproval.requestedAt, new Date(now.getTime() - APPROVAL_TTL_MS)),
      ),
    );
  for (const { userId, threadId } of stale) {
    if (!threadId || threadBusy(threadId)) continue;
    try {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one thread's messages at a time
      await withdrawApprovals(userId, threadId, APPROVAL_EXPIRED);
    } catch (err) {
      console.error("[assistant] could not withdraw a stale approval", err);
    }
  }
}
