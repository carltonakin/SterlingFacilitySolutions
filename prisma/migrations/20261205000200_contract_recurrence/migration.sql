SET XACT_ABORT ON;
BEGIN TRAN;
ALTER TABLE [dbo].[recurrence_rules] ADD [property_id] UNIQUEIDENTIFIER NULL;
ALTER TABLE [dbo].[recurrence_rules] ADD [duration_minutes] INT NOT NULL CONSTRAINT [recurrence_rules_duration_minutes_df] DEFAULT 120;
ALTER TABLE [dbo].[recurrence_rules] ADD CONSTRAINT [recurrence_rules_property_id_fkey]
  FOREIGN KEY ([property_id]) REFERENCES [dbo].[properties]([id]);
ALTER TABLE [dbo].[jobs] ADD CONSTRAINT [jobs_contract_id_fkey]
  FOREIGN KEY ([contract_id]) REFERENCES [dbo].[contracts]([id]);
CREATE UNIQUE INDEX [jobs_recurrence_key_unique] ON [dbo].[jobs]([recurrence_key]) WHERE [recurrence_key] IS NOT NULL;
COMMIT TRAN;
