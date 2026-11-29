// Génère la voix off de la vidéo d'onboarding avec Gemini TTS (Google AI Studio).
// Usage : $env:GEMINI_API_KEY="..." ; node scripts/tts-gemini.mjs [--force]
// La clé n'est lue que depuis l'environnement, jamais affichée ni écrite.
// Idempotent : un fichier déjà généré pour le même texte est sauté (sauf --force).
import { readFileSync, writeFileSync, existsSync, mkdirSync, unlinkSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MODELS = (process.env.GEMINI_TTS_MODEL || "gemini-2.5-flash-preview-tts,gemini-2.5-pro-preview-tts").split(",");
const SAMPLE_RATE = 24000; // sortie PCM s16le mono de Gemini TTS
const key = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
if (!key) {
  console.error("GEMINI_API_KEY absente de l'environnement. Créez une clé sur https://aistudio.google.com/apikey puis : $env:GEMINI_API_KEY=\"...\"");
  process.exit(1);
}

const { voice, style, lines } = JSON.parse(readFileSync(resolve(root, "narration.json"), "utf8"));
const outDir = resolve(root, "assets/voice");
mkdirSync(outDir, { recursive: true });
const force = process.argv.includes("--force");

const RATE_LIMIT_WAIT_MS = 65_000; // quota gratuit par minute : attendre la fenêtre suivante
const MAX_RATE_LIMIT_RETRIES = 3;

async function synth(text, attempt = 0) {
  try {
    return await synthOnce(text);
  } catch (error) {
    const retryable = /HTTP 429|HTTP 5\d\d|fetch failed/.test(String(error.message));
    if (!retryable || attempt >= MAX_RATE_LIMIT_RETRIES) throw error;
    console.log(`${String(error.message).slice(0, 40)}… nouvel essai dans ${RATE_LIMIT_WAIT_MS / 1000} s`);
    await new Promise((r) => setTimeout(r, RATE_LIMIT_WAIT_MS));
    return synth(text, attempt + 1);
  }
}

async function synthOnce(text) {
  let lastError;
  for (const model of MODELS) {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        contents: [{ parts: [{ text: `${style}\n${text}` }] }],
        generationConfig: {
          responseModalities: ["AUDIO"],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
        },
      }),
    });
    if (!res.ok) { lastError = `${model}: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`; continue; }
    const data = await res.json();
    const b64 = data?.candidates?.[0]?.content?.parts?.find((p) => p.inlineData)?.inlineData?.data;
    if (b64) return Buffer.from(b64, "base64");
    lastError = `${model}: réponse sans audio`;
  }
  throw new Error(lastError);
}

for (const { id, text } of lines) {
  const wav = resolve(outDir, `${id}.wav`);
  const stamp = resolve(outDir, `${id}.sha`);
  const hash = createHash("sha256").update(`${voice}|${style}|${text}`).digest("hex");
  if (!force && existsSync(wav) && existsSync(stamp) && readFileSync(stamp, "utf8") === hash) {
    console.log(`${id} : à jour`);
    continue;
  }
  const pcm = resolve(outDir, `${id}.pcm`);
  writeFileSync(pcm, await synth(text));
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "s16le", "-ar", String(SAMPLE_RATE), "-ac", "1", "-i", pcm, wav]);
  unlinkSync(pcm);
  writeFileSync(stamp, hash);
  const dur = execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", wav]).toString().trim();
  console.log(`${id} : ${Number(dur).toFixed(2)} s`);
}
