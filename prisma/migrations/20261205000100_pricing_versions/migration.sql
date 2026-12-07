SET XACT_ABORT ON;
BEGIN TRAN;

ALTER TABLE [dbo].[pricing_rules]
  ADD CONSTRAINT [pricing_rules_code_version_key] UNIQUE NONCLUSTERED ([code], [version]);
ALTER TABLE [dbo].[pricing_rules] DROP CONSTRAINT [pricing_rules_code_key];
ALTER TABLE [dbo].[quotes] ADD [pricing_snapshot] NVARCHAR(MAX) NULL;

COMMIT TRAN;
