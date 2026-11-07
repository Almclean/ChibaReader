# Design inspiration notes

Two AI-generated concept screens (amber "archive" and magenta/cyan "neon") were shared as **inspiration only — not
to be copied**. These notes capture the ideas worth keeping and the ones to avoid, so mockups (#22) start from
principles rather than from the images. Neither image is stored in the repo.

## Keep (reinterpret in our own way)

- **Three-zone layout:** slim icon rail → collapsible library/navigation drawer → reading surface. The drawer
  collapses fully so the page can take the whole window (ties into zero-chrome, #48).
- **Library drawer with covers + thin progress bars** under each cover — at-a-glance "where am I in this book".
- **Framed page:** fine corner brackets / hairline frame around the page area, like a holo-display bezel. Must be
  subtle, outside the text column, and theme-coloured (brass in Archivist, cyan in Neon Noir).
- **Two-page spread with a lit spine:** a faint glowing gutter between pages reinforces the "book" feel.
- **Chapter openers:** large display heading with a small ornamental divider below; Neon Noir variant can use a
  monospace/terminal display face for headings only.
- **Bookmark ribbon** hanging from the top edge of the page when the current page is bookmarked.
- **Bottom command bar:** Font · Night mode · Brightness · Spread toggle · progress rail with % on the right.
  Fits our HUD progress rail (#30); add chapter ticks.
- **Page numbers in HUD style** inside small bracket marks at the page foot.
- **Top bar utilities:** global search and sync status on the right; product wordmark on the left.
- **"System diagnostics" entry** — a fun, on-theme name for the stats/debug panel (reading stats #56, and later the
  corpus-style layout report for the current book).

## Avoid

- **Neon or tinted body text** (pink/cyan paragraphs). Body text stays calm, high-but-not-max contrast — PRD
  principle _neon in the chrome, calm on the page_; enforced by the comfort check (#26).
- **Patterns behind text** (circuit traces, grids). Backdrop effects stop at the page edge.
- **Fake device chrome** (battery/Wi-Fi icons) — we are a desktop app, the OS already shows these.
- **Franchise names or lookalike artwork** (e.g. "holocron", "the Force"). Our identity is Chiba/Neon Archive, and
  all placeholder content in mockups uses public-domain text and generated covers.
- **Low-contrast decorative wordmarks** where they double as navigation.
- Over-dense chrome: in reading mode the rail, drawer and command bar all auto-hide.

## Owner feedback

- **Warm off-white on navy is the favourite** (first real renders, Nov 2026): page `#11162a`, ink `#e6dfcc`,
  surround `#0b1020`. Make this the default Archivist page palette and the reference for comfort tuning.

## Palette cues

| Mockup feel                               | Maps to our theme                                      | Notes                                                                                             |
| ----------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| Warm amber / brass on near-black          | **Archivist** (amber-leaning variant) or **Ion Amber** | Brass frame lines, warm off-white page ink                                                        |
| Magenta frame + cyan accents on deep navy | **Neon Noir**                                          | Magenta for structure (rails, dividers), cyan for state (progress, focus); page ink stays neutral |
