/* Suivi des tâches Artecomm — tableau façon gestion de projet, stocké dans Supabase.
   Reprend la mécanique du site de recette Mecatherm (connexion sans mot de passe, journal, temps réel).
   - table taches  : les tâches (créées par Be-Cloud ou par Artecomm) ;
   - table entries : kind "statut" (la tâche change de colonne ; colonne courante = dernier changement,
                     sinon statut_initial) et kind "commentaire" (commentaire, question, problème, validé). */
(() => {
"use strict";
const CFG = window.SUIVI_CONFIG || {};
const $ = id => document.getElementById(id);
const mk = (t, c, x) => { const e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; };
const store = { get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} } };

const COLS = [
  ["afaire", "À faire", "var(--todo)"],
  ["encours", "En cours · Be-Cloud", "var(--warn)"],
  ["atester", "À tester · Artecomm", "var(--accent)"],
  ["probleme", "Problème", "var(--bad)"],
  ["valide", "Validé", "var(--ok)"],
  ["reporte", "Reporté", "var(--v2)"]
];
const COL = Object.fromEntries(COLS.map(c => [c[0], { lbl: c[1], c: c[2] }]));
const TYPE = { commentaire: "Commentaire", question: "Question", probleme: "Problème", valide: "Testé, validé" };
const PRIO = { haute: "Haute", normale: "Normale", basse: "Basse" };
const RESP = { becloud: "Be-Cloud", artecomm: "Artecomm" };

let api, me = null, myName = "", myEmail = "", admin = false;
let taches = [], tById = new Map(), entries = [], eById = new Map();
let view = "board", q = "", fTheme = "", fResp = "", fArch = false, openId = null, jFilter = "", editId = null;

/* ---------- utilitaires ---------- */
const fmt = iso => { try { return new Date(iso).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" }); } catch (e) { return iso; } };
const fmtD = iso => { try { return new Date(iso).toLocaleDateString("fr-FR"); } catch (e) { return iso; } };
const ago = iso => {
  const s = (Date.now() - new Date(iso)) / 1000;
  if (s < 60) return "à l'instant"; if (s < 3600) return "il y a " + Math.floor(s / 60) + " min";
  if (s < 86400) return "il y a " + Math.floor(s / 3600) + " h"; return fmt(iso);
};
const initials = n => (n || "?").split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join("");
const hue = n => { let h = 0; for (const ch of n || "") h = (h * 31 + ch.charCodeAt(0)) % 360; return `hsl(${h} 42% 42%)`; };
function avatar(name, cls) { const a = mk("span", "av" + (cls ? " " + cls : ""), initials(name)); a.style.background = hue(name); a.title = name || ""; return a; }
function tag(cls, txt) { return mk("span", "tag " + cls, txt); }
const code = t => "T-" + String(t.num).padStart(3, "0");
const isBC = e => /@be-cloud\.fr$/i.test(e.user_email || "");
let toastT;
function toast(msg) { const t = $("toast"); t.textContent = msg; t.classList.add("show"); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove("show"), 3200); }
function errMsg(e) {
  const m = (e && (e.message || e.error_description)) || "";
  if (/row-level security|permission|not allowed|403/i.test(m)) return "Enregistrement refusé : votre compte n'a pas ce droit.";
  if (/fetch|network/i.test(m)) return "Connexion impossible. Vérifiez votre réseau et réessayez ; votre texte est conservé.";
  return "Enregistrement impossible (" + (m || "erreur") + "). Votre texte est conservé.";
}

/* ---------- état dérivé ---------- */
function sortT() { taches.sort((a, b) => a.num - b.num); }
function upsertT(row) {
  if (!row) return;
  if (tById.has(row.id)) { const i = taches.findIndex(t => t.id === row.id); if (i >= 0) taches[i] = row; } else taches.push(row);
  tById.set(row.id, row); sortT();
}
function removeT(id) { if (!tById.has(id)) return; tById.delete(id); const i = taches.findIndex(t => t.id === id); if (i >= 0) taches.splice(i, 1); }
function addE(row) {
  if (!row || eById.has(row.id)) return false;
  eById.set(row.id, row); entries.push(row);
  entries.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  return true;
}
function updateE(row) { if (!row) return; if (!eById.has(row.id)) { addE(row); return; } eById.set(row.id, row); const i = entries.findIndex(e => e.id === row.id); if (i >= 0) entries[i] = row; }
function removeE(id) { if (!eById.has(id)) return; eById.delete(id); const i = entries.findIndex(e => e.id === id); if (i >= 0) entries.splice(i, 1); }
const colOf = t => { for (let i = entries.length - 1; i >= 0; i--) { const e = entries[i]; if (e.kind === "statut" && e.tache === t.id) return e.col; } return t.statut_initial || "afaire"; };
const itemsOf = id => entries.filter(e => e.tache === id);
const comments = () => entries.filter(e => e.kind === "commentaire");
const lastAct = t => { const es = itemsOf(t.id); return es[es.length - 1]; };
const canEdit = t => admin || (me && t.user_id === me.id);

/* ---------- accès aux données ---------- */
function supabaseApi() {
  const SCHEMA = CFG.schema || "public", BUCKET = CFG.bucket || "captures";
  const sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseAnonKey, { db: { schema: SCHEMA }, auth: { persistSession: true, autoRefreshToken: true, storageKey: "suivi-" + SCHEMA } });
  const urls = new Map();
  const all = async tbl => {
    const out = []; const step = 1000;
    for (let from = 0; ; from += step) {
      const { data, error } = await sb.from(tbl).select("*").order("created_at", { ascending: true }).range(from, from + step - 1);
      if (error) throw error; out.push(...data); if (data.length < step) break;
    }
    return out;
  };
  return {
    async session() { const { data } = await sb.auth.getSession(); return data.session ? data.session.user : null; },
    async signInAnon() { const { data, error } = await sb.auth.signInAnonymously(); if (error) throw error; return data.user; },
    async sendMagicLink(email) { const { error } = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: location.href.split("#")[0], shouldCreateUser: false } }); if (error) throw error; },
    async signOut() { await sb.auth.signOut(); },
    async setProfile(full_name, email) { const { data, error } = await sb.auth.updateUser({ data: { full_name, email } }); if (error) throw error; return data.user; },
    async isAdmin() { const { data } = await sb.rpc("is_admin"); return data === true; },
    listT() { return all("taches"); },
    listE() { return all("entries"); },
    async insertT(row) { const { data, error } = await sb.from("taches").insert(row).select().single(); if (error) throw error; return data; },
    async updateT(id, patch) { const { data, error } = await sb.from("taches").update(patch).eq("id", id).select().single(); if (error) throw error; return data; },
    async insertE(row) { const { data, error } = await sb.from("entries").insert(row).select().single(); if (error) throw error; return data; },
    async updateE(id, patch) { const { data, error } = await sb.from("entries").update(patch).eq("id", id).select().single(); if (error) throw error; return data; },
    async removeE(id) { const { error } = await sb.from("entries").delete().eq("id", id); if (error) throw error; },
    async upload(file) {
      const safe = file.name.normalize("NFD").replace(/[^\w.-]+/g, "_").slice(-60);
      const path = me.id + "/" + Date.now().toString(36) + "-" + safe;
      const { error } = await sb.storage.from(BUCKET).upload(path, file, { contentType: file.type, upsert: false });
      if (error) throw error; return path;
    },
    async url(path) {
      if (urls.has(path)) return urls.get(path);
      const { data, error } = await sb.storage.from(BUCKET).createSignedUrl(path, 3600);
      if (error) return null; urls.set(path, data.signedUrl); return data.signedUrl;
    },
    subscribe(onT, onE, onState) {
      sb.channel("suivi-" + SCHEMA)
        .on("postgres_changes", { event: "*", schema: SCHEMA, table: "taches" }, p => onT(p.eventType, p.new, p.old))
        .on("postgres_changes", { event: "*", schema: SCHEMA, table: "entries" }, p => onE(p.eventType, p.new, p.old))
        .subscribe(s => onState(s === "SUBSCRIBED"));
    }
  };
}
// Mode démonstration (?demo) : rien n'est envoyé, les saisies restent dans l'onglet.
// Les tâches d'exemple viennent de demo-data.js s'il existe (fichier local, jamais publié).
function demoApi() {
  const KT = "suivi-demo-t", KE = "suivi-demo-e";
  const load = (k, d) => { try { const v = JSON.parse(sessionStorage.getItem(k) || "null"); return v || d; } catch (e) { return d; } };
  const seed = (window.SUIVI_DEMO_TASKS || [
    { titre: "Exemple : ajouter un champ sur le devis", theme: "Devis", origine: "Exemple", statut_initial: "afaire" },
    { titre: "Exemple : corriger un libellé", theme: "Modèle Word", origine: "Exemple", statut_initial: "atester" }
  ]).map((t, i) => ({ id: "demo-t" + (i + 1), num: i + 1, created_at: new Date(Date.now() - (100 - i) * 60000).toISOString(), user_id: "be-cloud", auteur: "Be-Cloud", priorite: "normale", responsable: "becloud", archive: false, description: null, ...t }));
  let T = load(KT, seed), E = load(KE, []);
  const save = () => { try { sessionStorage.setItem(KT, JSON.stringify(T)); sessionStorage.setItem(KE, JSON.stringify(E)); } catch (e) {} };
  const u = { id: "demo-user", email: "", user_metadata: { full_name: store.get("demo-name") || "", email: store.get("demo-mail") || "" } };
  const stamp = r => ({ ...r, id: crypto.randomUUID(), created_at: new Date().toISOString(), user_id: u.id });
  return {
    async session() { return sessionStorage.getItem("demo-in") ? u : null; },
    async signInAnon() { sessionStorage.setItem("demo-in", "1"); return u; },
    async sendMagicLink() { sessionStorage.setItem("demo-in", "1"); },
    async signOut() { sessionStorage.removeItem("demo-in"); },
    async setProfile(n, e) { store.set("demo-name", n); store.set("demo-mail", e); u.user_metadata.full_name = n; u.user_metadata.email = e; return u; },
    async isAdmin() { return /admin/.test(location.search); },
    async listT() { return T.slice(); },
    async listE() { return E.slice(); },
    async insertT(r) { const row = { priorite: "normale", responsable: "becloud", statut_initial: "afaire", archive: false, ...stamp(r), num: Math.max(0, ...T.map(t => t.num)) + 1 }; T.push(row); save(); return row; },
    async updateT(id, p) { const row = T.find(x => x.id === id); if (row) Object.assign(row, p); save(); return row; },
    async insertE(r) { const row = stamp(r); E.push(row); save(); return row; },
    async updateE(id, p) { const row = E.find(x => x.id === id); if (row) Object.assign(row, p); save(); return row; },
    async removeE(id) { const i = E.findIndex(x => x.id === id); if (i >= 0) E.splice(i, 1); save(); },
    async upload(f) { return URL.createObjectURL(f); },
    async url(p) { return p; },
    subscribe(_, __, onState) { onState(true); }
  };
}

async function addEntry(row) {
  const r = await api.insertE({ ...row, auteur: myName, user_email: myEmail || null });
  if (addE(r)) renderAll();
  return r;
}
async function move(t, col) {
  if (colOf(t) === col) return true;
  try { await addEntry({ kind: "statut", tache: t.id, col }); toast(code(t) + " → " + COL[col].lbl); return true; }
  catch (e) { toast(errMsg(e)); return false; }
}

