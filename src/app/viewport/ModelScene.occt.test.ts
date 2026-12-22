/**
 * The viewport's scene over a real display: raycasts as the pointer makes
 * them land on faces, edges, regions and standard planes through the pick
 * tables, and the keys they give are the ones the service picks.
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { make_gcs_wrapper } from '@salusoft89/planegcs';
import { OcctKernel } from 'occt-wasm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Docs } from '@tweakcad/worker/src/v2/assemblyDocs';
import { DocBuilder } from '@tweakcad/worker/src/v2/docBuilder';
import { fixedFrame } from '@tweakcad/worker/src/v2/primitivesDocs';
import { EvaluationService } from '@tweakcad/worker/src/v2/service/service';
import type { Display, PickTarget } from '@tweakcad/worker/src/v2/service/types';
import { pickReference } from '../picking';
import { sketchToolPicking } from '../modeling/sketchPicking';
import { ALL_PICKS, ModelScene } from './ModelScene';
import { diffuseMatcap, isMetal, type BodyMaterial } from './bodyMaterial';
import { HOUSE_LOOK, type SceneLook } from './look';
import { SCENE_PALETTES } from '../theme/scene';
import { CONSTRUCTION_PLANE_SIZE, DEFAULT_BODY_COLORS } from './style';

/** Whether a body material glows, under either shading. */
const glows = (m: BodyMaterial) => (isMetal(m) ? m.glow.getHex() > 0 : m.emissiveIntensity > 0);

let k: OcctKernel;
let service: EvaluationService;

beforeAll(async () => {
  k = await OcctKernel.init();
  const here = dirname(fileURLToPath(import.meta.url));
  const wasm = [3, 4, 5]
    .map((up) =>
      resolvePath(here, '../'.repeat(up), 'node_modules/@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm'),
    )
    .find((p) => existsSync(p));
  if (!wasm) throw new Error('planegcs.wasm not found');
  service = new EvaluationService(k, await make_gcs_wrapper(realpathSync(wasm)));
}, 60_000);

afterAll(() => {
  service.release();
  k.releaseAll();
});

/** A 60 × 40 × 10 plate with a 6 mm hole through it at (45, 20). */
function plate() {
  const d = new DocBuilder();
  const s = d.sketch('xy', (x) => x.rect(0, 0, 60, 40));
  const extrude = d.extrude({ sketch: s.feature, profiles: [s.region([1, 1])], sides: [{ distance: '10 mm' }] });
  const hole = d.sketch('xy', (x) => x.circle(45, 20, 3));
  const cut = d.extrude({
    sketch: hole.feature,
    profiles: [hole.region([45, 20])],
    sides: [{ throughAll: true }],
    op: 'cut',
  });
  return { doc: d.document(), part: d.partId, extrude, cut };
}

function ray(origin: [number, number, number], direction: [number, number, number]): THREE.Raycaster {
  return new THREE.Raycaster(new THREE.Vector3(...origin), new THREE.Vector3(...direction).normalize());
}

