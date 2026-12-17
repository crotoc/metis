import "server-only";
import { listWorkspaceMailboxes } from "@/connections";
import { cancelMailJob, getMailJob, type JobOwner, jobView, listMailJobs } from "@/mail/bulk/jobs";
import { scanProgress } from "@/mail/bulk/senders";

import { workspaceSession } from "../middlewares/workspace-session";
import {
  listMailJobsOutputSchema,
  mailJobInputSchema,
  mailJobOutputSchema,
  senderScansOutputSchema,
  workspaceScopeSchema,
} from "../schema";

function ownerOf(appUser: { userId: string; workspaceId: string }): JobOwner {
  return { userId: appUser.userId, workspaceId: appUser.workspaceId };
}

export const mailJobsRouter = {
  list: workspaceSession(workspaceScopeSchema)
    .output(listMailJobsOutputSchema)
    .handler(async ({ context }) => ({
      jobs: (await listMailJobs(ownerOf(context.appUser))).map(jobView),
    })),

  scans: workspaceSession(workspaceScopeSchema)
    .output(senderScansOutputSchema)
    .handler(async ({ context }) => {
      const rows = await listWorkspaceMailboxes(context.appUser.workspaceId);
      const boxes = rows.map((r) => ({ mailboxId: r.id, email: r.email, provider: r.provider }));
      return { scans: await scanProgress(boxes) };
    }),

  get: workspaceSession(mailJobInputSchema)
    .output(mailJobOutputSchema)
    .handler(async ({ input, context }) => {
      const row = await getMailJob(ownerOf(context.appUser), input.jobId);
      return { job: row && jobView(row) };
    }),

  cancel: workspaceSession(mailJobInputSchema)
    .output(mailJobOutputSchema)
    .handler(async ({ input, context }) => {
      const row = await cancelMailJob(ownerOf(context.appUser), input.jobId);
      return { job: row && jobView(row) };
    }),
};
