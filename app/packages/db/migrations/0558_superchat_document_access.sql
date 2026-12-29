CREATE TABLE "sc_personal_keys" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"access" text NOT NULL,
	"label" text NOT NULL,
	"token_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "sc_public_documents" (
	"file_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"code" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "sc_changes" ADD COLUMN "external_name" text;--> statement-breakpoint
ALTER TABLE "sc_comments" ADD COLUMN "external_name" text;--> statement-breakpoint
ALTER TABLE "sc_personal_keys" ADD CONSTRAINT "sc_personal_keys_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sc_personal_keys" ADD CONSTRAINT "sc_personal_keys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sc_public_documents" ADD CONSTRAINT "sc_public_documents_file_id_artifacts_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."artifacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sc_public_documents" ADD CONSTRAINT "sc_public_documents_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sc_public_documents" ADD CONSTRAINT "sc_public_documents_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sc_personal_key_hash" ON "sc_personal_keys" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "sc_personal_key_owner" ON "sc_personal_keys" USING btree ("org_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sc_public_document_code" ON "sc_public_documents" USING btree ("code");--> statement-breakpoint
CREATE INDEX "sc_public_document_owner" ON "sc_public_documents" USING btree ("org_id","user_id");