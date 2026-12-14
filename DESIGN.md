---
name: Minder
description: A calm, neutral ops dashboard for one Mac mini, where problems are the only color on the page.
colors:
  primary: "#171717"
  on-primary: "#ffffff"
  accent: "#0a66d6"
  accent-soft: "rgba(10, 102, 214, 0.16)"
  selected: "#f0f6ff"
  ok: "#17a34a"
  warn: "#f5a524"
  warn-text: "#995900"
  warn-bg: "#fff6e6"
  danger: "#e5484d"
  danger-text: "#c42b2f"
  danger-bg: "#fdeded"
  danger-border: "#f4b7b9"
  dot-off: "#b8b8b8"
  on-warn: "#1a1100"
  white: "#ffffff"
  bg: "#fafafa"
  surface: "#ffffff"
  surface-2: "#f5f5f5"
  surface-3: "#ebebeb"
  border: "#e6e6e6"
  border-strong: "#d1d1d1"
  text: "#171717"
  text-2: "#525252"
  text-3: "#6b6b6b"
  primary-dark: "#ededed"
  on-primary-dark: "#0a0a0a"
  accent-dark: "#52a8ff"
  accent-soft-dark: "rgba(82, 168, 255, 0.2)"
  selected-dark: "#13202f"
  ok-dark: "#22c55e"
  warn-dark: "#f5a524"
  warn-text-dark: "#fbbf24"
  warn-bg-dark: "rgba(245, 165, 36, 0.12)"
  danger-dark: "#e5484d"
  danger-text-dark: "#ff7a7e"
  danger-bg-dark: "rgba(229, 72, 77, 0.14)"
  danger-border-dark: "rgba(229, 72, 77, 0.4)"
  dot-off-dark: "#575757"
  bg-dark: "#0a0a0a"
  surface-dark: "#111111"
  surface-2-dark: "#1a1a1a"
  surface-3-dark: "#242424"
  border-dark: "#262626"
  border-strong-dark: "#3a3a3a"
  text-dark: "#ededed"
  text-2-dark: "#a3a3a3"
  text-3-dark: "#8f8f8f"
typography:
  headline:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Helvetica Neue', Helvetica, Arial, sans-serif"
    fontSize: "1rem"
    fontWeight: 600
    lineHeight: 1.35
  title:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Helvetica Neue', Helvetica, Arial, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 600
    lineHeight: 1.45
  body:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Helvetica Neue', Helvetica, Arial, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.45
  body-medium:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Helvetica Neue', Helvetica, Arial, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 500
    lineHeight: 1.45
  body-sm:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Helvetica Neue', Helvetica, Arial, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 400
    lineHeight: 1.45
  control:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Helvetica Neue', Helvetica, Arial, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 500
  label:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Helvetica Neue', Helvetica, Arial, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 500
  caption:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Helvetica Neue', Helvetica, Arial, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 400
  mono:
    fontFamily: "ui-monospace, 'SF Mono', SFMono-Regular, Menlo, monospace"
    fontSize: "0.78rem"
    fontWeight: 400
    lineHeight: 1.55
rounded:
  small: "4px"
  control: "6px"
  card: "10px"
  full: "999px"
spacing:
  tight: "4px"
  inline: "8px"
  cluster: "12px"
  column: "14px"
  inset: "18px"
  section: "24px"
  group: "28px"
