import "server-only";
import { and, eq, inArray, isNotNull } from "drizzle-orm";

import type { MailProvider } from "@/connections/types";
import { db } from "@/db";
import { mailUnsubscribe, senderScan } from "@/db/schema";
import { sanitizeError } from "@/lib/errors/sanitize-error";
import type { SenderOverview } from "@/server/schema";
import type { Email } from "@/types/mail";
import type { MailJobOptions, MailJobSample, MailJobTarget } from "@/types/mail-job";
import type { ScannedSender } from "@/types/sender-scan";

import { inBackground } from "../providers/gmail-budget";
import { decodeMimeHeader, parseRecipientList } from "../recipients";
import { groupBySender, mapChunked } from "../subscriptions";
import { extractEmailAddress, parseUnsubscribeHeader, unsubscribeMethods } from "../unsubscribe";
import { type MailboxActor, mailboxAdapter } from "./access";
import { draftMailJob, type JobOwner, patiently } from "./jobs";
import { filterAst } from "./select";

export const SCAN_DEPTH = 3000;
const ZOHO_SCAN_DEPTH = 200;
const SENDER_SCAN_DEPTH = 10_000;
const MAX_LOOKUPS = 1_500;
const SENDER_HEADERS = ["From", "Subject", "Date", "List-Unsubscribe", "List-Unsubscribe-Post"];
const PAGE = 50;
const LOOKUPS_AT_ONCE = 5;
const FRESH_MS = 24 * 60 * 60 * 1000;
const STALE_RUN_MS = 3 * 60 * 1000;
const ARCHIVE_EVERY_MS = 10 * 60 * 1000;
const ARCHIVE_WINDOW = 100;

export interface ScannableMailbox {
  mailboxId: string;
  email: string;
  provider: MailProvider;
}

type ScanRow = typeof senderScan.$inferSelect;

async function saveScan(
  mailboxId: string,
  values: Partial<Omit<typeof senderScan.$inferInsert, "mailboxId">>,
): Promise<void> {
  await db
    .update(senderScan)
    .set({ ...values, updatedAt: new Date() })
    .where(eq(senderScan.mailboxId, mailboxId));
}

async function scanBySender(
  actor: MailboxActor,
  mailboxId: string,
  alive: () => Promise<boolean>,
): Promise<boolean> {
  const first = await mailboxAdapter(actor, mailboxId);
  const ids = await first.searchIds?.(filterAst({}, "UTC"), "UTC", SENDER_SCAN_DEPTH);
  if (!ids) return false;
  const left = new Set(ids);
  const senders = new Map<string, ScannedSender>();
  const seen = new Set<string>();
  const counts = new Map<string, number>();
  let lookups = 0;

  const save = (status: "running" | "done") =>
    saveScan(mailboxId, {
      status,
      scanned: ids.length - left.size,
      senders: [...senders.values()].map((sender) => ({
        ...sender,
        count: counts.get(sender.senderEmail) ?? 1,
      })),
    });

  const lookUp = async (id: string) => {
    const adapter = await mailboxAdapter(actor, mailboxId);
    const head = await adapter.getHeaders(id, SENDER_HEADERS);
    const [from] = parseRecipientList(head.from ?? "");
    const senderEmail = from?.email.toLowerCase();
    if (!senderEmail) return;
    const add = (n: number) => counts.set(senderEmail, (counts.get(senderEmail) ?? 0) + n);
    if (seen.has(senderEmail)) {
      add(1);
      return;
    }
    seen.add(senderEmail);

    try {
      const own = await adapter.searchIds?.(
        filterAst({ from: senderEmail }, "UTC"),
        "UTC",
        SENDER_SCAN_DEPTH,
      );
      add(1 + (own ?? []).filter((other) => left.delete(other)).length);
    } catch (err) {
      seen.delete(senderEmail);
      throw err;
    }
    const methods = head["list-unsubscribe"]
      ? unsubscribeMethods(
          parseUnsubscribeHeader({
            listUnsubscribe: head["list-unsubscribe"],
            listUnsubscribePost: head["list-unsubscribe-post"],
          }),
        )
      : [];
    if (methods.length === 0) return;
    const sentAt = Date.parse(head.date ?? "");
    senders.set(senderEmail, {
      senderEmail,
      senderName: from?.name || undefined,
      messageId: id,
      count: 1,
      latestDate: new Date(Number.isNaN(sentAt) ? Date.now() : sentAt).toISOString(),
      latestSubject: decodeMimeHeader(head.subject ?? "") || "(no subject)",
      methods,
    });
  };

  const worker = async () => {
    while (lookups < MAX_LOOKUPS) {
      const [id] = left;
      if (!id) return;
      left.delete(id);
      lookups += 1;
      /* oxlint-disable eslint/no-await-in-loop -- each worker takes the next message after its current one */
      try {
        await patiently(() => lookUp(id), alive);
      } catch (err) {
        console.error("[sender-scan] a message could not be checked", err);
      }
      if (lookups % 10 === 0) await save("running");
      /* oxlint-enable eslint/no-await-in-loop */
    }
  };
  await Promise.all(Array.from({ length: LOOKUPS_AT_ONCE }, worker));
  await save("done");
  return true;
}

