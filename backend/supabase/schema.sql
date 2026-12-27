-- =============================================================================
-- Supabase Schema for Expo Card & Panaflex OCR Extractor (Phase 8 / Handoff)
-- Matches live production database configuration exactly.
-- Reference: DATABASE.md, API.md, and SECURITY.md
-- =============================================================================

-- 1. Ensure UUID extension is available
create extension if not exists "uuid-ossp";

-- 2. Create the records table
create table if not exists public.records (
    id uuid primary key default gen_random_uuid(),
    company_name text,
    email text,
    phone text,
    website text,
    source_type text check (source_type in ('card', 'paper', 'panaflex')),
    raw_image_url text,
    confidence jsonb default '{}'::jsonb,
    reviewed boolean not null default false,
    created_at timestamptz not null default now()
);

-- Index for sorting and review filtering
create index if not exists idx_records_created_at on public.records (created_at desc);
create index if not exists idx_records_reviewed on public.records (reviewed);

-- 3. Enable Row Level Security (RLS)
-- By enabling RLS without policies, public/anon access is completely blocked.
-- Backend calls using SUPABASE_SERVICE_KEY (service_role) bypass RLS automatically.
alter table public.records enable row level security;

-- =============================================================================
-- Storage Bucket Setup (Private Bucket)
-- =============================================================================
-- Create the private bucket 'expo-images' if it doesn't already exist.
-- Max file size: 10MB (10485760 bytes).
-- Allowed types: JPEG, PNG, PJPEG.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('expo-images', 'expo-images', false, 10485760, array['image/jpeg', 'image/png', 'image/pjpeg'])
on conflict (id) do nothing;
