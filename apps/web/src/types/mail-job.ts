export const MAIL_JOB_ACTIONS = ["trash", "archive", "read", "unread", "unsubscribe"] as const;
export type MailJobAction = (typeof MAIL_JOB_ACTIONS)[number];

export const MAIL_JOB_STATUSES = [
  "draft",
  "queued",
  "running",
  "completed",
  "failed",
  "cancelled",
] as const;
export type MailJobStatus = (typeof MAIL_JOB_STATUSES)[number];

export interface MailJobTarget {
  mailboxId: string;
  email: string;
  ids: string[];
  done: number;
  failed: number;
  error?: string;
  capped?: boolean;
  senders?: string[];
  manual?: { sender: string; url: string }[];
}

export const SENDER_CLEANUPS = ["keep", "archive", "trash"] as const;
export type SenderCleanup = (typeof SENDER_CLEANUPS)[number];

export interface MailJobOptions {
  cleanup: SenderCleanup;
  autoArchive: boolean;
}

export interface MailJobSample {
  mailbox: string;
  from: string;
  subject: string;
}

export const MAIL_JOB_COPY: Record<MailJobAction, { verb: string; running: string; done: string }> =
  {
    trash: { verb: "Delete", running: "Deleting", done: "Deleted" },
    archive: { verb: "Archive", running: "Archiving", done: "Archived" },
    read: { verb: "Mark as read", running: "Marking as read", done: "Marked as read" },
    unsubscribe: { verb: "Unsubscribe", running: "Unsubscribing", done: "Unsubscribed" },
    unread: { verb: "Mark as unread", running: "Marking as unread", done: "Marked as unread" },
  };
