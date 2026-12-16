// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TOOLS, assetDigest, filesSection, nodeZipFromShasums, pickAsset, shasums } from '../installer/plan';
import { findTools, resolveConfig } from '../src/config';
import { MESSAGES, langOf } from '../src/messages';

const HASH = 'a'.repeat(64);
const asset = (name: string, repo = 'colmap/colmap', tag = '4.1.1') => ({
  name,
  size: 1234,
  browser_download_url: `https://github.com/${repo}/releases/download/${tag}/${name}`,
  digest: `sha256:${HASH}`,
});

describe('setup build plan', () => {
  it('picks each tool from its release and rejects other hosts', () => {
    const colmap = TOOLS.find((t) => t.id === 'colmap-cuda')!;
    const assets = [asset('colmap-x64-windows-nocuda.zip'), asset('colmap-x64-windows-cuda.zip'), asset('source.zip')];
    expect(pickAsset(colmap, assets).name).toBe('colmap-x64-windows-cuda.zip');
    expect(() => pickAsset(colmap, [asset('source.zip')])).toThrow(/no asset matches/);
    expect(() =>
      pickAsset(colmap, [{ ...asset('colmap-x64-windows-cuda.zip'), browser_download_url: 'https://evil.test/x.zip' }]),
    ).toThrow(/unexpected download URL/);
  });

  it('reads GitHub digests only when they are SHA-256', () => {
    expect(assetDigest(asset('a.zip'))).toBe(HASH);
    expect(assetDigest({ ...asset('a.zip'), digest: null })).toBeNull();
    expect(assetDigest({ ...asset('a.zip'), digest: 'md5:abc' })).toBeNull();
  });

  it('finds the Windows x64 zip in Node.js SHASUMS', () => {
    const text = `${'b'.repeat(64)}  node-v22.24.0-x64.msi\n${HASH}  node-v22.24.0-win-x64.zip\n${'c'.repeat(64)}  node-v22.24.0-win-x64.7z\n`;
    expect(nodeZipFromShasums(text)).toEqual({ name: 'node-v22.24.0-win-x64.zip', sha256: HASH });
    expect(() => nodeZipFromShasums('nothing')).toThrow();
  });

  it('writes pinned, checked, task-bound downloads for Inno Setup', () => {
    const tool = TOOLS.find((t) => t.id === 'colmap-cpu')!;
    const always = TOOLS.find((t) => t.id === 'openmvs')!;
    const text = filesSection([
      {
        tool,
        name: 'c.zip',
        url: 'https://github.com/colmap/colmap/releases/download/4.1.1/c.zip',
        size: 10,
        sha256: HASH,
      },
      { tool: always, name: 'o.zip', url: 'https://github.com/x/o.zip', size: 20, sha256: HASH },
    ]);
    const lines = text.trim().split('\r\n');
    expect(lines[1]).toBe('[Files]');
    expect(lines[2]).toBe(
      `Source: "https://github.com/colmap/colmap/releases/download/4.1.1/c.zip"; DestName: "c.zip"; DestDir: "{app}\\tools\\colmap"; ExternalSize: 10; Hash: "${HASH}"; Flags: external download extractarchive recursesubdirs createallsubdirs ignoreversion; Tasks: not gpu`,
    );
    expect(lines[3]).not.toContain('Tasks:');
    expect(() => filesSection([{ tool, name: 'c', url: 'u', size: 1, sha256: 'nope' }])).toThrow(/SHA-256/);
    expect(() => filesSection([{ tool, name: 'c', url: 'u', size: 0, sha256: HASH }])).toThrow(/size/);
  });

  it('writes SHA256SUMS in sha256sum format', () => {
    expect(shasums([{ name: 'Setup.exe', sha256: HASH }])).toBe(`${HASH}  Setup.exe\n`);
  });
});

