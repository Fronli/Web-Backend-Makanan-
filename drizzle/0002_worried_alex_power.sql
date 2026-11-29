CREATE SEQUENCE "public"."order_number_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
ALTER TABLE "payment_attempts" ADD COLUMN "qr_string" text;--> statement-breakpoint
ALTER TABLE "payment_attempts" ADD COLUMN "qr_url" text;