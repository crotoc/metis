import "server-only";
import { cancelMailJob, getMailJob, type JobOwner, jobView, listMailJobs } from "@/mail/bulk/jobs";

import { workspaceSession } from "../middlewares/workspace-session";
import {
  listMailJobsOutputSchema,
  mailJobInputSchema,
  mailJobOutputSchema,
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
