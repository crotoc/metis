"use client";

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@metis/ui/components/collapsible";
import { Spinner } from "@metis/ui/components/spinner";
import { cn } from "@metis/ui/lib/utils";
import { type DynamicToolUIPart, isToolUIPart, type ToolUIPart, type UIMessage } from "ai";
import {
  AlertTriangle,
  ChevronRight,
  type LucideIcon,
  ShieldCheck,
  Wrench,
  XCircle,
} from "lucide-react";
import { Fragment, type ReactNode, useEffect, useState } from "react";

import { isOneOf, isRecord, keysOf } from "@/lib/guards";
import type { Approval, Names } from "@/mastra/roster/entry";
import { isToolKey, toolEntry } from "@/mastra/roster/keys";

import { namesOf, type ResourceNames, useResourceNames } from "./resource-names";
import { TOOL_ICON_COMPONENTS } from "./tool-icons";

export type AnyToolPart = ToolUIPart | DynamicToolUIPart;
type JsonRecord = Record<string, unknown>;

export type ToolCopy = {
  icon: LucideIcon;
  loading: ReactNode;
  success: ReactNode;
  approval?: Approval;
};

function asRecord(value: unknown): JsonRecord | null {
  return isRecord(value) ? value : null;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function plural(count: number, singular: string, pluralValue = `${singular}s`) {
  return `${count} ${count === 1 ? singular : pluralValue}`;
}

function getToolName(part: AnyToolPart) {
  return part.type === "dynamic-tool" ? part.toolName : part.type.replace(/^tool-/, "");
}

function getErrorText(part: AnyToolPart) {
  const output = asRecord(part.output);
  return part.errorText ?? asString(output?.error);
}

export function toolCopy(part: AnyToolPart, names: Names): ToolCopy {
  const name = getToolName(part);
  const present = isToolKey(name) ? toolEntry(name).present : null;
  const label = isToolKey(name) ? toolEntry(name).label : name;
  return {
    icon: present ? TOOL_ICON_COMPONENTS[present.icon] : Wrench,
    loading: present?.running(part.input) ?? `${label}...`,
    success: present?.done(part.input, part.output) ?? `${label} finished`,
    approval: present?.approval(part.input, names) ?? undefined,
  };
}

type RowStatus = "running" | "approval" | "error" | "denied" | "done";

function rowStatus(part: AnyToolPart): RowStatus {
  if (part.state === "approval-requested") return "approval";
  if (part.state === "output-denied") return "denied";
  if (part.state === "output-available" && typeof part.output === "string") return "denied";
  if (part.state === "output-error" || getErrorText(part)) return "error";
  if (part.state === "output-available") return "done";
  return "running";
}

const HIDDEN_FIELDS = /^workspaceId$/;
const HTML_FIELD = /html/i;

function humanizeKey(key: string): string {
  const spaced = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function clip(text: string, max = 160): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function describeValue(key: string, value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "string") {
    return clip(HTML_FIELD.test(key) ? value.replace(/<[^>]*>/g, " ") : value);
  }
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return null;
    if (value.some((item) => typeof item === "object" && item !== null)) {
      return plural(value.length, "item");
    }
    const shown = value
      .slice(0, 3)
      .map((item) =>
        typeof item === "string" || typeof item === "number"
          ? String(item)
          : clip(JSON.stringify(item), 60),
      );
    const more = value.length > 3 ? ` +${value.length - 3} more` : "";
    return `${shown.join(", ")}${more}`;
  }
  return clip(JSON.stringify(value));
}

const RESOLVED_IDS = {
  mailboxId: { label: "Mailbox", names: "mailboxes" },
  driveId: { label: "Drive", names: "drives" },
  calendarAccountId: { label: "Calendar", names: "calendars" },
  addressBookId: { label: "Address book", names: "addressBooks" },
  memberId: { label: "Member", names: "members" },
} as const satisfies Record<string, { label: string; names: keyof ResourceNames }>;

const RESOLVED_ID_KEYS = keysOf(RESOLVED_IDS);

const ID_KEY = /(^ids?|Ids?)$/;

function describeId(key: string, raw: unknown): { label: string; value: string } | null {
  const label = humanizeKey(key.replace(ID_KEY, "")) || "Items";
  if (Array.isArray(raw))
    return raw.length > 0 ? { label, value: plural(raw.length, "item") } : null;
  if (typeof raw === "string" && raw.includes("/") && !raw.includes("://")) {
    return { label, value: raw.replace(/\/+$/, "") || "Top level" };
  }
  return null;
}

