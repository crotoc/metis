import { schemaMigration } from "@/db/migrations";

export default schemaMigration("9001_signup_allowed_emails", [
  "ALTER TABLE `instance_config` ADD `signup_allowed_emails` text",
]);
