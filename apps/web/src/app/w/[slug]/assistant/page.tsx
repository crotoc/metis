import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { getAppUser } from "@/auth/session";
import { AssistantChat } from "@/components/assistant/assistant-chat";
import { listAssistantThreads } from "@/mastra/memory";
import { assistantPath } from "@/workspace/path";

export default async function AssistantNewChatPage({
  params,
  searchParams,
}: PageProps<"/w/[slug]/assistant">) {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  const appUser = query.new ? null : await getAppUser(await headers(), slug);
  if (appUser?.workspaceId) {
    const threads = await listAssistantThreads({
      userId: appUser.userId,
      workspaceId: appUser.workspaceId,
    });
    const [latest] = threads.toSorted(
      (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
    );
    if (latest) redirect(assistantPath(slug, latest.id));
  }
  return <AssistantChat threadId={null} />;
}
