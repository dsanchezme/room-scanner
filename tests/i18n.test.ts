import { describe, expect, it } from 'vitest';
import { detectLocale, LOCALES, MESSAGES, t, tn } from '../src/i18n';

describe('i18n', () => {
  it('has every key translated in every locale', () => {
    const keys = Object.keys(MESSAGES.es).sort();
    for (const locale of LOCALES) {
      expect(Object.keys(MESSAGES[locale]).sort()).toEqual(keys);
      for (const key of keys) expect(MESSAGES[locale][key as keyof typeof MESSAGES.es].trim()).not.toBe('');
    }
  });

  it('uses the same placeholders in every locale', () => {
    const placeholders = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
    for (const key of Object.keys(MESSAGES.es) as (keyof typeof MESSAGES.es)[]) {
      expect(placeholders(MESSAGES.en[key])).toEqual(placeholders(MESSAGES.es[key]));
    }
  });

  it('never mixes the two languages', () => {
    // Spanish letters and punctuation have no place in English text.
    const spanishMarks = /[áéíóúñ¿¡]/i;
    // Common English words that would give away untranslated text in Spanish. Product names
    // (Room Scanner, Google Drive, Windows, NVIDIA, WebGL…) are proper names and allowed.
    const englishWords = /\b(the|and|of|to|with|engine|setup|inbox|models?|folder|file|photos?|failed)\b/i;
    for (const key of Object.keys(MESSAGES.es) as (keyof typeof MESSAGES.es)[]) {
      expect(MESSAGES.en[key], key).not.toMatch(spanishMarks);
      expect(MESSAGES.es[key].replace(/\{\w+\}/g, ''), key).not.toMatch(englishWords);
    }
  });

  it('fills placeholders', () => {
    expect(t('capture.dots', { done: 3, total: 22 }, 'es')).toBe('3 de 22 fotos');
    expect(t('capture.dots', { done: 3, total: 22 }, 'en')).toBe('3 of 22 photos');
  });

  it('leaves unknown placeholders visible instead of failing', () => {
    expect(t('capture.dots', { done: 3 }, 'en')).toBe('3 of {total} photos');
  });

  it('picks the singular variant for a count of 1', () => {
    expect(tn('projects.spaces', 1, {}, 'es')).toBe('1 espacio');
    expect(tn('projects.spaces', 3, {}, 'es')).toBe('3 espacios');
    expect(tn('projects.spaces', 0, {}, 'en')).toBe('0 spaces');
    // No ".one" variant: the plural text is used.
    expect(tn('projects.legend.new', 1, {}, 'en')).toBe('1 to capture');
  });

  it('defines every ".one" variant next to its plural', () => {
    for (const key of Object.keys(MESSAGES.es)) {
      if (key.endsWith('.one')) expect(Object.keys(MESSAGES.es)).toContain(key.slice(0, -4));
    }
  });

  it.each([
    [null, ['en-US', 'es'], 'en'],
    [null, ['es-CO'], 'es'],
    [null, ['fr-FR'], 'es'],
    ['en', ['es-CO'], 'en'],
    ['xx', ['en'], 'en'],
  ])('detectLocale(%s, %j) = %s', (stored, langs, expected) => {
    expect(detectLocale(stored, langs)).toBe(expected);
  });
});

describe('every UI string is used', () => {
  it('has no string that no code asks for', async () => {
    const { readdirSync, readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : [],
      );
    const code = [...files('src'), ...files('engine/src')]
      .filter((f) => !f.endsWith('i18n.ts'))
      .map((f) => readFileSync(f, 'utf8'))
      .join('\n');
    // Keys built at run time: `coach.${pattern}.${n}` and the like.
    const prefixes = [...code.matchAll(/`([a-zA-Z.]+)\.\$\{/g)].map((m) => `${m[1]}.`);
    const unused = Object.keys(MESSAGES.en).filter((key) => {
      const base = key.replace(/\.one$/, ''); // singular variants go with their plural (`tn`)
      return !code.includes(`'${base}'`) && !prefixes.some((p) => base.startsWith(p));
    });
    expect(unused).toEqual([]);
  });
});
