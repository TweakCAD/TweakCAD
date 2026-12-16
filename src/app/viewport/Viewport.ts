/**
 * The 3D view: renderer, camera, lights and grid, orbit / pan / zoom, and
 * pointer picks into the model scene. React lays out the panels around it;
 * this class owns the canvas.
 *
 * The mouse orbits, pans and zooms as the navigation settings say
 * (`navigation.ts`); standard views animate. Frames are drawn on demand.
 * How it draws (background, grid, shading, colours) is the `SceneLook`
 * given to `setLook`.
 *
 * A pointer handler (a sketch session, a tool) sees every pointer event
 * first; when it takes one, the view neither orbits nor picks.
 *
 * A section view cuts the bodies with a plane, caps the cut where it goes
 * through material, and draws the plane with a handle that slides it along
 * its normal. It is a view aid: nothing is written to the document.
 */
import * as THREE from 'three';
import { FrameGate } from '@tweakcad/viewport/src/frameGate';
import { TransformGizmo } from '@tweakcad/viewport/src/TransformGizmo';
import {
  fitFraming,
  homeFraming,
  type FramingView,
  lerpFraming,
  HOME_PHI,
  HOME_THETA,
  type CameraFraming,
} from '@tweakcad/viewport/src/cameraFraming';
import type { FrameDisplay, Vec3 } from '@tweakcad/worker/src/v2/service/types';
import type { AppSettings } from '../../storage/appSettings';
import type { ScenePalette } from '../theme/scene';
import type { SelectionItem } from '../selection';
import { backdropTexture } from './backdrop';
import { HoldGesture } from './holdGesture';
import { HOUSE_LOOK, sectionCapColor, type SceneLook } from './look';
import { ModelScene, SECTION_STENCIL_ORDER } from './ModelScene';
import { dragAction, dragZoom, onPlane, wheelZoom, zoomCentre, zoomRadius, type DragAction } from './navigation';
import { pickAllInView, pickInView, pixelSizeAt, viewRay } from './viewPick';

/** Pixels the pointer may move between press and release for a click. */
const CLICK_DRAG_TOLERANCE = 3;
/** Window events that request a frame. */
const RENDER_ON_INPUT = [
  'pointerdown',
  'pointermove',
  'pointerup',
  'pointercancel',
  'wheel',
  'keydown',
  'keyup',
] as const;

export interface ViewportPointer {
  /** `choose`: an item picked from the Select Other list, in `item`, at the point the press was held. */
  type: 'down' | 'move' | 'up' | 'choose';
  item?: SelectionItem | null;
  clientX: number;
  clientY: number;
  button: number;
  shift: boolean;
  ctrl: boolean;
  alt: boolean;
}

export interface PickModifiers {
  shift: boolean;
  ctrl: boolean;
}

/** A press held still (Select Other): everything under it, where it is, and the keys held. */
export interface HeldPick {
  items: SelectionItem[];
  clientX: number;
  clientY: number;
  modifiers: PickModifiers;
}

const SECTION_FILL = 0x10b981;
const SECTION_OUTLINE = 0x059669;

/** A section view's cut: a plane through `point` (default: the bodies' centre) whose normal points to the half that stays. */
export interface SectionSpec {
  normal: Vec3;
  point?: Vec3;
  /** Told where the cut stands after its handle moves it. */
  onMove?: (point: Vec3) => void;
}

interface SectionState {
  visual: THREE.Mesh;
  outline: THREE.LineSegments;
  cap: THREE.Mesh;
  plane: THREE.Plane;
  normal: THREE.Vector3;
  gizmo: TransformGizmo;
}

export interface ViewState {
  theta: number;
  phi: number;
  radius: number;
  target: [number, number, number];
}

/**
 * The orbit angles that put the camera on the side `normal` points to,
 * looking back along it (THREE.Spherical: theta about +Y from +Z, phi from
 * +Y). Straight up or down is nudged off the pole, as the top and bottom
 * views are.
 */
export function viewAlong(normal: Vec3): { theta: number; phi: number } {
  const [x, y, z] = normal;
  const length = Math.hypot(x, y, z) || 1;
  const phi = Math.min(Math.PI - 0.001, Math.max(0.001, Math.acos(Math.max(-1, Math.min(1, y / length)))));
  const theta = Math.hypot(x, z) < 1e-9 ? 0 : Math.atan2(x, z);
  return { theta, phi };
}

/** The ground grid's spacing, in millimetres, when it has room for every line. */
const GRID_SPACING = 10;
/** Past this many lines across, the grid draws every tenth line, and so on. */
const GRID_LINES = 200;

