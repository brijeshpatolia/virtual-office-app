CREATE TABLE "media_usage_daily" (
	"org_id" text NOT NULL,
	"day" date NOT NULL,
	"participant_minutes" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "media_usage_daily_pkey" PRIMARY KEY("org_id","day"),
	CONSTRAINT "media_usage_daily_participant_minutes_check" CHECK ("media_usage_daily"."participant_minutes" >= 0)
);
--> statement-breakpoint
ALTER TABLE "media_usage_daily" ADD CONSTRAINT "media_usage_daily_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;