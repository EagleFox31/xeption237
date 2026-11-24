/**
 * Reconnaissance d'un fichier image indépendante du navigateur.
 *
 * `File.type` n'est pas fiable sur mobile : certains sélecteurs Android (Google Drive, gestionnaires
 * de fichiers) le laissent vide ou mettent `application/octet-stream`. On se rabat alors sur l'extension du nom de fichier.
 */

const IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'heic', 'heif', 'avif']);
const HEIC_MIME_TYPES = new Set(['image/heic', 'image/heif', 'image/heic-sequence', 'image/heif-sequence']);
const HEIC_EXTENSIONS = new Set(['heic', 'heif']);
// Types « inconnus » renvoyés par certains navigateurs : on décide alors sur l'extension.
const UNKNOWN_MIME_TYPES = new Set(['', 'application/octet-stream']);

type FileLike = Pick<File, 'name' | 'type'>;

const extensionOf = (name: string): string => {
  const dot = name.lastIndexOf('.');
  return dot < 0 ? '' : name.slice(dot + 1).trim().toLowerCase();
};

/** Vrai si le fichier est une image d'après son type, ou, type absent, d'après son extension. */
export function isImageFile(file: FileLike): boolean {
  const type = (file.type || '').toLowerCase();
  if (!UNKNOWN_MIME_TYPES.has(type)) return type.startsWith('image/');
  return IMAGE_EXTENSIONS.has(extensionOf(file.name || ''));
}

/** Vrai pour une photo HEIC/HEIF (format « haute efficacité » d'iPhone et de Samsung). */
export function isHeicFile(file: FileLike): boolean {
  const type = (file.type || '').toLowerCase();
  return HEIC_MIME_TYPES.has(type) || HEIC_EXTENSIONS.has(extensionOf(file.name || ''));
}
