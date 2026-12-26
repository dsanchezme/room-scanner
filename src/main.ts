import './style.css';
import '@fontsource/inter/latin-400.css';
import '@fontsource/inter/latin-500.css';
import '@fontsource/inter/latin-600.css';
import '@fontsource/space-grotesk/latin-600.css';
import '@fontsource/space-grotesk/latin-700.css';
import { registerSW } from 'virtual:pwa-register';
import { getRoom } from './db';
import { openCapture } from './capture';
import { getLocale } from './i18n';
import { $ } from './html';
import { screenLoading } from './ui';
import { href, parseRoute } from './router';
import { showProjects } from './views/projects';
import { showProject } from './views/project';
import { showSpace } from './views/space';
import { showMeasures } from './views/measures';
import { showProcess } from './views/process';
import { showComingSoon, showSettings } from './views/settings';
import { showObjects } from './views/objects';
import { mountUploadStatus } from './views/upload-status';
import { showViewer } from './views/viewer';
import { showPlan } from './views/plan';
import { showFloor } from './views/floor';
import { openFloorDraw } from './views/floor-draw';
import { openFloorWalk } from './views/floor-walk';
import { openPlanDraw } from './views/plan-draw';
import { showArTest } from './views/ar-test';
import { showEdgeTest } from './views/edge-test';
import { showMultiViewTest } from './views/multi-view-test';
import { showPhotoDepthTest } from './views/photo-depth-test';
import { showPc } from './views/pc';
import { startAutoMode } from './views/pc-runner';
import { pcRuns, type PcRunTracker } from './pc-queue';
import { phoneRuns } from './phone-run';
import { uploads } from './uploads';
import { autoSaveAfterCapture, startAutoSave } from './views/auto-save';
import { startAutoSync, subscribeSync } from './views/sync-runner';

/**
 * App shell: a hash router (`router.ts`) that hands each route to its screen in `views/`.
 * Screens render into `#app`; capture takes the whole screen.
 */

// A new version reloads the page, which would cut a running upload: wait until none runs.
const updateSW = registerSW({
  immediate: true,
  onNeedRefresh: () =>
    void uploads
      .whenIdle()
      .then(() => waitForRuns(pcRuns))
      .then(() => waitForRuns(phoneRuns))
      .then(() => updateSW(true)),
});
mountUploadStatus();
startAutoMode();
startAutoSync();
startAutoSave();

/** Resolves once no processing run is active (a reload would stop or lose track of it). */
function waitForRuns(runs: PcRunTracker): Promise<void> {
  if (!runs.active().length) return Promise.resolve();
  return new Promise((resolve) => {
    const stop = runs.subscribe(() => {
      if (runs.active().length) return;
      stop();
      resolve();
    });
  });
}
document.documentElement.lang = getLocale();

const app = $<HTMLElement>(document, '#app');

/** Draws the screen of the current route, with a loader if it takes a while. */
async function route() {
  const done = screenLoading(app);
  try {
    await drawRoute();
  } finally {
    done();
  }
}

async function drawRoute() {
  const current = parseRoute(location.hash);
  window.scrollTo(0, 0);
  switch (current.name) {
    case 'project':
      return showProject(app, current.id);
    case 'space':
      return showSpace(app, current.id);
    case 'measures':
      return showMeasures(app, current.id, current.index);
    case 'process':
      return showProcess(app, current.id);
    case 'view':
      return showViewer(app, current.id);
    case 'plan':
      return showPlan(app, current.id);
    case 'floor':
      return showFloor(app, current.id, current.floor);
    case 'drawFloor':
      return openFloorDraw(app, current.id, current.floor, () => {
        location.hash = href({ name: 'floor', id: current.id, floor: current.floor });
      });
    case 'walkFloor':
      return openFloorWalk(app, current.id, current.floor, () => {
        location.hash = href({ name: 'floor', id: current.id, floor: current.floor });
      });
    case 'drawPlan': {
      const room = await getRoom(current.id);
      if (room) return openPlanDraw(app, room, () => (location.hash = href({ name: 'space', id: current.id })));
      location.hash = href({ name: 'projects' });
      return;
    }
    case 'pc':
      return showPc(app);
    case 'arTest':
      return showArTest(app);
    case 'photoDepthTest':
      return showPhotoDepthTest(app);
    case 'edgeTest':
      return showEdgeTest(app);
    case 'multiViewTest':
      return showMultiViewTest(app);
    case 'capture': {
      const room = await getRoom(current.id);
      if (room) {
        const ended = await autoSaveAfterCapture(room.id);
        return openCapture(app, room, () => {
          location.hash = href({ name: 'space', id: current.id });
          void ended().catch((error) => console.error('Saving the capture failed', error));
        });
      }
      location.hash = href({ name: 'projects' });
      return;
    }
    case 'objects':
      return showObjects(app);
    case 'measure':
      return showComingSoon(app);
    case 'settings':
      return showSettings(app, () => void route());
    default:
      return showProjects(app);
  }
}

/** Screens that only list or show records: safe to redraw when a sync brings changes. */
const REDRAW_ON_SYNC = new Set(['projects', 'project', 'space', 'objects', 'settings', 'plan', 'floor']);
subscribeSync((_state, outcome) => {
  if (outcome?.changedLocal && REDRAW_ON_SYNC.has(parseRoute(location.hash).name)) void route();
});

addEventListener('hashchange', () => void route());
void route();
