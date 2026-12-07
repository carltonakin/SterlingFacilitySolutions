SET XACT_ABORT ON;
BEGIN TRANSACTION;
ALTER TABLE dbo.contract_templates ADD [scope] NVARCHAR(20) NOT NULL CONSTRAINT [contract_templates_scope_df] DEFAULT N'Client';
EXEC(N'ALTER TABLE dbo.contract_templates ADD CONSTRAINT [contract_templates_scope_name_version_key] UNIQUE NONCLUSTERED ([scope], [name], [version]);');
ALTER TABLE dbo.contract_templates DROP CONSTRAINT [contract_templates_name_version_key];
EXEC(N'ALTER TABLE dbo.contract_templates ADD CONSTRAINT [contract_templates_scope_check] CHECK ([scope] IN (N''Client'', N''Staff''));');
ALTER TABLE dbo.onboarding_tasks ADD [resource_url] NVARCHAR(1000) NULL;
CREATE TABLE dbo.staff_agreements (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [staff_id] UNIQUEIDENTIFIER NOT NULL,
    [template_id] UNIQUEIDENTIFIER NOT NULL,
    [template_version] INT NOT NULL,
    [reference] NVARCHAR(40) NOT NULL,
    [rendered_body] NVARCHAR(MAX) NOT NULL,
    [status] NVARCHAR(30) NOT NULL CONSTRAINT [staff_agreements_status_df] DEFAULT N'Sent',
    [issued_by] UNIQUEIDENTIFIER NOT NULL,
    [issued_at] DATETIME2 NOT NULL CONSTRAINT [staff_agreements_issued_at_df] DEFAULT SYSUTCDATETIME(),
    [signer_user_id] UNIQUEIDENTIFIER NULL,
    [signer_name] NVARCHAR(200) NULL,
    [signer_email] NVARCHAR(320) NULL,
    [signer_ip_hash] NVARCHAR(128) NULL,
    [consent_text] NVARCHAR(500) NULL,
    [signed_at] DATETIME2 NULL,
    [signature_path] NVARCHAR(500) NULL,
    [executed_document_path] NVARCHAR(500) NULL,
    [document_hash] NVARCHAR(128) NULL,
    CONSTRAINT [staff_agreements_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [staff_agreements_reference_key] UNIQUE NONCLUSTERED ([reference]),
    CONSTRAINT [staff_agreements_staff_fkey] FOREIGN KEY ([staff_id]) REFERENCES dbo.staff_profiles([id]),
    CONSTRAINT [staff_agreements_template_fkey] FOREIGN KEY ([template_id]) REFERENCES dbo.contract_templates([id]),
    CONSTRAINT [staff_agreements_issuer_fkey] FOREIGN KEY ([issued_by]) REFERENCES dbo.users([id]),
    CONSTRAINT [staff_agreements_signer_fkey] FOREIGN KEY ([signer_user_id]) REFERENCES dbo.users([id])
);
CREATE INDEX [staff_agreements_staff_id_status_idx] ON dbo.staff_agreements ([staff_id], [status]);
COMMIT TRANSACTION;
