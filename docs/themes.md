# Themes

A theme is two independent parts (see "Theme system" in the [PRD](PRD.md)):

- an **interface palette** for the app chrome, which may glow, and
- a **page palette** for the reading surface, which always passes the comfort check: ink/page contrast between
  7:1 and 15:1, and never a saturated (neon) ink.

Any interface palette can be mixed with any page palette in **Theme → Mix**, and you can make your own page palettes
in **Theme → Custom** (checked live, importable and exportable as JSON). The comfort check runs in CI over every
built-in palette (`tests/unit/theme.test.ts`).

## Page palettes

| Page       | Background | Ink       | Contrast |
| ---------- | ---------- | --------- | -------- |
| Archivist  | `#11162a`  | `#e6dfcc` | 13.5:1   |
| Neon Noir  | `#16161d`  | `#d8d4e4` | 12.4:1   |
| Synth Dusk | `#1f1628`  | `#ecdccf` | 13.0:1   |
| Ion Amber  | `#151413`  | `#efd9ab` | 13.3:1   |
| Phosphor   | `#0f1712`  | `#d3e5d9` | 13.9:1   |
| Vellum     | `#fbf8f1`  | `#2a2722` | 14.0:1   |
| Paper      | `#f6f1e7`  | `#2b2622` | 13.3:1   |
| Crystal    | `#f7f9fc`  | `#243047` | 12.5:1   |
| Sepia      | `#f1e5cc`  | `#3d2f20` | 10.3:1   |
| E-ink      | `#ecebe6`  | `#222222` | 13.3:1   |

## Presets

Each preset pairs an interface palette with its matching page palette. Screenshots come from the real app
(`npm run screenshots`) on the public-domain _Moby-Dick_ sample.

### Archivist

![Archivist theme](screenshots/themes/archivist.png)

### Neon Noir

![Neon Noir theme](screenshots/themes/noir.png)

### Synth Dusk

![Synth Dusk theme](screenshots/themes/synth-dusk.png)

### Ion Amber

![Ion Amber theme](screenshots/themes/ion-amber.png)

### Phosphor

![Phosphor theme](screenshots/themes/phosphor.png)

### Vellum (light)

![Vellum theme](screenshots/themes/vellum.png)

### Paper (light)

![Paper theme](screenshots/themes/paper.png)

### Crystal (light)

![Crystal theme](screenshots/themes/crystal.png)
