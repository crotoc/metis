import "server-only";
import { ORPCError } from "@orpc/server";

import { listWorkspaceMailboxes } from "@/connections";
import { jobView, startMailJob } from "@/mail/bulk/jobs";
import { draftUnsubscribe, senderOverview, setAutoArchive, startScans } from "@/mail/bulk/senders";
import { type MailSession, scopeMessage } from "@/mail/session";
import { scanSubscriptions, unsubscribeInfo, unsubscribeSenders } from "@/ops/inbox";
import { mailSession } from "@/server/middlewares/mail-session";
import {
  autoArchiveInputSchema,
  bulkUnsubscribeInputSchema,
  bulkUnsubscribeOutputSchema,
  leaveSendersInputSchema,
  listSubscriptionsInputSchema,
  listSubscriptionsOutputSchema,
  mailboxScopeSchema,
  mailJobOutputSchema,
  okOutputSchema,
  senderOverviewSchema,
  unsubscribeInfoInputSchema,
  unsubscribeInfoOutputSchema,
} from "@/server/schema";
import { enforceRateLimit, RateLimitedError } from "@/services/rate-limit";
import { RATE_LIMITS } from "@/services/rate-limits";

function actorOf(mail: { userId: string; workspaceId: string }) {
  return { userId: mail.userId, workspaceId: mail.workspaceId, viaAi: false };
}

async function boxesOf(mail: Pick<MailSession, "workspaceId" | "mailboxes">) {
  const rows = await listWorkspaceMailboxes(mail.workspaceId);
  return rows
    .filter((row) => mail.mailboxes.some((m) => m.mailboxId === row.id))
    .map((row) => ({ mailboxId: row.id, email: row.email, provider: row.provider }));
}

export const subscriptionsRouter = {
  overview: mailSession(mailboxScopeSchema)
    .output(senderOverviewSchema)
    .handler(async ({ context }) => {
      const { mail } = context;
      const boxes = await boxesOf(mail);
      await startScans(actorOf(mail), boxes);
      return senderOverview(boxes);
    }),

  rescan: mailSession(mailboxScopeSchema)
    .output(okOutputSchema)
    .handler(async ({ context }) => {
      const { mail } = context;
      await enforceRateLimit(mail.userId, RATE_LIMITS.mailSubscriptionsScan, "scans");
      await startScans(actorOf(mail), await boxesOf(mail), true);
      return { success: true as const };
    }),

  leave: mailSession(leaveSendersInputSchema)
    .output(mailJobOutputSchema)
    .handler(async ({ input, context }) => {
      const owner = { userId: context.mail.userId, workspaceId: context.mail.workspaceId };
      const { job } = await draftUnsubscribe(owner, await boxesOf(context.mail), {
        title: `${input.senderEmails.length} mailing ${input.senderEmails.length === 1 ? "list" : "lists"}`,
        senderEmails: input.senderEmails,
        options: input.options,
        viaAi: false,
      });
      const started = job && (await startMailJob(owner, job.id));
      return { job: started && jobView(started) };
    }),

  autoArchive: mailSession(autoArchiveInputSchema)
    .output(okOutputSchema)
    .handler(async ({ input, context }) => {
      await setAutoArchive(
        context.mail.workspaceId,
        context.mail.mailboxes.map((m) => m.mailboxId),
        input.senderEmail,
        input.on,
      );
      return { success: true as const };
    }),

  infoForMessage: mailSession(unsubscribeInfoInputSchema)
    .output(unsubscribeInfoOutputSchema)
    .handler(async ({ input, context }) => {
      const { mail } = context;

      return unsubscribeInfo({
        userId: mail.userId,
        mailboxId: scopeMessage(mail, input.id).mailboxId,
        adapter: mail.adapter,
        id: input.id,
        senderEmail: input.senderEmail,
      });
    }),

  list: mailSession(listSubscriptionsInputSchema)
    .output(listSubscriptionsOutputSchema)
    .handler(async ({ input, context }) => {
      try {
        return await scanSubscriptions(context.mail, input.scanLimit);
      } catch (err) {
        if (err instanceof RateLimitedError) throw err;
        throw new ORPCError("BAD_GATEWAY", { cause: err });
      }
    }),

  unsubscribe: mailSession(bulkUnsubscribeInputSchema)
    .output(bulkUnsubscribeOutputSchema)
    .handler(async ({ input, context }) => ({
      results: await unsubscribeSenders(context.mail, input.items),
    })),
};
