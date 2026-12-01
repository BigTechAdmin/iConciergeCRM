# LGERP — Design principles (standing directives)

These apply to **every** screen and to the future native mobile app. Treat them as
non-negotiable defaults unless a specific request overrides them.

## Look & feel
- **Modern, clean, professional — never gimmicky.** No emoji as functional UI icons, no
  loud gradients-with-overlaid-text as a default, no decorative clutter. Use restrained
  monochrome line-icons, generous white space, a calm palette, and clear typography.
- **Consistency across the system.** The same components (cards, tables, drawers, wizards,
  chips, buttons) look and behave the same everywhere, so a user who learns one screen
  knows them all. The brand purple is the primary action colour.
- **Mobile-first / native-ready.** Layouts must reflow to narrow screens; cards and lists
  are the default building blocks; touch targets are comfortable. What we build for the
  web should map cleanly onto the native mobile app.
- **User-friendly by default.** Sensible defaults, inline guidance where it helps, clear
  empty states, and no dead ends. Prefer showing the useful thing over making the user
  hunt for it.

## Data & configurability
- **Metadata-driven and configurable per council.** Councils run different processes;
  wherever practical, catalogues, fields, fee structures and lookups are data the council
  can tailor — not hard-coded.
- **Never a regression.** Every change keeps the full test suite green; money always
  reconciles to the GL.

_Reference for the venue look & feel: the iConciergeCRM "Venues & Fields" cards and the
multi-step per-financial-year fee wizard (Hire / Sportsfields & Parks / Special Events /
Other), which LGERP replicates and extends._
