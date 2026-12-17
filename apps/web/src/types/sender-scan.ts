import type { UnsubscribeMethod } from "./mail";

export const SENDER_SCAN_STATUSES = ["running", "done", "failed"] as const;

export interface ScannedSender {
  senderEmail: string;
  senderName?: string;
  messageId: string;
  count: number;
  latestDate: string;
  latestSubject: string;
  methods: UnsubscribeMethod[];
}
