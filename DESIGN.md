# Switcher design system

Switcher's look: warm, calm and quiet, in the spirit of Claude's own interface. A cream canvas (or warm charcoal in dark mode), ink text, one coral accent, flat surfaces with hairline borders, and almost no decoration. Everything here is implemented in [`styles.css`](styles.css); this page explains it. If the two ever disagree, `styles.css` wins and this page should be fixed.

## Principles

- **Quiet by default.** Colour carries meaning (active, usage, warnings), not decoration. Coral is the only accent.
- **Flat.** Surfaces are separated by tone and 1px hairlines, not shadows or gradients.
- **Readable first.** Text and controls meet WCAG AA contrast in both themes, even where that means deviating from the reference palette.
- **The same on every system.** Fonts are bundled and the scrollbar is styled, so Windows, macOS and Linux look identical.
- **Follow the OS theme.** Light and dark switch with the system setting; there's no in-app toggle.

## Logo

**Orbit**: two discs on one orbit, caught mid-swap. A warm-white `#fefdf9` disc and a sun disc (a diagonal blend from yellow `#ffd13b` to red `#ff3b5b`) sit opposite each other on an ink `#141414` tile. Each one trails a soft motion smear in the other's colour (the white disc's smear is `#ff7f4a`), so the pair reads as two accounts trading places. One colourway only: the same ink tile everywhere, in light and dark mode. The masters are in [`docs/logo/`](docs/logo/).

| File | Use |
|---|---|
| `logo.png` | The full logo on its rounded tile, 1024 px. For 48 px and up: Dock, Start menu, app menus, installer, README |
| `logo-small.png` | The small version: bigger discs, short faint trails. For 32 px and below, where the full trails blur into a smudge: tray, taskbar, title bars |
| `logo-square.png` | The full artwork, square with no rounding, for places that apply their own mask |

