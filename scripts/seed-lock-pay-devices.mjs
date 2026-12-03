/**
 * Seed Lock-Pay — 2-3 appareils de test (données 100 % fictives, aucune donnée client réelle).
 *
 * Génère pour chaque appareil un `device_secret` aléatoire, le CHIFFRE (AES-256-GCM, clé
 * LOCK_PAY_SECRET_KEY hors base) et insère device + échéancier. Le secret en clair n'est ni
 * affiché ni journalisé.
 *
 * Usage :
 *   node scripts/seed-lock-pay-devices.mjs --dry-run   # n'écrit rien, montre ce qui serait inséré
 *   node scripts/seed-lock-pay-devices.mjs             # insère en base (schéma lock_pay requis)
 *
 * Pré-requis : .env (DATABASE_URL) + LOCK_PAY_SECRET_KEY dans l'environnement.
 * ⚠️ N'exécuter en mode écriture qu'APRÈS application de la migration 20261128_001, et avec
 * l'accord explicite (écrit sur la base LIVE de Xeption, schéma isolé lock_pay).
 */
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import { encryptDeviceSecret } from './lib/lockPaySecret.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
dotenv.config({ path: resolve(root, '.env') });

const DRY_RUN = process.argv.includes('--dry-run');

// Appareils fictifs : noms, IMEI (15 chiffres valides Luhn mais inventés) et clients imaginaires.
const FIXTURES = [
  { customer_ref: 'LP-TEST-001', customer_name: 'Client Démo Alpha', model: 'Samsung Galaxy A15', imei: '356938035643809', total_price_xaf: 135000, tranches: 3 },
  { customer_ref: 'LP-TEST-002', customer_name: 'Client Démo Bravo', model: 'Tecno Spark 20', imei: '490154203237518', total_price_xaf: 95000, tranches: 4 },
  { customer_ref: 'LP-TEST-003', customer_name: 'Client Démo Charlie', model: 'Xiaomi Redmi 13C', imei: '359072064512618', total_price_xaf: 110000, tranches: 3 },
];

function buildInstallments(deviceId, total, tranches, soldAt) {
  const part = Math.round((total / tranches) / 500) * 500; // arrondi 500 XAF
  const rows = [];
  for (let i = 0; i < tranches; i++) {
    const due = new Date(soldAt);
    due.setUTCDate(due.getUTCDate() + 30 * (i + 1));
    const amount = i === tranches - 1 ? total - part * (tranches - 1) : part;
    rows.push({ device_id: deviceId, due_date: due.toISOString().slice(0, 10), amount_due_xaf: amount });
  }
  return rows;
}

async function main() {
  const secretKey = process.env.LOCK_PAY_SECRET_KEY;
  if (!secretKey) throw new Error('LOCK_PAY_SECRET_KEY absente de l’environnement (clé de chiffrement du device_secret).');

  const soldAt = new Date().toISOString();
  const devices = [];
  const installments = [];

  for (const fx of FIXTURES) {
    const id = randomUUID();
    // Secret par appareil : 32 octets aléatoires en base64url, chiffré avant stockage.
    const deviceSecret = randomBytes(32).toString('base64url');
    const encrypted = await encryptDeviceSecret(deviceSecret, secretKey);
    devices.push({
      id,
      customer_ref: fx.customer_ref,
      customer_name: fx.customer_name,
      imei: fx.imei,
      model: fx.model,
      device_secret_encrypted: encrypted,
      status: 'active',
      sold_at: soldAt,
      total_price_xaf: fx.total_price_xaf,
    });
    installments.push(...buildInstallments(id, fx.total_price_xaf, fx.tranches, soldAt));
  }

  if (DRY_RUN) {
    console.log(`[dry-run] ${devices.length} appareils, ${installments.length} échéances seraient insérés.`);
    for (const d of devices) {
      console.log(` device ${d.id} — ${d.model} (${d.customer_name}) — secret chiffré ${d.device_secret_encrypted.length} car.`);
    }
    console.log('[dry-run] aucune écriture. Secret en clair jamais affiché.');
    return;
  }

  const { default: pg } = await import('pg');
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL absente (.env) : impossible d’écrire en base.');
  const client = new pg.Client({ connectionString, ssl: { rejectUnauthorized: false } });
  await client.connect();
  try {
    await client.query('BEGIN');
    for (const d of devices) {
      await client.query(
        `INSERT INTO lock_pay.device (id, customer_ref, customer_name, imei, model, device_secret_encrypted, status, sold_at, total_price_xaf)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (id) DO NOTHING`,
        [d.id, d.customer_ref, d.customer_name, d.imei, d.model, d.device_secret_encrypted, d.status, d.sold_at, d.total_price_xaf],
      );
    }
    for (const it of installments) {
      await client.query(
        `INSERT INTO lock_pay.installment (device_id, due_date, amount_due_xaf) VALUES ($1,$2,$3)`,
        [it.device_id, it.due_date, it.amount_due_xaf],
      );
    }
    await client.query('COMMIT');
    console.log(`Seed OK : ${devices.length} appareils, ${installments.length} échéances.`);
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    await client.end();
  }
}

main().catch((e) => {
  console.error('Seed Lock-Pay échoué :', e.message);
  process.exit(1);
});
