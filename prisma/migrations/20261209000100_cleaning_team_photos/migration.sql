BEGIN TRY
BEGIN TRAN;

DECLARE @now DATETIME2 = SYSUTCDATETIME();
DECLARE @photos TABLE (
    [file] NVARCHAR(40) PRIMARY KEY,
    [width] INT,
    [height] INT,
    [bytes] INT,
    [old_alt] NVARCHAR(300),
    [new_alt] NVARCHAR(300),
    [old_y] INT,
    [new_y] INT
);

INSERT INTO @photos VALUES
    (N'office.webp', 1672, 941, 89404, N'Bright office meeting room with a long table and chairs', N'Two Black cleaners wiping a conference table and a glass partition', 50, 24),
    (N'office-mobile.webp', 760, 844, 52558, N'Bright office meeting room with a long table and chairs', N'Two Black cleaners wiping a conference table and a glass partition', NULL, NULL),
    (N'residential.webp', 1774, 887, 126356, N'Bright living room with a fireplace and warm neutral furnishings', N'A Black woman wiping a kitchen countertop', 52, 20),
    (N'residential-mobile.webp', 760, 845, 63980, N'Bright living room with a fireplace and warm neutral furnishings', N'A Black woman wiping a kitchen countertop', NULL, NULL),
    (N'surface-cleaning.webp', 1672, 941, 96210, N'Hands wipe a wooden tabletop with a cloth', N'A Black woman wiping a glass shower partition with a microfiber cloth', 58, 32),
    (N'surface-cleaning-mobile.webp', 760, 844, 57692, N'Hands wipe a wooden tabletop with a cloth', N'A Black woman wiping a glass shower partition with a microfiber cloth', NULL, NULL);

UPDATE media
SET [width] = photo.[width], [height] = photo.[height], [image_bytes] = photo.[bytes],
    [alt_text] = CASE WHEN media.[alt_text] = photo.[old_alt] THEN photo.[new_alt] ELSE media.[alt_text] END,
    [updated_at] = @now
FROM [dbo].[cms_media] AS media
INNER JOIN @photos AS photo ON media.[object_path] = N'bundled/homepage/' + photo.[file];

DECLARE @changed TABLE (
    [entry_id] UNIQUEIDENTIFIER,
    [stage] NVARCHAR(10),
    [snapshot] NVARCHAR(MAX),
    [old_clip_id] UNIQUEIDENTIFIER NULL,
    PRIMARY KEY ([entry_id], [stage])
);

-- Patch draft and published content independently, preserving the editor's text, layout, and choices.
INSERT INTO @changed ([entry_id], [stage], [snapshot], [old_clip_id])
SELECT entry.[id], source.[stage], styled.[snapshot], CASE WHEN swap.[use_photo] = 1 THEN media.[id] END
FROM [dbo].[cms_entries] AS entry
CROSS APPLY (VALUES (N'Draft', entry.[draft]), (N'Published', entry.[published])) AS source([stage], [snapshot])
CROSS APPLY (VALUES (CASE WHEN ISJSON(source.[snapshot]) = 1 THEN source.[snapshot] ELSE N'{}' END)) AS content([snapshot])
INNER JOIN [dbo].[cms_media] AS media ON media.[id] = TRY_CONVERT(UNIQUEIDENTIFIER,
    COALESCE(JSON_VALUE(content.[snapshot], '$.mediaAssetId'), JSON_VALUE(content.[snapshot], '$.imageId')))
LEFT JOIN [dbo].[cms_media] AS poster ON poster.[id] = TRY_CONVERT(UNIQUEIDENTIFIER, JSON_VALUE(content.[snapshot], '$.posterAssetId'))
CROSS APPLY (VALUES (CASE WHEN JSON_VALUE(content.[snapshot], '$.mediaType') = N'Video'
    AND media.[object_path] = N'bundled/homepage/surface-cleaning.mp4'
    AND poster.[object_path] = N'bundled/homepage/surface-cleaning.webp'
    AND poster.[is_archived] = 0
    THEN 1 ELSE 0 END)) AS swap([use_photo])
