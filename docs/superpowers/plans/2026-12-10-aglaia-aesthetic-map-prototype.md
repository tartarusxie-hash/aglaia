# Aglaia Aesthetic Map Prototype Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a standalone, previewable first-screen prototype where a Y2K Aglaia scene reveals four aligned aesthetic images through a pointer-following circular mask.

**Architecture:** Use a dependency-free HTML/CSS/JavaScript prototype. Keep all five source images intact, generate WebP display assets, stack full-frame layers, and use logical corner hotspots plus a CSS radial mask. HTML remains responsible for the heading, search, previews, navigation, and accessibility.

**Tech Stack:** HTML, CSS, vanilla JavaScript, Pillow/WebP, Node static server, taste-skill browser inspection.

## Global Constraints

- Work only in `prototypes/aglaia-aesthetic-map/` and this plan; do not modify the production site.
- Preserve every supplied PNG; generated assets use new filenames.
- Default appearance is Y2K; top-left is Bauhaus, top-right Art Nouveau, bottom-left Surrealism, bottom-right Ukiyo-e.
- Do not crop images into quadrants or introduce WebGL/framework dependencies.
- Support keyboard, touch, reduced motion, and a no-JavaScript static Y2K fallback.
- Do not commit, push, merge, deploy, or leave preview processes running.

---

### Task 1: Prepare the standalone prototype and optimized assets

**Files:**
- Create: `prototypes/aglaia-aesthetic-map/package.json`
- Create: `prototypes/aglaia-aesthetic-map/server.mjs`
- Create: `prototypes/aglaia-aesthetic-map/scripts/prepare_images.py`
- Create: `prototypes/aglaia-aesthetic-map/assets/{y2k,bauhaus,art-nouveau,surrealism,ukiyo-e}.webp`

**Interfaces:**
- Consumes: five existing 1672 × 941 PNG files in `assets/source/`.
- Produces: same-size WebP layers and `npm run dev -- --host 127.0.0.1 --port 7100`.

- [ ] **Step 1: Add deterministic image conversion**

Use Pillow to map each Chinese source filename to a stable English WebP filename, verify `(1672, 941)`, and save with `quality=84, method=6`. Exit with an error for a missing source or mismatched dimensions.

- [ ] **Step 2: Add a CLI-aware static server**

Use `node:http` and `node:fs`, parse `--host` and `--port`, serve only files beneath the prototype root, map `/` to `index.html`, and reject traversal. `package.json` contains `"dev": "node server.mjs"`.

- [ ] **Step 3: Verify the generated assets**

Run: `python scripts/prepare_images.py`
Expected: five WebP files, all 1672 × 941; original PNG checksums and file sizes unchanged.

### Task 2: Implement the visual scene and accessible interactions

**Files:**
- Create: `prototypes/aglaia-aesthetic-map/index.html`
- Create: `prototypes/aglaia-aesthetic-map/styles.css`
- Create: `prototypes/aglaia-aesthetic-map/app.js`
- Create: `prototypes/aglaia-aesthetic-map/test/prototype.test.mjs`

**Interfaces:**
- Consumes: five WebP layers and five local style records with `id`, `name`, `english`, `description`, `prompt`, and production detail path.
- Produces: `activateStyle(id, x, y)`, `clearStyle()`, `openPreview(id)`, and a form that searches the same style records.

- [ ] **Step 1: Add failing contract tests**

Use `node:test` to assert all five layers exist, corner mappings are `bauhaus`, `art-nouveau`, `surrealism`, `ukiyo-e`, the exact H1 is present, every style has a detail path and prompt, and reduced-motion/touch rules exist.

- [ ] **Step 2: Run tests before implementation**

Run: `node --test test/prototype.test.mjs`
Expected: FAIL because `index.html`, `styles.css`, and `app.js` do not yet exist.

- [ ] **Step 3: Build the complete static scene**

Stack `.style-layer` elements above `.base-layer`. Keep title, navigation, search, preview dialog, lens, and four native hotspot buttons as HTML. Apply one radial mask at `--lens-x`, `--lens-y`, and `--lens-radius`; inactive layers have zero opacity.

- [ ] **Step 4: Implement pointer, touch, keyboard, search, and preview behavior**

On fine pointers, activate a style only inside its logical corner and interpolate lens position in `requestAnimationFrame`. Crossfade style changes, clear outside corners, and open the preview on click. On focus/touch, use a fixed or tapped lens position. Search filters the local records; preview supports detail links and clipboard with a fallback. Escape closes transient UI.

- [ ] **Step 5: Verify syntax and contracts**

Run: `node --check app.js && node --test test/prototype.test.mjs`
Expected: syntax success and all contract tests PASS.

### Task 3: Audit real rendering and deliver the preview

**Files:**
- Create: `prototypes/aglaia-aesthetic-map/.taste-skill/final/` inspection outputs
- Create: `prototypes/aglaia-aesthetic-map/preview.png`

**Interfaces:**
- Consumes: the temporary local server and completed prototype.
- Produces: verified desktop/mobile screenshots and a stopped temporary server.

- [ ] **Step 1: Run static design checks**

Run the taste-skill `lint.mjs` against HTML/CSS/JS and `inspect.mjs` against the local URL. Fix missing alt text, overflow, contrast, target size, and console errors; do not add unrelated content to silence advisory warnings.

- [ ] **Step 2: Verify actual interactions in a browser**

At 1440, 768, and 390 pixels, confirm default Y2K, all four corner mappings, mask alignment, preview open/close, search, keyboard focus, touch fallback, and reduced motion. Check that search/navigation never inherit the hidden cursor.

- [ ] **Step 3: Read final screenshots and stop every temporary process**

Inspect the desktop and mobile renders, correct any composition regression, save the final preview image, then stop the temporary Node/server/browser processes. Deliver the prototype root and `http://localhost:7100/` preview card without claiming production integration.
