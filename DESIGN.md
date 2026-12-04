---
name: SurStor Homepage
description: A green editorial usage ledger on pale paper.
colors:
  paper: "#f4f5ee"
  ink: "#153e32"
  muted: "#50675b"
  line: "#cbd4c6"
  forest: "#20543e"
  forest-hover: "#123d2b"
  acid: "#d8ee9c"
  acid-hover: "#e7f6c3"
  white: "#ffffff"
  heading-sage: "#60775b"
  preview: "#e8eddf"
  preview-line: "#c0ccb7"
  preview-divider: "#c3cfba"
  control-line: "#b6c5aa"
  control-bed: "#dce4d3"
  control-ink: "#3e543b"
  control-hover: "#cbd8c0"
  row-line: "#cbd4c1"
  fern: "#316449"
  sage: "#537b4e"
  olive: "#64743b"
  output: "#b8cf95"
  output-line: "#7d9561"
  connection-bed: "#e5eadc"
  connection-line: "#b9c7b0"
  connection-ink: "#405c4b"
  status: "#29533c"
  closing-forest: "#183e2e"
  closing-paper: "#f1f4e9"
  closing-sage: "#bed39e"
  focus: "#497642"
typography:
  display:
    fontFamily: "Bricolage Grotesque, sans-serif"
    fontSize: "clamp(52px, 5.8vw, 80px)"
    fontWeight: 600
    lineHeight: 1.03
    letterSpacing: "-0.04em"
  headline:
    fontFamily: "Bricolage Grotesque, sans-serif"
    fontSize: "clamp(32px, 3.5vw, 46px)"
    fontWeight: 500
    lineHeight: 1.12
    letterSpacing: "-0.03em"
  title:
    fontFamily: "Bricolage Grotesque, sans-serif"
    fontSize: "24px"
    fontWeight: 600
    lineHeight: 1.55
    letterSpacing: "-0.03em"
  body:
    fontFamily: "Bricolage Grotesque, sans-serif"
    fontSize: "16px"
    fontWeight: 400
    lineHeight: 1.55
  lead:
    fontFamily: "Bricolage Grotesque, sans-serif"
    fontSize: "18px"
    lineHeight: 1.6
  label:
    fontFamily: "Bricolage Grotesque, sans-serif"
    fontSize: "13px"
    fontWeight: 600
    lineHeight: 1.55
  value:
    fontFamily: "Bricolage Grotesque, sans-serif"
    fontSize: "20px"
    fontWeight: 500
    lineHeight: 1.55
    letterSpacing: "-0.03em"
rounded:
  bar: "2px"
  segment: "4px"
  control: "6px"
  segment-group: "7px"
  preview: "14px"
spacing:
  micro: "4px"
  tight: "8px"
  small: "12px"
  compact: "16px"
  medium: "20px"
  regular: "24px"
  panel: "30px"
  large: "32px"
  section-mobile: "48px"
components:
  button-primary:
    backgroundColor: "{colors.forest}"
    textColor: "{colors.white}"
    rounded: "{rounded.control}"
    padding: "13px 22px"
  button-primary-hover:
    backgroundColor: "{colors.forest-hover}"
  button-small:
    backgroundColor: "{colors.forest}"
    textColor: "{colors.white}"
    rounded: "{rounded.control}"
    padding: "10px 16px"
  button-light:
    backgroundColor: "{colors.acid}"
    textColor: "{colors.closing-forest}"
    rounded: "{rounded.control}"
    padding: "13px 22px"
  button-light-hover:
    backgroundColor: "{colors.acid-hover}"
  segment-selected:
    backgroundColor: "{colors.forest}"
    textColor: "{colors.white}"
    rounded: "{rounded.segment}"
    padding: "6px 16px"
    typography: "{typography.label}"
  period-select:
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "10px 12px"
  usage-preview:
    backgroundColor: "{colors.preview}"
    textColor: "{colors.ink}"
    rounded: "{rounded.preview}"
---

