# Suivi des tâches — Artecomm × Be-Cloud

Espace partagé pour suivre les demandes d'Artecomm sur son CRM : tableau (À faire, En cours · Be-Cloud, À tester · Artecomm, Problème, Validé, Reporté), liste et fil d'activité.

- Site statique publié avec GitHub Pages ; données dans le projet **Supabase partagé entre clients**, schéma `artecomm` (tables `taches` et `entries`, temps réel) et bucket `artecomm-captures`.
- Accès **sans mot de passe** : les personnes d'Artecomm ouvrent le lien et saisissent leur nom et leur e-mail (session anonyme). Be-Cloud se connecte par **lien magique**.
- Tout le monde peut créer une tâche, commenter (commentaire, question, problème, « testé, validé »), joindre une capture et changer le statut. Seuls l'auteur d'une tâche et Be-Cloud peuvent la modifier ou l'archiver ; rien n'est supprimé depuis le site, sauf ses propres commentaires.
- **Le dépôt est public** : aucune donnée client ici. Les tâches sont saisies dans la base (script d'amorçage conservé hors de ce dépôt).

## Fichiers

| Fichier | Rôle |
|---|---|
| `index.html`, `styles.css`, `suivi.css`, `app.js` | Le site |
| `config.js` | Adresse du projet Supabase et clé publique (anon) |
| `supabase/schema.sql` | Tables, règles d'accès, temps réel et stockage des captures |
| `demo-data.js` | Facultatif, local, ignoré par git : tâches d'exemple pour le mode `?demo` |

## Mise en service (une fois)

1. Projet Supabase partagé « clients » (org client).
2. **SQL Editor** : exécuter `supabase/schema.sql`, puis **Integrations > Data API > Exposed schemas** : ajouter `artecomm`.
3. **Authentication > Sign In / Providers** : activer « Allow anonymous sign-ins », garder Email activé.
4. **Authentication > URL Configuration** : ajouter l'adresse du site (avec `**`) aux Redirect URLs.
5. **Authentication > Users > Add user > Send invitation** vers l'adresse Be-Cloud, puis en SQL :
   `insert into artecomm.admins (email) values ('adresse@be-cloud.fr');`
6. Exécuter le script d'amorçage des tâches (hors dépôt).
7. **Project Settings > API** : copier l'URL et la clé `anon` / publishable dans `config.js`, puis pousser.

## Récupérer les données

Bouton **Exporter vers Excel** (fichier CSV : tâches puis historique), ou **Table Editor** dans Supabase.

## Aperçu sans base

Ouvrir le site avec `?demo` (ajouter `&admin` pour voir les contrôles Be-Cloud) : les saisies restent dans l'onglet, rien n'est envoyé.
