CREATE TYPE "public"."address_type" AS ENUM('residential', 'commercial');--> statement-breakpoint
ALTER TABLE "company" ADD COLUMN "address_type" "address_type";