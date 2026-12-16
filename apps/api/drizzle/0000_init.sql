CREATE TYPE "public"."event_actor" AS ENUM('customer', 'operator', 'system');--> statement-breakpoint
CREATE TYPE "public"."fulfillment_mode" AS ENUM('pickup', 'delivery');--> statement-breakpoint
CREATE TYPE "public"."order_action" AS ENUM('accept', 'reject', 'cancel', 'complete');--> statement-breakpoint
CREATE TYPE "public"."order_status" AS ENUM('pending', 'accepted', 'completed', 'cancelled', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."proposal_kind" AS ENUM('settings_patch', 'order_action');--> statement-breakpoint
CREATE TYPE "public"."proposal_status" AS ENUM('pending', 'applied', 'conflicted', 'expired');--> statement-breakpoint
CREATE TABLE "api_tokens" (
	"token_sha256" text PRIMARY KEY NOT NULL,
	"restaurant_id" uuid NOT NULL,
	CONSTRAINT "token_sha256_hex" CHECK ("api_tokens"."token_sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "customers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"restaurant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"phone" text,
	"notes" text DEFAULT '' NOT NULL,
	CONSTRAINT "customers_restaurant_id_id" UNIQUE("restaurant_id","id")
);
--> statement-breakpoint
CREATE TABLE "idempotency_keys" (
	"restaurant_id" uuid NOT NULL,
	"key" text NOT NULL,
	"fingerprint" text NOT NULL,
	"order_id" uuid,
	CONSTRAINT "idempotency_keys_restaurant_id_key_pk" PRIMARY KEY("restaurant_id","key")
);
--> statement-breakpoint
CREATE TABLE "menu_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"restaurant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"price_cents" integer NOT NULL,
	"available" boolean NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "menu_items_restaurant_id_id" UNIQUE("restaurant_id","id"),
	CONSTRAINT "price_cents_nonneg" CHECK ("menu_items"."price_cents" >= 0),
	CONSTRAINT "menu_item_version_positive" CHECK ("menu_items"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "opening_hours" (
	"restaurant_id" uuid NOT NULL,
	"weekday" integer NOT NULL,
	"opens_min" integer NOT NULL,
	"closes_min" integer NOT NULL,
	CONSTRAINT "opening_hours_restaurant_id_weekday_pk" PRIMARY KEY("restaurant_id","weekday"),
	CONSTRAINT "weekday_range" CHECK ("opening_hours"."weekday" between 0 and 6),
	CONSTRAINT "opens_min_range" CHECK ("opening_hours"."opens_min" between 0 and 1439),
	CONSTRAINT "closes_min_range" CHECK ("opening_hours"."closes_min" between 1 and 1440),
	CONSTRAINT "opens_ne_closes" CHECK ("opening_hours"."opens_min" <> "opening_hours"."closes_min")
);
--> statement-breakpoint
CREATE TABLE "order_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"restaurant_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"from_status" "order_status",
	"to_status" "order_status" NOT NULL,
	"actor" "event_actor" NOT NULL,
	"proposal_id" uuid,
	"at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "order_lines" (
	"restaurant_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"menu_item_id" uuid NOT NULL,
	"item_name" text NOT NULL,
	"unit_price_cents" integer NOT NULL,
	"quantity" integer NOT NULL,
	"line_total_cents" integer NOT NULL,
	CONSTRAINT "order_lines_restaurant_id_order_id_line_no_pk" PRIMARY KEY("restaurant_id","order_id","line_no"),
	CONSTRAINT "order_line_quantity_range" CHECK ("order_lines"."quantity" between 1 and 99),
	CONSTRAINT "order_line_unit_price_nonneg" CHECK ("order_lines"."unit_price_cents" >= 0),
	CONSTRAINT "order_line_total" CHECK ("order_lines"."line_total_cents" = "order_lines"."unit_price_cents" * "order_lines"."quantity")
);
--> statement-breakpoint
CREATE TABLE "orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"restaurant_id" uuid NOT NULL,
	"quote_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"mode" "fulfillment_mode" NOT NULL,
	"status" "order_status" NOT NULL,
	"subtotal_cents" integer NOT NULL,
	"fee_cents" integer NOT NULL,
	"total_cents" integer NOT NULL,
	"fulfillment_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "orders_restaurant_id_id" UNIQUE("restaurant_id","id"),
	CONSTRAINT "orders_restaurant_id_quote_id" UNIQUE("restaurant_id","quote_id"),
	CONSTRAINT "order_subtotal_nonneg" CHECK ("orders"."subtotal_cents" >= 0),
	CONSTRAINT "order_fee_nonneg" CHECK ("orders"."fee_cents" >= 0),
	CONSTRAINT "order_total_sum" CHECK ("orders"."total_cents" = "orders"."subtotal_cents" + "orders"."fee_cents"),
	CONSTRAINT "order_version_positive" CHECK ("orders"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "proposals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"restaurant_id" uuid NOT NULL,
	"kind" "proposal_kind" NOT NULL,
	"target_order_id" uuid,
	"payload" jsonb NOT NULL,
	"observed_version" integer NOT NULL,
	"status" "proposal_status" DEFAULT 'pending' NOT NULL,
	"outcome" jsonb,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"resolved_at" timestamp with time zone,
	CONSTRAINT "proposals_restaurant_id_id" UNIQUE("restaurant_id","id")
);
--> statement-breakpoint
CREATE TABLE "quote_lines" (
	"restaurant_id" uuid NOT NULL,
	"quote_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"menu_item_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	"unit_price_cents" integer NOT NULL,
	CONSTRAINT "quote_lines_restaurant_id_quote_id_line_no_pk" PRIMARY KEY("restaurant_id","quote_id","line_no"),
	CONSTRAINT "quote_line_quantity_range" CHECK ("quote_lines"."quantity" between 1 and 99),
	CONSTRAINT "quote_line_unit_price_nonneg" CHECK ("quote_lines"."unit_price_cents" >= 0)
);
--> statement-breakpoint
CREATE TABLE "quotes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"restaurant_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"mode" "fulfillment_mode" NOT NULL,
	"subtotal_cents" integer NOT NULL,
	"fee_cents" integer NOT NULL,
	"total_cents" integer NOT NULL,
	"fulfillment_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "quotes_restaurant_id_id" UNIQUE("restaurant_id","id"),
	CONSTRAINT "quote_subtotal_nonneg" CHECK ("quotes"."subtotal_cents" >= 0),
	CONSTRAINT "quote_fee_nonneg" CHECK ("quotes"."fee_cents" >= 0),
	CONSTRAINT "quote_total_sum" CHECK ("quotes"."total_cents" = "quotes"."subtotal_cents" + "quotes"."fee_cents")
);
--> statement-breakpoint
CREATE TABLE "restaurant_settings" (
	"restaurant_id" uuid PRIMARY KEY NOT NULL,
	"accepting_orders" boolean NOT NULL,
	"pickup_enabled" boolean NOT NULL,
	"delivery_enabled" boolean NOT NULL,
	"timezone" text NOT NULL,
	"prep_minutes" integer NOT NULL,
	"pickup_min_cents" integer NOT NULL,
	"delivery_min_cents" integer NOT NULL,
	"delivery_fee_cents" integer NOT NULL,
	"auto_accept" boolean NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "prep_minutes_range" CHECK ("restaurant_settings"."prep_minutes" between 0 and 240),
	CONSTRAINT "pickup_min_cents_nonneg" CHECK ("restaurant_settings"."pickup_min_cents" >= 0),
	CONSTRAINT "delivery_min_cents_nonneg" CHECK ("restaurant_settings"."delivery_min_cents" >= 0),
	CONSTRAINT "delivery_fee_cents_nonneg" CHECK ("restaurant_settings"."delivery_fee_cents" >= 0),
	CONSTRAINT "settings_version_positive" CHECK ("restaurant_settings"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "restaurants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "api_tokens" ADD CONSTRAINT "api_tokens_restaurant_id_restaurants_id_fk" FOREIGN KEY ("restaurant_id") REFERENCES "public"."restaurants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_restaurant_id_restaurants_id_fk" FOREIGN KEY ("restaurant_id") REFERENCES "public"."restaurants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_restaurant_id_restaurants_id_fk" FOREIGN KEY ("restaurant_id") REFERENCES "public"."restaurants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_order_fk" FOREIGN KEY ("restaurant_id","order_id") REFERENCES "public"."orders"("restaurant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "menu_items" ADD CONSTRAINT "menu_items_restaurant_id_restaurants_id_fk" FOREIGN KEY ("restaurant_id") REFERENCES "public"."restaurants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opening_hours" ADD CONSTRAINT "opening_hours_restaurant_id_restaurants_id_fk" FOREIGN KEY ("restaurant_id") REFERENCES "public"."restaurants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_events" ADD CONSTRAINT "order_events_restaurant_id_restaurants_id_fk" FOREIGN KEY ("restaurant_id") REFERENCES "public"."restaurants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_events" ADD CONSTRAINT "order_events_order_fk" FOREIGN KEY ("restaurant_id","order_id") REFERENCES "public"."orders"("restaurant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_events" ADD CONSTRAINT "order_events_proposal_fk" FOREIGN KEY ("restaurant_id","proposal_id") REFERENCES "public"."proposals"("restaurant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_lines" ADD CONSTRAINT "order_lines_restaurant_id_restaurants_id_fk" FOREIGN KEY ("restaurant_id") REFERENCES "public"."restaurants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_lines" ADD CONSTRAINT "order_lines_order_fk" FOREIGN KEY ("restaurant_id","order_id") REFERENCES "public"."orders"("restaurant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_lines" ADD CONSTRAINT "order_lines_menu_item_fk" FOREIGN KEY ("restaurant_id","menu_item_id") REFERENCES "public"."menu_items"("restaurant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_restaurant_id_restaurants_id_fk" FOREIGN KEY ("restaurant_id") REFERENCES "public"."restaurants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_quote_fk" FOREIGN KEY ("restaurant_id","quote_id") REFERENCES "public"."quotes"("restaurant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_customer_fk" FOREIGN KEY ("restaurant_id","customer_id") REFERENCES "public"."customers"("restaurant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_restaurant_id_restaurants_id_fk" FOREIGN KEY ("restaurant_id") REFERENCES "public"."restaurants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_target_order_fk" FOREIGN KEY ("restaurant_id","target_order_id") REFERENCES "public"."orders"("restaurant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_lines" ADD CONSTRAINT "quote_lines_restaurant_id_restaurants_id_fk" FOREIGN KEY ("restaurant_id") REFERENCES "public"."restaurants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_lines" ADD CONSTRAINT "quote_lines_quote_fk" FOREIGN KEY ("restaurant_id","quote_id") REFERENCES "public"."quotes"("restaurant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_lines" ADD CONSTRAINT "quote_lines_menu_item_fk" FOREIGN KEY ("restaurant_id","menu_item_id") REFERENCES "public"."menu_items"("restaurant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_restaurant_id_restaurants_id_fk" FOREIGN KEY ("restaurant_id") REFERENCES "public"."restaurants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_customer_fk" FOREIGN KEY ("restaurant_id","customer_id") REFERENCES "public"."customers"("restaurant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "restaurant_settings" ADD CONSTRAINT "restaurant_settings_restaurant_id_restaurants_id_fk" FOREIGN KEY ("restaurant_id") REFERENCES "public"."restaurants"("id") ON DELETE no action ON UPDATE no action;