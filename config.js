// Connexion à la base Supabase du projet (Project Settings > API).
// La clé « anon / publishable » est publique par conception : la sécurité repose sur les règles RLS (supabase/schema.sql).
// Vide tant que le projet Supabase n'est pas créé : le site affiche alors « en cours de mise en service ».
window.SUIVI_CONFIG = {
  supabaseUrl: "",
  supabaseAnonKey: ""
};
