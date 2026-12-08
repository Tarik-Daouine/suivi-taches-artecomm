// Connexion à la base Supabase partagée « clients » (Project Settings > API).
// La clé « anon / publishable » est publique par conception : la sécurité repose sur les règles RLS (supabase/schema.sql).
// Chaque client a son schéma Postgres et son bucket de captures.
window.SUIVI_CONFIG = {
  supabaseUrl: "https://eflzttlcxlksgxermlkc.supabase.co",
  supabaseAnonKey: "sb_publishable_rQzY0eXv6rnXH-URYp5ZVw_Fx7qeE40",
  schema: "artecomm",
  bucket: "artecomm-captures"
};
