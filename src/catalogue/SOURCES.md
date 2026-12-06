# Bundled catalogue: sources

The parts in this folder are dedicated to the public domain under CC0 1.0
([LICENSE](./LICENSE)): use them in any project, with no conditions.

Each part is built from the documents below. Every dimension's source is also
in the description of the parameter that holds it. Where a value is assumed or
inferred rather than read, that description says so. Thread, tooth and strut
detail is cosmetic or left out, as noted per part.

| Part | Sources | Not from a source |
|---|---|---|
| NEMA 14 stepper | Nanotec SC3518M1204-B datasheet; Nanotec catalogue 2017/18, ST3518 | pilot height inferred; no corner cut |
| NEMA 17 stepper | Nanotec drawings ST4118S1404-A, ST4118M1804-A, ST4118L1804-A | — |
| NEMA 23 stepper | Nanotec catalogue 2017/18, ST5918 | corner radius inferred; flange thickness assumed |
| Hex bolt — ISO 4017 | ISO 4017 (s, k) as tabulated by fasteners.eu, cross-checked with BOLTS and engineeringhardware.com; ISO 273 medium clearance; tap drill d − P | head chamfer and thread run-out not modelled |
| Hex nut — ISO 4032 | ISO 4032 (s, m max) as tabulated by fasteners.eu; ISO 273 medium clearance | chamfers not modelled |
| Dowel pin — ISO 8734 | ISO 8734 (d, c) as tabulated by fasten.it; m6 fit | rounded end radius assumed equal to c |
| Ball bearing — 608 / 68x | NSK E126h; NTN 2203E B03 | — |
| GT2 pulley, 20 teeth | MISUMI GPA20GT2060 (p. 1097); groove from MISUMI p. 1215 | hub and flange diameters inferred; no set screw hole |
| GT2 closed belt | MISUMI p. 1215 (pitch 2, thickness 1.38, tooth 0.75, PLD 0.254) | teeth not modelled |
| 2020 aluminium extrusion | MISUMI HFS5-2020 (p. 2686) | lip, slot depth and web from a derivative sheet; section simplified |
| Raspberry Pi 5 | Raspberry Pi drawing RP-008347-DS-1 | board thickness and port widths assumed; port heights from the Pi 4 drawing |
| Raspberry Pi Zero 2 W | Raspberry Pi Zero 2 W mechanical drawing and product brief | thickness and connector heights assumed |
| Raspberry Pi Pico | Raspberry Pi Pico product brief and datasheet | thickness and connector heights assumed |
| ESP32-DevKitC V4 | Espressif ESP32-DevKitC V4 dimension drawing | thickness and connector heights assumed |
| Arduino UNO R3 | Arduino A000066 datasheet; UNO R4 Minima ABX00080 datasheet (header offsets, heights) | some positions measured to ±0.1–0.2 mm |
| Mini-ITX motherboard | Intel Mini-ITX Addendum v2.0; Intel ATX Specification v2.2 (I/O aperture) | — |
| Axial fan 40 × 40 × 10 | Delta AFB0412VA specification | opening and hub diameters assumed; struts not modelled |
| Radial blower 50 × 50 × 15 | Delta BFB0512HH specification | modelled as its envelope |
