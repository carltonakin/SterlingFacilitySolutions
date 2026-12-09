BEGIN TRY
BEGIN TRAN;

CREATE TABLE [dbo].[cms_media_files] (
    [object_path] NVARCHAR(200) NOT NULL,
    [media_id] UNIQUEIDENTIFIER NOT NULL,
    [byte_length] INT NOT NULL,
    [bytes] VARBINARY(MAX) NOT NULL,
    CONSTRAINT [cms_media_files_pkey] PRIMARY KEY CLUSTERED ([object_path]),
    CONSTRAINT [cms_media_files_media_id_fkey] FOREIGN KEY ([media_id])
        REFERENCES [dbo].[cms_media]([id]) ON DELETE CASCADE ON UPDATE NO ACTION
);

CREATE NONCLUSTERED INDEX [cms_media_files_media_id_idx] ON [dbo].[cms_media_files]([media_id]);

COMMIT TRAN;
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK TRAN;
    THROW;
END CATCH;