export function describeFields(
  value: unknown,
  names: ResourceNames,
): { label: string; value: string }[] {
  const record = asRecord(value);
  if (!record) return [];
  const fields: { label: string; value: string }[] = [];
  for (const [key, raw] of Object.entries(record)) {
    if (HIDDEN_FIELDS.test(key)) continue;
    if (isOneOf(RESOLVED_ID_KEYS, key)) {
      const { label, names: kind } = RESOLVED_IDS[key];
      const name = typeof raw === "string" ? names[kind][raw] : undefined;
      if (name) fields.push({ label, value: name });
      continue;
    }
    if (ID_KEY.test(key)) {
      const field = describeId(key, raw);
      if (field) fields.push(field);
      continue;
    }
    const text = describeValue(key, raw);
    if (text) fields.push({ label: humanizeKey(key), value: text });
  }
  return fields;
}

export function FieldList({ fields }: { fields: { label: string; value: string }[] }) {
  if (fields.length === 0) return null;
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-xs">
      {fields.map((field) => (
        <Fragment key={field.label}>
          <dt className="text-faint">{field.label}</dt>
          <dd className="wrap-anywhere text-foreground select-text">{field.value}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

function StatusIcon({ status, icon: Icon }: { status: RowStatus; icon: LucideIcon }) {
  if (status === "running") return <Spinner className="size-3.5 shrink-0" />;
  if (status === "approval") return <ShieldCheck className="size-3.5 shrink-0" />;
  if (status === "error") return <AlertTriangle className="size-3.5 shrink-0" />;
  if (status === "denied") return <XCircle className="size-3.5 shrink-0" />;
  return <Icon className="size-3.5 shrink-0" />;
}

function deniedReason(part: AnyToolPart): string | undefined {
  return part.state === "output-denied" ? part.approval.reason : undefined;
}

function rowText(part: AnyToolPart, copy: ToolCopy, status: RowStatus): ReactNode {
  if (status === "running") {
    if (part.state !== "approval-responded") return copy.loading;
    return part.approval.approved ? "Approved, running..." : "Declined, nothing changed";
  }
  if (status === "approval") return "Waiting for your approval";
  if (status === "error") return getErrorText(part) ?? "That step didn't work";
  if (status === "denied") {
    const reason = typeof part.output === "string" ? part.output : deniedReason(part);
    return reason?.startsWith("Not run") ? reason : "Declined, nothing changed";
  }
  return copy.success;
}

function useElapsed(running: boolean): number | null {
  const [seen] = useState(() => (running ? Date.now() : null));
  const [elapsed, setElapsed] = useState<number | null>(null);
  useEffect(() => {
    if (!running || seen === null) return;
    const timer = setInterval(() => setElapsed(Date.now() - seen), 200);
    return () => {
      clearInterval(timer);
      setElapsed(Date.now() - seen);
    };
  }, [running, seen]);
  return elapsed;
}

function summaryOf(fields: { label: string; value: string }[]): string {
  return clip(fields.map((f) => `${f.label}: ${f.value}`).join(" · "), 140);
}

function ToolRow({ part, names }: { part: AnyToolPart; names: ResourceNames }) {
  const [open, setOpen] = useState(false);
  const copy = toolCopy(part, namesOf(names));
  const status = rowStatus(part);
  const input = describeFields(part.input, names);
  const output = status === "done" ? describeFields(part.output, names) : [];
  const hasDetail = input.length > 0 || output.length > 0;
  const elapsed = useElapsed(status === "running");
  const summary = summaryOf(input);

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger
        disabled={!hasDetail}
        className={cn(
          "group/row flex w-full min-w-0 items-start gap-2 rounded-md px-1.5 py-1 text-left text-[13px] text-foreground transition-colors enabled:hover:bg-hover",
          (status === "error" || status === "denied") && "text-destructive-text",
        )}
      >
        <span className={cn("mt-0.5", status === "done" && "text-brand-text")}>
          <StatusIcon icon={copy.icon} status={status} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate">{rowText(part, copy, status)}</span>
          {summary && (
            <span className="block truncate text-xs text-muted-foreground">
              <code className="font-mono text-[11px]">{getToolName(part)}</code> · {summary}
            </span>
          )}
        </span>
        {elapsed !== null && (
          <span className="mt-0.5 shrink-0 text-xs text-muted-foreground tabular-nums">
            {(elapsed / 1000).toFixed(1)}s
          </span>
        )}
        {hasDetail && (
          <ChevronRight className="mt-1 size-3 shrink-0 text-faint transition-transform group-data-panel-open/row:rotate-90" />
        )}
      </CollapsibleTrigger>
      {hasDetail && (
        <CollapsibleContent>
          <div className="mt-0.5 mb-1 ml-6 flex max-h-64 flex-col gap-2 overflow-auto rounded-md border border-border-soft bg-panel px-2.5 py-2">
            {input.length > 0 && <FieldList fields={input} />}
            {output.length > 0 && (
              <div className="border-border-soft border-t pt-2">
                <FieldList fields={output} />
              </div>
            )}
          </div>
        </CollapsibleContent>
      )}
    </Collapsible>
  );
}

const BULK_TOOL = "runBulkMail";

export function bulkJobId(part: AnyToolPart): string | null {
  if (getToolName(part) !== BULK_TOOL) return null;
  return asString(asRecord(part.input)?.jobId) ?? null;
}

export function scansSubscriptions(part: AnyToolPart): boolean {
  return getToolName(part) === "findSubscriptions";
}

const INTERNAL_TOOLS = new Set(["search_tools", "load_tool"]);

export function isInternalTool(part: AnyToolPart): boolean {
  return INTERNAL_TOOLS.has(getToolName(part));
}

const SHOWN_WHEN_DONE = 4;

export function AgentToolGroup({ parts, live = false }: { parts: AnyToolPart[]; live?: boolean }) {
  const names = useResourceNames();
  const [all, setAll] = useState(false);
  const failed = parts.filter((p) => rowStatus(p) === "error").length;
  const hidden = live || all ? 0 : Math.max(0, parts.length - SHOWN_WHEN_DONE);

  return (
    <div className="not-prose my-1.5 border-border border-l-2 pl-2">
      {(hidden > 0 || all) && (
        <button
          type="button"
          onClick={() => setAll(!all)}
          className="flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
        >
          <ChevronRight className={cn("size-3 transition-transform", all && "rotate-90")} />
          {all ? "Show fewer steps" : plural(hidden, "earlier step")}
          {failed > 0 && <span className="text-destructive-text">· {failed} failed</span>}
        </button>
      )}
      {parts.slice(hidden).map((part) => (
        <ToolRow key={part.toolCallId} names={names} part={part} />
      ))}
    </div>
  );
}

export function useActivityLine(messages: readonly UIMessage[]): string {
  const names = useResourceNames();
  const last = messages.at(-1);
  if (!last || last.role !== "assistant") return "Reading your message";
  const tools = last.parts.filter(isToolUIPart);
  const running = tools.filter((p) => rowStatus(p) === "running");
  const current = running.at(-1);
  if (current) {
    const text = rowText(current, toolCopy(current, namesOf(names)), "running");
    const label = typeof text === "string" ? text.replace(/\.+$/, "") : "Working";
    return running.length > 1 ? `${label} (${running.length} at once)` : label;
  }
  if (last.parts.at(-1)?.type === "text") return "Writing the answer";
  return tools.length > 0 ? "Thinking about the next step" : "Thinking";
}

export type PendingApproval = AnyToolPart & {
  state: "approval-requested";
  approval: { id: string };
};

export function pendingApproval(messages: readonly UIMessage[]): PendingApproval | null {
  const last = messages.at(-1);
  if (!last || last.role !== "assistant") return null;
  return (
    last.parts.find(
      (part): part is PendingApproval =>
        isToolUIPart(part) && part.state === "approval-requested" && !!part.approval,
    ) ?? null
  );
}

function gated(part: AnyToolPart): boolean {
  const name = getToolName(part);
  return isToolKey(name) && toolEntry(name).sensitive;
}

export interface ApprovalQueue {
  position: number;
  total: number;
  later: string[];
}

export function approvalQueue(
  messages: readonly UIMessage[],
  pending: PendingApproval,
): ApprovalQueue {
  const last = messages.at(-1);
  if (!last) return { position: 1, total: 1, later: [] };
  const stepStart = last.parts.findLastIndex((part) => part.type === "step-start");
  const calls = last.parts
    .slice(stepStart + 1)
    .filter(isToolUIPart)
    .filter(gated);
  const at = calls.findIndex((part) => part.toolCallId === pending.toolCallId);
  if (at === -1) return { position: 1, total: 1, later: [] };
  const later = calls
    .slice(at + 1)
    .filter((part) => part.state === "input-available")
    .map((part) => part.toolCallId);
  return { position: at + 1, total: calls.length, later };
}
