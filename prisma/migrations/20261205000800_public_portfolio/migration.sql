SET XACT_ABORT ON;
BEGIN TRANSACTION;
CREATE TABLE dbo.portfolio_comparisons (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [job_id] UNIQUEIDENTIFIER NOT NULL,
    [before_id] UNIQUEIDENTIFIER NOT NULL,
    [after_id] UNIQUEIDENTIFIER NOT NULL,
    [title] NVARCHAR(140) NOT NULL,
    [caption] NVARCHAR(350) NULL,
    [before_path] NVARCHAR(500) NOT NULL,
    [after_path] NVARCHAR(500) NOT NULL,
    [is_published] BIT NOT NULL CONSTRAINT [portfolio_comparisons_is_published_df] DEFAULT 1,
    [published_at] DATETIME2 NOT NULL CONSTRAINT [portfolio_comparisons_published_at_df] DEFAULT SYSUTCDATETIME(),
    [published_by] UNIQUEIDENTIFIER NOT NULL,
    CONSTRAINT [portfolio_comparisons_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [portfolio_comparisons_job_id_key] UNIQUE NONCLUSTERED ([job_id]),
    CONSTRAINT [portfolio_comparisons_job_fkey] FOREIGN KEY ([job_id]) REFERENCES dbo.jobs([id]),
    CONSTRAINT [portfolio_comparisons_before_fkey] FOREIGN KEY ([before_id]) REFERENCES dbo.job_media([id]),
    CONSTRAINT [portfolio_comparisons_after_fkey] FOREIGN KEY ([after_id]) REFERENCES dbo.job_media([id]),
    CONSTRAINT [portfolio_comparisons_actor_fkey] FOREIGN KEY ([published_by]) REFERENCES dbo.users([id])
);
CREATE INDEX [portfolio_comparisons_is_published_published_at_idx] ON dbo.portfolio_comparisons ([is_published], [published_at]);
COMMIT TRANSACTION;
