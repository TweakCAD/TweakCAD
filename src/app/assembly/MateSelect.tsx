/**
 * A derive's Mate choice (11.1): which frame of the component meets the
 * placement. None places the component's own frame; a joint origin it
 * declares (its "Mount", say); or a face of it picked on its preview.
 */
import { Select } from '../modeling/panelKit';
import type { DeriveMate } from './derive';

const PICK = 'pick';

export function MateSelect({
  origins,
  mate,
  picking,
  onChange,
  onPick,
}: {
  origins: readonly { id: string; name: string }[];
  mate: DeriveMate;
  picking: boolean;
  onChange: (mate: DeriveMate) => void;
  onPick: () => void;
}) {
  const value = !mate ? '' : 'origin' in mate ? `origin:${mate.origin}` : PICK;
  const picked = mate && 'frame' in mate;
  return (
    <Select
      label="Mate"
      value={picking ? PICK : value}
      options={[
        { id: '', label: "The component's origin" },
        ...origins.map((o) => ({ id: `origin:${o.id}`, label: o.name })),
        {
          id: PICK,
          label: picking ? 'Click a face of the component' : picked ? 'Face of the component' : 'Pick on component…',
        },
      ]}
      onChange={(id) => {
        if (id === PICK) onPick();
        else if (id === '') onChange(null);
        else onChange({ origin: id.slice('origin:'.length) });
      }}
    />
  );
}
