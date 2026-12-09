BEGIN TRY
BEGIN TRAN;

CREATE TABLE [dbo].[portal_admin_credentials] (
    [user_id] UNIQUEIDENTIFIER NOT NULL,
    [password_hash] NVARCHAR(160) NOT NULL,
    CONSTRAINT [portal_admin_credentials_pkey] PRIMARY KEY CLUSTERED ([user_id]),
    CONSTRAINT [portal_admin_credentials_user_id_fkey] FOREIGN KEY ([user_id])
        REFERENCES [dbo].[users] ([id]) ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE [dbo].[portal_admin_sessions] (
    [token_hash] CHAR(64) NOT NULL,
    [user_id] UNIQUEIDENTIFIER NOT NULL,
    [expires_at] DATETIME2 NOT NULL,
    CONSTRAINT [portal_admin_sessions_pkey] PRIMARY KEY CLUSTERED ([token_hash]),
    CONSTRAINT [portal_admin_sessions_user_id_fkey] FOREIGN KEY ([user_id])
        REFERENCES [dbo].[portal_admin_credentials] ([user_id]) ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE NONCLUSTERED INDEX [portal_admin_sessions_expires_at_idx] ON [dbo].[portal_admin_sessions] ([expires_at]);

COMMIT TRAN;
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK TRAN;
    THROW;
END CATCH