/* ---------- avancement ---------- */
function renderProgress() {
  const act = taches.filter(t => !t.archive);
  const n = Object.fromEntries(COLS.map(c => [c[0], 0]));
  act.forEach(t => n[colOf(t)]++);
  const P = $("progress"); P.replaceChildren();
  const tot = act.length || 1;
  const pct = mk("div", "pct", Math.round(n.valide / tot * 100) + " %"); pct.appendChild(mk("small", null, n.valide + " / " + act.length + " tâches validées"));
  const bar = mk("div", "bar"); bar.setAttribute("role", "img");
  bar.setAttribute("aria-label", COLS.map(c => c[1] + " " + n[c[0]]).join(", "));
  for (const [k, , c] of COLS) { if (!n[k]) continue; const i = mk("i"); i.style.width = (n[k] / tot * 100) + "%"; i.style.background = c; bar.appendChild(i); }
  const lg = mk("div", "legend");
  for (const [k, l, c] of COLS) { const s = mk("span"); const i = mk("i"); i.style.background = c; s.append(i, l + " " + n[k]); lg.appendChild(s); }
  P.append(pct, bar, lg);
}

/* ---------- filtres ---------- */
function visible() {
  const s = q.trim().toLowerCase();
  return taches.filter(t => (fArch || !t.archive)
    && (!fTheme || t.theme === fTheme)
    && (!fResp || t.responsable === fResp)
    && (!s || [code(t), t.titre, t.description, t.theme, t.origine, t.auteur].join(" ").toLowerCase().includes(s)));
}
function fillThemes() {
  const th = [...new Set(taches.map(t => t.theme).filter(Boolean))].sort((a, b) => a.localeCompare(b, "fr"));
  const sel = $("fTheme"), cur = sel.value; sel.replaceChildren(mk("option", null, "Tous les thèmes")); sel.firstChild.value = "";
  th.forEach(x => { const o = mk("option", null, x); o.value = x; sel.appendChild(o); }); sel.value = th.includes(cur) ? cur : "";
  const dl = $("themes"); dl.replaceChildren(); th.forEach(x => { const o = mk("option"); o.value = x; dl.appendChild(o); });
}
function cardFoot(t) {
  const f = mk("div", "foot");
  const cs = itemsOf(t.id).filter(e => e.kind === "commentaire");
  if (cs.length) f.appendChild(mk("span", null, "💬 " + cs.length));
  f.appendChild(tag(t.responsable, RESP[t.responsable] || t.responsable));
  if (t.priorite !== "normale") f.appendChild(tag(t.priorite, PRIO[t.priorite]));
  if (t.archive) f.appendChild(tag("archive", "Archivée"));
  const ppl = [...new Set(itemsOf(t.id).map(e => e.auteur))].slice(-3);
  if (ppl.length) { const avs = mk("span", "avs"); ppl.forEach(p => avs.appendChild(avatar(p, "sm"))); f.appendChild(avs); }
  return f;
}

/* ---------- vue tableau ---------- */
let dragId = null;
function renderBoard() {
  const host = $("board"); host.replaceChildren();
  const list = visible();
  for (const [key, lbl, c] of COLS) {
    const col = mk("section", "col"); col.style.setProperty("--c", c); col.setAttribute("aria-label", lbl);
    const items = list.filter(t => colOf(t) === key);
    const h = mk("div", "col-h"); h.append(mk("span", "dot"), mk("span", null, lbl), mk("span", "n", String(items.length)));
    const cards = mk("div", "cards");
    if (!items.length) cards.appendChild(mk("div", "empty", "Glissez une carte ici"));
    for (const t of items) {
      const b = mk("button", "card" + (t.archive ? " arch" : "")); b.type = "button"; b.draggable = true; b.dataset.id = t.id;
      const r1 = mk("div", "row"); r1.append(mk("span", "code", code(t)), mk("span", "grp", t.theme || ""));
      b.append(r1, mk("div", "ttl", t.titre), cardFoot(t));
      b.addEventListener("click", () => openDrawer(t.id));
      b.addEventListener("dragstart", e => { dragId = t.id; b.classList.add("dragging"); e.dataTransfer.setData("text/plain", t.id); e.dataTransfer.effectAllowed = "move"; });
      b.addEventListener("dragend", () => { b.classList.remove("dragging"); dragId = null; });
      cards.appendChild(b);
    }
    col.append(h, cards);
    col.addEventListener("dragover", e => { if (dragId) { e.preventDefault(); col.classList.add("over"); } });
    col.addEventListener("dragleave", e => { if (!col.contains(e.relatedTarget)) col.classList.remove("over"); });
    col.addEventListener("drop", e => { e.preventDefault(); col.classList.remove("over"); const id = dragId || e.dataTransfer.getData("text/plain"); dragId = null; const t = tById.get(id); if (t) move(t, key); });
    host.appendChild(col);
  }
}

