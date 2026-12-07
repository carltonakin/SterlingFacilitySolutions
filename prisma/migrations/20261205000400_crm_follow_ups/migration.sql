SET XACT_ABORT ON;
BEGIN TRANSACTION;
CREATE TABLE dbo.lead_follow_ups (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [lead_id] UNIQUEIDENTIFIER NOT NULL,
    [description] NVARCHAR(500) NOT NULL,
    [due_at] DATETIME2 NOT NULL,
    [status] NVARCHAR(30) NOT NULL CONSTRAINT [lead_follow_ups_status_df] DEFAULT N'Pending',
    [created_by] UNIQUEIDENTIFIER NOT NULL,
    [created_at] DATETIME2 NOT NULL CONSTRAINT [lead_follow_ups_created_at_df] DEFAULT SYSUTCDATETIME(),
    [closed_at] DATETIME2 NULL,
    [closed_by] UNIQUEIDENTIFIER NULL,
    CONSTRAINT [lead_follow_ups_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [lead_follow_ups_lead_id_fkey] FOREIGN KEY ([lead_id]) REFERENCES dbo.leads([id]),
    CONSTRAINT [lead_follow_ups_created_by_fkey] FOREIGN KEY ([created_by]) REFERENCES dbo.users([id]),
    CONSTRAINT [lead_follow_ups_closed_by_fkey] FOREIGN KEY ([closed_by]) REFERENCES dbo.users([id]),
    CONSTRAINT [lead_follow_ups_valid_status] CHECK ([status] IN (N'Pending', N'Completed', N'Cancelled'))
);
CREATE INDEX [lead_follow_ups_lead_id_status_due_at_idx] ON dbo.lead_follow_ups ([lead_id], [status], [due_at]);
COMMIT TRANSACTION;
