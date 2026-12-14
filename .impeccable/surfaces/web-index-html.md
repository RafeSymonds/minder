---
version: 1
slug: "web-index-html"
primary_target: "web/index.html"
related_targets: []
---

## Scope

Minder's web app, the only surface: a working screen (Operate). Rafe, alone, on a Mac browser first and a phone second. Job: see everything hosted on the mini, find what is broken, act on it.

## Direction contract

THESIS: The category standard, played straight: a calm, neutral ops dashboard where problems are the only color on the page. It refuses theming and ornament. The one product-specific move is the Addresses view, which follows each public hostname through tunnel and origin to the process that answers.

OWN-WORLD: Neutral grays in light and dark mode, white or near-black surfaces, 1px borders, 8px status dots in four steps (gray, green, amber, red), one blue for links and focus, black or white primary buttons. Platform sans throughout. Mono only for paths, commands and logs. Rows sit in bordered cards with hover backgrounds.

STORY: Rafe opens it, sees what needs attention at the top, scans the grouped rows, opens one, reads its facts and logs, restarts it, and sees the exact command Minder ran.

FIRST VIEWPORT: Left sidebar with Minder, the machine name and nav (Directory, Addresses, Ports, Sessions, Activity, Settings). Top bar with view title, search and last-updated time. Main column: filter tabs, a "Needs attention" card first, then services grouped by kind in bordered cards. Selecting a row opens a detail panel at right with actions on top.

FORM: Category standard (the standing exit from the direction round), with the Vercel dashboard as the craft bar. seed:3b2ab136600ab627

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
