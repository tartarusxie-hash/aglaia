# Homepage Real Case Demo Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the homepage Prompt generator with a truthful Enargeon case study containing editable-variable documentation and real Linear/Enargeon website comparisons.

**Architecture:** Keep the existing Astro static site. Store the long Prompt as a public text asset, load it only when expanded, and render two optimized local WebP screenshots. Reuse the current continuous bordered-section language and retain the existing workbench and MCP routes.

**Tech Stack:** Astro, HTML, CSS, browser JavaScript, Node test runner, Playwright, Pillow.

## Global Constraints

- Three major homepage frames have equal widths and no vertical gaps.
- The homepage has no Prompt form or copy-Prompt button.
- Show `[enargeon]`, `[SEO与GEO]`, `[中小型企业、OPC、独立站]`, `[以英文为主，可切换为中文]`, and `[#5e6ad2]`.
- Linear is labelled as the style source; Enargeon is labelled as the finished result.
- The demonstration never claims to be live AI generation.
- No horizontal overflow at 375, 768, 1024, or 1440 pixels.
- Existing workbench, MCP, account, English, and legacy routes must keep working.

---

### Task 1: Real Demo Assets and Structural Tests

**Files:**
- Create: `public/demo/enargeon-prompt.txt`
- Create: `public/demo/linear-source.webp`
- Create: `public/demo/enargeon-result.webp`
- Modify: `test/production.test.mjs`

**Interfaces:**
- Consumes: verified screenshots at `qa/design-ref/linear-actual.png` and `qa/design-ref/enargeon-actual.png`.
- Produces: `/demo/enargeon-prompt.txt`, `/demo/linear-source.webp`, and `/demo/enargeon-result.webp`.

- [ ] **Step 1: Replace homepage assertions with demo assertions**

Assert that `Home.astro` contains `demo-variables`, `data-demo-prompt`, `linear-source.webp`, `enargeon-result.webp`, `风格源站`, and `最终成品`; assert that it does not contain `RecipePicker`, `data-copy-recipe`, or `id="recipe-picker"`. Assert that the Prompt asset contains all five bracketed variables.

- [ ] **Step 2: Run the structural test and confirm the expected failure**

Run: `npm run test:production`
Expected: the homepage demo test fails because the new markup and Prompt asset do not exist yet.

- [ ] **Step 3: Add the complete user-supplied Prompt**

Write the supplied Prompt verbatim to `public/demo/enargeon-prompt.txt`, changing the accent-color wording to the editable token `[主色，默认 #5e6ad2]` and documenting the token in the HTML variable bar as `[#5e6ad2]`.

- [ ] **Step 4: Optimize the verified screenshots**

Convert both 1440×1000 PNG screenshots to quality-82 WebP without cropping, and read the generated images back before using them.

---

### Task 2: Continuous Three-Frame Homepage and Accessible Demo

**Files:**
- Modify: `src/views/Home.astro`

**Interfaces:**
- Consumes: the three `/demo/` assets from Task 1.
- Produces: `.demo-section`, `[data-demo-details]`, `[data-demo-prompt]`, and `[data-demo-prompt-status]`.

- [ ] **Step 1: Replace the picker markup**

Remove the `RecipePicker` import and `<section id="recipe-picker">`. Add the case heading, five-variable grid, prompt excerpt, native `<details data-demo-details>` disclosure, real source/result links and screenshots, and workbench/MCP actions.

- [ ] **Step 2: Load the complete Prompt only on first expansion**

On the first `toggle` event with `details.open === true`, fetch `/demo/enargeon-prompt.txt`, verify `response.ok`, and assign the returned text to `[data-demo-prompt].textContent`. On failure, set `[data-demo-prompt-status]` to a readable error and provide the direct text-file link.

- [ ] **Step 3: Connect all frames and rewrite the method section**

Use `.demo-section { margin-top: 0; border-top: 0; }` and `.principle-section { margin-top: 0; border-top: 0; }`. Replace tool-named rows with “严选头部网站”“提炼整站设计配方”“结合你的内容生成”. Keep responsive grids inside `minmax(0, 1fr)` tracks and stack comparison panels below 680px.

- [ ] **Step 4: Run structural tests**

Run: `npm run test:production`
Expected: all tests pass.

---

### Task 3: Browser Regression, Production Build, and Deployment

**Files:**
- Modify: `scripts/qa-agent-first.mjs`

**Interfaces:**
- Consumes: the completed homepage and existing `/pick` workbench Prompt component.
- Produces: desktop, mobile, source/result comparison, expanded Prompt, and production verification screenshots.

- [ ] **Step 1: Move old Prompt interaction checks to `/pick`**

Keep industry, style, need, and clipboard assertions, but run them against `/pick`. Replace homepage Prompt assertions with five variables, two comparison images, and zero homepage Prompt forms.

- [ ] **Step 2: Add demo interaction checks**

Expand `[data-demo-details]`, wait for the fetched Prompt to contain `[enargeon]` and `[#5e6ad2]` or the documented full color token, and assert both comparison images have `naturalWidth === 1440`. Check both real external hrefs and all CTA destinations.

- [ ] **Step 3: Run local verification**

Run: `node scripts/qa-agent-first.mjs && npm run test:worker && npm run build && npm run test:production`
Expected: zero browser errors, zero failed assets, 31 worker tests passing, a successful build, and 10 production-structure tests passing.

- [ ] **Step 4: Inspect screenshots and deploy**

Inspect the generated desktop, mobile, and comparison images. If they pass, run `npx --yes wrangler@4.175.0 pages deploy dist --project-name aglaia --branch main --commit-dirty=true`, then verify the production demo, expanded Prompt, images, English page, responsive widths, clipboard on `/connect`, and legacy redirect with Playwright.
