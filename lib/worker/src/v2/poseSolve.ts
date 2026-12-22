/**
 * The joint solve of an assembly (12.2). Instances are rigid bodies; rigid
 * groups make one body of several instances; an assembly copy follows its
 * seed by its feature's transform. Each joint ties a frame on one body to a
 * frame on another, moved by its degrees of freedom.
 *
 * The solve starts from the stored placements and joint states. Bodies are
 * placed outward from the grounded ones along a spanning tree of the joints,
 * each joint at its starting state, so a chain or tree of joints is placed
 * exactly and moves nothing it does not have to. A body joined to nothing
 * grounded keeps the first instance of its group where it is stored. The
 * joints left over close loops: each starts where its ends stand once the
 * tree is placed (nearest its stored values, which may be stale against
 * frames edited since), then their mismatch, with every relation's, is
 * driven to zero by Gauss–Newton steps of least norm in the joint states, so
 * an under-constrained mechanism moves as little as it can from where it
 * was: a step takes in only what the joints can change to first order, so
 * a mismatch no motion cancels never flings the parts along a free
 * direction, and a turn of half a revolution, whose axis flips under the
 * least change, is differentiated on its own branch. A held joint (a driven or locked one) is not among what the steps
 * move: the loop closes around it. Limits clamp each step, and each
 * relation carries limits across it (a driven joint's range is what its
 * linked joints' limits allow too), so a held joint past what is reachable
 * stops at the limit that stops it; so does a drive whose loop a joint's
 * limit keeps from closing on the way, where that joint reaches it. A drive
 * may hold only some of its joint's degrees of freedom, the loop moving the
 * others. A loop that does not close pauses its
 * joints and leaves every joint where it stood, a driven one where its drive
 * started; the solve says how far each stays open, and which joints' limits
 * keep it so where it closes with every limit set aside. A relation left open
 * beside an open joint is named only where its joints close with every
 * relation set aside: otherwise it only shares out their gap.
 */
import { compose, difference, inverse, qaxis, qmul, type Quat, type Rigid } from './rigid';

/** A frame on a node, as a placement in that node's own coordinates; `node` null is the assembly itself. */
export interface JointEnd {
  node: number | null;
  frame: Rigid;
}

/** A node: an instance on a body, or a copy following another node. */
export type SolveNode =
  { body: number; offset: Rigid } | { seed: number; follow: (seed: Rigid) => Rigid; unfollow: (copy: Rigid) => Rigid };

export interface SolveBody {
  stored: Rigid;
  grounded: boolean;
}

export interface SolveJoint {
  id: string;
  /** The joint kind's degrees of freedom, in its order (12.1). */
  dofs: readonly string[];
  a: JointEnd;
  b: JointEnd;
  start: number[];
  limits: ([number, number] | null)[];
  /** Held at its start, within what limits allow: a driven or locked joint, which the solve does not move. */
  held?: boolean;
  /** The degrees of freedom `held` holds, by index in `dofs`: the others move with the loop. Absent, all of them. */
  holds?: readonly number[];
  /**
   * Where a held joint is driven from (its values before the drive): the
   * solve steps it from there to its start, closing the loop at each step,
   * so the mechanism stays on the branch it is in.
   */
  from?: number[];
}

/** `value(joint b, dof b) = ratio × value(joint a, dof a)`. */
export interface SolveRelation {
  id: string;
  a: { joint: number; dof: number };
  b: { joint: number; dof: number };
  ratio: number;
}

export interface SolveInput {
  bodies: SolveBody[];
  nodes: SolveNode[];
  joints: SolveJoint[];
  relations: SolveRelation[];
}

export interface SolveOutput {
  /** Each node's placement. */
  placements: Rigid[];
  /** Each joint's solved values, in its kind's order. */
  values: number[][];
  /** Joints and relations the solve could not satisfy: a relation beside an open joint only where relations keep its loop open. */
  unsatisfied: string[];
  /**
   * How far each of them stays open where the joints stand: a joint's ends
   * `distance` mm apart and turned `angle` degrees from each other; a
   * relation's second value off the link by `distance` mm or `angle` degrees,
   * as its degree of freedom slides or turns.
   */
  open: Record<string, { distance: number; angle: number }>;
  /** The joints whose limits alone keep the loop open: with them free it closes. Empty where it does not close either way. */
  limitedBy: string[];
  /**
   * Held degrees of freedom whose start was out of reach: each stopped at the
   * limit of the joint `by`, carried over by a motion link, or met in a loop
   * on the way there; or, with no `by`, where the loop could go on only by a
   * jump onto another branch.
   */
  stops: { joint: string; dof: string; by?: string }[];
}

const DEG = Math.PI / 180;
/** Residual below which a joint holds: mm, and radians. */
const TOLERANCE = 1e-9;
const ITERATIONS = 100;
const STEP = 1e-7;
/** The largest step a driven joint takes between two closings of its loop: degrees, and mm. */
const DRIVE_STEP = { r: 5, t: 2 };
/** How far a loop is nudged along its free direction out of a dead centre: degrees, or mm, at its largest. */
const NUDGE = 1;
/**
 * The most a value the closing moves may change in one step of a drive
 * before the step is cut in halves: degrees, and mm. It only asks for
 * smaller steps, which a loop moving fast near a dead point needs to be
 * followed; a step that still moves one further after `SPLITS` cuts has
 * left the pose it started from (onto another branch of the loop).
 */
