ALTER TABLE "entries" ADD COLUMN IF NOT EXISTS "published_slug" text;
--> statement-breakpoint
UPDATE "entries" SET "published_slug" = "slug" WHERE "status" = 'published' AND "published_fields" IS NOT NULL AND "published_slug" IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "entries_space_type_published_slug_uidx" ON "entries" USING btree ("space_id","content_type_id","published_slug") WHERE "entries"."published_slug" IS NOT NULL AND "entries"."status" = 'published';