components:
  button:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    typography: "{typography.control}"
    rounded: "{rounded.control}"
    padding: "0 10px"
    height: "30px"
  button-hover:
    backgroundColor: "{colors.surface-2}"
  button-active:
    backgroundColor: "{colors.surface-3}"
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    typography: "{typography.control}"
    rounded: "{rounded.control}"
    padding: "0 10px"
    height: "30px"
  button-danger-hover:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.danger-text}"
  button-confirm:
    backgroundColor: "{colors.danger-text}"
    textColor: "{colors.white}"
    typography: "{typography.control}"
    rounded: "{rounded.control}"
    padding: "0 10px"
    height: "30px"
  icon-button:
    textColor: "{colors.text-2}"
    rounded: "{rounded.control}"
    size: "32px"
  icon-button-hover:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.text}"
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    typography: "{typography.body}"
    rounded: "{rounded.control}"
    padding: "6px 10px"
    height: "34px"
  search:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text-3}"
    rounded: "{rounded.control}"
    padding: "0 8px 0 10px"
    height: "32px"
  nav-item:
    textColor: "{colors.text-2}"
    typography: "{typography.body-medium}"
    rounded: "{rounded.control}"
    padding: "7px 10px"
  nav-item-hover:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.text}"
  nav-item-current:
    backgroundColor: "{colors.surface-3}"
    textColor: "{colors.text}"
  count-alert:
    backgroundColor: "{colors.danger-text}"
    textColor: "{colors.white}"
    rounded: "{rounded.full}"
    padding: "0 6px"
    height: "18px"
  count-alert-warn:
    backgroundColor: "{colors.warn}"
    textColor: "{colors.on-warn}"
  tab:
    textColor: "{colors.text-3}"
    typography: "{typography.control}"
    padding: "8px 10px 10px"
  tab-selected:
    textColor: "{colors.text}"
  board:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.card}"
  board-head:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.text-3}"
    typography: "{typography.label}"
    padding: "8px 12px 8px 16px"
  row:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    typography: "{typography.body}"
    padding: "7px 12px 7px 16px"
    height: "52px"
  row-hover:
    backgroundColor: "{colors.surface-2}"
  row-selected:
    backgroundColor: "{colors.selected}"
  status-dot:
    backgroundColor: "{colors.dot-off}"
    rounded: "{rounded.full}"
    size: "8px"
  status-dot-running:
    backgroundColor: "{colors.ok}"
  status-dot-warn:
    backgroundColor: "{colors.warn}"
  status-dot-fault:
    backgroundColor: "{colors.danger}"
  pill:
    backgroundColor: "{colors.surface-3}"
    textColor: "{colors.text-2}"
    typography: "{typography.label}"
    rounded: "{rounded.full}"
    padding: "1px 8px"
  pill-warn:
    backgroundColor: "{colors.warn-bg}"
    textColor: "{colors.warn-text}"
  card:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.card}"
    padding: "18px 20px"
  codeblock:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.text}"
    typography: "{typography.mono}"
    rounded: "{rounded.control}"
    padding: "4px 4px 4px 10px"
  log:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.text}"
    rounded: "{rounded.control}"
    padding: "12px"
  banner-error:
    backgroundColor: "{colors.danger-bg}"
    textColor: "{colors.danger-text}"
    rounded: "{rounded.card}"
    padding: "12px 14px"
  toast:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    typography: "{typography.body-sm}"
    rounded: "{rounded.card}"
    padding: "12px 14px"
  switch:
    backgroundColor: "{colors.border-strong}"
    rounded: "{rounded.full}"
    width: "34px"
    height: "20px"
  switch-on:
    backgroundColor: "{colors.primary}"
---

# Design System: Minder

## Overview

**Creative North Star: "The Quiet Dashboard"**

Minder is a conventional ops dashboard for one Mac mini, held to the polish of the Vercel dashboard. Neutral gray surfaces, 1px borders, standard rows and tables, and light and dark modes that follow the operating system. When the machine is healthy the page is calm and nearly colorless. Color appears only where something needs attention, so a crash loop or a dead route is the first thing the eye finds among forty healthy rows.

Density is that of a working tool: 14px body text, 52px rows, a 236px sidebar, and a detail panel that opens at the right and carries the actions for the selected row. Hierarchy comes from weight and three text grays, not from size or ornament. One blue marks links, focus and the selected row. The primary button is ink: black in light mode, white in dark. State changes ease over 150ms on cubic-bezier(0.22, 1, 0.36, 1), and reduced motion collapses every transition and animation to 1ms.

The system has no theme. It carries no texture, signature palette, decorative type or illustrated states, because the product commits to a conventional neutral dashboard and a themed look needs the owner's approval before it returns.

**Key Characteristics:**
- Neutral grays in light and dark, switched by `prefers-color-scheme`.
- Status lives in 8px dots in four steps: gray, green, amber, red.
- Amber and red text, pills and counts appear only for problems.
- Rows sit in bordered cards with a gray column header, a hover tint and hover-revealed icon actions.
- Platform sans for everything. Monospace only for paths, commands, logs and key hints.
- Flat surfaces. The one shadow is for things that float above the page.

## Colors

