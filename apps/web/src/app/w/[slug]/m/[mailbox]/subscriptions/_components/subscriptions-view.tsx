"use client";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@metis/ui/components/alert-dialog";
import { Button } from "@metis/ui/components/button";
import { ScrollArea } from "@metis/ui/components/scroll-area";
import { cn } from "@metis/ui/lib/utils";
import { useQuery } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, BellOff, Check, Loader2, MailX, RefreshCw } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";

import { MailJobProgress } from "@/components/mail-jobs/mail-job-progress";
import { MobileAsideTrigger } from "@/components/mobile-aside";
import { useMailboxScope } from "@/hooks/use-workspace-path";
import { orpc, rpc } from "@/lib/orpc";
import { refreshQuery } from "@/lib/query-client";
import { formatRelativeDate } from "@/lib/utils";
import type { MailJobView, SenderOverview } from "@/server/schema";
import type { UnsubscribeMethod } from "@/types/mail";
import { SENDER_CLEANUPS, type SenderCleanup } from "@/types/mail-job";

type Sender = SenderOverview["senders"][number];

const NO_SENDERS: Sender[] = [];

type SenderSortKey = "sender" | "count" | "latest";
interface SenderSort {
  key: SenderSortKey;
  dir: "asc" | "desc";
}

function sortSenders<
  T extends { senderName?: string; senderEmail: string; count: number; latestDate: string },
>(senders: readonly T[], sort: SenderSort): T[] {
  const sign = sort.dir === "asc" ? 1 : -1;
  return senders.toSorted((a, b) => {
    if (sort.key === "count") return sign * (a.count - b.count);
    if (sort.key === "latest") return sign * (Date.parse(a.latestDate) - Date.parse(b.latestDate));
    return sign * (a.senderName || a.senderEmail).localeCompare(b.senderName || b.senderEmail);
  });
}

function SortHeader({
  label,
  sortKey,
  sort,
  onSort,
  className,
}: {
  label: string;
  sortKey: SenderSortKey;
  sort: SenderSort;
  onSort: (sort: SenderSort) => void;
  className?: string;
}) {
  const active = sort.key === sortKey;
  return (
    <th
      className={cn("pb-2 font-medium", className)}
      aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
    >
      <button
        type="button"
        onClick={() =>
          onSort({
            key: sortKey,
            dir: active
              ? sort.dir === "asc"
                ? "desc"
                : "asc"
              : sortKey === "sender"
                ? "asc"
                : "desc",
          })
        }
        className={cn(
          "inline-flex items-center gap-1 hover:text-foreground",
          active && "text-foreground",
        )}
      >
        {label}
        {active &&
          (sort.dir === "asc" ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />)}
      </button>
    </th>
  );
}

const METHOD_LABEL: Record<UnsubscribeMethod, string> = {
  one_click: "Automatic",
  mailto: "We'll email them",
  link: "Finish on their site",
};

const POLL_MS = 2_000;

type LeaveOptions = NonNullable<MailJobView["options"]>;

const CLEANUP_LABEL: Record<SenderCleanup, string> = {
  keep: "Keep it",
  archive: "Archive it",
  trash: "Move it to the trash",
};

function isLeft(sender: Sender): boolean {
  return sender.entries.every((e) => e.status === "done");
}