- **Platforms**: `build/icon.ico` (Windows: small version at 16–32 px, full from 48), `build/icon.icns` and `build/icon.png` (macOS, on Apple's icon grid: the tile is 824 of 1024), `build/icons/` (Linux, 16–512, small version at 16 and 32), `assets/icon.png` (Linux window and notification icon), `assets/logo.svg` (sidebar header; wraps a 144 px PNG of the full logo), `assets/tray*.png` (Windows and Linux tray, small version), `assets/trayTemplate*.png` (macOS menu bar: the two discs and short trails in black, which macOS recolours).
- The smears are soft blurs, so the logo is a raster image, not vector paths. Export from the 1024 px master; don't redraw it at small sizes.
- **Don't** recolour it, swap the discs, add a second colourway, outline, stretch or rotate it, or put it on a light tile; below 48 px always use the small version.

## Colour

All colours are CSS custom properties on `:root`, redefined for dark mode under `@media (prefers-color-scheme: dark)`. Use the token, never a hex value.

| Token | Light | Dark | Used for |
|---|---|---|---|
| `--canvas` | `#faf9f5` | `#181715` | Page and sidebar background, input fill |
| `--soft` | `#f5f0e8` | `#181715` | Accounts area background |
| `--card` | `#faf9f5` | `#1f1e1b` | Account cards, menus, the settings dialog |
| `--secondary` | `#faf9f5` | `#252320` | Secondary buttons (**Use**, **Reconnect**) |
| `--pill` | `#efe9de` | `#252320` | The **Active** badge |
| `--ink` | `#141413` | `#faf9f5` | Primary text |
| `--muted` | `#6c6a64` | `#a09d96` | Secondary text, labels, percentages |
| `--hairline` | `#e6dfd8` | `#252320` | Card and sidebar borders |
| `--track` | `#e6dfd8` | `#3d3d3a` | Empty part of usage bars |
| `--field-line` | `#8e8b82` | `#6c6a64` | Input borders (3:1 against the background) |
| `--primary` | `#a9583e` | `#a9583e` | Primary button fill, checkbox |
| `--primary-press` | `#8f4a34` | `#8f4a34` | Primary button while pressed |
| `--focus` | `#cc785c` | `#cc785c` | Focus ring, filled part of usage bars, dragged scrollbar |
| `--success` | `#5db872` | `#5db872` | Dot in the **Active** badge |
| `--error` | `#c64545` | `#e57373` | Errors, usage bars at 80% and above |
| `--scroll` / `--scroll-hover` | ink at 18% / 32% | cream at 20% / 34% | Scrollbar thumb |
| `--label-coral` … `--label-stone` | coral `#cc785c`, amber `#e8a55a`, green `#5db872`, teal `#5db8a6`, stone `#8e8b82` | same | Account colour labels, shown only as 10px dots |

Two deliberate deviations from the reference palette, both for accessibility:

- **Primary button** uses `#a9583e`, not coral `#cc785c`: white text on coral is 3.3:1, below WCAG AA; on `#a9583e` it's 5:1.
- **Input borders** use `--field-line`: the hairline is only 1.2:1 against the background, too faint to see the field.

## Typography

Fonts are bundled from `@fontsource` (SIL Open Font License), so nothing loads from the network.

| Role | Font | Size / weight / line height | Notes |
|---|---|---|---|
| App title | Cormorant Garamond | 40px / 500 / 1.1 | Tracking −0.02em. The only serif in the app |
| Body | Inter | 16px / 400 / 1.55 | |
| Account name, checkbox label | Inter | 16px / 500 / 1.4 | |
| Buttons | Inter | 14px / 500 / 1 | |
| Secondary text, messages | Inter | 14px / 400 / 1.55 | `--muted` unless it's an error |
| Usage labels and reset times | Inter | 14px / 13px | |
| Plan name, badge, footer | Inter | 13px | Plan is capitalized |
| Section labels | Inter | 12px / 500, uppercase | Tracking 1.5px, `--muted` |

`--serif` and `--sans` fall back to system fonts if the bundled ones ever fail.

## Spacing and shape

- **Spacing** follows a 4px rhythm: 8, 12, 16, 24 and 32px. Cards have 14–16px padding; columns 24–32px.
- **Radius**: 8px for buttons and inputs, 12px for cards and panels, fully round (`9999px`) for badges, usage bars and the scrollbar.
- **Borders**: 1px. Shadows only appear as the input focus glow and under things that float: the card menu (`0 8px 24px` ink at 14%) and the settings dialog (`0 16px 48px` ink at 24%).

## Layout

- **Sidebar** (340px, left): title, active account and **Add Account**; **Settings** and the version and update area are pinned to the bottom.
- **Accounts** (the rest): one card per account, 12px apart.
- Each column scrolls on its own. Under 760px wide, it becomes one column.

## Components

| Component | Spec |
|---|---|
| **Primary button** | `--primary` fill, white text, 40px tall, 20px side padding. Used once per screen: **Add Account**, or **Update &lt;version&gt;** |
| **Secondary button** | `--secondary` fill, hairline border, ink text (**Use**, **Reconnect**) |
| **Link button** | No fill or border, `--muted` text (**⋯**, **Turn off**) |
| **Input** | 40px tall, `--canvas` fill, `--field-line` border; on focus a coral border plus a 3px coral glow at 15% |
| **Account card** | `--card` fill, hairline border, 12px radius: name and plan, email and organisation, then usage |
| **Usage meter** | Three columns: label with reset time, a 6px bar, "N% used". The bar is coral, `--error` at 80% or more |
| **Active badge** | `--pill` fill, round, 13px text, a 6px green dot before "Active" |
| **Most left chip** | Like the Active badge, but transparent with a 1px coral outline and a coral dot. Marks the account with the most usage left |
| **Status tag** | One per account, next to the name, from `tags.js`, by priority: **Expired**, **Sign-in expires in 2d** (amber outline), **Weekly used up · 1d** and **Session used up · 2h 5m** (red outline; the window that's full, with its reset), **Weekly almost out** and **Session almost out** (80%+, amber outline), **Most left** (coral outline), then plain pills: **Resets in 20m**, **Fresh**, **Session running**, **Pinned** (tray and quick switcher only). The active account keeps its **Active** badge and only gets the red and amber ones |
| **Side panel (What's new)** | A 420px panel that slides over the right of the main window (`.panel`, with a 25% ink scrim you can click to close; Esc closes it too): title and a muted line, a close button, then a scrolling list of notes. A note: a 15px title (a small coral dot when it's new since the user last looked), the date in `--muted`, then lines each with a tag (**New** on `--primary`, **Improved** and **Fixed** on `--pill`) and one short sentence. Opened from the sidebar's **What's new** link, which shows the same dot while something is unseen |
| **Colour dot** | 10px circle before the account name, filled with a `--label-*` token; absent when no label is set |
| **Folder chip** | Under an account's email: "Used in" in `--muted`, then one `--pill` chip per folder (folder name, full path on hover). Read-only: folders are edited in Settings → Folder accounts |
| **Setup guide panel** | A 480px side panel that slides over the right of a settings pane (Settings → Folder accounts; opens by itself the first time, and the line-icon help button at the top right of the pane title reopens it). Header with title, "Step 2 of 4" and a close button; then one step at a time (22px `--primary` circle, 15px title, 14px `--muted` line with `kbd` keys), each with a real VS Code screenshot (`assets/guide/stepN.webp`: a short before/after loop, with the place to look outlined in `--focus`; `stepN.png` is the still for reduced motion). A footer holds the progress dots (6px, current in `--primary`), **Back** (hidden on the first step) and a primary **Next** (**Done** on the last); ← and → also move between steps, and the pane behind is dimmed. Esc closes the panel before the dialog. To retake them, use a throwaway VS Code profile and empty folder so no personal data is in the shot. A Mac uses `assets/guide/mac/stepN.*` (same names) when present and falls back to the Windows ones, with a note saying so |
| **Folder row** | In Settings → Folder accounts: the folder path (ellipsis, full path on hover), an account select and a × link button; below the list, an add row: path field, Choose…, account select and a primary Add |
| **Card menu** | Opened by the **⋯** link button: `--card` fill, hairline border, 12px radius, the menu shadow. Items are 34px rows with `--pill` on hover; **Remove** is `--error` |
| **Settings dialog** | Modal, up to 860×560, 16px radius, `--card` fill, backdrop ink at 45%. Header: "Settings" (17px / 500) and a close button. Left: a 220px section list on `--soft`, 38px items, the current one on `--pill`. Right: the section title (16px / 500), then rows of label (15px; optional 13px `--muted` line under it) on the left and the control on the right, hairlines between rows. Opens from the sidebar or Ctrl/Cmd+,; Esc or a backdrop click closes it. Under 640px the section list becomes a row on top |
| **Switch** | A checkbox with `role="switch"`: 38×22 round track, `--field-line` when off, `--primary` when on, 16px white knob |
| **Icons** | 18px line icons, 1.75 stroke, `currentColor`, round caps. Only in navigation: the Settings button and the dialog's section list |
| **Tray popup** | 340 px frameless window: on Windows in the corner by the clock, 12 px above the taskbar (like Windows' own flyouts); on macOS under the menu-bar icon. `--card` fill, hairline border. Rows: a 38 px session ring (`--track` track, coral arc, `--error` from 80%, the % used in 11 px / 600 in the middle), the name with an Active or Most left badge, and a 4 px weekly bar. Below: Quick switcher, Open Switcher, Start at login, Quit |
| **Quick switcher** | Frameless 560×440 window: a 48px search field, rows with dot, name, email and "Session N% · Week N%", the selected row on `--pill`, and a 12px keyboard hint footer |
| **Status line** | 14px text under the form; `--error` for errors |
| **Scrollbar** | 12px slim thumb, round, no arrows; darker on hover, coral while dragging |
| **Focus** | 2px coral outline, 2px offset, on every focusable element |

## Writing

- Short, plain and specific: say what happened and what to do next ("Login expired. Reconnect to sign in again.").
- Labels name the thing: **Current session**, **This week**, **Starting message**.
- Times are shown the way Claude shows them: "Resets in 2 hr 13 min", "Resets Saturday 9:30 AM".

## Do and don't

- **Do** use the tokens, check light and dark mode, and keep one primary button per screen.
- **Don't** add new colours, shadows, gradients or fonts, use icons outside navigation, or use coral as a background for large areas.
- **Don't** imitate Anthropic's logos or marks. Switcher is unofficial.
