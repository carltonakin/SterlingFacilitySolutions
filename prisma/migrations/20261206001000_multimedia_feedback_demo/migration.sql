BEGIN TRY

BEGIN TRAN;

-- AlterTable
ALTER TABLE [dbo].[testimonials] ADD [company_name] NVARCHAR(160),
[job_title] NVARCHAR(120),
[portrait_id] UNIQUEIDENTIFIER;

-- AlterTable
ALTER TABLE [dbo].[cms_media] ADD [duration_ms] INT,
[has_audio] BIT NOT NULL CONSTRAINT [cms_media_has_audio_df] DEFAULT 0;

-- AlterTable
ALTER TABLE [dbo].[hero_settings] ALTER COLUMN [transition] NVARCHAR(12) NOT NULL;
ALTER TABLE [dbo].[hero_settings] ADD [loop] BIT NOT NULL CONSTRAINT [hero_settings_loop_df] DEFAULT 1,
[pause_on_interaction] BIT NOT NULL CONSTRAINT [hero_settings_pause_on_interaction_df] DEFAULT 1,
[show_arrows] BIT NOT NULL CONSTRAINT [hero_settings_show_arrows_df] DEFAULT 1,
[show_indicators] BIT NOT NULL CONSTRAINT [hero_settings_show_indicators_df] DEFAULT 1,
[transition_ms] INT NOT NULL CONSTRAINT [hero_settings_transition_ms_df] DEFAULT 600;

-- CreateTable
CREATE TABLE [dbo].[demo_provisioning_targets] (
    [id] INT NOT NULL,
    [environment] NVARCHAR(32) NOT NULL,
    [supabase_origin] NVARCHAR(255) NOT NULL,
    CONSTRAINT [demo_provisioning_targets_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[demo_admin_seeds] (
    [email] NVARCHAR(320) NOT NULL,
    [owner] UNIQUEIDENTIFIER NOT NULL,
    [supabase_origin] NVARCHAR(255) NOT NULL,
    [supabase_subject] UNIQUEIDENTIFIER,
    [local_user_id] UNIQUEIDENTIFIER,
    [status] NVARCHAR(20) NOT NULL CONSTRAINT [demo_admin_seeds_status_df] DEFAULT 'Pending',
    [updated_at] DATETIME2 NOT NULL,
    CONSTRAINT [demo_admin_seeds_pkey] PRIMARY KEY CLUSTERED ([email])
);

-- CreateIndex
CREATE NONCLUSTERED INDEX [testimonials_portrait_id_is_published_idx] ON [dbo].[testimonials]([portrait_id], [is_published]);

-- AddForeignKey
ALTER TABLE [dbo].[testimonials] ADD CONSTRAINT [testimonials_portrait_id_fkey] FOREIGN KEY ([portrait_id]) REFERENCES [dbo].[cms_media]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH

