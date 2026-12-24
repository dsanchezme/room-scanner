import { beforeEach, describe, expect, it, vi } from 'vitest';

/** Stand-ins for Google and the upload: the test decides what works. */
const fake = vi.hoisted(() => ({
  token: true,
  popup: true,
  ok: true,
  shots: [] as { takenAt: number }[],
  uploaded: [] as string[],
  onToken: () => {},
}));

vi.mock('../src/google-auth', () => ({
  isGoogleConfigured: () => true,
  wantsGoogle: () => true,
  hasToken: () => fake.token,
  onToken: (listener: () => void) => (fake.onToken = listener),
  getAccessToken: async () => {
    if (!fake.popup) throw new Error('popup closed');
    fake.token = true;
    return 'test';
  },
}));
vi.mock('../src/db', () => ({
  getRoom: async (id: string) => (id === 'gone' ? undefined : { id, name: 'Test room' }),
  listShots: async () => fake.shots,
}));
vi.mock('../src/views/upload-status', async () => {
  const { pendingUpload } = await import('../src/views/pending-saves');
  return {
    startDriveUpload: async (room: { id: string }) => {
      const saved = pendingUpload(room.id);
      fake.uploaded.push(room.id);
      if (fake.ok) saved();
      return fake.ok;
    },
  };
});

const { autoSaveAfterCapture, setAutoSave, startAutoSave } = await import('../src/views/auto-save');
const { keepPending, readPending } = await import('../src/views/pending-saves');
startAutoSave();

beforeEach(() => {
  localStorage.clear();
  document.body.innerHTML = '';
  Object.assign(fake, { token: true, popup: true, ok: true, shots: [], uploaded: [] });
  setAutoSave(true);
});

const capture = async (id = 'room') => {
  const ended = await autoSaveAfterCapture(id);
  fake.shots = [...fake.shots, { takenAt: 100 + fake.shots.length }];
  await ended();
};

describe('saving a capture when it ends', () => {
  it('uploads it, once', async () => {
    await capture();
    expect(fake.uploaded).toEqual(['room']);
    expect(readPending()).toEqual({});
  });

  it('does nothing when it is off or there are no new photos', async () => {
    setAutoSave(false);
    await capture();
    setAutoSave(true);
    await (
      await autoSaveAfterCapture('room')
    )();
    expect(fake.uploaded).toEqual([]);
  });

  it("asks Google again when its permission ran out, and waits if that doesn't work", async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    fake.token = false;
    await capture('first');
    expect(fake.uploaded).toEqual(['first']);

    Object.assign(fake, { token: false, popup: false });
    await capture('second');
    expect(fake.uploaded).toEqual(['first']);
    expect(Object.keys(readPending())).toEqual(['second']);

    fake.token = true;
    fake.onToken();
    await vi.waitFor(() => expect(fake.uploaded).toEqual(['first', 'second']));
    expect(readPending()).toEqual({});
  });

  it('keeps a failed upload for later without trying it over and over', async () => {
    fake.ok = false;
    await capture();
    expect(fake.uploaded).toEqual(['room']);
    expect(Object.keys(readPending())).toEqual(['room']);
    fake.ok = true;
    dispatchEvent(new Event('online'));
    await vi.waitFor(() => expect(readPending()).toEqual({}));
  });

  it('forgets a space deleted while it waited', async () => {
    keepPending({ gone: 5 });
    await capture();
    expect(fake.uploaded).toEqual(['room']);
    expect(readPending()).toEqual({});
  });
});
