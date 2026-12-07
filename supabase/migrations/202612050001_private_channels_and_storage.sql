-- Run on the Supabase project. Operational records stay in SQL Server.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'sterling-private', 'sterling-private', false, 10485760,
  ARRAY['application/pdf', 'image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO UPDATE SET
  public = false,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

CREATE TABLE IF NOT EXISTS public.sterling_realtime_grants (
  subject uuid NOT NULL,
  topic text NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (subject, topic)
);

ALTER TABLE public.sterling_realtime_grants ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sterling_realtime_grants FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.sterling_realtime_grants TO service_role;

CREATE OR REPLACE FUNCTION public.sterling_may_receive(topic_to_check text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT FROM public.sterling_realtime_grants g
    WHERE g.subject = (SELECT auth.uid())
      AND g.topic = topic_to_check
      AND g.expires_at > now()
  );
$$;
REVOKE ALL ON FUNCTION public.sterling_may_receive(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.sterling_may_receive(text) TO authenticated;

CREATE POLICY "Sterling authorized queue signals"
  ON realtime.messages FOR SELECT TO authenticated
  USING (
    extension = 'broadcast'
    AND (SELECT public.sterling_may_receive(realtime.topic()))
  );

CREATE POLICY "Sterling private bucket goes through server authorization"
  ON storage.objects AS RESTRICTIVE FOR ALL TO anon, authenticated
  USING (bucket_id <> 'sterling-private')
  WITH CHECK (bucket_id <> 'sterling-private');

CREATE POLICY "Sterling denies anonymous topic access"
  ON realtime.messages AS RESTRICTIVE FOR SELECT TO anon
  USING (COALESCE(realtime.topic(), '') NOT LIKE 'private:%');

CREATE POLICY "Sterling enforces scope on every read policy"
  ON realtime.messages AS RESTRICTIVE FOR SELECT TO authenticated
  USING (
    COALESCE(realtime.topic(), '') NOT LIKE 'private:%'
    OR (SELECT public.sterling_may_receive(realtime.topic()))
  );

CREATE POLICY "Sterling only publishes from its server worker"
  ON realtime.messages AS RESTRICTIVE FOR INSERT TO anon, authenticated
  WITH CHECK (COALESCE(realtime.topic(), '') NOT LIKE 'private:%');
