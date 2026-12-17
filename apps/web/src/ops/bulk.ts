import "server-only";
import { draftMailJob, type JobOwner, jobView, listMailJobs, startMailJob } from "@/mail/bulk/jobs";
import { filterAst, type MailFilter, sampleOf, selectMail } from "@/mail/bulk/select";
import type { MailJobAction, MailJobTarget } from "@/types/mail-job";

import type { OrFailure, Output } from "./output";
import type { mailJobOutput, mailJobsOutput } from "./schema";
import type { WorkspaceCtx } from "./scope";

const EXACT_SAMPLES = 20;

type Job = Output<typeof mailJobOutput>;

function ownerOf(ws: WorkspaceCtx): JobOwner {
  return { userId: ws.userId, workspaceId: ws.workspaceId };
}

function toJob(row: Parameters<typeof jobView>[0]): Job {
  const { id, mailboxes, ...view } = jobView(row);
  return {
    jobId: id,
    action: view.action,
    title: view.title,
    status: view.status,
    total: view.total,
    done: view.done,
    failed: view.failed,
    mailboxes: mailboxes.map(({ done: _done, ...mailbox }) => mailbox),
    samples: view.samples,
  };
}

export async function prepareBulk(
  ws: WorkspaceCtx,
  input: {
    action: MailJobAction;
    title: string;
    filter?: MailFilter;
    mailboxIds?: string[];
    emails?: { mailboxId: string; ids: string[] }[];
  },
): Promise<OrFailure<typeof mailJobOutput>> {
  const wanted = input.emails?.map((e) => e.mailboxId) ?? input.mailboxIds;
  const unknown = wanted?.find((id) => !ws.mailboxes.some((m) => m.mailboxId === id));
  if (unknown) {
    return {
      error: `Unknown mailboxId "${unknown}". These are all of them: ${ws.mailboxes
        .map((m) => `${m.mailboxId} (${m.email})`)
        .join(", ")}`,
    };
  }

  const common = { action: input.action, title: input.title, viaAi: true };
  if (input.emails) {
    const targets = input.emails.map(({ mailboxId, ids }): MailJobTarget => ({
      mailboxId,
      email: ws.mailboxes.find((m) => m.mailboxId === mailboxId)?.email ?? "",
      ids: [...new Set(ids)],
      done: 0,
      failed: 0,
    }));
    const samples = await Promise.all(
      targets.map(async (target) => {
        const mailbox = ws.mailboxes.find((m) => m.mailboxId === target.mailboxId);
        return mailbox ? sampleOf(mailbox, target.ids, EXACT_SAMPLES) : [];
      }),
    );
    if (samples.every((s) => s.length === 0)) {
      return { error: "None of those ids could be read. Search again and use the ids it returns." };
    }
    return toJob(await draftMailJob(ownerOf(ws), { ...common, targets, samples: samples.flat() }));
  }

  if (!input.filter) return { error: "Pass either filter or emails" };
  const mailboxes = wanted
    ? ws.mailboxes.filter((m) => wanted.includes(m.mailboxId))
    : ws.mailboxes;
  const found = await selectMail(mailboxes, filterAst(input.filter, "UTC"), "UTC");
  return toJob(await draftMailJob(ownerOf(ws), { ...common, ...found }));
}

export async function runBulk(
  ws: WorkspaceCtx,
  jobId: string,
): Promise<OrFailure<typeof mailJobOutput>> {
  const row = await startMailJob(ownerOf(ws), jobId);
  if (!row) return { error: "That job does not exist any more. Prepare it again." };
  if (row.status === "cancelled") return { error: "That job was cancelled. Prepare a new one." };
  return toJob(row);
}

export async function backgroundJobs(ws: WorkspaceCtx): Promise<Output<typeof mailJobsOutput>> {
  return { jobs: (await listMailJobs(ownerOf(ws), 10)).map(toJob) };
}
