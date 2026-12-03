/**
 * Lock-Pay — provisioning d'UN appareil de test (données 100 % fictives).
 *
 * But : produire un payload d'enrôlement `LOCKPAY-PROV1|{deviceId}|{deviceSecret}|{digits}|{durations}`
 * dont le `deviceSecret` est EXACTEMENT celui que l'Edge Function `generate_unlock_code` utilisera
 * pour cet appareil — afin de tester le parcours de code de déblocage offline (app ↔ backend) sans
 * exposer d'endpoint de provisioning réseau.
 *
 * Pourquoi un script LOCAL et pas une Edge Function : le `device_secret` en clair ne doit jamais
 * transiter par le réseau ni sortir du serveur. Ici il est généré, CHIFFRÉ (AES-256-GCM, clé
 * LOCK_PAY_SECRET_KEY hors base) puis stocké ; le payload en clair est écrit dans un fichier local
 * (dossier de notes de la session), jamais affiché sur stdout.
 *
 * Clé HMAC : le backend signe avec les OCTETS UTF-8 de la CHAÎNE base64url du secret
 * (`encoder.encode(deviceSecret)`), pas les 32 octets décodés. Le payload transporte donc la chaîne
 * base64url telle quelle : l'app doit l'utiliser verbatim comme clé HMAC.
 *
 * Idempotent : un appareil portant le même `customer_ref` (label de test) est supprimé (CASCADE sur
 * installments/unlock_code/payment) puis recréé avec un secret frais. Un re-run régénère donc un
 * payload cohérent (nouveau secret ⇒ anciens codes invalidés, ce qui est voulu pour un appareil de test).
 *
 * Usage :
 *   node scripts/provision-lock-pay-device.mjs --dry-run   # n'écrit rien (ni base ni fichier)
 *   node scripts/provision-lock-pay-device.mjs             # écrit en base + dépose le payload
 *   node scripts/provision-lock-pay-device.mjs --label test-anjl-01 --out <chemin fichier>
 *
 * Pré-requis : .env (DATABASE_URL) + LOCK_PAY_SECRET_KEY dans l'environnement, migration 20261128_001
 * appliquée. Écrit sur la base LIVE (schéma isolé lock_pay) : n'exécuter qu'avec accord explicite.
 */
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import dotenv from 'dotenv';
import { encryptDeviceSecret } from './lib/lockPaySecret.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
dotenv.config({ path: resolve(root, '.env') });

// ── Paramètres (alignés sur les défauts du backend) ─────────────────────────
const DEFAULT_CODE_DIGITS = 8;
const DEFAULT_DURATIONS = [7, 14, 30];
const DEFAULT_LABEL = 'test-anjl-01';
const DEFAULT_OUT = resolve(
  'C:/Users/lawry/AppData/Local/Claude-Data/claude_pzs8sxrjxfjjc/side-session-notes/local_d01dc322-2d01-479f-821e-93d9d1804d42/lockpay-test-provisioning.txt',
);

function argValue(flag) {
  const i = process.argv.indexOf(flag);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}

const DRY_RUN = process.argv.includes('--dry-run');
const LABEL = argValue('--label') ?? DEFAULT_LABEL;
const OUT = argValue('--out') ?? DEFAULT_OUT;

// Appareil de test : IMEI inventé (15 chiffres), client imaginaire. Aucune donnée client réelle.
const FIXTURE = {
  customer_ref: LABEL,
  customer_name: 'Appareil Test Direction',
  model: 'Samsung Galaxy A15 (TEST)',
  imei: '356938035643809',
  total_price_xaf: 135000,
  installments: 3,
};

function buildPayload(deviceId, deviceSecret) {
  // Format attendu par l'app : LOCKPAY-PROV1|{deviceId}|{deviceSecret}|{digits}|{durationsCsv}
  return `LOCKPAY-PROV1|${deviceId}|${deviceSecret}|${DEFAULT_CODE_DIGITS}|${DEFAULT_DURATIONS.join(',')}`;
}

function buildInstallments(deviceId, total, n, soldAt) {
  const part = Math.round((total / n) / 500) * 500;
  const rows = [];
  for (let i = 0; i < n; i++) {
    const due = new Date(soldAt);
    due.setUTCDate(due.getUTCDate() + 30 * (i + 1));
    const amount = i === n - 1 ? total - part * (n - 1) : part;
    rows.push({ device_id: deviceId, due_date: due.toISOString().slice(0, 10), amount_due_xaf: amount });
  }
  return rows;
}

async function main() {
  const secretKey = process.env.LOCK_PAY_SECRET_KEY;
  if (!secretKey) throw new Error('LOCK_PAY_SECRET_KEY absente (clé de chiffrement du device_secret).');

  const deviceId = randomUUID();
  const deviceSecret = randomBytes(32).toString('base64url'); // chaîne base64url = matériel de clé HMAC
  const encrypted = await encryptDeviceSecret(deviceSecret, secretKey);
  const soldAt = new Date().toISOString();
  const installments = buildInstallments(deviceId, FIXTURE.total_price_xaf, FIXTURE.installments, soldAt);
  const payload = buildPayload(deviceId, deviceSecret);

  if (DRY_RUN) {
    console.log(`[dry-run] appareil « ${LABEL} » : id ${deviceId}, secret chiffré ${encrypted.length} car., ${installments.length} échéances.`);
    console.log(`[dry-run] payload PROV1 (${payload.length} car.) serait écrit dans : ${OUT}`);
    console.log('[dry-run] aucune écriture (ni base ni fichier). Secret en clair jamais affiché.');
    return;
  }

  const { default: pg } = await import('pg');
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL absente (.env) : impossible d’écrire en base.');
  const client = new pg.Client({ connectionString, ssl: { rejectUnauthorized: false } });
  await client.connect();
  try {
    await client.query('BEGIN');
    // Idempotence : purge l'ancien appareil de test homonyme (CASCADE sur enfants), puis recrée.
    await client.query('DELETE FROM lock_pay.device WHERE customer_ref = $1', [LABEL]);
    await client.query(
      `INSERT INTO lock_pay.device (id, customer_ref, customer_name, imei, model, device_secret_encrypted, status, sold_at, total_price_xaf)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [deviceId, FIXTURE.customer_ref, FIXTURE.customer_name, FIXTURE.imei, FIXTURE.model, encrypted, 'active', soldAt, FIXTURE.total_price_xaf],
    );
    for (const it of installments) {
      await client.query(
        `INSERT INTO lock_pay.installment (device_id, due_date, amount_due_xaf) VALUES ($1,$2,$3)`,
        [it.device_id, it.due_date, it.amount_due_xaf],
      );
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    await client.end();
  }

  // Dépôt du payload : fichier local uniquement. Permissions laissées au système de fichiers.
  const header = [
    `# Lock-Pay — provisioning de test (NE PAS PARTAGER : contient le device_secret en clair)`,
    `# label=${LABEL} deviceId=${deviceId} digits=${DEFAULT_CODE_DIGITS} durations=${DEFAULT_DURATIONS.join(',')}`,
    `# généré le ${soldAt}`,
    '',
  ].join('\n');
  writeFileSync(OUT, header + payload + '\n', { encoding: 'utf8' });

  // stdout : jamais le secret ni le payload. Seulement de quoi retrouver l'appareil.
  console.log(`Provisioning OK — appareil « ${LABEL} » (deviceId ${deviceId}), ${installments.length} échéances.`);
  console.log(`Payload PROV1 déposé dans : ${OUT}`);
}

main().catch((e) => {
  console.error('Provisioning Lock-Pay échoué :', e.message);
  process.exit(1);
});
