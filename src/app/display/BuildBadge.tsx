/**
 * The toolbar's red badge while a build runs, with what it is doing and a
 * bar of how far it has come, and Stop while the build is building features
 * (`RebuildScheduler.stop`). After a stop, an amber badge says where the
 * build stopped, with Recompute. It reads the display store itself, so only
 * the badge renders as the build goes, not the app around it.
 */
import { RebuildBadge } from '../../components/MainToolbar.tsx';
import { useSlice } from '../hooks';
import type { RebuildScheduler } from './scheduler';
import { useBuildStatus } from './useBuildStatus';

export function BuildBadge({ scheduler }: { scheduler: RebuildScheduler }) {
  const { store } = scheduler;
  const status = useBuildStatus(store);
  const stoppable = useSlice(store, (s) => s.stoppable);
  const stopped = useSlice(store, (s) => s.stopped);
  if (status !== null) {
    return (
      <RebuildBadge
        text={status.text}
        progress={status.share}
        {...(stoppable
          ? {
              action: {
                label: 'Stop',
                title: 'Stop the build',
                onClick: () => scheduler.stop(),
              },
            }
          : {})}
      />
    );
  }
  if (stopped === null) return null;
  return (
    <RebuildBadge
      text={`Stopped at ${stopped.name || 'a feature'}`}
      stopped
      action={{ label: 'Recompute', title: 'Build the whole model', onClick: () => scheduler.recompute() }}
    />
  );
}
