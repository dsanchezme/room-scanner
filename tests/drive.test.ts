import { describe, expect, it, vi } from 'vitest';
import {
  CHUNK_SIZE,
  DriveClient,
  DriveError,
  escapeQuery,
  FOLDER_NAME,
  folderName,
  LIBRARY_NAME,
  moveParams,
  nextOffsetFromRange,
} from '../src/drive';

type Handler = (url: string, init: RequestInit) => Response | Promise<Response>;

/** A fake fetch that records calls and answers from a queue of handlers. */
function fakeFetch(handlers: Handler[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    calls.push({ url, init });
    const handler = handlers.shift();
    if (!handler) throw new Error(`Unexpected request: ${init.method ?? 'GET'} ${url}`);
    return handler(url, init);
  });
  return { fn: fn as unknown as typeof fetch, calls };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const resumeAt = (lastByte: number) => new Response(null, { status: 308, headers: { Range: `bytes=0-${lastByte}` } });
const session = () => new Response(null, { status: 200, headers: { Location: 'https://upload.example/session' } });
const noSleep = () => Promise.resolve();
const PROJECT = { id: 'p1', name: 'Lake House' };
/** Root and project folders both already exist: the two lookups every save starts with. */
const folders = (): Handler[] => [
  () => json({ files: [{ id: 'root' }] }),
  () => json({ files: [{ id: 'pf', name: 'Lake House' }] }),
];
const file = (size: number) => new File([new Uint8Array(size)], 'capture-1-Office.zip', { type: 'application/zip' });

describe('helpers', () => {
  it('escapes quotes and backslashes in queries', () => {
    expect(escapeQuery("Alex's \\room")).toBe("Alex\\'s \\\\room");
  });
  it.each([
    ['bytes=0-99', 100],
    [null, 0],
    ['garbage', 0],
  ])('nextOffsetFromRange(%j) = %i', (range, expected) => expect(nextOffsetFromRange(range)).toBe(expected));
});

describe('folders', () => {
  it.each([
    ['Lake House', 'Lake House'],
    ['  Floor 2/3  ', 'Floor 2-3'],
    ['a\\b', 'a-b'],
    ['   ', 'Project'],
  ])('folderName(%j) = %j', (name, expected) => expect(folderName(name)).toBe(expected));

  it('builds the parameters that move a file into a folder', () => {
    expect(moveParams(['pf'], 'pf')).toBe('');
    expect(moveParams(['root'], 'pf')).toBe('&addParents=pf&removeParents=root');
    expect(moveParams(['pf', 'root'], 'pf')).toBe('&addParents=pf&removeParents=root');
    expect(moveParams([], 'pf')).toBe('&addParents=pf');
  });
});

