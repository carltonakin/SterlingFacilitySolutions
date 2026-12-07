BEGIN TRY

BEGIN TRAN;

-- AlterTable
ALTER TABLE [dbo].[testimonials] ADD [customer_type] NVARCHAR(80),
[edited_by] UNIQUEIDENTIFIER,
[is_sample] BIT NOT NULL CONSTRAINT [testimonials_is_sample_df] DEFAULT 0,
[rating] INT,
[sample_key] NVARCHAR(60),
[sort_order] INT NOT NULL CONSTRAINT [testimonials_sort_order_df] DEFAULT 0,
[updated_at] DATETIME2 NOT NULL CONSTRAINT [testimonials_updated_at_df] DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE [dbo].[bookings] ALTER COLUMN [quote_id] UNIQUEIDENTIFIER NULL;
ALTER TABLE [dbo].[bookings] ADD [contact_email] NVARCHAR(320),
[contact_name] NVARCHAR(160),
[contact_phone] NVARCHAR(40),
[request_hash] CHAR(64),
[service_id] UNIQUEIDENTIFIER;

-- AlterTable
ALTER TABLE [dbo].[notification_outbox] ADD [cycle_attempts] INT NOT NULL CONSTRAINT [notification_outbox_cycle_attempts_df] DEFAULT 0,
[manual_retries] INT NOT NULL CONSTRAINT [notification_outbox_manual_retries_df] DEFAULT 0,
[provider_id] NVARCHAR(120);

-- CreateTable
CREATE TABLE [dbo].[booking_hours] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [weekday] INT NOT NULL,
    [open_minute] INT NOT NULL,
    [end_minute] INT NOT NULL,
    [capacity] INT NOT NULL,
    CONSTRAINT [booking_hours_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [booking_hours_weekday_open_minute_key] UNIQUE NONCLUSTERED ([weekday],[open_minute])
);

-- CreateTable
CREATE TABLE [dbo].[booking_blackouts] (
    [day] CHAR(10) NOT NULL,
    [reason] NVARCHAR(240) NOT NULL,
    CONSTRAINT [booking_blackouts_pkey] PRIMARY KEY CLUSTERED ([day])
);

