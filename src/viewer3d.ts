import {
  AmbientLight,
  Box3,
  BoxGeometry,
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  DirectionalLight,
  DoubleSide,
  EdgesGeometry,
  FrontSide,
  GridHelper,
  Group,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  OrthographicCamera,
  PerspectiveCamera,
  Plane,
  Raycaster,
  Scene,
  Vector2,
  Vector3,
  WebGLRenderer,
  type Material,
  type Object3D,
} from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { ModelBox } from './model-format';
import type { PlanSegment } from './layout-list';

/**
 * The 3D view of a processed space (three.js): the textured model, furniture boxes the user can
 * drag on the floor, real colors or a clean grey look, and a plan view cut at 1.2 m like a floor
 * plan. A box that stands for a scanned object also shows that object's own model inside it.
 * The same view shows a scanned object on its own. Device code only: placing and keeping boxes
 * inside the room is `furniture.ts`.
 *
 * Faces are drawn from the inside only, so from outside the room the near walls disappear and
 * the room reads like a doll's house. Renders on demand, not in a loop, to spare phone batteries.
 */

export type ColorMode = 'color' | 'flat';
export type ViewMode = '3d' | 'plan';

/** Height of the horizontal cut in plan view, as in architectural floor plans. */
const PLAN_CUT_M = 1.2;
const ACCENT = 0x4da3ff;
const SELECTED = 0xffb020;
/** Plan line colors: walls white, doors green, windows sky blue, arches amber (dashed by `planSegments`). */
const PLAN_COLORS: Record<PlanSegment['kind'], number> = {
  wall: 0xf2f4f8,
  door: 0x3ddc84,
  window: 0x7fd4ff,
  arch: 0xffb020,
};
/** Plan lines float this far above the floor so the floor texture does not hide them. */
const PLAN_LINE_LIFT = 0.02;
/** Width of the plan lines, meters (about a thin wall drawn on a floor plan). */
const PLAN_BAND_M = 0.08;

export interface ViewerCallbacks {
  onSelect(id: string | null): void;
  /** A box was dragged to (x, z); the caller clamps and calls `setBoxes`. */
  onDrag(id: string, x: number, z: number): void;
  /** A drag ended: save the layout. */
  onDragEnd(id: string): void;
}

export function webglSupported(): boolean {
  try {
    const canvas = document.createElement('canvas');
    return !!(canvas.getContext('webgl2') ?? canvas.getContext('webgl'));
  } catch {
    return false;
  }
}

/**
 * Reads a GLB for display. Photo textures already hold the light of the place, so they are shown
 * unlit, as photographed; faces are drawn from their front side only, but for see-through parts
 * (a translucent roof), drawn from both sides and blended.
 */
async function parseModel(glb: Blob): Promise<Object3D> {
  const gltf = await new GLTFLoader().parseAsync(await glb.arrayBuffer(), '');
  gltf.scene.traverse((obj) => {
    if (!(obj instanceof Mesh)) return;
    if (!obj.geometry.getAttribute('normal')) obj.geometry.computeVertexNormals();
    const materials = (Array.isArray(obj.material) ? obj.material : [obj.material]).map((m: Material) => {
      const map = (m as MeshStandardMaterial).map ?? null;
      const see = m.transparent && m.opacity < 1;
      const side = see ? DoubleSide : FrontSide;
      return map
        ? new MeshBasicMaterial({
            map,
            side,
            name: m.name,
            ...(see ? { transparent: true, opacity: m.opacity, depthWrite: false } : {}),
          })
        : Object.assign(m, { side });
    });
    obj.material = Array.isArray(obj.material) ? materials : materials[0];
  });
  return gltf.scene;
}

/** Smallest size framed, meters: a smaller model is still shown at this size. */
const MIN_FRAMED = 0.05;

export class RoomViewer {
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly perspective = new PerspectiveCamera(50, 1, 0.05, 200);
  private readonly ortho = new OrthographicCamera(-5, 5, 5, -5, 0.05, 200);
  private readonly controls: OrbitControls;
  private readonly boxes = new Group();
  /** Wall, door and window lines, shown in plan view only. */
  private readonly layout = new Group();
  private readonly cut = new Plane(new Vector3(0, -1, 0), PLAN_CUT_M);
  private readonly raycaster = new Raycaster();
  private readonly floor = new Plane(new Vector3(0, 1, 0), 0);
  private readonly resize: ResizeObserver;
  private model: Object3D | null = null;
  /** Models of scanned objects placed in the space, by object id; cloned into their boxes. */
  private readonly objectModels = new Map<string, Object3D>();
  private original = new Map<Mesh, Material | Material[]>();
  private flat = new MeshStandardMaterial({ color: 0xd9dde3, roughness: 0.9, side: FrontSide });
  private bounds = new Box3(new Vector3(-2, 0, -2), new Vector3(2, 2.5, 2));
  private view: ViewMode = '3d';
  private drag: { id: string; offset: Vector3; moved: boolean } | null = null;
  private frame = 0;

  constructor(
    private readonly container: HTMLElement,
    private readonly callbacks: ViewerCallbacks,
  ) {
    this.renderer = new WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.localClippingEnabled = true;
    container.append(this.renderer.domElement);
    this.scene.background = new Color(0x0e1116);
    this.scene.add(new AmbientLight(0xffffff, 1.6));
    const sun = new DirectionalLight(0xffffff, 1.4);
    sun.position.set(3, 8, 5);
    this.scene.add(sun, this.boxes, this.layout);
    this.layout.visible = false;
    this.perspective.position.set(4, 4, 5);
    this.controls = new OrbitControls(this.perspective, this.renderer.domElement);
    this.controls.addEventListener('change', () => this.render());
    this.bindPointer();
    this.resize = new ResizeObserver(() => this.fit());
    this.resize.observe(container);
    this.fit();
  }

  /** Loads a GLB (our engine's or any other) and frames it. */
  async load(glb: Blob): Promise<void> {
    this.model = await parseModel(glb);
    this.model.traverse((obj) => {
      if (obj instanceof Mesh) this.original.set(obj, obj.material);
    });
    this.scene.add(this.model);
    this.bounds = new Box3().setFromObject(this.model);
    const grid = new GridHelper(40, 40, 0x2a3240, 0x1c222c);
    grid.position.y = this.bounds.min.y - 0.002;
    this.scene.add(grid);
    this.frameModel();
  }

  /**
   * Shows a part of the model (by its material's name) in `color` (`#rrggbb`) instead of the
   * scanned `scanned` one, or as scanned with null. The part's picture is tinted, so a tiled
   * floor keeps its joints in the new color.
   */
  setPartColor(part: string, color: string | null, scanned: string) {
    for (const material of this.original.values()) {
      for (const m of Array.isArray(material) ? material : [material]) {
        if (m.name !== part || !(m instanceof MeshBasicMaterial)) continue;
        if (!color) m.color.setRGB(1, 1, 1);
        else {
          // In linear light, as the picture is multiplied by it.
          const [want, was] = [new Color(color), new Color(scanned)];
          m.color.setRGB(
            want.r / Math.max(was.r, 1e-3),
            want.g / Math.max(was.g, 1e-3),
            want.b / Math.max(was.b, 1e-3),
          );
        }
      }
    }
    this.render();
  }

  setColorMode(mode: ColorMode) {
    for (const [mesh, material] of this.original) mesh.material = mode === 'color' ? material : this.flat;
    this.applyClipping();
    this.render();
  }

  setViewMode(view: ViewMode) {
    this.view = view;
    this.controls.object = view === 'plan' ? this.ortho : this.perspective;
    this.controls.enableRotate = view === '3d';
    this.layout.visible = view === 'plan';
    this.applyClipping();
    this.frameModel();
  }

  /**
   * Draws the floor plan's walls, doors, windows and arches (from `planSegments`) as bands just above the
   * floor, seen in plan view, where vertical walls would otherwise be invisible edge-on.
   */
  setLayout(segments: readonly PlanSegment[]) {
    for (const child of [...this.layout.children]) {
      this.layout.remove(child);
      if (child instanceof Mesh) {
        child.geometry.dispose();
        (child.material as Material).dispose();
      }
    }
    const y = this.bounds.min.y + PLAN_LINE_LIFT;
    for (const [kind, color] of Object.entries(PLAN_COLORS)) {
      const pieces = segments.filter((s) => s.kind === kind);
      if (!pieces.length) continue;
      // WebGL draws lines one pixel wide whatever is asked, so each piece is a flat band.
      const positions = pieces.flatMap((s) => {
        const length = Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]) || 1;
        const nx = (-(s.b[1] - s.a[1]) / length) * (PLAN_BAND_M / 2);
        const nz = ((s.b[0] - s.a[0]) / length) * (PLAN_BAND_M / 2);
        const c = [
          [s.a[0] - nx, s.a[1] - nz],
          [s.b[0] - nx, s.b[1] - nz],
          [s.b[0] + nx, s.b[1] + nz],
          [s.a[0] + nx, s.a[1] + nz],
        ];
        return [0, 1, 2, 0, 2, 3].flatMap((k) => [c[k][0], y, c[k][1]]);
      });
      const geometry = new BufferGeometry();
      geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
      this.layout.add(new Mesh(geometry, new MeshBasicMaterial({ color, side: DoubleSide })));
    }
    this.render();
  }

  /** Keeps the model of a scanned object, drawn inside every box with its `objectId`. */
  async setObjectModel(objectId: string, glb: Blob): Promise<void> {
    const model = await parseModel(glb);
    model.traverse((o) => (o.userData.shared = true)); // clones share it: never dispose it per box
    this.objectModels.set(objectId, model);
  }

  /** Draws the furniture boxes, highlighting the selected one. */
  setBoxes(boxes: readonly ModelBox[], selectedId: string | null) {
    for (const child of [...this.boxes.children]) {
      this.boxes.remove(child);
      child.traverse((o) => {
        if (o.userData.shared) return;
        if (o instanceof Mesh || o instanceof LineSegments) {
          o.geometry.dispose();
          (o.material as Material).dispose();
        }
      });
    }
    for (const box of boxes) {
      const selected = box.id === selectedId;
      const object = box.objectId ? this.objectModels.get(box.objectId) : undefined;
      const geometry = new BoxGeometry(box.sx, box.sy, box.sz);
      const mesh = new Mesh(
        geometry,
        new MeshStandardMaterial({
          color: selected ? SELECTED : ACCENT,
          transparent: true,
          // A scanned object shows through its box.
          opacity: object ? (selected ? 0.25 : 0.08) : selected ? 0.55 : 0.35,
          side: DoubleSide,
          depthWrite: false,
        }),
      );
      const edges = new LineSegments(
        new EdgesGeometry(geometry),
        new LineBasicMaterial({ color: selected ? SELECTED : ACCENT }),
      );
      const group = new Group();
      group.add(mesh, edges);
      if (object) {
        // Object models stand on y = 0 centered on their footprint; the group is the box center.
        const copy = object.clone();
        copy.position.y = -box.sy / 2;
        group.add(copy);
      }
      group.position.set(box.x, box.sy / 2, box.z);
      group.rotation.y = (-box.yawDeg * Math.PI) / 180;
      group.userData.boxId = box.id;
      this.boxes.add(group);
    }
    this.render();
  }

  dispose() {
    cancelAnimationFrame(this.frame);
    this.resize.disconnect();
    this.controls.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  private applyClipping() {
    const planes = this.view === 'plan' ? [this.cut] : [];
    for (const [mesh] of this.original) {
      const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      list.forEach((m) => (m.clippingPlanes = planes));
    }
  }

  private frameModel() {
    const center = this.bounds.getCenter(new Vector3());
    const size = this.bounds.getSize(new Vector3());
    // Rooms and objects alike: a block of butter fills the view as a room does.
    const radius = Math.max(size.x, size.y, size.z, MIN_FRAMED) * 0.75;
    this.perspective.near = Math.min(0.05, Math.max(0.002, radius * 0.05));
    this.perspective.updateProjectionMatrix();
    this.controls.target.set(center.x, this.view === 'plan' ? 0 : center.y * 0.6, center.z);
    if (this.view === 'plan') {
      this.ortho.position.set(center.x, this.bounds.max.y + 10, center.z + 0.001);
      this.ortho.zoom = 1;
      this.fitOrtho(radius);
    } else {
      // Step back on narrow (portrait) screens, where the horizontal field of view is small.
      const aspect = this.container.clientWidth / Math.max(1, this.container.clientHeight);
      const r = radius * Math.max(1, 0.9 / Math.max(aspect, 0.1));
      this.perspective.position.set(center.x + r * 1.1, center.y + r * 1.6, center.z + r * 1.4);
    }
    this.controls.update();
    this.render();
  }

  private fitOrtho(radius: number) {
    const aspect = this.container.clientWidth / Math.max(1, this.container.clientHeight);
    const half = radius * 1.15;
    Object.assign(this.ortho, {
      left: -half * Math.max(aspect, 1),
      right: half * Math.max(aspect, 1),
      top: half / Math.min(aspect, 1),
      bottom: -half / Math.min(aspect, 1),
    });
    this.ortho.updateProjectionMatrix();
  }

  private fit() {
    const width = this.container.clientWidth || 1;
    const height = this.container.clientHeight || 1;
    this.renderer.setSize(width, height, false);
    this.perspective.aspect = width / height;
    this.perspective.updateProjectionMatrix();
    const size = this.bounds.getSize(new Vector3());
    this.fitOrtho(Math.max(size.x, size.z, 1) * 0.75);
    this.render();
  }

  private render() {
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() =>
      this.renderer.render(this.scene, this.view === 'plan' ? this.ortho : this.perspective),
    );
  }

  private pointerRay(event: PointerEvent) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new Vector2(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.view === 'plan' ? this.ortho : this.perspective);
  }

  private floorPoint(): Vector3 | null {
    return this.raycaster.ray.intersectPlane(this.floor, new Vector3());
  }

  private bindPointer() {
    const canvas = this.renderer.domElement;
    canvas.addEventListener('pointerdown', (event) => {
      this.pointerRay(event);
      const hit = this.raycaster.intersectObjects(this.boxes.children, true)[0];
      let group: Object3D | null = hit?.object ?? null;
      while (group && group.userData.boxId === undefined) group = group.parent;
      if (!group) {
        this.drag = null;
        return;
      }
      const id = group.userData.boxId as string;
      const point = this.floorPoint();
      this.callbacks.onSelect(id);
      if (!point) return;
      this.drag = { id, offset: group.position.clone().sub(point).setY(0), moved: false };
      this.controls.enabled = false;
      canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener('pointermove', (event) => {
      if (!this.drag) return;
      this.pointerRay(event);
      const point = this.floorPoint();
      if (!point) return;
      this.drag.moved = true;
      this.callbacks.onDrag(this.drag.id, point.x + this.drag.offset.x, point.z + this.drag.offset.z);
    });
    const end = (event: PointerEvent) => {
      if (!this.drag) return;
      if (this.drag.moved) this.callbacks.onDragEnd(this.drag.id);
      this.drag = null;
      this.controls.enabled = true;
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
  }
}
