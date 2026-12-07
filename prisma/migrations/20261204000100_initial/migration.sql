BEGIN TRY

BEGIN TRAN;

-- CreateTable
CREATE TABLE [dbo].[users] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [supabase_subject] NVARCHAR(255) NOT NULL,
    [email] NVARCHAR(320) NOT NULL,
    [status] NVARCHAR(30) NOT NULL CONSTRAINT [users_status_df] DEFAULT 'Active',
    [created_at] DATETIME2 NOT NULL CONSTRAINT [users_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    [updated_at] DATETIME2 NOT NULL,
    CONSTRAINT [users_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [users_supabase_subject_key] UNIQUE NONCLUSTERED ([supabase_subject])
);

-- CreateTable
CREATE TABLE [dbo].[user_profiles] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [user_id] UNIQUEIDENTIFIER NOT NULL,
    [first_name] NVARCHAR(100),
    [last_name] NVARCHAR(100),
    [phone] NVARCHAR(40),
    [timezone] NVARCHAR(100) NOT NULL CONSTRAINT [user_profiles_timezone_df] DEFAULT 'America/New_York',
    [created_at] DATETIME2 NOT NULL CONSTRAINT [user_profiles_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    [updated_at] DATETIME2 NOT NULL,
    CONSTRAINT [user_profiles_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [user_profiles_user_id_key] UNIQUE NONCLUSTERED ([user_id])
);

-- CreateTable
CREATE TABLE [dbo].[role_assignments] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [user_id] UNIQUEIDENTIFIER NOT NULL,
    [role] NVARCHAR(30) NOT NULL,
    [granted_by] UNIQUEIDENTIFIER,
    [granted_at] DATETIME2 NOT NULL CONSTRAINT [role_assignments_granted_at_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [role_assignments_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [role_assignments_user_id_role_key] UNIQUE NONCLUSTERED ([user_id],[role])
);

-- CreateTable
CREATE TABLE [dbo].[staff_profiles] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [user_id] UNIQUEIDENTIFIER NOT NULL,
    [employee_number] NVARCHAR(40) NOT NULL,
    [approval_status] NVARCHAR(30) NOT NULL CONSTRAINT [staff_profiles_approval_status_df] DEFAULT 'Pending',
    [onboarding_percent] INT NOT NULL CONSTRAINT [staff_profiles_onboarding_percent_df] DEFAULT 0,
    [home_postal_code] NVARCHAR(20),
    [created_at] DATETIME2 NOT NULL CONSTRAINT [staff_profiles_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    [updated_at] DATETIME2 NOT NULL,
    CONSTRAINT [staff_profiles_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [staff_profiles_user_id_key] UNIQUE NONCLUSTERED ([user_id]),
    CONSTRAINT [staff_profiles_employee_number_key] UNIQUE NONCLUSTERED ([employee_number])
);

-- CreateTable
CREATE TABLE [dbo].[services] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [slug] NVARCHAR(120) NOT NULL,
    [name] NVARCHAR(160) NOT NULL,
    [category] NVARCHAR(50) NOT NULL,
    [summary] NVARCHAR(500) NOT NULL,
    [description] NVARCHAR(max) NOT NULL,
    [estimated_minutes] INT NOT NULL CONSTRAINT [services_estimated_minutes_df] DEFAULT 120,
    [is_active] BIT NOT NULL CONSTRAINT [services_is_active_df] DEFAULT 1,
    [sort_order] INT NOT NULL CONSTRAINT [services_sort_order_df] DEFAULT 0,
    [created_at] DATETIME2 NOT NULL CONSTRAINT [services_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    [updated_at] DATETIME2 NOT NULL,
    CONSTRAINT [services_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [services_slug_key] UNIQUE NONCLUSTERED ([slug])
);

-- CreateTable
CREATE TABLE [dbo].[service_areas] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [postal_code] NVARCHAR(20) NOT NULL,
    [community] NVARCHAR(160) NOT NULL,
    [region] NVARCHAR(160),
    [status] NVARCHAR(30) NOT NULL CONSTRAINT [service_areas_status_df] DEFAULT 'Available',
    [travel_fee] DECIMAL(12,2) NOT NULL CONSTRAINT [service_areas_travel_fee_df] DEFAULT 0,
    [effective_from] DATETIME2 NOT NULL CONSTRAINT [service_areas_effective_from_df] DEFAULT CURRENT_TIMESTAMP,
    [effective_to] DATETIME2,
    [created_at] DATETIME2 NOT NULL CONSTRAINT [service_areas_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [service_areas_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[testimonials] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [display_name] NVARCHAR(120) NOT NULL,
    [quote] NVARCHAR(1000) NOT NULL,
    [source] NVARCHAR(50) NOT NULL CONSTRAINT [testimonials_source_df] DEFAULT 'Direct',
    [approved_at] DATETIME2,
    [is_published] BIT NOT NULL CONSTRAINT [testimonials_is_published_df] DEFAULT 0,
    [created_at] DATETIME2 NOT NULL CONSTRAINT [testimonials_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [testimonials_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[faqs] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [category] NVARCHAR(80) NOT NULL,
    [question] NVARCHAR(500) NOT NULL,
    [answer] NVARCHAR(max) NOT NULL,
    [is_active] BIT NOT NULL CONSTRAINT [faqs_is_active_df] DEFAULT 1,
    [sort_order] INT NOT NULL CONSTRAINT [faqs_sort_order_df] DEFAULT 0,
    [created_at] DATETIME2 NOT NULL CONSTRAINT [faqs_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [faqs_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[contact_submissions] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [name] NVARCHAR(160) NOT NULL,
    [email] NVARCHAR(320) NOT NULL,
    [phone] NVARCHAR(40),
    [message] NVARCHAR(4000) NOT NULL,
    [consent] BIT NOT NULL CONSTRAINT [contact_submissions_consent_df] DEFAULT 0,
    [status] NVARCHAR(30) NOT NULL CONSTRAINT [contact_submissions_status_df] DEFAULT 'New',
    [spam_score] DECIMAL(6,3),
    [ip_hash] NVARCHAR(128),
    [created_at] DATETIME2 NOT NULL CONSTRAINT [contact_submissions_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [contact_submissions_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[pricing_rules] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [code] NVARCHAR(100) NOT NULL,
    [label] NVARCHAR(200) NOT NULL,
    [rule_type] NVARCHAR(40) NOT NULL,
    [service_type] NVARCHAR(50),
    [amount] DECIMAL(12,4) NOT NULL,
    [percent] DECIMAL(8,4),
    [min_quantity] DECIMAL(12,2),
    [max_quantity] DECIMAL(12,2),
    [is_active] BIT NOT NULL CONSTRAINT [pricing_rules_is_active_df] DEFAULT 1,
    [version] INT NOT NULL CONSTRAINT [pricing_rules_version_df] DEFAULT 1,
    [effective_from] DATETIME2 NOT NULL CONSTRAINT [pricing_rules_effective_from_df] DEFAULT CURRENT_TIMESTAMP,
    [effective_to] DATETIME2,
    [created_at] DATETIME2 NOT NULL CONSTRAINT [pricing_rules_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [pricing_rules_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [pricing_rules_code_key] UNIQUE NONCLUSTERED ([code])
);

-- CreateTable
CREATE TABLE [dbo].[quotes] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [reference] NVARCHAR(40) NOT NULL,
    [client_id] UNIQUEIDENTIFIER,
    [contact_name] NVARCHAR(160) NOT NULL,
    [contact_email] NVARCHAR(320) NOT NULL,
    [contact_phone] NVARCHAR(40),
    [service_type] NVARCHAR(50) NOT NULL,
    [service_level] NVARCHAR(50) NOT NULL,
    [frequency] NVARCHAR(40) NOT NULL,
    [square_feet] INT NOT NULL,
    [bedrooms] INT NOT NULL CONSTRAINT [quotes_bedrooms_df] DEFAULT 0,
    [bathrooms] DECIMAL(5,1) NOT NULL CONSTRAINT [quotes_bathrooms_df] DEFAULT 0,
    [flooring_type] NVARCHAR(50),
    [subtotal] DECIMAL(12,2) NOT NULL,
    [discount] DECIMAL(12,2) NOT NULL CONSTRAINT [quotes_discount_df] DEFAULT 0,
    [tax] DECIMAL(12,2) NOT NULL CONSTRAINT [quotes_tax_df] DEFAULT 0,
    [total] DECIMAL(12,2) NOT NULL,
    [currency] NVARCHAR(3) NOT NULL CONSTRAINT [quotes_currency_df] DEFAULT 'USD',
    [price_version] INT NOT NULL,
    [status] NVARCHAR(30) NOT NULL CONSTRAINT [quotes_status_df] DEFAULT 'Estimated',
    [requires_assessment] BIT NOT NULL CONSTRAINT [quotes_requires_assessment_df] DEFAULT 0,
    [expires_at] DATETIME2 NOT NULL,
    [created_at] DATETIME2 NOT NULL CONSTRAINT [quotes_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    [updated_at] DATETIME2 NOT NULL,
    CONSTRAINT [quotes_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [quotes_reference_key] UNIQUE NONCLUSTERED ([reference])
);

-- CreateTable
CREATE TABLE [dbo].[quote_items] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [quote_id] UNIQUEIDENTIFIER NOT NULL,
    [code] NVARCHAR(100) NOT NULL,
    [description] NVARCHAR(300) NOT NULL,
    [quantity] DECIMAL(12,2) NOT NULL,
    [unit_price] DECIMAL(12,2) NOT NULL,
    [amount] DECIMAL(12,2) NOT NULL,
    [sort_order] INT NOT NULL CONSTRAINT [quote_items_sort_order_df] DEFAULT 0,
    CONSTRAINT [quote_items_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[clients] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [user_id] UNIQUEIDENTIFIER,
    [type] NVARCHAR(30) NOT NULL CONSTRAINT [clients_type_df] DEFAULT 'Residential',
    [name] NVARCHAR(200) NOT NULL,
    [email] NVARCHAR(320) NOT NULL,
    [phone] NVARCHAR(40),
    [status] NVARCHAR(30) NOT NULL CONSTRAINT [clients_status_df] DEFAULT 'Active',
    [created_at] DATETIME2 NOT NULL CONSTRAINT [clients_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    [updated_at] DATETIME2 NOT NULL,
    CONSTRAINT [clients_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[properties] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [client_id] UNIQUEIDENTIFIER NOT NULL,
    [label] NVARCHAR(120) NOT NULL,
    [address1] NVARCHAR(200) NOT NULL,
    [address2] NVARCHAR(200),
    [city] NVARCHAR(120) NOT NULL,
    [region] NVARCHAR(80) NOT NULL,
    [postal_code] NVARCHAR(20) NOT NULL,
    [country] NVARCHAR(2) NOT NULL CONSTRAINT [properties_country_df] DEFAULT 'US',
    [latitude] DECIMAL(10,7),
    [longitude] DECIMAL(10,7),
    [access_notes] NVARCHAR(max),
    [pet_notes] NVARCHAR(1000),
    [geofence_meters] INT NOT NULL CONSTRAINT [properties_geofence_meters_df] DEFAULT 150,
    [created_at] DATETIME2 NOT NULL CONSTRAINT [properties_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    [updated_at] DATETIME2 NOT NULL,
    CONSTRAINT [properties_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[staff_availability] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [staff_id] UNIQUEIDENTIFIER NOT NULL,
    [starts_at] DATETIME2 NOT NULL,
    [ends_at] DATETIME2 NOT NULL,
    [capacity] INT NOT NULL CONSTRAINT [staff_availability_capacity_df] DEFAULT 1,
    [is_available] BIT NOT NULL CONSTRAINT [staff_availability_is_available_df] DEFAULT 1,
    [created_at] DATETIME2 NOT NULL CONSTRAINT [staff_availability_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [staff_availability_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[bookings] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [reference] NVARCHAR(40) NOT NULL,
    [idempotency_key] NVARCHAR(100) NOT NULL,
    [quote_id] UNIQUEIDENTIFIER NOT NULL,
    [client_id] UNIQUEIDENTIFIER,
    [property_id] UNIQUEIDENTIFIER,
    [scheduled_start] DATETIME2 NOT NULL,
    [scheduled_end] DATETIME2 NOT NULL,
    [status] NVARCHAR(30) NOT NULL CONSTRAINT [bookings_status_df] DEFAULT 'Confirmed',
    [notes] NVARCHAR(2000),
    [created_at] DATETIME2 NOT NULL CONSTRAINT [bookings_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    [updated_at] DATETIME2 NOT NULL,
    CONSTRAINT [bookings_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [bookings_reference_key] UNIQUE NONCLUSTERED ([reference]),
    CONSTRAINT [bookings_idempotency_key_key] UNIQUE NONCLUSTERED ([idempotency_key])
);

-- CreateTable
CREATE TABLE [dbo].[jobs] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [reference] NVARCHAR(40) NOT NULL,
    [booking_id] UNIQUEIDENTIFIER,
    [client_id] UNIQUEIDENTIFIER NOT NULL,
    [property_id] UNIQUEIDENTIFIER NOT NULL,
    [contract_id] UNIQUEIDENTIFIER,
    [scheduled_start] DATETIME2 NOT NULL,
    [scheduled_end] DATETIME2 NOT NULL,
    [status] NVARCHAR(30) NOT NULL CONSTRAINT [jobs_status_df] DEFAULT 'Scheduled',
    [status_updated_at] DATETIME2 NOT NULL CONSTRAINT [jobs_status_updated_at_df] DEFAULT CURRENT_TIMESTAMP,
    [service_summary] NVARCHAR(max),
    [recurrence_key] NVARCHAR(160),
    [created_at] DATETIME2 NOT NULL CONSTRAINT [jobs_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    [updated_at] DATETIME2 NOT NULL,
    CONSTRAINT [jobs_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [jobs_reference_key] UNIQUE NONCLUSTERED ([reference])
);

-- CreateTable
CREATE TABLE [dbo].[job_assignments] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [job_id] UNIQUEIDENTIFIER NOT NULL,
    [staff_id] UNIQUEIDENTIFIER NOT NULL,
    [assigned_at] DATETIME2 NOT NULL CONSTRAINT [job_assignments_assigned_at_df] DEFAULT CURRENT_TIMESTAMP,
    [assigned_by] UNIQUEIDENTIFIER,
    [is_lead] BIT NOT NULL CONSTRAINT [job_assignments_is_lead_df] DEFAULT 0,
    [status] NVARCHAR(30) NOT NULL CONSTRAINT [job_assignments_status_df] DEFAULT 'Assigned',
    CONSTRAINT [job_assignments_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [job_assignments_job_id_staff_id_key] UNIQUE NONCLUSTERED ([job_id],[staff_id])
);

-- CreateTable
CREATE TABLE [dbo].[job_status_history] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [job_id] UNIQUEIDENTIFIER NOT NULL,
    [from_status] NVARCHAR(30),
    [to_status] NVARCHAR(30) NOT NULL,
    [changed_by] UNIQUEIDENTIFIER NOT NULL,
    [reason] NVARCHAR(500),
    [created_at] DATETIME2 NOT NULL CONSTRAINT [job_status_history_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [job_status_history_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[schedule_change_requests] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [job_id] UNIQUEIDENTIFIER NOT NULL,
    [client_id] UNIQUEIDENTIFIER NOT NULL,
    [requested_start] DATETIME2 NOT NULL,
    [requested_end] DATETIME2 NOT NULL,
    [previous_start] DATETIME2 NOT NULL,
    [previous_end] DATETIME2 NOT NULL,
    [reason] NVARCHAR(1000) NOT NULL,
    [status] NVARCHAR(30) NOT NULL CONSTRAINT [schedule_change_requests_status_df] DEFAULT 'Pending',
    [decision_reason] NVARCHAR(1000),
    [decided_by] UNIQUEIDENTIFIER,
    [decided_at] DATETIME2,
    [created_at] DATETIME2 NOT NULL CONSTRAINT [schedule_change_requests_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    [updated_at] DATETIME2 NOT NULL,
    CONSTRAINT [schedule_change_requests_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[job_checklists] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [job_id] UNIQUEIDENTIFIER NOT NULL,
    [title] NVARCHAR(200) NOT NULL,
    [completed_at] DATETIME2,
    [completed_by] UNIQUEIDENTIFIER,
    [created_at] DATETIME2 NOT NULL CONSTRAINT [job_checklists_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [job_checklists_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[job_checklist_items] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [checklist_id] UNIQUEIDENTIFIER NOT NULL,
    [label] NVARCHAR(300) NOT NULL,
    [sort_order] INT NOT NULL CONSTRAINT [job_checklist_items_sort_order_df] DEFAULT 0,
    [completed_at] DATETIME2,
    [completed_by] UNIQUEIDENTIFIER,
    [notes] NVARCHAR(1000),
    CONSTRAINT [job_checklist_items_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[time_entries] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [idempotency_key] NVARCHAR(100) NOT NULL,
    [job_id] UNIQUEIDENTIFIER NOT NULL,
    [staff_id] UNIQUEIDENTIFIER NOT NULL,
    [event_type] NVARCHAR(20) NOT NULL,
    [occurred_at] DATETIME2 NOT NULL,
    [latitude] DECIMAL(10,7),
    [longitude] DECIMAL(10,7),
    [accuracy_meters] DECIMAL(10,2),
    [distance_meters] DECIMAL(10,2),
    [validation] NVARCHAR(40) NOT NULL,
    [exception_reason] NVARCHAR(1000),
    [approved_by] UNIQUEIDENTIFIER,
    [created_at] DATETIME2 NOT NULL CONSTRAINT [time_entries_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [time_entries_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [time_entries_idempotency_key_key] UNIQUE NONCLUSTERED ([idempotency_key])
);

-- CreateTable
CREATE TABLE [dbo].[job_media] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [job_id] UNIQUEIDENTIFIER NOT NULL,
    [staff_id] UNIQUEIDENTIFIER NOT NULL,
    [media_type] NVARCHAR(30) NOT NULL,
    [storage_path] NVARCHAR(500) NOT NULL,
    [mime_type] NVARCHAR(100) NOT NULL,
    [size_bytes] BIGINT NOT NULL,
    [status] NVARCHAR(30) NOT NULL CONSTRAINT [job_media_status_df] DEFAULT 'PendingUpload',
    [reviewed_by] UNIQUEIDENTIFIER,
    [reviewed_at] DATETIME2,
    [created_at] DATETIME2 NOT NULL CONSTRAINT [job_media_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [job_media_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[contract_templates] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [name] NVARCHAR(200) NOT NULL,
    [version] INT NOT NULL,
    [body] NVARCHAR(max) NOT NULL,
    [is_active] BIT NOT NULL CONSTRAINT [contract_templates_is_active_df] DEFAULT 1,
    [created_at] DATETIME2 NOT NULL CONSTRAINT [contract_templates_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [contract_templates_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [contract_templates_name_version_key] UNIQUE NONCLUSTERED ([name],[version])
);

-- CreateTable
CREATE TABLE [dbo].[contracts] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [reference] NVARCHAR(40) NOT NULL,
    [client_id] UNIQUEIDENTIFIER NOT NULL,
    [template_id] UNIQUEIDENTIFIER NOT NULL,
    [template_version] INT NOT NULL,
    [status] NVARCHAR(30) NOT NULL CONSTRAINT [contracts_status_df] DEFAULT 'Draft',
    [rendered_body] NVARCHAR(max) NOT NULL,
    [executed_document_path] NVARCHAR(500),
    [document_hash] NVARCHAR(128),
    [starts_at] DATETIME2,
    [ends_at] DATETIME2,
    [created_at] DATETIME2 NOT NULL CONSTRAINT [contracts_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    [updated_at] DATETIME2 NOT NULL,
    CONSTRAINT [contracts_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [contracts_reference_key] UNIQUE NONCLUSTERED ([reference])
);

-- CreateTable
CREATE TABLE [dbo].[contract_signatures] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [contract_id] UNIQUEIDENTIFIER NOT NULL,
    [signer_user_id] UNIQUEIDENTIFIER NOT NULL,
    [signer_name] NVARCHAR(200) NOT NULL,
    [signer_email] NVARCHAR(320) NOT NULL,
    [consent_text] NVARCHAR(1000) NOT NULL,
    [signature_path] NVARCHAR(500) NOT NULL,
    [ip_hash] NVARCHAR(128),
    [user_agent] NVARCHAR(500),
    [signed_at] DATETIME2 NOT NULL CONSTRAINT [contract_signatures_signed_at_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [contract_signatures_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [contract_signatures_contract_id_signer_user_id_key] UNIQUE NONCLUSTERED ([contract_id],[signer_user_id])
);

-- CreateTable
CREATE TABLE [dbo].[recurrence_rules] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [contract_id] UNIQUEIDENTIFIER NOT NULL,
    [frequency] NVARCHAR(30) NOT NULL,
    [interval] INT NOT NULL CONSTRAINT [recurrence_rules_interval_df] DEFAULT 1,
    [next_run_at] DATETIME2 NOT NULL,
    [ends_at] DATETIME2,
    [is_active] BIT NOT NULL CONSTRAINT [recurrence_rules_is_active_df] DEFAULT 1,
    [created_at] DATETIME2 NOT NULL CONSTRAINT [recurrence_rules_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [recurrence_rules_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[invoices] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [invoice_number] NVARCHAR(50) NOT NULL,
    [client_id] UNIQUEIDENTIFIER NOT NULL,
    [job_id] UNIQUEIDENTIFIER,
    [issued_at] DATETIME2 NOT NULL,
    [due_at] DATETIME2 NOT NULL,
    [subtotal] DECIMAL(12,2) NOT NULL,
    [tax] DECIMAL(12,2) NOT NULL CONSTRAINT [invoices_tax_df] DEFAULT 0,
    [total] DECIMAL(12,2) NOT NULL,
    [currency] NVARCHAR(3) NOT NULL CONSTRAINT [invoices_currency_df] DEFAULT 'USD',
    [status] NVARCHAR(30) NOT NULL CONSTRAINT [invoices_status_df] DEFAULT 'Issued',
    [created_at] DATETIME2 NOT NULL CONSTRAINT [invoices_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    [updated_at] DATETIME2 NOT NULL,
    CONSTRAINT [invoices_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [invoices_invoice_number_key] UNIQUE NONCLUSTERED ([invoice_number])
);

-- CreateTable
CREATE TABLE [dbo].[invoice_items] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [invoice_id] UNIQUEIDENTIFIER NOT NULL,
    [description] NVARCHAR(300) NOT NULL,
    [quantity] DECIMAL(12,2) NOT NULL,
    [unit_price] DECIMAL(12,2) NOT NULL,
    [amount] DECIMAL(12,2) NOT NULL,
    [sort_order] INT NOT NULL CONSTRAINT [invoice_items_sort_order_df] DEFAULT 0,
    CONSTRAINT [invoice_items_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[payments] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [idempotency_key] NVARCHAR(100) NOT NULL,
    [client_id] UNIQUEIDENTIFIER NOT NULL,
    [amount] DECIMAL(12,2) NOT NULL,
    [currency] NVARCHAR(3) NOT NULL CONSTRAINT [payments_currency_df] DEFAULT 'USD',
    [paid_at] DATETIME2 NOT NULL,
    [method] NVARCHAR(50) NOT NULL,
    [reference] NVARCHAR(120),
    [status] NVARCHAR(30) NOT NULL CONSTRAINT [payments_status_df] DEFAULT 'Recorded',
    [reversal_of_id] UNIQUEIDENTIFIER,
    [recorded_by] UNIQUEIDENTIFIER NOT NULL,
    [created_at] DATETIME2 NOT NULL CONSTRAINT [payments_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [payments_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [payments_idempotency_key_key] UNIQUE NONCLUSTERED ([idempotency_key])
);

-- CreateTable
CREATE TABLE [dbo].[payment_allocations] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [payment_id] UNIQUEIDENTIFIER NOT NULL,
    [invoice_id] UNIQUEIDENTIFIER NOT NULL,
    [amount] DECIMAL(12,2) NOT NULL,
    CONSTRAINT [payment_allocations_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [payment_allocations_payment_id_invoice_id_key] UNIQUE NONCLUSTERED ([payment_id],[invoice_id])
);

-- CreateTable
CREATE TABLE [dbo].[credit_adjustments] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [client_id] UNIQUEIDENTIFIER NOT NULL,
    [invoice_id] UNIQUEIDENTIFIER,
    [amount] DECIMAL(12,2) NOT NULL,
    [reason] NVARCHAR(500) NOT NULL,
    [recorded_by] UNIQUEIDENTIFIER NOT NULL,
    [created_at] DATETIME2 NOT NULL CONSTRAINT [credit_adjustments_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [credit_adjustments_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[leads] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [quote_id] UNIQUEIDENTIFIER,
    [client_id] UNIQUEIDENTIFIER,
    [name] NVARCHAR(200) NOT NULL,
    [email] NVARCHAR(320) NOT NULL,
    [phone] NVARCHAR(40),
    [stage] NVARCHAR(30) NOT NULL CONSTRAINT [leads_stage_df] DEFAULT 'New Quote',
    [assigned_to] UNIQUEIDENTIFIER,
    [next_follow_up] DATETIME2,
    [created_at] DATETIME2 NOT NULL CONSTRAINT [leads_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    [updated_at] DATETIME2 NOT NULL,
    CONSTRAINT [leads_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[lead_stage_history] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [lead_id] UNIQUEIDENTIFIER NOT NULL,
    [from_stage] NVARCHAR(30),
    [to_stage] NVARCHAR(30) NOT NULL,
    [changed_by] UNIQUEIDENTIFIER NOT NULL,
    [created_at] DATETIME2 NOT NULL CONSTRAINT [lead_stage_history_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [lead_stage_history_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[communication_logs] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [client_id] UNIQUEIDENTIFIER,
    [lead_id] UNIQUEIDENTIFIER,
    [channel] NVARCHAR(30) NOT NULL,
    [direction] NVARCHAR(20) NOT NULL,
    [recipient] NVARCHAR(320) NOT NULL,
    [subject] NVARCHAR(300),
    [body_summary] NVARCHAR(1000),
    [delivery_status] NVARCHAR(30) NOT NULL,
    [provider_id] NVARCHAR(200),
    [created_at] DATETIME2 NOT NULL CONSTRAINT [communication_logs_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [communication_logs_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[staff_applications] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [email] NVARCHAR(320) NOT NULL,
    [name] NVARCHAR(200) NOT NULL,
    [phone] NVARCHAR(40),
    [experience] NVARCHAR(2000),
    [status] NVARCHAR(30) NOT NULL CONSTRAINT [staff_applications_status_df] DEFAULT 'Submitted',
    [submitted_at] DATETIME2 NOT NULL CONSTRAINT [staff_applications_submitted_at_df] DEFAULT CURRENT_TIMESTAMP,
    [reviewed_by] UNIQUEIDENTIFIER,
    [reviewed_at] DATETIME2,
    CONSTRAINT [staff_applications_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[staff_documents] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [application_id] UNIQUEIDENTIFIER,
    [staff_id] UNIQUEIDENTIFIER,
    [document_type] NVARCHAR(50) NOT NULL,
    [storage_path] NVARCHAR(500) NOT NULL,
    [status] NVARCHAR(30) NOT NULL CONSTRAINT [staff_documents_status_df] DEFAULT 'PendingReview',
    [created_at] DATETIME2 NOT NULL CONSTRAINT [staff_documents_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [staff_documents_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[onboarding_tasks] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [code] NVARCHAR(100) NOT NULL,
    [label] NVARCHAR(300) NOT NULL,
    [description] NVARCHAR(1000),
    [sort_order] INT NOT NULL CONSTRAINT [onboarding_tasks_sort_order_df] DEFAULT 0,
    [is_required] BIT NOT NULL CONSTRAINT [onboarding_tasks_is_required_df] DEFAULT 1,
    CONSTRAINT [onboarding_tasks_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [onboarding_tasks_code_key] UNIQUE NONCLUSTERED ([code])
);

-- CreateTable
CREATE TABLE [dbo].[staff_onboarding_progress] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [staff_id] UNIQUEIDENTIFIER NOT NULL,
    [task_id] UNIQUEIDENTIFIER NOT NULL,
    [status] NVARCHAR(30) NOT NULL CONSTRAINT [staff_onboarding_progress_status_df] DEFAULT 'Pending',
    [completed_at] DATETIME2,
    [reviewed_by] UNIQUEIDENTIFIER,
    [notes] NVARCHAR(1000),
    CONSTRAINT [staff_onboarding_progress_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [staff_onboarding_progress_staff_id_task_id_key] UNIQUE NONCLUSTERED ([staff_id],[task_id])
);

-- CreateTable
CREATE TABLE [dbo].[audit_logs] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [actor_user_id] UNIQUEIDENTIFIER,
    [action] NVARCHAR(120) NOT NULL,
    [entity_type] NVARCHAR(80) NOT NULL,
    [entity_id] NVARCHAR(100),
    [changes] NVARCHAR(max),
    [ip_hash] NVARCHAR(128),
    [created_at] DATETIME2 NOT NULL CONSTRAINT [audit_logs_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [audit_logs_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[notification_outbox] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [event_type] NVARCHAR(100) NOT NULL,
    [aggregate_type] NVARCHAR(80) NOT NULL,
    [aggregate_id] NVARCHAR(100) NOT NULL,
    [channel] NVARCHAR(30) NOT NULL,
    [recipient] NVARCHAR(320) NOT NULL,
    [payload] NVARCHAR(max) NOT NULL,
    [status] NVARCHAR(30) NOT NULL CONSTRAINT [notification_outbox_status_df] DEFAULT 'Pending',
    [attempts] INT NOT NULL CONSTRAINT [notification_outbox_attempts_df] DEFAULT 0,
    [next_attempt_at] DATETIME2 NOT NULL CONSTRAINT [notification_outbox_next_attempt_at_df] DEFAULT CURRENT_TIMESTAMP,
    [last_error] NVARCHAR(2000),
    [created_at] DATETIME2 NOT NULL CONSTRAINT [notification_outbox_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    [processed_at] DATETIME2,
    CONSTRAINT [notification_outbox_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateTable
CREATE TABLE [dbo].[realtime_outbox] (
    [id] UNIQUEIDENTIFIER NOT NULL,
    [event_type] NVARCHAR(100) NOT NULL,
    [aggregate_type] NVARCHAR(80) NOT NULL,
    [aggregate_id] NVARCHAR(100) NOT NULL,
    [channel] NVARCHAR(160) NOT NULL,
    [payload] NVARCHAR(max) NOT NULL,
    [status] NVARCHAR(30) NOT NULL CONSTRAINT [realtime_outbox_status_df] DEFAULT 'Pending',
    [attempts] INT NOT NULL CONSTRAINT [realtime_outbox_attempts_df] DEFAULT 0,
    [next_attempt_at] DATETIME2 NOT NULL CONSTRAINT [realtime_outbox_next_attempt_at_df] DEFAULT CURRENT_TIMESTAMP,
    [last_error] NVARCHAR(2000),
    [created_at] DATETIME2 NOT NULL CONSTRAINT [realtime_outbox_created_at_df] DEFAULT CURRENT_TIMESTAMP,
    [processed_at] DATETIME2,
    CONSTRAINT [realtime_outbox_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateIndex
CREATE NONCLUSTERED INDEX [users_email_idx] ON [dbo].[users]([email]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [role_assignments_role_idx] ON [dbo].[role_assignments]([role]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [staff_profiles_approval_status_idx] ON [dbo].[staff_profiles]([approval_status]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [services_is_active_sort_order_idx] ON [dbo].[services]([is_active], [sort_order]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [service_areas_postal_code_status_idx] ON [dbo].[service_areas]([postal_code], [status]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [testimonials_is_published_approved_at_idx] ON [dbo].[testimonials]([is_published], [approved_at]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [faqs_is_active_sort_order_idx] ON [dbo].[faqs]([is_active], [sort_order]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [contact_submissions_status_created_at_idx] ON [dbo].[contact_submissions]([status], [created_at]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [pricing_rules_is_active_rule_type_service_type_idx] ON [dbo].[pricing_rules]([is_active], [rule_type], [service_type]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [quotes_contact_email_created_at_idx] ON [dbo].[quotes]([contact_email], [created_at]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [quotes_client_id_status_idx] ON [dbo].[quotes]([client_id], [status]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [quote_items_quote_id_sort_order_idx] ON [dbo].[quote_items]([quote_id], [sort_order]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [clients_user_id_idx] ON [dbo].[clients]([user_id]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [clients_email_idx] ON [dbo].[clients]([email]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [properties_client_id_idx] ON [dbo].[properties]([client_id]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [properties_postal_code_idx] ON [dbo].[properties]([postal_code]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [staff_availability_starts_at_ends_at_is_available_idx] ON [dbo].[staff_availability]([starts_at], [ends_at], [is_available]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [staff_availability_staff_id_starts_at_idx] ON [dbo].[staff_availability]([staff_id], [starts_at]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [bookings_scheduled_start_scheduled_end_status_idx] ON [dbo].[bookings]([scheduled_start], [scheduled_end], [status]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [bookings_client_id_scheduled_start_idx] ON [dbo].[bookings]([client_id], [scheduled_start]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [jobs_scheduled_start_status_idx] ON [dbo].[jobs]([scheduled_start], [status]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [jobs_client_id_scheduled_start_idx] ON [dbo].[jobs]([client_id], [scheduled_start]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [jobs_recurrence_key_idx] ON [dbo].[jobs]([recurrence_key]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [job_assignments_staff_id_assigned_at_idx] ON [dbo].[job_assignments]([staff_id], [assigned_at]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [job_status_history_job_id_created_at_idx] ON [dbo].[job_status_history]([job_id], [created_at]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [schedule_change_requests_status_created_at_idx] ON [dbo].[schedule_change_requests]([status], [created_at]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [schedule_change_requests_client_id_created_at_idx] ON [dbo].[schedule_change_requests]([client_id], [created_at]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [job_checklists_job_id_idx] ON [dbo].[job_checklists]([job_id]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [job_checklist_items_checklist_id_sort_order_idx] ON [dbo].[job_checklist_items]([checklist_id], [sort_order]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [time_entries_job_id_staff_id_occurred_at_idx] ON [dbo].[time_entries]([job_id], [staff_id], [occurred_at]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [job_media_job_id_created_at_idx] ON [dbo].[job_media]([job_id], [created_at]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [contracts_client_id_status_idx] ON [dbo].[contracts]([client_id], [status]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [recurrence_rules_is_active_next_run_at_idx] ON [dbo].[recurrence_rules]([is_active], [next_run_at]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [invoices_client_id_issued_at_idx] ON [dbo].[invoices]([client_id], [issued_at]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [invoices_status_due_at_idx] ON [dbo].[invoices]([status], [due_at]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [invoice_items_invoice_id_sort_order_idx] ON [dbo].[invoice_items]([invoice_id], [sort_order]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [payments_client_id_paid_at_idx] ON [dbo].[payments]([client_id], [paid_at]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [payment_allocations_invoice_id_idx] ON [dbo].[payment_allocations]([invoice_id]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [credit_adjustments_client_id_created_at_idx] ON [dbo].[credit_adjustments]([client_id], [created_at]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [leads_stage_next_follow_up_idx] ON [dbo].[leads]([stage], [next_follow_up]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [leads_email_idx] ON [dbo].[leads]([email]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [lead_stage_history_lead_id_created_at_idx] ON [dbo].[lead_stage_history]([lead_id], [created_at]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [communication_logs_lead_id_created_at_idx] ON [dbo].[communication_logs]([lead_id], [created_at]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [communication_logs_client_id_created_at_idx] ON [dbo].[communication_logs]([client_id], [created_at]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [staff_applications_status_submitted_at_idx] ON [dbo].[staff_applications]([status], [submitted_at]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [staff_documents_staff_id_document_type_idx] ON [dbo].[staff_documents]([staff_id], [document_type]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [staff_onboarding_progress_staff_id_status_idx] ON [dbo].[staff_onboarding_progress]([staff_id], [status]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [audit_logs_entity_type_entity_id_created_at_idx] ON [dbo].[audit_logs]([entity_type], [entity_id], [created_at]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [audit_logs_actor_user_id_created_at_idx] ON [dbo].[audit_logs]([actor_user_id], [created_at]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [notification_outbox_status_next_attempt_at_idx] ON [dbo].[notification_outbox]([status], [next_attempt_at]);

-- CreateIndex
CREATE NONCLUSTERED INDEX [realtime_outbox_status_next_attempt_at_idx] ON [dbo].[realtime_outbox]([status], [next_attempt_at]);

-- AddForeignKey
ALTER TABLE [dbo].[user_profiles] ADD CONSTRAINT [user_profiles_user_id_fkey] FOREIGN KEY ([user_id]) REFERENCES [dbo].[users]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[role_assignments] ADD CONSTRAINT [role_assignments_user_id_fkey] FOREIGN KEY ([user_id]) REFERENCES [dbo].[users]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[role_assignments] ADD CONSTRAINT [role_assignments_granted_by_fkey] FOREIGN KEY ([granted_by]) REFERENCES [dbo].[users]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[staff_profiles] ADD CONSTRAINT [staff_profiles_user_id_fkey] FOREIGN KEY ([user_id]) REFERENCES [dbo].[users]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[quote_items] ADD CONSTRAINT [quote_items_quote_id_fkey] FOREIGN KEY ([quote_id]) REFERENCES [dbo].[quotes]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[clients] ADD CONSTRAINT [clients_user_id_fkey] FOREIGN KEY ([user_id]) REFERENCES [dbo].[users]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[properties] ADD CONSTRAINT [properties_client_id_fkey] FOREIGN KEY ([client_id]) REFERENCES [dbo].[clients]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[staff_availability] ADD CONSTRAINT [staff_availability_staff_id_fkey] FOREIGN KEY ([staff_id]) REFERENCES [dbo].[staff_profiles]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[bookings] ADD CONSTRAINT [bookings_quote_id_fkey] FOREIGN KEY ([quote_id]) REFERENCES [dbo].[quotes]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[bookings] ADD CONSTRAINT [bookings_client_id_fkey] FOREIGN KEY ([client_id]) REFERENCES [dbo].[clients]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[bookings] ADD CONSTRAINT [bookings_property_id_fkey] FOREIGN KEY ([property_id]) REFERENCES [dbo].[properties]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[jobs] ADD CONSTRAINT [jobs_booking_id_fkey] FOREIGN KEY ([booking_id]) REFERENCES [dbo].[bookings]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[jobs] ADD CONSTRAINT [jobs_client_id_fkey] FOREIGN KEY ([client_id]) REFERENCES [dbo].[clients]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[jobs] ADD CONSTRAINT [jobs_property_id_fkey] FOREIGN KEY ([property_id]) REFERENCES [dbo].[properties]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[job_assignments] ADD CONSTRAINT [job_assignments_job_id_fkey] FOREIGN KEY ([job_id]) REFERENCES [dbo].[jobs]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[job_assignments] ADD CONSTRAINT [job_assignments_staff_id_fkey] FOREIGN KEY ([staff_id]) REFERENCES [dbo].[staff_profiles]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[job_status_history] ADD CONSTRAINT [job_status_history_job_id_fkey] FOREIGN KEY ([job_id]) REFERENCES [dbo].[jobs]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[schedule_change_requests] ADD CONSTRAINT [schedule_change_requests_job_id_fkey] FOREIGN KEY ([job_id]) REFERENCES [dbo].[jobs]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[schedule_change_requests] ADD CONSTRAINT [schedule_change_requests_client_id_fkey] FOREIGN KEY ([client_id]) REFERENCES [dbo].[clients]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[job_checklists] ADD CONSTRAINT [job_checklists_job_id_fkey] FOREIGN KEY ([job_id]) REFERENCES [dbo].[jobs]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[job_checklist_items] ADD CONSTRAINT [job_checklist_items_checklist_id_fkey] FOREIGN KEY ([checklist_id]) REFERENCES [dbo].[job_checklists]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[time_entries] ADD CONSTRAINT [time_entries_job_id_fkey] FOREIGN KEY ([job_id]) REFERENCES [dbo].[jobs]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[time_entries] ADD CONSTRAINT [time_entries_staff_id_fkey] FOREIGN KEY ([staff_id]) REFERENCES [dbo].[staff_profiles]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[job_media] ADD CONSTRAINT [job_media_job_id_fkey] FOREIGN KEY ([job_id]) REFERENCES [dbo].[jobs]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[job_media] ADD CONSTRAINT [job_media_staff_id_fkey] FOREIGN KEY ([staff_id]) REFERENCES [dbo].[staff_profiles]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[contracts] ADD CONSTRAINT [contracts_client_id_fkey] FOREIGN KEY ([client_id]) REFERENCES [dbo].[clients]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[contracts] ADD CONSTRAINT [contracts_template_id_fkey] FOREIGN KEY ([template_id]) REFERENCES [dbo].[contract_templates]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[contract_signatures] ADD CONSTRAINT [contract_signatures_contract_id_fkey] FOREIGN KEY ([contract_id]) REFERENCES [dbo].[contracts]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[contract_signatures] ADD CONSTRAINT [contract_signatures_signer_user_id_fkey] FOREIGN KEY ([signer_user_id]) REFERENCES [dbo].[users]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[recurrence_rules] ADD CONSTRAINT [recurrence_rules_contract_id_fkey] FOREIGN KEY ([contract_id]) REFERENCES [dbo].[contracts]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[invoices] ADD CONSTRAINT [invoices_client_id_fkey] FOREIGN KEY ([client_id]) REFERENCES [dbo].[clients]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[invoices] ADD CONSTRAINT [invoices_job_id_fkey] FOREIGN KEY ([job_id]) REFERENCES [dbo].[jobs]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[invoice_items] ADD CONSTRAINT [invoice_items_invoice_id_fkey] FOREIGN KEY ([invoice_id]) REFERENCES [dbo].[invoices]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[payments] ADD CONSTRAINT [payments_client_id_fkey] FOREIGN KEY ([client_id]) REFERENCES [dbo].[clients]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[payments] ADD CONSTRAINT [payments_recorded_by_fkey] FOREIGN KEY ([recorded_by]) REFERENCES [dbo].[users]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[payments] ADD CONSTRAINT [payments_reversal_of_id_fkey] FOREIGN KEY ([reversal_of_id]) REFERENCES [dbo].[payments]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[payment_allocations] ADD CONSTRAINT [payment_allocations_payment_id_fkey] FOREIGN KEY ([payment_id]) REFERENCES [dbo].[payments]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[payment_allocations] ADD CONSTRAINT [payment_allocations_invoice_id_fkey] FOREIGN KEY ([invoice_id]) REFERENCES [dbo].[invoices]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[credit_adjustments] ADD CONSTRAINT [credit_adjustments_client_id_fkey] FOREIGN KEY ([client_id]) REFERENCES [dbo].[clients]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[credit_adjustments] ADD CONSTRAINT [credit_adjustments_invoice_id_fkey] FOREIGN KEY ([invoice_id]) REFERENCES [dbo].[invoices]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[leads] ADD CONSTRAINT [leads_quote_id_fkey] FOREIGN KEY ([quote_id]) REFERENCES [dbo].[quotes]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[leads] ADD CONSTRAINT [leads_client_id_fkey] FOREIGN KEY ([client_id]) REFERENCES [dbo].[clients]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[lead_stage_history] ADD CONSTRAINT [lead_stage_history_lead_id_fkey] FOREIGN KEY ([lead_id]) REFERENCES [dbo].[leads]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[communication_logs] ADD CONSTRAINT [communication_logs_client_id_fkey] FOREIGN KEY ([client_id]) REFERENCES [dbo].[clients]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[communication_logs] ADD CONSTRAINT [communication_logs_lead_id_fkey] FOREIGN KEY ([lead_id]) REFERENCES [dbo].[leads]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[staff_documents] ADD CONSTRAINT [staff_documents_staff_id_fkey] FOREIGN KEY ([staff_id]) REFERENCES [dbo].[staff_profiles]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[staff_documents] ADD CONSTRAINT [staff_documents_application_id_fkey] FOREIGN KEY ([application_id]) REFERENCES [dbo].[staff_applications]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[staff_onboarding_progress] ADD CONSTRAINT [staff_onboarding_progress_staff_id_fkey] FOREIGN KEY ([staff_id]) REFERENCES [dbo].[staff_profiles]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[staff_onboarding_progress] ADD CONSTRAINT [staff_onboarding_progress_task_id_fkey] FOREIGN KEY ([task_id]) REFERENCES [dbo].[onboarding_tasks]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[audit_logs] ADD CONSTRAINT [audit_logs_actor_user_id_fkey] FOREIGN KEY ([actor_user_id]) REFERENCES [dbo].[users]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH
