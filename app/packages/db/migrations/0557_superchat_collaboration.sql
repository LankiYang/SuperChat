CREATE TABLE "sc_assistants" (
	"org_id" uuid NOT NULL,
	"agent_id" uuid PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"owner" text,
	"prefs" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"pair_hash" text,
	"pair_until" timestamp with time zone,
	"device_hash" text,
	"device_name" text,
	"paired_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sc_changes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"file_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"agent_id" uuid,
	"request_id" uuid,
	"block" text NOT NULL,
	"before" text,
	"after" text,
	"version" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sc_comments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"file_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"parent_id" uuid,
	"agent_id" uuid,
	"request_id" uuid,
	"identity" text DEFAULT 'owner' NOT NULL,
	"recipient_id" text,
	"body" text NOT NULL,
	"anchor" jsonb,
	"resolved" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sc_files" (
	"org_id" uuid NOT NULL,
	"file_id" uuid PRIMARY KEY NOT NULL,
	"space" text NOT NULL,
	"commenter_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"block_order" text[] DEFAULT '{}'::text[] NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sc_people" (
	"org_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"avatar" text DEFAULT '' NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"must_change" boolean DEFAULT false NOT NULL,
	"official" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sc_people_org_id_user_id_pk" PRIMARY KEY("org_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "sc_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"agent_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"file_id" uuid,
	"status" text NOT NULL,
	"mode" text NOT NULL,
	"identity" text NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"plan" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"source" text NOT NULL,
	"problem" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sc_rooms" (
	"org_id" uuid NOT NULL,
	"channel_id" uuid PRIMARY KEY NOT NULL,
	"icon" text DEFAULT 'group' NOT NULL,
	"assistant_id" uuid,
	"proactive" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "sc_assistants" ADD CONSTRAINT "sc_assistants_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sc_assistants" ADD CONSTRAINT "sc_assistants_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sc_assistants" ADD CONSTRAINT "sc_assistants_owner_users_id_fk" FOREIGN KEY ("owner") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sc_changes" ADD CONSTRAINT "sc_changes_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sc_changes" ADD CONSTRAINT "sc_changes_file_id_artifacts_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."artifacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sc_changes" ADD CONSTRAINT "sc_changes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sc_changes" ADD CONSTRAINT "sc_changes_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sc_comments" ADD CONSTRAINT "sc_comments_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sc_comments" ADD CONSTRAINT "sc_comments_file_id_artifacts_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."artifacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sc_comments" ADD CONSTRAINT "sc_comments_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sc_comments" ADD CONSTRAINT "sc_comments_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sc_comments" ADD CONSTRAINT "sc_comments_recipient_id_users_id_fk" FOREIGN KEY ("recipient_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sc_files" ADD CONSTRAINT "sc_files_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sc_files" ADD CONSTRAINT "sc_files_file_id_artifacts_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."artifacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sc_people" ADD CONSTRAINT "sc_people_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sc_people" ADD CONSTRAINT "sc_people_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sc_requests" ADD CONSTRAINT "sc_requests_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sc_requests" ADD CONSTRAINT "sc_requests_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sc_requests" ADD CONSTRAINT "sc_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sc_requests" ADD CONSTRAINT "sc_requests_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sc_requests" ADD CONSTRAINT "sc_requests_file_id_artifacts_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."artifacts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sc_rooms" ADD CONSTRAINT "sc_rooms_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sc_rooms" ADD CONSTRAINT "sc_rooms_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sc_rooms" ADD CONSTRAINT "sc_rooms_assistant_id_agents_id_fk" FOREIGN KEY ("assistant_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sc_personal_agent" ON "sc_assistants" USING btree ("org_id","owner","kind");--> statement-breakpoint
CREATE UNIQUE INDEX "sc_official_agent" ON "sc_assistants" USING btree ("org_id") WHERE "sc_assistants"."owner" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "sc_pair_hash" ON "sc_assistants" USING btree ("pair_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "sc_device_hash" ON "sc_assistants" USING btree ("device_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "sc_change_request" ON "sc_changes" USING btree ("org_id","request_id");--> statement-breakpoint
CREATE INDEX "sc_change_file" ON "sc_changes" USING btree ("org_id","file_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "sc_comment_request" ON "sc_comments" USING btree ("org_id","request_id");--> statement-breakpoint
CREATE INDEX "sc_comments_file" ON "sc_comments" USING btree ("org_id","file_id","created_at");--> statement-breakpoint
CREATE INDEX "sc_comments_parent" ON "sc_comments" USING btree ("org_id","parent_id");--> statement-breakpoint
CREATE INDEX "sc_file_space" ON "sc_files" USING btree ("org_id","space");--> statement-breakpoint
CREATE UNIQUE INDEX "sc_one_home" ON "sc_people" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sc_message_request" ON "sc_requests" USING btree ("org_id","message_id");--> statement-breakpoint
CREATE INDEX "sc_request_channel" ON "sc_requests" USING btree ("org_id","channel_id","created_at");--> statement-breakpoint
CREATE INDEX "sc_request_progress" ON "sc_requests" USING btree ("org_id","status","updated_at");--> statement-breakpoint
CREATE INDEX "sc_org_rooms" ON "sc_rooms" USING btree ("org_id","created_at");