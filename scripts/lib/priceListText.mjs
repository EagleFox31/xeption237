/**
 * Lecture d'une grille de prix envoyée en texte WhatsApp (Pixel, iPhone, Samsung)
 * et rapprochement avec les fiches produits du site.
 *
 * Module pur : aucune E/S, testable (tests/price-list-text.test.ts).
 *
 * Une fiche produit = un modèle + un stockage. La clé de rapprochement est donc
 * `marque|modèle compact|stockage Go`, calculée de la même façon pour la grille
 * et pour le nom en base.
 */

/** Sections reconnues : en-tête du message → marque. */
const SECTION_PATTERNS = [
  { brand: 'google', pattern: /google\s+pixel/i },
  { brand: 'apple', pattern: /iphone/i },
  { brand: 'samsung', pattern: /samsung/i },
];

/** Prix exprimé en milliers (« 165k »). */
const THOUSAND = 1000;
/** « 1 To » écrit 1024 dans les grilles. */
const GO_PER_TO = 1024;
/** En dessous, un nombre est une RAM (Go) et pas un stockage. */
const MIN_STORAGE_GO = 32;

/** Retire la mise en forme WhatsApp (lettres mathématiques en gras, emojis, astérisques). */
export function plainText(raw) {
  return String(raw ?? '')
    .normalize('NFKC')
    .replace(/[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu, '')
    .replace(/[*_`~]/g, '');
}

/** Prix « 85.000F », « 830000 », « 165k », « 1000.000 F » → entier XAF (null si illisible). */
export function parsePrice(token) {
  const t = String(token).trim().toLowerCase().replace(/\s+/g, '');
  const k = t.match(/^(\d+(?:[.,]\d+)?)k$/);
  if (k) return Math.round(Number(k[1].replace(',', '.')) * THOUSAND);
  const digits = t.replace(/f(cfa)?$/, '').replace(/[.,]/g, '');
  return /^\d+$/.test(digits) ? Number(digits) : null;
}

/**
 * Forme compacte d'un modèle : minuscules, sans espaces ni marque.
 * « Pixel 9 Pro XL » → « pixel9proxl », « Galaxy Z Flip 4 » → « flip4 », « iPhone 13 Pro Max » → « 13promax ».
 */
export function compactModel(brand, text) {
  let s = String(text).toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\b(apple|google|samsung|galaxy|smartphone|5g|4g|dual\s*sim|2\s*sims?|esim|non\s*scell[ée]e?s?|scell[ée]e?s?|neuf|reconditionn[ée]e?)(?![a-z0-9éè])/g, ' '); // pas \b : « é » n'est pas un caractère de mot en JS
  if (brand === 'apple') s = s.replace(/\biphone\b/g, ' ');
  if (brand === 'samsung') s = s.replace(/\bz\s*(?=(flip|fold))/g, '').replace(/\s*plus\b/g, '+');
  return s.replace(/[^a-z0-9+]/g, '');
}

/** Stockage en Go depuis « (256/12) », « 128G », « 256Gb », « 512 Go », « 1 To ». */
export function parseStorageGo(text) {
  const s = String(text);
  const tb = s.match(/(\d+)\s*(to|tb)\b/i);
  if (tb) return Number(tb[1]) * GO_PER_TO;
  const paren = s.match(/\((\d+)(?:\s*\/\s*\d+)?\)/);
  if (paren && Number(paren[1]) >= MIN_STORAGE_GO) return Number(paren[1]);
  const unit = s.match(/(\d+)\s*(go|gb|g|giga)\b/i);
  if (unit && Number(unit[1]) >= MIN_STORAGE_GO) return Number(unit[1]);
  return null;
}

/**
 * État annoncé par la grille : Samsung « neufs scellés » ; iPhone « non scellés, sauf 17 Pro Max ».
 * Pixel : non écrit, mais les prix de la grille sont ceux des fiches neuves (constaté le 25/11/2026).
 * Valeur par défaut seulement : une marque d'état sur la ligne (voir lineCondition) prime.
 */
export function sectionCondition(brand, model) {
  if (brand === 'apple') return model.startsWith('17promax') ? 'new' : 'refurbished';
  return 'new';
}

/**
 * Marque d'état collée après le stockage : « (256)S » scellé, « (256)D » descellé,
 * « (512)N.actif » / « (512)N.A » non activé, « (512)actif » / « (512)A » activé.
 * Un appareil descellé ou activé correspond à une fiche « refurbished » (non scellé).
 */
const CONDITION_MARKS = [
  { condition: 'new', pattern: /^(s|n\.?\s*a(ctif)?)$/i },
  { condition: 'refurbished', pattern: /^(d|a(ctif)?)$/i },
];

/** Génération écrite comme une année avant le stockage : « Se(2022)(128) ». */
const GENERATION_YEAR = /\(((?:19|20)\d{2})\)(?=\s*\()/g;

/** État porté par la ligne elle-même (null si aucune marque après le stockage). */
export function lineCondition(text) {
  const s = String(text);
  const close = s.lastIndexOf(')');
  if (close < 0) return null;
  const mark = s.slice(close + 1).trim();
  return CONDITION_MARKS.find((m) => m.pattern.test(mark))?.condition ?? null;
}

export const priceKey = (brand, model, storageGo) => `${brand}|${model}|${storageGo ?? '?'}`;

/** Ligne de grille : modèle (+ stockage) puis prix en fin de ligne. */
const LINE = /^(.+?)\s*:?\s*(\d[\d.,]*\s*(?:k|f(?:cfa)?)?)\s*(?:cc0|1sim|2sims?)?\s*$/i;

/**
 * Lit les messages de la grille. Chaque entrée garde sa ligne d'origine pour le rapport.
 * @param {string[]} messages
 */
export function parsePriceList(messages) {
  const items = [];
  for (const raw of messages) {
    let brand = null;
    for (const line of plainText(raw).split('\n')) {
      const header = SECTION_PATTERNS.find((p) => p.pattern.test(line));
      if (!brand && header) brand = header.brand;
      const trimmed = line.trim();
      if (!brand || !trimmed) continue;
      const m = trimmed.match(LINE);
      if (!m || !/[a-z]/i.test(m[1]) && brand !== 'apple') continue;
      const price = parsePrice(m[2]);
      const body = m[1].replace(GENERATION_YEAR, ' $1 ');
      const storageGo = parseStorageGo(body);
      if (!price || !storageGo) continue;
      const label = body.replace(/\(.*$/, '').replace(/\d+\s*(go|gb|g|giga)\b.*$/i, '');
      const model = (brand === 'google' ? 'pixel' : '') + compactModel(brand, label).replace(/^pixel/, '');
      if (!model) continue;
      items.push({ brand, model, storageGo, price, condition: lineCondition(body) ?? sectionCondition(brand, model), key: priceKey(brand, model, storageGo), line: trimmed });
    }
  }
  return items;
}

/**
 * Compare la grille aux fiches en base.
 * @param {ReturnType<typeof parsePriceList>} items
 * @param {{id:string,name:string,price:number,brandSlug:string,condition:string}[]} products
 */
export function diffPriceList(items, products) {
  const byKey = new Map();
  for (const p of products) {
    const brand = p.brandSlug;
    const model = (brand === 'google' ? 'pixel' : '') + compactModel(brand, p.name.replace(/\d+\s*(go|gb|giga|to|tb)\b.*$/i, '')).replace(/^pixel/, '');
    const key = priceKey(brand, model, parseStorageGo(p.name));
    byKey.set(key, [...(byKey.get(key) ?? []), p]);
  }
  // Scellé et descellé d'un même modèle sont deux lignes distinctes, pas un doublon.
  const lineKey = (it) => `${it.key}|${it.condition ?? '?'}`;
  const counts = new Map();
  for (const it of items) counts.set(lineKey(it), (counts.get(lineKey(it)) ?? 0) + 1);

  const report = { update: [], same: [], missing: [], ambiguous: [] };
  for (const it of items) {
    const all = byKey.get(it.key) ?? [];
    // Une fiche « neuve » et une « non scellée » partagent la clé : l'état annoncé tranche.
    const byCondition = it.condition ? all.filter((p) => p.condition === it.condition) : [];
    const found = all.length > 1 && byCondition.length > 0 ? byCondition : all;
    if (counts.get(lineKey(it)) > 1) report.ambiguous.push({ ...it, reason: 'ligne en double dans la grille', products: found });
    else if (found.length === 0) report.missing.push(it);
    else if (found.length > 1) report.ambiguous.push({ ...it, reason: 'plusieurs fiches en base', products: found });
    // Prix d'un neuf scellé ≠ prix d'un non scellé : ne jamais croiser les états.
    else if (it.condition && found[0].condition !== it.condition) report.ambiguous.push({ ...it, reason: `état différent (grille ${it.condition}, fiche ${found[0].condition})`, products: found });
    else if (Number(found[0].price) === it.price) report.same.push({ ...it, product: found[0] });
    else report.update.push({ ...it, product: found[0], oldPrice: Number(found[0].price) });
  }
  return report;
}
