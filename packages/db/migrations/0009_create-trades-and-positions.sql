CREATE TABLE "positions" (
	"user_id" uuid NOT NULL,
	"token_mint" text NOT NULL,
	"quantity_raw" numeric(40, 0) NOT NULL,
	"cost_basis_micro" bigint NOT NULL,
	"realized_pnl_micro" bigint NOT NULL,
	"first_acquired_at" timestamp with time zone NOT NULL,
	"last_trade_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "positions_user_id_token_mint_pk" PRIMARY KEY("user_id","token_mint"),
	CONSTRAINT "positions_amounts_check" CHECK ("positions"."quantity_raw" >= 0 and "positions"."cost_basis_micro" >= 0),
	CONSTRAINT "positions_empty_check" CHECK ("positions"."quantity_raw" > 0 or "positions"."cost_basis_micro" = 0)
);
--> statement-breakpoint
CREATE TABLE "trades" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"wallet_address" text NOT NULL,
	"signature" text NOT NULL,
	"slot" bigint NOT NULL,
	"index_in_block" integer,
	"block_time" timestamp with time zone NOT NULL,
	"side" text NOT NULL,
	"token_mint" text NOT NULL,
	"token_amount_raw" numeric(40, 0) NOT NULL,
	"quote_mint" text NOT NULL,
	"quote_amount_raw" numeric(40, 0) NOT NULL,
	"usd_value_micro" bigint NOT NULL,
	"fee_usdc_micro" bigint DEFAULT 0 NOT NULL,
	"valuation" text NOT NULL,
	"source" text NOT NULL,
	"intent_id" uuid,
	"realized_pnl_micro" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trades_signature_user_token_unique" UNIQUE("signature","user_id","token_mint"),
	CONSTRAINT "trades_side_check" CHECK ("trades"."side" in ('buy', 'sell')),
	CONSTRAINT "trades_valuation_check" CHECK ("trades"."valuation" in ('exact', 'estimated')),
	CONSTRAINT "trades_source_check" CHECK ("trades"."source" in ('app', 'external')),
	CONSTRAINT "trades_amounts_check" CHECK ("trades"."token_amount_raw" > 0 and "trades"."quote_amount_raw" > 0),
	CONSTRAINT "trades_value_check" CHECK ("trades"."usd_value_micro" >= 0 and "trades"."fee_usdc_micro" >= 0),
	CONSTRAINT "trades_index_in_block_check" CHECK ("trades"."index_in_block" >= 0),
	CONSTRAINT "trades_realized_check" CHECK ("trades"."side" = 'sell' or "trades"."realized_pnl_micro" is null)
);
--> statement-breakpoint
ALTER TABLE "transfers" ADD COLUMN "index_in_block" integer;--> statement-breakpoint
ALTER TABLE "positions" ADD CONSTRAINT "positions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trades" ADD CONSTRAINT "trades_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trades" ADD CONSTRAINT "trades_intent_id_swap_intents_id_fk" FOREIGN KEY ("intent_id") REFERENCES "public"."swap_intents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "trades_user_token_slot_idx" ON "trades" USING btree ("user_id","token_mint","slot");--> statement-breakpoint
CREATE INDEX "trades_user_time_idx" ON "trades" USING btree ("user_id","block_time" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "trades_token_time_idx" ON "trades" USING btree ("token_mint","block_time" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "transfers_user_mint_slot_idx" ON "transfers" USING btree ("user_id","mint","slot");--> statement-breakpoint
ALTER TABLE "transfers" ADD CONSTRAINT "transfers_index_in_block_check" CHECK ("transfers"."index_in_block" >= 0);