A gray ramp per mode, one blue, ink for the primary action, and status hues held back for problems. Every token except `white` and `on-warn` is a CSS custom property on `:root` named after its key (`bg` is `--bg`). A `-dark` key is the value that property takes under `prefers-color-scheme: dark`. Use the property, never the hex, so both modes follow the system.

### Primary
- **Ink** (primary, primary-dark): fill of the primary button and the switch's on track. Near-black in light mode and near-white in dark, so the main action is the strongest contrast on the page without adding a hue.
- **On Ink** (on-primary, on-primary-dark): label on the primary button and the switch knob when on.

### Secondary
- **Link Blue** (accent, accent-dark): links, link buttons, the 2px focus outline, the focused input border and the text caret.
- **Focus Halo** (accent-soft, accent-soft-dark): the 3px ring around a focused input or search field, and text selection.
- **Selected Row** (selected, selected-dark): background of the row whose detail panel is open.

### Status
- **Running Green** (ok, ok-dark): fill of a running service's dot. Nothing else on the page is green.
- **Attention Amber** (warn, warn-dark): dot fill for degraded and starting services, and the sidebar count fill when the attention list holds warnings but nothing broken. Same value in both modes.
- **Amber Text** (warn-text, warn-text-dark): status text of degraded rows and panels, the stale last-updated time and refresh icon, and port numbers reachable beyond the machine and tailnet.
- **Amber Wash** (warn-bg, warn-bg-dark): background of the warning pill.
- **Amber Ink** (on-warn): label on the amber count fill. Literal in the stylesheet, same in both modes.
- **Fault Red** (danger, danger-dark): dot fill for failed and crash-looping services. Same value in both modes.
- **Red Text** (danger-text, danger-text-dark): status text of failed rows and panels, broken route hops, form errors, the danger button's hover label and the error banner text. In light mode it is also the solid fill of the confirm button and the sidebar alert count.
- **Red Wash** (danger-bg, danger-bg-dark) and **Red Edge** (danger-border, danger-border-dark): the error banner's fill and border. The edge also outlines the danger button on hover.
- **White** (white): label on a solid red fill, and the switch knob when off. Literal, same in both modes.
- **Off Gray** (dot-off, dot-off-dark): dot fill for stopped, idle, exited and unchecked states.

### Neutral
- **Page** (bg, bg-dark): the canvas behind the work column, and the sidebar.
- **Surface** (surface, surface-dark): cards, rows, the top bar, the detail panel, inputs and default buttons.
- **Hover Gray** (surface-2, surface-2-dark): row and nav hover, column and table headers, code blocks, command rows and logs.
- **Pressed Gray** (surface-3, surface-3-dark): the current nav item, a pressed button, the neutral pill and skeleton bars.
- **Hairline** (border, border-dark): every 1px divider and container border.
- **Control Edge** (border-strong, border-strong-dark): button and input borders, the switch's off track, the empty state's dashed border, the scrollbar thumb.
- **Ink Text** (text, text-dark): primary text, row names, headings.
- **Secondary Text** (text-2, text-2-dark): row status, nav items at rest, card descriptions, icon buttons at rest.
- **Muted Text** (text-3, text-3-dark): column headers, secondary lines, timestamps, counts, placeholders and section labels.

### Named Rules
**The Problems-Only Color Rule.** Amber and red appear as text, pill, count or banner only when something needs attention. A healthy service gets a green 8px dot and gray text, never green text, a green pill or a green tint.

**The One Blue Rule.** Blue marks links, focus, text selection and the selected row. It never fills a button, labels a status or decorates a heading.

**The Ink Primary Rule.** The primary action is ink on surface. Only the first non-destructive action in a group is primary, and a destructive action never is.

## Typography

**Body Font:** System sans (-apple-system and SF Pro Text, with Helvetica Neue, Helvetica, Arial)
**Label/Mono Font:** System mono (ui-monospace and SF Mono, with Menlo)

**Character:** The platform's own interface face at small sizes, read the way a native Mac utility reads. There is no display tier. The largest text on the page is 16px.

