import { spawn } from 'node:child_process';
import { constants, setPriority } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { existsSync } from 'node:fs';
import type { EngineConfig } from './config';
import { JobError } from './jobs';
import type { Step } from './pipeline';

/**
 * Runs one pipeline step as a child process: lower priority so the PC stays usable, output
 * streamed line by line to the log and the progress parser, killed if the job is cancelled.
 */

export interface RunOptions {
  cwd: string;
  signal: AbortSignal;
  onLine: (line: string) => void;
  /** More folders to search for DLLs (the CUDA build of OpenMVS uses the CPU build's). */
  libraryDirs?: readonly string[];
}

/**
 * Executables to try for a step, in order. With a GPU, OpenMVS's CUDA build comes first and
 * the CPU build is the fallback (e.g. if the CUDA build cannot load on this PC).
 */
export function candidates(step: Step, config: EngineConfig, gpu: boolean): string[] {
  const exe = process.platform === 'win32' ? '.exe' : '';
  if (step.tool === 'colmap') return [config.colmap];
  const dirs = gpu && config.openmvsCuda ? [config.openmvsCuda, config.openmvs] : [config.openmvs];
  return dirs.map((dir) => join(dir, step.program + exe));
}

/** COLMAP's Windows build keeps its DLLs in `lib/` next to `bin/`; its .bat adds them to PATH. */
function envFor(executable: string, libraryDirs: readonly string[]): NodeJS.ProcessEnv {
  const bin = dirname(executable);
  const extra = [bin, join(bin, '..', 'lib'), ...libraryDirs].filter((d) => existsSync(d));
  const env = { ...process.env };
  const key = Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? 'PATH';
  env[key] = [...extra, env[key] ?? ''].join(delimiter);
  if (existsSync(join(bin, '..', 'plugins'))) env.QT_PLUGIN_PATH = join(bin, '..', 'plugins');
  return env;
}

export function runProgram(executable: string, args: readonly string[], options: RunOptions): Promise<void> {
  if (!existsSync(executable)) {
    return Promise.reject(new JobError('toolMissing', `Not installed: ${executable}`));
  }
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd: options.cwd,
      env: envFor(executable, options.libraryDirs ?? []),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    try {
      if (child.pid) setPriority(child.pid, constants.priority.PRIORITY_BELOW_NORMAL);
    } catch {
      // Not allowed on this system: run at normal priority.
    }
    const tail: string[] = [];
    const feed = (chunk: Buffer, carry: { rest: string }) => {
      const text = carry.rest + chunk.toString('utf8');
      const lines = text.split(/\r?\n|\r/);
      carry.rest = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        tail.push(line);
        if (tail.length > 30) tail.shift();
        options.onLine(line);
      }
    };
    const out = { rest: '' };
    const err = { rest: '' };
    child.stdout.on('data', (c: Buffer) => feed(c, out));
    child.stderr.on('data', (c: Buffer) => feed(c, err));
    const abort = () => child.kill();
    options.signal.addEventListener('abort', abort, { once: true });
    child.on('error', (error) => {
      options.signal.removeEventListener('abort', abort);
      reject(new JobError('toolFailed', `${executable}: ${error.message}`));
    });
    child.on('close', (code) => {
      options.signal.removeEventListener('abort', abort);
      if (options.signal.aborted) reject(new JobError('internal', 'Cancelled'));
      else if (code === 0) resolve();
      else reject(new JobError('toolFailed', `${executable} exited with ${code}\n${tail.join('\n')}`));
    });
  });
}
