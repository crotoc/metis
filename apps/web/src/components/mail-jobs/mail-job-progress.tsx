"use client";

import { Button } from "@metis/ui/components/button";
import { Progress } from "@metis/ui/components/progress";
import { AlertTriangle, Check, CircleSlash } from "lucide-react";

import type { MailJobView } from "@/server/schema";
import { MAIL_JOB_COPY } from "@/types/mail-job";

import { jobActive, useMailJob } from "./use-mail-job";

const OLD_MAIL = {
  keep: "Old mail stays where it is.",
  archive: "Their old inbox mail is archived.",
  trash: "Their old inbox mail moves to the trash.",
};

function counted(job: MailJobView): string {
  const noun = job.action === "unsubscribe" ? "subscription" : "email";
  return `${job.total} ${job.total === 1 ? noun : `${noun}s`}`;
}

function jobLine(job: MailJobView): string {
  const copy = MAIL_JOB_COPY[job.action];
  const failed = job.failed > 0 ? `, ${job.failed} failed` : "";
  if (job.status === "queued") return `Waiting to start · ${counted(job)}`;
  if (job.status === "running") {
    return `${copy.running} ${job.done + job.failed} / ${job.total}${failed}`;
  }
  if (job.status === "cancelled") return `Stopped · ${job.done} of ${job.total} done${failed}`;
  if (job.status === "failed") return `Nothing was changed${failed}`;
  const manual = job.mailboxes.reduce((sum, m) => sum + (m.manual?.length ?? 0), 0);
  const left = manual > 0 ? `, ${manual} to finish on their site` : "";
  return `${copy.done} ${job.done - manual} of ${job.total}${left}${failed}`;
}

export function MailJobCard({ job, onCancel }: { job: MailJobView; onCancel: () => void }) {
  const active = jobActive(job);
  const problems = job.mailboxes.filter((m) => m.error);
  return (
    <div className="rounded-lg border border-border-soft bg-panel px-3 py-2.5">
      <div className="flex items-center gap-2">
        {job.status === "completed" && <Check className="size-3.5 shrink-0 text-brand-text" />}
        {job.status === "failed" && (
          <AlertTriangle className="size-3.5 shrink-0 text-destructive-text" />
        )}
        {job.status === "cancelled" && <CircleSlash className="size-3.5 shrink-0 text-faint" />}
        <p className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground">
          {job.title}
        </p>
        {active && (
          <Button size="xs" variant="ghost" onClick={onCancel}>
            Stop
          </Button>
        )}
      </div>
      {active && (
        <Progress
          aria-label={job.title}
          className="mt-2"
          value={job.total > 0 ? ((job.done + job.failed) / job.total) * 100 : 0}
        />
      )}
      <p className="mt-1.5 text-xs text-muted-foreground tabular-nums">{jobLine(job)}</p>
      {job.mailboxes.flatMap((m) =>
        (m.manual ?? []).map(({ sender, url }) => (
          <p key={`${m.mailbox}:${sender}`} className="mt-1 truncate text-xs">
            <a
              className="text-brand-text underline"
              href={url}
              rel="noopener noreferrer"
              target="_blank"
            >
              {sender}
            </a>
          </p>
        )),
      )}
      {problems.map((m) => (
        <p key={m.mailbox} className="mt-1 text-xs wrap-anywhere text-destructive-text">
          {m.mailbox}: {m.error}
        </p>
      ))}
    </div>
  );
}

export function MailJobProgress({ jobId }: { jobId: string }) {
  const { job, cancel } = useMailJob(jobId);
  return job ? (
    <div className="my-2 max-w-md">
      <MailJobCard job={job} onCancel={() => void cancel()} />
    </div>
  ) : null;
}

function spread(samples: MailJobView["samples"]): MailJobView["samples"] {
  const seen = new Map<string, number>();
  return samples
    .map((sample) => {
      const rank = seen.get(sample.mailbox) ?? 0;
      seen.set(sample.mailbox, rank + 1);
      return { sample, rank };
    })
    .toSorted((a, b) => a.rank - b.rank)
    .map(({ sample }) => sample);
}

export function MailJobApproval({ jobId }: { jobId: string }) {
  const { job, loading } = useMailJob(jobId);
  if (!job) {
    return (
      <p className="text-xs text-muted-foreground">
        {loading ? "Loading the list…" : "This list is gone. Decline, then ask again."}
      </p>
    );
  }
  const copy = MAIL_JOB_COPY[job.action];
  return (
    <div className="text-xs">
      <p className="text-[13px] font-medium text-foreground">
        {job.action === "unsubscribe"
          ? `Unsubscribe from ${counted(job)}`
          : `${copy.verb} ${counted(job)}`}
        : {job.title}
      </p>
      <ul className="mt-1 flex flex-col gap-0.5">
        {job.mailboxes.map((m) => (
          <li key={m.mailbox} className="flex justify-between gap-3">
            <span className="min-w-0 truncate text-muted-foreground">{m.mailbox}</span>
            <span className="shrink-0 text-foreground tabular-nums">
              {m.error ?? (m.capped ? `first ${m.count}` : m.count)}
            </span>
          </li>
        ))}
      </ul>
      {job.samples.length > 0 && (
        <ul className="mt-1.5 max-h-40 overflow-y-auto border-border-soft border-t pt-1.5 text-faint">
          {spread(job.samples).map((s, i) => (
            <li key={`${s.mailbox}-${i}`} className="truncate">
              {s.from} · {s.subject}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-1.5 text-faint">
        {job.samples.length < job.total
          ? `Showing ${job.samples.length} of ${job.total}. `
          : "This is the whole list. "}
        {job.options && `${OLD_MAIL[job.options.cleanup]} `}
        {job.options?.autoArchive && "Anything they still send is archived. "}
        {job.action === "trash" ? "They move to each mailbox's trash. " : ""}Runs in the background.
      </p>
    </div>
  );
}
