import { describe, expect, it } from 'vitest';
import { MEASURE_KEYS } from '../src/db';
import { drawingFor, measureDiagram } from '../src/diagrams';

describe('measureDiagram', () => {
  it.each(MEASURE_KEYS)('draws %s with exactly one highlighted dimension', (key) => {
    const svg = measureDiagram(key, 'label');
    expect(svg.match(/class="dg-hl"/g)).toHaveLength(1);
    expect(svg).toContain('aria-label="label"');
  });

  it('shows the other dimensions of the same drawing, dimmed', () => {
    expect(drawingFor('length')).toBe('plan');
    expect(measureDiagram('length', '').match(/class="dg-dim"/g)).toHaveLength(3); // width, diagonal, door
    expect(measureDiagram('height', '')).not.toContain('dg-dim');
  });
});
