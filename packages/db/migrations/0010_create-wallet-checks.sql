CREATE TABLE "wallet_checks" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"checked_at" timestamp with time zone NOT NULL,
	"next_check_at" timestamp with time zone NOT NULL,
	"complete_to_slot" bigint,
	"differs_since" timestamp with time zone,
	CONSTRAINT "wallet_checks_slot_check" CHECK ("wallet_checks"."complete_to_slot" >= 0)
);
--> statement-breakpoint
ALTER TABLE "webhook_events" DROP CONSTRAINT "webhook_events_provider_check";--> statement-breakpoint
ALTER TABLE "wallet_checks" ADD CONSTRAINT "wallet_checks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "wallet_checks_next_check_idx" ON "wallet_checks" USING btree ("next_check_at");--> statement-breakpoint
ALTER TABLE "webhook_events" ADD CONSTRAINT "webhook_events_provider_check" CHECK ("webhook_events"."provider" in ('helius', 'solana'));