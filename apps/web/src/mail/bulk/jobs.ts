import "server-only";
import { and, desc, eq, gt, inArray, isNull, lt, ne, or } from "drizzle-orm";

import { listWorkspaceMailboxes, resolveConnectionAuth } from "@/connections";
import { db } from "@/db";
import { mailJob, workspaceMember } from "@/db/schema";
import { statusOf } from "@/lib/errors/provider-error";
import { sanitizeError } from "@/lib/errors/sanitize-error";
import type { MailJobView } from "@/server/schema";
import type { MailJobAction, MailJobSample, MailJobStatus, MailJobTarget } from "@/types/mail-job";
import { getWorkspacePolicy } from "@/workspace";
import { aiEnabled, workspaceAllowsAi } from "@/workspace/policy";

import { getMailAdapter, type MailAdapter } from "../adapter";

const CHUNK = 50;
const LEASE_MS = 90_000;
const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
const FINISHED_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_PARALLEL_JOBS = 3;
const THROTTLE_WAITS_MS = [5_000, 15_000, 30_000, 60_000];
const THROTTLED = /\b429\b|too many requests|rate.?limit|quota|throttl/i;

type JobRow = typeof mailJob.$inferSelect;

export interface JobOwner {
  userId: string;
  workspaceId: string;
}

export function jobView(row: JobRow): MailJobView {
  return {
    id: row.id,
    action: row.action,
    title: row.title,
    status: row.status,
    total: row.total,
    done: row.done,
    failed: row.failed,
    createdAt: row.createdAt.toISOString(),
    mailboxes: row.targets.map((t) => ({
      mailbox: t.email,
      count: t.ids.length,
      done: t.done,
      failed: t.failed,
      error: t.error,
      capped: t.capped,
    })),
    samples: row.samples,
  };
}

function owned(owner: JobOwner, id: string) {
  return and(
    eq(mailJob.id, id),
    eq(mailJob.userId, owner.userId),
    eq(mailJob.workspaceId, owner.workspaceId),
  );
}

export async function getMailJob(owner: JobOwner, id: string): Promise<JobRow | null> {
  const [row] = await db.select().from(mailJob).where(owned(owner, id)).limit(1);
  return row ?? null;
}

export async function listMailJobs(owner: JobOwner, limit = 20): Promise<JobRow[]> {
  return db
    .select()
    .from(mailJob)
    .where(
      and(
        eq(mailJob.userId, owner.userId),
        eq(mailJob.workspaceId, owner.workspaceId),
        ne(mailJob.status, "draft"),
      ),
    )
    .orderBy(desc(mailJob.createdAt))
    .limit(limit);
}