describe('ModelScene', { timeout: 60_000 }, () => {
  let display: Display;
  let scene: ModelScene;
  let part: string;
  let extrude: string;
  let cut: string;

  beforeAll(() => {
    const p = plate();
    part = p.part;
    extrude = p.extrude;
    cut = p.cut;
    display = service.evaluate(p.doc);
    expect(display.pauses).toEqual([]);
    scene = new ModelScene();
    scene.setDisplay(display, { part });
  });

  const kindOf = (key: number) => display.entities[key]?.kind;

  it('picks the top face from above, and the service picks the same key', async () => {
    const item = scene.pick(ray([10, 10, 100], [0, 0, -1]), 0.5);
    expect(item && 'key' in item).toBe(true);
    if (!item || !('key' in item)) return;
    expect(kindOf(item.key)).toBe('face');
    const picked = await pickReference(service, item);
    expect(picked && 'reference' in picked && 'entity' in (picked.reference as object)).toBe(true);
  });

  it('prefers an edge in reach over the face it bounds', () => {
    const item = scene.pick(ray([30, -50, 9.9], [0, 1, 0]), 0.5);
    expect(item && 'key' in item && kindOf(item.key)).toBe('edge');
  });

  it('picks the face when only faces may be picked', () => {
    scene.setPickFilter(new Set(['face']));
    const item = scene.pick(ray([30, -50, 9.9], [0, 1, 0]), 0.5);
    scene.setPickFilter(new Set(['face', 'edge', 'sketchCurve', 'sketchPoint', 'region', 'construction', 'standard']));
    expect(item && 'key' in item && kindOf(item.key)).toBe('face');
  });

  it('does not pick a region through the plate where only regions are picked, unless a preview covers them', () => {
    scene.setPickFilter(new Set(['region']));
    const under = () => scene.pick(ray([10, 10, 100], [0, 0, -1]), 0.01);
    const through = scene.pick(ray([46, 21, 100], [0, 0, -1]), 0.01);
    const hidden = under();
    scene.setRegionsOccluded(false);
    const previewing = under();
    scene.setRegionsOccluded(true);
    scene.setPickFilter(new Set(['face', 'edge', 'sketchCurve', 'sketchPoint', 'region', 'construction', 'standard']));
    expect(hidden).toBeNull();
    expect(previewing && 'key' in previewing && kindOf(previewing.key)).toBe('region');
    expect(through && 'key' in through && kindOf(through.key)).toBe('region');
  });

  it('lists everything under the ray the filter takes, hidden or not, nearest first', () => {
    const all = scene.pickAll(ray([10, 10, 100], [0, 0, -1]), 0.01);
    const kinds = all.map((i) => ('key' in i ? kindOf(i.key) : 'standard' in i ? 'standard' : '?'));
    // The top face, then what the plate hides: its bottom face, the profile under it, the XY plane.
    expect(kinds[0]).toBe('face');
    expect(kinds.filter((k) => k === 'face')).toHaveLength(2);
    expect(kinds).toContain('region');
    expect(kinds).toContain('standard');
    expect(new Set(all.map((i) => JSON.stringify(i))).size).toBe(all.length);
    scene.setPickFilter(new Set(['region']));
    const regions = scene.pickAll(ray([10, 10, 100], [0, 0, -1]), 0.01);
    scene.setPickFilter(new Set(['face', 'edge', 'sketchCurve', 'sketchPoint', 'region', 'construction', 'standard']));
    expect(regions.length).toBeGreaterThan(0);
    expect(regions.every((i) => 'key' in i && kindOf(i.key) === 'region')).toBe(true);
  });

  it('holds an edge to five screen pixels where it lies, so a click inside a face away from it picks the face', () => {
    // The ray runs 0.4 mm below the plate's top front edge (z = 10) into the front face.
    const at = ray([30, -50, 9.6], [0, 1, 0]);
    const eightPixels = scene.pick(at, 1, () => 0.05);
    const fourPixels = scene.pick(at, 1, () => 0.1);
    expect(eightPixels && 'key' in eightPixels && kindOf(eightPixels.key)).toBe('face');
    expect(fourPixels && 'key' in fourPixels && kindOf(fourPixels.key)).toBe('edge');
  });

  it('picks a body vertex only where vertices are asked for, highlights it, and the service measures between two', () => {
    const corner = (x: number, y: number) => scene.pick(ray([x, y, 100], [0, 0, -1]), 0.5);
    const unasked = corner(60, 40);
    scene.setPickFilter(new Set(['face', 'edge', 'vertex']));
    const far = corner(60, 40);
    const near = corner(0, 40);
    // Through the top face at (50, 30) on to the bottom corner (60, 40, 0): the face hides the corner.
    const hidden = scene.pick(ray([-40, -60, 100], [1, 1, -1]), 0.5);
    scene.setPickFilter(ALL_PICKS);
    expect(unasked && 'key' in unasked && kindOf(unasked.key)).toBe('edge');
    expect(far && 'key' in far && kindOf(far.key)).toBe('vertex');
    expect(near && 'key' in near && kindOf(near.key)).toBe('vertex');
    expect(hidden && 'key' in hidden && kindOf(hidden.key)).toBe('face');
    scene.setSelection([far!]);
    expect(scene.overlayCount.selection).toBe(1);
    scene.setSelection([]);
    if (!far || !('key' in far) || !near || !('key' in near)) return;
    expect(service.measure('distance', [far.key, near.key])).toMatchObject({ value: expect.closeTo(60, 6) });
  });

  it('picks the hole sketch region through the hole, and a standard plane where nothing else is', () => {
    const region = scene.pick(ray([46, 21, 100], [0, 0, -1]), 0.01);
    expect(region && 'key' in region && kindOf(region.key)).toBe('region');
    const standard = scene.pick(ray([-20, -10, 100], [0, 0, -1]), 0.01);
    expect(standard).toEqual({ standard: 'xy' });
    scene.setOriginShown(new Set());
    expect(scene.pick(ray([-20, -10, 100], [0, 0, -1]), 0.01)).toBeNull();
    // Each plane on its own: with XY hidden, the ray no longer lands on it.
    scene.setOriginShown(new Set(['xz', 'yz']));
    expect(scene.pick(ray([-20, -10, 100], [0, 0, -1]), 0.01)).not.toEqual({ standard: 'xy' });
    scene.setOriginShown(new Set(['xy', 'xz', 'yz']));
  });

  it('picks the nearest of a face and a standard plane on the ray, the face where it lies on the plane', () => {
    scene.setPickFilter(new Set(['face', 'standard']));
    // From below, the plate's bottom face lies on the XY plane.
    const bottom = scene.pick(ray([10, 10, -100], [0, 0, 1]), 0.01);
    // Rising towards the front face (y = 0), the ray crosses the XY plane outside the plate first: the plane is nearer.
    const crossing = scene.pick(ray([30, -50, -20], [0, 70, 30]), 0.01);
    // Falling onto the top face (z = 5), the ray meets the face first and the XY plane under it after.
    const above = scene.pick(ray([30, 20, 100], [0, 0, -1]), 0.01);
    // The XZ plane lies on the front face too.
    const front = scene.pick(ray([30, -50, 5], [0, 1, 0]), 0.01);
    scene.setPickFilter(new Set(['face', 'edge', 'sketchCurve', 'sketchPoint', 'region', 'construction', 'standard']));
    expect(bottom && 'key' in bottom && kindOf(bottom.key)).toBe('face');
    expect(crossing).toEqual({ standard: 'xy' });
    expect(above && 'key' in above && kindOf(above.key)).toBe('face');
    expect(front && 'key' in front && kindOf(front.key)).toBe('face');
  });

  it('cuts the bodies with a section plane, caps them, keeps the cut through a redraw, and picks past what is cut off', () => {
    // Keep z above 5: the plate's bottom face (z = 0) is cut off.
    const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), -5);
    scene.setClipping([plane]);
    const body = () => scene.root.getObjectByName(display.definitions[0]!.bodies[0]!.name) as THREE.Mesh;
    const materials = () => body().material as THREE.MeshPhongMaterial[];
    expect(materials()[0]!.clippingPlanes).toEqual([plane]);
    expect(body().getObjectByName('section stencil')?.children).toHaveLength(2);
    // From below, the cut-off bottom face is not picked; the faces left are seen from inside, so nothing is.
    scene.setPickFilter(new Set(['face']));
    expect(scene.pick(ray([10, 10, -100], [0, 0, 1]), 0.5)).toBeNull();
    expect(scene.pick(ray([10, 10, 100], [0, 0, -1]), 0.5)).not.toBeNull();
    scene.setClipping(null);
    const bottom = scene.pick(ray([10, 10, -100], [0, 0, 1]), 0.5);
    scene.setPickFilter(new Set(['face', 'edge', 'sketchCurve', 'sketchPoint', 'region', 'construction', 'standard']));
    expect(bottom && 'key' in bottom && kindOf(bottom.key)).toBe('face');
    expect(materials()[0]!.clippingPlanes).toBeNull();
    expect(body().getObjectByName('section stencil')).toBeUndefined();
    // A new display keeps the cut.
    scene.setClipping([plane]);
    scene.setDisplay(display, { part });
    expect(materials()[0]!.clippingPlanes).toEqual([plane]);
    expect(body().getObjectByName('section stencil')).toBeDefined();
    scene.setClipping(null);
  });

  it('cuts the highlight of a selected face or body with the section, as it cuts the body', () => {
    const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), -5);
    const face = scene.pick(ray([10, 10, 100], [0, 0, -1]), 0.5)!;
    const bodyKey = display.definitions[0]!.bodies[0]!.key;
    const overlays = () => (scene as unknown as { selectionOverlays: THREE.Object3D[] }).selectionOverlays;
    const clipped = () => overlays().map((o) => ((o as THREE.Mesh).material as THREE.Material).clippingPlanes);
    scene.setSelection([face, { key: bodyKey }]);
    scene.setClipping([plane]);
    expect(overlays().length).toBeGreaterThan(0);
    expect(clipped().every((c) => c?.[0] === plane)).toBe(true);
    // Selected while the section cuts, too.
    scene.setSelection([{ key: bodyKey }]);
    expect(clipped().every((c) => c?.[0] === plane)).toBe(true);
    scene.setClipping(null);
    expect(clipped().every((c) => c === null)).toBe(true);
    scene.setSelection([]);
  });

  it('draws the selection and the hover, and a selected feature glows', () => {
    const face = scene.pick(ray([10, 10, 100], [0, 0, -1]), 0.5)!;
    const edge = scene.pick(ray([30, -50, 9.9], [0, 1, 0]), 0.5)!;
    scene.setSelection([face]);
    scene.setHover(edge);
    expect(scene.overlayCount).toEqual({ selection: 1, hover: 1, faults: 0 });
    scene.setHover(face);
    expect(scene.overlayCount.hover).toBe(0);
    scene.setSelection([{ feature: extrude }]);
    const body = scene.root.getObjectByName(display.definitions[0]!.bodies[0]!.name) as THREE.Mesh;
    expect(glows((body.material as BodyMaterial[])[0]!)).toBe(true);
    expect(scene.overlayCount.selection).toBe(0);
    // A feature that made no body shows the faces it made.
    scene.setSelection([{ feature: cut }]);
    expect(scene.overlayCount.selection).toBeGreaterThan(0);
    expect(glows((body.material as BodyMaterial[])[0]!)).toBe(false);
    scene.setSelection([]);
    expect(glows((body.material as BodyMaterial[])[0]!)).toBe(false);
  });

  it('draws red where a feature could not build, over the selection, until told otherwise', () => {
    const edge = scene.pick(ray([30, -50, 9.9], [0, 1, 0]), 0.5)!;
    if (!('key' in edge)) throw new Error('no edge');
    scene.setHover(null);
    scene.setFaults([edge.key]);
    expect(scene.overlayCount.faults).toBe(1);
    const colors = scene.root
      .getObjectsByProperty('type', 'LineSegments2')
      .map((o) => (o as unknown as { material: { color: THREE.Color } }).material.color.getHex());
    expect(colors).toContain(0xdc2626);
    // A selection change keeps them, and a picked edge that fails shows red, not the selection's colour.
    const face = scene.pick(ray([10, 10, 100], [0, 0, -1]), 0.5)!;
    scene.setSelection([edge, face]);
    expect(scene.overlayCount).toEqual({ selection: 1, hover: 0, faults: 1 });
    const edgeColors = () =>
      scene.root
        .getObjectsByProperty('type', 'LineSegments2')
        .map((o) => (o as unknown as { material: { color: THREE.Color } }).material.color.getHex());
    expect(edgeColors()).toEqual([0xdc2626]);
    // Once it builds, the edge shows selected again.
    scene.setFaults([]);
    expect(scene.overlayCount).toEqual({ selection: 2, hover: 0, faults: 0 });
    scene.setSelection([]);
    expect(scene.overlayCount).toEqual({ selection: 0, hover: 0, faults: 0 });
  });

  it('fits the standard planes and axes to the shown bodies', () => {
    const box = scene.bodiesBox();
    const size = box.getSize(new THREE.Vector3());
    const xy = scene.root.getObjectByName('xy') as THREE.Mesh;
    // The XY plane spans the bodies in X and Y (5 % larger), not a fixed 60 mm.
    expect(xy.scale.x).toBeGreaterThanOrEqual(size.x);
    expect(xy.scale.y).toBeGreaterThanOrEqual(size.y);
    const y = scene.root.getObjectByName('y') as THREE.Line;
    y.geometry.computeBoundingBox();
    const span = y.geometry.boundingBox!;
    expect(span.max.y).toBeGreaterThanOrEqual(box.max.y);
    expect(span.min.y).toBeLessThanOrEqual(Math.min(0, box.min.y));
  });

  it('draws in the look it is given: shading, default colour, edges and sketch colour', () => {
    const body = scene.root.getObjectByName(display.definitions[0]!.bodies[0]!.name) as THREE.Mesh;
    const materials = () => body.material as BodyMaterial[];
    const edges = () =>
      (
        body.parent!.children.find(
          (c) => c instanceof THREE.LineSegments && c.userData.pick?.kind === 'edge',
        ) as THREE.LineSegments
      ).material as THREE.LineBasicMaterial;
    // The house look: metal, blue.
    expect(materials().every(isMetal)).toBe(true);
    expect(display.definitions[0]!.bodies[0]!.color).toBeUndefined();
    expect(materials()[0]!.color.getHex()).toBe(new THREE.Color(DEFAULT_BODY_COLORS.blue.scene).getHex());
    expect(edges().color.getHex()).toBe(HOUSE_LOOK.palette.edge);

    const simple: SceneLook = {
      ...HOUSE_LOOK,
      palette: SCENE_PALETTES.navy,
      shading: 'simple',
      bodyColor: 0x212121,
      edges: 'follow',
    };
    const before = materials();
    scene.setLook(simple);
    expect(materials().some(isMetal)).toBe(false);
    expect(materials()[0]).not.toBe(before[0]);
    expect(materials()[0]!.color.getHex()).toBe(new THREE.Color(0x212121).getHex());
    // A dark body's edges turn light when edges follow the body.
    expect(edges().color.getHex()).toBe(SCENE_PALETTES.navy.edgeOnDark);
    const sketchGroup = scene.root.getObjectByName(`sketch ${display.definitions[0]!.sketches[0]!.feature}`)!;
    const sketchLine = sketchGroup.children.find(
      (c) => c instanceof THREE.Line && !(c.material instanceof THREE.LineDashedMaterial),
    ) as THREE.Line;
    expect((sketchLine.material as THREE.LineBasicMaterial).color.getHex()).toBe(SCENE_PALETTES.navy.sketch);

    // Only the falloff changing keeps the metal materials and gives them the new picture.
    scene.setLook(HOUSE_LOOK);
    const metal = materials();
    scene.setLook({ ...HOUSE_LOOK, falloff: 0.8 });
    expect(materials().every((m, i) => m === metal[i])).toBe(true);
    const m = materials()[0]!;
    expect(isMetal(m) && m.matcap === diffuseMatcap(0.8)).toBe(true);
    scene.setLook(HOUSE_LOOK);
  });

  it('ghosts bodies while a sketch is edited and hides that sketch', () => {
    const sketch = display.definitions[0]!.sketches[1]!.feature;
    scene.setMode({ ghost: true, hiddenSketch: sketch });
    const body = scene.root.getObjectByName(display.definitions[0]!.bodies[0]!.name) as THREE.Mesh;
    expect((body.material as THREE.MeshPhongMaterial[])[0]!.opacity).toBeCloseTo(0.25);
    // Through the hole: the plate sketch's region below it, not the hidden hole sketch's.
    const under = scene.pick(ray([46, 21, 100], [0, 0, -1]), 0.01);
    expect(under && 'key' in under && display.entities[under.key]?.feature).toBe(
      display.definitions[0]!.sketches[0]!.feature,
    );
    scene.setMode({ ghost: false, hiddenSketch: null });
    expect((body.material as THREE.MeshPhongMaterial[])[0]!.opacity).toBe(1);
  });

  it('draws bodies moved while a move is dragged, highlights and all, until it is put back', () => {
    const face = scene.pick(ray([10, 10, 100], [0, 0, -1]), 0.5)!;
    scene.setSelection([face]);
    const key = display.definitions[0]!.bodies[0]!.key;
    scene.moveBodies([key], new THREE.Matrix4().makeTranslation(0, 0, 50));
    expect(scene.bodiesBox().min.z).toBeCloseTo(50, 3);
    // The highlight drawn after the move started moves with the body.
    scene.setSelection([face]);
    const overlays: THREE.Object3D[] = [];
    scene.root.traverse((o) => {
      if (o.userData.overlay) overlays.push(o);
    });
    expect(overlays.map((o) => o.matrix.elements[14])).toEqual([50]);
    scene.moveBodies([key], null);
    expect(scene.bodiesBox().min.z).toBeCloseTo(0, 3);
    scene.setSelection([]);
  });

  it('frames the bodies and knows each sketch frame', () => {
    const box = scene.bodiesBox();
    expect(box.min.toArray()).toEqual([0, 0, 0].map((v) => expect.closeTo(v, 3)));
    expect(box.max.toArray()).toEqual([60, 40, 10].map((v) => expect.closeTo(v, 3)));
    const sketch = display.definitions[0]!.sketches[0]!;
    expect(scene.sketchFrame(sketch.feature)).toEqual(sketch.frame);
  });

  it('keeps the sketch being edited hidden when the display is drawn again', () => {
    const edited = new ModelScene();
    edited.setDisplay(display, { part });
    const feature = display.definitions[0]!.sketches[0]!.feature;
    const group = () => edited.root.getObjectByName(`sketch ${feature}`)!;
    expect(group().visible).toBe(true);
    edited.setMode({ ghost: true, hiddenSketch: feature });
    expect(group().visible).toBe(false);
    edited.setDisplay(display, { part });
    expect(group().visible).toBe(false);
    edited.setMode({ ghost: false, hiddenSketch: null });
    expect(group().visible).toBe(true);
  });

  it('shows nothing for a document root that is not drawn', () => {
    const empty = new ModelScene();
    empty.setDisplay(display, null);
    expect(empty.bodiesBox().isEmpty()).toBe(true);
    expect(empty.pick(ray([10, 10, 100], [0, 0, -1]), 0.5)).toEqual({ standard: 'xy' });
  });

  it("draws a body's mesh it drew before with the same geometry, and lets go of one it no longer draws", () => {
    const own = new ModelScene();
    const geometryOf = (s: ModelScene) => {
      let found: THREE.BufferGeometry | undefined;
      s.root.traverse((o) => {
        if (!found && (o as THREE.Mesh).isMesh && o.userData.pick?.kind === 'face') found = (o as THREE.Mesh).geometry;
      });
      return found as THREE.BufferGeometry;
    };
    own.setDisplay(display, { part });
    const first = geometryOf(own);
    let disposed = 0;
    first.addEventListener('dispose', () => disposed++);
    // The same mesh again, as a display that only restyles it carries it: drawn with the same geometry.
    own.setDisplay({ ...display, generation: display.generation + 1 }, { part });
    expect(geometryOf(own)).toBe(first);
    expect(disposed).toBe(0);
    // Another mesh object with the same geometry id, as a later evaluation sends a body shape it meshed before: the same geometry.
    const again = structuredClone(display);
    own.setDisplay(again, { part });
    expect(geometryOf(own)).toBe(first);
    expect(disposed).toBe(0);
    // A new mesh of the body: new geometry, and the old one let go.
    const copy = structuredClone(display);
    for (const d of copy.definitions) for (const b of d.bodies) b.geometry = (b.geometry ?? 0) + 1000;
    own.setDisplay(copy, { part });
    expect(geometryOf(own)).not.toBe(first);
    expect(disposed).toBe(1);
    own.dispose();
  });
});