async function scanMailbox(actor: MailboxActor, box: ScannableMailbox): Promise<void> {
  const depth = box.provider === "zoho" ? ZOHO_SCAN_DEPTH : SCAN_DEPTH;
  const alive = async () => {
    await saveScan(box.mailboxId, {});
    return true;
  };
  if (box.provider === "google" && (await scanBySender(actor, box.mailboxId, alive))) return;
  const collected: Email[] = [];
  let pageToken: string | undefined;
  do {
    const cursor = pageToken;
    let next: string | undefined;
    /* oxlint-disable eslint/no-await-in-loop, no-loop-func -- each page needs the previous page's token */
    await patiently(async () => {
      const adapter = await mailboxAdapter(actor, box.mailboxId);
      const page = await adapter.listMessages("inbox", cursor, PAGE);
      collected.push(...page.emails);
      next = page.emails.length > 0 ? page.nextPageToken : undefined;
    }, alive);
    await saveScan(box.mailboxId, { scanned: collected.length });
    /* oxlint-enable eslint/no-await-in-loop, no-loop-func */
    pageToken = next;
  } while (pageToken && collected.length < depth);

  const adapter = await mailboxAdapter(actor, box.mailboxId);
  let looked = 0;
  const senders = await mapChunked(
    groupBySender(collected),
    LOOKUPS_AT_ONCE,
    async (group): Promise<ScannedSender | null> => {
      let methods: ScannedSender["methods"] = [];
      try {
        await patiently(async () => {
          const info = await adapter.getUnsubscribeInfo(group.latest.id);
          methods = info ? unsubscribeMethods(parseUnsubscribeHeader(info)) : [];
        }, alive);
      } catch (err) {
        console.error("[sender-scan] a sender could not be checked", err);
      }
      looked += 1;
      if (looked % 50 === 0) await alive();
      if (methods.length === 0) return null;
      return {
        senderEmail: group.senderEmail,
        senderName: group.senderName,
        messageId: group.latest.id,
        count: group.count,
        latestDate: group.latest.date,
        latestSubject: group.latest.subject,
        methods,
      };
    },
  );
  await saveScan(box.mailboxId, {
    status: "done",
    error: null,
    senders: senders.filter((sender) => sender !== null),
  });
}

async function claimScan(mailboxId: string, row: ScanRow | undefined): Promise<boolean> {
  const now = new Date();
  if (!row) {
    const created = await db
      .insert(senderScan)
      .values({ mailboxId, status: "running", senders: [], updatedAt: now })
      .onConflictDoNothing()
      .returning({ id: senderScan.mailboxId });
    return created.length > 0;
  }
  const claimed = await db
    .update(senderScan)
    .set({ status: "running", scanned: 0, error: null, updatedAt: now })
    .where(and(eq(senderScan.mailboxId, mailboxId), eq(senderScan.updatedAt, row.updatedAt)))
    .returning({ id: senderScan.mailboxId });
  return claimed.length > 0;
}

