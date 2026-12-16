import { DEFAULT_PORT } from './http-policy';
import type { EngineLang } from './messages';

/**
 * The engine's Google OAuth client ("Desktop app" type), set at build time from
 * `ENGINE_GOOGLE_CLIENT_ID` (`.env.production`) and `ENGINE_GOOGLE_CLIENT_SECRET` (the build
 * environment, never a committed file; see `engine/vite.config.ts`). Empty: the engine has no Google sign-in.
 */
declare const __GOOGLE_CLIENT_ID__: string | undefined;
declare const __GOOGLE_CLIENT_SECRET__: string | undefined;
const BUILT_CLIENT_ID = typeof __GOOGLE_CLIENT_ID__ === 'string' ? __GOOGLE_CLIENT_ID__ : '';
const BUILT_CLIENT_SECRET = typeof __GOOGLE_CLIENT_SECRET__ === 'string' ? __GOOGLE_CLIENT_SECRET__ : '';

/**
 * Engine settings. The tools are found in the install folder (`findTools`); an optional
 * `config.json` next to the engine overrides anything; everything else has defaults. Pure: the environment is passed in.
 */

export interface EngineConfig {
  port: number;
  /** `colmap.exe` (or `colmap` on Linux/macOS). */
  colmap: string;
  /** Folder with the OpenMVS apps (CPU build). */
  openmvs: string;
  /** Optional folder with the CUDA build of OpenMVS, tried first when a GPU is present. */
  openmvsCuda: string | null;
  /** `auto` uses an NVIDIA GPU when one is found; `cpu` never does. */
  device: 'auto' | 'cpu';
  /** Jobs, logs and results. */
  dataDir: string;
  /** Captures dropped here (e.g. synced by Google Drive for desktop) are processed on their own. */
  inboxDir: string;
  /** Finished models from the inbox are written here. */
  modelsDir: string;
  /** Extra origins allowed to use the API, for self-hosted copies of the app. */
  origins: string[];
  /** Keep a finished job's work files (photos, sparse and dense models) to look into problems. */
  keepWork: boolean;
  /** Google OAuth "Desktop app" client, for processing Drive captures on its own. */
  googleClientId: string;
  googleClientSecret: string;
}

export interface Environment {
  platform: string;
  home: string;
  localAppData?: string;
  /** The user's language, which names the user-facing folders. English by default. */
  lang?: EngineLang;
}

/**
 * Names of the folders the user sees in Documents\Room Scanner, in the setup's language, so a
 * Spanish install never shows English folder names (and the other way round).
 */
export const FOLDER_NAMES: Record<EngineLang, { inbox: string; models: string }> = {
  es: { inbox: 'Entrada', models: 'Modelos' },
  en: { inbox: 'Inbox', models: 'Models' },
};

/** The language the setup's shortcuts pass on the command line (`--lang=es`), or null without a valid one. */
export function languageFromArgs(args: readonly string[]): EngineLang | null {
  const value = args.find((a) => a.startsWith('--lang='))?.slice('--lang='.length);
  return value === 'es' || value === 'en' ? value : null;
}

export function defaultConfig(env: Environment): EngineConfig {
  const win = env.platform === 'win32';
  const sep = win ? '\\' : '/';
  const appDir = win
    ? `${env.localAppData ?? `${env.home}\\AppData\\Local`}\\RoomScanner`
    : `${env.home}/.room-scanner`;
  const docs = `${env.home}${sep}Documents${sep}Room Scanner`;
  const folders = FOLDER_NAMES[env.lang ?? 'en'];
  return {
    port: DEFAULT_PORT,
    colmap: win ? `${appDir}\\colmap\\bin\\colmap.exe` : 'colmap',
    openmvs: win ? `${appDir}\\openmvs` : '/usr/local/bin/OpenMVS',
    openmvsCuda: null,
    device: 'auto',
    dataDir: `${appDir}${sep}data`,
    inboxDir: `${docs}${sep}${folders.inbox}`,
    modelsDir: `${docs}${sep}${folders.models}`,
    origins: [],
    keepWork: false,
    googleClientId: BUILT_CLIENT_ID,
    googleClientSecret: BUILT_CLIENT_SECRET,
  };
}

/** Tool locations found in the engine's install folder (see `findTools`). */
export interface FoundTools {
  colmap?: string;
  openmvs?: string;
  openmvsCuda?: string;
}

/**
 * The Windows setup unpacks each tool's official archive as is into `<install>\tools\colmap`,
 * `tools\openmvs` and (with a GPU) `tools\openmvs-cuda`; the folders inside differ between
 * releases, so the engine looks for the programs. `files` are paths relative to `toolsDir`, with
 * either separator. Pure.
 */
export function findTools(toolsDir: string, files: readonly string[], sep = '\\'): FoundTools {
  const parts = files.map((f) => f.split(/[\\/]/)).sort((a, b) => a.length - b.length);
  const find = (folder: string, name: string) =>
    parts.find((p) => p[0].toLowerCase() === folder && p[p.length - 1].toLowerCase() === name.toLowerCase());
  const full = (p: string[]) => [toolsDir, ...p].join(sep);
  const found: FoundTools = {};
  const colmap = find('colmap', 'colmap.exe');
  if (colmap) found.colmap = full(colmap);
  const openmvs = find('openmvs', 'DensifyPointCloud.exe');
  if (openmvs) found.openmvs = full(openmvs.slice(0, -1));
  const cuda = find('openmvs-cuda', 'DensifyPointCloud.exe');
  if (cuda) found.openmvsCuda = full(cuda.slice(0, -1));
  return found;
}

/**
 * Defaults, then the tools found in the install folder, then the valid fields of a parsed
 * `config.json` (invalid ones are ignored).
 */
export function resolveConfig(raw: unknown, env: Environment, found: FoundTools = {}): EngineConfig {
  const config = defaultConfig(env);
  if (found.colmap) config.colmap = found.colmap;
  if (found.openmvs) config.openmvs = found.openmvs;
  config.openmvsCuda = found.openmvsCuda ?? null;
  if (typeof raw !== 'object' || raw === null) return config;
  const r = raw as Record<string, unknown>;
  const str = (k: keyof EngineConfig) => (typeof r[k] === 'string' && r[k] ? (r[k] as string) : null);
  if (Number.isInteger(r.port) && (r.port as number) > 1023 && (r.port as number) < 65536)
    config.port = r.port as number;
  for (const key of [
    'colmap',
    'openmvs',
    'dataDir',
    'inboxDir',
    'modelsDir',
    'googleClientId',
    'googleClientSecret',
  ] as const) {
    config[key] = str(key) ?? config[key];
  }
  config.openmvsCuda = str('openmvsCuda') ?? config.openmvsCuda;
  if (r.device === 'cpu' || r.device === 'auto') config.device = r.device;
  if (typeof r.keepWork === 'boolean') config.keepWork = r.keepWork;
  if (Array.isArray(r.origins)) {
    config.origins = r.origins.filter((o): o is string => typeof o === 'string' && /^https?:\/\/[^/]+$/.test(o));
  }
  return config;
}