/* ---------- vue liste ---------- */
const listOpen = {};
function renderList() {
  const host = $("list"); host.replaceChildren();
  const list = visible();
  for (const [key, lbl, c] of COLS) {
    const items = list.filter(t => colOf(t) === key);
    const d = mk("details", "lgroup"); d.open = listOpen[key] !== false; d.style.setProperty("--c", c);
    d.addEventListener("toggle", () => { listOpen[key] = d.open; });
    const s = mk("summary"); s.append(mk("span", "dot"), mk("span", null, lbl), mk("span", "n", String(items.length))); d.appendChild(s);
    if (items.length) {
      const tw = mk("div", "ltw"); const tb = mk("table", "ltable");
      tb.innerHTML = "<thead><tr><th>N°</th><th>Tâche</th><th>Thème</th><th>Qui agit</th><th>Priorité</th><th>Origine</th><th>Dernière activité</th></tr></thead>";
      const body = mk("tbody");
      for (const t of items) {
        const tr = mk("tr", "lrow"); tr.tabIndex = 0;
        const la = lastAct(t);
        const td = (x, cls) => { const e = mk("td", cls); if (x instanceof Node) e.appendChild(x); else e.textContent = x; return e; };
        tr.append(td(code(t), "code"), td(t.titre), td(t.theme || "—"), td(tag(t.responsable, RESP[t.responsable])), td(PRIO[t.priorite] || ""), td(t.origine || "—"), td(la ? la.auteur + " · " + ago(la.created_at) : "—"));
        tr.addEventListener("click", () => openDrawer(t.id));
        tr.addEventListener("keydown", e => { if (e.key === "Enter") openDrawer(t.id); });
        body.appendChild(tr);
      }
      tb.appendChild(body); tw.appendChild(tb); d.appendChild(tw);
    }
    host.appendChild(d);
  }
}

/* ---------- commentaire (panneau et activité) ---------- */
function captureEl(path) {
  const a = mk("a"); a.target = "_blank"; a.rel = "noopener"; const im = mk("img"); im.alt = "Capture jointe"; im.loading = "lazy"; a.appendChild(im);
  api.url(path).then(u => { if (u && /^(https:|blob:)/.test(u)) { a.href = u; im.src = u; } else a.replaceWith(mk("span", "muted", "Capture indisponible")); });
  return a;
}
function entryEl(r, withCtx) {
  const box = mk("article", "entry"); box.appendChild(avatar(r.auteur));
  const b = mk("div", "body");
  const hd = mk("div", "hd"); hd.append(mk("b", null, r.auteur || "Anonyme"));
  if (isBC(r)) hd.appendChild(tag("bc", "Be-Cloud"));
  if (r.kind === "statut") hd.appendChild(mk("span", "muted", "a passé la tâche en « " + (COL[r.col] ? COL[r.col].lbl : r.col) + " »"));
  else hd.appendChild(tag(r.type || "commentaire", TYPE[r.type] || "Commentaire"));
  const tm = mk("time", null, ago(r.created_at)); tm.dateTime = r.created_at; tm.title = fmt(r.created_at); hd.appendChild(tm);
  b.appendChild(hd);
  if (withCtx) {
    const t = tById.get(r.tache); const ctx = mk("div", "ctx");
    if (t) { const a = mk("a", null, code(t)); a.href = "#"; a.addEventListener("click", ev => { ev.preventDefault(); openDrawer(t.id); }); ctx.append(a, " · " + t.titre); }
    b.appendChild(ctx);
  }
  if (r.commentaire) b.appendChild(mk("div", "txt", r.commentaire));
  if (r.capture) b.appendChild(captureEl(r.capture));
  if (r.kind === "commentaire" && me && me.id && r.user_id === me.id) {
    const own = mk("div", "own");
    const edit = mk("button", "linkbtn", "✎ Modifier"); edit.type = "button";
    const del = mk("button", "linkbtn danger", "🗑 Supprimer"); del.type = "button";
    del.addEventListener("click", async () => {
      if (!confirm("Supprimer définitivement votre commentaire ? Cette action est irréversible.")) return;
      del.disabled = true;
      try { await api.removeE(r.id); removeE(r.id); renderAll(); toast("Commentaire supprimé"); }
      catch (e) { toast(errMsg(e)); del.disabled = false; }
    });
    edit.addEventListener("click", () => {
      own.hidden = true;
      const f = mk("form", "editret");
      const ta = mk("textarea"); ta.value = r.commentaire || ""; ta.maxLength = 4000;
      const cancel = mk("button", "btn sec sm", "Annuler"); cancel.type = "button"; cancel.addEventListener("click", () => { f.remove(); own.hidden = false; });
      const save = mk("button", "btn sm", "Enregistrer"); save.type = "submit";
      const rowb = mk("div", "editrow"); rowb.append(cancel, save);
      f.append(ta, rowb);
      f.addEventListener("submit", async ev => {
        ev.preventDefault();
        const com = ta.value.trim(); if (!com && r.type !== "valide") { ta.focus(); return; }
        save.disabled = true;
        try { const up = await api.updateE(r.id, { commentaire: com || null }); updateE(up || Object.assign({}, r, { commentaire: com || null })); renderAll(); toast("Commentaire modifié"); }
        catch (e) { toast(errMsg(e)); save.disabled = false; }
      });
      b.appendChild(f); ta.focus();
    });
    own.append(edit, del); b.appendChild(own);
  }
  box.appendChild(b);
  return box;
}

/* ---------- panneau d'une tâche ---------- */
COLS.forEach(([k, l]) => { const o = mk("option", null, l); o.value = k; $("dCol").appendChild(o); });
function openDrawer(id) {
  if (!tById.has(id)) return;
  openId = id; $("dForm").reset(); $("dErr").textContent = ""; $("dCapL").textContent = "📎 Joindre une capture";
  fillDrawer(); $("scrim").hidden = false; $("drawer").hidden = false; $("dScroll").scrollTop = 0;
  const t = tById.get(id); if (location.hash !== "#" + code(t)) history.replaceState(null, "", "#" + code(t));
}
function closeDrawer() {
  openId = null; $("drawer").hidden = true; $("scrim").hidden = true;
  history.replaceState(null, "", "#" + ({ board: "tableau", list: "liste", journal: "activite" })[view]);
}
function fillDrawer() {
  const t = tById.get(openId); if (!t) { closeDrawer(); return; }
  const col = colOf(t);
  $("dCol").value = col; $("drawer").style.setProperty("--c", COL[col].c);
  $("dCode").textContent = code(t) + (t.archive ? " · archivée" : ""); $("dTitle").textContent = t.titre;
  $("dTheme").textContent = t.theme || "—"; $("dOrig").textContent = t.origine || "—";
  $("dPrio").textContent = PRIO[t.priorite] || "—"; $("dResp").textContent = RESP[t.responsable] || "—";
  $("dBy").textContent = (t.auteur || "—") + " · " + fmtD(t.created_at);
  $("dDesc").textContent = t.description || "—";
  $("dEdit").hidden = !canEdit(t); $("dArch").hidden = !canEdit(t);
  $("dArch").textContent = t.archive ? "↺ Désarchiver" : "🗄 Archiver";
  const f = $("dFeed"); f.replaceChildren();
  const items = itemsOf(t.id);
  if (!items.length) f.appendChild(mk("div", "ev", "Pas encore d'activité. Commentez ou changez le statut ci-dessus."));
  for (const e of items) {
    if (e.kind === "statut") {
      const ev = mk("div", "ev"); ev.style.setProperty("--c", COL[e.col] ? COL[e.col].c : "var(--todo)");
      ev.append(mk("i"), (e.auteur || "Quelqu'un") + " a passé la tâche en « " + (COL[e.col] ? COL[e.col].lbl : e.col) + " » · " + ago(e.created_at));
      f.appendChild(ev);
    } else f.appendChild(entryEl(e, false));
  }
}
$("dCol").addEventListener("change", async e => { const t = tById.get(openId); const ok = await move(t, e.target.value); if (!ok) e.target.value = colOf(t); });
$("dClose").addEventListener("click", closeDrawer);
$("scrim").addEventListener("click", closeDrawer);
document.addEventListener("keydown", e => { if (e.key === "Escape" && !$("drawer").hidden && !document.querySelector("dialog[open]") && !tourOn) closeDrawer(); });
$("dCap").addEventListener("change", () => { const f = $("dCap").files[0]; $("dCapL").textContent = f ? "📎 " + f.name : "📎 Joindre une capture"; });
$("dForm").addEventListener("submit", async ev => {
  ev.preventDefault();
  const type = (document.querySelector("#dKind input:checked") || {}).value || "commentaire", com = $("dCom").value.trim();
  if (!com && type !== "valide") { $("dErr").textContent = "Écrivez un commentaire."; return; }
  const btn = $("dOk"); btn.disabled = true; $("dErr").textContent = "";
  const t = tById.get(openId), file = $("dCap").files[0];
  try {
    let capture = null;
    if (file) { try { capture = await api.upload(file); } catch (e) { toast("La capture n'a pas pu être jointe."); } }
    await addEntry({ kind: "commentaire", tache: t.id, type, commentaire: com || null, capture });
    if (type === "probleme" && colOf(t) !== "probleme") await move(t, "probleme");
    else if (type === "valide" && colOf(t) !== "valide") await move(t, "valide");
    else toast("Publié");
    $("dForm").reset(); $("dCapL").textContent = "📎 Joindre une capture";
    $("dScroll").scrollTop = $("dScroll").scrollHeight;
  } catch (e) { $("dErr").textContent = errMsg(e); }
  finally { btn.disabled = false; }
});
$("dArch").addEventListener("click", async () => {
  const t = tById.get(openId); if (!t) return;
  try { const up = await api.updateT(t.id, { archive: !t.archive }); upsertT(up || { ...t, archive: !t.archive }); renderAll(); toast(t.archive ? "Tâche désarchivée" : "Tâche archivée"); }
  catch (e) { toast(errMsg(e)); }
});
$("dEdit").addEventListener("click", () => openTaskDlg(openId));

/* ---------- création / modification d'une tâche ---------- */
function openTaskDlg(id) {
  editId = id || null; const t = id ? tById.get(id) : null;
  $("tForm").reset(); $("tErr").textContent = "";
  $("tTitle").textContent = t ? "Modifier " + code(t) : "Nouvelle tâche";
  $("tTitre").value = t ? t.titre : ""; $("tDesc").value = t ? (t.description || "") : "";
  $("tTheme").value = t ? (t.theme || "") : ""; $("tOrig").value = t ? (t.origine || "") : "";
  $("tPrio").value = t ? t.priorite : "normale"; $("tResp").value = t ? t.responsable : (admin ? "becloud" : "becloud");
  $("tDlg").showModal(); $("tTitre").focus();
}
$("newBtn").addEventListener("click", () => openTaskDlg(null));
$("tCancel").addEventListener("click", () => $("tDlg").close());
$("tForm").addEventListener("submit", async ev => {
  ev.preventDefault();
  const row = { titre: $("tTitre").value.trim(), description: $("tDesc").value.trim() || null, theme: $("tTheme").value.trim() || null,
    origine: $("tOrig").value.trim() || null, priorite: $("tPrio").value, responsable: $("tResp").value };
  if (!row.titre) { $("tErr").textContent = "Donnez un titre à la tâche."; return; }
  const btn = $("tOk"); btn.disabled = true; $("tErr").textContent = "";
  try {
    let saved;
    if (editId) saved = await api.updateT(editId, row);
    else saved = await api.insertT({ ...row, auteur: myName, statut_initial: "afaire" });
    upsertT(saved); fillThemes(); renderAll(); $("tDlg").close();
    toast(editId ? "Tâche modifiée" : code(saved) + " créée");
    if (!editId) openDrawer(saved.id);
  } catch (e) { $("tErr").textContent = errMsg(e); }
  finally { btn.disabled = false; }
});