function scanDue(row: ScanRow | undefined, force: boolean): boolean {
  if (!row) return true;
  const age = Date.now() - row.updatedAt.getTime();
  if (row.status === "running") return age > STALE_RUN_MS;
  return force || (row.status === "done" && age > FRESH_MS);
}

export async function startScans(
  actor: MailboxActor,
  boxes: ScannableMailbox[],
  force = false,
): Promise<void> {
  const rows = await scanRows(boxes);
  await Promise.all(
    boxes.map(async (box) => {
      const row = rows.find((r) => r.mailboxId === box.mailboxId);
      if (!scanDue(row, force) || !(await claimScan(box.mailboxId, row))) return;
      void inBackground(() => scanMailbox(actor, box)).catch(async (err: unknown) => {
        console.error("[sender-scan] a scan failed", err);
        await saveScan(box.mailboxId, { status: "failed", error: sanitizeError(err) });
      });
    }),
  );
}

async function scanRows(boxes: ScannableMailbox[]): Promise<ScanRow[]> {
  if (boxes.length === 0) return [];
  return db
    .select()
    .from(senderScan)
    .where(
      inArray(
        senderScan.mailboxId,
        boxes.map((b) => b.mailboxId),
      ),
    );
}

export async function scanProgress(boxes: ScannableMailbox[]) {
  const rows = await scanRows(boxes);
  return boxes.flatMap((box) => {
    const row = rows.find((r) => r.mailboxId === box.mailboxId);
    if (!row) return [];
    return [
      {
        mailbox: box.email,
        status: row.status,
        scanned: row.scanned,
        senders: row.senders.length,
        error: row.error ?? undefined,
      },
    ];
  });
}

export async function senderOverview(boxes: ScannableMailbox[]): Promise<SenderOverview> {
  const rows = await scanRows(boxes);
  const left = rows.length
    ? await db
        .select()
        .from(mailUnsubscribe)
        .where(
          inArray(
            mailUnsubscribe.mailboxId,
            rows.map((row) => row.mailboxId),
          ),
        )
    : [];
  const leftBy = new Map(left.map((l) => [`${l.mailboxId}:${l.senderEmail}`, l]));
  const senders = new Map<string, SenderOverview["senders"][number]>();

  for (const row of rows) {
    const mailbox = boxes.find((b) => b.mailboxId === row.mailboxId)?.email ?? "";
    for (const sender of row.senders) {
      const record = leftBy.get(`${row.mailboxId}:${sender.senderEmail}`);
      const entry = {
        mailboxId: row.mailboxId,
        mailbox,
        messageId: sender.messageId,
        count: sender.count,
        status: record?.status,
        autoArchive: Boolean(record?.archiveWorkspaceId),
      };
      const known = senders.get(sender.senderEmail);
      if (!known) {
        senders.set(sender.senderEmail, {
          senderEmail: sender.senderEmail,
          senderName: sender.senderName,
          count: sender.count,
          latestDate: sender.latestDate,
          latestSubject: sender.latestSubject,
          methods: sender.methods,
          entries: [entry],
        });
        continue;
      }
      known.entries.push(entry);
      known.count += sender.count;
      if (Date.parse(sender.latestDate) > Date.parse(known.latestDate)) {
        known.latestDate = sender.latestDate;
        known.latestSubject = sender.latestSubject;
      }
    }
  }

  return {
    senders: [...senders.values()].toSorted((a, b) => b.count - a.count),
    scanned: rows.reduce((sum, row) => sum + row.scanned, 0),
    scanning: rows.filter((row) => row.status === "running").length,
    errors: rows.flatMap((row) =>
      row.status === "failed"
        ? [
            {
              mailbox: boxes.find((b) => b.mailboxId === row.mailboxId)?.email ?? "",
              error: row.error ?? "The scan failed",
            },
          ]
        : [],
    ),
  };
}