const JUMP = { r: 30, t: 20 };
const SPLITS = 16;
/** How many times a stop or a dead point is closed in on by halving the step. */
const HALVINGS = 40;
/** A free direction is one the closing's Jacobian cannot see: its eigenvalue under this share of the largest. */
const SINGULAR = 1e-10;

/**
 * The eigenvalues of a small symmetric matrix and their unit eigenvectors
 * (`vectors[k]` belongs to `values[k]`), by Jacobi rotations.
 */
function eigen(m: readonly (readonly number[])[]): { values: number[]; vectors: number[][] } {
  const n = m.length;
  const a = m.map((row) => [...row]);
  const v = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)));
  const at = (r: number, c: number) => (a[r] as number[])[c] as number;
  for (let sweep = 0; sweep < 60; sweep++) {
    let off = 0;
    for (let p = 0; p < n; p++) for (let r = p + 1; r < n; r++) off += at(p, r) ** 2;
    if (off < 1e-30) break;
    for (let p = 0; p < n; p++) {
      for (let r = p + 1; r < n; r++) {
        const apr = at(p, r);
        if (Math.abs(apr) < 1e-300) continue;
        const theta = (at(r, r) - at(p, p)) / (2 * apr);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const sn = t * c;
        for (let k = 0; k < n; k++) {
          const akp = at(k, p);
          const akr = at(k, r);
          (a[k] as number[])[p] = c * akp - sn * akr;
          (a[k] as number[])[r] = sn * akp + c * akr;
        }
        for (let k = 0; k < n; k++) {
          const apk = at(p, k);
          const ark = at(r, k);
          (a[p] as number[])[k] = c * apk - sn * ark;
          (a[r] as number[])[k] = sn * apk + c * ark;
        }
        for (let k = 0; k < n; k++) {
          const vkp = (v[k] as number[])[p] as number;
          const vkr = (v[k] as number[])[r] as number;
          (v[k] as number[])[p] = c * vkp - sn * vkr;
          (v[k] as number[])[r] = sn * vkp + c * vkr;
        }
      }
    }
  }
  return {
    values: a.map((row, i) => row[i] as number),
    vectors: Array.from({ length: n }, (_, k) => v.map((row) => row[k] as number)),
  };
}

/** A joint's motion (12.1): translations along the frame's axes, then turns about the moved axes, z, then y, then x. */
export function jointMotion(dofs: readonly string[], q: readonly number[]): Rigid {
  const value = (name: string) => {
    const i = dofs.indexOf(name);
    return i < 0 ? 0 : (q[i] as number);
  };
  const turn = (axis: [number, number, number], name: string): Quat => qaxis(axis, value(name) * DEG);
  const rotation = qmul(qmul(turn([0, 0, 1], 'rz'), turn([0, 1, 0], 'ry')), turn([1, 0, 0], 'rx'));
  return { position: [value('tx'), value('ty'), value('tz')], rotation };
}

/** A degree of freedom's reachable range, each end with the joint whose limit sets it. */
interface Range {
  lo: number;
  hi: number;
  loBy: string | null;
  hiBy: string | null;
}

/**
 * The range each degree of freedom can reach: its own limits, narrowed
 * through the relations (`b = ratio × a`) by the linked joints' limits,
 * until nothing narrows further.
 */
function reachable(joints: readonly SolveJoint[], relations: readonly SolveRelation[]): Range[][] {
  const ranges = joints.map((j) =>
    j.dofs.map((_, k): Range => {
      const l = j.limits[k];
      return l
        ? { lo: l[0], hi: l[1], loBy: j.id, hiBy: j.id }
        : { lo: -Infinity, hi: Infinity, loBy: null, hiBy: null };
    }),
  );
  const narrow = (to: Range, lo: number, loBy: string | null, hi: number, hiBy: string | null): boolean => {
    let changed = false;
    if (lo > to.lo + TOLERANCE) [to.lo, to.loBy, changed] = [lo, loBy, true];
    if (hi < to.hi - TOLERANCE) [to.hi, to.hiBy, changed] = [hi, hiBy, true];
    return changed;
  };
  // `from` scaled by `k`, its ends swapped by a negative `k`.
  const scaled = (from: Range, k: number): [number, string | null, number, string | null] =>
    k > 0 ? [from.lo * k, from.loBy, from.hi * k, from.hiBy] : [from.hi * k, from.hiBy, from.lo * k, from.loBy];
  for (let pass = 0; pass <= 2 * relations.length; pass++) {
    let changed = false;
    for (const rel of relations) {
      if (rel.ratio === 0) continue;
      const a = (ranges[rel.a.joint] as Range[])[rel.a.dof] as Range;
      const b = (ranges[rel.b.joint] as Range[])[rel.b.dof] as Range;
      changed = narrow(b, ...scaled(a, rel.ratio)) || changed;
      changed = narrow(a, ...scaled(b, 1 / rel.ratio)) || changed;
    }
    if (!changed) break;
  }
  return ranges;
}

