import { describe, expect, it, vi } from 'vitest';
import type { DriveCapture, DriveModel } from '../src/drive';
import { EngineClient, EngineError, ENGINE_URL, engineFolders } from '../src/engine-client';
import { captureKey, capturesToProcess, PcRunTracker, runProgress } from '../src/pc-queue';

const capture = (roomId: string, modifiedTime: string, id = `z-${roomId}-${modifiedTime}`): DriveCapture => ({
  id,
  name: `capture-${roomId}.zip`,
  roomId,
  parents: ['folder'],
  modifiedTime,
  size: 100,
});
const model = (roomId: string, captureModifiedTime: string): DriveModel => ({
  id: `m-${roomId}`,
  name: `${roomId}.glb`,
  roomId,
  captureModifiedTime,
  modifiedTime: '2026-12-16T10:00:00Z',
  size: 10,
});

describe('capturesToProcess', () => {
  it('picks captures without a model from their latest upload, oldest first', () => {
    const todo = capturesToProcess(
      [
        capture('a', '2026-12-15T10:00:00Z'),
        capture('b', '2026-12-14T10:00:00Z'),
        capture('c', '2026-12-13T10:00:00Z'),
        capture('d', '2026-12-16T09:00:00Z'),
      ],
      [model('a', '2026-12-15T10:00:00Z'), model('d', '2026-12-10T00:00:00Z')],
    );
    expect(todo.map((c) => c.roomId)).toEqual(['c', 'b', 'd']);
  });

  it('skips captures that failed before', () => {
    const c = capture('a', '2026-12-15T10:00:00Z');
    expect(capturesToProcess([c], [], new Set([captureKey(c)]))).toEqual([]);
  });
});

describe('PcRunTracker', () => {
  it('follows a run through its phases and refuses a second one', () => {
    const tracker = new PcRunTracker();
    const seen: string[] = [];
    tracker.subscribe((run) => seen.push(run.phase));
    expect(tracker.begin('r', 'Office')).toBe(true);
    expect(tracker.begin('r', 'Office')).toBe(false);
    tracker.update('r', 'process', 0.5, 'densify');
    expect(tracker.get('r')).toMatchObject({ enginePhase: 'densify', progress: runProgress('process', 0.5) });
    tracker.finish('r');
    tracker.update('r', 'save'); // ignored once finished
    expect(seen).toEqual(['download', 'process', 'done']);
    expect(tracker.begin('r', 'Office')).toBe(true);
    tracker.fail('r', 'badArchive');
    expect(tracker.active()).toEqual([]);
    expect(tracker.get('r')?.error).toBe('badArchive');
  });

  it('spreads progress over the phases', () => {
    expect(runProgress('download', 0)).toBe(0);
    expect(runProgress('process', 1)).toBeCloseTo(0.95);
    expect(runProgress('done', 0)).toBe(1);
  });
});

describe('EngineClient', () => {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  it('declares the loopback target and reads health', async () => {
    const fetchFn = vi.fn(async () =>
      json({
        app: 'room-scanner-engine',
        version: '0.1.0',
        gpu: null,
        tools: { colmap: true, openmvs: true },
        busy: false,
      }),
    );
    const health = await new EngineClient(fetchFn as unknown as typeof fetch).health();
    expect(health.version).toBe('0.1.0');
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit & { targetAddressSpace?: string }];
    expect(url).toBe(`${ENGINE_URL}/health`);
    expect(init.targetAddressSpace).toBe('loopback');
  });

  it('names the folders the engine reports, and the English ones of engines before 0.4', () => {
    expect(engineFolders({ folders: { inbox: 'Entrada', models: 'Modelos' } })).toEqual({
      inbox: 'Entrada',
      models: 'Modelos',
    });
    expect(engineFolders({})).toEqual({ inbox: 'Inbox', models: 'Models' });
  });

  it('turns network failures and error bodies into EngineError', async () => {
    const offline = new EngineClient((async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch);
    await expect(offline.health()).rejects.toMatchObject({ status: 0 });
    const bad = new EngineClient((async () => json({ error: 'badArchive' }, 400)) as unknown as typeof fetch);
    await expect(bad.submit(new Blob(['x']))).rejects.toEqual(
      new EngineError('Engine request failed (400)', 400, 'badArchive'),
    );
  });

  it('polls a job until it ends', async () => {
    const states = ['queued', 'running', 'done'];
    const client = new EngineClient((async () => json({ id: 'j', status: states.shift() })) as unknown as typeof fetch);
    const seen: string[] = [];
    const final = await client.waitFor(
      'j',
      (j) => seen.push(j.status),
      () => Promise.resolve(),
    );
    expect(final.status).toBe('done');
    expect(seen).toEqual(['queued', 'running', 'done']);
  });

  it('gives up polling after the engine stays unreachable', async () => {
    const client = new EngineClient((async () => {
      throw new TypeError('down');
    }) as unknown as typeof fetch);
    await expect(
      client.waitFor(
        'j',
        () => {},
        () => Promise.resolve(),
      ),
    ).rejects.toBeInstanceOf(EngineError);
  });
});