### Hierarchy
- **Headline** (600, 1rem, 1.35): view title in the top bar, product name in the sidebar (tightened to -0.01em), detail panel title and card titles. On phones the view title drops to 0.875rem.
- **Title** (600, 0.875rem, 1.45): group headings above each card of rows.
- **Body** (400, 0.875rem, 1.45): default text. Card descriptions cap at 68ch.
- **Body Medium** (500, 0.875rem, 1.45): row names, sidebar nav items, activity entry titles.
- **Body Small** (400, 0.8125rem): row status, facts lists, tables, route hops, notes and the last-updated time.
- **Control** (500, 0.8125rem): buttons, tabs and form labels.
- **Label** (500, 0.75rem): column and table headers, detail panel section labels, command labels and pills. Sentence case with no added tracking.
- **Caption** (400, 0.75rem): secondary lines under row names, field hints, the machine name and the sidebar footer.
- **Mono** (400, 0.78rem, 1.55): paths, commands, code blocks and mono facts. Logs and the log source line use 0.75rem. Inline code is 0.92em of its surrounding text.

### Named Rules
**The Four Sizes Rule.** Sans text is 12, 13, 14 or 16px (0.75, 0.8125, 0.875 or 1rem). Hierarchy comes from weight (400, 500, 600) and the three text grays, never from a new size.

**The Mono For Machines Rule.** Monospace is for what a user could paste into a terminal: paths, commands, logs and key hints. Code breaks only after a slash or at a space, never inside a name.

**The Tabular Numbers Rule.** Counts, ports, durations, timestamps and table cells use tabular numerals so columns line up.

## Layout

The desktop shell is a three-column grid: a full-height 236px sidebar, a fluid work column, and a detail panel (460px, narrowing to 400px under a 1180px viewport) that exists only while a row is selected. A 56px top bar spans the work column and the panel. The work column scrolls on its own and centers content at a 1120px maximum, padded 24px top, 28px sides and 64px bottom.

Rows share a column grid with their header: 18px dot, name (1.6fr), status (1fr), ports (96px) and actions (72px), with 14px column gaps, a 52px minimum height and 7px 12px 7px 16px padding. While the detail panel is open, rows drop the action column because the panel carries the actions. The work column is a size container. Below 760px of its own width it drops row actions, hides the route header and lays route hops in two columns.

On phones (viewport under 780px) the sidebar becomes a drawer, 280px wide or 84% of the viewport, opened from a menu button in the top bar. The detail panel covers the screen and trades its close button for a back button. Rows become two lines: dot, name and ports on the first, status on the second. Facts lists stack, tabs scroll sideways and toasts span the width. Safe-area insets pad the top bar, drawer, panel and toasts.

Spacing follows a 2px-step rhythm without a named scale. The recurring steps: 4px between paired icon buttons and between tabs, 8px as the default inline gap, 12px between a dot or icon block and its text, 14px between row columns, stacked cards and form fields, 18px for panel and card padding, 24px above panel sections, and 28px between groups.

## Elevation & Depth

Flat. Surfaces separate by gray steps (page, surface, hover gray, pressed gray) and 1px hairlines. Cards, rows, the top bar and the detail panel carry no shadow. A shadow appears only on what floats above the page: toasts and the phone drawer. Focus shows as an outline or a halo, never as lift.

### Shadow Vocabulary
- **Pop** (`box-shadow: 0 8px 24px rgba(0, 0, 0, 0.1), 0 2px 6px rgba(0, 0, 0, 0.06)`, dark `0 8px 24px rgba(0, 0, 0, 0.5), 0 2px 6px rgba(0, 0, 0, 0.4)`): toasts and the open phone drawer.
- **Focus Halo** (`box-shadow: 0 0 0 3px` in the focus halo color): a focused input or search field, together with a blue border.
- **Knob** (`box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25)`): the switch knob only.

Every other focusable element shows a 2px blue outline offset 2px on keyboard focus.

### Named Rules
**The Flat Surface Rule.** A shadow means the element floats above the page. Everything inside the page stays flat.

## Shapes

Two radii carry the form language. Controls use gently rounded 6px corners: buttons, icon buttons, inputs, the search field, nav items, code blocks, command rows, logs and peer tiles. Containers use 10px: cards of rows, tables, banners, toasts, empty states and the all-clear line. Pills, counts, the switch track and status dots are fully round. A 4px corner is kept for the key hint in the search field and skeleton bars. The selected tab is marked by a 2px underline with rounded ends, inset 8px from each side.