describe('DriveClient.saveCapture', () => {
  it('creates the folder on first use and uploads a new file with the room id', async () => {
    const { fn, calls } = fakeFetch([
      () => json({ files: [] }), // app folder lookup
      () => json({ id: 'root' }), // app folder create
      () => json({ files: [] }), // project folder lookup
      () => json({ id: 'pf' }), // project folder create
      () => json({ files: [] }), // existing capture lookup
      () => session(),
      () => json({ id: 'file1' }, 201),
    ]);
    const drive = new DriveClient(async () => 'token', fn, noSleep);
    const id = await drive.saveCapture(file(1000), 'room-1', PROJECT);

    expect(id).toBe('file1');
    expect(JSON.parse(String(calls[1].init.body))).toEqual({
      name: FOLDER_NAME,
      mimeType: 'application/vnd.google-apps.folder',
    });
    expect(decodeURIComponent(calls[2].url)).toContain("'root' in parents");
    expect(decodeURIComponent(calls[2].url)).toContain("key='projectId' and value='p1'");
    expect(JSON.parse(String(calls[3].init.body))).toEqual({
      name: 'Lake House',
      mimeType: 'application/vnd.google-apps.folder',
      parents: ['root'],
      appProperties: { projectId: 'p1' },
    });
    const start = calls[5];
    expect(start.init.method).toBe('POST');
    expect(JSON.parse(String(start.init.body))).toEqual({
      name: 'capture-1-Office.zip',
      mimeType: 'application/zip',
      parents: ['pf'],
      appProperties: { roomId: 'room-1', projectId: 'p1' },
    });
    expect(new Headers(start.init.headers).get('Authorization')).toBe('Bearer token');
    expect(new Headers(calls[6].init.headers).get('Content-Range')).toBe('bytes 0-999/1000');
  });

  it('replaces the previous upload of the same room instead of duplicating it', async () => {
    const { fn, calls } = fakeFetch([
      ...folders(),
      () => json({ files: [{ id: 'old', parents: ['pf'] }] }),
      () => session(),
      () => json({ id: 'old' }),
    ]);
    await new DriveClient(async () => 't', fn, noSleep).saveCapture(file(10), 'room-1', PROJECT);
    expect(calls[3].init.method).toBe('PATCH');
    expect(calls[3].url).toMatch(/\/files\/old\?uploadType=resumable&fields=id$/);
    expect(JSON.parse(String(calls[3].init.body))).not.toHaveProperty('parents');
  });

  it('moves an archive saved straight in the app folder into its project folder', async () => {
    const { fn, calls } = fakeFetch([
      ...folders(),
      () => json({ files: [{ id: 'old', parents: ['root'] }] }),
      () => session(),
      () => json({ id: 'old' }),
    ]);
    await new DriveClient(async () => 't', fn, noSleep).saveCapture(file(10), 'room-1', PROJECT);
    expect(calls[2].url).not.toContain('in%20parents'); // looked up anywhere, not just one folder
    expect(calls[3].url).toContain('&addParents=pf&removeParents=root');
  });

  it('renames the project folder when the project was renamed', async () => {
    const { fn, calls } = fakeFetch([
      () => json({ files: [{ id: 'root' }] }),
      () => json({ files: [{ id: 'pf', name: 'Old name' }] }),
      () => json({ id: 'pf' }), // rename
      () => json({ files: [] }),
      () => session(),
      () => json({ id: 'f' }),
    ]);
    await new DriveClient(async () => 't', fn, noSleep).saveCapture(file(10), 'room-1', PROJECT);
    expect(calls[2].init.method).toBe('PATCH');
    expect(calls[2].url).toContain('/files/pf?');
    expect(JSON.parse(String(calls[2].init.body))).toEqual({ name: 'Lake House' });
    expect(JSON.parse(String(calls[4].init.body)).parents).toEqual(['pf']);
  });

  it('uploads large files in chunks and reports progress', async () => {
    const size = CHUNK_SIZE * 2 + 10;
    const { fn, calls } = fakeFetch([
      ...folders(),
      () => json({ files: [] }),
      () => session(),
      () => resumeAt(CHUNK_SIZE - 1),
      () => resumeAt(2 * CHUNK_SIZE - 1),
      () => json({ id: 'done' }),
    ]);
    const progress: number[] = [];
    await new DriveClient(async () => 't', fn, noSleep).saveCapture(file(size), 'r', PROJECT, (p) =>
      progress.push(p.sentBytes),
    );
    const ranges = calls.slice(4).map((c) => new Headers(c.init.headers).get('Content-Range'));
    expect(ranges).toEqual([
      `bytes 0-${CHUNK_SIZE - 1}/${size}`,
      `bytes ${CHUNK_SIZE}-${2 * CHUNK_SIZE - 1}/${size}`,
      `bytes ${2 * CHUNK_SIZE}-${size - 1}/${size}`,
    ]);
    expect(progress).toEqual([CHUNK_SIZE, 2 * CHUNK_SIZE, size]);
  });

  it('resumes where Drive left off after a network error', async () => {
    const size = CHUNK_SIZE + 5;
    const { fn, calls } = fakeFetch([
      ...folders(),
      () => json({ files: [] }),
      () => session(),
      () => resumeAt(CHUNK_SIZE - 1),
      () => Promise.reject(new TypeError('network down')),
      () => resumeAt(CHUNK_SIZE - 1), // status query after backoff
      () => json({ id: 'done' }),
    ]);
    const sleep = vi.fn(noSleep);
    expect(await new DriveClient(async () => 't', fn, sleep).saveCapture(file(size), 'r', PROJECT)).toBe('done');
    expect(sleep).toHaveBeenCalledOnce();
    expect(new Headers(calls[6].init.headers).get('Content-Range')).toBe(`bytes */${size}`);
    expect(new Headers(calls[7].init.headers).get('Content-Range')).toBe(`bytes ${CHUNK_SIZE}-${size - 1}/${size}`);
  });

  it('finishes if the status query shows the upload already completed', async () => {
    const { fn } = fakeFetch([
      ...folders(),
      () => json({ files: [] }),
      () => session(),
      () => new Response(null, { status: 503 }),
      () => json({ id: 'done' }),
    ]);
    expect(await new DriveClient(async () => 't', fn, noSleep).saveCapture(file(5), 'r', PROJECT)).toBe('done');
  });

  it('gives up after repeated failures', async () => {
    const failures = Array.from({ length: 20 }, () => () => new Response(null, { status: 503 }));
    const { fn } = fakeFetch([...folders(), () => json({ files: [] }), () => session(), ...failures]);
    await expect(
      new DriveClient(async () => 't', fn, noSleep).saveCapture(file(5), 'r', PROJECT),
    ).rejects.toBeInstanceOf(DriveError);
  });

  it('fails fast on client errors such as an expired token', async () => {
    const { fn } = fakeFetch([() => new Response(null, { status: 401 })]);
    await expect(
      new DriveClient(async () => 't', fn, noSleep).saveCapture(file(5), 'r', PROJECT),
    ).rejects.toMatchObject({
      status: 401,
    });
  });
});

