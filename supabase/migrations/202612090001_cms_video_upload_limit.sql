-- Only increase the private bucket's existing ceiling. The application still enforces per-type limits.
UPDATE storage.buckets
SET file_size_limit = 104857600
WHERE id = 'sterling-private' AND public = false AND file_size_limit < 104857600;
