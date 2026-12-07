SET XACT_ABORT ON;
BEGIN TRANSACTION;
ALTER TABLE dbo.staff_documents ADD
  [mime_type] NVARCHAR(100) NULL,
  [size_bytes] INT NULL,
  [reviewed_at] DATETIME2 NULL,
  [reviewed_by] UNIQUEIDENTIFIER NULL,
  [review_notes] NVARCHAR(500) NULL;
ALTER TABLE dbo.staff_documents ADD CONSTRAINT [staff_documents_reviewed_by_fkey]
  FOREIGN KEY ([reviewed_by]) REFERENCES dbo.users([id]);
COMMIT TRANSACTION;
