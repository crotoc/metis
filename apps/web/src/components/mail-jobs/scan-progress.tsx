"use client";

import { Spinner } from "@metis/ui/components/spinner";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Check } from "lucide-react";

import { useWorkspaceSlug } from "@/hooks/use-workspace-path";
import { rpc } from "@/lib/orpc";

const POLL_MS = 1_500;

export function ScanProgress({ active }: { active: boolean }) {
  const workspaceSlug = useWorkspaceSlug();
  const { data } = useQuery(
    rpc.mailJobs.scans.queryOptions({
      input: { workspaceSlug },
      staleTime: 0,
      refetchInterval: (q) =>
        active || q.state.data?.scans.some((s) => s.status === "running") ? POLL_MS : false,
    }),
  );
  if (!data || data.scans.length === 0) return null;
  const running = data.scans.filter((s) => s.status === "running").length;
  return (
    <div className="my-2 max-w-lg rounded-lg border border-border-soft bg-panel px-3 py-2.5">
      <p className="text-[13px] font-medium text-foreground">
        {running > 0
          ? `Scanning for mailing lists · ${running} ${running === 1 ? "mailbox" : "mailboxes"} to go`
          : "Mailing list scan finished"}
      </p>
      <ul className="mt-1.5 flex flex-col gap-1 text-xs">
        {data.scans.map((scan) => (
          <li key={scan.mailbox} className="flex items-center gap-2">
            {scan.status === "running" && <Spinner className="size-3 shrink-0" />}
            {scan.status === "done" && <Check className="size-3 shrink-0 text-brand-text" />}
            {scan.status === "failed" && (
              <AlertTriangle className="size-3 shrink-0 text-destructive-text" />
            )}
            <span className="min-w-0 flex-1 truncate text-foreground">{scan.mailbox}</span>
            <span className="shrink-0 text-muted-foreground tabular-nums">
              {scan.status === "failed"
                ? (scan.error ?? "Failed")
                : scan.status === "done"
                  ? `${scan.scanned} checked · ${scan.senders} lists`
                  : scan.senders > 0
                    ? `${scan.scanned} checked · ${scan.senders} lists so far`
                    : `${scan.scanned} checked`}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
