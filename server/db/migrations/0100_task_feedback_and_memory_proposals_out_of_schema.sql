-- schema.ts no longer has feedback and memory_proposals. The tables stay for one more release: the server before this one
-- reads both whenever somebody opens a canvas, so no canvas would open on it without them. Until they go, Postgres
-- deletes their rows with the canvas, since the code no longer does.
-- Then: DROP TABLE "feedback"; DROP TABLE "memory_proposals";
-- The tables are locked in the order a deletion takes them.
LOCK TABLE "canvases", "feedback", "memory_proposals" IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint
DELETE FROM "feedback" WHERE NOT EXISTS (SELECT 1 FROM "canvases" WHERE "canvases"."id" = "feedback"."canvas_id");--> statement-breakpoint
DELETE FROM "memory_proposals" WHERE NOT EXISTS (SELECT 1 FROM "canvases" WHERE "canvases"."id" = "memory_proposals"."canvas_id");--> statement-breakpoint
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_canvas_id_canvases_id_fk" FOREIGN KEY ("canvas_id") REFERENCES "public"."canvases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_proposals" ADD CONSTRAINT "memory_proposals_canvas_id_canvases_id_fk" FOREIGN KEY ("canvas_id") REFERENCES "public"."canvases"("id") ON DELETE cascade ON UPDATE no action;
