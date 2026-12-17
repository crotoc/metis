import { schemaMigration } from "@/db/migrations";

export default schemaMigration("9006_ai_approval", [
  "CREATE TABLE `ai_approval` (\n\t`user_id` text NOT NULL,\n\t`tool_call_id` text NOT NULL,\n\t`thread_id` text,\n\t`tool_name` text NOT NULL,\n\t`status` text NOT NULL,\n\t`result` text,\n\t`requested_at` integer NOT NULL,\n\t`updated_at` integer NOT NULL,\n\tPRIMARY KEY(`user_id`, `tool_call_id`),\n\tFOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade\n)",
  "CREATE INDEX `ai_approval_waiting_idx` ON `ai_approval` (`status`,`requested_at`)",
  "CREATE INDEX `ai_approval_thread_idx` ON `ai_approval` (`user_id`,`thread_id`)",
]);
