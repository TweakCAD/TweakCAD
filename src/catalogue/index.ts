/**
 * The bundled component catalogue: standard parts that ship with the app,
 * so the Components panel lists them with no site behind it. Each entry
 * names a version-2 document beside this file (`<slug>.cadjson`, loaded
 * only when the part is opened) and its thumbnail (`thumbnails/<slug>.webp`).
 *
 * Every document is Y up, the xz plane its ground, with a "Mount" joint
 * origin on the face it rests on; its Fit bodies (the holes, pockets and
 * clearances it needs) are hidden, and it is marked Purchased with a
 * designation. A part's version is a hash of its file, so it changes only
 * when the part does. Where each part's numbers come from is in
 * `SOURCES.md` and in its parameters' descriptions.
 *
 * The parts (the documents and thumbnails in this folder) are dedicated to
 * the public domain under CC0 1.0 (`LICENSE` here), not the app's AGPL.
 */

export interface CatalogueEntry {
  /** The id an inserted copy records as its catalogue source. */
  slug: string;
  name: string;
  description: string;
  category: string;
  /** The standard or series it follows, shown as a chip; null when it follows a maker's drawing. */
  standard: string | null;
  tags: readonly string[];
  /** Where it mounts and how its Fit bodies are used. */
  installHint: string;
  thumbnailUrl: string | null;
}

const documents = import.meta.glob<string>('./*.cadjson', { query: '?raw', import: 'default' });
const thumbnails = import.meta.glob<string>('./thumbnails/*.webp', { query: '?url', import: 'default', eager: true });

const FIT = 'Its hidden Fit bodies are the holes it needs: derive them alone as a Cut.';

