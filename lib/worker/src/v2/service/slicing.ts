/**
 * A build run a slice at a time, so the worker hears what comes meanwhile:
 * between slices it reads its messages, and a stop ends the build at the
 * next feature boundary with everything built so far kept for the next
 * evaluate to take over, instead of restarting the worker.
 */
import type { Json } from '../context';
import type { EvaluationService } from './service';
import type { Display, EvaluateServiceOptions, Progress } from './types';

/** The message an evaluate ends with when a stop ended it at a feature boundary. */
export const BUILD_STOPPED = 'The build was stopped';

export interface SliceOptions {
  /** About how long a slice builds before it gives way, in milliseconds. */
  sliceMs: number;
  /** Waits between slices: long enough for the messages that came meanwhile to be heard. */
  between: () => Promise<void>;
  /** Whether a stop came meanwhile. */
  stopped: () => boolean;
}

/**
 * Evaluates `doc` with `svc` a slice at a time
 * (`EvaluationService.evaluateSlice`): each builds features until `sliceMs`
 * has passed (at least one), then `between` lets the worker hear its
 * messages. A stop heard then ends the evaluate with `BUILD_STOPPED`; the
 * features built stay with the service for the next evaluate to take over.
 */
export async function evaluateSliced(
  svc: EvaluationService,
  doc: Json,
  options: EvaluateServiceOptions | undefined,
  progress: ((p: Progress) => void) | undefined,
  o: SliceOptions,
): Promise<Display> {
  let continued = false;
  for (;;) {
    const deadline = performance.now() + o.sliceMs;
    const display = svc.evaluateSlice(doc, options, progress, {
      ask: () => performance.now() >= deadline,
      continued,
    });
    if (display) return display;
    continued = true;
    await o.between();
    if (o.stopped()) throw new Error(BUILD_STOPPED);
  }
}