/** The spacing of a ground grid `size` across: 10 mm, coarsened tenfold until at most 200 lines cross it. */
export function gridStep(size: number): number {
  let step = GRID_SPACING;
  while (size / step > GRID_LINES) step *= 10;
  return step;
}

/**
 * The ground grid on the XZ plane, `size` across and centred on the origin,
 * its two lines through the origin stronger. The coloured axes are the
 * part's origin axes, shown from its Origin. It is drawn as a backdrop:
 * first, writing no depth, so every body draws over it, even where a body
 * reaches below the ground.
 */
export function groundGrid(size: number, palette: ScenePalette['grid']): THREE.Group {
  const half = size / 2;
  const step = gridStep(size);
  const lines: number[] = [];
  const across = (v: number) => lines.push(v, 0, -half, v, 0, half, -half, 0, v, half, 0, v);
  for (let i = Math.ceil(-half / step); i * step <= half + 1e-9; i++) if (i !== 0) across(i * step);
  // The edge, where the size is not a whole number of steps.
  if (Math.abs(half / step - Math.round(half / step)) > 1e-9) {
    across(-half);
    across(half);
  }
  const group = new THREE.Group();
  group.name = 'ground grid';
  const add = (points: number[], color: number, opacity: number) => {
    const segments = new THREE.LineSegments(
      new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(points, 3)),
      new THREE.LineBasicMaterial({ color, transparent: opacity < 1, opacity, depthWrite: false }),
    );
    segments.renderOrder = -1;
    segments.raycast = () => undefined;
    group.add(segments);
  };
  add(lines, palette.line, palette.lineOpacity);
  add([-half, 0, 0, half, 0, 0, 0, 0, -half, 0, 0, half], palette.center, palette.centerOpacity);
  return group;
}

function disposeGroup(group: THREE.Group): void {
  for (const child of group.children) {
    const segments = child as THREE.LineSegments;
    segments.geometry.dispose();
    (segments.material as THREE.Material).dispose();
  }
}

/**
 * The vertical field of view, in degrees, of a picture `targetAspect` wide
 * that holds everything a view `sourceAspect` wide shows at `fov`: wider
 * where the picture is narrower than the view, unchanged otherwise.
 */
export function pictureFov(fov: number, sourceAspect: number, targetAspect: number): number {
  const half = THREE.MathUtils.degToRad(fov) / 2;
  const widen = Math.max(1, sourceAspect / targetAspect);
  return THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(half) * widen));
}

type Navigation = AppSettings['navigation'];

export class Viewport {
  readonly model = new ModelScene();
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(45, 1, 0.1, 10000);
  private readonly frames = new FrameGate();
  private readonly onInput = (): void => this.frames.request();
  private readonly raycaster = new THREE.Raycaster();
  private look: SceneLook = HOUSE_LOOK;
  private readonly lookListeners = new Set<() => void>();
  private backdrop: THREE.Texture | null = null;
  private grid = new THREE.Group();
  /** A sketch draws its own grid: the ground grid hides meanwhile, whatever the setting. */
  private gridHidden = false;
  private navigation: Navigation = {
    mouse: 'tweakcad',
    invertZoom: false,
    zoomToPointer: true,
    orbitAround: 'center',
  };
  private disposed = false;
  private readonly cleanups: (() => void)[] = [];

  private spherical = new THREE.Spherical(50, Math.PI / 3, Math.PI / 4);
  private target = new THREE.Vector3();
  /** What the drag under way does, or null when there is none. */
  private drag: DragAction | null = null;
  /** The point an orbit turns about, when it is not the view's centre. */
  private orbitPivot: THREE.Vector3 | null = null;
  private lastMouse = { x: 0, y: 0 };
  private downAt: { x: number; y: number } | null = null;
  private pointerTaken = false;

  private animating = false;
  private animStart = { theta: 0, phi: 0 };
  private animEnd = { theta: 0, phi: 0 };
  private animFraming: { from: CameraFraming; to: CameraFraming } | null = null;
  private animStartTime = 0;
  private readonly animDuration = 400;
  /** A box framed with what is drawn: the curves of the sketch being edited, which the sketch session draws itself. */
  private framedToo: (() => readonly [Vec3, Vec3] | null) | null = null;

  private picking = true;
  private hoverListener: ((item: SelectionItem | null) => void) | null = null;
  private clickListener: ((item: SelectionItem | null, modifiers: PickModifiers) => void) | null = null;
  private pointerHandler: ((e: ViewportPointer) => boolean) | null = null;
  private holdListener: ((held: HeldPick) => void) | null = null;
  /** The keys held at the press a hold opens the list for. */
  private holdModifiers: PickModifiers = { shift: false, ctrl: false };
  private readonly hold = new HoldGesture((x, y) => this.held(x, y));
  private section: SectionState | null = null;

