"use client";

import { cn } from "@metis/ui/lib/utils";
import { isToolUIPart, type UIMessage } from "ai";
import { Brain, CalendarDays, ChevronRight, File, Mail, UserRound } from "lucide-react";
import { Fragment, useState } from "react";

import { hasReferences } from "@/ai/references";
import { TURN_PART_TYPE, turnEnvelopeSchema } from "@/ai/turn";

import { Message, MessageContent, MessageResponse } from "../ai-elements/message";
import { MailJobProgress } from "../mail-jobs/mail-job-progress";
import { ScanProgress } from "../mail-jobs/scan-progress";
import {
  AgentToolGroup,
  type AnyToolPart,
  bulkJobId,
  isInternalTool,
  scansSubscriptions,
} from "./agent-tool-call";
import { ReferenceText } from "./references/reference-text";
import { AttachmentChips } from "./turn-attachments";

function turnChips(data: unknown) {
  const envelope = turnEnvelopeSchema.safeParse(data).data;
  if (envelope?.kind === "mail" && envelope.emails.length > 0) {
    return {
      icon: Mail,
      chips: envelope.emails.map((e) => ({
        id: e.id,
        title: e.subject,
        subtitle: e.from,
      })),
    };
  }
  if (envelope?.kind === "calendar" && envelope.events.length > 0) {
    return {
      icon: CalendarDays,
      chips: envelope.events.map((e) => ({
        id: e.id,
        title: e.title,
        subtitle: e.calendarName,
      })),
    };
  }
  if (envelope?.kind === "drive" && envelope.files.length > 0) {
    return {
      icon: File,
      chips: envelope.files.map((f) => ({ id: f.id, title: f.name })),
    };
  }
  if (envelope?.kind === "contacts" && envelope.contacts.length > 0) {
    return {
      icon: UserRound,
      chips: envelope.contacts.map((c) => ({
        id: `${c.addressBookId}:${c.bookId}:${c.contactId}`,
        title: c.name || c.email || "Contact",
        subtitle: c.email ?? c.bookName,
      })),
    };
  }
  return null;
}

type Block =
  | { kind: "part"; part: UIMessage["parts"][number]; index: number }
  | { kind: "tools"; parts: AnyToolPart[] };

function toBlocks(parts: UIMessage["parts"]): Block[] {
  const blocks: Block[] = [];
  parts.forEach((part, index) => {
    if (isToolUIPart(part)) {
      if (isInternalTool(part)) return;
      const prev = blocks.at(-1);
      if (prev?.kind === "tools") prev.parts.push(part);
      else blocks.push({ kind: "tools", parts: [part] });
      return;
    }
    if (part.type === "step-start") return;
    blocks.push({ kind: "part", part, index });
  });
  return blocks;
}

function Thinking({ text, live }: { text: string; live: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="not-prose my-1 text-xs">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
      >
        <Brain className={cn("size-3.5", live && "animate-pulse text-brand-text")} />
        {live ? "Thinking" : "Thought"}
        <ChevronRight className={cn("size-3 transition-transform", open && "rotate-90")} />
      </button>
      {(open || live) && (
        <p
          className={cn(
            "mt-0.5 ml-6 whitespace-pre-wrap wrap-anywhere text-muted-foreground",
            !open && "line-clamp-3",
          )}
        >
          {open ? text : text.slice(-240)}
        </p>
      )}
    </div>
  );
}

export function AgentChatMessage({
  message,
  live = false,
}: {
  message: UIMessage;
  live?: boolean;
}) {
  return (
    <Message from={message.role}>
      <MessageContent>
        {toBlocks(message.parts).map((block) => {
          if (block.kind === "tools") {
            // oxlint-disable-next-line typescript/no-non-null-assertion --a tools block always holds at least one part
            const first = block.parts[0]!;
            const jobs = block.parts.flatMap((part) => {
              const jobId = part.state === "output-available" ? bulkJobId(part) : null;
              return jobId ? [jobId] : [];
            });
            return (
              <Fragment key={first.toolCallId}>
                <AgentToolGroup live={live} parts={block.parts} />
                {block.parts.some(scansSubscriptions) && <ScanProgress active={live} />}
                {jobs.map((jobId) => (
                  <MailJobProgress key={jobId} jobId={jobId} />
                ))}
              </Fragment>
            );
          }
          const { part, index } = block;
          if (part.type === TURN_PART_TYPE) {
            const turn = turnChips("data" in part ? part.data : undefined);
            if (!turn) return null;
            return (
              <AttachmentChips
                chips={turn.chips}
                className="mb-1.5"
                icon={turn.icon}
                key={`${message.id}-turn${index}`}
                variant="transcript"
              />
            );
          }
          if (part.type === "reasoning") {
            if (!part.text.trim()) return null;
            return (
              <Thinking
                key={`${message.id}-r${index}`}
                live={live && index === message.parts.length - 1}
                text={part.text}
              />
            );
          }
          if (part.type === "text") {
            if (message.role === "user" && hasReferences(part.text)) {
              return <ReferenceText key={`${message.id}-t${index}`} text={part.text} />;
            }
            return <MessageResponse key={`${message.id}-t${index}`}>{part.text}</MessageResponse>;
          }
          return null;
        })}
      </MessageContent>
    </Message>
  );
}
