import { describe, expect, it } from 'vitest';
import { href, parseRoute, tabOf, type Route } from '../src/router';

describe('router', () => {
  it.each<[string, Route]>([
    ['', { name: 'projects' }],
    ['#/', { name: 'projects' }],
    ['#/project/p1', { name: 'project', id: 'p1' }],
    ['#/project/p1/floor/2', { name: 'floor', id: 'p1', floor: '2' }],
    ['#/project/p1/floor', { name: 'project', id: 'p1' }],
    ['#/draw-floor/p1/2', { name: 'drawFloor', id: 'p1', floor: '2' }],
    ['#/walk-floor/p1/2', { name: 'walkFloor', id: 'p1', floor: '2' }],
    ['#/draw-floor/p1', { name: 'projects' }],
    ['#/space/s1', { name: 'space', id: 's1' }],
    ['#/room/s1', { name: 'space', id: 's1' }],
    ['#/space/s1/measures/2', { name: 'measures', id: 's1', index: 2 }],
    ['#/space/s1/measures', { name: 'measures', id: 's1', index: 0 }],
    ['#/space/s1/measures/-3', { name: 'measures', id: 's1', index: 0 }],
    ['#/space/s1/process', { name: 'process', id: 's1' }],
    ['#/space/s1/view', { name: 'view', id: 's1' }],
    ['#/space/s1/plan', { name: 'plan', id: 's1' }],
    ['#/draw-plan/s1', { name: 'drawPlan', id: 's1' }],
    ['#/draw-plan', { name: 'projects' }],
    ['#/pc', { name: 'pc' }],
    ['#/ar-test', { name: 'arTest' }],
    ['#/photo-depth-test', { name: 'photoDepthTest' }],
    ['#/edge-test', { name: 'edgeTest' }],
    ['#/multi-view-test', { name: 'multiViewTest' }],
    ['#/capture/s1', { name: 'capture', id: 's1' }],
    ['#/settings', { name: 'settings' }],
    ['#/objects', { name: 'objects' }],
    ['#/measure', { name: 'measure' }],
    ['#/project', { name: 'projects' }],
    ['#/nonsense/x', { name: 'projects' }],
  ])('parses %s', (hash, route) => {
    expect(parseRoute(hash)).toEqual(route);
  });

  it('builds links that parse back to the same route', () => {
    const routes: Route[] = [
      { name: 'projects' },
      { name: 'project', id: 'a b' },
      { name: 'space', id: 'x' },
      { name: 'measures', id: 'x', index: 4 },
      { name: 'process', id: 'x' },
      { name: 'capture', id: 'x' },
      { name: 'view', id: 'file-1' },
      { name: 'plan', id: 'x' },
      { name: 'drawPlan', id: 'x y' },
      { name: 'floor', id: 'p', floor: 'B/1 alto' },
      { name: 'drawFloor', id: 'p', floor: 'B/1 alto' },
      { name: 'walkFloor', id: 'p', floor: 'B/1 alto' },
      { name: 'pc' },
      { name: 'arTest' },
      { name: 'photoDepthTest' },
      { name: 'edgeTest' },
      { name: 'multiViewTest' },
      { name: 'settings' },
    ];
    for (const route of routes) expect(parseRoute(href(route))).toEqual(route);
  });

  it('knows which tab a route belongs to', () => {
    expect(tabOf({ name: 'measures', id: 'x', index: 0 })).toBe('projects');
    expect(tabOf({ name: 'settings' })).toBe('settings');
    expect(tabOf({ name: 'capture', id: 'x' })).toBeNull();
    expect(tabOf({ name: 'drawPlan', id: 'x' })).toBeNull();
    expect(tabOf({ name: 'drawFloor', id: 'x', floor: '1' })).toBeNull();
    expect(tabOf({ name: 'walkFloor', id: 'x', floor: '1' })).toBeNull();
    expect(tabOf({ name: 'floor', id: 'x', floor: '1' })).toBe('projects');
    expect(tabOf({ name: 'plan', id: 'x' })).toBe('projects');
    expect(tabOf({ name: 'pc' })).toBe('settings');
    expect(tabOf({ name: 'arTest' })).toBe('settings');
    expect(tabOf({ name: 'photoDepthTest' })).toBe('settings');
    expect(tabOf({ name: 'edgeTest' })).toBe('settings');
    expect(tabOf({ name: 'view', id: 'x' })).toBe('projects');
  });
});
