import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadingLine, screenLoading, SCREEN_LOADING_DELAY_MS, withBusy, withBusyToast } from '../src/ui';

describe('loadingLine', () => {
  it('pairs a decorative spinner with text that screen readers hear', () => {
    document.body.innerHTML = loadingLine('Working <now>');
    const line = document.querySelector('.loading-line')!;
    expect(line.getAttribute('role')).toBe('status');
    expect(line.querySelector('.spinner')!.getAttribute('aria-hidden')).toBe('true');
    expect(line.textContent).toBe('Working <now>'); // escaped, not markup
  });
});

describe('withBusy', () => {
  it('shows a spinner and the text while the work runs, then restores the button', async () => {
    document.body.innerHTML = '<button>Save</button>';
    const button = document.querySelector('button')!;
    let release!: (value: number) => void;
    const pending = withBusy(button, 'Saving…', () => new Promise<number>((r) => (release = r)));

    expect(button.disabled).toBe(true);
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.querySelector('.spinner')).not.toBeNull();
    expect(button.textContent).toBe('Saving…');

    release(7);
    await expect(pending).resolves.toBe(7);
    expect(button.disabled).toBe(false);
    expect(button.hasAttribute('aria-busy')).toBe(false);
    expect(button.innerHTML).toBe('Save');
  });

  it('restores the button when the work fails, and passes the error on', async () => {
    document.body.innerHTML = '<button disabled>Send</button>';
    const button = document.querySelector('button')!;
    await expect(withBusy(button, 'Sending…', () => Promise.reject(new Error('offline')))).rejects.toThrow('offline');
    expect(button.textContent).toBe('Send');
    expect(button.disabled).toBe(true); // as it was before
    expect(button.classList.contains('busy')).toBe(false);
  });
});

describe('withBusyToast', () => {
  it('keeps a status toast up exactly while the work runs', async () => {
    document.body.innerHTML = '';
    let release!: () => void;
    const pending = withBusyToast('Deleting…', () => new Promise<void>((r) => (release = r)));
    const toast = document.querySelector('.busy-toast')!;
    expect(toast.getAttribute('role')).toBe('status');
    expect(toast.textContent).toBe('Deleting…');
    release();
    await pending;
    expect(document.querySelector('.busy-toast')).toBeNull();
  });
});

describe('screenLoading', () => {
  let app: HTMLElement;
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = '<div id="app"><p>Previous screen</p></div>';
    app = document.querySelector('#app')!;
  });
  afterEach(() => vi.useRealTimers());

  const loader = () => document.querySelector('.screen-loading');

  it('shows nothing for a screen that draws quickly', () => {
    const done = screenLoading(app);
    vi.advanceTimersByTime(SCREEN_LOADING_DELAY_MS - 1);
    done();
    vi.advanceTimersByTime(SCREEN_LOADING_DELAY_MS);
    expect(loader()).toBeNull();
  });

  it('shows a loader for a slow screen until it is done', () => {
    const done = screenLoading(app);
    vi.advanceTimersByTime(SCREEN_LOADING_DELAY_MS);
    expect(loader()?.getAttribute('aria-busy')).toBe('true');
    expect(loader()?.querySelector('.spinner')).not.toBeNull();
    done();
    expect(loader()).toBeNull();
  });

  it('goes away as soon as the screen draws, even if it keeps loading parts', async () => {
    screenLoading(app);
    vi.advanceTimersByTime(SCREEN_LOADING_DELAY_MS);
    expect(loader()).not.toBeNull();
    app.innerHTML = '<p>Next screen</p>';
    await Promise.resolve(); // mutation observers run as a microtask
    expect(loader()).toBeNull();
  });
});