function LeaveDialog({
  senders,
  onClose,
  onConfirm,
}: {
  senders: Sender[];
  onClose: () => void;
  onConfirm: (options: LeaveOptions) => void;
}) {
  const [cleanup, setCleanup] = useState<SenderCleanup>("keep");
  const [autoArchive, setAutoArchive] = useState(true);
  const emails = senders.reduce((sum, s) => sum + s.count, 0);
  return (
    <AlertDialog open onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            Unsubscribe from {senders.length} {senders.length === 1 ? "sender" : "senders"}?
          </AlertDialogTitle>
          <AlertDialogDescription>
            {senders
              .slice(0, 8)
              .map((s) => s.senderName || s.senderEmail)
              .join(", ")}
            {senders.length > 8 && ` and ${senders.length - 8} more`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <fieldset className="flex flex-col gap-1.5 text-[13px]">
          <legend className="mb-1.5 text-muted-foreground">
            The {emails} {emails === 1 ? "email" : "emails"} they already sent to your inbox
          </legend>
          {SENDER_CLEANUPS.map((value) => (
            <label key={value} className="flex items-center gap-2">
              <input
                type="radio"
                name="cleanup"
                className="accent-brand"
                checked={cleanup === value}
                onChange={() => setCleanup(value)}
              />
              {CLEANUP_LABEL[value]}
            </label>
          ))}
        </fieldset>
        <label className="flex items-center gap-2 text-[13px]">
          <input
            type="checkbox"
            className="accent-brand"
            checked={autoArchive}
            onChange={(e) => setAutoArchive(e.target.checked)}
          />
          Archive anything they still send
        </label>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={() => onConfirm({ cleanup, autoArchive })}>
            Unsubscribe
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function SubscriptionsView() {
  const scope = useMailboxScope();
  const overview = rpc.mail.subscriptions.overview;
  const [jobId, setJobId] = useState<string | null>(null);
  const query = useQuery(
    overview.queryOptions({
      input: scope,
      refetchInterval: (q) => (q.state.data?.scanning || jobId ? POLL_MS : false),
    }),
  );
  const senders: Sender[] = query.data?.senders ?? NO_SENDERS;
  const scanned = query.data?.scanned ?? 0;
  const scanning = query.data?.scanning ?? 0;
  const loading = query.isPending || (scanning > 0 && senders.length === 0);
  const error = query.error ? query.error.message || "Failed to scan subscriptions" : null;
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [asking, setAsking] = useState<Sender[] | null>(null);
  const [sort, setSort] = useState<SenderSort>({ key: "count", dir: "desc" });

  async function rescan() {
    setSelected(new Set());
    try {
      await orpc.mail.subscriptions.rescan(scope);
      await refreshQuery(overview.queryKey({ input: scope }));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not start the scan");
    }
  }

  const selectable = senders.filter((s) => !isLeft(s));
  const sorted = useMemo(() => sortSenders(senders, sort), [senders, sort]);
  const allSelected = selectable.length > 0 && selectable.every((s) => selected.has(s.senderEmail));

  function toggle(senderEmail: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(senderEmail)) next.delete(senderEmail);
      else next.add(senderEmail);
      return next;
    });
  }

  function toggleAll() {
    setSelected(allSelected ? new Set() : new Set(selectable.map((s) => s.senderEmail)));
  }

  async function leave(targets: Sender[], options: LeaveOptions) {
    setAsking(null);
    setSelected(new Set());
    try {
      const { job } = await orpc.mail.subscriptions.leave({
        ...scope,
        senderEmails: targets.map((t) => t.senderEmail),
        options,
      });
      setJobId(job?.id ?? null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Unsubscribe failed");
    }
  }

  async function setAutoArchive(senderEmail: string, on: boolean) {
    try {
      await orpc.mail.subscriptions.autoArchive({ ...scope, senderEmail, on });
      await refreshQuery(overview.queryKey({ input: scope }));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not change that");
    }
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-background">
      <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border-soft px-6 py-4">
        <MobileAsideTrigger className="-ml-1.5 size-8 shrink-0" />
        <MailX className="h-4 w-4 text-primary" strokeWidth={1.8} />
        <h1 className="text-[18px] font-medium tracking-tight">Subscriptions</h1>
        {!loading && (
          <span className="text-[12px] text-faint max-md:order-last max-md:w-full">
            {senders.length} {senders.length === 1 ? "sender" : "senders"} found in your latest{" "}
            {scanned} inbox emails
            {scanning > 0 && ` · still scanning ${scanning}`}
          </span>
        )}
        <div className="ml-auto flex items-center gap-2">
          {selected.size > 0 && (
            <Button
              size="sm"
              onClick={() => setAsking(senders.filter((s) => selected.has(s.senderEmail)))}
            >
              <BellOff className="h-3.5 w-3.5" />
              Unsubscribe ({selected.size})
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={() => void rescan()}
            disabled={query.isPending || scanning > 0}
            className="text-[12px] text-muted-foreground"
          >
            <RefreshCw
              className={cn("h-3.5 w-3.5", (query.isPending || scanning > 0) && "animate-spin")}
            />
            Rescan
          </Button>
        </div>
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <div className="px-6 py-6">
          {jobId && <MailJobProgress jobId={jobId} />}
          {query.data?.errors.map((e) => (
            <p key={e.mailbox} className="mb-2 text-[12px] text-destructive-text">
              {e.mailbox}: {e.error}
            </p>
          ))}
          {loading ? (
            <div className="flex flex-col items-center justify-center gap-3 py-12">
              <Loader2 className="h-5 w-5 animate-spin opacity-50" />
              <p className="text-[13px] text-faint">
                Scanning for mailing lists… {scanned} emails read so far. You can leave this page.
              </p>
            </div>
          ) : error ? (
            <div className="rounded-xl border border-border bg-surface px-6 py-12 text-center">
              <p className="text-[14px] text-faint">{error}</p>
            </div>
          ) : senders.length === 0 ? (
            <div className="rounded-xl border border-border bg-surface px-6 py-12 text-center">
              <MailX className="mx-auto mb-3 h-8 w-8 opacity-30" strokeWidth={1.5} />
              <p className="text-[14px] text-faint">
                No mailing lists found in your recent inbox. Newsletters and promotional senders
                with an unsubscribe option will show up here.
              </p>
            </div>
          ) : (
            <table className="w-full table-fixed border-collapse text-[13px]">
              <thead>
                <tr className="border-b border-border text-left text-[11px] font-medium text-faint">
                  <th className="w-8 pb-2">
                    <input
                      type="checkbox"
                      checked={allSelected}
                      onChange={toggleAll}
                      aria-label="Select all senders"
                      className="size-3.5 accent-brand"
                    />
                  </th>
                  <SortHeader label="Sender" sortKey="sender" sort={sort} onSort={setSort} />
                  <SortHeader
                    label="Emails"
                    sortKey="count"
                    sort={sort}
                    onSort={setSort}
                    className="w-20 text-right"
                  />
                  <SortHeader
                    label="Last received"
                    sortKey="latest"
                    sort={sort}
                    onSort={setSort}
                    className="w-32 max-md:hidden"
                  />
                  <th className="w-28 pb-2 font-medium max-md:hidden">Method</th>
                  <th className="w-32 pb-2" aria-label="Action" />
                </tr>
              </thead>
              <tbody>
                {sorted.map((s) => {
                  const left = isLeft(s);
                  const manual = !left && s.entries.some((e) => e.status === "manual");
                  const archiving = s.entries.some((e) => e.autoArchive);
                  const primaryMethod = s.methods[0] ?? "link";
                  return (
                    <tr
                      key={s.senderEmail}
                      className={cn("border-b border-border-soft align-top", left && "opacity-70")}
                    >
                      <td className="py-2.5">
                        <input
                          type="checkbox"
                          checked={selected.has(s.senderEmail)}
                          onChange={() => toggle(s.senderEmail)}
                          disabled={left}
                          className="mt-0.5 size-3.5 accent-brand"
                          aria-label={`Select ${s.senderName || s.senderEmail}`}
                        />
                      </td>
                      <td className="min-w-0 py-2.5 pr-3">
                        <div
                          className="truncate font-medium text-foreground"
                          title={`${s.senderEmail}\nLatest: ${s.latestSubject}`}
                        >
                          {s.senderName || s.senderEmail}
                        </div>
                        {s.entries.length > 1 && (
                          <div className="truncate text-[11px] text-faint">
                            {s.entries.map((e) => e.mailbox).join(", ")}
                          </div>
                        )}
                        {manual && (
                          <div className="mt-0.5 text-[11px] text-primary">
                            This sender needs you to finish on their own page.
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 pr-3 text-right tabular-nums text-muted-foreground">
                        {s.count}
                      </td>
                      <td className="py-2.5 pr-3 tabular-nums text-faint max-md:hidden">
                        {formatRelativeDate(s.latestDate)}
                      </td>
                      <td className="py-2.5 pr-3 text-[12px] text-faint max-md:hidden">
                        {METHOD_LABEL[primaryMethod]}
                      </td>
                      <td className="py-2 text-right">
                        {left ? (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] text-primary">
                            <Check className="size-3" strokeWidth={2.5} />
                            Unsubscribed
                          </span>
                        ) : (
                          <Button
                            variant="outline"
                            size="xs"
                            onClick={() => setAsking([s])}
                            className="text-[11px] text-muted-foreground"
                          >
                            <BellOff className="size-3" />
                            {manual ? "Try again" : "Unsubscribe"}
                          </Button>
                        )}
                        {(left || manual) && (
                          <Button
                            variant="ghost"
                            size="xs"
                            onClick={() => void setAutoArchive(s.senderEmail, !archiving)}
                            className="text-[11px] text-faint"
                          >
                            {archiving ? "Stop auto-archive" : "Auto-archive"}
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </ScrollArea>
      {asking && (
        <LeaveDialog
          senders={asking}
          onClose={() => setAsking(null)}
          onConfirm={(options) => void leave(asking, options)}
        />
      )}
    </div>
  );
}
