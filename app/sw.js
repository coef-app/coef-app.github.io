/*
 * Le service worker de Coef sur ordinateur (23/11, retiré le jour même ; remis le 08/12 avec l'allègement du
 * chargement) : Coef installé depuis Chrome ou Edge, avec sa fenêtre, son icône, et qui s'ouvre sans réseau.
 *
 * - Le site vit sous /app/ : ce fichier y est servi, et sa portée s'arrête là (le site public, à la racine, ne passe
 *   jamais par lui). Toutes les adresses partent de cette portée : rien n'est écrit en dur.
 * - Une page vient toujours du réseau d'abord : une nouvelle version du site arrive dès qu'elle est publiée. Sans
 *   réseau, la dernière page gardée la remplace : Coef s'ouvre, avec ce que cet ordinateur a déjà (le site ne sert
 *   qu'une page, la même pour toutes les adresses). Elle n'est gardée qu'une fois son code arrivé (22/12) : le réseau
 *   lâchait entre les deux, et Coef s'ouvrait vide alors que la version d'avant, complète, était encore là.
 * - Les fichiers du site (`_expo/static/`, `assets/`, `icones/`) portent leur empreinte dans leur nom : gardés une
 *   fois, ils ne changent plus, et se servent du cache. Ceux qu'une page ne charge qu'à la demande (le contenu du hub,
 *   l'écran de séance) se gardent la première fois qu'ils passent. Les plus anciens partent au-delà de `PLAFOND`, sauf
 *   ceux que la page ouverte vient de demander : un fichier inchangé depuis dix publications sert toujours.
 * - Rien d'autre ne passe ici : ni la base, ni l'IA, ni aucune autre adresse. Aucune donnée d'un élève n'est gardée.
 *
 * Il ne s'inscrit que sur le site publié, jamais en développement (`src/site/installer.ts`). Pour le retirer un jour :
 * publier à sa place un sw.js qui se désinscrit (`self.registration.unregister()`). Le navigateur relit ce fichier à
 * chaque visite.
 */
const VERSION = 'coef-2';
const PAGE = VERSION + '-page';
const FICHIERS = VERSION + '-fichiers';
const PLAFOND = 900;
const BASE = new URL(self.registration.scope).pathname;

function estUnFichierDuSite(url) {
  const chemin = url.pathname;
  return chemin.startsWith(BASE + '_expo/static/') || chemin.startsWith(BASE + 'assets/') || chemin.startsWith(BASE + 'icones/');
}

/** Les fichiers que la page nomme, gardés tout de suite ; vrai si son code est là en entier (une icône peut manquer). */
async function garderLesFichiersDe(html) {
  const cache = await caches.open(FICHIERS);
  const adresses = new Set();
  for (const m of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
    try {
      const url = new URL(m[1], self.registration.scope);
      if (url.origin === self.location.origin && estUnFichierDuSite(url)) adresses.add(url.pathname + url.search);
    } catch (e) { /* une adresse illisible : on passe */ }
  }
  const arrives = await Promise.all([...adresses].map(async (adresse) => {
    if (await cache.match(adresse)) return true;
    try {
      const reponse = await fetch(adresse);
      if (reponse.ok) await cache.put(adresse, reponse);
      if (reponse.ok) return true;
    } catch (e) { /* hors ligne : la prochaine visite s'en charge */ }
    return !adresse.startsWith(BASE + '_expo/static/');
  }));
  return arrives.every(Boolean);
}

async function garderLaPage(reponse) {
  if (!await garderLesFichiersDe(await reponse.clone().text())) return;
  const cache = await caches.open(PAGE);
  await cache.put(BASE, reponse);
}

/** Ce que les pages ouvertes ont demandé : jamais retiré, même gardé depuis longtemps. */
const demandes = new Set();

async function tailler() {
  const cache = await caches.open(FICHIERS);
  const cles = await cache.keys();
  let enTrop = cles.length - PLAFOND;
  for (const cle of cles) {
    if (enTrop <= 0) return;
    if (demandes.has(new URL(cle.url).pathname)) continue;
    await cache.delete(cle);
    enTrop -= 1;
  }
}

self.addEventListener('install', (evenement) => {
  evenement.waitUntil((async () => {
    try {
      const reponse = await fetch(BASE, { cache: 'no-store' });
      if (reponse.ok) await garderLaPage(reponse);
    } catch (e) { /* hors ligne à l'installation : la prochaine visite s'en charge */ }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (evenement) => {
  evenement.waitUntil((async () => {
    for (const nom of await caches.keys()) if (nom.startsWith('coef-') && !nom.startsWith(VERSION + '-')) await caches.delete(nom);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (evenement) => {
  const requete = evenement.request;
  if (requete.method !== 'GET') return;
  const url = new URL(requete.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(BASE)) return;

  if (requete.mode === 'navigate') {
    evenement.respondWith((async () => {
      try {
        const reponse = await fetch(requete);
        if (reponse.ok && (reponse.headers.get('content-type') || '').includes('text/html')) {
          evenement.waitUntil(garderLaPage(reponse.clone()));
        }
        return reponse;
      } catch (e) {
        const gardee = await caches.match(BASE, { cacheName: PAGE });
        return gardee || Response.error();
      }
    })());
    return;
  }

  if (!estUnFichierDuSite(url)) return;
  demandes.add(url.pathname);
  evenement.respondWith((async () => {
    const cache = await caches.open(FICHIERS);
    const gardee = await cache.match(requete);
    if (gardee) return gardee;
    const reponse = await fetch(requete);
    if (reponse.ok) evenement.waitUntil(cache.put(requete, reponse.clone()).then(tailler));
    return reponse;
  })());
});