const ENTRIES: Omit<CatalogueEntry, 'thumbnailUrl'>[] = [
  {
    slug: 'nema-14-stepper',
    name: 'NEMA 14 stepper motor',
    description: 'NEMA 14 (35 mm) hybrid stepper in three body lengths, with its pilot and shaft.',
    category: 'Motors',
    standard: 'NEMA 14',
    tags: ['stepper', 'motor', 'nema'],
    installHint: `The Mount is the flange face, on the shaft. ${FIT}`,
  },
  {
    slug: 'nema-17-stepper',
    name: 'NEMA 17 stepper motor',
    description: 'NEMA 17 (42 mm) hybrid stepper in three body lengths, with its pilot and shaft.',
    category: 'Motors',
    standard: 'NEMA 17',
    tags: ['stepper', 'motor', 'nema'],
    installHint: `The Mount is the flange face, on the shaft. ${FIT}`,
  },
  {
    slug: 'nema-23-stepper',
    name: 'NEMA 23 stepper motor',
    description: 'NEMA 23 (57 mm) hybrid stepper in four body lengths, with its pilot and shaft.',
    category: 'Motors',
    standard: 'NEMA 23',
    tags: ['stepper', 'motor', 'nema'],
    installHint: `The Mount is the flange face, on the shaft. ${FIT}`,
  },
  {
    slug: 'iso-4017-hex-bolt',
    name: 'Hex bolt — ISO 4017',
    description: 'Fully threaded hex bolt, M3 to M8, any length; the thread is cosmetic.',
    category: 'Fasteners',
    standard: 'ISO 4017',
    tags: ['fastener', 'bolt', 'screw', 'hex', 'metric'],
    installHint: `The Mount is the head's seat. Its Fit bodies are a clearance hole, a tapped hole and a head recess: derive the ones you need as a Cut.`,
  },
  {
    slug: 'iso-4032-hex-nut',
    name: 'Hex nut — ISO 4032',
    description: 'Hex nut, M3 to M8; the thread is cosmetic.',
    category: 'Fasteners',
    standard: 'ISO 4032',
    tags: ['fastener', 'nut', 'hex', 'metric'],
    installHint: `The Mount is the bearing face. Its Fit bodies are a nut trap and a bolt hole: derive them as a Cut.`,
  },
  {
    slug: 'iso-8734-dowel-pin',
    name: 'Dowel pin — ISO 8734',
    description: 'Hardened dowel pin, Ø2 to Ø10, any length, with a press-fit and a slip-fit hole.',
    category: 'Fasteners',
    standard: 'ISO 8734',
    tags: ['fastener', 'dowel', 'pin', 'metric'],
    installHint: `The Mount is its lead-in end; sink it with the offset along the face's normal. ${FIT}`,
  },
  {
    slug: 'ball-bearing-608-68x',
    name: 'Ball bearing — 608 / 68x',
    description: 'Shielded deep-groove ball bearing, 683ZZ to 689ZZ and 608ZZ.',
    category: 'Bearings',
    standard: '608 / 68x',
    tags: ['bearing', 'ball bearing', '608', 'skate'],
    installHint: `The Mount is a side face, on the axis. Its Fit bodies are a housing pocket and a shaft hole: derive them as a Cut.`,
  },
  {
    slug: 'gt2-pulley-20t',
    name: 'GT2 pulley, 20 teeth, 6 mm belt',
    description: 'GT2 timing pulley with 20 teeth for a 6 mm belt, as MISUMI GPA20GT2060; any bore.',
    category: 'Motion',
    standard: 'GT2',
    tags: ['pulley', 'timing', 'gt2', 'belt'],
    installHint: `The Mount is the hub end, on the axis. ${FIT}`,
  },
  {
    slug: 'gt2-closed-belt',
    name: 'GT2 closed belt',
    description: 'Closed GT2 belt, any pitch length and width; the teeth are not modelled.',
    category: 'Motion',
    standard: 'GT2',
    tags: ['belt', 'timing', 'gt2'],
    installHint: `The origin is on the first pulley's axis, the other pulley on +X. The Mount is the belt's lower edge. ${FIT}`,
  },
  {
    slug: 'extrusion-2020',
    name: '2020 aluminium extrusion',
    description: '20 × 20 T-slot extrusion, 6 mm slot, as MISUMI HFS5-2020; any length.',
    category: 'Structural',
    standard: '2020',
    tags: ['extrusion', 't-slot', 'aluminium', 'profile', 'frame'],
    installHint: `The Mount is an end face, on the axis. ${FIT}`,
  },
  {
    slug: 'raspberry-pi-5',
    name: 'Raspberry Pi 5',
    description: 'Raspberry Pi 5 board with its ports and GPIO header.',
    category: 'Electronics',
    standard: null,
    tags: ['raspberry pi', 'sbc', 'board', 'computer'],
    installHint: `The Mount is the board's underside at its centre. Its Fit bodies are the screw holes and port openings: derive the ones you need as a Cut.`,
  },
  {
    slug: 'raspberry-pi-zero-2-w',
    name: 'Raspberry Pi Zero 2 W',
    description: 'Raspberry Pi Zero 2 W board with its connectors.',
    category: 'Electronics',
    standard: null,
    tags: ['raspberry pi', 'sbc', 'board', 'computer'],
    installHint: `The Mount is the board's underside at its centre. Its Fit bodies are the screw holes and connector openings.`,
  },
  {
    slug: 'raspberry-pi-pico',
    name: 'Raspberry Pi Pico',
    description: 'Raspberry Pi Pico microcontroller board.',
    category: 'Electronics',
    standard: null,
    tags: ['raspberry pi', 'microcontroller', 'board', 'rp2040'],
    installHint: `The Mount is the board's underside at its centre. Its Fit bodies are the screw holes and connector openings.`,
  },
  {
    slug: 'esp32-devkitc-v4',
    name: 'Espressif ESP32-DevKitC V4',
    description: 'ESP32-DevKitC V4 development board.',
    category: 'Electronics',
    standard: null,
    tags: ['esp32', 'microcontroller', 'board', 'wifi'],
    installHint: `The Mount is the board's underside at its centre. Its Fit bodies are the header slots and connector openings.`,
  },
  {
    slug: 'arduino-uno-r3',
    name: 'Arduino UNO R3',
    description: 'Arduino UNO R3 board with its headers and connectors.',
    category: 'Electronics',
    standard: null,
    tags: ['arduino', 'microcontroller', 'board'],
    installHint: `The Mount is the board's underside at its centre. Its Fit bodies are the screw holes and connector openings.`,
  },
  {
    slug: 'mini-itx-motherboard',
    name: 'Mini-ITX motherboard',
    description: 'Mini-ITX motherboard outline with its mounting holes and component height zones.',
    category: 'Electronics',
    standard: 'Mini-ITX',
    tags: ['motherboard', 'itx', 'pc', 'case'],
    installHint: `The Mount is the board's underside at its centre. Its Fit bodies are the standoff holes and the I/O aperture.`,
  },
  {
    slug: 'axial-fan-4010',
    name: 'Axial fan 40 × 40 × 10',
    description: '40 mm axial fan, 10 mm thick, as Delta AFB0412VA.',
    category: 'Fans',
    standard: null,
    tags: ['fan', 'cooling', 'axial', '4010'],
    installHint: `The Mount is a mounting side, at its centre. Its Fit bodies are the screw holes and the air opening.`,
  },
  {
    slug: 'radial-blower-5015',
    name: 'Radial blower 50 × 50 × 15',
    description: '50 mm radial blower, 15 mm thick, as Delta BFB0512HH; the outlet faces −X.',
    category: 'Fans',
    standard: null,
    tags: ['fan', 'cooling', 'blower', 'radial', '5015'],
    installHint: `The Mount is a mounting side, at its centre. Its Fit bodies are the screw holes and the outlet duct.`,
  },
];

export const CATALOGUE: readonly CatalogueEntry[] = ENTRIES.map((e) => ({
  ...e,
  thumbnailUrl: thumbnails[`./thumbnails/${e.slug}.webp`] ?? null,
}));

/** The entries every word of `query` is found in (name, description, category, standard or a tag); all for an empty query. */
export function searchCatalogue(query: string): CatalogueEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return CATALOGUE.filter((e) => {
    const text = [e.name, e.description, e.category, e.standard ?? '', ...e.tags].join(' ').toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

/** A bundled part's document text and its version (the first 16 hex digits of the text's SHA-256), or null for no such part. */
export async function catalogueDocument(slug: string): Promise<{ text: string; version: string } | null> {
  const load = documents[`./${slug}.cadjson`];
  if (!load) return null;
  const text = await load();
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  const version = [...digest.slice(0, 8)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return { text, version };
}