Borders are 1px solid hairlines. The one dashed border belongs to empty states, in the control edge gray.

Icons are line drawings on a 24-unit grid, drawn at 16px (15px inside buttons, 14px for arrows and disclosure chevrons) with a 1.6 stroke, round caps and joins, no fill, and `currentColor`. They come from one inline SVG sprite.

### Named Rules
**The Two Radii Rule.** 6px for anything clicked or typed into, 10px for anything that holds rows or messages. Only pill and dot shapes are fully round.

## Components

### Buttons
Compact and restrained.
- **Shape:** gently rounded (6px), 30px tall (34px when aligned with an input in a form row), 10px side padding, Control type, optional 15px icon 6px from the label.
- **Default:** surface fill, control edge border, ink text. Hover tints to hover gray, press to pressed gray.
- **Primary:** ink fill and border with an on-ink label. Hover drops to 88% opacity.
- **Danger (stop, disable, remove):** identical to the default button at rest. Hover turns the label red and the border to the red edge. The first click arms a four-second confirm: the button fills solid deep red (light-mode red text value) with a white "Confirm stop" label, and a second click runs the action.
- **Busy / Disabled:** 55% opacity, default cursor.
- **Focus:** 2px blue outline, 2px offset.

### Icon Buttons and Row Actions
- **Shape:** 32px square, no fill, secondary text icon, 6px corners. Hover fills hover gray and darkens the icon to ink. Smaller sizes: 28px in command rows and 26px for copy buttons in code blocks.
- **Row actions:** a two-slot grid at the end of a row, hidden (opacity 0) until the row is hovered, focused or selected. On touch screens they are always visible. Each carries its action name in `aria-label` and `title`. Arming a destructive row action swaps the icon for a full "Confirm ..." button.
- **Busy:** 50% opacity.
- **Refresh:** the top bar's refresh icon spins (900ms, linear) while fetching and turns amber when the data is stale.

### Status Dots
The system's signature status mark.
- **Shape:** 8px circle.
- **Steps:** off gray (stopped, idle, unchecked), green (running), amber (degraded, starting), red (failed).
- **Motion:** crash loops and starting services pulse to 35% opacity over 1.6s. A dot that changes color scales from 2x back to 1x once over 900ms so the change is noticed.
- **Meaning:** a dot either carries a spoken label or sits beside text that names the state, so color is never the only signal.

### Rows in Cards
The main way Minder lists anything.
- **Container:** surface fill, hairline border, 10px corners, contents clipped. A hover gray header strip names the columns in Label type and muted text.
- **Row:** 52px minimum, hairline divider between rows, pointer cursor. The name is Body Medium over a Caption line in muted text, both truncated with an ellipsis. Status is Body Small in secondary text with the elapsed time muted. Ports sit right-aligned in tabular numerals, with an em dash when there are none.
- **States:** hover tints hover gray, selection tints the selected row color. Degraded rows set status text amber and failed rows red. Disabled and retired rows mute name and status.
- **Needs attention:** this card drops the ports column, wraps status text and keeps its actions visible. When nothing needs attention, a single 10px-cornered line with a green dot and "Nothing needs attention." replaces it.
- **Loading:** skeleton rows with 10px-tall pressed gray bars in the same card and grid as real rows.

### Cards / Containers
- **Corner Style:** 10px.
- **Background:** surface.
- **Shadow Strategy:** none (see Elevation & Depth).
- **Border:** 1px hairline.
- **Internal Padding:** 18px top and bottom, 20px sides. Stacked cards sit 14px apart. Card titles use Headline, descriptions Body in secondary text.

### Inputs / Fields
- **Style:** surface fill, control edge border, 6px corners, 34px minimum height, 6px 10px padding, 520px maximum width (120px for short numeric fields). The label sits 5px above in Control type, the hint below in Caption muted text.
- **Hover:** the border darkens to the muted text gray.
- **Focus:** the border turns blue inside the 3px focus halo, with no outline.
- **Error:** a form-level message in red text, beside the save button when the form has one.
- **Search:** the same treatment at 32px tall and up to 380px wide, with a 16px search icon and a mono "/" key hint in a 4px-cornered outline.

