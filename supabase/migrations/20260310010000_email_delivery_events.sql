create table if not exists public.email_deliveries (
  id uuid primary key default gen_random_uuid(),
  project_id uuid references public.projects(id) on delete set null,
  user_id uuid references public.users(id) on delete set null,
  clerk_user_id text,
  email_job_id uuid references public.email_jobs(id) on delete set null,
  delivery_kind text not null default 'lifecycle',
  campaign_key text not null,
  recipient_email text not null,
  subject text,
  provider text not null default 'resend',
  provider_message_id text,
  status text not null check (status in ('sent', 'failed')),
  email_source text not null default 'lifecycle_email',
  email_medium text not null default 'email',
  email_campaign text,
  cohort_source text,
  cohort_medium text,
  cohort_campaign text,
  cohort_paid_source text,
  payload jsonb not null default '{}'::jsonb,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists email_deliveries_provider_message_uidx
  on public.email_deliveries (provider, provider_message_id)
  where provider_message_id is not null;

create index if not exists idx_email_deliveries_project_sent
  on public.email_deliveries (project_id, sent_at desc);

create index if not exists idx_email_deliveries_user_sent
  on public.email_deliveries (user_id, sent_at desc);

create table if not exists public.email_events (
  id uuid primary key default gen_random_uuid(),
  delivery_id uuid not null references public.email_deliveries(id) on delete cascade,
  project_id uuid references public.projects(id) on delete set null,
  user_id uuid references public.users(id) on delete set null,
  clerk_user_id text,
  provider text not null default 'resend',
  provider_message_id text,
  provider_event_id text not null,
  campaign_key text not null,
  event_type text not null check (
    event_type in ('sent', 'delivered', 'opened', 'clicked', 'bounced', 'complained', 'unsubscribed')
  ),
  event_at timestamptz not null default now(),
  email_source text,
  email_medium text,
  email_campaign text,
  cohort_source text,
  cohort_medium text,
  cohort_campaign text,
  cohort_paid_source text,
  link_url text,
  link_host text,
  link_path text,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (provider, provider_event_id)
);

create index if not exists idx_email_events_delivery_event
  on public.email_events (delivery_id, event_type, event_at desc);

create index if not exists idx_email_events_project_event
  on public.email_events (project_id, event_type, event_at desc);

alter table public.email_deliveries enable row level security;
alter table public.email_events enable row level security;

drop policy if exists email_deliveries_select_own on public.email_deliveries;
create policy email_deliveries_select_own on public.email_deliveries
  for select using (
    (
      project_id is not null and exists (
        select 1
        from public.projects p
        where p.id = project_id and p.owner_clerk_id = auth.jwt() ->> 'sub'
      )
    )
    or (
      user_id is not null and user_id = (
        select u.id from public.users u where u.clerk_id = auth.jwt() ->> 'sub' limit 1
      )
    )
  );

drop policy if exists email_events_select_own on public.email_events;
create policy email_events_select_own on public.email_events
  for select using (
    (
      project_id is not null and exists (
        select 1
        from public.projects p
        where p.id = project_id and p.owner_clerk_id = auth.jwt() ->> 'sub'
      )
    )
    or (
      user_id is not null and user_id = (
        select u.id from public.users u where u.clerk_id = auth.jwt() ->> 'sub' limit 1
      )
    )
  );
