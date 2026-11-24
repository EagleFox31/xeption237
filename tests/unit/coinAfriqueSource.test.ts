import { describe, expect, it } from 'vitest';
import {
  parseCoinAfriqueListing,
  searchCoinAfrique,
  COINAFRIQUE_ORIGIN,
} from '../../supabase/functions/_shared/coinAfriqueSource.js';

// Gabarit réduit d'une carte réelle (structure relevée le 2026-11-24), données fictives.
const card = (title: string, price: number, category = 'Téléphones &amp; Tablettes', slug = 'annonce-1') =>
  `<div class="col s6"><div class="card ad__card round small hoverable  undefined ">` +
  `<a class="card-image ad__card-image" href="/annonce/telephones-et-tablettes/${slug}" title="${title}">` +
  `<span class="btn-floating card-fav" data-post-id="1" data-ad-price="${price}" data-ad-title="${title}" data-ad-category="${category}"></span></a>` +
  `<div class="card-content"><p class="ad__card-price"><a href="/annonce/x">${price}<span>CFA</span></a></p></div></div></div>`;

const page = (...cards: string[]) => `<html><body><div class="row adcard__listing">${cards.join('')}</div></body></html>`;

describe('parseCoinAfriqueListing', () => {
  it('lit titre, prix, lien absolu et catégorie de chaque carte', () => {
    const offers = parseCoinAfriqueListing(page(card('Samsung galaxy s20 fe 5g 256g', 275000, undefined, 's20-fe-1')));
    expect(offers).toEqual([
      {
        title: 'Samsung galaxy s20 fe 5g 256g',
        price: 275000,
        url: `${COINAFRIQUE_ORIGIN}/annonce/telephones-et-tablettes/s20-fe-1`,
        category: 'Téléphones & Tablettes',
      },
    ]);
  });

  it('ignore une carte sans prix exploitable et une page vide', () => {
    expect(parseCoinAfriqueListing(page(card('Galaxy S20 FE', 0)))).toEqual([]);
    expect(parseCoinAfriqueListing('')).toEqual([]);
    expect(parseCoinAfriqueListing(undefined as unknown as string)).toEqual([]);
  });
});

describe('searchCoinAfrique', () => {
  const okFetch = (html: string) => async () => new Response(html, { status: 200 });

  it('ne garde que la catégorie téléphones (écarte coques et accessoires)', async () => {
    const html = page(
      card('Galaxy S20 FE 128g', 210000),
      card('Coque Galaxy S20 FE', 25000, 'Accessoires'),
    );
    const offers = await searchCoinAfrique('Samsung Galaxy S20 FE', { fetchImpl: okFetch(html) });
    expect(offers.map((o) => o.title)).toEqual(['Galaxy S20 FE 128g']);
  });

  it('interroge la recherche avec le mot-clé encodé', async () => {
    let calledUrl = '';
    const fetchImpl = async (url: string) => {
      calledUrl = url;
      return new Response(page(), { status: 200 });
    };
    await searchCoinAfrique('Samsung Galaxy S20 FE', { fetchImpl });
    expect(calledUrl).toBe(`${COINAFRIQUE_ORIGIN}/search?keyword=Samsung%20Galaxy%20S20%20FE`);
  });

  it('renvoie vide sans lever sur erreur HTTP ou réseau', async () => {
    const http500 = async () => new Response('down', { status: 500 });
    const boom = async () => {
      throw new Error('réseau');
    };
    await expect(searchCoinAfrique('x', { fetchImpl: http500 })).resolves.toEqual([]);
    await expect(searchCoinAfrique('x', { fetchImpl: boom })).resolves.toEqual([]);
  });
});