/** Solves `m · x = b` for a small symmetric positive definite `m`, by Gaussian elimination with pivoting. */
function linearSolve(m: number[][], b: number[]): number[] {
  const n = b.length;
  const a = m.map((row, i) => [...row, b[i] as number]);
  for (let c = 0; c < n; c++) {
    let pivot = c;
    for (let r = c + 1; r < n; r++)
      if (Math.abs((a[r] as number[])[c] as number) > Math.abs((a[pivot] as number[])[c] as number)) pivot = r;
    [a[c], a[pivot]] = [a[pivot] as number[], a[c] as number[]];
    const p = (a[c] as number[])[c] as number;
    if (Math.abs(p) < 1e-300) continue;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = ((a[r] as number[])[c] as number) / p;
      if (f === 0) continue;
      for (let k = c; k <= n; k++)
        (a[r] as number[])[k] = ((a[r] as number[])[k] as number) - f * ((a[c] as number[])[k] as number);
    }
  }
  return a.map((row, i) => {
    const p = row[i] as number;
    return Math.abs(p) < 1e-300 ? 0 : (row[n] as number) / p;
  });
}

const dot = (a: readonly number[], b: readonly number[]) => a.reduce((sum, x, i) => sum + x * (b[i] as number), 0);

/**
 * The mismatch `moved` (a small change away from `at`) with each joint's
 * turn, rows 3–5 of the first `joints` blocks of six, on the branch of
 * `at`'s: a turn of half a revolution flips its axis under the least change,
 * and the same turn the other way round is the change itself.
 */
function onBranch(moved: readonly number[], at: readonly number[], joints: number): number[] {
  const out = [...moved];
  for (let b = 0; b < joints; b++) {
    const [x, y, z] = [6 * b + 3, 6 * b + 4, 6 * b + 5].map((i) => moved[i] as number) as [number, number, number];
    const angle = Math.hypot(x, y, z);
    const facing = x * (at[6 * b + 3] as number) + y * (at[6 * b + 4] as number) + z * (at[6 * b + 5] as number);
    if (facing >= 0 || angle < Math.PI / 2) continue;
    const k = 1 - (2 * Math.PI) / angle;
    [x, y, z].forEach((v, i) => (out[6 * b + 3 + i] = v * k));
  }
  return out;
}

/**
 * The step of least norm that best cancels the mismatch `r` to first order:
 * `−J⁺ r`, with `J` given by its columns, one per value. Directions `J`
 * cannot see (eigenvalues of its Gram matrix under `SINGULAR` of the
 * largest) take no part: neither a free direction of the mechanism, which no
 * mismatch asks for, nor a mismatch no motion can cancel, which would
 * otherwise be divided by next to nothing and fling the parts along a free
 * direction.
 */
function leastNormStep(columns: readonly (readonly number[])[], r: readonly number[]): number[] {
  const n = columns.length;
  const m = r.length;
  // On the smaller of the two Gram matrices: JᵀJ over the values, or JJᵀ over the mismatch.
  const overValues = n <= m;
  const rows = overValues ? columns : Array.from({ length: m }, (_, i) => columns.map((col) => col[i] as number));
  const { values, vectors } = eigen(rows.map((a) => rows.map((b) => dot(a, b))));
  const largest = Math.max(0, ...values.map(Math.abs));
  const target = overValues ? columns.map((col) => dot(col, r)) : r;
  const solved = new Array<number>(overValues ? n : m).fill(0);
  values.forEach((value, k) => {
    if (largest === 0 || value <= SINGULAR * largest) return;
    const v = vectors[k] as number[];
    const share = dot(v, target) / value;
    v.forEach((x, i) => (solved[i] = (solved[i] as number) - share * x));
  });
  return overValues ? solved : columns.map((col) => dot(col, solved));
}

