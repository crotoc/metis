import { schemaMigration } from "@/db/migrations";

export default schemaMigration("9005_mailbox_position", [
  "ALTER TABLE `mailbox_workspace` ADD `position` integer",
]);
