import { createUIMessageStreamResponse, isToolUIPart, type UIMessage } from "ai";

import { approvalStatuses, markDeclined, withdrawApprovals } from "@/ai/approval-store";
import { chatRunning, startChatRun } from "@/ai/chat-runs";
import { parseUIMessages } from "@/ai/messages";
import { getAppUser } from "@/auth/session";
import { streamWorkspaceChat } from "@/mastra/chat-streams";
import { ownsThread, workspaceMemory } from "@/mastra/memory";
import { workspaceChatInputSchema } from "@/server/schema";
import { aiEnabled, withoutAiKey } from "@/services/llm";
import { rateLimit, tooManyRequests } from "@/services/rate-limit";
import { RATE_LIMITS } from "@/services/rate-limits";
import { APPROVAL_SUPERSEDED } from "@/types/ai-approval";

const EXPIRED_ANSWER =
  "This approval was withdrawn: it waited more than 30 minutes or a newer message replaced it. Nothing was run.";

function answeredCalls(message: UIMessage | undefined) {
  if (message?.role !== "assistant") return [];
  return message.parts
    .filter(isToolUIPart)
    .flatMap((part) =>
      part.state === "approval-responded"
        ? [{ toolCallId: part.toolCallId, approved: part.approval.approved }]
        : [],
    );
}

type Part = UIMessage["parts"][number];

function dropAnswers(messages: UIMessage[], stale: Set<string>): UIMessage[] {
  const withdraw = (part: Part): Part => {
    if (!isToolUIPart(part) || part.state !== "approval-responded") return part;
    if (!stale.has(part.toolCallId)) return part;
    const { approval, ...rest } = part;
    return { ...rest, state: "output-denied", approval: { id: approval.id, approved: false } };
  };
  return messages.map((message) => ({ ...message, parts: message.parts.map(withdraw) }));
}

export async function POST(request: Request) {
  if (!aiEnabled()) return new Response(null, { status: 404 });

  let json: unknown;
  try {
    json = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = workspaceChatInputSchema.safeParse(json);
  if (!parsed.success) {
    return Response.json({ error: "Invalid request body" }, { status: 400 });
  }

  const body = parsed.data;
  const messages = await parseUIMessages(body.messages);
  if (!messages) {
    return Response.json({ error: "Invalid request body" }, { status: 400 });
  }
  const session = await getAppUser(request.headers, body.workspaceSlug);
  if (!session?.workspaceId || !session.workspaceRole) {
    return new Response("Unauthorized", { status: 401 });
  }

  const threadId = body.threadId ?? `ws-${session.workspaceId}-${session.userId}`;
  const existingThread = await workspaceMemory.getThreadById({ threadId });
  if (existingThread && !ownsThread(existingThread, session.userId, session.workspaceId)) {
    return new Response("Not found", { status: 404 });
  }

  const rl = await rateLimit(session.userId, RATE_LIMITS.aiWorkspaceChat);
  if (!rl.ok) return tooManyRequests(rl);

  const keyless = await withoutAiKey(session.userId);
  if (keyless) return keyless;

  const owner = { userId: session.userId, workspaceId: session.workspaceId };
  if (chatRunning(owner, threadId)) {
    return Response.json(
      { error: "This chat is still working on your last message. Wait for it, or stop it first." },
      { status: 409 },
    );
  }

  let turnMessages = messages;
  const answers = answeredCalls(messages.at(-1));
  if (answers.length === 0 || body.trigger === "regenerate-message") {
    if (existingThread) await withdrawApprovals(session.userId, threadId, APPROVAL_SUPERSEDED);
  } else {
    const answered = messages.flatMap((message) =>
      answeredCalls(message).map((call) => call.toolCallId),
    );
    const statuses = await approvalStatuses(session.userId, answered);
    const live = answers.filter((call) => statuses.get(call.toolCallId) === "waiting");
    if (live.length === 0 && answers.some((call) => statuses.has(call.toolCallId))) {
      return Response.json({ error: EXPIRED_ANSWER, withdrawn: true }, { status: 409 });
    }
    await markDeclined(
      session.userId,
      live.filter((call) => !call.approved).map((call) => call.toolCallId),
    );
    const stale = new Set(
      answered.filter((id) => statuses.has(id) && statuses.get(id) !== "waiting"),
    );
    if (stale.size > 0) turnMessages = dropAnswers(messages, stale);
  }

  const principal = { ...owner, workspaceRole: session.workspaceRole };
  const stream = await startChatRun(owner, threadId, turnMessages, (signal) =>
    streamWorkspaceChat(
      principal,
      request.headers,
      {
        messages: turnMessages,
        trigger: body.trigger,
        threadId,
        threadExists: Boolean(existingThread),
      },
      signal,
    ),
  );
  if (!stream) {
    return Response.json({ error: "AI is turned off for this workspace" }, { status: 403 });
  }

  return createUIMessageStreamResponse({ stream });
}
