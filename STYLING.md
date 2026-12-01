# Styling iConciergeCRM

How both apps are styled, and how a council changes the look without anybody touching code.

There are two audiences for this page:

- **Council staff** who want to change colours, text size or corners. Read *Changing the look* only. No code is involved.
- **BTC developers** who add or change screens. Read all of it.

---

## Changing the look (council staff)

Everything is in the staff app at **Administration, Council Identity, Appearance**. You need the *admin.config* permission.

1. **Start a change.** Choose *Start a new draft*. It starts from what is live now.
2. **Set the values.** Each row is one idea, such as *Text*, *Borders*, *Danger* or *Body text size*. It has a column for the staff app and a column for the resident app. *Same in both* is ticked by default, so one change reaches both apps. Untick it to set them separately. Sizes are percentage sliders. *Advanced* lists every single setting, if you need one that is not in the rows.
3. **Check it.** The editor checks every change against WCAG 2.1 AA as you go. Text needs 4.5:1 against its background, and borders need 3:1. If a pair fails, it tells you which one, and the change cannot go further until it is fixed. *Preview on this screen* shows the staff app in the new look, for you only.
4. **Send to test.** In the test environment (Start-Test.bat), a version in test is what everybody there sees, so staff can try it on a copy of production. *Preview in the resident app* gives you a link that opens the resident app in the new look. Anybody without the link still sees the live version.
5. **Run the regression suite.** BTC (or whoever runs your test environment) runs `node db/theme-regression.mjs --version <id>` against the test environment. It photographs the reference screens of both apps with and without the change and lists every difference in the editor.
6. **Approve.** A *second person* with admin.config looks at each difference and accepts it, then approves. The person who made the change cannot approve it. The database refuses it too.
7. **Publish.** It becomes live in both apps. Staff screens pick it up at the next screen change, and the resident app at the next screen change or the next time it is opened. Nobody has to reinstall anything.

**Going back.** Every published version is kept in *History*. *Restore* on any earlier version puts it back in one step, as a new numbered version, with your reason recorded. A restore needs no second approval, because that version was approved when it was first published.

**What the theme does not change.** The council's brand colour and logo stay on the *Brand* tab of Council Identity, because they also go into letters, emails and the app icon. Danger, success, warning and information colours *can* be changed here, but they never follow the brand colour, and the readability checks still apply.

---

## How it works (developers)

### One document, both apps

A council theme is one versioned JSON document:

```json
{ "schemaVersion": 1,
  "staff":    { "--lg-ink": "#1f2430", "--lg-fs-md": "14px" },
  "resident": { "colors.text": "#1f2430", "type.body": 16 } }
```

Only values that differ from the shipped defaults are stored. It is kept in `platform.theme_version` (migration 0465), with every step in `platform.theme_version_event`.

| | Staff app | Resident app |
|---|---|---|
| Defaults live in | `apps/web/src/styles/tokens.css` | `apps/mobile/src/theme.defaults.json` |
| Names look like | `--lg-ink`, `--lg-sp-4`, `--lg-r-md` | `colors.text`, `type.body`, `components.button.radius` |
| Fetches | `GET /api/theme` (ETag) | `GET /api/portal/theme` with `X-App-Version`, `X-Theme-Schema` |
| Applies | `src/theme.ts`: writes the values onto `<html>` | `src/theme.ts`: updates the theme objects in place, so every `makeStyles` hook recomputes |
| Caches | `localStorage` `lgerp.theme.staff.v1` | `localStorage` / SecureStore `lgerp.theme.resident.v1` |
| On a bad document | Ignored; the last good one stays | Refused, the last good one stays, and it is reported to `POST /api/portal/theme/rejected` |

The server only accepts names that exist in the apps. `node db/gen-theme-tokens.js` copies both default sets into `apps/api/src/theme/*.generated.ts`. **Run it whenever you add or rename a token.** The release gate fails if you forget.

