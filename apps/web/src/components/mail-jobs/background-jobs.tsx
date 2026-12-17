"use client";

import { Button } from "@metis/ui/components/button";
import { Popover, PopoverContent, PopoverTrigger } from "@metis/ui/components/popover";
import { Spinner } from "@metis/ui/components/spinner";
import { useQuery } from "@tanstack/react-query";
import { ListChecks } from "lucide-react";

import { useWorkspaceSlug } from "@/hooks/use-workspace-path";
import { orpc, rpc } from "@/lib/orpc";

import { MailJobCard } from "./mail-job-progress";
import { jobActive } from "./use-mail-job";

const ACTIVE_POLL_MS = 2_000;
const IDLE_POLL_MS = 15_000;

export function BackgroundJobs() {
  const workspaceSlug = useWorkspaceSlug();
  const query = useQuery(
    rpc.mailJobs.list.queryOptions({
      input: { workspaceSlug },
      refetchInterval: (q) => (q.state.data?.jobs.some(jobActive) ? ACTIVE_POLL_MS : IDLE_POLL_MS),
    }),
  );
  const jobs = query.data?.jobs ?? [];
  const active = jobs.filter(jobActive).length;

  async function cancel(jobId: string) {
    await orpc.mailJobs.cancel({ workspaceSlug, jobId });
    await query.refetch();
  }

  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button size="sm" variant="outline">
            {active > 0 ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <ListChecks data-icon="inline-start" />
            )}
            {active > 0 ? `${active} running` : "Background jobs"}
          </Button>
        }
      />
      <PopoverContent align="end" className="max-h-96 w-96 overflow-y-auto">
        {jobs.length === 0 ? (
          <p className="text-xs text-faint">
            Bulk deletes, archives and clean-ups the assistant starts show here.
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            {jobs.map((job) => (
              <MailJobCard key={job.id} job={job} onCancel={() => void cancel(job.id)} />
            ))}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
