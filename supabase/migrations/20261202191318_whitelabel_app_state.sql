-- AGM model convention: UUID id, created text, updated text, then domain fields.
-- Audit dates use UTC YYYYMMDDHHMMSS, matching AGM's existing text format.
-- Expiration fields are Unix milliseconds for exact timeout comparisons.
create role whitelabel_app nologin nosuperuser nocreatedb nocreaterole noinherit nobypassrls;
grant usage on schema public to whitelabel_app;

create table public.app_session (
  id uuid primary key default gen_random_uuid(),
  created text not null default to_char(now() at time zone 'UTC', 'YYYYMMDDHH24MISS'),
  updated text not null default to_char(now() at time zone 'UTC', 'YYYYMMDDHH24MISS'),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  subject text not null,
  idle_until bigint not null,
  absolute_until bigint not null,
  check (idle_until <= absolute_until)
);
create index app_session_subject_idx on public.app_session(subject);
create index app_session_expiry_idx on public.app_session(idle_until);

create table public.login_recipient (
  id uuid primary key default gen_random_uuid(),
  created text not null default to_char(now() at time zone 'UTC', 'YYYYMMDDHH24MISS'),
  updated text not null default to_char(now() at time zone 'UTC', 'YYYYMMDDHH24MISS'),
  username_hash text not null unique check (username_hash ~ '^[0-9a-f]{64}$'),
  request_count integer not null check (request_count between 1 and 5),
  window_until bigint not null,
  next_request_at bigint not null,
  challenge_id uuid
);
create index login_recipient_expiry_idx on public.login_recipient(window_until);

create table public.login_challenge (
  id uuid primary key default gen_random_uuid(),
  created text not null default to_char(now() at time zone 'UTC', 'YYYYMMDDHH24MISS'),
  updated text not null default to_char(now() at time zone 'UTC', 'YYYYMMDDHH24MISS'),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  recipient_id uuid not null references public.login_recipient(id) on delete cascade,
  code_hash text not null check (code_hash ~ '^[0-9a-f]{64}$'),
  code_salt text not null check (code_salt ~ '^[0-9a-f]{32}$'),
  subject text,
  ibkr_username text,
  expires_at bigint not null,
  attempts integer not null default 0 check (attempts between 0 and 5)
);
create index login_challenge_recipient_idx on public.login_challenge(recipient_id);
create index login_challenge_expiry_idx on public.login_challenge(expires_at);

create table public.order_intent (
  id uuid primary key default gen_random_uuid(),
  created text not null default to_char(now() at time zone 'UTC', 'YYYYMMDDHH24MISS'),
  updated text not null default to_char(now() at time zone 'UTC', 'YYYYMMDDHH24MISS'),
  scope text not null check (scope ~ '^[0-9a-f]{64}$'),
  reference uuid not null unique,
  state text not null,
  payload jsonb not null check (jsonb_typeof(payload) = 'object')
);
create index order_intent_scope_idx on public.order_intent(scope, created desc);

create table public.order_event (
  id uuid primary key default gen_random_uuid(),
  created text not null default to_char(now() at time zone 'UTC', 'YYYYMMDDHH24MISS'),
  updated text not null default to_char(now() at time zone 'UTC', 'YYYYMMDDHH24MISS'),
  intent_id uuid not null references public.order_intent(id),
  state text not null
);
create index order_event_intent_idx on public.order_event(intent_id);

-- Tracks which process owns an IBKR connection across revision overlap.
-- Provider tokens and credentials are never stored here.
create table public.brokerage_lease (
  id uuid primary key default gen_random_uuid(),
  created text not null default to_char(now() at time zone 'UTC', 'YYYYMMDDHH24MISS'),
  updated text not null default to_char(now() at time zone 'UTC', 'YYYYMMDDHH24MISS'),
  scope text not null unique check (scope ~ '^[0-9a-f]{64}$'),
  owner uuid
);

do $$
declare table_name text;
begin
  foreach table_name in array array['app_session','login_recipient','login_challenge','order_intent','order_event','brokerage_lease'] loop
    execute format('alter table public.%I enable row level security', table_name);
    execute format('revoke all on public.%I from public, anon, authenticated', table_name);
    execute format('grant select, insert, update, delete on public.%I to whitelabel_app', table_name);
    execute format('create policy backend_only on public.%I for all to whitelabel_app using (true) with check (true)', table_name);
  end loop;
  if to_regprocedure('public.rls_auto_enable()') is not null then
    revoke execute on function public.rls_auto_enable() from public, anon, authenticated;
  end if;
end $$;
