---
name: Threadshot
description: Ink-on-white utility for turning posts and threads from X, Reddit, Hacker News, Bluesky and Mastodon into share images.
colors:
  ink: "#0f1419"
  ink-2: "#3a444d"
  line: "#d3d9df"
  control-border: "#76828d"
  canvas: "#e9edf0"
  accent: "#bf3b0f"
  accent-hover: "#a2310c"
  accent-press: "#862508"
  white: "#ffffff"
typography:
  display: { fontFamily: "Archivo Variable", fontWeight: 800, letterSpacing: "-0.02em" }
  body: { fontFamily: "IBM Plex Sans", fontWeight: 400 }
  export: { fontFamily: "Inter Variable" }
rounded:
  ui: 6px
spacing:
  base: 4px
---

<img src="design/logo/svg/threadshot-horizontal-color.svg" alt="Threadshot" height="36">

# Threadshot design system

Source of truth for UI tidy-up work. Tokens live in `src/styles/global.css`
(`@theme`). Shared component classes live in the same file under
`@layer components`; use them instead of retyping utilities. Logo rules and
masters live in [design/logo/README.md](design/logo/README.md).

![Threadshot design system specimen](design/system/board.png)

## Two systems

1. **The site UI**: ink on white, one vermilion accent, 6px radius, hairline
   or 2px ink borders, no shadows. Everything below is about this system.
2. **The exported image** (`.ap`, `src/components/thread/*`): an iOS-styled
   share card with its own light and dark palettes (`--ap-*`). Its fixed pixel
   sizes (`text-[15px]`, `text-[13px]`, `rounded-[10px]`, 390, 480 and 600px card widths) and
   colors (X like pink `#f91880`, reply bar colors) mimic the platforms on
   purpose. Out of scope for site tidy-ups.

## Color

| | Token | Hex | Use |
| --- | --- | --- | --- |
| ![ink](design/system/swatches/ink.svg) | `ink` | `#0f1419` | Body text, headings, 2px panel borders, selected tabs and segments |
| ![ink-2](design/system/swatches/ink-2.svg) | `ink-2` | `#3a444d` | Secondary text and inactive tabs (AA on white and on `canvas`) |
| ![line](design/system/swatches/line.svg) | `line` | `#d3d9df` | Hairline borders, dividers, containers, pressed fills |
| ![control-border](design/system/swatches/control-border.svg) | `control-border` | `#76828d` | Interactive control borders and unchecked switch tracks (3.9:1 on white, 3.3:1 on `canvas`) |
| ![canvas](design/system/swatches/canvas.svg) | `canvas` | `#e9edf0` | Hover fills, preview backdrop, inline code |
| ![accent](design/system/swatches/accent.svg) | `accent` | `#bf3b0f` | Primary buttons, links, focus outline, on switches |
| ![accent-hover](design/system/swatches/accent-hover.svg) | `accent-hover` | `#a2310c` | Primary button and link hover |
| ![accent-press](design/system/swatches/accent-press.svg) | `accent-press` | `#862508` | Primary button and link press |
| ![white](design/system/swatches/white.svg) | `white` | `#ffffff` | Page background, text on `ink` and `accent` |

Overlays use `bg-black/60`. No other grays, no Tailwind palette colors.
Text below `ink-2` contrast is not allowed. Errors use `accent` text. One
exception: the header wordmark's ".app" is `ink/50` at the same 800 weight
(large bold text, about 3.5:1).

## Typography

- Display (`.heading`): Archivo 800, `-0.02em`, `text-pretty`. Page h1 is
  `text-4xl sm:text-5xl leading-[1.02]`; section h2 is `text-2xl`; panel
  titles `text-xl`.
- Body: IBM Plex Sans 400/500/600 at Tailwind sizes (`text-base` default,
  `text-sm` for secondary rows and compact buttons, `text-lg` for lead
  paragraphs). No arbitrary pixel sizes in the site UI.
- Numbers in counts and versions use `tabular-nums`.
- Prose measure: `max-w-2xl` (guides), `max-w-3xl` (account pages).

## Spacing and layout

- Tailwind's 4px scale only. Page frame: `max-w-[1280px] px-4 lg:px-8`,
  matching the header. Account pages use `.account-page`; guides use `.guide`
  (and `.docs-page` for the docs sidebar layout).
- Vertical rhythm: page padding `py-10 md:py-16`, section gap `gap-10`,
  rows `p-4 sm:p-5`.

## Components

| Class | What it is |
| --- | --- |
| `.btn` + `.btn-primary` / `.btn-secondary` | 44px buttons; `.btn-sm` is 36px (44px on touch) |
| `.btn-text` | Underlined text action, 44px tall hit area |
| `.btn-icon` | 44px square icon button, needs `aria-label` |
| `.link` | Inline accent link |
| `.kbd` | Keyboard keycap in hints |
| `.field` | 44px text input with `control-border` border |
| `.panel` | Primary container, 2px ink border |
| `.menu-item` | 40px (44px on touch) row in a small dropdown such as a history link menu |
| `.box` | Secondary container, 1px line border |
| `.setting-row` | Label left, control right, divided rows |
| `.option-row` | Compact editor option row |
| `.block-control` | Shared hover/press styling for tabs and accordion headers |
| `.style-chip`, `.tag-chip`, `.platform-chip` | Selectable chips for saved styles, history tags and platform choice |
| `.nav-link`, `.menu-link` | Header links, phone menu links |
| `ui/Switch`, `ui/Segmented`, `ui/Select`, `ui/Range`, `ui/NumberField` | Form controls |

## States

- Focus: global `:focus-visible` 2px accent outline, offset 2px. Never remove
  it without a replacement.
- Hover fills `canvas`, press fills `line`; primary goes accent → hover → press.
- Disabled: `opacity-50` and `cursor-not-allowed`.
- Loading: `ui/Spinner` plus text ending in `…`.
- Motion: 150ms color transitions; accordions and tabs 240ms. All of it is
  switched off under `prefers-reduced-motion`.

## Rebuilding visuals

After changing tokens or component styles, regenerate the swatches and specimen
board in `design/system/`:

```sh
node scripts/design/board.mjs
```
