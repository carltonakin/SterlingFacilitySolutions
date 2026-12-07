-- The CMS prefix remains in the existing private bucket.
UPDATE storage.buckets
SET allowed_mime_types = ARRAY[
  'application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm', 'text/vtt'
]
WHERE id = 'sterling-private' AND public = false;

-- An operator must populate this singleton only on the isolated project.
CREATE TABLE IF NOT EXISTS public.sterling_demo_target (
  id integer PRIMARY KEY CHECK (id = 1),
  environment text NOT NULL CHECK (environment IN ('development', 'test', 'isolated-demo')),
  project_origin text NOT NULL
);
ALTER TABLE public.sterling_demo_target ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sterling_demo_target FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.sterling_demo_target TO service_role;
