import { createUIMessageStreamResponse } from "ai";

import { resumeChatRun } from "@/ai/chat-runs";
import { getAppUser } from "@/auth/session";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const slug = searchParams.get("workspaceSlug");
  const threadId = searchParams.get("threadId");
  if (!slug || !threadId) return Response.json({ error: "Invalid request" }, { status: 400 });

  const session = await getAppUser(request.headers, slug);
  if (!session?.workspaceId) return new Response("Unauthorized", { status: 401 });

  const stream = resumeChatRun(
    { userId: session.userId, workspaceId: session.workspaceId },
    threadId,
  );
  return stream ? createUIMessageStreamResponse({ stream }) : new Response(null, { status: 204 });
}
