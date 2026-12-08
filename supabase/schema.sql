-- Suivi des tâches Artecomm : base Supabase
-- À exécuter une fois dans Supabase > SQL Editor.
-- Accès : lien + nom/e-mail, sans mot de passe. Les personnes d'Artecomm ouvrent une session
-- ANONYME (Authentication > Sign In / Providers : « Allow anonymous sign-ins » activé ;
-- « Allow new users to sign up » doit rester activé, une session anonyme compte comme une
-- inscription). Be-Cloud se connecte par lien magique (e-mail).
-- Les tâches sont stockées ICI, pas dans le dépôt (public) : seules les personnes connectées
-- au site peuvent les lire.

-- 1. Administrateurs Be-Cloud
create table if not exists public.admins (email text primary key);
alter table public.admins enable row level security;
revoke all on public.admins from anon, authenticated;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.admins where lower(email) = lower(auth.jwt() ->> 'email'))
$$;
grant execute on function public.is_admin() to authenticated;

-- 2. Tâches
create sequence if not exists public.tache_num;
create table if not exists public.taches (
  id             uuid primary key default gen_random_uuid(),
  num            integer not null unique default nextval('public.tache_num'),
  created_at     timestamptz not null default now(),
  user_id        uuid not null default auth.uid() references auth.users (id),
  auteur         text not null check (char_length(auteur) between 1 and 80),
  titre          text not null check (char_length(titre) between 1 and 200),
  description    text check (char_length(description) <= 4000),
  theme          text check (char_length(theme) <= 60),
  origine        text check (char_length(origine) <= 80),
  priorite       text not null default 'normale' check (priorite in ('haute', 'normale', 'basse')),
  responsable    text not null default 'becloud' check (responsable in ('becloud', 'artecomm')),
  statut_initial text not null default 'afaire'
                 check (statut_initial in ('afaire', 'encours', 'atester', 'probleme', 'valide', 'reporte')),
  archive        boolean not null default false
);
grant usage, select on sequence public.tache_num to authenticated;

alter table public.taches enable row level security;
revoke all on public.taches from anon;
revoke truncate on public.taches from authenticated;
grant select, insert, update, delete on public.taches to authenticated;

drop policy if exists "lecture" on public.taches;
create policy "lecture" on public.taches for select to authenticated using (true);

-- Tout le monde peut proposer une tâche.
drop policy if exists "ajout" on public.taches;
create policy "ajout" on public.taches for insert to authenticated
  with check (user_id = auth.uid());

-- L'auteur de la tâche ou Be-Cloud peuvent en corriger le contenu.
drop policy if exists "modif" on public.taches;
create policy "modif" on public.taches for update to authenticated
  using (user_id = auth.uid() or public.is_admin())
  with check (user_id = auth.uid() or public.is_admin());

-- Seul Be-Cloud peut supprimer une tâche (le site propose plutôt d'archiver).
drop policy if exists "suppr" on public.taches;
create policy "suppr" on public.taches for delete to authenticated using (public.is_admin());

-- 3. Journal : changements de statut et commentaires
create table if not exists public.entries (
  id          uuid primary key default gen_random_uuid(),
  created_at  timestamptz not null default now(),
  user_id     uuid not null default auth.uid() references auth.users (id),
  user_email  text,
  auteur      text not null check (char_length(auteur) between 1 and 80),
  tache       uuid not null references public.taches (id) on delete cascade,
  kind        text not null check (kind in ('statut', 'commentaire')),
  col         text check (col in ('afaire', 'encours', 'atester', 'probleme', 'valide', 'reporte')),
  type        text check (type in ('commentaire', 'probleme', 'question', 'valide')),
  commentaire text check (char_length(commentaire) <= 4000),
  capture     text check (char_length(capture) <= 300)
);
create index if not exists entries_created on public.entries (created_at);
create index if not exists entries_tache on public.entries (tache);

alter table public.entries enable row level security;
revoke all on public.entries from anon;
revoke truncate on public.entries from authenticated;
grant select, insert, update, delete on public.entries to authenticated;

drop policy if exists "lecture" on public.entries;
create policy "lecture" on public.entries for select to authenticated using (true);

drop policy if exists "ajout" on public.entries;
create policy "ajout" on public.entries for insert to authenticated with check (user_id = auth.uid());

-- Chacun modifie ou supprime uniquement ses propres commentaires.
drop policy if exists "modif" on public.entries;
create policy "modif" on public.entries for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "suppr" on public.entries;
create policy "suppr" on public.entries for delete to authenticated using (user_id = auth.uid());

-- Mises à jour en direct
do $$ begin
  alter publication supabase_realtime add table public.taches;
exception when duplicate_object then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.entries;
exception when duplicate_object then null; end $$;

-- 4. Captures d'écran (stockage privé)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('captures', 'captures', false, 10485760, array['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
on conflict (id) do nothing;

drop policy if exists "captures lecture" on storage.objects;
create policy "captures lecture" on storage.objects for select to authenticated
  using (bucket_id = 'captures');

drop policy if exists "captures ajout" on storage.objects;
create policy "captures ajout" on storage.objects for insert to authenticated
  with check (bucket_id = 'captures' and (storage.foldername(name))[1] = auth.uid()::text);

-- 5. Après exécution : déclarer l'administrateur Be-Cloud
-- insert into public.admins (email) values ('votre.adresse@domaine');