describe('DriveClient.organizeCaptures', () => {
  const projects: Record<string, { id: string; name: string }> = {
    r1: PROJECT,
    r2: PROJECT,
    r3: { id: 'p2', name: 'Oficina' },
  };

  it('moves loose archives into their project folders, creating each folder once', async () => {
    const { fn, calls } = fakeFetch([
      () => json({ files: [{ id: 'root' }] }),
      () =>
        json({
          files: [
            { id: 'z1', appProperties: { roomId: 'r1' } },
            { id: 'z2', appProperties: { roomId: 'r2' } },
            { id: 'z3', appProperties: { roomId: 'r3' } },
            { id: 'other' }, // not an archive of the app
            { id: 'z9', appProperties: { roomId: 'deleted-room' } },
          ],
          nextPageToken: 'next',
        }),
      () => json({ files: [] }), // second page
      () => json({ files: [] }), // Lake House folder lookup
      () => json({ id: 'pf' }), // create
      () => json({ id: 'z1' }), // move z1
      () => json({ id: 'z2' }), // move z2 (folder reused)
      () => json({ files: [{ id: 'pf2', name: 'Oficina' }] }), // Oficina folder lookup
      () => json({ id: 'z3' }),
    ]);
    const moved = await new DriveClient(async () => 't', fn, noSleep).organizeCaptures((id) => projects[id]);

    expect(moved).toBe(3);
    expect(decodeURIComponent(calls[1].url)).toContain("'root' in parents");
    expect(calls[2].url).toContain('&pageToken=next');
    expect(calls[5].init.method).toBe('PATCH');
    expect(calls[5].url).toContain('/files/z1?fields=id&addParents=pf&removeParents=root');
    expect(JSON.parse(String(calls[5].init.body))).toEqual({ appProperties: { projectId: 'p1' } });
    expect(calls[6].url).toContain('/files/z2?fields=id&addParents=pf&removeParents=root');
    expect(calls[8].url).toContain('/files/z3?fields=id&addParents=pf2&removeParents=root');
    expect(calls).toHaveLength(9); // nothing done for the unknown or foreign files
  });

  it('only lists when there is nothing to move', async () => {
    const { fn, calls } = fakeFetch([() => json({ files: [{ id: 'root' }] }), () => json({ files: [] })]);
    expect(await new DriveClient(async () => 't', fn, noSleep).organizeCaptures(() => PROJECT)).toBe(0);
    expect(calls).toHaveLength(2);
  });
});

