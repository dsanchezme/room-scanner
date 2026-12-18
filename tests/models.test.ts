/// <reference types="node" />
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const notice = readFileSync('public/models/NOTICE.md', 'utf8');

describe('bundled models', () => {
  it.each(['u2netp.onnx', 'magic_touch.tflite', 'efficientdet_lite0.tflite', 'hand_landmarker.task'])(
    '%s is the exact file its notice names',
    (file) => {
      const section = notice.slice(notice.indexOf(`## ${file}`));
      const expected = /SHA-256:\*\* `([0-9a-f]{64})`/.exec(section)?.[1];
      const actual = createHash('sha256')
        .update(readFileSync(`public/models/${file}`))
        .digest('hex');
      expect(actual).toBe(expected);
    },
  );

  it('pins the MediaPipe version that sends nothing to Google', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { dependencies: Record<string, string> };
    expect(pkg.dependencies['@mediapipe/tasks-vision']).toBe('0.10.35');
    const bundle = readFileSync('node_modules/@mediapipe/tasks-vision/vision_bundle.mjs', 'utf8');
    expect(bundle).not.toMatch(/https?:\/\/[a-z.]*googleapis\.com/);
  });
});
