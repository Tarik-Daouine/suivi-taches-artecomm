-- Suivi des tâches Artecomm : base Supabase
-- Le projet Supabase est PARTAGÉ entre plusieurs clients : chaque client a son propre schéma
-- Postgres (ici « artecomm ») et son propre espace de stockage. Ce script ne touche à rien
-- en dehors du schéma artecomm, du bucket « artecomm-captures » et de ses règles de stockage.
-- À exécuter une fois dans Supabase > SQL Editor, puis :
--   - Project Settings > Data API > Exposed schemas : ajouter « artecomm » ;
--   - Authentication > URL Configuration > Redirect URLs : ajouter l'adresse du site.
-- Accès : lien + nom/e-mail, sans mot de passe (session ANONYME : « Allow anonymous sign-ins »
-- activé). Be-Cloud se connecte par lien magique (e-mail).
-- Les tâches sont stockées ICI, pas dans le dépôt (public).

create schema if not exists artecomm;
grant usage on schema artecomm to authenticated;

-- 1. Administrateurs Be-Cloud
create table if not exists artecomm.admins (email text primary key);
alter table artecomm.admins enable row level security;
revoke all on artecomm.admins from anon, authenticated;

create or replace function artecomm.is_admin() returns boolean
language sql stable security definer set search_path = artecomm as $$
  select exists (select 1 from artecomm.admins where lower(email) = lower(auth.jwt() ->> 'email'))
$$;
revoke execute on function artecomm.is_admin() from public, anon;
grant execute on function artecomm.is_admin() to authenticated;

-- 2. Tâches
create sequence if not exists artecomm.tache_num;
create table if not exists artecomm.taches (
  id             uuid primary key default gen_random_uuid(),
  num            integer not null unique default nextval('artecomm.tache_num'),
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
grant usage, select on sequence artecomm.tache_num to authenticated;

alter table artecomm.taches enable row level security;
revoke all on artecomm.taches from anon;
grant select, insert, update, delete on artecomm.taches to authenticated;
revoke truncate on artecomm.taches from authenticated;

drop policy if exists "lecture" on artecomm.taches;
create policy "lecture" on artecomm.taches for select to authenticated using (true);

-- Tout le monde peut proposer une tâche.
drop policy if exists "ajout" on artecomm.taches;
create policy "ajout" on artecomm.taches for insert to authenticated
  with check (user_id = auth.uid());

-- L'auteur de la tâche ou Be-Cloud peuvent en corriger le contenu.
drop policy if exists "modif" on artecomm.taches;
create policy "modif" on artecomm.taches for update to authenticated
  using (user_id = auth.uid() or artecomm.is_admin())
  with check (user_id = auth.uid() or artecomm.is_admin());

-- Seul Be-Cloud peut supprimer une tâche (le site propose plutôt d'archiver).
drop policy if exists "suppr" on artecomm.taches;
create policy "suppr" on artecomm.taches for delete to authenticated using (artecomm.is_admin());

-- 3. Journal : changements de statut et commentaires
create table if not exists artecomm.entries (
  id          uuid primary key default gen_random_uuid(),
  created_at  timestamptz not null default now(),
  user_id     uuid not null default auth.uid() references auth.users (id),
  user_email  text,
  auteur      text not null check (char_length(auteur) between 1 and 80),
  tache       uuid not null references artecomm.taches (id) on delete cascade,
  kind        text not null check (kind in ('statut', 'commentaire')),
  col         text check (col in ('afaire', 'encours', 'atester', 'probleme', 'valide', 'reporte')),
  type        text check (type in ('commentaire', 'probleme', 'question', 'valide')),
  commentaire text check (char_length(commentaire) <= 4000),
  capture     text check (char_length(capture) <= 300)
);
create index if not exists entries_created on artecomm.entries (created_at);
create index if not exists entries_tache on artecomm.entries (tache);

alter table artecomm.entries enable row level security;
revoke all on artecomm.entries from anon;
grant select, insert, update, delete on artecomm.entries to authenticated;
revoke truncate on artecomm.entries from authenticated;

drop policy if exists "lecture" on artecomm.entries;
create policy "lecture" on artecomm.entries for select to authenticated using (true);

drop policy if exists "ajout" on artecomm.entries;
create policy "ajout" on artecomm.entries for insert to authenticated with check (user_id = auth.uid());

-- Chacun modifie ou supprime uniquement ses propres commentaires.
drop policy if exists "modif" on artecomm.entries;
create policy "modif" on artecomm.entries for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "suppr" on artecomm.entries;
create policy "suppr" on artecomm.entries for delete to authenticated using (user_id = auth.uid());

-- Mises à jour en direct
do $$ begin
  alter publication supabase_realtime add table artecomm.taches;
exception when duplicate_object then null; end $$;
do $$ begin
  alter publication supabase_realtime add table artecomm.entries;
exception when duplicate_object then null; end $$;

-- 4. Captures d'écran (stockage privé, propre à Artecomm)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('artecomm-captures', 'artecomm-captures', false, 10485760, array['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
on conflict (id) do nothing;

drop policy if exists "artecomm captures lecture" on storage.objects;
create policy "artecomm captures lecture" on storage.objects for select to authenticated
  using (bucket_id = 'artecomm-captures');

drop policy if exists "artecomm captures ajout" on storage.objects;
create policy "artecomm captures ajout" on storage.objects for insert to authenticated
  with check (bucket_id = 'artecomm-captures' and (storage.foldername(name))[1] = auth.uid()::text);

-- 5. Après exécution : déclarer l'administrateur Be-Cloud
-- insert into artecomm.admins (email) values ('votre.adresse@domaine');
