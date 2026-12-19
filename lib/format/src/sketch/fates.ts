import { newId } from '../ids';
import { buildArrangement, keyText, type Arrangement } from './arrangement';
import type { DetectedRegion, Detection } from './detect';
import { isLarger, matchForFates, type FormerOf, type RegionMatching } from './match';
import type { CurveKey, RegionFields, RegionRow, RegionTable, RetiredRow, SolvedSketch, Use } from './types';

export interface FateOptions {
  /** Keys of the boundary curves the command added, removed or retired. */
  commandCurves: readonly CurveKey[];
  /** Source of new region ids. */
  newRegionId?: () => string;
  /**
   * The sketch as solved before the command. A stored use on or against one of
   * the command's curves, whose end was a crossing the command took away, is
   * measured to where that crossing lay, on the curves that bounded the region
   * before it was first divided, so the pieces rejoin once nothing divides
   * them (8.3). Absent, such an end does not exist and its use counts nothing.
   */
  before?: SolvedSketch;
}

function formerCrossings(
  before: SolvedSketch | undefined,
  keys: ReadonlySet<string>,
  table: RegionTable,
): FormerOf | undefined {
  if (!before) return undefined;
  let arrangement: Arrangement | undefined;
  const lay = (): Arrangement => (arrangement ??= buildArrangement(before));
  return (row) => ({ keys, arrangement: lay, bounding: boundingBeforeDivision(row, table) });
}

/**
 * The curve keys of the region a row was first divided from, following
 * `origin` through regions retired `split`; null for a row never divided.
 */
function boundingBeforeDivision(row: RegionRow, table: RegionTable): ReadonlySet<string> | null {
  let root: RegionFields | null = null;
  const seen = new Set<string>([row.id]);
  let origin = row.origin;
  while ('from' in origin) {
    const parentId = origin.from.id;
    if (seen.has(parentId)) break;
    seen.add(parentId);
    const parent = table.retired.find((r) => r.id === parentId);
    if (!parent || !('split' in parent.fate) || !('region' in parent.was)) break;
    root = parent.was.region;
    origin = root.origin;
  }
  return root ? new Set(usesOf(root).map(keyOfUse)) : null;
}

function keyOfUse(use: Use): string {
  return keyText('closed' in use ? use.closed.curve : use.open.curve);
}

function usesOf(fields: Pick<RegionFields, 'loop' | 'holes'>): Use[] {
  return [...fields.loop, ...fields.holes.set.flat()];
}

function touches(fields: Pick<RegionFields, 'loop' | 'holes'>, keys: ReadonlySet<string>): boolean {
  return usesOf(fields).some((use) => keys.has(keyOfUse(use)));
}

/** A retired row keeps the region as it was, extensions and unknown fields too, without its `id` (8, 18). */
function retire(row: RegionRow, fate: RetiredRow['fate']): RetiredRow {
  const { id, ...region } = row;
  return { id, was: { region }, fate };
}

/** The detected region sharing most length with a stored row, the first in order on a tie. */
function largestHeir(matching: RegionMatching, row: number): number | null {
  let best: number | null = null;
  let bestShare = 0;
  matching.shared.forEach((shares, detected) => {
    const share = shares.get(row) ?? 0;
    if (share > 0 && isLarger(share, bestShare)) {
      best = detected;
      bestShare = share;
    }
  });
  return best;
}

/**
 * The fates of one command that adds, removes or retires boundary curves: a
 * pure function from the old table and the detection after the command to the
 * new table. A divide or merge the command's curves take no part in stays
 * unwritten, like one a value or configuration produced.
 *
 * - a stored region divided along one of the command's curves is retired
 *   (`split`) and its pieces take its place in the table, in detection order,
 *   with new ids;
 * - a stored region left unmatched that has one of the command's curves on its
 *   boundary is retired `merged` into the region holding most of its boundary,
 *   or `deleted` when none does; where shared lengths tie, the earliest in the
 *   table keeps its id. Given the sketch before the command, a stretch on or
 *   against one of the command's curves that ended at a crossing the command
 *   took away counts up to where it crossed, on the curves that bounded the
 *   region before it was divided, so pieces merge back once nothing divides
 *   them rather than share nothing, and never follow the curve that divided
 *   them;
 * - a kept region whose boundary carries one of the command's curves takes the
 *   newly detected boundary. Detected regions matched by none are not written.
 */
