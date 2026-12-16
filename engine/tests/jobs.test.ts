// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { JobError, JobQueue, newJob, type JobState, type JobStore, type Work } from '../src/jobs';

class MemoryStore implements JobStore {
  saved = new Map<string, JobState>();
  async list() {
    return [...this.saved.values()].map((j) => ({ ...j }));
  }
  async save(job: JobState) {
    this.saved.set(job.id, { ...job });
  }
  async remove(id: string) {
    this.saved.delete(id);
  }
}

const job = (id: string, at: number) =>
  newJob({ id, roomId: `room-${id}`, roomName: id, source: 'app', archive: '' }, new Date(at));

describe('JobQueue', () => {
  it('runs jobs one at a time, oldest first, and reports progress', async () => {
    const order: string[] = [];
    let running = 0;
    const work: Work = async (j, _signal, report) => {
      running++;
      expect(running).toBe(1);
      order.push(j.id);
      report.update({ phase: 'densify', progress: 0.5 });
      await new Promise((r) => setTimeout(r, 5));
      running--;
    };
    const store = new MemoryStore();
    const finished: string[] = [];
    const queue = new JobQueue(
      store,
      work,
      () => new Date(),
      (j) => finished.push(`${j.id}:${j.status}`),
    );
    await queue.add(job('b', 2));
    await queue.add(job('a', 1));
    await queue.drain();
    expect(order).toEqual(['b', 'a']); // b started at once; a waited
    expect(finished).toEqual(['b:done', 'a:done']);
    expect(store.saved.get('a')).toMatchObject({ status: 'done', progress: 1, phase: null });
  });

  it('records why a job failed', async () => {
    const queue = new JobQueue(new MemoryStore(), async () => {
      throw new JobError('reconstructionFailed', 'Only 2 photos placed');
    });
    await queue.add(job('x', 1));
    await queue.drain();
    expect(queue.get('x')).toMatchObject({
      status: 'failed',
      error: 'reconstructionFailed',
      detail: 'Only 2 photos placed',
    });
  });

  it('cancels a running job and removes a finished one', async () => {
    let aborted = false;
    const queue = new JobQueue(
      new MemoryStore(),
      (_j, signal) =>
        new Promise<void>((_resolve, reject) =>
          signal.addEventListener('abort', () => {
            aborted = true;
            reject(new JobError('internal', 'Cancelled'));
          }),
        ),
    );
    await queue.add(job('c', 1));
    await new Promise((r) => setTimeout(r, 0));
    expect(await queue.cancel('c')).toBe(true);
    await queue.drain();
    expect(aborted).toBe(true);
    expect(queue.get('c')?.status).toBe('cancelled');
    expect(await queue.cancel('c')).toBe(true);
    expect(queue.get('c')).toBeUndefined();
    expect(await queue.cancel('nope')).toBe(false);
  });

  it('marks jobs interrupted by an engine restart as failed', async () => {
    const store = new MemoryStore();
    await store.save({ ...job('r', 1), status: 'running' });
    const queue = new JobQueue(store, async () => {});
    await queue.load();
    expect(queue.get('r')).toMatchObject({ status: 'failed', error: 'interrupted' });
  });
});
