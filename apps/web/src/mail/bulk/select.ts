import "server-only";
import { BadRequestError } from "@/lib/errors/bad-request";
import { sanitizeError } from "@/lib/errors/sanitize-error";
import type { ParserAst } from "@/search/ast";
import { parseSearch } from "@/search/query";
import type { Email, MailFolder } from "@/types/mail";
import type { MailJobSample, MailJobTarget } from "@/types/mail-job";

import type { MailAdapter } from "../adapter";
import { extractEmailAddress } from "../unsubscribe";

export const MAX_PER_MAILBOX = 2000;
const SAMPLES_PER_MAILBOX = 3;
const MAX_FALLBACK_PAGES = 40;

export interface MailFilter {
  from?: string;
  subject?: string;
  text?: string;
  folder?: MailFolder | "any";
  before?: string;
  after?: string;
  unreadOnly?: boolean;
}

export interface SelectableMailbox {
  mailboxId: string;
  email: string;
  adapter: MailAdapter;
}

function quoted(value: string): string {
  return `"${value.replaceAll(/["\\]/g, " ").trim()}"`;
}

export function filterAst(filter: MailFilter, timeZone: string): ParserAst {
  const folder = filter.folder ?? "inbox";
  const parts = [
    ...(folder === "any" ? [] : [`mail-folder:${folder}`]),
    ...(filter.from ? [`from:${quoted(filter.from)}`] : []),
    ...(filter.subject ? [`subject:${quoted(filter.subject)}`] : []),
    ...(filter.text ? [quoted(filter.text)] : []),
    ...(filter.after ? [`after:${filter.after}`] : []),
    ...(filter.before ? [`before:${filter.before}`] : []),
    ...(filter.unreadOnly ? ["is:unread"] : []),
  ];
  if (parts.length === 0) throw new BadRequestError("Give at least one condition to match mail by");
  const parsed = parseSearch(parts.join(" "), timeZone);
  const problem = parsed.diagnostics[0]?.message;
  if (!parsed.ok || problem) {
    throw new BadRequestError(problem ?? "That filter could not be read");
  }
  return parsed.ast;
}

async function pagedIds(
  adapter: MailAdapter,
  query: ParserAst,
  timeZone: string,
  keep: (email: Email) => boolean = () => true,
): Promise<string[]> {
  const { matcherFor } = await import("@/search/match");
  const { mailSearchDoc } = await import("../search");
  const ids: string[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_FALLBACK_PAGES && ids.length < MAX_PER_MAILBOX; page++) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- each page needs the previous page's cursor
    const found = await adapter.searchAst({
      query,
      cursor,
      timeZone,
      accept: async (residual, emails) => {
        const kept = emails.filter(keep);
        if (!residual) return kept;
        const matcher = matcherFor(residual, timeZone);
        return kept.filter((email) => matcher.matches(mailSearchDoc(email)));
      },
    });
    ids.push(...found.emails.map((email) => email.id));
    cursor = found.nextPageToken;
    if (!cursor) return ids;
  }
  return ids;
}

export async function exactSenderIds(
  adapter: MailAdapter,
  sender: string,
  folder: MailFolder = "inbox",
): Promise<string[]> {
  const ids = await pagedIds(
    adapter,
    filterAst({ from: sender, folder }, "UTC"),
    "UTC",
    (email) => extractEmailAddress(email.from) === sender,
  );
  return [...new Set(ids)];
}

export async function sampleOf(
  mailbox: SelectableMailbox,
  ids: string[],
  limit = SAMPLES_PER_MAILBOX,
): Promise<MailJobSample[]> {
  const shown = await Promise.all(
    ids.slice(0, limit).map(async (id) => {
      try {
        const email = await mailbox.adapter.getMessage(id);
        return {
          mailbox: mailbox.email,
          from: email.fromName || email.from || "",
          subject: email.subject ?? "(no subject)",
        };
      } catch {
        return null;
      }
    }),
  );
  return shown.filter((sample) => sample !== null);
}

export async function selectMail(
  mailboxes: SelectableMailbox[],
  query: ParserAst,
  timeZone: string,
): Promise<{ targets: MailJobTarget[]; samples: MailJobSample[] }> {
  const found = await Promise.all(
    mailboxes.map(async (mailbox) => {
      const base = { mailboxId: mailbox.mailboxId, email: mailbox.email, done: 0, failed: 0 };
      try {
        const fast = await mailbox.adapter
          .searchIds?.(query, timeZone, MAX_PER_MAILBOX)
          .catch((err: unknown) => {
            console.error("[mail-job] the id search failed, paging instead", err);
            return null;
          });
        const ids = [...new Set(fast ?? (await pagedIds(mailbox.adapter, query, timeZone)))].slice(
          0,
          MAX_PER_MAILBOX,
        );
        const target: MailJobTarget = {
          ...base,
          ids,
          ...(ids.length >= MAX_PER_MAILBOX && { capped: true }),
        };
        return { target, samples: await sampleOf(mailbox, ids) };
      } catch (err) {
        console.error("[mail-job] search failed", err);
        return { target: { ...base, ids: [], error: sanitizeError(err) }, samples: [] };
      }
    }),
  );
  return {
    targets: found.map((f) => f.target).filter((t) => t.ids.length > 0 || t.error),
    samples: found.flatMap((f) => f.samples),
  };
}
