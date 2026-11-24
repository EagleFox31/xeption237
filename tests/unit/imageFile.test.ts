import { describe, expect, it } from 'vitest';
import { isHeicFile, isImageFile } from '../../utils/imageFile';

const f = (name: string, type: string) => ({ name, type });

describe('isImageFile', () => {
  it('accepte une image déclarée par son type', () => {
    expect(isImageFile(f('photo', 'image/jpeg'))).toBe(true);
  });
  it('se rabat sur l\'extension quand le type est vide (sélecteurs Android)', () => {
    expect(isImageFile(f('IMG_001.JPG', ''))).toBe(true);
    expect(isImageFile(f('scan.heic', ''))).toBe(true);
  });
  it('refuse un fichier non image', () => {
    expect(isImageFile(f('facture.pdf', 'application/pdf'))).toBe(false);
    expect(isImageFile(f('facture.pdf', ''))).toBe(false);
    expect(isImageFile(f('sans-extension', ''))).toBe(false);
  });
  it('traite application/octet-stream comme un type inconnu', () => {
    expect(isImageFile(f('photo.jpg', 'application/octet-stream'))).toBe(true);
    expect(isImageFile(f('doc.pdf', 'application/octet-stream'))).toBe(false);
  });
  it('fait confiance à un type précis quand il est présent', () => {
    expect(isImageFile(f('photo.jpg', 'video/mp4'))).toBe(false);
  });
});

describe('isHeicFile', () => {
  it('reconnaît le HEIC par type ou par extension', () => {
    expect(isHeicFile(f('a.jpg', 'image/heic'))).toBe(true);
    expect(isHeicFile(f('a.HEIF', ''))).toBe(true);
    expect(isHeicFile(f('a.jpg', 'image/jpeg'))).toBe(false);
  });
});