### Switch
- **Track:** 34 by 20px, fully round. Off is control edge gray, on is ink.
- **Knob:** 16px circle with the knob shadow. White when off, on-ink when on, sliding 14px over 180ms.

### Navigation
- **Sidebar:** page background with a hairline right edge. A 56px plate at the top holds "Minder" in Headline and the machine name in Caption muted text. Items are Body Medium in secondary text with a 16px icon, 7px 10px padding, 6px corners and 2px apart. Hover is hover gray with ink text. The current page is pressed gray with ink text. Counts sit at the right in muted tabular numerals.
- **Alert count:** on Directory the attention count becomes an 18px fully round badge, solid red with white text when something is broken and amber with amber ink text when there are only warnings.
- **Footer:** tailnet name and machine facts in Caption muted text under a hairline.
- **Top bar:** surface with a hairline bottom, 56px tall. View title, search, then the last-updated time and refresh button at the right.
- **Tabs:** Control type in muted text with a muted count, over a hairline. Hover and selected turn ink, and the selected tab gains the 2px ink underline.
- **Mobile:** the sidebar slides in as a drawer over 220ms. Tabs scroll sideways without a scrollbar.

### Pills
- **Style:** fully round, 1px 8px padding, Label type. Neutral by default: pressed gray fill with secondary text.
- **Warning:** the only colored pill, amber wash with amber text, marking a port reachable from the local network or every network that is not an expected macOS service.

### Detail Panel
- **Frame:** surface with a hairline left edge, scrolling on its own.
- **Head:** sticky. Dot, title in Headline, kind line in Body Small muted text, a status line that turns amber or red for degraded or failed services, a close icon button, and the action buttons in a wrapping row 14px below. Sticky tabs sit under the head.
- **Facts:** a two-column definition list with 116px muted terms and Body Small values that wrap anywhere. Sections sit 24px apart under a Label in muted text.

### Code Blocks and Commands
- **Code block:** hover gray fill, hairline border, 6px corners, Mono at a 1.6 line height, and a 26px copy button at the right. Text wraps only after a slash or at a space, and the segments between those points never break.
- **Command row:** the record of what Minder ran. Same fill and border, a Label above the command, and a 28px copy button.
- **Log:** hover gray block, 0.75rem mono at 1.55, wrapping anywhere, scrolling within 60% of the viewport height.

### Feedback
- **Error banner:** red wash, red edge, red text and 10px corners. The load-failure banner leads with a red dot and ends with a default "Try again" button at the right.
- **Toast:** bottom right, surface, hairline, 10px corners and the pop shadow. Body Small text beside a green or red dot, with error detail in small muted mono below. It rises 8px and fades in over 200ms.
- **Empty state:** 22px padding, dashed control edge border, 10px corners, centered muted text.

## Do's and Don'ts

### Do:
- **Do** use the CSS custom properties (`var(--surface)`, `var(--text-3)`) for every color so light and dark modes follow the system.
- **Do** show health as an 8px dot plus a status phrase, and keep amber and red text, the warning pill and the alert count for problems.
- **Do** list things in a 10px-cornered card with a hover gray column header, hairline dividers, a hover gray hover and the selected row tint.
- **Do** keep row actions as 32px icon buttons revealed on hover, focus or selection, with the action name in `aria-label` and `title`.
- **Do** make stop, disable and remove take a second click within four seconds, shown as a solid red "Confirm ..." button.
- **Do** set paths, commands and logs in mono and break them only after a slash or at a space.
- **Do** use tabular numerals for counts, ports, durations and times.
- **Do** ease state changes over 150ms on cubic-bezier(0.22, 1, 0.36, 1) and honor reduced motion.

### Don't:
- **Don't** introduce a themed world, texture, signature palette or decorative type without asking. The product commits to a conventional neutral dashboard, and a themed bronze "lobby directory" look was rejected.
- **Don't** color healthy states: no green text, green pills or green tints.
- **Don't** use the accent blue for buttons, badges or status.
- **Don't** make a destructive button red at rest or make it the primary button.
- **Don't** put shadows on cards, rows, the top bar or the detail panel.
- **Don't** add uppercase tracked labels or eyebrow text above headings. Labels are 12px sentence case in muted gray.
- **Don't** add sans text sizes beyond 12, 13, 14 and 16px.
- **Don't** let code wrap inside a name or at arbitrary characters.