/* ---------- activité ---------- */
const JF = [["", "Tout"], ["commentaire", "Commentaires"], ["question", "Questions"], ["probleme", "Problèmes"], ["valide", "Validations"], ["statut", "Changements de statut"]];
JF.forEach(([v, l]) => {
  const b = mk("button", null, l); b.type = "button"; b.setAttribute("aria-pressed", String(v === jFilter));
  b.addEventListener("click", () => { jFilter = v; $("jFilters").querySelectorAll("button").forEach(x => x.setAttribute("aria-pressed", String(x === b))); renderJournal(); });
  $("jFilters").appendChild(b);
});
function renderJournal() {
  const act = taches.filter(t => !t.archive);
  const C = comments();
  const n = [[act.filter(t => colOf(t) === "atester").length, "À tester par Artecomm"], [act.filter(t => colOf(t) === "probleme").length, "En problème"],
    [C.filter(c => c.type === "question").length, "Questions posées"], [act.filter(t => colOf(t) === "valide").length, "Validées"], [act.length, "Tâches actives"]];
  const st = $("jStats"); st.replaceChildren();
  n.forEach(([v, l], k) => { const d = mk("div", "stat" + (k === 1 && v ? " hot" : "")); d.append(mk("b", null, String(v)), mk("span", null, l)); st.appendChild(d); });
  let rows = entries.slice().reverse();
  if (jFilter === "statut") rows = rows.filter(r => r.kind === "statut");
  else if (jFilter) rows = rows.filter(r => r.kind === "commentaire" && (r.type || "commentaire") === jFilter);
  const s = q.trim().toLowerCase();
  if (s) rows = rows.filter(r => { const t = tById.get(r.tache); return [t ? code(t) + " " + t.titre : "", r.auteur, r.commentaire].join(" ").toLowerCase().includes(s); });
  if (fTheme || fResp) rows = rows.filter(r => { const t = tById.get(r.tache); return t && (!fTheme || t.theme === fTheme) && (!fResp || t.responsable === fResp); });
  const L = $("jList"); L.replaceChildren();
  if (!rows.length) L.appendChild(mk("p", "muted", entries.length ? "Rien pour ce filtre." : "Pas encore d'activité. Ouvrez une tâche pour commenter ou changer son statut."));
  rows.slice(0, 300).forEach(r => L.appendChild(entryEl(r, true)));
}