The rows in the editor (*Text*, *Borders*, and so on) are `THEME_CONCEPTS` in `apps/api/src/theme/theme.schema.ts`. Each maps to one or more staff tokens and one or more resident keys. Add a row there to offer a new idea to councils. The readability pairs that are checked are `STAFF_PAIRS` and `RESIDENT_PAIRS` in the same file.

### Staff app: tokens, components, utilities

The stylesheets are in `apps/web/src/styles/` and load in this order:

1. **`tokens.css`**: every value, as a custom property.
   - The named tokens come first: neutrals, semantic colours, type, spacing, radius, shadow.
   - The **palette** follows: every other shade, named by family and darkness, such as `--lg-blue-450`.
   - The brand family (`--lg-brand*`) is deliberately not declared here. See the comment at the top of the file.
2. **`base.css`**: element defaults.
3. **`components.css`**: one class per shared pattern, such as `lg-card`, `lg-btn`, `lg-btn--danger`, `lg-input`, `lg-th`, `lg-pager`, `lg-err`. These replaced the old `S.*` objects in `ui.ts` one for one.
4. **`utilities.css`**: the fixed utility vocabulary below.
5. **`states.css`, `print.css`**: focus, hover, disabled, and print.
6. **`screens/*.css`**: classes for a single screen, named after it.

**The utility vocabulary.** Every value is a token, so a theme change reaches every screen.

| Group | Classes |
|---|---|
| Layout | `lg-flex lg-inline-flex lg-block lg-inline-block lg-grid lg-col lg-wrap lg-w-full lg-shrink-0 lg-flex-{1,2,3}` |
| Alignment | `lg-items-{start,center,end,baseline,stretch}` `lg-justify-{start,center,end,between}` |
| Space (4px steps) | `lg-{gap,m,mt,mb,ml,mr,p,pt,pb,pl,pr}-{0..9}`, `lg-ml-auto` |
| Text size | `lg-fs-xs` 11, `-sm` 12, `-md` 13, `-base` 14, `-lg` 16, `-xl` 18, `-2xl` 22 |
| Weight | `lg-fw-{400,500,600,700,800}` |
| Colour | `lg-text-{ink,muted,brand,white,danger,success,warning}` |
| Text | `lg-text-{left,center,right} lg-uppercase lg-capitalize lg-italic lg-nowrap lg-pre-wrap lg-tabular` |
| Other | `lg-pointer lg-collapse lg-visually-hidden lg-noprint` |

**Rules for a new screen:**

- Use a component class if one fits. Otherwise use utilities. If the same group of utilities appears on more than one screen, make it a component class in `components.css`.
- **Colours are always tokens.** Write `var(--lg-...)` in CSS and the `INK`/`MUT`/`BD`/`BRAND` constants in TSX. For a translucent colour, use `alpha(colour, 0.2)`.
  - Where `var()` cannot be used (a Leaflet marker, a colour saved as data), use `tokenHex('--lg-...')`.
  - Never type a `#hex` in a screen. The only places one may appear are `tokens.css`, `brand.ts`, `branding.tsx` and the colour picker in `ThemeEditor.tsx`.
