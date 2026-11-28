import { describe, expect, it } from 'vitest';
import { DEFAULT_MINIAPP_UPSTREAM_ORIGIN, resolveMiniappUpstream } from '../cloudflare/miniappProxy.js';
import { isSpaRoute } from '../cloudflare/worker.js';

const url = (path: string) => new URL(`https://www.example.test${path}`);

describe('resolveMiniappUpstream (parité avec les rewrites vercel.json)', () => {
  it.each([
    ['/staff', '/miniapp'],
    ['/miniapp', '/miniapp'],
    ['/miniapp/', '/miniapp/'],
    ['/miniapp/app.js?v=2', '/miniapp/app.js?v=2'],
    ['/v1/miniapp/session', '/v1/miniapp/session'],
  ])('relaie %s vers %s', (path, upstreamPath) => {
    expect(resolveMiniappUpstream(url(path))).toBe(`${DEFAULT_MINIAPP_UPSTREAM_ORIGIN}${upstreamPath}`);
  });

  it.each(['/', '/shop', '/staffing', '/miniapps', '/v1/other', '/assets/miniapp.js'])('ne relaie pas %s', (path) => {
    expect(resolveMiniappUpstream(url(path))).toBeNull();
  });

  it("utilise l'origine configurée, sans double barre oblique", () => {
    expect(resolveMiniappUpstream(url('/staff'), 'https://notify.example.test/')).toBe('https://notify.example.test/miniapp');
  });
});

describe('isSpaRoute (parité avec le fourre-tout vercel.json)', () => {
  it.each(['/', '/shop', '/product/iphone-13', '/admin/orders'])('%s reçoit le shell SPA', (path) => {
    expect(isSpaRoute(path)).toBe(true);
  });

  it.each(['/assets/index-abc', '/assets/missing.js', '/logo.png', '/robots.txt'])('%s reste un 404', (path) => {
    expect(isSpaRoute(path)).toBe(false);
  });
});