describe('ModelScene framing a part with no bodies', { timeout: 60_000 }, () => {
  it('picks through a construction plane to the profile behind it when only construction points are wanted', () => {
    const d = new DocBuilder();
    d.sketch('xy', (x) => x.rect(0, 0, 20, 20));
    d.feature('core.constructionPlane', { frame: fixedFrame(d, [0, 0, 10]) });
    d.feature('core.constructionPoint', { frame: fixedFrame(d, [5, 5, 20]) });
    d.feature('core.constructionAxis', { frame: fixedFrame(d, [15, 5, 0]) });
    const shown = service.evaluate(d.document());
    expect(shown.pauses).toEqual([]);
    const scene = new ModelScene();
    scene.setDisplay(shown, { part: d.partId });
    const kind = (x: number, y: number) => {
      const item = scene.pick(ray([x, y, 100], [0, 0, -1]), 0.2);
      return item && 'key' in item ? shown.entities[item.key]?.kind : null;
    };
    // Any construction output: the plane in front wins.
    scene.setPickFilter(new Set(['region', 'construction']));
    expect(kind(15, 15)).toBe('plane');
    // Construction points only: the profile behind the plane, and the point itself.
    scene.setPickFilter(new Set(['region', 'sketchPoint', 'vertex', 'constructionPoint']));
    expect(kind(15, 15)).toBe('region');
    expect(kind(5, 5)).toBe('point');
    expect(kind(15, 5)).toBe('region');
    // Construction axes only: the axis, and nothing for the plane.
    scene.setPickFilter(new Set(['sketchCurve', 'edge', 'constructionAxis']));
    expect(kind(15, 5)).toBe('axis');
    expect(kind(15, 15)).toBe(null);
  });

  it("takes the model's face behind a construction plane while a sketch's Project or Intersect picks", () => {
    const d = new DocBuilder();
    const base = d.sketch('xy', (x) => x.rect(0, 0, 20, 20));
    d.extrude({ sketch: base.feature, profiles: [base.region([1, 1])], sides: [{ distance: '10 mm' }] });
    // The sketch's plane, 30 up: in front of the box seen from above.
    d.feature('core.constructionPlane', { frame: fixedFrame(d, [0, 0, 30]) });
    const sketch = d.sketch('xy', (x) => x.rect(40, 0, 5, 5), 30);
    const shown = service.evaluate(d.document());
    expect(shown.pauses).toEqual([]);
    const scene = new ModelScene();
    scene.setDisplay(shown, { part: d.partId });
    scene.setMode({ ghost: true, hiddenSketch: sketch.feature });
    const kind = () => {
      const item = scene.pick(ray([10, 10, 100], [0, 0, -1]), 0.2);
      return item && 'key' in item ? shown.entities[item.key]?.kind : null;
    };
    // Every kind pickable: the plane in front takes the click, which Project refuses.
    scene.setPickFilter(ALL_PICKS);
    expect(kind()).toBe('plane');
    for (const tool of ['project', 'intersect'] as const) {
      scene.setPickFilter(new Set(sketchToolPicking(tool)!.kinds));
      expect(kind()).toBe('face');
    }
    expect(sketchToolPicking('line')).toBeNull();
    expect(sketchToolPicking(null)).toBeNull();
  });

  it('draws construction and standard planes over a face they lie in, never fighting it for depth', () => {
    const d = new DocBuilder();
    const base = d.sketch('xy', (x) => x.rect(0, 0, 20, 20));
    d.extrude({ sketch: base.feature, profiles: [base.region([1, 1])], sides: [{ distance: '10 mm' }] });
    // A plane in the block's top face.
    d.feature('core.constructionPlane', {
      frame: {
        attach: {
          support: [{ standard: { name: 'xy' } }],
          mode: d.val('"plane"'),
          offset: d.val('placement(vector(0 mm, 0 mm, 10 mm), rotate(vector(1, 0, 0), 0 deg))'),
          flip: d.val('false'),
        },
      },
    });
    const display = service.evaluate(d.document());
    expect(display.pauses).toEqual([]);
    const scene = new ModelScene();
    scene.setDisplay(display, { part: d.partId });
    scene.setOriginShown(new Set(['xy', 'xz', 'yz']));
    const fills: THREE.Material[] = [];
    scene.root.traverse((o) => {
      const kind = (o.userData.pick as { kind?: string } | undefined)?.kind;
      if (o instanceof THREE.Mesh && (kind === 'construction' || kind === 'standard'))
        fills.push(o.material as THREE.Material);
    });
    expect(fills).toHaveLength(4);
    // Each fill is drawn a little nearer the eye than a coplanar face, so it tints the face evenly.
    for (const m of fills) {
      expect(m.polygonOffset).toBe(true);
      expect(m.polygonOffsetFactor).toBeLessThan(0);
      expect(m.polygonOffsetUnits).toBeLessThan(0);
      expect(m.depthWrite).toBe(false);
    }
  });

  it('frames the sketches and construction planes it shows, and the standard planes when it shows nothing', () => {
    const d = new DocBuilder();
    d.sketch('xz', (x) => x.rect(-35, -30, 70, 60));
    const raised = d.sketch('xz', (x) => x.rect(-43, -36, 86, 72), 100);
    d.feature('core.constructionPlane', {
      frame: {
        attach: {
          support: [{ standard: { name: 'xz' } }],
          mode: d.val('"plane"'),
          offset: d.val('placement(vector(0 mm, 0 mm, 165 mm), rotate(vector(1, 0, 0), 0 deg))'),
          flip: d.val('false'),
        },
      },
    });
    const display = service.evaluate(d.document());
    expect(display.pauses).toEqual([]);
    const scene = new ModelScene();
    scene.setDisplay(display, { part: d.partId });
    expect(scene.bodiesBox().isEmpty()).toBe(true);
    const box = scene.framingBox();
    expect(box.min.y).toBeCloseTo(0, 1);
    expect(box.max.y).toBeCloseTo(165, 1);
    expect(box.max.x).toBeGreaterThanOrEqual(43);

    // A sketch not drawn is not framed.
    scene.setMode({ ghost: false, hiddenSketch: raised.feature });
    expect(scene.shownBox().max.x).toBeCloseTo(CONSTRUCTION_PLANE_SIZE / 2, 3);

    // Nothing shown: the standard planes, for the scale of an empty part.
    const empty = new ModelScene();
    empty.setDisplay(service.evaluate(new DocBuilder().document()), { part: d.partId });
    expect(empty.shownBox().isEmpty()).toBe(true);
    expect(empty.framingBox().isEmpty()).toBe(false);
  });
});