/* ---------- export Excel (CSV lisible par Excel : UTF-8, point-virgule) ---------- */
$("xlsBtn").addEventListener("click", () => {
  const qv = v => '"' + String(v == null ? "" : v).replace(/"/g, '""') + '"';
  const head = ["N°", "Tâche", "Description", "Thème", "Statut", "Qui agit", "Priorité", "Origine", "Créée par", "Créée le", "Archivée", "Dernier commentaire", "Dernière activité"];
  const lines = [head.map(qv).join(";")];
  for (const t of taches) {
    const cs = itemsOf(t.id).filter(e => e.kind === "commentaire"), lc = cs[cs.length - 1], la = lastAct(t);
    lines.push([code(t), t.titre, t.description, t.theme, COL[colOf(t)].lbl, RESP[t.responsable], PRIO[t.priorite], t.origine, t.auteur, fmtD(t.created_at), t.archive ? "oui" : "",
      lc ? lc.auteur + " : " + (lc.commentaire || TYPE[lc.type]) : "", la ? la.auteur + " · " + fmt(la.created_at) : ""].map(qv).join(";"));
  }
  lines.push(""); lines.push(["Historique"].map(qv).join(";"));
  lines.push(["Date", "N°", "Tâche", "Auteur", "Action", "Commentaire"].map(qv).join(";"));
  for (const e of entries) {
    const t = tById.get(e.tache);
    lines.push([fmt(e.created_at), t ? code(t) : "", t ? t.titre : "", e.auteur, e.kind === "statut" ? "Statut : " + (COL[e.col] ? COL[e.col].lbl : e.col) : (TYPE[e.type] || "Commentaire"), e.commentaire].map(qv).join(";"));
  }
  const blob = new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
  const a = mk("a"); a.href = URL.createObjectURL(blob); a.download = "suivi-taches-artecomm-" + new Date().toISOString().slice(0, 10) + ".csv";
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
});

/* ---------- navigation ---------- */
const HASH = { tableau: "board", liste: "list", activite: "journal" };
function setView(v) {
  view = v;
  document.querySelectorAll(".tabs a").forEach(a => a.setAttribute("aria-selected", String(a.dataset.v === v)));
  ["board", "list", "journal"].forEach(k => { $("v-" + k).hidden = k !== v; });
  $("legendBox").hidden = v === "journal";
  store.set("suivi-view", v);
  renderView();
}
function renderView() { if (view === "board") renderBoard(); else if (view === "list") renderList(); else renderJournal(); }
function renderAll() { renderProgress(); renderView(); if (openId) fillDrawer(); }
function route() {
  const h = decodeURIComponent(location.hash.slice(1));
  const m = /^T-(\d+)$/.exec(h);
  if (m) { const t = taches.find(x => x.num === +m[1]); if (t) { openDrawer(t.id); return; } }
  if (openId) { openId = null; $("drawer").hidden = true; $("scrim").hidden = true; }
  if (HASH[h]) setView(HASH[h]);
}
document.querySelectorAll(".tabs a").forEach(a => a.addEventListener("click", e => { e.preventDefault(); history.replaceState(null, "", a.getAttribute("href")); if (openId) closeDrawer(); setView(a.dataset.v); }));
window.addEventListener("hashchange", route);
$("q").addEventListener("input", e => { q = e.target.value; renderView(); });
$("fTheme").addEventListener("change", e => { fTheme = e.target.value; renderView(); });
$("fResp").addEventListener("change", e => { fResp = e.target.value; renderView(); });
$("fArch").addEventListener("change", e => { fArch = e.target.checked; renderView(); });
{ const lb = $("legendBox"); lb.open = store.get("suivi-legend") !== "0"; lb.addEventListener("toggle", () => store.set("suivi-legend", lb.open ? "1" : "0")); }

/* ---------- compte ---------- */
$("meBtn").addEventListener("click", () => { const m = $("meMenu"); m.hidden = !m.hidden; $("meBtn").setAttribute("aria-expanded", String(!m.hidden)); });
document.addEventListener("click", e => { if (!$("meMenu").hidden && !e.target.closest(".me")) { $("meMenu").hidden = true; $("meBtn").setAttribute("aria-expanded", "false"); } });
$("mOut").addEventListener("click", async () => { await api.signOut(); location.hash = ""; location.reload(); });

/* ---------- tutoriel interactif ---------- */
const firstCard = () => { const c = document.querySelector('#board .col[aria-label^="À tester"] .card') || document.querySelector("#board .card"); return c ? c.dataset.id : (taches[0] && taches[0].id); };
const TOUR = [
  { t: "Bienvenue", x: "Voici l'espace de suivi partagé entre Artecomm et Be-Cloud. Je vous montre l'essentiel en quelques étapes : l'élément à utiliser est surligné, c'est vous qui cliquez pour avancer.", view: "board" },
  { t: "Les colonnes", x: "Chaque tâche avance de gauche à droite : À faire, En cours chez Be-Cloud, À tester chez vous, puis Validé. « Problème » sert quand un test ne convient pas.", view: "board", sel: "#board" },
  { t: "Ouvrez une tâche", x: "Cliquez sur la carte surlignée pour voir son détail.", view: "board", sel: () => document.querySelector('#board .card[data-id="' + firstCard() + '"]'), act: "click", hint: "Cliquez sur la carte" },
  { t: "Donnez votre avis", x: "Après avoir testé, choisissez « Testé, validé » si tout va bien, ou « Problème » en expliquant ce qui ne va pas : la tâche change de colonne toute seule. Vous pouvez aussi poser une question ou joindre une capture.", enter: () => { if ($("drawer").hidden) openDrawer(firstCard()); }, sel: "#dKind" },
  { t: "Ou changez le statut directement", x: "Ce menu change le statut de la tâche. Vous pouvez aussi glisser les cartes d'une colonne à l'autre dans le tableau.", sel: "#dCol" },
  { t: "Proposez une tâche", x: "On ferme la fiche. Ce bouton vous permet de créer vous-même une tâche, sans attendre Be-Cloud.", enter: () => { if (!$("drawer").hidden) closeDrawer(); }, view: "board", sel: "#newBtn" },
  { t: "Tout exporter", x: "Ce bouton télécharge toutes les tâches et leur historique dans un fichier qui s'ouvre avec Excel. Le bouton « ? » en haut relance ce tuto quand vous voulez. Bonne utilisation !", view: "board", sel: "#xlsBtn" }
];
let tstep = 0, tourOn = false, tourAct = null, tourTimer = null;
const tourEl = st => typeof st.sel === "function" ? st.sel() : (st.sel ? document.querySelector(st.sel) : null);
function tourDetach() { if (tourAct) { try { tourAct.el.removeEventListener(tourAct.ev, tourAct.fn); } catch (e) {} tourAct = null; } }
function tourPos() {
  const st = TOUR[tstep], tip = $("tourTip"), spot = $("tourSpot"), dim = $("tourDim");
  const el = tourEl(st);
  if (!el) { spot.hidden = true; dim.hidden = false; tip.style.left = "50%"; tip.style.top = "50%"; tip.style.transform = "translate(-50%,-50%)"; return; }
  dim.hidden = true; spot.hidden = false; tip.style.transform = "none";
  const r = el.getBoundingClientRect(), pad = 7;
  spot.style.top = Math.max(6, r.top - pad) + "px"; spot.style.left = Math.max(6, r.left - pad) + "px";
  spot.style.width = Math.min(r.width + pad * 2, innerWidth - 12) + "px"; spot.style.height = Math.min(r.height + pad * 2, innerHeight - 12) + "px";
  const tipH = tip.offsetHeight || 190, tipW = tip.offsetWidth || 320, vw = innerWidth, vh = innerHeight;
  let ty = r.bottom + 12 + tipH < vh ? r.bottom + 12 : (r.top - 12 - tipH > 0 ? r.top - 12 - tipH : Math.max(8, (vh - tipH) / 2));
  let tx = Math.min(Math.max(8, r.left), vw - tipW - 8);
  tip.style.top = ty + "px"; tip.style.left = tx + "px";
}
function renderTip() {
  const st = TOUR[tstep];
  $("tourCount").textContent = "Étape " + (tstep + 1) + " / " + TOUR.length;
  $("tourTitle").textContent = st.t; $("tourText").textContent = st.x;
  $("tourHint").hidden = !st.hint; if (st.hint) $("tourHint").textContent = "👉 " + st.hint;
  const d = $("tourDots"); d.replaceChildren();
  TOUR.forEach((_, i) => { const dot = mk("i"); if (i === tstep) dot.className = "on"; d.appendChild(dot); });
  $("tourPrev").style.visibility = tstep === 0 ? "hidden" : "visible";
  $("tourNext").textContent = tstep === TOUR.length - 1 ? "Terminer" : (st.act ? "Passer l'étape" : "Suivant");
}
function tourGoto(i) {
  tstep = i; tourDetach();
  const st = TOUR[i];
  if (st.view && view !== st.view) setView(st.view);
  if (st.enter) st.enter();
  renderTip();
  setTimeout(() => {
    if (!tourOn || tstep !== i) return;
    const el = tourEl(st);
    if (el && el.scrollIntoView) { try { el.scrollIntoView({ behavior: "smooth", block: "center", inline: "center" }); } catch (e) { el.scrollIntoView(); } }
    tourPos(); setTimeout(() => { if (tourOn && tstep === i) tourPos(); }, 360);
    if (el && st.act) { const fn = () => setTimeout(() => { if (tourOn && tstep === i) tourNext(); }, 160); el.addEventListener(st.act, fn, { once: true }); tourAct = { el, ev: st.act, fn }; }
  }, 110);
}
function tourNext() { if (tstep < TOUR.length - 1) tourGoto(tstep + 1); else endTour(); }
function tourPrev() { if (tstep > 0) tourGoto(tstep - 1); }
function openTour() {
  tourOn = true; $("tour").hidden = false;
  window.addEventListener("scroll", tourPos, true); window.addEventListener("resize", tourPos);
  tourTimer = setInterval(() => { if (tourOn) tourPos(); }, 350);
  tourGoto(0);
}
function endTour() {
  tourOn = false; tourDetach(); $("tour").hidden = true;
  window.removeEventListener("scroll", tourPos, true); window.removeEventListener("resize", tourPos);
  if (tourTimer) { clearInterval(tourTimer); tourTimer = null; }
  store.set("suivi-tour1", "1");
}
$("tourSkip").addEventListener("click", endTour);
$("tourPrev").addEventListener("click", tourPrev);
$("tourNext").addEventListener("click", tourNext);
document.addEventListener("keydown", e => { if (tourOn && e.key === "Escape") endTour(); });
$("mTour").addEventListener("click", () => { $("meMenu").hidden = true; $("meBtn").setAttribute("aria-expanded", "false"); openTour(); });
$("helpBtn").addEventListener("click", openTour);
function maybeTour() { if (/[?&]notour\b/.test(location.search)) return; if (/[?&]tour\b/.test(location.search) || !store.get("suivi-tour1")) setTimeout(openTour, 500); }

/* ---------- démarrage ---------- */
function showGate(which) { $("gate").hidden = false; $("app").hidden = true; $("clientForm").hidden = which !== "client"; $("adminForm").hidden = which !== "admin"; ($(which === "admin" ? "aEmail" : "cName")).focus(); }
const validMail = e => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e);
$("toAdmin").addEventListener("click", () => { $("aErr").textContent = ""; $("aMsg").hidden = true; showGate("admin"); });
$("toClient").addEventListener("click", () => { $("cErr").textContent = ""; showGate("client"); });
$("clientForm").addEventListener("submit", async e => {
  e.preventDefault();
  const name = $("cName").value.trim(), email = $("cEmail").value.trim();
  if (name.length < 3) { $("cErr").textContent = "Indiquez votre prénom et votre nom."; return; }
  if (!validMail(email)) { $("cErr").textContent = "Indiquez une adresse e-mail valide."; return; }
  $("cBtn").disabled = true; $("cErr").textContent = "";
  try {
    let u = await api.session().catch(() => null);
    if (!u) u = await api.signInAnon();
    u = await api.setProfile(name, email);
    await start(u);
  } catch (err) { $("cErr").textContent = "Connexion impossible pour l'instant. Réessayez."; $("cBtn").disabled = false; }
});
$("adminForm").addEventListener("submit", async e => {
  e.preventDefault();
  const email = $("aEmail").value.trim();
  if (!validMail(email)) { $("aErr").textContent = "Indiquez votre e-mail."; return; }
  $("aBtn").disabled = true; $("aErr").textContent = "";
  try { await api.sendMagicLink(email); $("aMsg").hidden = false; $("aMsg").textContent = "Lien envoyé. Ouvrez l'e-mail reçu pour vous connecter (pensez aux indésirables)."; }
  catch (err) { $("aErr").textContent = "Envoi impossible pour l'instant. Réessayez dans un moment."; }
  finally { $("aBtn").disabled = false; }
});

