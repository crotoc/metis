import { schemaMigration } from "@/db/migrations";

export default schemaMigration("9003_mail_job", [
  "CREATE TABLE `mail_job` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`user_id` text NOT NULL,\n\t`workspace_id` text NOT NULL,\n\t`action` text NOT NULL,\n\t`title` text NOT NULL,\n\t`via_ai` integer NOT NULL,\n\t`status` text NOT NULL,\n\t`targets` text NOT NULL,\n\t`samples` text NOT NULL,\n\t`total` integer NOT NULL,\n\t`done` integer DEFAULT 0 NOT NULL,\n\t`failed` integer DEFAULT 0 NOT NULL,\n\t`lease_until` integer,\n\t`created_at` integer NOT NULL,\n\t`updated_at` integer NOT NULL,\n\tFOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,\n\tFOREIGN KEY (`workspace_id`) REFERENCES `workspace`(`id`) ON UPDATE no action ON DELETE cascade\n)",
  "CREATE INDEX `mail_job_owner_idx` ON `mail_job` (`user_id`,`workspace_id`,`created_at`)",
  "CREATE INDEX `mail_job_status_idx` ON `mail_job` (`status`)",
]);