- **No inline styles.** Every property is set by a class (10 November: Gloria asked for no inline styling anywhere). The guard refuses `style={{ }}`, `style={x}`, `el.style.x = …` (hover effects are `:hover` rules) and `style="…"` in HTML the app writes (a print sheet or a map marker carries its own `<style>` block).
  - A value that is only known while the screen runs (a bar's length, a colour saved as data, a position measured on the page) goes to its class as a **custom property**, through `cssVars()` from `ui.ts`, and the class reads it with `var()`:

    ```tsx
    <div className="lg-fees__bar" style={cssVars({ '--lg-bar-w': `${pct}%` })} />
    /* .lg-fees__bar { width: var(--lg-bar-w); height: 8px; background: var(--lg-brand); } */
    ```

    `cssVars` is the only thing allowed in a `style` attribute. Use `cssPx(n)` for a number that means pixels.
  - Two looks chosen by a condition (a tab that is on or off) are two classes, picked in `className`.
  - The classes that replaced the old inline styles are in `styles/screens/z-inline.css`, one section per screen file, named `lg-<file>__<element>-i<n>`. That file is imported last (at the end of App.tsx's imports), so its rules win over a shared class of the same weight, as the inline styles did.
  - Shared components take `className`, not `style`: `Lead`, `Explainer`, `StatusChip`, `FloatList` (plus `maxHeight`), `RegisterScroll`, `AuthImg`, `NavIcon`, `EnvironmentChip`, `CouncilLogo`. `DateInput` and `PasswordInput` take `className` for the box and `wrapClassName` for the span around it (width, flex, top and bottom margin); add `lg-date-input--fill` when the date box should fill that width.
  - A column pinned to the right edge of a register carries `lg-sticky-right` (print hides it).
- **Narrow screens.** `db/gen-reflow.js` writes `styles/reflow.generated.css` from the single-class rules: a class with `display: flex` wraps below 960px, `display: grid` becomes one column below 640px, a `min-width` is released below 640px and `flex: 1` gets a 16rem basis. Keep layout in single-class rules (`.lg-x { display: flex; }`) and run `node db/gen-reflow.js` after changing them; the gate checks it is up to date.
- **Printing.** Add `lg-noprint` (or `data-noprint=""`) to anything that should not print. A print window opened with `openPrintSheet` carries the live tokens with it, through `tokenRootCss()`.

### Resident app

- Every style is made with `makeStyles(() => ({ ... }))` from `src/theme.ts`, and used as `const styles = useStyles();` inside the component.
  - The factory runs again whenever the theme changes, so no screen holds a stale colour.
  - Do **not** use a module-level `StyleSheet.create`. The theme test fails if one appears.
- Read colours from `colors.*` and `status.*`, sizes from `type.*`, spacing from `spacing(n)`, corners from `radius.*`, and component shapes from `components.*`, such as `components.button.radius`. New defaults go in `theme.defaults.json`, followed by `node db/gen-theme-tokens.js`.
- No inline style objects (`style={{ }}`). A style sized from a prop is a small sheet made with `useMemo(() => StyleSheet.create(...), [size])`.
- Every change to `apps/mobile/src` is copied into `apps/MobileApp/src` as well.

### The guards

`node db/style-guard.js` runs first in `release-check.sh`. It fails when:

- either app has a `#hex` colour outside the files listed above (comments are ignored), or
- either app has any inline style (the ceiling in `db/style-baseline.json` is 0 for both apps and must stay there). `node db/style-guard.js --list` names every one.

`node db/gen-reflow.js --check` runs in the gate too.

`node db/gen-theme-tokens.js --check` also runs in the gate. `db/themetest.js` covers:

- the whole lifecycle: held change, second approver, regression report, publish, preview link, restore;
- that an old resident app without version headers still gets a theme it can read;
- that a resident cannot reach the editor.

### Visual regression

- **Before a release:** `db/shot-sweep.mjs` photographs every staff screen.
- **For a theme change:** `db/theme-regression.mjs` photographs the reference screens of both apps with and without the change, and attaches the report to the version. The approver then accepts each difference in the editor.
  - Staff screens: the shell, a register (Fees), a record (the first fee), a form (Council Identity), the theme editor itself, and the Fees register as printed.
  - Resident screens: sign in, Home, My Account, My Properties, the Service Requests list, one request, and Lodge a request.
  - It needs Playwright, which is BTC's test-time tool and is not installed at a council.
  - It needs a staff account with admin.config and no second factor, and a test resident account that has lodged at least one request (so the request screen has something to show).
  - Run it from the test environment, with the staff app, the resident app and the API all running:

    ```
    node db/theme-regression.mjs --version <id from the editor> ^
      --api http://localhost:3000 --web http://localhost:5173 --resident http://localhost:8081 ^
      --user <staff user> --password <their password> ^
      --resident-email <test resident> --resident-password <their password>
    ```

    Pictures of every screen, before and after, are saved in `shots/theme-regression`.

---

## Form controls (developers, build 55)

`apps/web/src/styles/forms55.css` holds the one look for form controls, loaded from `main.tsx` straight after `states.css`. Use these rather than drawing your own:

- **One font and one height.** Every input, select, textarea and button uses `--lg-font` (no monospace in a form field; use `font-variant-numeric: tabular-nums` where digits must line up). `.lg-input` inputs and selects are at least `--lg-control-h` (36px) high.
- **One checkbox.** `Check` in `FormRow.tsx`: 16px, `accent-color: var(--lg-brand)`, an 8px gap, the box level with the first line of its words. A plain `<label className="lg-flex">` that starts with a checkbox gets the same alignment.
- **One form row.** `FormGrid` with `FormRow label=... htmlFor=...` for settings pages. The label column is at least 180px, as wide as the longest label, and never wraps. `lg-form-num` (80px) and `lg-form-unit` (180px) are the set widths; a `FormRow` with no label puts its control (a checkbox) in the control column.
- **One read-only style.** A disabled input, select or textarea (including everything inside `<fieldset disabled>`) is drawn with `--lg-disabled-bg`, `--lg-disabled-ink` and `--lg-disabled-bd`, not faded. Give edit actions (`+ Add line`, remove a line) `data-edit-action`: they are hidden inside a disabled fieldset or a `data-readonly="true"` container.
- **People.** `PeoplePicker` stores a list of email addresses chosen by name from the staff list.
- **Full height.** In focus mode the main area and a full-width record page are the screen's own surface to the bottom of the window.

## Build 61 component classes (design brief)

These come from the design brief and styling recommendations of 30 November 2026. They are in `apps/web/src/styles/design61.css`, use only tokens, and are additive: no existing class changed meaning, and no grid's row action menu (the three dots) was touched.

- **Cards**: `.lg-card` (white, hairline border, soft shadow), `.lg-card--muted` (header fill, no shadow), `.lg-card__title` (13px muted heading), `.lg-card__head` (title row with an action at the right), `.lg-card--action` (a whole card that opens something, with hover and focus rings). Used on the Home Overview, the property summary and the customer financial tiles. Keep editable fields linear: a form is not split into cards.
- **Buttons**: `.lg-btn` has always been the primary action; `.lg-btn--primary` is the same thing by name, and `.lg-btn--secondary` the outline style (the same as `.lg-btn--ghost`). Destructive stays `.lg-btn--danger`. Every button has a visible focus ring. `.lg-actionbar` puts a form's actions at the foot, primary at the bottom right.
- **Chips**: `.lg-chip` with `--success`, `--warning`, `--danger`, `--info` or `--neutral`, from the wash tokens. A chip names its state in words, never by colour alone. `StatusChip` keeps working for configured status colours.
- **Grids**: a row under the pointer, or holding focus, takes the brand tint; a ticked row (`.lg-row--selected`, added by DataGrid) takes the brand wash and a brand edge. Only the background changes.
- **Empty states**: `.lg-empty-state` is a bold line, a muted line, then the action.
- **Rhythm**: in Comfortable a section heading after other content has 22px above it; `.lg-section-rule` is a hairline before a major group.
- **Density**: Comfortable (the default), Compact, and from build 61 **High density** (`data-density="dense"`), chosen per officer from the account menu.
- **Staff phone screens**: primary actions are at least 44px high.

### What a council theme can and cannot change (build 61)

Status colours (`--lg-danger*`, `--lg-success*`, `--lg-warning*`, `--lg-info*` and the resident app's `colors.danger`, `dangerBg`, `success`, `successBg`, `warn`, `warnBg`) are fixed to protect their meaning and contrast: the theme editor shows them as Fixed, the server refuses a theme that changes them, and the staff app does not apply them from a theme. Text, muted text and borders can still be changed, but only to values that pass WCAG 2.1 AA against every surface they sit on (the contrast pairs in `theme.schema.ts`). Only the brand family follows the council colour, through the luminance gate in `brand.ts`.