async function start(user) {
  me = user;
  const md = user.user_metadata || {};
  myName = (md.full_name || "").trim();
  if (!myName && user.email) myName = user.email.split("@")[0];
  myEmail = (md.email || user.email || "").trim();
  if (!myName) { showGate("client"); return; }
  $("gate").hidden = true; $("app").hidden = false;
  $("meAv").textContent = initials(myName); $("meAv").style.background = hue(myName);
  $("meName").textContent = myName; $("meMail").textContent = myEmail;
  admin = await api.isAdmin().catch(() => false);
  $("meRole").textContent = admin ? "Administrateur Be-Cloud" : "Artecomm";
  try { (await api.listT()).forEach(upsertT); (await api.listE()).forEach(addE); }
  catch (e) { toast("Les tâches n'ont pas pu être chargées. Rechargez la page."); }
  fillThemes();
  api.subscribe(
    (type, row, old) => { if (type === "DELETE") removeT(old && old.id); else upsertT(row); fillThemes(); renderAll(); },
    (type, row, old) => { if (type === "DELETE") removeE(old && old.id); else if (type === "UPDATE") updateE(row); else addE(row); renderAll(); },
    on => $("live").classList.toggle("on", on));
  const saved = store.get("suivi-view");
  setView(saved && ["board", "list", "journal"].includes(saved) ? saved : "board");
  renderAll(); route(); maybeTour();
}

(async () => {
  const demo = /[?&]demo\b/.test(location.search);
  if (demo) api = demoApi();
  else if (CFG.supabaseUrl && CFG.supabaseAnonKey && window.supabase) api = supabaseApi();
  else { showGate("client"); $("cErr").textContent = "Le site est en cours de mise en service : l'accès sera ouvert très prochainement."; $("cBtn").disabled = true; return; }
  const u = await api.session().catch(() => null);
  if (u && ((u.user_metadata && u.user_metadata.full_name) || u.email)) start(u); else showGate("client");
})();
})();