export function solvePose(input: SolveInput): SolveOutput {
  const { bodies, nodes, joints, relations } = input;
  /** Whether degree of freedom `dof` of joint `joint` is held. */
  const heldAt = (joint: number, dof: number): boolean => {
    const j = joints[joint] as SolveJoint;
    return !!j.held && (j.holds === undefined || j.holds.includes(dof));
  };

  // The body each node rides on.
  const bodyOf = (n: number): number => {
    const node = nodes[n] as SolveNode;
    return 'body' in node ? node.body : bodyOf(node.seed);
  };
  const nodePose = (n: number, poses: readonly Rigid[]): Rigid => {
    const node = nodes[n] as SolveNode;
    return 'body' in node ? compose(poses[node.body] as Rigid, node.offset) : node.follow(nodePose(node.seed, poses));
  };
  const bodyFromNode = (n: number, pose: Rigid): Rigid => {
    const node = nodes[n] as SolveNode;
    return 'body' in node ? compose(pose, inverse(node.offset)) : bodyFromNode(node.seed, node.unfollow(pose));
  };
  const endBody = (e: JointEnd) => (e.node === null ? -1 : bodyOf(e.node));

  // The spanning tree: from grounded bodies, then from the first body of each group joined to nothing grounded.
  const known = new Set<number>([-1]);
  const order: { joint: number; from: 'a' | 'b' }[] = [];
  const used = new Set<number>();
  const grow = () => {
    let progress = true;
    while (progress) {
      progress = false;
      joints.forEach((j, i) => {
        if (used.has(i)) return;
        const [a, b] = [endBody(j.a), endBody(j.b)];
        if (known.has(a) && !known.has(b)) order.push({ joint: i, from: 'a' });
        else if (known.has(b) && !known.has(a)) order.push({ joint: i, from: 'b' });
        else return;
        used.add(i);
        known.add(known.has(a) ? b : a);
        progress = true;
      });
    }
  };
  bodies.forEach((b, i) => {
    if (b.grounded) known.add(i);
  });
  grow();
  bodies.forEach((_, i) => {
    if (known.has(i)) return;
    known.add(i);
    grow();
  });
  const closing = joints.map((_, i) => i).filter((i) => !used.has(i));

  const place = (q: readonly number[][]): Rigid[] => {
    const poses = bodies.map((b) => b.stored);
    for (const { joint, from } of order) {
      const j = joints[joint] as SolveJoint;
      const motion = jointMotion(j.dofs, q[joint] as number[]);
      const at = (e: JointEnd) => (e.node === null ? e.frame : compose(nodePose(e.node, poses), e.frame));
      if (from === 'a') {
        const b = compose(compose(at(j.a), motion), inverse(j.b.frame));
        poses[bodyOf(j.b.node as number)] = bodyFromNode(j.b.node as number, b);
      } else {
        const a = compose(compose(at(j.b), inverse(motion)), inverse(j.a.frame));
        poses[bodyOf(j.a.node as number)] = bodyFromNode(j.a.node as number, a);
      }
    }
    return poses;
  };

  // Motion links set aside: only to tell whether they are what keeps a loop open.
  let withLinks = true;
  const residuals = (q: readonly number[][]): { r: number[]; owners: string[] } => {
    const poses = place(q);
    const at = (e: JointEnd) => (e.node === null ? e.frame : compose(nodePose(e.node, poses), e.frame));
    const r: number[] = [];
    const owners: string[] = [];
    for (const i of closing) {
      const j = joints[i] as SolveJoint;
      const d = difference(at(j.b), compose(at(j.a), jointMotion(j.dofs, q[i] as number[])));
      r.push(...d);
      owners.push(...d.map(() => j.id));
    }
    for (const rel of withLinks ? relations : []) {
      const a = (q[rel.a.joint] as number[])[rel.a.dof] as number;
      const b = (q[rel.b.joint] as number[])[rel.b.dof] as number;
      r.push((b - rel.ratio * a) * DEG);
      owners.push(rel.id);
    }
    return { r, owners };
  };

  // Starting values within what limits allow; each relation's driven joint set from its driver, or the driver from a held driven joint.
  const ranges = reachable(joints, relations);
  // Limits set aside: only to tell whether they are what keeps a loop open.
  let limited = true;
  const within = (joint: number, dof: number, v: number) => {
    const r = (ranges[joint] as Range[])[dof] as Range;
    return !limited || r.lo > r.hi ? v : Math.min(Math.max(v, r.lo), r.hi);
  };
  const stops: SolveOutput['stops'] = [];
  const q = joints.map((j, joint) =>
    j.start.map((v, k) => {
      const at = within(joint, k, v);
      if (heldAt(joint, k) && Math.abs(at - v) > TOLERANCE) {
        const r = (ranges[joint] as Range[])[k] as Range;
        stops.push({ joint: j.id, dof: j.dofs[k] as string, by: ((at === r.lo ? r.loBy : r.hiBy) ?? j.id) as string });
      }
      return at;
    }),
  );
  const norm = (r: readonly number[]) => Math.max(0, ...r.map(Math.abs));
  // A joint that closes a loop starts where its ends stand once the tree is placed, nearest its stored values: a state
  // stored against other ends (its frames edited since) is no guess for the loop, and would start the closing far off.
  // The tree stands as the parts do: a driven joint where its drive starts.
  const treePoses = place(
    q.map((row, i) => {
      const j = joints[i] as SolveJoint;
      return j.from ? row.map((v, k) => (heldAt(i, k) ? within(i, k, j.from?.[k] ?? 0) : v)) : row;
    }),
  );
  for (const i of closing) {
    const j = joints[i] as SolveJoint;
    if (j.dofs.every((_, k) => heldAt(i, k))) continue;
    const at = (e: JointEnd) => (e.node === null ? e.frame : compose(nodePose(e.node, treePoses), e.frame));
    const [ends, endb] = [at(j.a), at(j.b)];
    // Its mismatch seen from its second end, whose frame its values do not turn: the gap between the ends does not
    // turn with them, so the steps see each value's own share of it.
    const own = (v: readonly number[]) => difference(compose(ends, jointMotion(j.dofs, v)), endb);
    const row = q[i] as number[];
    // Least squares in the joint's own values: where the parts placed leave its ends apart, its values still take
    // the turn and slide that bring them nearest.
    const squares = (v: readonly number[]) => v.reduce((sum, x) => sum + x * x, 0);
    let r = own(row);
    for (let iteration = 0; iteration < ITERATIONS && norm(r) > TOLERANCE; iteration++) {
      const columns = j.dofs.map((_, k) => {
        if (heldAt(i, k)) return r.map(() => 0);
        const moved = [...row];
        moved[k] = (moved[k] as number) + STEP;
        return onBranch(own(moved), r, 1).map((v, n) => (v - (r[n] as number)) / STEP);
      });
      const jtj = columns.map((a, x) =>
        columns.map((b, y) => a.reduce((sum, v, n) => sum + v * (b[n] as number), 0) + (x === y ? 1e-12 : 0)),
      );
      const delta = linearSolve(
        jtj,
        columns.map((c) => -c.reduce((sum, v, n) => sum + v * (r[n] as number), 0)),
      );
      const start = [...row];
      let accepted = false;
      for (let tries = 0, factor = 1; tries < 30 && !accepted; tries++, factor /= 2) {
        const next = start.map((v, k) => within(i, k, v + factor * (delta[k] as number)));
        const rn = own(next);
        if (squares(rn) < squares(r)) {
          row.splice(0, row.length, ...next);
          r = rn;
          accepted = true;
        }
      }
      if (!accepted) break;
    }
  }
  for (const rel of relations) {
    // A link within one held joint (a screw on the joint being driven): the value the drive moved sets the other.
    // Neither or both moved, the values stay as given, and hold only where they agree with the link.
    const own = joints[rel.a.joint] as SolveJoint;
    if (rel.a.joint === rel.b.joint && own.held) {
      const row = q[rel.a.joint] as number[];
      const moved = (dof: number) =>
        own.from !== undefined && Math.abs((row[dof] as number) - (own.from[dof] ?? 0)) > TOLERANCE;
      if (moved(rel.a.dof) && !moved(rel.b.dof))
        row[rel.b.dof] = within(rel.b.joint, rel.b.dof, rel.ratio * (row[rel.a.dof] as number));
      else if (moved(rel.b.dof) && !moved(rel.a.dof) && rel.ratio !== 0)
        row[rel.a.dof] = within(rel.a.joint, rel.a.dof, (row[rel.b.dof] as number) / rel.ratio);
      continue;
    }
    const driven = heldAt(rel.b.joint, rel.b.dof) && !heldAt(rel.a.joint, rel.a.dof);
    if (driven && rel.ratio !== 0) {
      const row = q[rel.a.joint] as number[];
      row[rel.a.dof] = within(rel.a.joint, rel.a.dof, ((q[rel.b.joint] as number[])[rel.b.dof] as number) / rel.ratio);
    } else if (!heldAt(rel.b.joint, rel.b.dof)) {
      const row = q[rel.b.joint] as number[];
      row[rel.b.dof] = within(rel.b.joint, rel.b.dof, rel.ratio * ((q[rel.a.joint] as number[])[rel.a.dof] as number));
    }
  }

  const initial = q.map((row) => [...row]);
  // A held joint is not moved: the steps move the others.
  const vars: { joint: number; dof: number }[] = joints.flatMap((j, joint) =>
    j.dofs.flatMap((_, dof) => (heldAt(joint, dof) ? [] : [{ joint, dof }])),
  );
  let current = residuals(q);
  // Gauss–Newton steps of least norm in the joints not held, until the mismatch vanishes or stops shrinking.
  // The Jacobian at `q` by forward differences in each joint value not held: a column per value.
  const jacobian = () =>
    vars.map(({ joint, dof }) => {
      const row = q[joint] as number[];
      const saved = row[dof] as number;
      row[dof] = saved + STEP;
      const moved = onBranch(residuals(q).r, current.r, closing.length);
      row[dof] = saved;
      return moved.map((v, i) => (v - (current.r[i] as number)) / STEP);
    });
  const close = () => {
    for (let iteration = 0; iteration < ITERATIONS && norm(current.r) > TOLERANCE && vars.length > 0; iteration++) {
      const delta = leastNormStep(jacobian(), current.r);
      // Halve the step until the mismatch shrinks.
      let factor = 1;
      let accepted = false;
      const start = q.map((row) => [...row]);
      for (let tries = 0; tries < 30 && !accepted; tries++, factor /= 2) {
        vars.forEach(({ joint, dof }, k) => {
          const row = q[joint] as number[];
          row[dof] = within(joint, dof, ((start[joint] as number[])[dof] as number) + factor * (delta[k] as number));
        });
        const next = residuals(q);
        if (norm(next.r) < norm(current.r)) {
          current = next;
          accepted = true;
        }
      }
      if (!accepted) {
        q.forEach((row, i) => row.splice(0, row.length, ...(start[i] as number[])));
        break;
      }
    }
  };
  // A driven joint steps from where it was to where it is driven, the loop closing at each step: it stays on its branch.
  const driven = joints.flatMap((j, joint) =>
    j.held && j.from
      ? [
          {
            joint,
            // A value the drive does not hold goes from nowhere to nowhere: the loop moves it.
            from: j.dofs.map((_, k) =>
              heldAt(joint, k) ? within(joint, k, j.from?.[k] ?? 0) : ((q[joint] as number[])[k] as number),
            ),
            to: [...(q[joint] as number[])],
          },
        ]
      : [],
  );
  type Path = typeof driven;
  // A turn free of limits and links reaches the same pose the other way round: a path a whole turn off the value typed.
  const linked = (joint: number, dof: number) =>
    relations.some((r) => (r.a.joint === joint && r.a.dof === dof) || (r.b.joint === joint && r.b.dof === dof));
  const roundabout: Path = driven.map(({ joint, from, to }) => ({
    joint,
    from,
    to: to.map((t, k) => {
      const f = from[k] as number;
      const other = t - 360 * Math.sign(t - f);
      const free =
        heldAt(joint, k) &&
        ((joints[joint] as SolveJoint).dofs[k] as string).startsWith('r') &&
        !linked(joint, k) &&
        within(joint, k, other) === other;
      return free ? other : t;
    }),
  }));
  const stepsOf = (path: Path) =>
    Math.max(
      0,
      ...path.flatMap(({ joint, from, to }) =>
        from.map((f, k) => {
          const kind = ((joints[joint] as SolveJoint).dofs[k] as string).startsWith('t') ? 't' : 'r';
          return Math.ceil(Math.abs((to[k] as number) - f) / DRIVE_STEP[kind]);
        }),
      ),
    );
  const kindOf = (joint: number, dof: number) =>
    ((joints[joint] as SolveJoint).dofs[dof] as string).startsWith('t') ? 't' : 'r';
  /** How many of the `steps` steps along `path` make one drive step (`DRIVE_STEP`) of the value that moves furthest. */
  const driveStepOf = (path: Path, steps: number) =>
    Math.min(
      ...path.flatMap(({ joint, from, to }) =>
        from.flatMap((f, k) => {
          const span = Math.abs((to[k] as number) - f);
          return heldAt(joint, k) && span > 0 ? [(DRIVE_STEP[kindOf(joint, k)] * steps) / span] : [];
        }),
      ),
    );
  /**
   * The loop's free direction at `q` (closed there): the motion of the joints
   * not held that the closing's Jacobian cannot see, as at a dead centre,
   * scaled to `NUDGE` at its largest and turned so its first sizeable value
   * grows; null where every motion shows.
   */
  const freeDirection = (): number[] | null => {
    const columns = jacobian();
    const gram = columns.map((a) => columns.map((b) => a.reduce((sum, x, i) => sum + x * (b[i] as number), 0)));
    const { values, vectors } = eigen(gram);
    const largest = Math.max(...values.map(Math.abs));
    const k = values.indexOf(Math.min(...values));
    if (k < 0 || largest === 0 || (values[k] as number) > SINGULAR * largest) return null;
    const v = vectors[k] as number[];
    const size = Math.max(...v.map(Math.abs));
    const first = v.find((x) => Math.abs(x) > 1e-6 * size) ?? 1;
    return v.map((x) => (Math.sign(first) * NUDGE * x) / size);
  };
  const setDriven = (path: Path, steps: number, step: number) => {
    for (const { joint, from, to } of path) {
      const row = q[joint] as number[];
      from.forEach((f, k) => {
        if (heldAt(joint, k)) row[k] = steps === 0 ? (to[k] as number) : f + (((to[k] as number) - f) * step) / steps;
      });
    }
  };
  const restore = (seed: readonly number[][]) =>
    q.forEach((row, i) => row.splice(0, row.length, ...(seed[i] as number[])));
  /** Whether the pose in `q` continues `last`: no value the closing moves has jumped further than `JUMP`. */
  const continues = (last: readonly number[][]) =>
    vars.every(
      ({ joint, dof }) =>
        Math.abs(((q[joint] as number[])[dof] as number) - ((last[joint] as number[])[dof] as number)) <=
        JUMP[kindOf(joint, dof)],
    );
  /** The pose closed at step `at` along `path` from `last`, when it closes and continues `last`; else null. */
  const closedFrom = (path: Path, steps: number, last: readonly number[][], at: number): number[][] | null => {
    restore(last);
    setDriven(path, steps, at);
    current = residuals(q);
    close();
    return norm(current.r) <= TOLERANCE && continues(last) ? q.map((row) => [...row]) : null;
  };
  /**
   * The pose closed at step `to` along `path` from `last` (closed at step
   * `from`) through steps cut in halves, each continuing the one before; null
   * where a half does not close, or still jumps after `SPLITS` cuts.
   */
  const split = (
    path: Path,
    steps: number,
    last: readonly number[][],
    from: number,
    to: number,
    splits = 0,
  ): number[][] | null => {
    if (splits >= SPLITS) return null;
    const mid = (from + to) / 2;
    const half = closedFrom(path, steps, last, mid) ?? split(path, steps, last, from, mid, splits + 1);
    if (!half) return null;
    return closedFrom(path, steps, half, to) ?? split(path, steps, half, mid, to, splits + 1);
  };
  /**
   * Held degrees of freedom the last walk stopped short of where they were
   * driven: at a loop joint's limit (`by`), or before a jump no limit
   * explains (no `by`).
   */
  let loopStops: SolveOutput['stops'] = [];
  /** Halves the step between `reached` and `beyond` from `pose` (closed at `reached`): the furthest pose closed. */
  const furthest = (path: Path, steps: number, pose: number[][], reached: number, beyond: number) => {
    for (let halving = 0; halving < HALVINGS; halving++) {
      const mid = (reached + beyond) / 2;
      const next = closedFrom(path, steps, pose, mid);
      if (next) [reached, pose] = [mid, next];
      else beyond = mid;
    }
    restore(pose);
    current = residuals(q);
    return pose;
  };
  /**
   * Where a step along `path` from `last` (closed at step `reached`) to step
   * `step` that does not close, or closes only by a jump (`jumped`), stops.
   * When only limits keep it from closing (closed with every limit set
   * aside, some joint is past its own), the drive goes as far as the loop's
   * limits let it, found by halving the step, and each held value it moved
   * stops where that joint reaches its limit. A jump no limit explains stops
   * the drive as far as the loop goes without it, naming no joint. Null
   * where the step fails for another reason, which fails the drive. Every
   * closing it counts continues the pose before it, as the walk's do.
   */
  const limitStop = (path: Path, steps: number, reached: number, step: number, last: number[][], jumped: boolean) => {
    limited = false;
    const free = closedFrom(path, steps, last, step) ?? split(path, steps, last, reached, step);
    const past = new Set<string>();
    if (free)
      joints.forEach((j, joint) =>
        j.dofs.forEach((_, k) => {
          const v = (q[joint] as number[])[k] as number;
          const r = (ranges[joint] as Range[])[k] as Range;
          if (v < r.lo - TOLERANCE) past.add(r.loBy ?? j.id);
          else if (v > r.hi + TOLERANCE) past.add(r.hiBy ?? j.id);
        }),
      );
    limited = true;
    const by = [...past][0];
    if (by === undefined && !jumped) return null;
    const pose = furthest(path, steps, last, reached, step);
    loopStops = path.flatMap(({ joint, from, to }) =>
      from.flatMap((f, k) =>
        heldAt(joint, k) && Math.abs((to[k] as number) - f) > TOLERANCE
          ? [
              {
                joint: (joints[joint] as SolveJoint).id,
                dof: (joints[joint] as SolveJoint).dofs[k] as string,
                ...(by === undefined ? {} : { by }),
              },
            ]
          : [],
      ),
    );
    return pose;
  };
  /**
   * Step `step` along `path` closed in on from `last` (closed at step
   * `step − 1`), where the step itself does not close but the poses short
   * of it do, each continuing the one before: a dead point the loop reaches
   * exactly, as a fold of equal arms, whose own closing the tolerance does
   * not meet. The pose as near the step as halving gets. Where a pose short
   * of it does not close, the drive stops there if, with limits set aside,
   * the loop goes on a drive step past it and only a loop joint's limit
   * keeps it from doing so (`limitStop`); otherwise the approach fails:
   * null.
   */
  const approach = (path: Path, steps: number, step: number, last: number[][]): number[][] | null => {
    let [reached, pose] = [step - 1, last];
    for (let halving = 0; halving < HALVINGS; halving++) {
      const mid = (reached + step) / 2;
      if (mid === reached || mid === step) break;
      const next = closedFrom(path, steps, pose, mid);
      if (!next) return limitStop(path, steps, reached, step + driveStepOf(path, steps), pose, false);
      [reached, pose] = [mid, next];
    }
    restore(pose);
    current = residuals(q);
    return pose;
  };
  /**
   * Steps along `path` from the pose before the drive, closing at each step;
   * the last pose closed, or null. A step counts only where it continues the
   * pose before it: one that moves a value too far, or does not close, is
   * cut in halves (`split`), so a loop moving fast is followed. One that
   * still jumps there stops the drive (`limitStop`). One that still does not
   * close is nudged out of a dead centre, stopped where a loop joint's limit
   * stops it, or closed in on where it is a dead point the loop reaches
   * exactly (`approach`); otherwise the walk fails there.
   */
  const walk = (path: Path): number[][] | null => {
    loopStops = [];
    restore(initial);
    const steps = stepsOf(path);
    let closed: number[][] | null = null;
    for (let step = 0; step <= steps; step++) {
      setDriven(path, steps, step);
      current = residuals(q);
      close();
      const closes = norm(current.r) <= TOLERANCE;
      if (closes && (!closed || continues(closed))) {
        closed = q.map((row) => [...row]);
        continue;
      }
      const last = closed;
      if (!last) break;
      let failed = current;
      const halves = split(path, steps, last, step - 1, step);
      if (halves) {
        closed = halves;
        continue;
      }
      if (closes) return limitStop(path, steps, step - 1, step, last, true);
      // A step the closing cannot make from a dead centre: nudged along the free direction, the positive way first.
      // With no free direction to nudge along, the step cannot be made: the drive fails there, it does not stop short.
      restore(last);
      current = residuals(q);
      const free = freeDirection();
      let nudged: number[][] | null = null;
      for (const sign of free ? [1, -1] : []) {
        restore(last);
        vars.forEach(({ joint, dof }, k) => {
          const row = q[joint] as number[];
          row[dof] = within(joint, dof, (row[dof] as number) + sign * ((free as number[])[k] as number));
        });
        setDriven(path, steps, step);
        current = residuals(q);
        close();
        if (norm(current.r) > TOLERANCE) failed = current;
        else if (continues(last)) {
          nudged = q.map((row) => [...row]);
          break;
        }
      }
      if (nudged) {
        closed = nudged;
        continue;
      }
      const stop = limitStop(path, steps, step - 1, step, last, false);
      if (stop) return stop;
      const near = approach(path, steps, step, last);
      if (near && loopStops.length > 0) return near;
      if (near) {
        closed = near;
        continue;
      }
      current = failed;
      break;
    }
    return closed;
  };
  const closedAlong = walk(driven);
  // A path that crosses poses the loop cannot close (a crank's dead zone, or a start inside it) does not decide the
  // drive: a free turn goes the other way round, keeping the branch, and is written as typed; else the pose driven
  // to is solved directly, from the pose before the drive, then from the last one the path reached. A path stopped
  // short (at a loop joint's limit, or before a jump) goes the other way round too, where a free turn reaches the
  // value typed that way; otherwise it stays where the walk stopped, and is not solved directly, which could land
  // on another branch.
  const stoppedAlong = loopStops;
  if (driven.length > 0 && (norm(current.r) > TOLERANCE || stoppedAlong.length > 0)) {
    const walked = { q: q.map((row) => [...row]), r: current };
    const turnsRound = roundabout.some((p, i) => p.to.some((t, k) => t !== driven[i]?.to[k]));
    if (turnsRound && walk(roundabout) && norm(current.r) <= TOLERANCE && loopStops.length === 0)
      for (const { joint, to } of driven) to.forEach((t, k) => heldAt(joint, k) && ((q[joint] as number[])[k] = t));
    else {
      restore(walked.q);
      current = walked.r;
      loopStops = stoppedAlong;
    }
    for (const seed of [initial, closedAlong]) {
      if (norm(current.r) <= TOLERANCE || !seed) break;
      restore(seed);
      setDriven(driven, 0, 0);
      current = residuals(q);
      close();
    }
  }

  let unsatisfied = [
    ...new Set(current.r.flatMap((v, i) => (Math.abs(v) > TOLERANCE ? [current.owners[i] as string] : []))),
  ];
  const best = { r: current, q: q.map((row) => [...row]) };
  // A motion link left open beside a joint left open is named only where links are what keep its loop open: where
  // the joints it moves with (sharing a body, or tied by links) close once every link is set aside. Elsewhere the
  // closing only shared out among the links a gap the joints leave anyway.
  const isJoint = new Set(joints.map((j) => j.id));
  if (unsatisfied.some((id) => isJoint.has(id)) && unsatisfied.some((id) => !isJoint.has(id))) {
    const group = joints.map((_, i) => i);
    const root = (i: number): number => (group[i] === i ? i : (group[i] = root(group[i] as number)));
    const join = (a: number, b: number) => (group[root(a)] = root(b));
    const rider = new Map<number, number>();
    joints.forEach((j, i) =>
      [j.a, j.b].forEach((e) => {
        const body = endBody(e);
        if (body < 0 || (bodies[body] as SolveBody).grounded) return;
        const first = rider.get(body);
        if (first === undefined) rider.set(body, i);
        else join(i, first);
      }),
    );
    for (const rel of relations) join(rel.a.joint, rel.b.joint);
    withLinks = false;
    let freed = best.r;
    for (const seed of [best.q, initial]) {
      restore(seed);
      current = residuals(q);
      close();
      if (seed === best.q || norm(current.r) < norm(freed.r)) freed = current;
      if (norm(current.r) <= TOLERANCE) break;
    }
    withLinks = true;
    const openAside = new Set(freed.r.flatMap((v, i) => (Math.abs(v) > TOLERANCE ? [freed.owners[i] as string] : [])));
    unsatisfied = unsatisfied.filter((id) => {
      const rel = relations.find((x) => x.id === id);
      return !rel || !joints.some((j, i) => openAside.has(j.id) && root(i) === root(rel.a.joint));
    });
    restore(best.q);
    current = best.r;
  }
  // A loop that does not close leaves every joint where it stood: a driven one where its drive started, not at
  // the value it was driven to, which would draw what it places off the joints it cannot close.
  const stood = initial.map((row) => [...row]);
  for (const { joint, from } of driven) stood[joint] = [...from];
  const values = unsatisfied.length > 0 ? stood : q;

  // How far each stays open: where the joints stand, or where the closing came nearest when they stand closed there.
  const byOwner = (res: { r: number[]; owners: string[] }) => {
    const out = new Map<string, number[]>();
    res.owners.forEach((o, i) => out.set(o, [...(out.get(o) ?? []), res.r[i] as number]));
    return out;
  };
  const [shown, nearest] = [byOwner(residuals(values)), byOwner(current)];
  const open: SolveOutput['open'] = {};
  for (const id of unsatisfied) {
    const seen = shown.get(id) ?? [];
    const r = norm(seen) > TOLERANCE ? seen : (nearest.get(id) ?? []);
    const rel = relations.find((x) => x.id === id);
    if (rel) {
      const off = Math.abs((r[0] ?? 0) / DEG);
      const slides = ((joints[rel.b.joint] as SolveJoint).dofs[rel.b.dof] as string).startsWith('t');
      open[id] = slides ? { distance: off, angle: 0 } : { distance: 0, angle: off };
    } else
      open[id] = {
        distance: Math.hypot(r[0] ?? 0, r[1] ?? 0, r[2] ?? 0),
        angle: Math.hypot(r[3] ?? 0, r[4] ?? 0, r[5] ?? 0) / DEG,
      };
  }

  // Limits keep the loop open where it closes with them set aside: the joints past theirs then are named.
  const limitedBy = new Set<string>();
  const anyLimit = ranges.some((row, joint) =>
    row.some((r, k) => !heldAt(joint, k) && (r.lo > -Infinity || r.hi < Infinity)),
  );
  if (unsatisfied.length > 0 && anyLimit) {
    limited = false;
    for (const seed of [q.map((row) => [...row]), initial]) {
      restore(seed);
      current = residuals(q);
      close();
      if (norm(current.r) > TOLERANCE) continue;
      joints.forEach((j, joint) =>
        j.dofs.forEach((_, k) => {
          const v = (q[joint] as number[])[k] as number;
          const r = (ranges[joint] as Range[])[k] as Range;
          if (v < r.lo - TOLERANCE) limitedBy.add(r.loBy ?? j.id);
          else if (v > r.hi + TOLERANCE) limitedBy.add(r.hiBy ?? j.id);
        }),
      );
      break;
    }
    limited = true;
  }

  const poses = place(values);
  return {
    placements: nodes.map((_, n) => nodePose(n, poses)),
    values,
    unsatisfied,
    open,
    limitedBy: [...limitedBy],
    stops: unsatisfied.length > 0 ? stops : [...stops, ...loopStops],
  };
}
