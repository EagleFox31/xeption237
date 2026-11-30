#!/usr/bin/env node
/**
 * Lance le wrapper Gradle du projet Android (gradlew / gradlew.bat selon l'OS),
 * avec 2 workers maximum, puis arrête le démon pour rendre la mémoire.
 * Usage : node scripts/android-gradle.mjs [tâche…]  (défaut : :app:assembleDebug —
 * l'APK seulement, sans les AAR des plugins qui tirent des dépendances de lint inutiles)
 */
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

const MAX_WORKERS = 2;
const androidDir = resolve(import.meta.dirname, '..', 'android');
const isWindows = process.platform === 'win32';
const wrapper = resolve(androidDir, isWindows ? 'gradlew.bat' : 'gradlew');
const tasks = process.argv.slice(2);

const run = (args) =>
  spawnSync(wrapper, args, { cwd: androidDir, stdio: 'inherit', shell: isWindows }).status ?? 1;

const status = run([...(tasks.length ? tasks : [':app:assembleDebug']), `--max-workers=${MAX_WORKERS}`]);
run(['--stop']);
process.exit(status);
