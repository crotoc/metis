"use client";

import { useQuery } from "@tanstack/react-query";

import { useWorkspaceSlug } from "@/hooks/use-workspace-path";
import { orpc, rpc } from "@/lib/orpc";
import { refreshQuery } from "@/lib/query-client";
import type { MailJobView } from "@/server/schema";

const ACTIVE_POLL_MS = 1_500;

export function jobActive(job: MailJobView | null | undefined): boolean {
  return job?.status === "queued" || job?.status === "running";
}

export function useMailJob(jobId: string): {
  job: MailJobView | null;
  loading: boolean;
  cancel: () => Promise<void>;
} {
  const workspaceSlug = useWorkspaceSlug();
  const input = { workspaceSlug, jobId };
  const query = useQuery(
    rpc.mailJobs.get.queryOptions({
      input,
      staleTime: 0,
      refetchInterval: (q) => (jobActive(q.state.data?.job) ? ACTIVE_POLL_MS : false),
    }),
  );
  return {
    job: query.data?.job ?? null,
    loading: query.isPending,
    cancel: async () => {
      await orpc.mailJobs.cancel(input);
      await refreshQuery(rpc.mailJobs.get.queryKey({ input }));
      await refreshQuery(rpc.mailJobs.list.queryKey({ input: { workspaceSlug } }));
    },
  };
}
