// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { invoke, wasmEncode } = vi.hoisted(() => ({ invoke: vi.fn(), wasmEncode: vi.fn() }));
vi.mock('../../services/supabaseClient', () => ({ supabase: { functions: { invoke } } }));
vi.mock('@jsquash/webp/encode', () => ({ default: wasmEncode }));

import { StorageUploadError, TrocPhotoUploadError, trocUploadErrorMessage, uploadTrocPhotos } from '../../services/uploadService';

const jpeg = (name: string) => new File([new Uint8Array([1, 2, 3])], name, { type: 'image/jpeg' });

describe('trocUploadErrorMessage', () => {
  it('donne la photo, une cause lisible et le code d\'étape', () => {
    const msg = trocUploadErrorMessage(new StorageUploadError('webp', 'x'), 2);
    expect(msg).toContain('Photo 2 non envoyée');
    expect(msg).toContain('(code webp)');
    expect(msg).not.toMatch(/cloudinary|preset/i);
  });

  it('classe une erreur inconnue en « upload »', () => {
    expect(trocUploadErrorMessage(new Error('boom'), 1)).toContain('(code upload)');
  });
});

describe('uploadTrocPhotos', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    invoke.mockReset();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 4000, height: 3000, close: vi.fn() })));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn(), getImageData: vi.fn(() => ({ width: 1, height: 1 })) } as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (cb: BlobCallback) {
      cb(new Blob([new Uint8Array(10)], { type: 'image/webp' }));
    });
  });

  it('envoie les photos une par une, dans l\'ordre, sans Cloudinary', async () => {
    let active = 0;
    let maxActive = 0;
    invoke.mockImplementation(async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await Promise.resolve();
      active -= 1;
      const id = invoke.mock.calls.length;
      return {
        data: { token: 't', uploadUrl: `/v1/uploads/x/${id}`, mediaUrl: `/v1/media/x/${id}`, origin: 'https://storage.example' },
        error: null,
      };
    });
    fetchMock.mockResolvedValue({ ok: true });

    const urls = await uploadTrocPhotos([jpeg('a.jpg'), jpeg('b.jpg'), jpeg('c.jpg')], 'sess');

    expect(urls).toEqual([1, 2, 3].map((i) => `https://storage.example/v1/media/x/${i}`));
    expect(maxActive).toBe(1);
    expect(fetchMock.mock.calls.every(([url]) => !String(url).includes('cloudinary'))).toBe(true);
  });

  it('remonte un quota atteint (429) avec le numéro de la photo', async () => {
    invoke
      .mockResolvedValueOnce({ data: { token: 't', uploadUrl: '/u/1', mediaUrl: '/m/1', origin: 'https://storage.example' }, error: null })
      .mockResolvedValueOnce({ data: null, error: { name: 'FunctionsHttpError', context: { status: 429 } } });
    fetchMock.mockResolvedValue({ ok: true });

    await expect(uploadTrocPhotos([jpeg('a.jpg'), jpeg('b.jpg')], 'sess')).rejects.toThrow(/Photo 2 .*\(code rate_limited\)/);
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('cloudinary'))).toBe(false);
  });

  it('encode en WebP via WASM quand le navigateur renvoie du PNG (Safari iPhone)', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (cb: BlobCallback) {
      cb(new Blob([new Uint8Array(10)], { type: 'image/png' }));
    });
    wasmEncode.mockReset().mockResolvedValue(new Uint8Array(8).buffer);
    invoke.mockResolvedValue({ data: { token: 't', uploadUrl: '/u/1', mediaUrl: '/m/1', origin: 'https://storage.example' }, error: null });
    fetchMock.mockResolvedValue({ ok: true });

    await expect(uploadTrocPhotos([jpeg('a.jpg')], 'sess')).resolves.toEqual(['https://storage.example/m/1']);
    expect(wasmEncode).toHaveBeenCalledWith(expect.anything(), { quality: 85 });
    const [, init] = fetchMock.mock.calls[0];
    expect((init.body as Blob).type).toBe('image/webp');
  });

  it('signale une conversion WebP impossible (repli WASM en échec) sans appeler le serveur', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (cb: BlobCallback) {
      cb(new Blob([new Uint8Array(10)], { type: 'image/png' }));
    });
    wasmEncode.mockReset().mockRejectedValue(new Error('wasm'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await expect(uploadTrocPhotos([jpeg('a.jpg')], 'sess')).rejects.toThrow(/Photo 1 .*\(code webp\)/);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('ne conseille pas Chrome (même moteur que Safari sur iPhone)', () => {
    expect(trocUploadErrorMessage(new StorageUploadError('webp', 'x'), 1)).not.toMatch(/chrome/i);
  });

  it('accepte une photo au type vide grâce à son extension (sélecteurs Android)', async () => {
    invoke.mockResolvedValue({ data: { token: 't', uploadUrl: '/u/1', mediaUrl: '/m/1', origin: 'https://storage.example' }, error: null });
    fetchMock.mockResolvedValue({ ok: true });
    const untyped = new File([new Uint8Array([1, 2, 3])], 'IMG_0001.JPG', { type: '' });

    await expect(uploadTrocPhotos([untyped], 'sess')).resolves.toEqual(['https://storage.example/m/1']);
  });

  it('donne un message HEIC dédié quand le navigateur ne sait pas le décoder', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => { throw new Error('unsupported'); }));
    const heic = new File([new Uint8Array([1, 2, 3])], 'photo.heic', { type: 'image/heic' });

    await expect(uploadTrocPhotos([heic], 'sess')).rejects.toThrow(/Photo 1 .*HEIC.*\(code heic\)/);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('distingue une coupure réseau pendant l\'envoi', async () => {
    invoke.mockResolvedValue({ data: { token: 't', uploadUrl: '/u/1', mediaUrl: '/m/1', origin: 'https://storage.example' }, error: null });
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));

    await expect(uploadTrocPhotos([jpeg('a.jpg')], 'sess')).rejects.toThrow(/\(code network\)/);
  });
});

describe('uploadTrocPhotos — nouvel essai', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    invoke.mockReset();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 4000, height: 3000, close: vi.fn() })));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn(), getImageData: vi.fn(() => ({ width: 1, height: 1 })) } as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (cb: BlobCallback) {
      cb(new Blob([new Uint8Array(10)], { type: 'image/webp' }));
    });
  });

  it('désigne la photo en échec puis reprend sans renvoyer les précédentes', async () => {
    const intent = (id: number) => ({ data: { token: 't', uploadUrl: `/u/${id}`, mediaUrl: `/m/${id}`, origin: 'https://storage.example' }, error: null });
    const files = [jpeg('a.jpg'), jpeg('b.jpg'), jpeg('c.jpg')];
    const uploaded = new WeakMap<File, string>();
    invoke.mockImplementation(async () => intent(invoke.mock.calls.length));
    fetchMock
      .mockResolvedValueOnce({ ok: true })
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue({ ok: true });

    const failure = await uploadTrocPhotos(files, 'sess', uploaded).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(TrocPhotoUploadError);
    expect((failure as TrocPhotoUploadError).file).toBe(files[1]);
    expect((failure as TrocPhotoUploadError).code).toBe('network');

    const urls = await uploadTrocPhotos(files, 'sess', uploaded);
    // a déjà envoyée (pas de nouvel appel), b et c seulement : 2 + 2 autorisations au total.
    expect(invoke).toHaveBeenCalledTimes(4);
    expect(urls).toEqual(['https://storage.example/m/1', 'https://storage.example/m/3', 'https://storage.example/m/4']);
  });
});