describe('the setup script', () => {
  const iss = readFileSync(join(import.meta.dirname, '..', 'installer', 'room-scanner-engine.iss'), 'utf8');

  it('runs no scripts and hides nothing', () => {
    // Comments and the clean-up of the old script installer's files may name them.
    const code = iss
      .replace(/\[InstallDelete\][\s\S]*?(?=\n\[)/, '')
      .split('\n')
      .filter((line) => !line.trim().startsWith(';'))
      .join('\n');
    expect(code).toContain('[Files]');
    expect(code).not.toMatch(/powershell|\.cmd\b|\.bat\b|\.vbs|wscript|cscript|ExecutionPolicy|runhidden/i);
  });

  it('installs per user and makes autostart opt-in', () => {
    expect(iss).toMatch(/^PrivilegesRequired=lowest$/m);
    expect(iss).toMatch(/^Name: "autostart";.*Flags: unchecked$/m);
    expect(iss).toMatch(/^Name: "\{autostartup\}.*Tasks: autostart$/m);
  });
});

describe('tool discovery', () => {
  it('finds the programs the setup unpacked, whatever the folders inside', () => {
    const files = [
      'colmap\\COLMAP-4.1.1-windows-cuda\\bin\\colmap.exe',
      'colmap\\COLMAP-4.1.1-windows-cuda\\COLMAP.bat',
      'openmvs\\OpenMVS_Windows_x64\\DensifyPointCloud.exe',
      'openmvs-cuda\\DensifyPointCloud.exe',
    ];
    expect(findTools('C:\\E\\tools', files)).toEqual({
      colmap: 'C:\\E\\tools\\colmap\\COLMAP-4.1.1-windows-cuda\\bin\\colmap.exe',
      openmvs: 'C:\\E\\tools\\openmvs\\OpenMVS_Windows_x64',
      openmvsCuda: 'C:\\E\\tools\\openmvs-cuda',
    });
    expect(findTools('/t', [], '/')).toEqual({});
  });

  it('lets config.json override what was found', () => {
    const env = { platform: 'win32', home: 'C:\\Users\\d' };
    const found = { colmap: 'C:\\found\\colmap.exe', openmvs: 'C:\\found\\mvs', openmvsCuda: 'C:\\found\\cuda' };
    const config = resolveConfig({ device: 'cpu' }, env, found);
    expect(config).toMatchObject({ ...found, device: 'cpu' });
    expect(resolveConfig({ colmap: 'D:\\c.exe' }, env, found).colmap).toBe('D:\\c.exe');
    expect(resolveConfig(null, env).openmvsCuda).toBeNull();
  });
});

describe('console messages', () => {
  it('picks Spanish for any Spanish locale and English otherwise', () => {
    expect(langOf('es-CO')).toBe('es');
    expect(langOf('es')).toBe('es');
    expect(langOf('en-US')).toBe('en');
    expect(langOf('estonian')).toBe('en');
  });

  it('says the same things in each language, without the other one', () => {
    const info = { version: '1.0.0', port: 47613, gpu: null, inbox: 'C:\\In', google: 'connected' as const };
    const es = MESSAGES.es.ready(info);
    const en = MESSAGES.en.ready(info);
    expect(es.split('\n')).toHaveLength(en.split('\n').length);
    expect(es).toMatch(/Cierra esta ventana/);
    expect(es).not.toMatch(/\b(the|engine|close|window)\b/i);
    expect(en).not.toMatch(/\b(el|motor|ventana|cierra)\b/i);
    expect(MESSAGES.es.title).toBe('Motor de Room Scanner');
  });

  it('tells where to connect Google, with the names the app shows', () => {
    expect(MESSAGES.es.google('notConnected')).toMatch(/Ajustes › Motor del PC › Conectar el motor a Google/);
    expect(MESSAGES.en.google('notConnected')).toMatch(/Settings › PC engine › Connect the engine to Google/);
    expect(MESSAGES.en.google('connected', 'ana@example.com')).toMatch(/connected \(ana@example\.com\)/);
    expect(MESSAGES.en.google('connected', null)).not.toMatch(/\(/);
  });
});