export async function draftMailJob(
  owner: JobOwner,
  draft: {
    action: MailJobAction;
    title: string;
    viaAi: boolean;
    targets: MailJobTarget[];
    samples: MailJobSample[];
  },
): Promise<JobRow> {
  const now = new Date();
  const [row] = await db
    .insert(mailJob)
    .values({
      id: crypto.randomUUID(),
      ...owner,
      ...draft,
      status: "draft",
      total: draft.targets.reduce((sum, t) => sum + t.ids.length, 0),
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  if (!row) throw new Error("[mail-job] the draft was not stored");
  return row;
}

export async function startMailJob(owner: JobOwner, id: string): Promise<JobRow | null> {
  await db
    .update(mailJob)
    .set({ status: "queued", updatedAt: new Date() })
    .where(and(owned(owner, id), eq(mailJob.status, "draft")));
  const row = await getMailJob(owner, id);
  if (row?.status === "queued") kickMailJobs();
  return row;
}

export async function cancelMailJob(owner: JobOwner, id: string): Promise<JobRow | null> {
  await db
    .update(mailJob)
    .set({ status: "cancelled", leaseUntil: null, updatedAt: new Date() })
    .where(and(owned(owner, id), inArray(mailJob.status, ["draft", "queued", "running"])));
  return getMailJob(owner, id);
}

async function mailboxAdapter(job: JobRow, mailboxId: string): Promise<MailAdapter> {
  const [member] = await db
    .select({ userId: workspaceMember.userId })
    .from(workspaceMember)
    .where(
      and(eq(workspaceMember.workspaceId, job.workspaceId), eq(workspaceMember.userId, job.userId)),
    )
    .limit(1);
  if (!member) throw new Error("You are no longer a member of this workspace");
  const row = (await listWorkspaceMailboxes(job.workspaceId)).find((m) => m.id === mailboxId);
  if (!row) throw new Error("That mailbox is no longer in this workspace");
  if (job.viaAi) {
    const policy = await getWorkspacePolicy(job.workspaceId);
    if (!policy || !workspaceAllowsAi(policy) || !aiEnabled(row)) {
      throw new Error("AI is turned off for this mailbox");
    }
  }
  const auth = await resolveConnectionAuth(row);
  if (!auth) throw new Error("This account needs to be reconnected");
  return getMailAdapter(row.provider, auth, row.id);
}

async function apply(adapter: MailAdapter, action: MailJobAction, ids: string[]): Promise<void> {
  if (action === "trash") {
    await adapter.batchDelete(ids);
  } else if (action === "archive") {
    if (adapter.batchArchive) await adapter.batchArchive(ids);
    // oxlint-disable-next-line eslint/no-await-in-loop -- one request at a time stays inside the provider's rate limit
    else for (const id of ids) await adapter.archiveMessage(id);
  } else {
    await adapter.batchMarkRead(ids, action === "read");
  }
}

async function applyOne(adapter: MailAdapter, action: MailJobAction, id: string): Promise<void> {
  if (action === "trash") await adapter.deleteMessage(id);
  else if (action === "archive") await adapter.archiveMessage(id);
  else await adapter.markRead(id, action === "read");
}

function throttled(err: unknown): boolean {
  return statusOf(err) === 429 || THROTTLED.test(err instanceof Error ? err.message : String(err));
}

function gone(err: unknown): boolean {
  return statusOf(err) === 404 || (err instanceof Error && err.message === "Message not found");
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function patiently(run: () => Promise<void>, beat: () => Promise<boolean>): Promise<void> {
  for (const wait of THROTTLE_WAITS_MS) {
    try {
      // oxlint-disable-next-line eslint/no-await-in-loop -- each retry waits for the provider's limit to clear
      await run();
      return;
    } catch (err) {
      if (!throttled(err)) throw err;
      /* oxlint-disable eslint/no-await-in-loop -- the wait between retries */
      await pause(wait);
      if (!(await beat())) return;
      /* oxlint-enable eslint/no-await-in-loop */
    }
  }
  await run();
}

async function runChunk(
  adapter: MailAdapter,
  action: MailJobAction,
  ids: string[],
  beat: () => Promise<boolean>,
): Promise<{ failed: number; error?: string }> {
  try {
    await patiently(() => apply(adapter, action, ids), beat);
    return { failed: 0 };
  } catch (err) {
    console.error(`[mail-job] a batch of ${ids.length} failed, retrying one by one`, err);
  }
  let failed = 0;
  let error: string | undefined;
  for (const id of ids) {
    try {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one request at a time stays inside the provider's rate limit
      await patiently(() => applyOne(adapter, action, id), beat);
    } catch (err) {
      if (gone(err) && (action === "trash" || action === "archive")) continue;
      failed += 1;
      error ??= sanitizeError(err);
    }
  }
  return { failed, error };
}

async function runJob(job: JobRow): Promise<void> {
  const { targets } = job;

  const save = async (status: MailJobStatus = "running"): Promise<boolean> => {
    const rows = await db
      .update(mailJob)
      .set({
        targets,
        done: targets.reduce((sum, t) => sum + t.done, 0),
        failed: targets.reduce((sum, t) => sum + t.failed, 0),
        status,
        leaseUntil: status === "running" ? new Date(Date.now() + LEASE_MS) : null,
        updatedAt: new Date(),
      })
      .where(and(eq(mailJob.id, job.id), eq(mailJob.status, "running")))
      .returning({ id: mailJob.id });
    return rows.length > 0;
  };

  await Promise.all(
    targets.map(async (target) => {
      for (
        let at = target.done + target.failed;
        at < target.ids.length;
        at = target.done + target.failed
      ) {
        const ids = target.ids.slice(at, at + CHUNK);
        /* oxlint-disable eslint/no-await-in-loop -- a mailbox's batches run in order so progress can resume after a restart */
        try {
          const adapter = await mailboxAdapter(job, target.mailboxId);
          const { failed, error } = await runChunk(adapter, job.action, ids, () => save());
          target.failed += failed;
          target.done += ids.length - failed;
          if (error) target.error = error;
        } catch (err) {
          target.failed = target.ids.length - target.done;
          target.error = err instanceof Error ? err.message : "That mailbox could not be reached";
        }
        if (!(await save())) return;
        /* oxlint-enable eslint/no-await-in-loop */
      }
    }),
  );

  const done = targets.reduce((sum, t) => sum + t.done, 0);
  await save(done === 0 && job.total > 0 ? "failed" : "completed");
}

async function claimJob(): Promise<JobRow | null> {
  const now = new Date();
  const claimable = or(
    eq(mailJob.status, "queued"),
    and(eq(mailJob.status, "running"), or(isNull(mailJob.leaseUntil), lt(mailJob.leaseUntil, now))),
  );
  const [next] = await db
    .select({ id: mailJob.id })
    .from(mailJob)
    .where(claimable)
    .orderBy(mailJob.createdAt)
    .limit(1);
  if (!next) return null;
  const [claimed] = await db
    .update(mailJob)
    .set({ status: "running", leaseUntil: new Date(now.getTime() + LEASE_MS), updatedAt: now })
    .where(and(eq(mailJob.id, next.id), claimable))
    .returning();
  return claimed ?? null;
}

declare global {
  var $metisMailJobs: { running: number } | undefined;
}

async function work(state: { running: number }): Promise<void> {
  try {
    while (true) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- a worker takes the next job after its current one ends
      const job = await claimJob();
      if (!job) return;
      try {
        // oxlint-disable-next-line eslint/no-await-in-loop -- a worker takes the next job after its current one ends
        await runJob(job);
      } catch (err) {
        console.error(`[mail-job] job ${job.id} stopped`, err);
        return;
      }
    }
  } finally {
    state.running -= 1;
  }
}

export function kickMailJobs(): void {
  const state = (globalThis.$metisMailJobs ??= { running: 0 });
  if (state.running >= MAX_PARALLEL_JOBS) return;
  state.running += 1;
  void work(state).catch((err) => console.error("[mail-job] the worker failed", err));
}

export async function sweepMailJobs(now = new Date()): Promise<void> {
  await db
    .delete(mailJob)
    .where(
      or(
        and(
          eq(mailJob.status, "draft"),
          lt(mailJob.createdAt, new Date(now.getTime() - DRAFT_TTL_MS)),
        ),
        and(
          inArray(mailJob.status, ["completed", "failed", "cancelled"]),
          lt(mailJob.updatedAt, new Date(now.getTime() - FINISHED_TTL_MS)),
        ),
      ),
    );
  kickMailJobs();
}

export async function recentMailJobs(owner: JobOwner, since: Date): Promise<JobRow[]> {
  return db
    .select()
    .from(mailJob)
    .where(
      and(
        eq(mailJob.userId, owner.userId),
        eq(mailJob.workspaceId, owner.workspaceId),
        ne(mailJob.status, "draft"),
        gt(mailJob.updatedAt, since),
      ),
    )
    .orderBy(desc(mailJob.createdAt))
    .limit(5);
}
