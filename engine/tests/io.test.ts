// @vitest-environment node
import { zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { openCapture, readCaptureInfo } from '../src/archive';
import { defaultConfig, languageFromArgs, resolveConfig } from '../src/config';
import { parseNvidiaSmi, pickGpu } from '../src/gpu';
import { checkRequest, isAllowedOrigin, matchRoute } from '../src/http-policy';
import { isCaptureFile, modelNameFor, readyFiles } from '../src/inbox';
import { ManifestError, parseManifest } from '../src/manifest';
import { health, type ServerContext } from '../src/server';

const manifest = (over: Record<string, unknown> = {}) => ({
  version: 3,
  app: 'room-scanner',
  room: { id: 'room-1', name: 'Oficina', floor: '2', kind: 'room' },
  capture: { pattern: 'sphere', matcher: 'exhaustive', maskSky: false },
  measures: [
    { key: 'length', required: true, valueCm: 215, status: 'MEASURED' },
    { key: 'width', required: true, valueCm: null, status: 'PENDING' },
  ],
  shots: [
    { file: 'photos/001.jpg', width: 30, height: 40 },
    { file: 'photos/002.jpg', width: 30, height: 40 },
  ],
  ...over,
});
const zip = (files: Record<string, unknown>) =>
  zipSync(
    Object.fromEntries(
      Object.entries(files).map(([name, v]) => [
        name,
        v instanceof Uint8Array
          ? v
          : typeof v === 'string'
            ? new TextEncoder().encode(v)
            : new TextEncoder().encode(JSON.stringify(v)),
      ]),
    ),
  );

describe('manifest', () => {
  it('reads the fields the engine needs', () => {
    const capture = parseManifest(manifest());
    expect(capture).toMatchObject({ roomId: 'room-1', kind: 'room', matcher: 'exhaustive' });
    expect(capture.measures).toEqual([
      { key: 'length', valueCm: 215 },
      { key: 'width', valueCm: null },
    ]);
  });

  it("reads the chosen object's center and outline of each photo (version 4)", () => {
    const capture = parseManifest(
      manifest({
        version: 4,
        shots: [
          {
            file: 'photos/001.jpg',
            width: 30,
            height: 40,
            target: { x: 0.4, y: 0.6, box: [0, 0, 1, 1] },
            mask: 'masks/001.png',
          },
          { file: 'photos/002.jpg', width: 30, height: 40, target: { x: 7, y: 0.6 }, mask: null },
        ],
      }),
    );
    expect(capture.photos[0]).toMatchObject({ target: { x: 0.4, y: 0.6 }, mask: 'masks/001.png' });
    expect(capture.photos[1]).toMatchObject({ target: null, mask: null }); // an impossible center is dropped
  });

  it('treats version 2 captures (no kinds yet) as rooms', () => {
    expect(parseManifest(manifest({ version: 2, room: { id: 'r' }, capture: undefined })).kind).toBe('room');
  });

  it.each([
    [{ app: 'other' }],
    [{ version: 99 }],
    [{ room: {} }],
    [{ shots: [] }],
    [{ shots: [{ file: '../../evil.jpg' }] }],
    [{ shots: [{ file: 'photos/a.jpg' }, { file: 'photos/a.jpg' }] }],
    [{ shots: [{ file: 'photos/a.jpg', mask: '../evil.png' }] }],
    [
      {
        shots: [
          { file: 'photos/a.jpg', mask: 'masks/a.png' },
          { file: 'photos/b.jpg', mask: 'masks/a.png' },
        ],
      },
    ],
  ])('rejects %j', (over) => {
    expect(() => parseManifest(manifest(over))).toThrow(ManifestError);
  });
});

describe('archive', () => {
  it('extracts only the photos the manifest names', () => {
    const opened = openCapture(
      zip({ 'manifest.json': manifest(), 'photos/001.jpg': 'a', 'photos/002.jpg': 'b', 'notes/x.txt': 'ignored' }),
    );
    expect([...opened.photos.keys()]).toEqual(['001.jpg', '002.jpg']);
    expect(readCaptureInfo(zip({ 'manifest.json': manifest() })).roomName).toBe('Oficina');
  });

  it('extracts the masks the manifest names, by the photo they belong to', () => {
    const shots = [
      { file: 'photos/001.jpg', mask: 'masks/001.png' },
      { file: 'photos/002.jpg', mask: 'masks/002.png' }, // missing from the archive: just not used
    ];
    const opened = openCapture(
      zip({
        'manifest.json': manifest({ version: 4, shots }),
        'photos/001.jpg': 'a',
        'photos/002.jpg': 'b',
        'masks/001.png': new Uint8Array([1, 2, 3]),
        'masks/999.png': new Uint8Array([4]),
      }),
    );
    expect([...opened.masks.entries()]).toEqual([['001.jpg', new Uint8Array([1, 2, 3])]]);
  });

  it('reports missing photos, bad archives and oversize content', () => {
    expect(() => openCapture(zip({ 'manifest.json': manifest(), 'photos/001.jpg': 'a' }))).toThrow(/missing/);
    expect(() => openCapture(new TextEncoder().encode('not a zip'))).toThrow(ManifestError);
    expect(() => openCapture(zip({ 'photos/001.jpg': 'a' }))).toThrow(/manifest/);
    expect(() => readCaptureInfo(zip({ 'manifest.json': '{oops' }))).toThrow(/JSON/);
    const big = zip({ 'manifest.json': manifest(), 'photos/001.jpg': 'x'.repeat(100), 'photos/002.jpg': 'y' });
    expect(() => openCapture(big, 50)).toThrow(/too large/);
  });
});

describe('http policy', () => {
  it('allows the app, its previews and local dev only', () => {
    expect(isAllowedOrigin('https://room-scanner.pages.dev')).toBe(true);
    expect(isAllowedOrigin('https://abc123.room-scanner.pages.dev')).toBe(false); // previews are not trusted;
    expect(isAllowedOrigin('http://localhost:5173')).toBe(true);
    expect(isAllowedOrigin('https://evil-room-scanner.pages.dev')).toBe(false);
    expect(isAllowedOrigin('https://room-scanner.pages.dev.evil.com')).toBe(false);
    expect(isAllowedOrigin('https://my.host', ['https://my.host'])).toBe(true);
  });

  it('blocks DNS rebinding, foreign pages and writes without an origin', () => {
    expect(checkRequest('GET', 'evil.com:47613', undefined, 47613).status).toBe(421);
    expect(checkRequest('GET', '127.0.0.1:47613', 'https://evil.com', 47613).status).toBe(403);
    expect(checkRequest('POST', '127.0.0.1:47613', undefined, 47613).status).toBe(403);
    expect(checkRequest('GET', 'localhost:47613', undefined, 47613).ok).toBe(true);
    const ok = checkRequest('POST', '127.0.0.1:47613', 'https://room-scanner.pages.dev', 47613);
    expect(ok.headers['Access-Control-Allow-Origin']).toBe('https://room-scanner.pages.dev');
  });

  it('routes the API', () => {
    const id = '4142d165-65ee-46e1-afbc-9d40a23abdba';
    expect(matchRoute('/api/v1/health')).toEqual({ name: 'health' });
    expect(matchRoute('/api/v1/jobs/')).toEqual({ name: 'jobs' });
    expect(matchRoute(`/api/v1/jobs/${id}`)).toEqual({ name: 'job', id });
    expect(matchRoute(`/api/v1/jobs/${id}/model.glb`)).toEqual({ name: 'model', id });
    expect(matchRoute('/api/v1/jobs/../../etc')).toEqual({ name: 'notFound' });
    expect(matchRoute('/')).toEqual({ name: 'page' }); // the engine's own page
    expect(matchRoute('/other')).toEqual({ name: 'notFound' });
  });
});

describe('config', () => {
  const win = { platform: 'win32', home: 'C:\\Users\\Alex', localAppData: 'C:\\Users\\Alex\\AppData\\Local' };

  it('defaults to the installer layout on Windows', () => {
    const config = defaultConfig(win);
    expect(config.colmap).toBe('C:\\Users\\Alex\\AppData\\Local\\RoomScanner\\colmap\\bin\\colmap.exe');
    expect(config.inboxDir).toBe('C:\\Users\\Alex\\Documents\\Room Scanner\\Inbox');
  });

  it('names the user-facing folders in the setup language', () => {
    const config = defaultConfig({ ...win, lang: 'es' });
    expect(config.inboxDir).toBe('C:\\Users\\Alex\\Documents\\Room Scanner\\Entrada');
    expect(config.modelsDir).toBe('C:\\Users\\Alex\\Documents\\Room Scanner\\Modelos');
    expect(defaultConfig({ ...win, lang: 'en' }).modelsDir).toBe('C:\\Users\\Alex\\Documents\\Room Scanner\\Models');
  });

  it('reports the folder names, not the paths, in its health', () => {
    const config = defaultConfig({ ...win, lang: 'es' });
    const ctx = {
      config,
      queue: { busy: false },
      gpuName: null,
      google: { connected: false, status: () => ({ configured: false, connected: false, email: null, problem: null }) },
      sync: { lastError: () => null, kick: () => {} },
    } as unknown as ServerContext;
    expect(health(ctx).folders).toEqual({ inbox: 'Entrada', models: 'Modelos' });
  });

  it('reads the setup language from the command line', () => {
    expect(languageFromArgs(['C:\\engine.mjs', '--lang=es'])).toBe('es');
    expect(languageFromArgs(['--lang=en'])).toBe('en');
    expect(languageFromArgs(['--lang=fr'])).toBeNull();
    expect(languageFromArgs([])).toBeNull();
  });

  it('takes valid fields from config.json and ignores the rest', () => {
    const config = resolveConfig(
      {
        port: 80,
        colmap: 'D:\\colmap.exe',
        device: 'gpu',
        origins: ['https://ok.example', 'javascript:x'],
        openmvsCuda: 'D:\\cuda',
        keepWork: 'yes',
      },
      win,
    );
    expect(config.port).toBe(47613);
    expect(config.colmap).toBe('D:\\colmap.exe');
    expect(config.device).toBe('auto');
    expect(config.origins).toEqual(['https://ok.example']);
    expect(config.openmvsCuda).toBe('D:\\cuda');
    expect(config.keepWork).toBe(false);
    expect(resolveConfig({ keepWork: true }, win).keepWork).toBe(true);
    expect(resolveConfig({}, win).googleClientId).toBe(''); // none built into the tests
    expect(resolveConfig({ googleClientId: 'x.apps.googleusercontent.com' }, win).googleClientId).toBe(
      'x.apps.googleusercontent.com',
    );
  });
});

describe('gpu', () => {
  it('parses nvidia-smi and picks the largest card with enough memory', () => {
    const gpus = parseNvidiaSmi('NVIDIA RTX A1000 6GB Laptop GPU, 6144\nTiny, 1024\n\n');
    expect(gpus).toEqual([
      { name: 'NVIDIA RTX A1000 6GB Laptop GPU', memoryMb: 6144 },
      { name: 'Tiny', memoryMb: 1024 },
    ]);
    expect(pickGpu(gpus, 'auto')?.memoryMb).toBe(6144);
    expect(pickGpu(gpus, 'cpu')).toBeNull();
    expect(pickGpu([{ name: 'Tiny', memoryMb: 1024 }], 'auto')).toBeNull();
    expect(parseNvidiaSmi('')).toEqual([]);
  });
});

describe('inbox', () => {
  it('takes a file only once it stops changing', () => {
    const first = readyFiles(new Map(), [{ name: 'a.zip', size: 10, mtimeMs: 1 }]);
    expect(first.ready).toEqual([]);
    const growing = readyFiles(first.next, [{ name: 'a.zip', size: 20, mtimeMs: 2 }]);
    expect(growing.ready).toEqual([]);
    expect(readyFiles(growing.next, [{ name: 'a.zip', size: 20, mtimeMs: 2 }]).ready).toEqual(['a.zip']);
  });

  it('ignores other files and names the model after the archive', () => {
    expect(isCaptureFile('capture-1-Office.zip')).toBe(true);
    expect(isCaptureFile('~$temp.zip')).toBe(false);
    expect(isCaptureFile('photo.jpg')).toBe(false);
    expect(modelNameFor('capture-1-Office.ZIP')).toBe('capture-1-Office.glb');
  });
});
