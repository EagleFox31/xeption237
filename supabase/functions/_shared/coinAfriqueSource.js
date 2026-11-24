/**
 * Source d'occasion CoinAfrique (petites annonces, Cameroun).
 *
 * Pourquoi : un modèle qui n'est plus vendu neuf localement (constaté le
 * 2026-11-24 sur un Galaxy S20 FE) n'a aucun prix chez les boutiques, et la
 * collecte d'occasion hors ligne ne couvre que Glotelho. Le dossier sortait à
 * 0 / 100 alors que le marché affiche des dizaines d'annonces.
 *
 * La page de recherche est rendue côté serveur (pas de JavaScript requis) et
 * chaque carte porte titre et prix dans des attributs dédiés (`data-ad-title`,
 * `data-ad-price`) : rien à deviner autour d'un prix, contrairement au
 * scraping par fenêtre de texte (cf. `shopifySource.js`).
 *
 * Volume : une seule requête par estimation hors catalogue, résultat mis en
 * cache par `market-price-intel`. Pas d'exploration en masse.
 *
 * JavaScript pur pour être importé par l'Edge Function (Deno) et par les tests.
 *
 * @typedef {Object} CoinAfriqueOffer
 * @property {string} title    Titre de l'annonce
 * @property {number} price    Prix demandé en XAF
 * @property {string} url      Lien absolu vers l'annonce
 * @property {string} category Catégorie déclarée par le site
 */

export const COINAFRIQUE_ORIGIN = 'https://cm.coinafrique.com';
export const COINAFRIQUE_SOURCE = 'cm.coinafrique.com';

/** Seule catégorie retenue : écarte coques, pièces et accessoires vendus « pour S20 FE ». */
export const COINAFRIQUE_PHONE_CATEGORY = 'téléphones';

const DEFAULT_TIMEOUT_MS = 9000;
const CARD_MARKER = 'class="card ad__card';

const BROWSER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  Accept: 'text/html',
  'Accept-Language': 'fr-FR,fr;q=0.9,en;q=0.8',
};

const decodeEntities = (value) =>
  String(value ?? '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();

const attr = (chunk, name) => {
  const match = new RegExp(`${name}="([^"]*)"`).exec(chunk);
  return match ? decodeEntities(match[1]) : '';
};

/**
 * Extrait les annonces d'une page de résultats CoinAfrique.
 * @param {string} html
 * @returns {CoinAfriqueOffer[]}
 */
export const parseCoinAfriqueListing = (html) =>
  String(html ?? '')
    .split(CARD_MARKER)
    .slice(1)
    .map((chunk) => {
      const title = attr(chunk, 'data-ad-title');
      const price = Number(attr(chunk, 'data-ad-price'));
      const href = attr(chunk, 'href');
      if (!title || !Number.isFinite(price) || price <= 0) return null;
      return {
        title,
        price: Math.round(price),
        url: href.startsWith('http') ? href : `${COINAFRIQUE_ORIGIN}${href}`,
        category: attr(chunk, 'data-ad-category'),
      };
    })
    .filter(Boolean);

/** L'annonce est-elle dans la catégorie téléphones ? */
export const isPhoneListing = (offer) =>
  offer.category.toLowerCase().includes(COINAFRIQUE_PHONE_CATEGORY);

/**
 * Recherche libre. Ne lève jamais : vide en cas d'échec réseau ou de page inattendue.
 * @returns {Promise<CoinAfriqueOffer[]>}
 */
export const searchCoinAfrique = async (query, options = {}) => {
  const fetchImpl = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    const url = `${COINAFRIQUE_ORIGIN}/search?keyword=${encodeURIComponent(query)}`;
    const res = await fetchImpl(url, { headers: BROWSER_HEADERS, signal: controller.signal });
    if (!res.ok) return [];
    return parseCoinAfriqueListing(await res.text()).filter(isPhoneListing);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
};
