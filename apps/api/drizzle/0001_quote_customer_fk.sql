ALTER TABLE "quotes" ADD CONSTRAINT "quotes_restaurant_id_id_customer_id" UNIQUE("restaurant_id","id","customer_id");--> statement-breakpoint
ALTER TABLE "orders" DROP CONSTRAINT "orders_quote_fk";
--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_quote_customer_fk" FOREIGN KEY ("restaurant_id","quote_id","customer_id") REFERENCES "public"."quotes"("restaurant_id","id","customer_id") ON DELETE no action ON UPDATE no action;
