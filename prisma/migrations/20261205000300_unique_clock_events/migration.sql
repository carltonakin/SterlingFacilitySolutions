ALTER TABLE [dbo].[time_entries] ADD CONSTRAINT [time_entries_job_id_staff_id_event_type_key]
  UNIQUE NONCLUSTERED ([job_id], [staff_id], [event_type]);