export async function draftUnsubscribe(
  owner: JobOwner,
  boxes: ScannableMailbox[],
  input: { title: string; senderEmails: string[]; options: MailJobOptions; viaAi: boolean },
): Promise<{ job: Awaited<ReturnType<typeof draftMailJob>> | null; unknown: string[] }> {
  const { senders } = await senderOverview(boxes);
  const wanted = [...new Set(input.senderEmails.map((s) => s.toLowerCase()))];
  const targets = new Map<string, MailJobTarget & { senders: string[] }>();
  const samples: MailJobSample[] = [];
  const unknown: string[] = [];

  for (const senderEmail of wanted) {
    const sender = senders.find((s) => s.senderEmail === senderEmail);
    if (!sender) {
      unknown.push(senderEmail);
      continue;
    }
    for (const entry of sender.entries) {
      if (entry.status === "done") continue;
      const target = targets.get(entry.mailboxId) ?? {
        mailboxId: entry.mailboxId,
        email: entry.mailbox,
        ids: [],
        senders: [],
        done: 0,
        failed: 0,
      };
      target.ids.push(entry.messageId);
      target.senders.push(senderEmail);
      targets.set(entry.mailboxId, target);
      samples.push({
        mailbox: entry.mailbox,
        from: sender.senderName ? `${sender.senderName} <${senderEmail}>` : senderEmail,
        subject: `${entry.count} in ${entry.mailbox}`,
      });
    }
  }
  if (targets.size === 0) return { job: null, unknown };
  const job = await draftMailJob(owner, {
    action: "unsubscribe",
    title: input.title,
    viaAi: input.viaAi,
    targets: [...targets.values()],
    samples,
    options: input.options,
  });
  return { job, unknown };
}

export async function setAutoArchive(
  workspaceId: string,
  mailboxIds: string[],
  senderEmail: string,
  on: boolean,
): Promise<void> {
  await db
    .update(mailUnsubscribe)
    .set({ archiveWorkspaceId: on ? workspaceId : null })
    .where(
      and(
        inArray(mailUnsubscribe.mailboxId, mailboxIds),
        eq(mailUnsubscribe.senderEmail, senderEmail.toLowerCase()),
      ),
    );
}

type ArchiveRule = typeof mailUnsubscribe.$inferSelect;

async function archiveLeftSenders(mailboxId: string, rules: ArchiveRule[]): Promise<void> {
  const [rule] = rules;
  if (!rule?.archiveWorkspaceId || !rule.unsubscribedByUserId) return;
  const adapter = await mailboxAdapter(
    { userId: rule.unsubscribedByUserId, workspaceId: rule.archiveWorkspaceId, viaAi: false },
    mailboxId,
  );
  const since = new Map(rules.map((r) => [r.senderEmail, r.createdAt.getTime()]));
  const { emails } = await adapter.listMessages("inbox", undefined, ARCHIVE_WINDOW);
  const ids = emails
    .filter((email) => {
      const left = since.get(extractEmailAddress(email.from));
      return left !== undefined && Date.parse(email.date) > left;
    })
    .map((email) => email.id);
  if (ids.length === 0) return;
  if (adapter.batchArchive) await adapter.batchArchive(ids);
  // oxlint-disable-next-line eslint/no-await-in-loop -- one request at a time stays inside the provider's rate limit
  else for (const id of ids) await adapter.archiveMessage(id);
}

declare global {
  var $metisAutoArchiveAt: number | undefined;
}

export function sweepAutoArchive(now = Date.now()): void {
  if (now - (globalThis.$metisAutoArchiveAt ?? 0) < ARCHIVE_EVERY_MS) return;
  globalThis.$metisAutoArchiveAt = now;
  void inBackground(async () => {
    const rules = await db
      .select()
      .from(mailUnsubscribe)
      .where(isNotNull(mailUnsubscribe.archiveWorkspaceId));
    const groups = Map.groupBy(
      rules,
      (rule) => `${rule.mailboxId}:${rule.unsubscribedByUserId}:${rule.archiveWorkspaceId}`,
    );
    for (const group of groups.values()) {
      const mailboxId = group[0]?.mailboxId;
      if (!mailboxId) continue;
      try {
        // oxlint-disable-next-line eslint/no-await-in-loop -- one mailbox at a time keeps this in the background
        await archiveLeftSenders(mailboxId, group);
      } catch (err) {
        console.error("[auto-archive] a mailbox was skipped", err);
      }
    }
  }).catch((err: unknown) => console.error("[auto-archive] the sweep failed", err));
}
