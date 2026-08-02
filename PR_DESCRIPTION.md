## Summary

Port FlowLab's onboarding tour and Umami analytics into Gray-Scott so first-time visitors see a guided walkthrough of the simulation and production can measure usage. A first-visit welcome modal (gated on `grayscott.tour.v1`) offers "Take the Tour" / "Skip to Simulation"; the tour spotlights 11 Gray-Scott features. Umami is injected server-side from runtime env vars and fires `tour-*`, `preset-changed`, and `resolution-changed` events.

## Key Changes

### Onboarding tour
- New `static/js/tour.js`: a step-agnostic spotlight engine (four dim rects framing a genuine pointer-event hole) ported verbatim from FlowLab, plus a Gray-Scott-specific 11-step `STEPS` script.
- `renderer.js` gives the simulation canvas `id="sim-canvas"` so the tour (and tests) can target it.
- Welcome modal now has two CTAs — Take the Tour / Skip to Simulation — with a returning-visitor gate that hides it before first paint.
- The Guide gains a "Replay the Tour" footer button; keyboard shortcuts are gated while the tour or guide is active.

### Umami analytics
- `server.py` adds `UmamiInjectionMiddleware`, splicing the analytics tag into HTML at request time from `UMAMI_DOMAIN`/`UMAMI_ID` runtime env vars. Inert when unset or malformed, so local dev and CI are never tracked.
- `static/js/analytics.js`: no-op-safe `trackEvent(name, props)` wrapper.
- `ui.js` fires `preset-changed` and `resolution-changed` (guarded by `e.isTrusted` so synthetic tour-reset clicks never pollute analytics).
- The tour fires `tour-started` / `tour-completed` / `tour-skipped`.

### Test infrastructure
- New Playwright setup: `package.json`, `playwright.config.js`, `.gitignore` entries.
- `tests/tour.spec.js` (21 tests) and `tests/analytics.spec.js` (6 tests) run headed against the real GPU, covering the welcome gate, the full 11-step walkthrough with clean-state reset, skip path, replay, keyboard gating, reduced motion, fatal boot, and all analytics contracts.

## Files Changed

| Category | Files | Purpose |
|----------|-------|---------|
| Core | `server.py` | Umami middleware + env-var config |
| Core | `static/js/tour.js` | New tour engine + 11-step script |
| Core | `static/js/analytics.js` | New `trackEvent` wrapper |
| Core | `static/js/ui.js` | Analytics events, replay binding, keyboard gating |
| Core | `static/js/main.js` | Tour wiring, gated welcome CTA, `init().catch` |
| Core | `static/js/renderer.js` | `sim-canvas` id |
| UI | `static/index.html` | Welcome two-CTA, pre-paint gate, guide footer |
| UI | `static/css/style.css` | Tour CSS, reduced-motion, welcome actions |
| Config | `Dockerfile` | `UMAMI_DOMAIN`/`UMAMI_ID` runtime env vars |
| Tests | `tests/tour.spec.js`, `tests/analytics.spec.js` | Tour + analytics suites |
| Build | `package.json`, `playwright.config.js`, `.gitignore` | Playwright test infra |

## Review Guide

### What to Focus On
- **`server.py` Umami middleware** — the tag injection is a security-relevant path (splicing into HTML responses). Verify the regex validation and that HEAD/malformed configs pass through untouched. This is the model for the sibling FlowLab deploy, so it's worth a careful read.
- **`static/js/tour.js`** — the largest new file (ported engine). Confirm the four intended deltas from FlowLab are the *only* deltas (header comment, `grayscott.tour.v1` key, `sim-canvas` id, `_resetToCleanState`, and the STEPS array).
- **`static/js/ui.js` `isTrusted` guard** — this is load-bearing: the tour's `_resetToCleanState` uses `.click()`, which dispatches untrusted events that must NOT reach analytics.

### What's Safe to Skim
- CSS additions and the `package.json`/`playwright.config.js` scaffolding — standard, closely mirror FlowLab.

## Testing

- [x] Playwright suite: **26/26 passing** (`npm test`) — run headed against the real GPU.
- [x] Server smoke: Umami inert by default (curl, `grep -c umami` → 0); injection when configured (exactly one tag before `</body>`, after the `js/main.js` tag); HEAD passes through; malformed env → inert.
- [ ] Manual UX spot-check (human): take the tour in a fresh profile, confirm the spotlight frames each control and the welcome is gone on reload.
- [ ] Post-merge manual step (Coolify): add a Umami website for `patterns.gpuphysics.dev`, set runtime env vars `UMAMI_DOMAIN` and `UMAMI_ID`, restart.

## Breaking Changes

None. The welcome modal and analytics are purely additive; Umami is inert unless production env vars are configured.

## Related

- Modeled on the sibling app FlowLab (`webgpu-fluid-solver`), per the repo convention to copy existing patterns rather than invent new ones.
