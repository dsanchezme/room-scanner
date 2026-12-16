import { execFile } from 'node:child_process';
import { appendFileSync, statSync, writeFileSync } from 'node:fs';
import { copyFile, mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { readCaptureInfo } from './archive';
import { findTools, languageFromArgs, resolveConfig, type EngineConfig } from './config';
import { DriveClient } from '../../src/drive';
import { DriveSync } from './drive-sync';
import { GoogleAuth } from './google-oauth';
import { parseNvidiaSmi, pickGpu } from './gpu';
import { modelNameFor, readyFiles, type Snapshot } from './inbox';
import { JobQueue, newJob, type JobState } from './jobs';
import { createWork } from './process';
import { startServer } from './server';
import { FileFailureStore, FileGrantStore, FileJobStore } from './store';
import { ENGINE_VERSION } from './version';
import { MESSAGES, langOf, type EngineLang, type GoogleState, type Messages } from './messages';

/**
 * Room Scanner PC engine. Runs in its own console window, titled in the user's language (started
 * from the Start menu, or at sign-in if the user chose that in setup); closing the window stops
 * it. It serves the local API for the app and watches the inbox folder. By hand: `node engine.mjs`.
 */

const INBOX_INTERVAL_MS = 15_000;
/** How often the engine looks in Drive for new captures, once connected to Google. */
const DRIVE_INTERVAL_MS = 2 * 60 * 1000;

async function loadConfig(lang: EngineLang): Promise<EngineConfig> {
  const here = dirname(fileURLToPath(import.meta.url));
  const toolsDir = join(here, 'tools');
  let tools: string[] = [];
  try {
    tools = await readdir(toolsDir, { recursive: true });
  } catch {
    // No tools folder: not the Windows setup's layout (development or a manual install).
  }
  let raw: unknown = null;
  try {
    raw = JSON.parse(await readFile(join(here, 'config.json'), 'utf8'));
  } catch {
    // No config.json: defaults (development or a manual install).
  }
  return resolveConfig(
    raw,
    {
      platform: process.platform,
      home: homedir(),
      localAppData: process.env.LOCALAPPDATA,
      lang,
    },
    findTools(toolsDir, tools, sep),
  );
}

async function detectGpu(config: EngineConfig): Promise<string | null> {
  try {
    const { stdout } = await promisify(execFile)(
      'nvidia-smi',
      ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'],
      { timeout: 10_000 },
    );
    return pickGpu(parseNvidiaSmi(stdout), config.device)?.name ?? null;
  } catch {
    return null; // no NVIDIA driver: CPU
  }
}

/** Moves a file, copying when it sits on another drive (e.g. the Google Drive letter). */
async function move(from: string, to: string) {
  try {
    await rename(from, to);
  } catch {
    await copyFile(from, to);
    await unlink(from);
  }
}

function watchInbox(config: EngineConfig, queue: JobQueue, store: FileJobStore) {
  let snapshot: Snapshot = new Map();
  const look = async () => {
    await mkdir(config.inboxDir, { recursive: true });
    const listing = [];
    for (const name of await readdir(config.inboxDir)) {
      try {
        const s = await stat(join(config.inboxDir, name));
        if (s.isFile()) listing.push({ name, size: s.size, mtimeMs: s.mtimeMs });
      } catch {
        // Removed while listing.
      }
    }
    const { ready, next } = readyFiles(snapshot, listing);
    snapshot = next;
    for (const name of ready) {
      const id = randomUUID();
      const dir = store.dir(id);
      await mkdir(dir, { recursive: true });
      const zipPath = join(dir, 'capture.zip');
      await move(join(config.inboxDir, name), zipPath);
      snapshot.delete(name);
      let job: JobState;
      try {
        const capture = readCaptureInfo(await readFile(zipPath));
        job = newJob({ id, roomId: capture.roomId, roomName: capture.roomName, source: 'inbox', archive: name });
      } catch (error) {
        console.error(`Skipping ${name}: ${(error as Error).message}`);
        job = newJob({ id, roomId: 'unknown', roomName: name, source: 'inbox', archive: name });
        Object.assign(job, { status: 'failed', error: 'badArchive', detail: (error as Error).message });
      }
      await queue.add(job);
    }
  };
  const loop = () =>
    look()
      .catch((error) => console.error('Inbox check failed', error))
      .finally(() => setTimeout(loop, INBOX_INTERVAL_MS));
  loop();
}

/** Text for the user, in the console window. */
function say(text: string) {
  process.stdout.write(`${text}\n`);
}

/**
 * Technical messages (`console.warn` / `console.error`, in English) go to `<dataDir>/engine.log`
 * only, so the window stays in the user's language; the window gets a short note in that
 * language pointing to the log, at most once a minute.
 */
function logToFile(dataDir: string, messages: Messages) {
  const file = join(dataDir, 'engine.log');
  try {
    if (statSync(file).size > 5 * 1024 ** 2) writeFileSync(file, ''); // keep it small
  } catch {
    // No log yet.
  }
  let lastNote = 0;
  /* eslint-disable no-console -- replaces console.warn and console.error */
  for (const level of ['warn', 'error'] as const) {
    console[level] = (...args: unknown[]) => {
      try {
        const text = args.map((a) => (a instanceof Error ? (a.stack ?? a.message) : String(a))).join(' ');
        appendFileSync(file, `${new Date().toISOString()} ${level} ${text}\n`);
      } catch {
        // Logging must never stop the engine.
      }
      if (level === 'error' && Date.now() - lastNote > 60_000) {
        lastNote = Date.now();
        say(messages.problem(file));
      }
    };
  }
  /* eslint-enable no-console */
}

/** Automatic processing of Drive captures with the engine's own Google sign-in. */
function createSync(config: EngineConfig, queue: JobQueue, store: FileJobStore, google: GoogleAuth) {
  const failures = new FileFailureStore(config.dataDir);
  const sync = new DriveSync({
    connected: () => google.connected,
    drive: () => new DriveClient(() => google.accessToken()),
    busy: () => queue.busy,
    enqueue: async (capture, archive) => {
      const id = randomUUID();
      await mkdir(store.dir(id), { recursive: true });
      await writeFile(join(store.dir(id), 'capture.zip'), archive);
      const info = readCaptureInfo(archive);
      await queue.add(
        newJob({ id, roomId: info.roomId, roomName: info.roomName, source: 'drive', archive: capture.name }),
      );
      return id;
    },
    readModel: async (jobId) => new Uint8Array(await readFile(store.modelPath(jobId))),
    loadFailures: () => failures.load(),
    saveFailures: (keys) => failures.save(keys),
  });
  let timer: ReturnType<typeof setTimeout> | null = null;
  const look = () => {
    if (timer) clearTimeout(timer);
    sync
      .tick()
      .catch((error) => console.error('Drive check failed', error))
      .finally(() => (timer = setTimeout(look, DRIVE_INTERVAL_MS)));
  };
  return { sync, look };
}

async function main() {
  // The setup's language (--lang) wins; by hand, the system's. Window and folders share it.
  const lang = languageFromArgs(process.argv.slice(2)) ?? langOf(Intl.DateTimeFormat().resolvedOptions().locale);
  const messages = MESSAGES[lang];
  process.title = messages.title; // the console window's title
  const config = await loadConfig(lang);
  await mkdir(config.dataDir, { recursive: true });
  logToFile(config.dataDir, messages);
  const gpuName = await detectGpu(config);
  const store = new FileJobStore(config.dataDir);
  const google = new GoogleAuth(
    { clientId: config.googleClientId, clientSecret: config.googleClientSecret },
    new FileGrantStore(config.dataDir),
  );
  await google.load();
  let drive: ReturnType<typeof createSync> | null = null;
  const queue = new JobQueue(store, createWork(config, store, gpuName !== null), undefined, (job) => {
    if (job.source === 'drive' && drive) {
      void drive.sync
        .finished(job)
        .catch((error) => console.error('Could not save the model to Drive', error))
        .finally(() => drive?.look()); // more captures may be waiting
    }
    if (job.source !== 'inbox' || job.status !== 'done') return;
    void mkdir(config.modelsDir, { recursive: true })
      .then(() => copyFile(store.modelPath(job.id), join(config.modelsDir, modelNameFor(basename(job.archive)))))
      .catch((error) => console.error('Could not copy the model to the models folder', error));
  });
  await queue.load();
  drive = createSync(config, queue, store, google);
  const sync = drive.sync;
  const look = drive.look;
  try {
    await startServer({
      config,
      queue,
      store,
      gpuName,
      google,
      sync: { lastError: () => sync.lastError, kick: look },
      lang,
      onGoogleChange: () => say(messages.google(googleState(google), google.status().email)),
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') {
      console.warn(`Port ${config.port} is in use: the engine is probably already running.`);
      say(messages.alreadyRunning);
      setTimeout(() => process.exit(0), 5000); // long enough to read
    }
    throw error;
  }
  watchInbox(config, queue, store);
  look();
  say(
    messages.ready({
      version: ENGINE_VERSION,
      port: config.port,
      gpu: gpuName,
      inbox: config.inboxDir,
      google: googleState(google),
      email: google.status().email,
    }),
  );
  console.warn(
    `Room Scanner engine ${ENGINE_VERSION} on http://127.0.0.1:${config.port} (${gpuName ? `GPU: ${gpuName}` : 'CPU'}); inbox: ${config.inboxDir}; Google: ${google.connected ? 'connected' : google.configured ? 'not connected' : 'not configured'}`,
  );
}

function googleState(google: GoogleAuth): GoogleState {
  return google.connected ? 'connected' : google.configured ? 'notConnected' : 'notConfigured';
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
