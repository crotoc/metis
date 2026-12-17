import "server-only";
import { and, eq } from "drizzle-orm";

import { listWorkspaceMailboxes, resolveConnectionAuth } from "@/connections";
import { db } from "@/db";
import { workspaceMember } from "@/db/schema";
import { getWorkspacePolicy } from "@/workspace";
import { aiEnabled, workspaceAllowsAi } from "@/workspace/policy";

import { getMailAdapter, type MailAdapter } from "../adapter";

export interface MailboxActor {
  userId: string;
  workspaceId: string;
  viaAi: boolean;
}

export async function mailboxAdapter(actor: MailboxActor, mailboxId: string): Promise<MailAdapter> {
  const [member] = await db
    .select({ userId: workspaceMember.userId })
    .from(workspaceMember)
    .where(
      and(
        eq(workspaceMember.workspaceId, actor.workspaceId),
        eq(workspaceMember.userId, actor.userId),
      ),
    )
    .limit(1);
  if (!member) throw new Error("You are no longer a member of this workspace");
  const row = (await listWorkspaceMailboxes(actor.workspaceId)).find((m) => m.id === mailboxId);
  if (!row) throw new Error("That mailbox is no longer in this workspace");
  if (actor.viaAi) {
    const policy = await getWorkspacePolicy(actor.workspaceId);
    if (!policy || !workspaceAllowsAi(policy) || !aiEnabled(row)) {
      throw new Error("AI is turned off for this mailbox");
    }
  }
  const auth = await resolveConnectionAuth(row);
  if (!auth) throw new Error("This account needs to be reconnected");
  return getMailAdapter(row.provider, auth, row.id);
}
