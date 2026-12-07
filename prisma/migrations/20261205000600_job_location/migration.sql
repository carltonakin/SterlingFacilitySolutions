SET XACT_ABORT ON;
BEGIN TRANSACTION;
CREATE TABLE dbo.job_locations (
    [job_id] UNIQUEIDENTIFIER NOT NULL,
    [staff_id] UNIQUEIDENTIFIER NOT NULL,
    [latitude] DECIMAL(10,7) NULL,
    [longitude] DECIMAL(10,7) NULL,
    [accuracy_meters] DECIMAL(10,2) NULL,
    [observed_at] DATETIME2 NOT NULL,
    CONSTRAINT [job_locations_pkey] PRIMARY KEY CLUSTERED ([job_id], [staff_id]),
    CONSTRAINT [job_locations_job_id_fkey] FOREIGN KEY ([job_id]) REFERENCES dbo.jobs([id]),
    CONSTRAINT [job_locations_staff_id_fkey] FOREIGN KEY ([staff_id]) REFERENCES dbo.staff_profiles([id])
);
CREATE INDEX [job_locations_observed_at_idx] ON dbo.job_locations ([observed_at]);
COMMIT TRANSACTION;
