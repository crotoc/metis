"use client";

import { useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { toast } from "sonner";

import { rpc } from "@/lib/orpc";
import { assistantPath } from "@/workspace/path";

const RUNNING_POLL_MS = 2_000;
const IDLE_POLL_MS = 8_000;

export interface AssistantActivity {
  running: string[];
  waiting: string[];
}

const NONE: AssistantActivity = { running: [], waiting: [] };

export function useAssistantActivity(workspaceSlug: string, enabled = true): AssistantActivity {
  return (
    useQuery(
      rpc.assistant.activity.queryOptions({
        input: { workspaceSlug },
        enabled: enabled && workspaceSlug !== "",
        refetchInterval: (q) => (q.state.data?.running.length ? RUNNING_POLL_MS : IDLE_POLL_MS),
      }),
    ).data ?? NONE
  );
}

export function useAssistantNotices(
  workspaceSlug: string,
  activity: AssistantActivity,
  openThreadId: string | null,
): void {
  const router = useRouter();
  const before = useRef<AssistantActivity>(NONE);
  const told = useRef(new Set<string>());

  useEffect(() => {
    const previous = before.current;
    before.current = activity;
    for (const id of told.current) if (!activity.waiting.includes(id)) told.current.delete(id);
    const ended = previous.running.filter((id) => !activity.running.includes(id));
    for (const id of new Set([...ended, ...activity.waiting])) {
      const waits = activity.waiting.includes(id);
      if (waits && told.current.has(id)) continue;
      if (waits) told.current.add(id);
      if (id === openThreadId && document.visibilityState === "visible") continue;
      const open = {
        label: "Open",
        onClick: () => router.push(assistantPath(workspaceSlug, id)),
      };
      if (waits) toast.warning("The assistant needs your approval", { action: open });
      else toast.success("The assistant finished", { action: open });
    }
  }, [activity, openThreadId, router, workspaceSlug]);
}