  constructor(canvas: HTMLCanvasElement) {
    // preserveDrawingBuffer lets screenshots read the canvas back.
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true, stencil: true });
    this.renderer.setPixelRatio(window.devicePixelRatio);
    // Materials carry their own clipping planes (the section view).
    this.renderer.localClippingEnabled = true;
    this.scene.add(this.model.root);
    this.setupLighting();
    this.applyLook(HOUSE_LOOK, true);
    this.updateCamera();
    this.setupControls(canvas);
    for (const type of RENDER_ON_INPUT) window.addEventListener(type, this.onInput, { capture: true, passive: true });
    this.animate();
  }

  /** Draws a frame on the next animation tick; call after changing the scene from outside. */
  requestRender(): void {
    this.frames.request();
  }

  /** Renders every frame until the returned function is called. */
  holdContinuousRender(): () => void {
    return this.frames.hold();
  }

  /** Hides the ground grid while a sketch draws its own, whatever the grid setting. */
  setGridHidden(hidden: boolean): void {
    if (this.gridHidden === hidden) return;
    this.gridHidden = hidden;
    this.grid.visible = this.look.grid.visible && !hidden;
    this.requestRender();
  }

  /** Draws in `look` from the next frame, and tells the look's listeners. */
  setLook(look: SceneLook): void {
    if (look === this.look) return;
    this.applyLook(look, false);
    this.requestRender();
    for (const listener of this.lookListeners) listener();
  }

  /** How the view draws now. */
  getLook(): SceneLook {
    return this.look;
  }

  /** Calls `listener` after each `setLook`; returns a function that stops it. */
  onLookChange(listener: () => void): () => void {
    this.lookListeners.add(listener);
    return () => this.lookListeners.delete(listener);
  }

  /** How the mouse moves the view from the next press. */
  setNavigation(navigation: Navigation): void {
    this.navigation = { ...navigation };
  }

  private applyLook(look: SceneLook, first: boolean): void {
    const before = this.look;
    this.look = look;
    if (first || look.palette.backdrop !== before.palette.backdrop) {
      this.backdrop?.dispose();
      this.backdrop = backdropTexture(look.palette.backdrop);
      this.scene.background = this.backdrop;
    }
    if (first || look.grid.size !== before.grid.size || look.palette.grid !== before.palette.grid) {
      this.scene.remove(this.grid);
      disposeGroup(this.grid);
      this.grid = groundGrid(look.grid.size, look.palette.grid);
      this.scene.add(this.grid);
    }
    this.grid.visible = look.grid.visible && !this.gridHidden;
    if (this.section) (this.section.cap.material as THREE.MeshPhongMaterial).color.setHex(sectionCapColor(look));
    this.model.setLook(look);
  }

  /** The scene, for a session that draws into it. */
  getScene(): THREE.Scene {
    return this.scene;
  }

  getCamera(): THREE.PerspectiveCamera {
    return this.camera;
  }

  getCanvas(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  resize(w: number, h: number): void {
    this.renderer.setSize(w, h, false);
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.camera.aspect = w / Math.max(h, 1);
    this.camera.updateProjectionMatrix();
    this.requestRender();
  }

  // ---- Picking ----

  /** Hover and click picks on or off (off while something else owns the pointer). */
  setPicking(on: boolean): void {
    this.picking = on;
    if (!on) this.hoverListener?.(null);
  }

  onHover(listener: ((item: SelectionItem | null) => void) | null): void {
    this.hoverListener = listener;
  }

  onClick(listener: ((item: SelectionItem | null, modifiers: PickModifiers) => void) | null): void {
    this.clickListener = listener;
  }

  /** A handler that sees pointer events first; returning true takes the event. */
  setPointerHandler(handler: ((e: ViewportPointer) => boolean) | null): void {
    this.pointerHandler = handler;
  }

  /** Hears a left press held still (Select Other); null turns the hold off. */
  onHold(listener: ((held: HeldPick) => void) | null): void {
    this.holdListener = listener;
    if (!listener) this.hold.cancel();
  }

  /**
   * An item chosen from the Select Other list, taken as a click on it: by
   * the pointer handler when one is set (a panel), which may refuse it,
   * otherwise by the click listener.
   */
  choose(item: SelectionItem, at: { clientX: number; clientY: number }, modifiers: PickModifiers): void {
    if (this.pointerHandler) {
      this.pointerHandler({ type: 'choose', item, ...at, button: 0, ...modifiers, alt: false });
      return;
    }
    this.clickListener?.(item, modifiers);
  }

  /** The Select Other list closed: a press it opened for is over, wherever it was released. */
  endHold(): void {
    if (!this.hold.up()) return;
    this.downAt = null;
    this.drag = null;
    this.orbitPivot = null;
  }

  /** Everything under a screen point the pick filter takes, hidden or not, nearest first. */
  pickAllAt(clientX: number, clientY: number): SelectionItem[] {
    if (!this.rayAt(clientX, clientY)) return [];
    this.scene.updateMatrixWorld();
    return pickAllInView(this.model, this.camera, this.raycaster, this.renderer.domElement.clientHeight, this.target);
  }

  /** The press was held still: the drag it started stops, and the listener hears what lies under it. */
  private held(clientX: number, clientY: number): void {
    this.drag = null;
    this.orbitPivot = null;
    this.hoverListener?.(null);
    this.holdListener?.({ items: this.pickAllAt(clientX, clientY), clientX, clientY, modifiers: this.holdModifiers });
  }

  /** Scene units per screen pixel at `point` (default: the orbit target). */
  pixelSize(point: THREE.Vector3 = this.target): number {
    return pixelSizeAt(this.camera, this.renderer.domElement.clientHeight, point);
  }

  private rayAt(clientX: number, clientY: number): boolean {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return false;
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    viewRay(this.raycaster, this.camera, ndc);
    return true;
  }

  /** The item under a screen point. */
  pickAt(clientX: number, clientY: number): SelectionItem | null {
    if (!this.rayAt(clientX, clientY)) return null;
    this.scene.updateMatrixWorld();
    return pickInView(this.model, this.camera, this.raycaster, this.renderer.domElement.clientHeight, this.target);
  }

  /**
   * Where a screen point meets a frame's xy plane, in that frame's
   * coordinates, with the scene units per pixel there. Null when the ray
   * runs parallel to the plane.
   */
  planePoint(
    clientX: number,
    clientY: number,
    frame: FrameDisplay,
  ): { uv: [number, number]; at: THREE.Vector3; pixel: number } | null {
    if (!this.rayAt(clientX, clientY)) return null;
    const origin = new THREE.Vector3(...frame.origin);
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(new THREE.Vector3(...frame.normal), origin);
    const at = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(plane, at)) return null;
    const d = at.clone().sub(origin);
    return {
      uv: [d.dot(new THREE.Vector3(...frame.x)), d.dot(new THREE.Vector3(...frame.y))],
      at,
      pixel: this.pixelSize(at),
    };
  }

  /** A scene point in CSS pixels relative to the canvas, or null behind the camera. */
  toScreen(p: Vec3): { x: number; y: number } | null {
    const v = new THREE.Vector3(...p).project(this.camera);
    if (v.z > 1) return null;
    const canvas = this.renderer.domElement;
    return { x: ((v.x + 1) / 2) * canvas.clientWidth, y: ((1 - v.y) / 2) * canvas.clientHeight };
  }

  // ---- Camera ----

  zoomIn(): void {
    this.animFraming = null;
    this.spherical.radius = this.zoomTo(this.spherical.radius * 0.8);
    this.updateCamera();
  }

  zoomOut(): void {
    this.animFraming = null;
    this.spherical.radius = this.zoomTo(this.spherical.radius * 1.25);
    this.updateCamera();
  }

  /**
   * Sets a box Fit All and Home frame with what is drawn, read when they run
   * (the open sketch's curves); returns the function that drops it.
   */
  frameToo(box: () => readonly [Vec3, Vec3] | null): () => void {
    this.framedToo = box;
    return () => {
      if (this.framedToo === box) this.framedToo = null;
    };
  }

  /** `box` grown to hold what `frameToo` set. */
  private withFramedToo(box: THREE.Box3): THREE.Box3 {
    const extra = this.framedToo?.();
    if (extra) box.union(new THREE.Box3(new THREE.Vector3(...extra[0]), new THREE.Vector3(...extra[1])));
    return box;
  }

  /** The view a framing from orbit angles is for: this camera's field, aspect and up. */
  private framingView(theta: number, phi: number): FramingView {
    return { fov: this.camera.fov, aspect: this.camera.aspect, theta, phi, up: this.camera.up.clone() };
  }

  /** Frames what is drawn. */
  fitToView(): void {
    const framing = fitFraming(
      this.withFramedToo(this.model.shownBox()),
      this.framingView(this.spherical.theta, this.spherical.phi),
    );
    if (!framing) return;
    this.animFraming = null;
    this.target.copy(framing.target);
    this.spherical.radius = framing.radius;
    this.updateCamera();
  }

  /** Animates to the home angles, framing what is drawn (the standard planes when nothing is). */
  resetView(): void {
    this.animateToView(
      HOME_THETA,
      HOME_PHI,
      homeFraming(this.withFramedToo(this.model.framingBox()), this.framingView(HOME_THETA, HOME_PHI)),
    );
  }

  setStandardView(view: 'front' | 'back' | 'top' | 'bottom' | 'left' | 'right' | 'home'): void {
    if (view === 'home') return this.resetView();
    // THREE.Spherical: theta is the azimuth from +Z about Y, phi the polar angle from +Y.
    const views = {
      front: { theta: 0, phi: Math.PI / 2 },
      back: { theta: Math.PI, phi: Math.PI / 2 },
      top: { theta: 0, phi: 0.001 },
      bottom: { theta: 0, phi: Math.PI - 0.001 },
      right: { theta: Math.PI / 2, phi: Math.PI / 2 },
      left: { theta: -Math.PI / 2, phi: Math.PI / 2 },
    };
    const v = views[view];
    this.animateToView(v.theta, v.phi);
  }

  /** Animates to orbit angles; `framed` also frames the model as Home does. */
  goToView(theta: number, phi: number, framed = false): void {
    this.animateToView(
      theta,
      phi,
      framed ? homeFraming(this.model.framingBox(), this.framingView(theta, phi)) : undefined,
    );
  }

  /** Animates to orbit angles looking at a sketch plane, framing the model about a centre on the plane. */
  goToPlane(theta: number, phi: number, plane: FrameDisplay): void {
    const framing = homeFraming(this.model.framingBox(), this.framingView(theta, phi));
    this.animateToView(theta, phi, onPlane(framing, plane.origin, plane.normal));
  }

  getViewState(): ViewState {
    return {
      theta: this.spherical.theta,
      phi: this.spherical.phi,
      radius: this.spherical.radius,
      target: [this.target.x, this.target.y, this.target.z],
    };
  }

  restoreViewState(state: ViewState): void {
    this.target.set(...state.target);
    this.spherical.radius = state.radius;
    this.animateToView(state.theta, state.phi);
  }

  getCameraQuaternion(): THREE.Quaternion {
    return this.camera.quaternion.clone();
  }

  /** The camera's up vector, so a sketch's axes map to screen right and up. */
  setCameraUp(up: Vec3): void {
    this.camera.up.set(...up);
    this.camera.lookAt(this.target);
    this.requestRender();
  }

  /** The canvas as a JPEG data URL, with a camera move that is under way finished first. */
  screenshot(quality = 0.8): string {
    this.finishAnimation();
    this.renderer.render(this.scene, this.camera);
    return this.renderer.domElement.toDataURL('image/jpeg', quality);
  }

  /**
   * The view drawn once at `width` × `height` pixels in `look`, as a copy;
   * the canvas keeps its own size and look. Where the picture's shape
   * differs from the view's, its field widens, so everything on screen is
   * in it. Null where the copy cannot be made.
   */
  picture(look: SceneLook, width: number, height: number): OffscreenCanvas | null {
    if (typeof OffscreenCanvas === 'undefined') return null;
    this.finishAnimation();
    const own = this.look;
    const size = this.renderer.getSize(new THREE.Vector2());
    const ratio = this.renderer.getPixelRatio();
    const { fov, aspect } = this.camera;
    const copy = new OffscreenCanvas(width, height);
    try {
      this.applyLook(look, false);
      this.renderer.setPixelRatio(1);
      this.renderer.setSize(width, height, false);
      this.camera.aspect = width / height;
      this.camera.fov = pictureFov(fov, aspect, this.camera.aspect);
      this.camera.updateProjectionMatrix();
      this.renderer.render(this.scene, this.camera);
      copy.getContext('2d')?.drawImage(this.renderer.domElement, 0, 0);
    } finally {
      this.applyLook(own, false);
      this.renderer.setPixelRatio(ratio);
      this.renderer.setSize(size.x, size.y, false);
      this.camera.fov = fov;
      this.camera.aspect = aspect;
      this.camera.updateProjectionMatrix();
      this.renderer.render(this.scene, this.camera);
    }
    return copy;
  }

  /**
   * The camera's distance after zooming toward `wanted`: zooming out stops
   * at 1000 mm or twice the ground grid's size, whichever is more.
   */
  private zoomTo(wanted: number): number {
    return zoomRadius(this.spherical.radius, wanted, Math.max(1000, 2 * this.look.grid.size));
  }

  /** Ends a camera move under way at its end. */
  private finishAnimation(): void {
    if (!this.animating) return;
    this.animStartTime = performance.now() - this.animDuration;
    this.updateAnimation();
  }

  // ---- Section ----

  /**
   * Starts a section cut, or moves it, or with null ends it. The half of
   * the bodies the normal points away from is cut off; the cut starts
   * through `spec.point`, by default the bodies' centre. A translucent
   * rectangle shows the plane, with a handle that slides it along its
   * normal as it is dragged.
   */
  setSection(spec: SectionSpec | null): void {
    this.requestRender();
    if (this.section) {
      const s = this.section;
      s.gizmo.dispose();
      this.scene.remove(s.visual, s.outline, s.cap);
      s.visual.geometry.dispose();
      (s.visual.material as THREE.Material).dispose();
      s.outline.geometry.dispose();
      (s.outline.material as THREE.Material).dispose();
      (s.cap.material as THREE.Material).dispose();
      this.section = null;
      this.model.setClipping(null);
    }
    if (!spec) return;

    const normal = new THREE.Vector3(...spec.normal).normalize();
    const box = this.model.bodiesBox();
    const centre = box.isEmpty() ? new THREE.Vector3() : box.getCenter(new THREE.Vector3());
    const point = spec.point ? new THREE.Vector3(...spec.point) : centre;
    const size = box.isEmpty() ? 200 : box.getSize(new THREE.Vector3()).length() * 1.2 + 20;

    // Local z along the normal, so the handle's z arrow slides the cut.
    const ref = Math.abs(normal.y) < 0.99 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
    const u = new THREE.Vector3().crossVectors(ref, normal).normalize();
    const v = new THREE.Vector3().crossVectors(normal, u).normalize();
    const basis = new THREE.Matrix4().makeBasis(u, v, normal).setPosition(point);

    const geometry = new THREE.PlaneGeometry(size, size);
    const visual = new THREE.Mesh(
      geometry,
      new THREE.MeshBasicMaterial({
        color: SECTION_FILL,
        transparent: true,
        opacity: 0.1,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    visual.applyMatrix4(basis);
    visual.renderOrder = 1460;
    visual.raycast = () => undefined;
    const outline = new THREE.LineSegments(
      new THREE.EdgesGeometry(geometry),
      new THREE.LineBasicMaterial({ color: SECTION_OUTLINE, transparent: true, opacity: 0.85 }),
    );
    outline.applyMatrix4(basis);
    outline.renderOrder = 1461;
    // Opaque, so it draws after the stencil passes; not cut, as it lies on the plane. It resets the stencil where it draws.
    const cap = new THREE.Mesh(
      geometry,
      new THREE.MeshPhongMaterial({
        color: sectionCapColor(this.look),
        specular: 0x111111,
        shininess: 10,
        side: THREE.DoubleSide,
        stencilWrite: true,
        stencilRef: 0,
        stencilFunc: THREE.NotEqualStencilFunc,
        stencilFail: THREE.ReplaceStencilOp,
        stencilZFail: THREE.ReplaceStencilOp,
        stencilZPass: THREE.ReplaceStencilOp,
      }),
    );
    cap.applyMatrix4(basis);
    cap.renderOrder = SECTION_STENCIL_ORDER + 1;
    cap.raycast = () => undefined;
    this.scene.add(visual, outline, cap);

    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, point);
    this.model.setClipping([plane]);
    const gizmo = new TransformGizmo(this.scene, this.camera, this.renderer.domElement, () => undefined);
    const follow = () => {
      outline.position.copy(visual.position);
      cap.position.copy(visual.position);
      plane.setFromNormalAndCoplanarPoint(normal, visual.position);
      this.requestRender();
    };
    const moved = () => {
      follow();
      spec.onMove?.([visual.position.x, visual.position.y, visual.position.z]);
    };
    gizmo.attach(
      visual,
      { mode: 'translate', space: 'local', showX: false, showY: false, showZ: true },
      { onChange: moved, onCommit: moved },
    );
    this.section = { visual, outline, cap, plane, normal, gizmo };
  }

  /** The section's cut, if there is one: where it stands and its normal (world space). */
  sectionCut(): { point: Vec3; normal: Vec3 } | null {
    if (!this.section) return null;
    const { visual, normal } = this.section;
    return { point: [visual.position.x, visual.position.y, visual.position.z], normal: [normal.x, normal.y, normal.z] };
  }

  /** Moves the cut to stand at `point`, keeping its normal; not while its handle is being dragged. */
  moveSection(point: Vec3): void {
    const s = this.section;
    if (!s || s.gizmo.isDragging()) return;
    s.visual.position.set(...point);
    s.visual.updateMatrixWorld();
    s.outline.position.copy(s.visual.position);
    s.cap.position.copy(s.visual.position);
    s.plane.setFromNormalAndCoplanarPoint(s.normal, s.visual.position);
    this.requestRender();
  }

  /** The section's cut plane (world space), or null when there is none. */
  sectionPlane(): THREE.Plane | null {
    return this.section ? this.section.plane.clone() : null;
  }

  dispose(): void {
    this.disposed = true;
    this.hold.cancel();
    this.setSection(null);
    for (const type of RENDER_ON_INPUT) window.removeEventListener(type, this.onInput, { capture: true });
    for (const c of this.cleanups) c();
    this.model.dispose();
    this.scene.remove(this.grid);
    disposeGroup(this.grid);
    this.backdrop?.dispose();
    this.renderer.dispose();
  }

  private animate = (): void => {
    if (this.disposed) return;
    if (this.animating) this.updateAnimation();
    if (this.frames.take()) this.renderer.render(this.scene, this.camera);
    requestAnimationFrame(this.animate);
  };

  private setupLighting(): void {
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.6));
    const key = new THREE.DirectionalLight(0xffffff, 0.8);
    key.position.set(5, 10, 7);
    this.scene.add(key);
    const fill = new THREE.DirectionalLight(0xffffff, 0.3);
    fill.position.set(-5, -5, -7);
    this.scene.add(fill);
  }

  private updateCamera(): void {
    this.camera.position.copy(new THREE.Vector3().setFromSpherical(this.spherical).add(this.target));
    this.camera.lookAt(this.target);
    this.requestRender();
  }

  private animateToView(theta: number, phi: number, framing?: CameraFraming): void {
    this.animFraming = framing
      ? { from: { target: this.target.clone(), radius: this.spherical.radius }, to: framing }
      : null;
    this.animStart = { theta: this.spherical.theta, phi: this.spherical.phi };
    let dTheta = theta - this.animStart.theta;
    while (dTheta > Math.PI) dTheta -= 2 * Math.PI;
    while (dTheta < -Math.PI) dTheta += 2 * Math.PI;
    this.animEnd = { theta: this.animStart.theta + dTheta, phi };
    this.animStartTime = performance.now();
    this.animating = true;
    this.requestRender();
  }

  private updateAnimation(): void {
    let t = Math.min((performance.now() - this.animStartTime) / this.animDuration, 1);
    t = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    this.spherical.theta = this.animStart.theta + (this.animEnd.theta - this.animStart.theta) * t;
    this.spherical.phi = this.animStart.phi + (this.animEnd.phi - this.animStart.phi) * t;
    if (this.animFraming) {
      const out = { target: this.target, radius: 0 };
      lerpFraming(this.animFraming.from, this.animFraming.to, t, out);
      this.spherical.radius = out.radius;
    }
    this.updateCamera();
    if (t >= 1) {
      this.animating = false;
      this.animFraming = null;
    }
  }

  /**
   * Orbits by a drag of `dx`, `dy` pixels: about the view's centre, or with
   * a pivot, turning the camera and its centre together about the pivot,
   * so the point under the pointer stays put.
   */
  private orbit(dx: number, dy: number): void {
    const before = this.camera.quaternion.clone();
    this.spherical.theta -= dx * 0.005;
    this.spherical.phi = Math.max(0.1, Math.min(Math.PI - 0.1, this.spherical.phi - dy * 0.005));
    const pivot = this.orbitPivot;
    if (!pivot) return;
    // The turn the camera makes about its centre, applied about the pivot instead.
    this.camera.position.setFromSpherical(this.spherical).add(this.target);
    this.camera.lookAt(this.target);
    const turn = this.camera.quaternion.clone().multiply(before.invert());
    this.target.sub(pivot).applyQuaternion(turn).add(pivot);
  }

  /** Where the pointer meets the shown bodies, or null over empty space. */
  private pointOnBodies(clientX: number, clientY: number): THREE.Vector3 | null {
    if (!this.rayAt(clientX, clientY)) return null;
    this.scene.updateMatrixWorld();
    return this.model.surfacePoint(this.raycaster);
  }

  private pointerEvent(type: ViewportPointer['type'], e: MouseEvent): boolean {
    if (!this.pointerHandler) return false;
    return this.pointerHandler({
      type,
      clientX: e.clientX,
      clientY: e.clientY,
      button: e.button,
      shift: e.shiftKey,
      ctrl: e.ctrlKey || e.metaKey,
      alt: e.altKey,
    });
  }

  private setupControls(canvas: HTMLCanvasElement): void {
    const on = <K extends keyof HTMLElementEventMap>(
      type: K,
      fn: (e: HTMLElementEventMap[K]) => void,
      options?: AddEventListenerOptions,
    ) => {
      canvas.addEventListener(type, fn, options);
      this.cleanups.push(() => canvas.removeEventListener(type, fn, options));
    };

    on('mousedown', (e) => {
      // A press in the view ends typing in a field over it, as a press anywhere would.
      const active = document.activeElement;
      if (active instanceof HTMLElement && active !== document.body) active.blur();
      // A press on the section's handle drags the cut; the view neither orbits nor picks.
      if (this.section?.gizmo.isDragging() && e.button === 0) {
        e.preventDefault();
        this.pointerTaken = true;
        return;
      }
      // A handler that takes a left press owns the gesture until release; other buttons still orbit and pan.
      // Its press keeps focus where the handler put it (a field it opened), so the browser does not move it.
      if (this.pointerEvent('down', e) && e.button === 0) {
        e.preventDefault();
        this.pointerTaken = true;
        return;
      }
      // A left press held still opens the Select Other list.
      if (e.button === 0 && this.picking && this.holdListener) {
        this.holdModifiers = { shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey };
        this.hold.down(e.clientX, e.clientY);
      }
      this.drag = dragAction(this.navigation.mouse, {
        button: e.button,
        shift: e.shiftKey,
        ctrl: e.ctrlKey || e.metaKey,
      });
      this.orbitPivot =
        this.drag === 'orbit' && this.navigation.orbitAround === 'pointer'
          ? this.pointOnBodies(e.clientX, e.clientY)
          : null;
      this.lastMouse = { x: e.clientX, y: e.clientY };
      this.downAt = e.button === 0 ? { x: e.clientX, y: e.clientY } : null;
      e.preventDefault();
    });

    on('mousemove', (e) => {
      this.hold.move(e.clientX, e.clientY);
      // While the Select Other list is open the press neither orbits nor hovers.
      if (this.hold.opened) return;
      const taken = this.pointerEvent('move', e);
      if (!this.drag) {
        // A press that neither orbits, pans nor zooms still picks, and the pointer still hovers while it is held.
        if (!taken && this.picking && !this.pointerTaken) this.hoverListener?.(this.pickAt(e.clientX, e.clientY));
        else if (taken) this.hoverListener?.(null);
        return;
      }
      const dx = e.clientX - this.lastMouse.x;
      const dy = e.clientY - this.lastMouse.y;
      this.animFraming = null;
      if (this.drag === 'pan') {
        const speed = 0.05 * this.spherical.radius * 0.01;
        const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrix, 0);
        const up = new THREE.Vector3().setFromMatrixColumn(this.camera.matrix, 1);
        this.target.addScaledVector(right, -dx * speed).addScaledVector(up, dy * speed);
      } else if (this.drag === 'zoom') {
        this.spherical.radius = this.zoomTo(this.spherical.radius * dragZoom(dy, this.navigation.invertZoom));
      } else {
        this.animating = false;
        this.orbit(dx, dy);
      }
      this.updateCamera();
      this.lastMouse = { x: e.clientX, y: e.clientY };
    });

    on('mouseup', (e) => {
      // The release of a press that opened the Select Other list is no click.
      if (e.button === 0 && this.hold.up()) {
        this.pointerTaken = false;
        this.downAt = null;
        this.drag = null;
        this.orbitPivot = null;
        return;
      }
      const taken = this.pointerEvent('up', e) || this.pointerTaken;
      this.pointerTaken = false;
      if (!taken && this.downAt && e.button === 0 && this.picking && this.clickListener) {
        if (Math.hypot(e.clientX - this.downAt.x, e.clientY - this.downAt.y) <= CLICK_DRAG_TOLERANCE) {
          this.clickListener(this.pickAt(e.clientX, e.clientY), { shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey });
        }
      }
      this.downAt = null;
      this.drag = null;
      this.orbitPivot = null;
    });

    on('mouseleave', () => {
      this.hold.cancel();
      this.drag = null;
      this.orbitPivot = null;
      this.downAt = null;
      this.hoverListener?.(null);
    });

    on(
      'wheel',
      (e) => {
        e.preventDefault();
        this.hold.cancel();
        this.animFraming = null;
        const radius = this.zoomTo(
          this.spherical.radius * wheelZoom(e.deltaY, e.deltaMode, this.navigation.invertZoom),
        );
        if (this.navigation.zoomToPointer && this.rayAt(e.clientX, e.clientY)) {
          // Zoom toward the cursor: move the target toward the point under it, on the plane through the target.
          const view = new THREE.Vector3();
          this.camera.getWorldDirection(view);
          const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(view, this.target);
          const point = new THREE.Vector3();
          if (this.raycaster.ray.intersectPlane(plane, point)) {
            this.target.copy(zoomCentre(this.target, point, this.spherical.radius, radius));
          }
        }
        this.spherical.radius = radius;
        this.updateCamera();
      },
      { passive: false },
    );

    on('contextmenu', (e) => e.preventDefault());
  }
}