export function writeRegionFates(table: RegionTable, detection: Detection, options: FateOptions): RegionTable {
  const makeId = options.newRegionId ?? ((): string => newId('reg'));
  const commandKeys = new Set(options.commandCurves.map(keyText));
  const matching = matchForFates(detection, table.regions, formerCrossings(options.before, commandKeys, table));
  const regionIndex = new Map(detection.regions.map((region, i) => [region, i]));

  const landed = new Map<number, string>();
  const replaced = new Map<string, RegionRow[]>();
  const retired: RetiredRow[] = [];
  const kept = new Map(matching.kept.map((k) => [k.id, k.region]));
  const rowsById = new Map(table.regions.map((row) => [row.id, row]));

  for (const { id, region } of matching.kept) {
    landed.set(regionIndex.get(region) ?? -1, id);
  }
  for (const { id, pieces } of matching.divided) {
    const row = rowsById.get(id);
    if (!row) continue;
    const byCommand = pieces.some((piece) => piece.dividers.some((key) => commandKeys.has(keyText(key))));
    if (!byCommand) {
      for (const piece of pieces) landed.set(regionIndex.get(piece.region) ?? -1, id);
      continue;
    }
    const rows = pieces.map((piece): RegionRow => {
      const pieceId = makeId();
      landed.set(regionIndex.get(piece.region) ?? -1, pieceId);
      return {
        id: pieceId,
        loop: piece.region.loop,
        holes: piece.region.holes,
        origin: { from: { id } },
      };
    });
    replaced.set(id, rows);
    retired.push(retire(row, { split: {} }));
  }

  const gone = new Set<string>();
  for (const id of matching.unmatched) {
    const row = rowsById.get(id);
    if (!row || !touches(row, commandKeys)) continue;
    const index = table.regions.indexOf(row);
    const heir = largestHeir(matching, index);
    const into = heir === null ? undefined : landed.get(heir);
    retired.push(retire(row, into === undefined ? { deleted: {} } : { merged: { into: { id: into } } }));
    gone.add(id);
  }

  const regions: RegionRow[] = [];
  for (const row of table.regions) {
    if (gone.has(row.id)) continue;
    const pieces = replaced.get(row.id);
    if (pieces) {
      regions.push(...pieces);
      continue;
    }
    const region = kept.get(row.id);
    const refresh = region && (touches(row, commandKeys) || touches(region, commandKeys));
    regions.push(refresh ? { ...row, loop: region.loop, holes: region.holes } : row);
  }
  return { regions, retired: [...table.retired, ...retired] };
}

/** Writes a picked detected region into the table: the editor's command for a new region. */
export function writePickedRegion(table: RegionTable, region: DetectedRegion, id: string = newId('reg')): RegionTable {
  const row: RegionRow = { id, loop: region.loop, holes: region.holes, origin: { detected: {} } };
  return { regions: [...table.regions, row], retired: table.retired };
}

/**
 * What a region id resolves to in this build, following lineage without asking:
 * a kept region is its detected region, a divided region all its pieces, a split
 * all its live descendants, a merge the region it merged into. Empty when it
 * resolves to nothing.
 */
export function resolveRegion(id: string, table: RegionTable, matching: RegionMatching): DetectedRegion[] {
  return liveRegionIds(id, table).flatMap((live) => {
    const kept = matching.kept.find((k) => k.id === live);
    if (kept) return [kept.region];
    return matching.divided.find((d) => d.id === live)?.pieces.map((p) => p.region) ?? [];
  });
}

/**
 * The rows of the table a region id stands for, following lineage: the id
 * itself when its row is live, all the live descendants of a split, the
 * region a merge went into. Empty for a region deleted, or not in the table.
 */
export function liveRegionIds(id: string, table: RegionTable): string[] {
  const seen = new Set<string>();
  const live = new Set(table.regions.map((r) => r.id));
  const walk = (current: string): string[] => {
    if (seen.has(current)) return [];
    seen.add(current);
    if (live.has(current)) return [current];
    const retired = table.retired.find((r) => r.id === current && 'region' in r.was);
    if (!retired) return [];
    if ('merged' in retired.fate) return walk(retired.fate.merged.into.id);
    if ('deleted' in retired.fate) return [];
    const children = [...table.regions, ...retiredRegionRows(table)]
      .filter((row) => 'from' in row.origin && row.origin.from.id === current)
      .map((row) => row.id);
    return children.flatMap(walk);
  };
  return walk(id);
}

function retiredRegionRows(table: RegionTable): RegionRow[] {
  const rows: RegionRow[] = [];
  for (const r of table.retired) {
    if ('region' in r.was) rows.push({ id: r.id, ...r.was.region });
  }
  return rows;
}
