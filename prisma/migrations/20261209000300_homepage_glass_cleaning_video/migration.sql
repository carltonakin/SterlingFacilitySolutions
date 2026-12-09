BEGIN TRY
BEGIN TRAN;

DECLARE @lock_result INT;
EXEC @lock_result = sp_getapplock @Resource = N'Sterling:WebsiteCMS',
    @LockMode = N'Exclusive', @LockOwner = N'Transaction', @LockTimeout = 7000;
IF @lock_result < 0 THROW 51000, 'Could not lock website content for the banner upgrade.', 1;

DECLARE @actor UNIQUEIDENTIFIER = (
    SELECT TOP (1) roles.[user_id]
    FROM [dbo].[role_assignments] AS roles
    INNER JOIN [dbo].[users] AS account ON account.[id] = roles.[user_id]
    WHERE roles.[role] = N'Admin' AND account.[status] = N'Active'
    ORDER BY roles.[granted_at], roles.[user_id]
);
DECLARE @slug NVARCHAR(120) = N'interior-glass-cleaning';

-- The website seed supplies this slide on new databases that have no administrator yet.
IF @actor IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM [dbo].[cms_entries]
    WHERE [kind] = N'Slide' AND ([slug] = @slug OR [published_slug] = @slug)
)
BEGIN
    DECLARE @now DATETIME2 = SYSUTCDATETIME();
    DECLARE @entry UNIQUEIDENTIFIER = NEWID();
    DECLARE @poster UNIQUEIDENTIFIER = '61010000-0000-4000-8000-000000000051';
    DECLARE @mobile UNIQUEIDENTIFIER = '61010000-0000-4000-8000-000000000052';
    DECLARE @clip UNIQUEIDENTIFIER = '61010000-0000-4000-8000-000000000053';
    DECLARE @title NVARCHAR(160) = N'Interior glass cleaning';
    DECLARE @alt NVARCHAR(300) = N'A Black woman wiping a glass door with a microfiber cloth';
    DECLARE @sort INT;
    SELECT @sort = COALESCE(MAX(TRY_CONVERT(INT, JSON_VALUE(
        CASE WHEN ISJSON(content.[snapshot]) = 1 THEN content.[snapshot] ELSE N'{}' END, '$.sortOrder'))), -1)
    FROM [dbo].[cms_entries] AS entry
    CROSS APPLY (VALUES (entry.[draft]), (entry.[published])) AS content([snapshot])
    WHERE entry.[kind] = N'Slide' AND entry.[archived_at] IS NULL;
    IF @sort < 9999 SET @sort = @sort + 1;

    INSERT INTO [dbo].[cms_media] (
        [id], [title], [alt_text], [object_path], [width], [height], [image_bytes],
        [mime_type], [duration_ms], [has_audio], [edited_by], [created_at], [updated_at]
    ) VALUES
        (@poster, @title + N' (poster)', @alt, N'bundled/homepage/glass-care.webp', 1280, 720, 32652, N'image/webp', NULL, 0, @actor, @now, @now),
        (@mobile, @title + N' (mobile photo)', @alt, N'bundled/homepage/glass-care-mobile.webp', 648, 720, 24062, N'image/webp', NULL, 0, @actor, @now, @now),
        (@clip, @title + N' (video)', @alt, N'bundled/homepage/glass-care.mp4', 1280, 720, 1212304, N'video/mp4', 7520, 0, @actor, @now, @now);

    DECLARE @snapshot NVARCHAR(MAX) = (
        SELECT @slug AS [slug], @title AS [title], N'Video' AS [mediaType],
            @clip AS [mediaAssetId], @poster AS [posterAssetId], @mobile AS [mobileImageId],
            @alt AS [altText], N'A clear finish for your space' AS [headline],
            N'Add interior glass cleaning to your next service.' AS [subheading],
            N'#ffffff' AS [headlineColor], N'#ffffff' AS [subheadingColor], 58 AS [overlayOpacity],
            N'Right' AS [textAlignment], 34 AS [focalPoint.x], 18 AS [focalPoint.y],
            @sort AS [sortOrder], CAST(1 AS BIT) AS [isActive], N'Ended' AS [videoAdvance],
            N'Book Online' AS [cta.label], N'/book' AS [cta.url]
        FOR JSON PATH, WITHOUT_ARRAY_WRAPPER
    );

    INSERT INTO [dbo].[cms_entries] (
        [id], [kind], [title], [slug], [draft], [published], [published_slug], [published_at], [edited_by], [created_at], [updated_at]
    ) VALUES (@entry, N'Slide', @title, @slug, @snapshot, @snapshot, @slug, @now, @actor, @now, @now);

    INSERT INTO [dbo].[cms_media_references] ([entry_id], [media_id], [stage])
    SELECT @entry, media.[id], stages.[name]
    FROM (VALUES (@poster), (@mobile), (@clip)) AS media([id])
    CROSS JOIN (VALUES (N'Draft'), (N'Published')) AS stages([name]);

    INSERT INTO [dbo].[cms_entry_revisions] ([entry_id], [version], [action], [snapshot], [edited_by], [created_at])
    VALUES (@entry, 1, N'Publish', @snapshot, @actor, @now);
END;

COMMIT TRAN;
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK TRAN;
    THROW;
END CATCH;
