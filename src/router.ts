/**
 * Hash routes of the app. Pure: parsing and building only, so it is easy to test.
 *
 *   #/                        projects (home tab)
 *   #/project/<id>            spaces of a project, by floor
 *   #/project/<id>/floor/<f>  the plan of floor f: its rooms traced in one walk; SVG and DXF
 *   #/space/<id>              the space's four steps
 *   #/space/<id>/measures/<n> tape measurements, one at a time (n = index, optional)
 *   #/space/<id>/process      where to process: this phone or a PC
 *   #/space/<id>/view         the processed 3D model (also for models of spaces not on this device)
 *   #/space/<id>/plan         the floor plan drawn with AR: walls, doors, windows; SVG and DXF
 *   #/draw-plan/<id>          drawing the floor plan with AR (full screen)
 *   #/draw-floor/<id>/<f>     drawing floor f of project id room by room, in one AR walk (full screen)
 *   #/walk-floor/<id>/<f>     walking floor f of project id in one go, room after room (full screen)
 *   #/pc                      process captures on this PC (engine, Drive, models)
 *   #/ar-test                 test of the phone's AR tracking (from Settings)
 *   #/photo-depth-test        test of depth measured from photos (from Settings)
 *   #/edge-test               test of the room's edges found live with AR (from Settings)
 *   #/multi-view-test         test of a room measured from several photos' depth on a PC (from Settings)
 *   #/capture/<id>            guided capture (full screen)
 *   #/objects  #/measure  #/settings   the other tabs
 *
 * `#/room/<id>` is still accepted for links saved before the redesign.
 */

export type Route =
  | { name: 'projects' }
  | { name: 'project'; id: string }
  | { name: 'floor'; id: string; floor: string }
  | { name: 'drawFloor'; id: string; floor: string }
  | { name: 'walkFloor'; id: string; floor: string }
  | { name: 'space'; id: string }
  | { name: 'measures'; id: string; index: number }
  | { name: 'process'; id: string }
  | { name: 'view'; id: string }
  | { name: 'plan'; id: string }
  | { name: 'drawPlan'; id: string }
  | { name: 'pc' }
  | { name: 'arTest' }
  | { name: 'photoDepthTest' }
  | { name: 'edgeTest' }
  | { name: 'multiViewTest' }
  | { name: 'capture'; id: string }
  | { name: 'objects' }
  | { name: 'measure' }
  | { name: 'settings' };

export type Tab = 'projects' | 'objects' | 'measure' | 'settings';

export function parseRoute(hash: string): Route {
  const [, view = '', id = '', sub = '', arg = ''] = hash.replace(/^#/, '').split('/').map(decodeURIComponent);
  switch (view) {
    case 'project':
      if (id && sub === 'floor' && arg) return { name: 'floor', id, floor: arg };
      if (id) return { name: 'project', id };
      break;
    case 'draw-floor':
      if (id && sub) return { name: 'drawFloor', id, floor: sub };
      break;
    case 'walk-floor':
      if (id && sub) return { name: 'walkFloor', id, floor: sub };
      break;
    case 'room':
    case 'space':
      if (!id) break;
      if (sub === 'measures') {
        const index = Number.parseInt(arg, 10);
        return { name: 'measures', id, index: Number.isFinite(index) && index >= 0 ? index : 0 };
      }
      if (sub === 'process') return { name: 'process', id };
      if (sub === 'view') return { name: 'view', id };
      if (sub === 'plan') return { name: 'plan', id };
      return { name: 'space', id };
    case 'capture':
      if (id) return { name: 'capture', id };
      break;
    case 'draw-plan':
      if (id) return { name: 'drawPlan', id };
      break;
    case 'objects':
    case 'measure':
    case 'settings':
    case 'pc':
      return { name: view };
    case 'ar-test':
      return { name: 'arTest' };
    case 'photo-depth-test':
      return { name: 'photoDepthTest' };
    case 'edge-test':
      return { name: 'edgeTest' };
    case 'multi-view-test':
      return { name: 'multiViewTest' };
  }
  return { name: 'projects' };
}

export function href(route: Route): string {
  const e = encodeURIComponent;
  switch (route.name) {
    case 'projects':
      return '#/';
    case 'project':
      return `#/project/${e(route.id)}`;
    case 'floor':
      return `#/project/${e(route.id)}/floor/${e(route.floor)}`;
    case 'drawFloor':
      return `#/draw-floor/${e(route.id)}/${e(route.floor)}`;
    case 'walkFloor':
      return `#/walk-floor/${e(route.id)}/${e(route.floor)}`;
    case 'space':
      return `#/space/${e(route.id)}`;
    case 'measures':
      return `#/space/${e(route.id)}/measures/${route.index}`;
    case 'process':
      return `#/space/${e(route.id)}/process`;
    case 'view':
      return `#/space/${e(route.id)}/view`;
    case 'plan':
      return `#/space/${e(route.id)}/plan`;
    case 'capture':
      return `#/capture/${e(route.id)}`;
    case 'drawPlan':
      return `#/draw-plan/${e(route.id)}`;
    case 'arTest':
      return '#/ar-test';
    case 'photoDepthTest':
      return '#/photo-depth-test';
    case 'edgeTest':
      return '#/edge-test';
    case 'multiViewTest':
      return '#/multi-view-test';
    default:
      return `#/${route.name}`;
  }
}

/** The tab a route belongs to; full-screen routes (capture) have none. */
export function tabOf(route: Route): Tab | null {
  switch (route.name) {
    case 'capture':
    case 'drawPlan':
    case 'drawFloor':
    case 'walkFloor':
      return null;
    case 'objects':
    case 'measure':
    case 'settings':
      return route.name;
    case 'pc':
    case 'arTest':
    case 'photoDepthTest':
    case 'edgeTest':
    case 'multiViewTest':
      return 'settings';
    default:
      return 'projects';
  }
}
