import { describe, expect, it } from 'vitest';
import { IDENTITY, apply, type Rigid } from './rigid';
import { jointMotion, solvePose, type SolveInput, type SolveJoint } from './poseSolve';

const at = (x: number, y = 0, z = 0): Rigid => ({ position: [x, y, z], rotation: [0, 0, 0, 1] });
const revolute = (
  id: string,
  a: SolveJoint['a'],
  b: SolveJoint['b'],
  rz: number,
  limit?: [number, number],
): SolveJoint => ({
  id,
  dofs: ['rz'],
  a,
  b,
  start: [rz],
  limits: [limit ?? null],
});
const distance = (p: readonly number[], q: readonly number[]) => Math.hypot(...p.map((v, i) => v - (q[i] as number)));

describe('the pose solve', () => {
  it('turns about z first, then y, then x, after the translations', () => {
    const m = jointMotion(['tx', 'rz', 'rx'], [5, 90, 90]);
    // After the turn about z, the turn about the moved x takes z to the opposite of the moved y.
    expect(apply(m, [1, 0, 0]).map((v) => +v.toFixed(12) + 0)).toEqual([5, 1, 0]);
    expect(apply(m, [0, 0, 1]).map((v) => +v.toFixed(12) + 0)).toEqual([6, 0, 0]);
  });

  it('moves by every initial joint kind', () => {
    const moved = (dofs: string[], q: number[], p: [number, number, number]) =>
      apply(jointMotion(dofs, q), p).map((v) => +v.toFixed(12) + 0);
    expect(moved(['tz'], [3], [1, 0, 0])).toEqual([1, 0, 3]);
    expect(moved(['tx', 'rz'], [2, 90], [1, 0, 0])).toEqual([2, 1, 0]);
    expect(moved(['tx', 'ty', 'rz'], [1, 2, 180], [1, 0, 0])).toEqual([0, 2, 0]);
    expect(moved(['rz', 'ry', 'rx'], [90, 90, 0], [0, 0, 1])).toEqual([0, 1, 0]);
    expect(moved([], [], [1, 2, 3])).toEqual([1, 2, 3]);
  });

  it('places a chain exactly at its starting states, and a group joined to nothing grounded where it is', () => {
    const input: SolveInput = {
      bodies: [
        { stored: at(0), grounded: true },
        { stored: at(99, 99), grounded: false },
        { stored: at(-50), grounded: false },
        { stored: at(7, 7, 7), grounded: false },
      ],
      nodes: [0, 1, 2, 3].map((body) => ({ body, offset: IDENTITY })),
      joints: [
        revolute('j1', { node: 0, frame: at(10) }, { node: 1, frame: IDENTITY }, 90),
        revolute('j2', { node: 1, frame: at(10) }, { node: 2, frame: IDENTITY }, -90),
      ],
      relations: [],
    };
    const out = solvePose(input);
    expect(out.unsatisfied).toEqual([]);
    expect(out.values).toEqual([[90], [-90]]);
    expect(distance(out.placements[1]?.position as number[], [10, 0, 0])).toBeLessThan(1e-12);
    expect(distance(out.placements[2]?.position as number[], [10, 10, 0])).toBeLessThan(1e-12);
    expect(out.placements[3]).toEqual(at(7, 7, 7));
  });

  it('closes a four-bar linkage with the crank held, moving the rest as little as it can', () => {
    // Ground pivots 40 mm apart; a 10 mm crank, a 40 mm coupler and a 20 mm rocker, each along its own x.
    const input: SolveInput = {
      bodies: [
        { stored: IDENTITY, grounded: false },
        { stored: IDENTITY, grounded: false },
        { stored: IDENTITY, grounded: false },
      ],
      nodes: [0, 1, 2].map((body) => ({ body, offset: IDENTITY })),
      joints: [
        revolute('crank', { node: null, frame: IDENTITY }, { node: 0, frame: IDENTITY }, 60, [60, 60]),
        revolute('pin', { node: 0, frame: at(10) }, { node: 1, frame: IDENTITY }, 0),
        revolute('close', { node: 1, frame: at(40) }, { node: 2, frame: at(20) }, 0),
        revolute('rocker', { node: null, frame: at(40) }, { node: 2, frame: IDENTITY }, 90),
      ],
      relations: [],
    };
    const out = solvePose(input);
    expect(out.unsatisfied).toEqual([]);
    expect(out.values[0]).toEqual([60]);
    const [crank, coupler, rocker] = out.placements as [Rigid, Rigid, Rigid];
    expect(distance(apply(crank, [10, 0, 0]), apply(coupler, [0, 0, 0]))).toBeLessThan(1e-9);
    expect(distance(apply(coupler, [40, 0, 0]), apply(rocker, [20, 0, 0]))).toBeLessThan(1e-9);
    expect(distance(apply(rocker, [0, 0, 0]), [40, 0, 0])).toBeLessThan(1e-9);
    // The rocker stays on the branch it started near: its tip above the ground line.
    expect(apply(rocker, [20, 0, 0])[1]).toBeGreaterThan(0);
  });

  it('closes a loop from where its parts stand, whatever the state stored on the joint that closes it', () => {
    // A crank held at 90° about the origin carries a pin 8 mm out; an arm turning about (0, 35) carries a slot 25 mm
    // down it, turned a quarter turn since the slot's state was stored (its frame edited). The pin is in the slot with
    // the arm at -12.88°, or on the slot's line beyond the pivot at 167.12°; from -62.57° the nearest is -12.88°.
    const slot: Rigid = { position: [0, -25, 0], rotation: [0, 0, Math.SQRT1_2, Math.SQRT1_2] };
    const out = solvePose({
      bodies: [0, 1].map(() => ({ stored: IDENTITY, grounded: false })),
      nodes: [0, 1].map((body) => ({ body, offset: IDENTITY })),
      joints: [
        { ...revolute('crank', { node: null, frame: IDENTITY }, { node: 0, frame: IDENTITY }, 90), held: true },
        revolute('arm', { node: null, frame: at(0, 35) }, { node: 1, frame: IDENTITY }, -62.57),
        {
          id: 'pinSlot',
          dofs: ['tx', 'rz'],
          a: { node: 1, frame: slot },
          b: { node: 0, frame: at(0, 8) },
          start: [26.46, 152.57],
          limits: [null, null],
        },
      ],
      relations: [],
    });
    expect(out.unsatisfied).toEqual([]);
    // The pin at (-8, 0) on the arm's line from (0, 35): the arm turned atan(8 / 35) from straight down.
    expect(out.values[1]?.[0]).toBeCloseTo((-Math.atan2(8, 35) * 180) / Math.PI, 6);
    const [crank, arm] = out.placements as [Rigid, Rigid];
    expect(distance(apply(crank, [0, 8, 0]), apply(arm, [0, -35 * Math.hypot(1, 8 / 35), 0]))).toBeLessThan(1e-6);
  });

  it('drives a screw and a rack from their relations, and reports a loop that cannot close', () => {
    const screw: SolveJoint = {
      id: 's',
      dofs: ['tz', 'rz'],
      a: { node: null, frame: IDENTITY },
      b: { node: 0, frame: IDENTITY },
      start: [0, 720],
      limits: [null, null],
    };
    const out = solvePose({
      bodies: [{ stored: IDENTITY, grounded: false }],
      nodes: [{ body: 0, offset: IDENTITY }],
      joints: [screw],
      relations: [{ id: 'lead', a: { joint: 0, dof: 1 }, b: { joint: 0, dof: 0 }, ratio: 1.5 / 360 }],
    });
    expect(out.values[0]?.[0]).toBeCloseTo(3, 12);

    const stuck = solvePose({
      bodies: [
        { stored: IDENTITY, grounded: true },
        { stored: IDENTITY, grounded: false },
      ],
      nodes: [0, 1].map((body) => ({ body, offset: IDENTITY })),
      joints: [
        revolute('hinge', { node: 0, frame: IDENTITY }, { node: 1, frame: IDENTITY }, 0),
        {
          id: 'slide',
          dofs: ['tz'],
          a: { node: 0, frame: IDENTITY },
          b: { node: 1, frame: IDENTITY },
          start: [5],
          limits: [[5, 5]],
        },
      ],
      relations: [],
    });
    expect(stuck.unsatisfied).toEqual(['slide']);
    expect(stuck.values).toEqual([[0], [5]]);
    // Its own limit holds it 5 mm off: with the limit set aside it closes.
    expect(stuck.open.slide?.distance).toBeCloseTo(5, 9);
    expect(stuck.limitedBy).toEqual(['slide']);
  });

  it('says how far a loop stays open, and names limits only where they are what keeps it open', () => {
    // A 10 mm crank held at 0°, a 40 mm coupler and a 20 mm rocker turned a quarter turn from it, so the tree stands
    // the rocker's pivot at (50, -20): pivots 100 mm apart are out of reach.
    const fourBar = (pivots: number, pin?: [number, number]) =>
      solvePose({
        bodies: [0, 1, 2].map(() => ({ stored: IDENTITY, grounded: false })),
        nodes: [0, 1, 2].map((body) => ({ body, offset: IDENTITY })),
        joints: [
          { ...revolute('crank', { node: null, frame: IDENTITY }, { node: 0, frame: IDENTITY }, 0), held: true },
          revolute('pin', { node: 0, frame: at(10) }, { node: 1, frame: IDENTITY }, 0, pin),
          revolute('close', { node: 1, frame: at(40) }, { node: 2, frame: at(20) }, 90),
          revolute('rocker', { node: null, frame: at(pivots) }, { node: 2, frame: IDENTITY }, 0),
        ],
        relations: [],
      });
    const far = fourBar(100);
    expect(far.unsatisfied).toEqual(['rocker']);
    // Drawn as it stood, its pivot (50, -20) away from its own; its turn matches.
    expect(far.open.rocker?.distance).toBeCloseTo(Math.hypot(50, 20), 9);
    expect(far.open.rocker?.angle).toBeLessThan(1e-3);
    expect(far.limitedBy).toEqual([]);

    // Pivots 40 mm apart close, but not with the pin kept straight: the pin's limit is what keeps it open.
    expect(fourBar(40).unsatisfied).toEqual([]);
    const pinned = fourBar(40, [-1, 1]);
    expect(pinned.unsatisfied).toEqual(['rocker']);
    expect(pinned.open.rocker?.distance).toBeGreaterThan(1);
    expect(pinned.limitedBy).toEqual(['pin']);
  });

  it('names a motion link left open only where links are what keep its loop open', () => {
    // The four-bar above, its crank free and geared to its pin; a screw on a separate held joint, both its values
    // driven against its lead, when `screw` is set.
    const geared = (pivots: number, ratio: number, crank: number | null, screw = false) =>
      solvePose({
        bodies: [0, 1, 2, 3].map(() => ({ stored: IDENTITY, grounded: false })),
        nodes: [0, 1, 2, 3].map((body) => ({ body, offset: IDENTITY })),
        joints: [
          {
            ...revolute('crank', { node: null, frame: IDENTITY }, { node: 0, frame: IDENTITY }, crank ?? 0),
            held: crank !== null,
          },
          revolute('pin', { node: 0, frame: at(10) }, { node: 1, frame: IDENTITY }, 0),
          revolute('close', { node: 1, frame: at(40) }, { node: 2, frame: at(20) }, 90),
          revolute('rocker', { node: null, frame: at(pivots) }, { node: 2, frame: IDENTITY }, 0),
          {
            id: 's',
            dofs: ['tz', 'rz'],
            a: { node: null, frame: at(0, 100) },
            b: { node: 3, frame: IDENTITY },
            start: screw ? [-20, 360] : [0, 0],
            limits: [null, null],
            held: true,
            from: [0, 0],
          },
        ],
        relations: [
          { id: 'gear', a: { joint: 0, dof: 0 }, b: { joint: 1, dof: 0 }, ratio },
          { id: 'lead', a: { joint: 4, dof: 1 }, b: { joint: 4, dof: 0 }, ratio: 1.5 / 360 },
        ],
      });
    // Pivots out of reach: the gear holds as well as anything can, so only the joint left open is named.
    for (const ratio of [2, -0.5]) expect(geared(100, ratio, null).unsatisfied).toEqual(['rocker']);
    // Within reach, the gear holding the pin straight with the crank held at 30° is what keeps the loop open.
    expect(geared(40, 0, null).unsatisfied).toEqual([]);
    const held = geared(40, 0, 30);
    expect(held.unsatisfied).toContain('gear');
    expect(held.open.gear?.angle).toBeGreaterThan(1);
    // A link that fails on its own, beside a loop that cannot close: both are named.
    expect(geared(100, 2, null, true).unsatisfied.sort()).toEqual(['lead', 'rocker']);
  });

  it('drives a held screw by either of its values, the link setting the other, and refuses a drive nothing can make', () => {
    const drive = (start: number[], from: number[]) =>
      solvePose({
        bodies: [{ stored: IDENTITY, grounded: false }],
        nodes: [{ body: 0, offset: IDENTITY }],
        joints: [
          {
            id: 's',
            dofs: ['tz', 'rz'],
            a: { node: null, frame: IDENTITY },
            b: { node: 0, frame: IDENTITY },
            start,
            limits: [null, null],
            held: true,
            from,
          },
        ],
        relations: [{ id: 'lead', a: { joint: 0, dof: 1 }, b: { joint: 0, dof: 0 }, ratio: 1.5 / 360 }],
      });
    // The turn moved: the slide follows it.
    let out = drive([0, 360], [0, 0]);
    expect(out.unsatisfied).toEqual([]);
    expect(out.values[0]?.[0]).toBeCloseTo(1.5, 12);
    expect(out.values[0]?.[1]).toBeCloseTo(360, 12);
    // The slide moved: the turn follows it.
    out = drive([-20, 0], [0, 0]);
    expect(out.unsatisfied).toEqual([]);
    expect(out.values[0]?.[0]).toBeCloseTo(-20, 12);
    expect(out.values[0]?.[1]).toBeCloseTo(-4800, 9);
    // Both moved, against the link: no pose holds both; the solve says so, and the screw stays where it stood.
    out = drive([-20, 360], [0, 0]);
    expect(out.unsatisfied).toEqual(['lead']);
    expect(out.values).toEqual([[0, 0]]);

    // A held joint geared to a locked one cannot move at all: reported, not left where it was as if driven.
    const locked = solvePose({
      bodies: [
        { stored: IDENTITY, grounded: true },
        { stored: IDENTITY, grounded: false },
        { stored: IDENTITY, grounded: false },
      ],
      nodes: [0, 1, 2].map((body) => ({ body, offset: IDENTITY })),
      joints: [
        {
          ...revolute('driven', { node: 0, frame: IDENTITY }, { node: 1, frame: IDENTITY }, 90),
          held: true,
          from: [0],
        },
        { ...revolute('locked', { node: 0, frame: IDENTITY }, { node: 2, frame: IDENTITY }, 0), held: true },
      ],
      relations: [{ id: 'gear', a: { joint: 0, dof: 0 }, b: { joint: 1, dof: 0 }, ratio: 2 }],
    });
    expect(locked.unsatisfied).toEqual(['gear']);
  });

  it('drives the crank of a four-bar to any angle whose pose closes, the path from where it was crossing its dead zone or not', () => {
    // Crank 20, coupler 95, rocker 50, ground 60: no pose closes with the crank within 34.62° of the ground line.
    const fourBar = (crank: number, others: number[], from?: number) =>
      solvePose({
        bodies: [0, 1, 2, 3].map((b) => ({ stored: IDENTITY, grounded: b === 0 })),
        nodes: [0, 1, 2, 3].map((body) => ({ body, offset: IDENTITY })),
        joints: [
          {
            ...revolute('crank', { node: 0, frame: IDENTITY }, { node: 1, frame: IDENTITY }, crank),
            held: true,
            ...(from !== undefined ? { from: [from] } : {}),
          },
          revolute('pin', { node: 1, frame: at(20) }, { node: 2, frame: IDENTITY }, others[0] ?? 0),
          revolute('rocker', { node: 0, frame: at(60) }, { node: 3, frame: IDENTITY }, others[1] ?? 0),
          revolute('tip', { node: 2, frame: at(95) }, { node: 3, frame: at(50) }, others[2] ?? 0),
        ],
        relations: [],
      });
    const at180 = fourBar(180, [-10, 60, 120]);
    expect(at180.unsatisfied).toEqual([]);
    const stood = at180.values.slice(1).map((v) => v[0] as number);
    const crankTip = (out: ReturnType<typeof solvePose>) => apply(out.placements[2] as Rigid, [95, 0, 0]);
    const rockerTip = (out: ReturnType<typeof solvePose>) => apply(out.placements[3] as Rigid, [50, 0, 0]);
    // 300° steps round the far side; -60° is the same pose, its path crossing the dead zone: both close, alike.
    const round = fourBar(300, stood, 180);
    const across = fourBar(-60, stood, 180);
    expect(round.unsatisfied).toEqual([]);
    expect(across.unsatisfied).toEqual([]);
    expect(across.values[0]).toEqual([-60]);
    expect(distance(crankTip(across), rockerTip(across))).toBeLessThan(1e-6);
    expect(distance(rockerTip(across), rockerTip(round))).toBeLessThan(1e-6);
    // Driven from inside the dead zone (a length changed under it), a pose that closes is still reached.
    const out = fourBar(90, stood, 0);
    expect(out.unsatisfied).toEqual([]);
    expect(out.values[0]).toEqual([90]);
    // A target inside the dead zone is refused, and leaves the linkage where it stood, the crank at 180° and the
    // loop closed, not the crank at 20° off the coupler.
    const refused = fourBar(20, stood, 180);
    expect(refused.unsatisfied).not.toEqual([]);
    expect(refused.values).toEqual([[180], ...stood.map((v) => [v])]);
    expect(distance(crankTip(refused), rockerTip(refused))).toBeLessThan(1e-6);
  });

  it('drives a joint of a closed loop to the value held, the loop closing around it (a Scotch yoke)', () => {
    const r = Math.SQRT1_2;
    // z along the world's x, and x along the world's y.
    const alongX: Rigid = { position: [0, 0, 0], rotation: [0, r, 0, r] };
    const slotY = (x: number): Rigid => ({ position: [x, 0, 0], rotation: [0, 0, r, r] });
    const yoke = (theta: number, slide: [number, number] | null = null, held = true): SolveInput => {
      const t = (47.25 * Math.PI) / 180;
      return {
        bodies: [
          { stored: IDENTITY, grounded: false },
          { stored: IDENTITY, grounded: false },
        ],
        nodes: [0, 1].map((body) => ({ body, offset: IDENTITY })),
        joints: [
          { ...revolute('crank', { node: null, frame: IDENTITY }, { node: 0, frame: IDENTITY }, theta), held },
          {
            id: 'slider',
            dofs: ['tz'],
            a: { node: null, frame: alongX },
            b: { node: 1, frame: alongX },
            start: [20 * Math.cos(t)],
            limits: [slide],
          },
          {
            id: 'pin',
            dofs: ['tx', 'rz'],
            a: { node: 1, frame: slotY(0) },
            b: { node: 0, frame: slotY(20) },
            start: [20 * Math.sin(t), 47.25],
            limits: [null, null],
          },
        ],
        relations: [],
      };
    };
    for (const theta of [0, 90, 180, -135]) {
      const out = solvePose(yoke(theta));
      expect(out.unsatisfied).toEqual([]);
      expect(out.values[0]?.[0]).toBe(theta);
      expect(out.values[1]?.[0]).toBeCloseTo(20 * Math.cos((theta * Math.PI) / 180), 9);
      expect(out.stops).toEqual([]);
    }
    // Without the hold, the loop closes by moving every joint as little as it can, the crank too.
    expect(solvePose(yoke(90, null, false)).values[0]?.[0]).not.toBeCloseTo(90, 3);
    // A crank angle the slider's limits keep the loop from closing at: nothing moves, and the solve says so.
    const out = solvePose(yoke(0, [-10, 10]));
    expect(out.unsatisfied.length).toBeGreaterThan(0);
    expect(out.values[0]?.[0]).toBe(0);
  });

  it('drives a crank-slider through a half turn on the branch it is in, stepping from where the crank was', () => {
    // A 20 mm crank about the origin, a 60 mm rod, a piston sliding along x: x = 20 cos θ + √(60² − 20² sin² θ).
    const alongX: Rigid = { position: [0, 0, 0], rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2] };
    const piston = (theta: number) => {
      const t = (theta * Math.PI) / 180;
      return 20 * Math.cos(t) + Math.sqrt(3600 - 400 * Math.sin(t) ** 2);
    };
    const input = (theta: number, from?: number): SolveInput => ({
      bodies: [0, 1, 2].map(() => ({ stored: IDENTITY, grounded: false })),
      nodes: [0, 1, 2].map((body) => ({ body, offset: IDENTITY })),
      joints: [
        {
          ...revolute('crank', { node: null, frame: IDENTITY }, { node: 0, frame: IDENTITY }, theta),
          held: true,
          ...(from !== undefined ? { from: [from] } : {}),
        },
        revolute('pin', { node: 0, frame: at(20) }, { node: 1, frame: IDENTITY }, 0),
        revolute('wrist', { node: 1, frame: at(60) }, { node: 2, frame: IDENTITY }, 0),
        {
          id: 'piston',
          dofs: ['tz'],
          a: { node: null, frame: alongX },
          b: { node: 2, frame: alongX },
          start: [80],
          limits: [null],
        },
      ],
      relations: [],
    });
    // From 0°, in one jump to 180° the closing can land on the other branch; stepping from 0° keeps the piston on its side.
    const out = solvePose(input(180, 0));
    expect(out.unsatisfied).toEqual([]);
    expect(out.values[0]?.[0]).toBe(180);
    expect(out.values[3]?.[0]).toBeCloseTo(piston(180), 9);
    const quarter = solvePose(input(90, 0));
    expect(quarter.values[3]?.[0]).toBeCloseTo(piston(90), 9);
  });

  it('drives the piston of a crank-slider out of its dead centre, the crank turning the positive way', () => {
    // At the dead centre (crank 0°, piston 80 mm out) the piston does not move to first order as the crank turns.
    const alongX: Rigid = { position: [0, 0, 0], rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2] };
    const drive = (x: number): SolveInput => ({
      bodies: [0, 1, 2].map(() => ({ stored: IDENTITY, grounded: false })),
      nodes: [0, 1, 2].map((body) => ({ body, offset: IDENTITY })),
      joints: [
        revolute('crank', { node: null, frame: IDENTITY }, { node: 0, frame: IDENTITY }, 0),
        revolute('pin', { node: 0, frame: at(20) }, { node: 1, frame: IDENTITY }, 0),
        revolute('wrist', { node: 1, frame: at(60) }, { node: 2, frame: IDENTITY }, 0),
        {
          id: 'piston',
          dofs: ['tz'],
          a: { node: null, frame: alongX },
          b: { node: 2, frame: alongX },
          start: [x],
          limits: [null],
          held: true,
          from: [80],
        },
      ],
      relations: [],
    });
    // x = 20 cos θ + √(60² − 20² sin² θ) = 50 at θ = ±110.5°, the positive one the way taken.
    const out = solvePose(drive(50));
    expect(out.unsatisfied).toEqual([]);
    expect(out.values[3]?.[0]).toBe(50);
    const theta = ((out.values[0]?.[0] as number) * Math.PI) / 180;
    expect(theta).toBeGreaterThan(0);
    expect(20 * Math.cos(theta) + Math.sqrt(3600 - 400 * Math.sin(theta) ** 2)).toBeCloseTo(50, 9);
    // Past the other end of its travel (40 mm), and past the dead centre: out of reach either way.
    expect(solvePose(drive(30)).unsatisfied.length).toBeGreaterThan(0);
    expect(solvePose(drive(90)).unsatisfied.length).toBeGreaterThan(0);
  });

  it("stops a held joint where its own limit or a linked joint's limit stops it", () => {
    const screw = revolute('screw', { node: 0, frame: IDENTITY }, { node: 1, frame: IDENTITY }, 7200);
    const jaw: SolveJoint = {
      id: 'jaw',
      dofs: ['tz'],
      a: { node: 0, frame: IDENTITY },
      b: { node: 2, frame: IDENTITY },
      start: [0],
      limits: [[-10, 30]],
    };
    const vise = (rz: number, held: 'screw' | 'jaw' | null): SolveInput => ({
      bodies: [
        { stored: IDENTITY, grounded: true },
        { stored: IDENTITY, grounded: false },
        { stored: IDENTITY, grounded: false },
      ],
      nodes: [0, 1, 2].map((body) => ({ body, offset: IDENTITY })),
      joints: [
        { ...screw, start: [rz], held: held === 'screw' },
        { ...jaw, start: [held === 'jaw' ? 50 : 0], held: held === 'jaw' },
      ],
      relations: [{ id: 'lead', a: { joint: 0, dof: 0 }, b: { joint: 1, dof: 0 }, ratio: 1.75 / 360 }],
    });
    const driven = solvePose(vise(7200, 'screw'));
    expect(driven.unsatisfied).toEqual([]);
    expect(driven.values[0]?.[0]).toBeCloseTo(30 / (1.75 / 360), 9);
    expect(driven.values[1]?.[0]).toBeCloseTo(30, 9);
    expect(driven.stops).toEqual([{ joint: 'screw', dof: 'rz', by: 'jaw' }]);
    // Driving the jaw past its own limit stops it there, and the screw follows it.
    const jawDriven = solvePose(vise(0, 'jaw'));
    expect(jawDriven.values[1]?.[0]).toBe(30);
    expect(jawDriven.values[0]?.[0]).toBeCloseTo(30 / (1.75 / 360), 9);
    expect(jawDriven.stops).toEqual([{ joint: 'jaw', dof: 'tz', by: 'jaw' }]);
    // Not held, a start past the linked limit starts at it, so the link holds.
    const free = solvePose(vise(7200, null));
    expect(free.unsatisfied).toEqual([]);
    expect(free.values[1]?.[0]).toBeCloseTo(30, 9);
  });

  it('solves a drive straight to a pose with slides left free, moving them no further than it must', () => {
    // Two scotch yokes on one shaft turning about x, as hand-built: each follower slides along z, follower 1 on a pin
    // whose slot the shaft carries, follower 2 on its own slot, cut along its slide, so its height is free there and
    // at the dead centres follower 1's is too. Between the dead centres the pins leave their slots' lines, so a drive
    // from 180° to 0° is solved at 0° directly, from turns of half a revolution in both slots. The steps of least
    // norm leave follower 1 where it is and share pin 2's 12 mm equally between follower 2 and its slot: a mismatch
    // no motion cancels takes no part in a step, so it cannot fling the followers along their free slides.
    const turned = (x: number, y: number, z: number, w: number, position: [number, number, number]): Rigid => ({
      position,
      rotation: [x, y, z, w],
    });
    const h = Math.SQRT1_2;
    const shaftAxis = (at: number) => turned(-0.5, -0.5, 0.5, 0.5, [at, 0, 25]);
    const slider = (id: string, node: number, end: [number, number, number], tz: number): SolveJoint => ({
      id,
      dofs: ['tz'],
      a: { node: 1, frame: at(0, 0, 60) },
      b: { node, frame: at(...end) },
      start: [tz],
      limits: [null],
    });
    const out = solvePose({
      bodies: [
        { stored: at(0, 0, -6), grounded: false },
        { stored: IDENTITY, grounded: true },
        { stored: turned(-1, 0, 0, 0, [0, 0, 50]), grounded: false },
        { stored: at(40), grounded: false },
      ],
      nodes: [0, 1, 2, 3].map((body) => ({ body, offset: IDENTITY })),
      joints: [
        {
          ...revolute('shaft', { node: 1, frame: shaftAxis(37) }, { node: 2, frame: shaftAxis(37) }, 0),
          held: true,
          from: [180],
        },
        slider('follower 1', 0, [0, 0, 60], -6.0000254),
        slider('follower 2', 3, [-40, 0, 72], 18.0186881),
        {
          id: 'yoke 1',
          dofs: ['tx', 'rz'],
          a: { node: 2, frame: turned(-h, 0, -h, 0, [-18, 0, 31]) },
          b: { node: 0, frame: turned(0.5, 0.5, 0.5, 0.5, [-18, 0, 31]) },
          start: [-5.9999746, 450],
          limits: [null, null],
        },
        {
          id: 'yoke 2',
          dofs: ['tx', 'rz'],
          a: { node: 3, frame: turned(h, 0, -h, 0, [-23.5, 0, 31]) },
          b: { node: 2, frame: turned(-0.5, -0.5, 0.5, 0.5, [16.5, 0, 19]) },
          start: [6.0186881, 810],
          limits: [null, null],
        },
      ],
      relations: [],
    });
    expect(out.unsatisfied).toEqual([]);
    expect(out.values[0]).toEqual([0]);
    expect(out.values[1]?.[0]).toBeCloseTo(-6, 4);
    expect(out.values[2]?.[0]).toBeCloseTo(12.0186881, 4);
    expect(out.values[4]?.[0]).toBeCloseTo(12.0186881, 4);
  });

  it('turns a joint half a revolution in one step where its frames stand turned so', () => {
    // A shaft turning about x carries a pin 6 mm out into a follower's slot cut along the follower's slide (z). A
    // drive from 180° to 0° is solved at 0° directly, the slot's turn starting half a revolution off: a turn whose
    // axis flips under the least change is still the change itself, so the steps see it and close the loop.
    const alongX: Rigid = { position: [0, 0, 0], rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2] };
    const out = solvePose({
      bodies: [0, 1].map(() => ({ stored: IDENTITY, grounded: false })),
      nodes: [0, 1].map((body) => ({ body, offset: IDENTITY })),
      joints: [
        {
          ...revolute('shaft', { node: null, frame: alongX }, { node: 0, frame: IDENTITY }, 0),
          held: true,
          from: [180],
        },
        {
          id: 'follower',
          dofs: ['tz'],
          a: { node: null, frame: IDENTITY },
          b: { node: 1, frame: IDENTITY },
          start: [6],
          limits: [null],
        },
        {
          id: 'yoke',
          dofs: ['tx', 'rz'],
          a: { node: 1, frame: { ...alongX, position: [0, 0, -6] } },
          b: { node: 0, frame: at(6) },
          start: [-6, 180],
          limits: [null, null],
        },
      ],
      relations: [],
    });
    expect(out.unsatisfied).toEqual([]);
    expect(out.values[1]?.[0]).toBeCloseTo(0, 6);
    expect(out.values[2]?.[0]).toBeCloseTo(0, 6);
    const [shaft, follower] = out.placements as [Rigid, Rigid];
    expect(distance(apply(shaft, [6, 0, 0]), apply(follower, [0, 0, -6]))).toBeLessThan(1e-6);
  });

  it('moves a copy with its seed', () => {
    const shift = (p: Rigid): Rigid => ({ ...p, position: [p.position[0] + 100, p.position[1], p.position[2]] });
    const back = (p: Rigid): Rigid => ({ ...p, position: [p.position[0] - 100, p.position[1], p.position[2]] });
    // The copy is jointed to the ground; its seed follows.
    const out = solvePose({
      bodies: [{ stored: at(3, 3), grounded: false }],
      nodes: [
        { body: 0, offset: IDENTITY },
        { seed: 0, follow: shift, unfollow: back },
      ],
      joints: [revolute('j', { node: null, frame: at(150) }, { node: 1, frame: IDENTITY }, 0)],
      relations: [],
    });
    expect(distance(out.placements[1]?.position as number[], [150, 0, 0])).toBeLessThan(1e-12);
    expect(distance(out.placements[0]?.position as number[], [50, 0, 0])).toBeLessThan(1e-12);
  });
});