-- CreateTable
CREATE TABLE [dbo].[booking_policy] (
    [id] INT NOT NULL,
    [confirm_immediately] BIT NOT NULL CONSTRAINT [booking_policy_confirm_immediately_df] DEFAULT 0,
    [lead_minutes] INT NOT NULL CONSTRAINT [booking_policy_lead_minutes_df] DEFAULT 120,
    [horizon_days] INT NOT NULL CONSTRAINT [booking_policy_horizon_days_df] DEFAULT 90,
    [slot_minutes] INT NOT NULL CONSTRAINT [booking_policy_slot_minutes_df] DEFAULT 30,
    CONSTRAINT [booking_policy_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[cms_entries] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [kind] NVARCHAR(20) NOT NULL,
    [title] NVARCHAR(160) NOT NULL,
    [slug] NVARCHAR(120) NOT NULL,
    [draft] NVARCHAR(max) NOT NULL,
    [published] NVARCHAR(max),
    [published_slug] NVARCHAR(120),
    [published_at] DATETIME2,
    [archived_at] DATETIME2,
    [edited_by] UNIQUEIDENTIFIER NOT NULL,
    [version] INT NOT NULL CONSTRAINT [cms_entries_version_df] DEFAULT 1,
    [created_at] DATETIME2 NOT NULL CONSTRAINT [cms_entries_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    [updated_at] DATETIME2 NOT NULL,
    CONSTRAINT [cms_entries_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [cms_entries_kind_slug_key] UNIQUE NONCLUSTERED ([kind],[slug])
);

-- CreateTable
CREATE TABLE [dbo].[cms_entry_revisions] (
    [entry_id] UNIQUEIDENTIFIER NOT NULL,
    [version] INT NOT NULL,
    [action] NVARCHAR(20) NOT NULL,
    [snapshot] NVARCHAR(max) NOT NULL,
    [edited_by] UNIQUEIDENTIFIER NOT NULL,
    [created_at] DATETIME2 NOT NULL CONSTRAINT [cms_entry_revisions_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [cms_entry_revisions_pkey] PRIMARY KEY CLUSTERED ([entry_id],[version])
);

-- CreateTable
CREATE TABLE [dbo].[cms_routes] (
    [path] NVARCHAR(160) NOT NULL,
    [entry_id] UNIQUEIDENTIFIER NOT NULL,
    CONSTRAINT [cms_routes_pkey] PRIMARY KEY CLUSTERED ([path])
);

-- CreateTable
CREATE TABLE [dbo].[cms_media] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [title] NVARCHAR(160) NOT NULL,
    [alt_text] NVARCHAR(300) NOT NULL,
    [object_path] NVARCHAR(500),
    [thumbnail_path] NVARCHAR(500),
    [width] INT,
    [height] INT,
    [image_bytes] INT,
    [mime_type] NVARCHAR(40),
    [is_archived] BIT NOT NULL CONSTRAINT [cms_media_is_archived_df] DEFAULT 0,
    [edited_by] UNIQUEIDENTIFIER NOT NULL,
    [created_at] DATETIME2 NOT NULL CONSTRAINT [cms_media_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    [updated_at] DATETIME2 NOT NULL,
    CONSTRAINT [cms_media_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[cms_media_references] (
    [entry_id] UNIQUEIDENTIFIER NOT NULL,
    [media_id] UNIQUEIDENTIFIER NOT NULL,
    [stage] NVARCHAR(10) NOT NULL,
    CONSTRAINT [cms_media_references_pkey] PRIMARY KEY CLUSTERED ([entry_id],[media_id],[stage])
);

-- CreateTable
CREATE TABLE [dbo].[hero_settings] (
    [id] INT NOT NULL,
    [autoplay] BIT NOT NULL CONSTRAINT [hero_settings_autoplay_df] DEFAULT 1,
    [interval_ms] INT NOT NULL CONSTRAINT [hero_settings_interval_ms_df] DEFAULT 6000,
    [transition] NVARCHAR(10) NOT NULL CONSTRAINT [hero_settings_transition_df] DEFAULT 'Fade',
    [text_position] NVARCHAR(10) NOT NULL CONSTRAINT [hero_settings_text_position_df] DEFAULT 'Left',
    [overlay] INT NOT NULL CONSTRAINT [hero_settings_overlay_df] DEFAULT 72,
    CONSTRAINT [hero_settings_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateIndex
CREATE NONCLUSTERED INDEX [cms_entries_kind_published_at_archived_at_idx] ON [dbo].[cms_entries]([kind], [published_at], [archived_at]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [cms_routes_entry_id_idx] ON [dbo].[cms_routes]([entry_id]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [cms_media_is_archived_title_idx] ON [dbo].[cms_media]([is_archived], [title]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [cms_media_references_media_id_stage_idx] ON [dbo].[cms_media_references]([media_id], [stage]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [bookings_service_id_scheduled_start_idx] ON [dbo].[bookings]([service_id], [scheduled_start]);

-- AddForeignKey
ALTER TABLE [dbo].[bookings] ADD CONSTRAINT [bookings_service_id_fkey] FOREIGN KEY ([service_id]) REFERENCES [dbo].[services]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[cms_entry_revisions] ADD CONSTRAINT [cms_entry_revisions_entry_id_fkey] FOREIGN KEY ([entry_id]) REFERENCES [dbo].[cms_entries]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[cms_routes] ADD CONSTRAINT [cms_routes_entry_id_fkey] FOREIGN KEY ([entry_id]) REFERENCES [dbo].[cms_entries]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[cms_media_references] ADD CONSTRAINT [cms_media_references_entry_id_fkey] FOREIGN KEY ([entry_id]) REFERENCES [dbo].[cms_entries]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[cms_media_references] ADD CONSTRAINT [cms_media_references_media_id_fkey] FOREIGN KEY ([media_id]) REFERENCES [dbo].[cms_media]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH

