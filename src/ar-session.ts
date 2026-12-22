/// <reference types="webxr" />
import { flipRows, type ArPlace, type ArRay } from './ar';
import type { Vec3 } from './hull';
import type { Size } from './selection';
import { compactHit, hitFromMatrix, surfaceGridRays, type SurfaceHit } from './surface';
import { setToastHost } from './ui';

/**
 * The phone's AR tracking (ARCore through WebXR, Android Chrome) for the AR capture screen: an
 * `immersive-ar` session whose camera picture shows through, with the page's own controls on top
 * (`dom-overlay`). It keeps where the camera is every frame, reads the camera's picture on request
 * (`camera-access`), and finds surfaces under a ray (`hit-test`). Device code, kept thin: the
 * geometry is in `ar.ts`.
 *
 * The camera picture is only available inside the session's frame callback, as a WebGL texture,
 * so a request for it waits for the next frame, draws the texture into a framebuffer of the size
 * asked for and reads it back. The picture covers the same view as the frame's projection matrix,
 * so every pixel can be placed with `ar.ts` from the pose read in the same frame.
 *
 * Points that must stay on the room while ARCore corrects its map (a traced outline's corners)
 * can be anchored (`anchor`), on phones that offer anchors: each anchor's position is read again
 * every frame (`anchor-follow.ts` keeps the outline on them).
 */

/** The features the capture cannot work without. */
const REQUIRED_FEATURES = ['local', 'camera-access', 'dom-overlay', 'hit-test'];
/** Features used when the phone offers them. */
const OPTIONAL_FEATURES = ['anchors'];
/** A hit test that finds nothing in this many frames (about a second and a half) gives up. */
const HIT_TEST_FRAMES = 45;

/** One camera picture and where it was taken from. */
export interface ArFrame {
  /** RGBA, top row first. */
  pixels: Uint8ClampedArray<ArrayBuffer>;
  width: number;
  height: number;
  place: ArPlace;
  /** Surfaces under the grid of rays in the same frame, when `trackSurfaces` was called (`surface.ts`). */
  surface: SurfaceHit[];
}

/** The latest tracked pose; null while tracking is lost or only guessed from the motion sensors. */
export interface ArNow {
  place: ArPlace;
  /** Frame time, milliseconds. */
  time: number;
}

/** A point ARCore keeps on the room through its corrections (`ArSession.anchor`). */
export interface ArAnchor {
  /** Where the point is now (session space), or null while ARCore is not tracking it. */
  readonly position: Vec3 | null;
  /** Stops tracking it. */
  remove(): void;
}

interface AnchorRequest {
  point: Vec3;
  resolve: (anchor: ArAnchor | null) => void;
}

/** An anchor made, and its position as read in the latest frame. */
class TrackedAnchor implements ArAnchor {
  position: Vec3 | null;
  removed = false;
  constructor(
    readonly xr: XRAnchor,
    point: Vec3,
    private readonly forget: (anchor: TrackedAnchor) => void,
  ) {
    this.position = point;
  }
  remove() {
    if (this.removed) return;
    this.removed = true;
    this.position = null;
    this.forget(this);
    try {
      this.xr.delete();
    } catch {
      // The session ended: its anchors went with it.
    }
  }
}

interface Grab {
  size: Size | null;
  resolve: (frame: ArFrame) => void;
  reject: (error: Error) => void;
}

interface HitTest {
  source: XRHitTestSource;
  frames: number;
  resolve: (point: Vec3 | null) => void;
}

/** Parts of camera access that `@types/webxr` does not describe yet. */
interface XRCameraLike {
  width: number;
  height: number;
}
interface XRWebGLBindingLike {
  getCameraImage(camera: XRCameraLike): WebGLTexture | null;
}

const VERTEX = `#version 300 es
in vec2 corner;
out vec2 uv;
void main() {
  uv = corner * 0.5 + 0.5;
  gl_Position = vec4(corner, 0.0, 1.0);
}`;
const FRAGMENT = `#version 300 es
precision mediump float;
uniform sampler2D picture;
in vec2 uv;
out vec4 color;
void main() {
  color = texture(picture, uv);
}`;

export class ArSession {
  /** Resolves when the session ends, by the app or by the system (the back button). */
  readonly ended: Promise<void>;
  /** The latest tracked pose. */
  now: ArNow | null = null;
  /** The camera picture's full size, once a frame has shown it. */
  cameraSize: Size | null = null;
  /** Runs once per session frame, after the pose is read: for drawing the controls. */
  onFrame: (() => void) | null = null;
  /** How many times the session's space was reset: points taken before a reset no longer line up. */
  resets = 0;

  private readonly grabs: Grab[] = [];
  private readonly hitTests: HitTest[] = [];
  private readonly targets = new Map<string, { texture: WebGLTexture; framebuffer: WebGLFramebuffer }>();
  private readonly program: WebGLProgram;
  private readonly quad: WebGLVertexArrayObject;
  private isOver = false;
  /** Grid hit tests (`trackSurfaces`): asked for, being made, or running. */
  private surfaceWanted = false;
  private surfacePending = false;
  private surfaceSources: XRHitTestSource[] | null = null;
  /** Hits of the grid in the latest frame. */
  private surface: SurfaceHit[] = [];
  private readonly anchorRequests: AnchorRequest[] = [];
  private readonly anchors = new Set<TrackedAnchor>();
  /** False once the phone refused an anchor: it offers none, and no more are asked for. */
  private anchorsWork = true;

  private constructor(
    private readonly session: XRSession,
    private readonly gl: WebGL2RenderingContext,
    private readonly layer: XRWebGLLayer,
    private readonly binding: XRWebGLBindingLike,
    private readonly space: XRReferenceSpace,
  ) {
    this.ended = new Promise((resolve) =>
      session.addEventListener(
        'end',
        () => {
          this.isOver = true;
          for (const grab of this.grabs.splice(0)) grab.reject(new Error('The AR session ended'));
          for (const test of this.hitTests.splice(0)) test.resolve(null);
          for (const request of this.anchorRequests.splice(0)) request.resolve(null);
          this.anchors.clear();
          for (const source of this.surfaceSources ?? []) source.cancel();
          resolve();
        },
        { once: true },
      ),
    );
    // The browser moved the session's origin (the tracking lost itself and started over).
    space.addEventListener('reset', () => this.resets++);
    this.program = makeProgram(gl);
    this.quad = makeQuad(gl, this.program);
    session.requestAnimationFrame(this.frame);
  }

  /** Whether this browser offers AR sessions at all (it may still lack camera access). */
  static async supported(): Promise<boolean> {
    return navigator.xr ? navigator.xr.isSessionSupported('immersive-ar').catch(() => false) : false;
  }

  /** Starts a session showing `overlay` over the camera. Must follow a tap (a user gesture). */
  static async start(overlay: HTMLElement): Promise<ArSession> {
    if (!navigator.xr) throw new Error('WebXR is not available');
    const session = await navigator.xr.requestSession('immersive-ar', {
      requiredFeatures: REQUIRED_FEATURES,
      optionalFeatures: OPTIONAL_FEATURES,
      domOverlay: { root: overlay },
    });
    // Only the overlay shows over the camera: messages go there until the session ends.
    setToastHost(overlay);
    session.addEventListener('end', () => setToastHost(null), { once: true });
    try {
      const canvas = document.createElement('canvas');
      const gl = canvas.getContext('webgl2', { xrCompatible: true });
      if (!gl) throw new Error('WebGL 2 is not available');
      const layer = new XRWebGLLayer(session, gl);
      await session.updateRenderState({ baseLayer: layer });
      const binding = new XRWebGLBinding(session, gl) as unknown as XRWebGLBindingLike;
      const space = await session.requestReferenceSpace('local');
      return new ArSession(session, gl, layer, binding, space);
    } catch (error) {
      await session.end().catch(() => undefined);
      throw error;
    }
  }

  /** The camera picture at the next tracked frame, scaled to `size` (its full size when null). */
  grab(size: Size | null = null): Promise<ArFrame> {
    if (this.isOver) return Promise.reject(new Error('The AR session ended'));
    return new Promise((resolve, reject) => this.grabs.push({ size, resolve, reject }));
  }

  /** The first surface the ray meets (session space), or null when none is found soon. */
  async hitTest(ray: ArRay): Promise<Vec3 | null> {
    const request = this.session.requestHitTestSource?.bind(this.session);
    if (this.isOver || !request) return null;
    const [ox, oy, oz] = ray.origin;
    const [dx, dy, dz] = ray.direction;
    const offsetRay = new XRRay({ x: ox, y: oy, z: oz, w: 1 }, { x: dx, y: dy, z: dz, w: 0 });
    const ask = (options: XRHitTestOptionsInit) =>
      request(options) ?? Promise.reject(new Error('Hit tests are not available'));
    const source = await ask({ space: this.space, offsetRay, entityTypes: ['plane', 'point'] })
      // Phones that only find planes refuse feature points.
      .catch(() => ask({ space: this.space, offsetRay }))
      .catch(() => null);
    if (!source) return null;
    return new Promise((resolve) => this.hitTests.push({ source, frames: 0, resolve }));
  }

  /**
   * Anchors a point (session space) so it moves with ARCore's corrections; null when this phone
   * offers no anchors (or the session ended). Made at the next frame.
   */
  anchor(point: Vec3): Promise<ArAnchor | null> {
    if (this.isOver || !this.anchorsWork) return Promise.resolve(null);
    return new Promise((resolve) => this.anchorRequests.push({ point, resolve }));
  }

  /**
   * From now on, hit-tests a grid of rays from the camera every frame (`surface.ts`), so each
   * camera picture comes with the surfaces under it. Phones without hit tests simply give none.
   */
  trackSurfaces() {
    this.surfaceWanted = true;
  }

  /** The grid's surface hits in the latest frame, once `trackSurfaces` was called. */
  get surfaceHits(): readonly SurfaceHit[] {
    return this.surface;
  }

  end() {
    if (!this.isOver) void this.session.end().catch(() => undefined);
  }

  private readonly frame = (time: number, xrFrame: XRFrame) => {
    if (this.isOver) return;
    this.session.requestAnimationFrame(this.frame);
    const pose = xrFrame.getViewerPose(this.space);
    const view = pose?.views[0];
    const tracked = !!view && !pose!.emulatedPosition;
    const place: ArPlace | null = tracked
      ? { view: Array.from(view.transform.matrix), projection: Array.from(view.projectionMatrix) }
      : null;
    this.now = place ? { place, time } : null;

    const camera = (view as (XRView & { camera?: XRCameraLike }) | undefined)?.camera;
    if (camera) this.cameraSize = { width: camera.width, height: camera.height };
    if (place && this.surfaceWanted && !this.surfaceSources && !this.surfacePending) {
      void this.makeSurfaceSources(place.projection);
    }
    this.surface = place && this.surfaceSources ? this.readSurface(xrFrame) : [];
    if (place && camera && this.grabs.length) this.readGrabs(camera, place);
    this.checkHitTests(xrFrame);
    this.makeAnchors(xrFrame);
    this.readAnchors(xrFrame);

    // Nothing of ours is drawn in 3D: the camera shows through a cleared layer.
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.layer.framebuffer);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    this.onFrame?.();
  };

  private readGrabs(camera: XRCameraLike, place: ArPlace) {
    const texture = this.binding.getCameraImage(camera);
    if (!texture) return; // not this frame; the requests wait for the next one
    const gl = this.gl;
    for (const grab of this.grabs.splice(0)) {
      try {
        const { width, height } = grab.size ?? { width: camera.width, height: camera.height };
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.target(width, height));
        gl.viewport(0, 0, width, height);
        gl.useProgram(this.program);
        gl.bindVertexArray(this.quad);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        const pixels = new Uint8ClampedArray(width * height * 4);
        gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        grab.resolve({ pixels: flipRows(pixels, width, height), width, height, place, surface: this.surface });
      } catch (error) {
        grab.reject(error instanceof Error ? error : new Error(String(error)));
      }
    }
    gl.bindVertexArray(null);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  private checkHitTests(xrFrame: XRFrame) {
    for (const test of [...this.hitTests]) {
      const results = xrFrame.getHitTestResults(test.source);
      const position = results[0]?.getPose(this.space)?.transform.position;
      test.frames++;
      if (!position && test.frames < HIT_TEST_FRAMES) continue;
      this.hitTests.splice(this.hitTests.indexOf(test), 1);
      test.source.cancel();
      test.resolve(position ? [position.x, position.y, position.z] : null);
    }
  }

  /** Makes the anchors asked for since the last frame (they can only be made inside a frame). */
  private makeAnchors(xrFrame: XRFrame) {
    for (const request of this.anchorRequests.splice(0)) {
      const [x, y, z] = request.point;
      let made: Promise<XRAnchor> | undefined;
      try {
        made = xrFrame.createAnchor?.(new XRRigidTransform({ x, y, z, w: 1 }), this.space);
      } catch {
        made = undefined;
      }
      if (!made) {
        this.anchorsWork = false;
        request.resolve(null);
        continue;
      }
      made.then(
        (xr) => {
          if (this.isOver) {
            xr.delete();
            return request.resolve(null);
          }
          const anchor = new TrackedAnchor(xr, request.point, (a) => this.anchors.delete(a));
          this.anchors.add(anchor);
          request.resolve(anchor);
        },
        (error: unknown) => {
          console.warn('AR anchors are not available; the outline is kept as traced', error);
          this.anchorsWork = false;
          request.resolve(null);
        },
      );
    }
  }

  /** Reads where each anchor is this frame; one ARCore is not tracking has no position. */
  private readAnchors(xrFrame: XRFrame) {
    const tracked = xrFrame.trackedAnchors;
    for (const anchor of this.anchors) {
      const position =
        !tracked || tracked.has(anchor.xr)
          ? xrFrame.getPose(anchor.xr.anchorSpace, this.space)?.transform.position
          : null;
      anchor.position = position ? [position.x, position.y, position.z] : null;
    }
  }

  /** One hit test source per ray of the grid, relative to the camera, so they follow it. */
  private async makeSurfaceSources(projection: readonly number[]) {
    const request = this.session.requestHitTestSource?.bind(this.session);
    if (!request) {
      this.surfaceSources = [];
      return;
    }
    this.surfacePending = true;
    try {
      const viewer = await this.session.requestReferenceSpace('viewer');
      const ask = (options: XRHitTestOptionsInit) =>
        request(options) ?? Promise.reject(new Error('Hit tests are not available'));
      const sources = await Promise.all(
        surfaceGridRays(projection).map(([x, y, z]) => {
          const offsetRay = new XRRay({ x: 0, y: 0, z: 0, w: 1 }, { x, y, z, w: 0 });
          // Phones that only find planes refuse feature points.
          return ask({ space: viewer, offsetRay, entityTypes: ['plane', 'point'] }).catch(() =>
            ask({ space: viewer, offsetRay }),
          );
        }),
      );
      if (this.isOver) sources.forEach((source) => source.cancel());
      else this.surfaceSources = sources;
    } catch (error) {
      console.warn('Surface hit tests are not available; the room is processed from the photos alone', error);
      this.surfaceSources = [];
    } finally {
      this.surfacePending = false;
    }
  }

  private readSurface(xrFrame: XRFrame): SurfaceHit[] {
    const hits: SurfaceHit[] = [];
    for (const source of this.surfaceSources ?? []) {
      const matrix = xrFrame.getHitTestResults(source)[0]?.getPose(this.space)?.transform.matrix;
      const hit = matrix ? hitFromMatrix(matrix) : null;
      if (hit) hits.push(compactHit(hit));
    }
    return hits;
  }

  /** A framebuffer with a texture of this size to draw the camera picture into, made once per size. */
  private target(width: number, height: number): WebGLFramebuffer {
    const key = `${width}x${height}`;
    const known = this.targets.get(key);
    if (known) return known.framebuffer;
    const gl = this.gl;
    const texture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height);
    const framebuffer = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    this.targets.set(key, { texture, framebuffer });
    return framebuffer;
  }
}

function makeProgram(gl: WebGL2RenderingContext): WebGLProgram {
  const shader = (type: number, source: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, source);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'Shader error');
    return s;
  };
  const program = gl.createProgram()!;
  gl.attachShader(program, shader(gl.VERTEX_SHADER, VERTEX));
  gl.attachShader(program, shader(gl.FRAGMENT_SHADER, FRAGMENT));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? 'Link error');
  gl.useProgram(program);
  gl.uniform1i(gl.getUniformLocation(program, 'picture'), 0);
  return program;
}

/** Two triangles covering the whole framebuffer. */
function makeQuad(gl: WebGL2RenderingContext, program: WebGLProgram): WebGLVertexArrayObject {
  const vao = gl.createVertexArray()!;
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const corner = gl.getAttribLocation(program, 'corner');
  gl.enableVertexAttribArray(corner);
  gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);
  return vao;
}
