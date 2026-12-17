import { schemaMigration } from "@/db/migrations";

export default schemaMigration("9004_sender_cleanup", [
  "CREATE TABLE `sender_scan` (\n\t`mailbox_id` text PRIMARY KEY NOT NULL,\n\t`status` text NOT NULL,\n\t`scanned` integer DEFAULT 0 NOT NULL,\n\t`senders` text NOT NULL,\n\t`error` text,\n\t`updated_at` integer NOT NULL,\n\tFOREIGN KEY (`mailbox_id`) REFERENCES `mailbox`(`id`) ON UPDATE no action ON DELETE cascade\n)",
  "ALTER TABLE `mail_job` ADD `options` text",
  "ALTER TABLE `mail_unsubscribe` ADD `archive_workspace_id` text",
]);