describe('ModelScene with an assembly root', { timeout: 60_000 }, () => {
  it('draws each instance at its placement and picks through the instance', async () => {
    const dd = new Docs();
    const part = dd.part('Block');
    part.box('20 mm', '10 mm', '5 mm');
    const a = dd.assembly('Pair');
    a.instance({ part: { id: part.id } }, { grounded: true });
    a.instance({ part: { id: part.id } }, { at: [50, 0, 0] });
    const display = service.evaluate(dd.document({ assembly: { id: a.id } }));
    expect(display.pauses).toEqual([]);
    const scene = new ModelScene();
    scene.setDisplay(display, { assembly: a.id });
    const box = scene.bodiesBox();
    expect(box.max.x).toBeCloseTo(60, 3);
    expect(box.min.x).toBeCloseTo(-10, 3);
    const first = scene.pick(ray([1, 1, 100], [0, 0, -1]), 0.01);
    const second = scene.pick(ray([51, 1, 100], [0, 0, -1]), 0.01);
    expect(first).toMatchObject({ instance: { assembly: a.id, index: 0 } });
    expect(second).toMatchObject({ instance: { assembly: a.id, index: 1 } });
    // One definition, so both instances name the same face key.
    expect(first && 'key' in first && second && 'key' in second && first.key === second.key).toBe(true);
    scene.setSelection([second!]);
    expect(scene.overlayCount.selection).toBe(1);
    const picked = await pickReference(service, second!);
    expect(picked && 'reference' in picked).toBe(true);
    // Measured where the instances place them: the blocks' facing sides lie 30 mm apart.
    expect(service.measure('distance', [first as PickTarget, second as PickTarget])).toMatchObject({
      value: expect.closeTo(30, 6),
    });
  });
});

