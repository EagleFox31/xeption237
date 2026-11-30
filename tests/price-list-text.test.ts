import { describe, expect, it } from 'vitest';
import {
  compactModel,
  diffPriceList,
  parsePrice,
  parsePriceList,
  parseStorageGo,
} from '../scripts/lib/priceListText.mjs';

const PIXEL_MSG = '04 Août 2026\n𝐆𝐎𝐎𝐆𝐋𝐄 𝐏𝐈𝐗𝐄𝐋\nPixel8pro(128) :260000\nPixel7(128) :135000\nPixel7(128): 115000';
const IPHONE_MSG = 'GRILLE DE PRIX IPHONES\n●13pro max 128G : 250.000F\n●17pro max 512Gb 2sim 1000.000 F CC0';
const SAMSUNG_MSG = 'PRIX HORS TAXE (DOUANE) SAMSUNG\nS24Ultra(256/12)425k\nFlip4(256/8)165k';

describe('lecture de prix et de stockage', () => {
  it.each([
    ['165k', 165000],
    ['85.000F', 85000],
    ['1000.000 F', 1000000],
    ['830000', 830000],
  ])('parsePrice(%s) = %d', (token, expected) => expect(parsePrice(token)).toBe(expected));

  it.each([
    ['S24Ultra(256/12)', 256],
    ['13pro max 128G', 128],
    ['iPhone 13 256 giga', 256],
    ['Galaxy S24 Ultra 1 To', 1024],
    ['A36 8 GB RAM', null],
  ])('parseStorageGo(%s) = %s', (text, expected) => expect(parseStorageGo(text)).toBe(expected));

  it('compacte les modèles sans marque ni mentions de scellé', () => {
    expect(compactModel('samsung', 'Samsung Galaxy Z Flip4 Scellé')).toBe('flip4');
    expect(compactModel('samsung', 'Galaxy S22 Plus')).toBe('s22+');
    expect(compactModel('apple', 'iPhone 13 Pro Max')).toBe('13promax');
  });
});

describe('parsePriceList', () => {
  it('lit les trois sections avec marque, stockage, prix et état', () => {
    const items = parsePriceList([PIXEL_MSG, IPHONE_MSG, SAMSUNG_MSG]);
    expect(items.map((i) => i.key)).toEqual([
      'google|pixel8pro|128',
      'google|pixel7|128',
      'google|pixel7|128',
      'apple|13promax|128',
      'apple|17promax|512',
      'samsung|s24ultra|256',
      'samsung|flip4|256',
    ]);
    expect(items.find((i) => i.model === '13promax')?.condition).toBe('refurbished');
    expect(items.find((i) => i.model === '17promax')).toMatchObject({ condition: 'new', price: 1000000 });
  });
});

describe('diffPriceList', () => {
  const products = [
    { id: 'a', name: 'Google Pixel 8 Pro 128 Go', price: 250000, brandSlug: 'google', condition: 'new' },
    { id: 'b', name: 'Google Pixel 8 Pro 128 Go Non scellé (US/Japan)', price: 205000, brandSlug: 'google', condition: 'refurbished' },
    { id: 'c', name: 'Google Pixel 7 128 Go', price: 110000, brandSlug: 'google', condition: 'new' },
    { id: 'd', name: 'Iphone 13 pro Max 128 Go', price: 250000, brandSlug: 'apple', condition: 'refurbished' },
    { id: 'e', name: 'Samsung Galaxy S24 Ultra 256 Go Non scellé', price: 400000, brandSlug: 'samsung', condition: 'refurbished' },
  ];
  const report = diffPriceList(parsePriceList([PIXEL_MSG, IPHONE_MSG, SAMSUNG_MSG]), products);

  it("départage deux fiches par l'état annoncé", () => {
    expect(report.update).toEqual([expect.objectContaining({ price: 260000, oldPrice: 250000, product: products[0] })]);
  });

  it('laisse inchangé un prix déjà juste', () => {
    expect(report.same.map((r) => r.product.id)).toEqual(['d']);
  });

  it("n'écrit ni les doublons de la grille ni un état différent", () => {
    expect(report.ambiguous.map((r) => r.reason)).toEqual([
      'ligne en double dans la grille',
      'ligne en double dans la grille',
      'état différent (grille new, fiche refurbished)',
    ]);
  });

  it('liste les modèles absents du site sans les créer', () => {
    expect(report.missing.map((r) => r.key)).toEqual(['apple|17promax|512', 'samsung|flip4|256']);
  });
});
