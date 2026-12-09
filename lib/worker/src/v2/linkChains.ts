/**
 * Motion links as linear ties between degrees of freedom (12.2: the second
 * motion is `ratio` × the first). A chain of links ties its two ends by the
 * product of its ratios; a link whose two motions an earlier chain already
 * ties by another ratio over-constrains them: only 0 satisfies both, and the
 * joints lock there.
 */

/** One link: its id, the two motions it ties (any keys), and `b = ratio × a`. */
export interface LinkTie {
  id: string;
  a: string;
  b: string;
  ratio: number;
}

/** Ratios within this share of each other agree. */
const AGREE = 1e-9;

/**
 * The links that a chain of earlier links contradicts, in order, each judged
 * against the links before it that it does not contradict: the chain's link
 * ids, and the ratio the chain gives from the link's first motion to its second.
 */
export function linkConflicts(links: readonly LinkTie[]): Map<string, { through: string[]; ratio: number }> {
  const out = new Map<string, { through: string[]; ratio: number }>();
  const kept: LinkTie[] = [];
  for (const link of links) {
    const chain = chainBetween(kept, link.a, link.b);
    if (chain && Math.abs(chain.ratio - link.ratio) > AGREE * Math.max(1, Math.abs(link.ratio), Math.abs(chain.ratio)))
      out.set(link.id, chain);
    else kept.push(link);
  }
  return out;
}

/** The first chain of `links` from motion `from` to motion `to`, by fewest links, with the ratio it gives; null when none ties them. */
function chainBetween(
  links: readonly LinkTie[],
  from: string,
  to: string,
): { through: string[]; ratio: number } | null {
  const reached = new Map<string, { through: string[]; ratio: number }>([[from, { through: [], ratio: 1 }]]);
  const queue = [from];
  while (queue.length > 0) {
    const at = queue.shift() as string;
    const here = reached.get(at) as { through: string[]; ratio: number };
    if (at === to && at !== from) return here;
    for (const l of links) {
      if (l.ratio === 0) continue;
      const next = l.a === at ? l.b : l.b === at ? l.a : undefined;
      if (next === undefined || reached.has(next)) continue;
      const step = l.a === at ? l.ratio : 1 / l.ratio;
      reached.set(next, { through: [...here.through, l.id], ratio: here.ratio * step });
      queue.push(next);
    }
  }
  return null;
}