describe('ModelScene with cosmetic threads', { timeout: 60_000 }, () => {
  const fixtures = resolvePath(dirname(fileURLToPath(import.meta.url)), '../../../lib/testing/fixtures/v2');
  const fixture = (name: string) =>
    JSON.parse(readFileSync(resolvePath(fixtures, `${name}.cadjson`), 'utf8')) as Record<string, unknown>;

  it("draws the nut's tapped hole over its bore, unpickable, and fades it with the body", () => {
    const display = service.evaluate(fixture('hex-nut-iso4032'));
    const part = Object.keys(display.parts)[0]!;
    const thread = display.definitions[0]!.threads[0]!;
    const scene = new ModelScene();
    scene.setDisplay(display, { part });
    const [overlay] = scene.threadOverlays;
    expect(scene.threadOverlays).toHaveLength(1);
    expect(overlay!.parent).toBe(scene.root.getObjectByName(display.definitions[0]!.bodies[0]!.name));
    const material = overlay!.material as THREE.ShaderMaterial;
    expect(material.uniforms.pitch!.value).toBe(1);
    expect(material.uniforms.radius!.value).toBeCloseTo(2.5, 6);
    // Its triangles are the bore's: every vertex on the tapped cylinder.
    const positions = overlay!.geometry.getAttribute('position');
    for (let i = 0; i < positions.count; i++)
      expect(Math.hypot(positions.getX(i), positions.getY(i))).toBeCloseTo(2.5, 3);
    // A ray from the axis lands on the bore face itself.
    const hit = scene.pick(ray([0, 0, 2.6], [1, 0, 0]), 0.01);
    expect(hit && 'key' in hit && thread.faces.includes(hit.key)).toBe(true);
    scene.setMode({ ghost: true, hiddenSketch: null });
    expect(material.uniforms.opacity!.value).toBeCloseTo(0.6 * 0.25, 6);
    const plane = new THREE.Plane(new THREE.Vector3(1, 0, 0), 0);
    scene.setClipping([plane]);
    expect(material.clippingPlanes).toEqual([plane]);
  });

  it('draws the threads of the parts an assembly places', () => {
    const display = service.evaluate(fixture('bolted-joint'));
    const scene = new ModelScene();
    scene.setDisplay(display, { assembly: display.assemblies[0]!.id });
    const drawn = display.assemblies[0]!.instances.reduce(
      (n, inst) => n + (display.definitions[inst.definition]?.threads.length ?? 0),
      0,
    );
    expect(drawn).toBeGreaterThan(0);
    expect(scene.threadOverlays.length).toBe(drawn);
  });
});