INNER JOIN @photos AS photo ON N'bundled/homepage/' + photo.[file] =
    CASE WHEN swap.[use_photo] = 1 THEN poster.[object_path] ELSE media.[object_path] END
CROSS APPLY (VALUES (CASE WHEN swap.[use_photo] = 1
    THEN JSON_MODIFY(JSON_MODIFY(JSON_MODIFY(JSON_MODIFY(content.[snapshot], '$.mediaType', N'Image'),
        '$.mediaAssetId', JSON_VALUE(content.[snapshot], '$.posterAssetId')), '$.posterAssetId', NULL), '$.captionsAssetId', NULL)
    ELSE content.[snapshot] END)) AS picture([snapshot])
CROSS APPLY (VALUES (CASE WHEN JSON_VALUE(content.[snapshot], '$.altText') = photo.[old_alt]
    THEN JSON_MODIFY(picture.[snapshot], '$.altText', photo.[new_alt]) ELSE picture.[snapshot] END)) AS described([snapshot])
CROSS APPLY (VALUES (CASE WHEN TRY_CONVERT(INT, JSON_VALUE(content.[snapshot], '$.focalPoint.y')) = photo.[old_y]
    THEN JSON_MODIFY(described.[snapshot], '$.focalPoint.y', photo.[new_y]) ELSE described.[snapshot] END)) AS focused([snapshot])
CROSS APPLY (VALUES (CASE WHEN JSON_VALUE(content.[snapshot], '$.overlayOpacity') = N'22'
    AND COALESCE(JSON_VALUE(content.[snapshot], '$.overlayColor'), N'#04101d') = N'#04101d'
    AND JSON_VALUE(content.[snapshot], '$.headlineColor') IS NULL
    AND JSON_VALUE(content.[snapshot], '$.subheadingColor') IS NULL
    THEN JSON_MODIFY(JSON_MODIFY(JSON_MODIFY(focused.[snapshot], '$.overlayOpacity', 58),
        '$.headlineColor', N'#ffffff'), '$.subheadingColor', N'#ffffff') ELSE focused.[snapshot] END)) AS styled([snapshot])
WHERE entry.[kind] = N'Slide' AND styled.[snapshot] <> source.[snapshot];

DECLARE @revisions TABLE (
    [entry_id] UNIQUEIDENTIFIER,
    [version] INT,
    [snapshot] NVARCHAR(MAX),
    [edited_by] UNIQUEIDENTIFIER
);

UPDATE entry
SET [draft] = COALESCE(draft.[snapshot], entry.[draft]),
    [published] = COALESCE(published.[snapshot], entry.[published]),
    [version] = entry.[version] + 1, [updated_at] = @now
OUTPUT inserted.[id], inserted.[version], inserted.[draft], inserted.[edited_by] INTO @revisions
FROM [dbo].[cms_entries] AS entry
LEFT JOIN @changed AS draft ON draft.[entry_id] = entry.[id] AND draft.[stage] = N'Draft'
LEFT JOIN @changed AS published ON published.[entry_id] = entry.[id] AND published.[stage] = N'Published'
WHERE draft.[entry_id] IS NOT NULL OR published.[entry_id] IS NOT NULL;

INSERT INTO [dbo].[cms_entry_revisions] ([entry_id], [version], [action], [snapshot], [edited_by], [created_at])
SELECT [entry_id], [version], N'MediaRefresh', [snapshot], [edited_by], @now FROM @revisions;

-- The still was already referenced as the poster. Drop only the obsolete clip and caption references.
DELETE reference
FROM [dbo].[cms_media_references] AS reference
INNER JOIN @changed AS changed ON changed.[entry_id] = reference.[entry_id] AND changed.[stage] = reference.[stage]
INNER JOIN [dbo].[cms_media] AS media ON media.[id] = reference.[media_id]
WHERE changed.[old_clip_id] IS NOT NULL AND (reference.[media_id] = changed.[old_clip_id] OR media.[mime_type] = N'text/vtt');

COMMIT TRAN;
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK TRAN;
    THROW;
END CATCH;
