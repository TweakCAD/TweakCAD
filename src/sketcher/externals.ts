/**
 * External curve rows (8.1 `external`) from a picked model entity: one row
 * for a projected edge; one row per curve of an intersection, each with the
 * `along` the service found for it (the faces the curve lies on and those at
 * its ends), so the row follows its curve when the model changes and pauses
 * when the curve is gone. Rows are defining, so they bound regions; the
 * construction toggle takes them out.
 */
import type { CurveShape } from '@tweakcad/format';
import type { Json, RowMaker } from './rows';
import type { ExternalShape } from './solve';

export type ExternalMode = 'project' | 'intersect';

/**
 * The rows for the curves a pick yields, in the order the evaluator counts
 * them, with their shapes for the editor's solve until evaluation builds them.
 * An intersection's rows take each curve's `along`, in the same order.
 */
export function externalRows(
  make: RowMaker,
  source: Json,
  mode: ExternalMode,
  shapes: readonly CurveShape[],
  along: readonly Json[] = [],
): { rows: Json[]; shapes: ExternalShape[] } {
  if (mode === 'intersect' && along.length !== shapes.length)
    throw new Error('an intersection row needs the along of its curve');
  const rows: Json[] = [];
  const built: ExternalShape[] = [];
  shapes.forEach((shape, index) => {
    const row: Json = {
      ...make.curve('external', false),
      source,
      defining: make.flag(true),
      mode: make.value(`"${mode}"`),
      ...(mode === 'project' ? {} : { along: along[index] }),
    };
    rows.push(row);
    built.push({ id: row.id as string, shape, bounds: true });
  });
  return { rows, shapes: built };
}
