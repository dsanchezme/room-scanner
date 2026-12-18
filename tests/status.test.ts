import { describe, expect, it } from 'vitest';
import {
  captureProgress,
  filledSteps,
  firstPendingIndex,
  groupByFloor,
  MIN_SHOTS_PER_PLACE,
  nextStep,
  resumeCandidate,
  spaceStatus,
  statusCounts,
  stepStates,
  type SpaceFacts,
} from '../src/status';

const full = MIN_SHOTS_PER_PLACE;
const facts = (over: Partial<SpaceFacts> = {}): SpaceFacts => ({
  kind: 'room',
  shotsPerSpot: [],
  pendingRequired: 3,
  ...over,
});

describe('captureProgress', () => {
  it('needs half of the target dots for a photosphere place to count', () => {
    expect(MIN_SHOTS_PER_PLACE).toBe(11);
    expect(captureProgress('room', [full, full - 1, full])).toEqual({ done: 2, total: 4, shots: 3 * full - 1 });
  });

  it('caps places at the recommended number', () => {
    expect(captureProgress('room', [full, full, full, full, full]).done).toBe(4);
    expect(captureProgress('outdoor', []).total).toBe(6);
  });

  it('checks each walking pass against its own minimum', () => {
    // stairs: up 15, down 15
    expect(captureProgress('stairs', [15, 14])).toEqual({ done: 1, total: 2, shots: 29 });
    // facade: straight 10, left 8, right 8
    expect(captureProgress('facade', [10, 8, 8]).done).toBe(3);
  });

  it('checks each ring around an object against its own minimum', () => {
    // object: middle 18, high 9, low 9
    expect(captureProgress('object', [18, 8, 9])).toEqual({ done: 2, total: 3, shots: 35 });
    expect(stepStates(facts({ kind: 'object', shotsPerSpot: [24, 12, 12], pendingRequired: 1 })).capture).toBe('done');
  });
});

describe('captureProgress in the hand', () => {
  it('counts the turns with enough photos', () => {
    expect(captureProgress({ kind: 'object', objectMode: 'hand' }, [20, 13, 10])).toEqual({
      done: 2,
      total: 3,
      shots: 43,
    });
  });
});

describe('steps', () => {
  it('starts with capture as the current step', () => {
    expect(stepStates(facts())).toEqual({ capture: 'current', measure: 'todo', process: 'todo', view: 'todo' });
    expect(nextStep(facts())).toBe('capture');
  });

  it('lets measurements be done before capture', () => {
    const states = stepStates(facts({ pendingRequired: 0 }));
    expect(states.measure).toBe('done');
    expect(states.capture).toBe('current');
  });

  it('moves on to measure, then process', () => {
    const captured = facts({ shotsPerSpot: [full, full, full, full] });
    expect(nextStep(captured)).toBe('measure');
    expect(nextStep({ ...captured, pendingRequired: 0 })).toBe('process');
  });

  it('leads to the viewer once sent, and marks it done when the model is here', () => {
    const sent = facts({ shotsPerSpot: [full, full, full, full], pendingRequired: 0, sentAt: 1 });
    expect(stepStates(sent)).toEqual({ capture: 'done', measure: 'done', process: 'done', view: 'current' });
    expect(stepStates({ ...sent, sentAt: undefined, hasModel: true })).toMatchObject({ process: 'done', view: 'done' });
  });
});

describe('spaceStatus', () => {
  it.each([
    [facts(), 'new'],
    [facts({ shotsPerSpot: [3] }), 'capturing'],
    [facts({ shotsPerSpot: [full, full, full, full] }), 'measuring'],
    [facts({ shotsPerSpot: [full, full, full, full], pendingRequired: 0 }), 'ready'],
    [facts({ sentAt: 1 }), 'sent'],
    [facts({ sentAt: 1, hasModel: true }), 'modeled'],
  ] as const)('%j is %s', (input, expected) => {
    expect(spaceStatus(input)).toBe(expected);
  });

  it('colours steps done plus the one under way', () => {
    expect([
      filledSteps('new'),
      filledSteps('capturing'),
      filledSteps('measuring'),
      filledSteps('sent'),
      filledSteps('modeled'),
    ]).toEqual([0, 1, 2, 3, 4]);
  });

  it('counts statuses', () => {
    expect(statusCounts(['new', 'sent', 'new', 'modeled'])).toEqual({
      new: 2,
      capturing: 0,
      measuring: 0,
      ready: 0,
      sent: 1,
      modeled: 1,
    });
  });
});

describe('groupByFloor', () => {
  it('orders floors naturally and keeps order inside a floor', () => {
    const spaces = [
      { floor: '10', name: 'a' },
      { floor: '2', name: 'b' },
      { floor: ' 2 ', name: 'c' },
      { floor: 'Sótano', name: 'd' },
      { floor: '1', name: 'e' },
    ];
    expect(groupByFloor(spaces).map((g) => [g.floor, g.spaces.map((s) => s.name)])).toEqual([
      ['1', ['e']],
      ['2', ['b', 'c']],
      ['10', ['a']],
      ['Sótano', ['d']],
    ]);
  });
});

describe('resumeCandidate', () => {
  it('picks the most recently changed space that is under way', () => {
    const spaces = [
      { id: 'a', status: 'capturing', updatedAt: 1 },
      { id: 'b', status: 'measuring', updatedAt: 3 },
      { id: 'c', status: 'sent', updatedAt: 9 },
      { id: 'd', status: 'new', updatedAt: 8 },
      { id: 'e', status: 'capturing' },
    ] as const;
    expect(resumeCandidate(spaces)?.id).toBe('b');
    expect(resumeCandidate([])).toBeNull();
  });
});

describe('firstPendingIndex', () => {
  const m = (required: boolean, valueCm: number | null) => ({ required, valueCm });
  it('prefers a pending required measurement, then any pending one', () => {
    expect(firstPendingIndex([m(true, 1), m(false, null), m(true, null)])).toBe(2);
    expect(firstPendingIndex([m(true, 1), m(false, null)])).toBe(1);
    expect(firstPendingIndex([m(true, 1)])).toBe(0);
  });
});

describe('captureProgress on the scan mat', () => {
  it('counts the rings with enough photos, as walking round', () => {
    expect(captureProgress({ kind: 'object', objectMode: 'mat' }, [18, 9, 3])).toEqual({
      done: 2,
      total: 3,
      shots: 30,
    });
  });
});
