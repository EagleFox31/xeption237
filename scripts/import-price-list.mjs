#!/usr/bin/env node
/**
 * Applique une grille de prix WhatsApp (texte) aux fiches produits du site.
 *
 * Sans --apply : rapport seul (lecture), aucune écriture.
 * Avec --apply : met à jour `products.price` des seules lignes « à mettre à jour »
 * (une fiche trouvée sans ambiguïté). Les doublons, fiches multiples et modèles
 * absents ne sont jamais écrits : ils sont listés pour décision humaine.
 *
 * Usage :
 *   node scripts/import-price-list.mjs --file=grille.txt
 *   node scripts/import-price-list.mjs --file=grille.txt --apply
 *
 * Fichier : messages séparés par une ligne `=====MSG=====` (un message = une section).
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import pg from 'pg';
import { resolveDatabaseUrl } from './lib/supabaseDbUrl.mjs';
import { diffPriceList, parsePriceList } from './lib/priceListText.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
dotenv.config({ path: resolve(root, '.env') });

const MESSAGE_SEPARATOR = /^=====MSG=====$/m;
const APPLY = process.argv.includes('--apply');
const fileArg = process.argv.find((a) => a.startsWith('--file='));
if (!fileArg) {
  console.error('Usage: node scripts/import-price-list.mjs --file=<grille.txt> [--apply]');
  process.exit(1);
}

const messages = readFileSync(fileArg.slice('--file='.length), 'utf8').split(MESSAGE_SEPARATOR).filter((m) => m.trim());
const items = parsePriceList(messages);

const client = new pg.Client({ connectionString: await resolveDatabaseUrl(), ssl: { rejectUnauthorized: false } });
await client.connect();
try {
  const { rows: products } = await client.query(`
    select p.id, p.name, p.price, p.condition, split_part(lower(b.name), ' ', 1) as "brandSlug"
    from products p join brands b on b.id = p.brand
    where p.category = 'phones' and split_part(lower(b.name), ' ', 1) in ('apple', 'google', 'samsung')`);
  const report = diffPriceList(items, products);

  const fmt = (n) => Number(n).toLocaleString('fr-FR');
  console.log(`Grille : ${items.length} lignes lues · fiches téléphones comparées : ${products.length}\n`);
  console.log(`À mettre à jour (${report.update.length})`);
  for (const r of report.update) console.log(`  ${r.product.name} : ${fmt(r.oldPrice)} → ${fmt(r.price)}`);
  console.log(`\nDéjà au bon prix (${report.same.length})`);
  console.log(`\nAmbigus, non écrits (${report.ambiguous.length})`);
  for (const r of report.ambiguous) console.log(`  « ${r.line} » : ${r.reason}${r.products.length ? ' → ' + r.products.map((p) => `${p.name} (${fmt(p.price)})`).join(' | ') : ''}`);
  console.log(`\nAbsents du site, non créés (${report.missing.length})`);
  for (const r of report.missing) console.log(`  « ${r.line} »`);

  if (!APPLY) {
    console.log('\nRapport seul : rien n\'a été écrit. Relancer avec --apply pour les mises à jour ci-dessus.');
  } else {
    await client.query('begin');
    let written = 0;
    for (const r of report.update) {
      // Garde « price = ancien prix » : une fiche modifiée entre-temps n'est pas écrasée.
      const res = await client.query('update products set price = $1, updated_at = now() where id = $2 and price = $3', [r.price, r.product.id, r.oldPrice]);
      written += res.rowCount;
    }
    await client.query('commit');
    console.log(`\n${written} / ${report.update.length} prix mis à jour.`);
  }
} catch (error) {
  if (APPLY) await client.query('rollback').catch(() => {});
  console.error('Import de la grille échoué :', error);
  process.exitCode = 1;
} finally {
  await client.end();
}
