/**
 * What the engine shows in its own console window, in the user's language (Spanish or English,
 * never mixed). Technical messages go to `engine.log` in English, like the code. Pure.
 */

export type EngineLang = 'es' | 'en';

/** Spanish for any Spanish locale (`es`, `es-CO`, …), English otherwise. */
export function langOf(locale: string): EngineLang {
  return /^es\b/i.test(locale) ? 'es' : 'en';
}

export type GoogleState = 'connected' | 'notConnected' | 'notConfigured';

export interface ReadyInfo {
  version: string;
  port: number;
  gpu: string | null;
  inbox: string;
  google: GoogleState;
  /** The Google account the engine is connected to, when it knows it. */
  email?: string | null;
}

export interface Messages {
  /** The console window's title; also the Start menu entry's name. */
  title: string;
  ready(info: ReadyInfo): string;
  /** The engine's own Google Drive connection, on one line; also shown when it changes. */
  google(state: GoogleState, email?: string | null): string;
  alreadyRunning: string;
  /** Shown when something went wrong; the details are in the log file. */
  problem(log: string): string;
}

const es: Messages = {
  title: 'Motor de Room Scanner',
  ready: (i) =>
    [
      `Motor de Room Scanner ${i.version}`,
      `Escuchando solo en este PC: http://127.0.0.1:${i.port}`,
      `Página del motor (ábrela en el navegador): http://127.0.0.1:${i.port}/`,
      i.gpu ? `Procesa con la GPU ${i.gpu}.` : 'Procesa con el procesador (sin GPU NVIDIA).',
      `Carpeta de entrada: ${i.inbox}`,
      es.google(i.google, i.email),
      'Cierra esta ventana para detener el motor.',
    ].join('\n'),
  google: (state, email) =>
    state === 'connected'
      ? `Google Drive: conectado${email ? ` (${email})` : ''}; revisa las capturas nuevas cada 2 minutos.`
      : state === 'notConnected'
        ? 'Google Drive: sin conectar. Conéctalo en la página del motor o en la app: Ajustes › Motor del PC › Conectar el motor a Google.'
        : 'Google Drive: no disponible en esta versión.',
  alreadyRunning: 'El motor de Room Scanner ya está abierto. Esta ventana se cerrará.',
  problem: (log) => `Hubo un problema. Los detalles están en ${log}`,
};

const en: Messages = {
  title: 'Room Scanner engine',
  ready: (i) =>
    [
      `Room Scanner engine ${i.version}`,
      `Listening on this PC only: http://127.0.0.1:${i.port}`,
      `Engine page (open it in your browser): http://127.0.0.1:${i.port}/`,
      i.gpu ? `Processing with the ${i.gpu} GPU.` : 'Processing with the processor (no NVIDIA GPU).',
      `Inbox folder: ${i.inbox}`,
      en.google(i.google, i.email),
      'Close this window to stop the engine.',
    ].join('\n'),
  google: (state, email) =>
    state === 'connected'
      ? `Google Drive: connected${email ? ` (${email})` : ''}; checks for new captures every 2 minutes.`
      : state === 'notConnected'
        ? 'Google Drive: not connected. Connect it on the engine page or in the app: Settings › PC engine › Connect the engine to Google.'
        : 'Google Drive: not available in this build.',
  alreadyRunning: 'The Room Scanner engine is already open. This window will close.',
  problem: (log) => `Something went wrong. The details are in ${log}`,
};

export const MESSAGES: Record<EngineLang, Messages> = { es, en };