describe('captures and models for the PC', () => {
  const listed = (files: unknown[], nextPageToken?: string) =>
    json({ files, ...(nextPageToken ? { nextPageToken } : {}) });

  it('lists every capture across pages, skipping files that are not ours', async () => {
    const { fn, calls } = fakeFetch([
      () =>
        listed(
          [
            {
              id: 'z1',
              name: 'capture-1.zip',
              parents: ['pf'],
              modifiedTime: '2026-12-15T10:00:00Z',
              size: '12',
              appProperties: { roomId: 'r1' },
            },
            { id: 'z0', name: 'other.zip', modifiedTime: '2026-12-15T10:00:00Z' },
          ],
          'next',
        ),
      () =>
        listed([
          { id: 'z2', name: 'capture-2.zip', modifiedTime: '2026-12-16T10:00:00Z', appProperties: { roomId: 'r2' } },
        ]),
    ]);
    const captures = await new DriveClient(async () => 'token', fn, noSleep).listCaptures();
    expect(captures).toEqual([
      {
        id: 'z1',
        name: 'capture-1.zip',
        roomId: 'r1',
        parents: ['pf'],
        modifiedTime: '2026-12-15T10:00:00Z',
        size: 12,
      },
      { id: 'z2', name: 'capture-2.zip', roomId: 'r2', parents: [], modifiedTime: '2026-12-16T10:00:00Z', size: 0 },
    ]);
    expect(decodeURIComponent(calls[0].url)).toContain("mimeType = 'application/zip'");
    expect(calls[1].url).toContain('pageToken=next');
  });

  it('never mistakes a model for the capture of the same space', async () => {
    const { fn, calls } = fakeFetch([() => listed([])]);
    await new DriveClient(async () => 'token', fn, noSleep).findCapture('r1');
    expect(decodeURIComponent(calls[0].url)).toContain("mimeType != 'model/gltf-binary'");
  });

  it('saves a new model next to its capture, recording which upload it came from', async () => {
    const { fn, calls } = fakeFetch([
      () => listed([]), // no model yet
      () => session(),
      () => json({ id: 'm1' }),
    ]);
    const glb = new File([new Uint8Array(10)], 'capture-1.glb', { type: 'model/gltf-binary' });
    const id = await new DriveClient(async () => 'token', fn, noSleep).saveModel(glb, {
      roomId: 'r1',
      parents: ['pf'],
      modifiedTime: '2026-12-15T10:00:00Z',
    });
    expect(id).toBe('m1');
    const metadata = JSON.parse(String(calls[1].init.body));
    expect(metadata).toEqual({
      name: 'capture-1.glb',
      mimeType: 'model/gltf-binary',
      appProperties: { roomId: 'r1', captureModifiedTime: '2026-12-15T10:00:00Z' },
      parents: ['pf'],
    });
  });

  it('replaces the previous model of the space', async () => {
    const { fn, calls } = fakeFetch([
      () =>
        listed([
          {
            id: 'm-old',
            name: 'x.glb',
            modifiedTime: 't',
            appProperties: { roomId: 'r1', captureModifiedTime: 'old' },
          },
        ]),
      () => session(),
      () => json({ id: 'm-old' }),
    ]);
    const glb = new File([new Uint8Array(4)], 'x.glb');
    await new DriveClient(async () => 'token', fn, noSleep).saveModel(glb, {
      roomId: 'r1',
      parents: ['pf'],
      modifiedTime: 'new',
    });
    expect(calls[1].url).toContain('/files/m-old?uploadType=resumable');
    expect(calls[1].init.method).toBe('PATCH');
  });

  it('downloads file contents', async () => {
    const { fn, calls } = fakeFetch([() => new Response('bytes')]);
    const blob = await new DriveClient(async () => 'token', fn, noSleep).download('f1');
    expect(await blob.text()).toBe('bytes');
    expect(calls[0].url).toContain('/files/f1?alt=media');
  });
});

describe('project library', () => {
  it('finds the library by its tag', async () => {
    const { fn, calls } = fakeFetch([() => json({ files: [{ id: 'lib' }] })]);
    expect(await new DriveClient(async () => 'token', fn, noSleep).findLibrary()).toBe('lib');
    expect(decodeURIComponent(calls[0].url)).toContain("appProperties has { key='roomScanner' and value='library' }");
  });

  it('reads the library, and anything unreadable as null', async () => {
    const { fn } = fakeFetch([() => new Response('{"format":"x"}'), () => new Response('not json')]);
    const drive = new DriveClient(async () => 'token', fn, noSleep);
    expect(await drive.readLibrary('lib')).toEqual({ format: 'x' });
    expect(await drive.readLibrary('lib')).toBeNull();
  });

  it('creates the library in the app folder, tagged', async () => {
    const { fn, calls } = fakeFetch([() => json({ files: [{ id: 'root' }] }), () => json({ id: 'lib' })]);
    const id = await new DriveClient(async () => 'token', fn, noSleep).writeLibrary({ a: 1 }, null);
    expect(id).toBe('lib');
    const { url, init } = calls[1];
    expect(init.method).toBe('POST');
    expect(url).toContain('uploadType=multipart');
    const body = await (init.body as Blob).text();
    expect(body).toContain(`"name":"${LIBRARY_NAME}"`);
    expect(body).toContain('"parents":["root"]');
    expect(body).toContain('"appProperties":{"roomScanner":"library"}');
    expect(body).toContain('"a": 1');
    const boundary = new Headers(init.headers).get('Content-Type')!.split('boundary=')[1];
    expect(body.endsWith(`--${boundary}--`)).toBe(true);
  });

  it('replaces the content of an existing library in place', async () => {
    const { fn, calls } = fakeFetch([() => json({ id: 'lib' })]);
    await new DriveClient(async () => 'token', fn, noSleep).writeLibrary({ a: 2 }, 'lib');
    expect(calls[0].init.method).toBe('PATCH');
    expect(calls[0].url).toContain('/files/lib?uploadType=multipart');
    expect(await (calls[0].init.body as Blob).text()).not.toContain('parents');
  });
});
