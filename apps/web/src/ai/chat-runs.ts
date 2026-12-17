import "server-only";
import type { UIMessage, UIMessageChunk } from "ai";

interface ChatRun {
  threadId: string;
  messages: UIMessage[];
  chunks: UIMessageChunk[];
  listeners: Set<ReadableStreamDefaultController<UIMessageChunk>>;
  controller: AbortController;
  waiting: boolean;
}

interface ChatRuns {
  active: Map<string, ChatRun>;
  waiting: Map<string, string>;
}

declare global {
  var $metisChatRuns: ChatRuns | undefined;
}

function state(): ChatRuns {
  globalThis.$metisChatRuns ??= { active: new Map(), waiting: new Map() };
  return globalThis.$metisChatRuns;
}

export interface ChatOwner {
  userId: string;
  workspaceId: string;
}

const prefixOf = (owner: ChatOwner) => `${owner.userId}:${owner.workspaceId}:`;
const keyOf = (owner: ChatOwner, threadId: string) => `${prefixOf(owner)}${threadId}`;

function subscribe(run: ChatRun): ReadableStream<UIMessageChunk> {
  let own: ReadableStreamDefaultController<UIMessageChunk>;
  return new ReadableStream({
    start(controller) {
      own = controller;
      for (const chunk of run.chunks) controller.enqueue(chunk);
      run.listeners.add(controller);
    },
    cancel() {
      run.listeners.delete(own);
    },
  });
}

async function pump(key: string, run: ChatRun, source: ReadableStream<UIMessageChunk>) {
  const runs = state();
  const reader = source.getReader();
  try {
    while (true) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- chunks arrive one after another
      const { done, value } = await reader.read();
      if (done) break;
      if (value.type === "tool-approval-request") run.waiting = true;
      run.chunks.push(value);
      for (const listener of run.listeners) listener.enqueue(value);
    }
    for (const listener of run.listeners) listener.close();
  } catch (err) {
    console.error("[assistant] a run stopped", err);
    for (const listener of run.listeners) listener.error(err);
  } finally {
    runs.active.delete(key);
    if (run.waiting) runs.waiting.set(key, run.threadId);
  }
}

export function chatRunning(owner: ChatOwner, threadId: string): boolean {
  return state().active.has(keyOf(owner, threadId));
}

export async function startChatRun(
  owner: ChatOwner,
  threadId: string,
  messages: UIMessage[],
  open: (signal: AbortSignal) => Promise<ReadableStream<UIMessageChunk> | null>,
): Promise<ReadableStream<UIMessageChunk> | null> {
  const { active, waiting } = state();
  const key = keyOf(owner, threadId);
  const run: ChatRun = {
    threadId,
    messages,
    chunks: [],
    listeners: new Set(),
    controller: new AbortController(),
    waiting: false,
  };
  active.set(key, run);
  waiting.delete(key);
  try {
    const source = await open(run.controller.signal);
    if (!source) {
      active.delete(key);
      return null;
    }
    const stream = subscribe(run);
    void pump(key, run, source);
    return stream;
  } catch (err) {
    active.delete(key);
    throw err;
  }
}

export function resumeChatRun(
  owner: ChatOwner,
  threadId: string,
): ReadableStream<UIMessageChunk> | null {
  const run = state().active.get(keyOf(owner, threadId));
  return run && run.messages.at(-1)?.role === "user" ? subscribe(run) : null;
}

export function runningMessages(owner: ChatOwner, threadId: string): UIMessage[] | null {
  return state().active.get(keyOf(owner, threadId))?.messages ?? null;
}

export function stopChatRun(owner: ChatOwner, threadId: string): void {
  state().active.get(keyOf(owner, threadId))?.controller.abort();
}

export function chatActivity(owner: ChatOwner): { running: string[]; waiting: string[] } {
  const { active, waiting } = state();
  const prefix = prefixOf(owner);
  return {
    running: [...active].filter(([key]) => key.startsWith(prefix)).map(([, run]) => run.threadId),
    waiting: [...waiting].filter(([key]) => key.startsWith(prefix)).map(([, id]) => id),
  };
}

export function forgetChat(owner: ChatOwner, threadId: string): void {
  stopChatRun(owner, threadId);
  state().waiting.delete(keyOf(owner, threadId));
}