# Design System: SurStor Homepage

## Overview

**Creative North Star: "The Green Editorial Usage Ledger"**

Pale paper, forest ink, and measured green data marks give SurStor a calm, legible identity. Large, closely spaced headings establish an editorial voice; ruled rows and aligned numbers make the product feel concrete. The supplied SurStor logo and green identity are durable brand constraints.

This is a scan of the implemented `/` homepage in `src/pages/DashboardHome.tsx` and `src/pages/dashboard-home.css`, guided by `PRODUCT.md`. It records a direct code-led direction; no catalog world or approved image composition was selected. Its authority is limited to the new homepage. Existing dashboard and `/local-memory` styles remain separate systems. Homepage composition is described as observed, not mandated for every future surface.

**Key Characteristics:**
- Pale paper and tonal green surfaces.
- Expressive headings with quiet, readable supporting text.
- Flat, ruled information layouts with a working product chart.
- Restrained rounding and motion tied to interaction.
- Clear numeric labels, visible focus, and responsive chart rows.

## Colors

The palette stays within green and green-tinted neutrals, with a pale acid accent for selection and the closing action.

### Primary
- **Forest:** primary actions and selected metric controls; **Forest Hover** deepens interactive emphasis.
- **Acid:** text selection and the light action against the closing forest surface; **Acid Hover** lightens that action.
- **Fern, Sage, and Olive:** distinguish example model bars. **Output** differentiates the output portion; **Output Line** outlines its legend swatch.

### Neutral
- **Paper, Ink, Muted, and Line:** page ground, main text, supporting text, and section rules.
- **Heading Sage:** softer emphasis within large headings.
- **Preview, Preview Line, Preview Divider, and Row Line:** the example chart enclosure and internal divisions.
- **Control Bed, Control Line, Control Ink, and Control Hover:** metric group and period selector states.
- **Connection Bed, Connection Line, Connection Ink, and Status:** integration rows and their setup labels.
- **Closing Forest, Closing Paper, and Closing Sage:** the closing invitation and its text hierarchy.
- **Focus:** keyboard focus on pale surfaces; Acid replaces it on the dark closing section. White is used for filled controls and the skip link.

**The Legible Data Rule.** Color supports text labels and totals; it never carries a model identity, metric state, or missing value by itself.

## Typography

**Display and body font:** Bricolage Grotesque, with sans-serif fallback. The single family combines warm headline shapes with clear functional text. There is no separate serif or monospace role.

### Hierarchy
- **Display:** the hero heading uses the display token and balanced wrapping. At the intermediate breakpoint it is 58px; on mobile it is `clamp(43px, 9vw, 61px)` with a 1.07 line height.
- **Headline:** section headings use medium weight and compact line height. Mobile section headings are 35–36px. The closing heading has its own observed range, `clamp(35px, 4vw, 52px)`.
- **Title:** the product preview title is 24px, reducing to 21px on mobile. Benefit and connection titles use 19–20px at weight 600.
- **Body and lead:** supporting prose ranges from 14–18px. The lead is limited to 37ch on desktop; longer FAQ answers stop at 65ch.
- **Label:** controls and action links use sentence case, usually 13–14px at weight 600. Auxiliary source labels and chart notes are 11–12px.
- **Value:** chart totals use the value token with tabular numerals. Missing values remain explicit text; the final row uses 17px in the current preview.

**The Numeric Alignment Rule.** Use tabular numerals and right alignment for comparable totals while keeping the model and reporting source visibly associated with each row.

## Layout

The shared container is capped at 1240px with 48px desktop side margins. At widths of 1000px and below, margins become 28px; at 700px and below they become 20px. The desktop header is 100px high, reducing to 82px on mobile. The hero uses a 1.5:1 split and a full-width chart underneath; its top spacing grows at 1500px and above.

The observed page alternates open paper sections with tonal bands. Desktop story and FAQ sections split headings from supporting content. Integration choices are ruled rows, each with three columns. Section spacing is typically 68–96px on desktop and 43–48px on mobile. Component spacing is tighter, generally 8–32px, and follows the extracted scale where applicable.

At 700px and below, sections become single-column, connection links align left, and the closing action stacks. The chart switches from model/bar/value columns to a model-and-value line with the bar beneath. It does not require horizontal scrolling. The secondary header text link is hidden; the GitHub and dashboard actions remain. The footer wraps into a separate navigation row.

## Elevation & Depth

There are no box shadows in the scoped homepage. Depth comes from pale tonal surfaces, thin rules, and one dark closing band. The preview has a defined boundary; ordinary narrative sections remain open. Filled buttons lift 2px on hover without gaining a shadow. Metric changes animate bar width over 450ms with `cubic-bezier(.16,1,.3,1)`; buttons and FAQ icons use 200ms transitions. Reduced-motion preferences remove transitions and button lift.

**The Tonal Depth Rule.** Use surface color and rules to establish grouping before adding elevation.

## Shapes

Rounding is modest and functional: 2px chart marks, 4px selected metric segments, 6px buttons and selectors, 7px metric groups, and a 14px product preview enclosure. Status labels are inline text, not pills. Section boundaries and connection rows use thin straight rules. The supplied logo is kept intact. Small line icons support links, benefits, and disclosures.

## Components

### Buttons and links

Forest-filled primary actions have white text, a 54px minimum height, and 13px × 22px padding. The small header variant has a 43px minimum height with 10px × 16px padding. The light variant belongs on the dark closing band. Primary hover darkens and lifts; light hover brightens. Text links underline on hover. Visible focus uses a 3px outline offset by 5px, changing to Acid on the dark section.

### Metric selector and period field

The Tokens/Cost group uses a pale control bed, a 1px border, and a clearly filled selected segment. Selected state is exposed by `aria-pressed`. The native period select has an accessible label, transparent fill, thin border, and a 44px minimum height. It remains a native select, not a custom menu. There are no homepage text inputs or invented error states.

### Usage preview

The preview is an interactive fictional example with a visible disclosure. It combines a title row, metric and period controls, ruled model rows, proportional bars, right-aligned totals, and a compact explanatory footer. The chart is the central product demonstration on this homepage. Missing cost is labeled as unreported, never drawn as a zero-cost total. The numeric content is available to assistive technology and changes are announced politely. The sidecar chart snippet is a static component specimen, not a replacement for application behavior.

### Navigation

The supplied logo sits beside a bold wordmark. The desktop header uses a thin bottom rule and a short right-aligned action group. Secondary links underline on hover. Navigation remains in document flow, with no floating glass treatment. Mobile keeps the key destinations visible in the compact header.

### Integration rows and status labels

Each ruled row pairs a tool name and plain status label with a concise explanation and setup action. The available collector status has a small check icon. Other statuses use muted text. Mobile places these elements in reading order without enclosing each row in a separate card.

### FAQ

Native `details` and `summary` provide disclosure behavior. A plus rotates 45 degrees when open. Top and bottom rules provide separation, while answers use muted text and a comfortable reading measure. Keyboard focus follows the shared visible-focus treatment.

## Do's and Don'ts

### Do:
- **Do** preserve the supplied logo and the green identity.
- **Do** use the pale surfaces, forest actions, and ruled rows documented here within the homepage scope.
- **Do** keep labels, source names, totals, and missing-value explanations visible beside chart marks.
- **Do** preserve keyboard focus, native disclosure/select behavior, and reduced-motion support.
- **Do** adapt the chart into stacked rows at the mobile breakpoint.

### Don't:
- **Don't** apply these homepage tokens to the legacy dashboard or local-memory route without a separate design decision.
- **Don't** replace the flat tonal hierarchy with floating shadow cards or glass navigation.
- **Don't** present fictional example activity as customer data or convert missing cost to zero.
- **Don't** replace sentence-case functional labels with decorative all-caps labels.
- **Don't** claim catalog-world or approved-image provenance for this code-led design.
