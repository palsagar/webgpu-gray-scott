# System Architecture

How the Gray-Scott simulator fits together: frame loop, GPU pipeline, presets, tour, analytics, and server middleware.

Hub: [../README.md](../README.md) · Index: [README.md](README.md) · Related: [Numerical Methods](numerical-methods.md) · [Reaction-Diffusion Science](reaction-diffusion.md)

## 1. Tech Stack

| Layer | Technology | Notes |
|-------|-----------|-------|
| **Backend** | FastAPI + Uvicorn | ~50 lines; static files + `/api/health`; `NoCacheMiddleware` + `UmamiInjectionMiddleware` |
| **Frontend** | Vanilla ES modules | No build step |
| **Compute** | Single WGSL compute shader | `static/shaders/gray-scott.wgsl`, 8×8 workgroups |
| **Rendering** | WebGPU render pass | Fullscreen triangle + bilinear + LUT texture (`static/shaders/render_field.wgsl`) |
| **Analytics** | Umami (opt-in, server-injected) | Inert unless `UMAMI_DOMAIN` + `UMAMI_ID` are set |

## 2. Module Dependency Graph

```mermaid
graph TD
    main["main.js"] --> Solver["solver.js"]
    main --> Renderer["renderer.js"]
    main --> Interaction["interaction.js"]
    main --> UI["ui.js"]
    main --> Tour["tour.js"]
    main --> Map["map.js"]
    Map --> MapMath["map-math.js"]
    Map --> Presets
    Map --> Analytics
    UI --> Presets["presets.js"]
    UI --> Analytics["analytics.js"]
    Tour --> Analytics
```

**`main.js`** — entry point. Requests WebGPU adapter/device, builds solver/renderer/interaction/UI/map/tour, loads the default preset, exposes `window.__grayscott`, and runs the rAF loop.

**`solver.js`** — owns GPU compute state: four storage buffers (u, v, uNew, vNew), one 48-byte uniform buffer, one compute pipeline, two ping-pong bind groups.

**`renderer.js`** — GPU field render pass: samples the V storage buffer in a fragment shader (manual bilinear), viridis LUT texture, DPR-aware canvas backing (`resizeCanvas()`), `captureNextFrame()` test seam.

**`interaction.js`** — mouse brush painting. Converts screen coords to grid coords and writes `u = 0.5, v = 0.5` to all four buffers.

**`ui.js`** — DOM bindings for presets, F/k/speed/brush sliders, playback, resolution, keyboard shortcuts, guide modal, and tour replay. Keyboard input is ignored while the guide overlay is open or the tour is active. Preset and resolution buttons call `trackEvent()` only for trusted (`e.isTrusted`) clicks, so synthetic tour-reset clicks are not tracked.

**`map.js`** — the `ParamMap` class: enters and leaves map mode, seeds the map, handles zoom, pan and click-to-open, and draws the overlay canvas. See [Parameter Map](#12-parameter-map).

**`map-math.js`** — the two bifurcation curve formulas and the map window arithmetic. It uses no DOM and no GPU.

**`tour.js`** — 5-step onboarding engine: spotlight hole, Next/Back/Skip, Escape to exit, do-it gestures (click/change/drag). The steps are: paint, pick a preset, open the map, open a point of the map, closing card. Start resets state to Default preset / 512 / playing, and so does skipping. Finishing does not reset, so the visitor keeps the pattern opened from the map. The two map steps open or close the map when they are entered, so Back always shows the state that the step describes. The welcome is a small card in the lower left corner; it does not cover or dim the simulation. The first press on the field dismisses the card and counts as "Explore on my own", and starting the tour from the Guide dismisses the card too. Uses `localStorage` key `grayscott.tour.v1` (values `done`/`skipped`) to gate the welcome card.

**`analytics.js`** — thin `trackEvent()` wrapper around `window.umami.track()`. No-op when `window.umami` is absent.

**`presets.js`** — 12 preset configs (F, k, seed type) plus `loadPreset()`, `loadSeed()` and `clearField()`.

## 3. Frame Loop

One `requestAnimationFrame(frame)` iteration in `main.js`:

1. `paramMap.tick()` — in map mode, while not paused, writes one new random seed spot into the field. It does nothing in the normal view.
2. If not paused: `solver.step(ui.substepsPerFrame)` — one command encoder, N compute passes.
3. `renderer.draw()` — one render pass drawing the current V buffer through the LUT; same-frame display (no readback latency).
4. Every 10 frames: update the perf HUD with ms/frame, fps, grid size, and substeps.

`substepsPerFrame` is user-controlled **1–64** (default **16**).

## 4. GPU Pipeline

### Buffer Layout

Four storage buffers (u, v, uNew, vNew), each `numX × numY × 4` bytes:

| Buffer | Usage |
|---|---|
| u, v | STORAGE \| COPY_SRC \| COPY_DST |
| uNew, vNew | STORAGE \| COPY_SRC \| COPY_DST |

One uniform buffer (48 bytes, std140):

| Offset | Field |
|---|---|
| 0 | numX (u32) |
| 4 | numY (u32) |
| 8 | Du (f32) |
| 12 | Dv (f32) |
| 16 | F (f32) |
| 20 | k (f32) |
| 24 | dt (f32) |
| 28 | mode (u32): 0 uniform, 1 parameter map |
| 32 | kMin (f32) |
| 36 | kMax (f32) |
| 40 | fMin (f32) |
| 44 | fMax (f32) |

Fixed: Du = 0.2097, Dv = 0.105, dt = 1.0.

### Bind Groups

Explicit layout (not `auto`):

| Binding | Type |
|---|---|
| 0 | uniform |
| 1 | read-only-storage (uIn) |
| 2 | read-only-storage (vIn) |
| 3 | storage (uOut) |
| 4 | storage (vOut) |

Group A reads (u, v) and writes (uNew, vNew); Group B reads (uNew, vNew) and writes (u, v). `_flip` toggles each substep.

### Compute Dispatch

`dispatchWorkgroups(ceil(numX/8), ceil(numY/8), 1)` with 8×8 local workgroup.

## 5. Rendering Pipeline

`static/shaders/render_field.wgsl`, one render pass per frame:

1. Fullscreen triangle vertex shader (3 vertices from `vertex_index`, no vertex buffer). NDC y-up matches sim j-up — no Y-flip.
2. Fragment shader samples the current V storage buffer with manual bilinear filtering (cell-center space), normalizes by the fixed [0, 1] display range, and maps through the viridis LUT texture (`textureSampleLevel`).
3. Presents to the WebGPU canvas context (`alphaMode: 'opaque'`, preferred canvas format).

The canvas backing store tracks the container's display size (DPR-aware, capped at 3840 px via `resizeCanvas()` plus a debounced `ResizeObserver` in `main.js`), decoupled from grid resolution. `renderer.resize()` only clears the bind-group cache, since `solver.resize()` recreates the field buffers.

The 256×1 PNG colormap is `static/colormaps/viridis.png`, uploaded as `rgba8unorm` (the `RENDER_ATTACHMENT` usage flag is required — `copyExternalImageToTexture` is implemented as a render pass).

Test seam: `captureNextFrame()` arms a one-shot `copyTextureToBuffer` readback of the presented frame (hence `COPY_SRC` in the canvas configuration), normalizing BGRA→RGBA. A presented WebGPU canvas cannot be read back via `drawImage` or page screenshots.

## 6. Preset System

`loadPreset(name, solver)`:

1. Set F, k via `setParams()`.
2. Generate seed data from `presets.js`.
3. Reset flip state.
4. Write seed to all four buffers.

### 12 Presets

| Preset | F | k | Seed |
|---|---|---|---|
| Default | 0.037 | 0.060 | scatteredCircles |
| Solitons | 0.030 | 0.062 | scatteredCircles |
| Pulsating Solitons | 0.025 | 0.060 | scatteredCircles |
| Worms | 0.078 | 0.061 | centralSquare |
| Mazes | 0.029 | 0.057 | largeCentralBlock |
| Holes | 0.039 | 0.058 | scatteredCircles |
| Chaos | 0.026 | 0.051 | scatteredCircles |
| Chaos & Holes | 0.034 | 0.056 | scatteredCircles |
| Moving Spots | 0.014 | 0.054 | scatteredCircles |
| Spots & Loops | 0.018 | 0.051 | scatteredCircles |
| Waves | 0.014 | 0.045 | largeCentralBlock |
| U-Skate World | 0.062 | 0.06093 | centralSquare |

### Seed Generators

- **scatteredCircles** — 15 circles, radius 3–5 cells.
- **centralSquare** — 10% × 10% centered square.
- **largeCentralBlock** — 20% × 20% centered square.

## 7. Interaction Model

Mouse coordinates are converted:

```
i = floor(mx / canvasWidth * numX)
j = floor((1 - my / canvasHeight) * numY)
```

Circular brush of radius `interaction.brushRadius` (**1–20**, default **5**) writes `u = 0.5, v = 0.5` to all four buffers.

## 8. UI & Keyboard

| Control | Range / Values |
|---|---|
| F | 0.004–0.08, step 0.001 |
| k | 0.03–0.07, step 0.0001 |
| Speed | 1–64 substeps/frame |
| Brush | 1–20 cells |
| Resolution | 256 / 512 / 1024 |

| Key | Action |
|---|---|
| `P` | Play / pause |
| `M` | Step one frame while paused |
| `R` | Reset current preset |
| `C` | Clear field |
| `J` / `K` | Decrease / increase F by 0.001 |
| `H` / `L` | Decrease / increase k by 0.0001 |

In map mode, the F and k sliders and the resolution buttons are disabled, the brush is off, and `J`, `K`, `H`, `L` do nothing. `R` and the **Reset** button re-seed the map.

Keyboard is gated when a tour or the guide overlay is active, or when an `<input>` has focus.

## 9. Server Middleware

`server.py` mounts two thin middlewares above FastAPI static serving:

- **`NoCacheMiddleware`** — adds `Cache-Control: no-cache, no-store, must-revalidate` and `Pragma: no-cache` to `/` and `*.js/*.css/*.html/*.wgsl` responses for development.
- **`UmamiInjectionMiddleware`** — injects the Umami `<script defer src="{UMAMI_DOMAIN}/script.js" data-website-id="{UMAMI_ID}"></script>` tag immediately before `</body>` on GET 200 `text/html` responses. The tag is inserted only when both env vars pass validation; otherwise the middleware is a pass-through and local dev/tests are never tracked.

Validation rules:

- `UMAMI_DOMAIN` must match `^https://[^\"'<>\s]+$` after stripping a trailing slash.
- `UMAMI_ID` must be a canonical UUID (`8-4-4-4-12` hex).
- Malformed values log a warning and are treated as unconfigured (inert).

Health check: `GET /api/health` returns `{"status":"ok"}`.

## 10. Tour & Analytics Events

Tour state is persisted in `localStorage` under `grayscott.tour.v1` (`done` or `skipped`). Analytics custom events (only when Umami is configured):

| Event | Props |
|---|---|
| `tour-started` | — |
| `tour-completed` | — |
| `tour-skipped` | — |
| `preset-changed` | `{ preset }` |
| `resolution-changed` | `{ res: 256 \| 512 \| 1024 }` |
| `map-opened` | — |
| `map-point-opened` | `{ F, k }`, rounded to 4 decimals |

Synthetic clicks used by the tour's `_resetToCleanState()` are not tracked because `ui.js` gates `trackEvent()` behind `e.isTrusted`. `map.js` applies the same rule to its two events.

## 11. Tests

`npm test` runs Playwright headed on port 8321 with `--enable-unsafe-webgpu`. The suite is 60/60:

- `tests/tour.spec.js` — 23 tests covering the 5-step `STEPS` script, do-it gestures, welcome gating, the welcome card leaving the field usable, the first press on the field and a tour started from the Guide dismissing the card, keyboard gating, reduced motion, and reset behavior.
- `tests/analytics.spec.js` — 7 tests covering the inert-by-default contract and `trackEvent()` forwarding.
- `tests/render.spec.js` — 7 tests covering LUT mapping, paint orientation, resolution switching, backing-store decoupling, and window resize, all sampling pixels via the `captureNextFrame()` seam.
- `tests/map.spec.js` — 23 tests covering the map-mode shader (position-dependent F and k, clamped edges), the curve and window arithmetic, entering and leaving the map, click-to-open, disabled controls, zoom, pan, browser resize, the overlay canvas, analytics events, the button label and hint line, and the guide section.

## 12. Parameter Map

The parameter map runs one simulation in which F and k depend on the position, so that many pattern regimes are visible at the same time. The **Map of all patterns** button turns it on; the same button then reads **Close map** and turns it off. While the map is open, a hint line at the top of the canvas says what a click, a scroll and a drag do.

### Mode switch

Entering the map resizes the grid to 1024 rows, with a column count that matches the shape of the canvas (rounded to a multiple of 8). It then sets the `mode` uniform to 1 together with the four window limits `kMin`, `kMax`, `fMin` and `fMax`, and seeds the field.

In map mode the compute shader takes k from the column (increasing to the right) and F from the row (increasing upward). The uniform `F` and `k` are not used.

Leaving the map sets `mode` back to 0, restores the previous grid size and cancels any pending re-seed. There are four ways to leave:

| Action | Result in the normal view |
|---|---|
| **Close map** button | The previous preset is loaded again. If the view had been opened from a map point, its F and k are kept and the field is re-seeded. |
| Preset button | That preset is loaded. |
| **Replay the Tour** | The map is left as with the **Close map** button, and then the tour starts. |
| Click on a map point | The F and k at that point are applied with the scattered circles seed, and no preset is marked as active. |

A click is a press and release with less than 4 CSS pixels of pointer travel. More travel makes it a drag.

### Clamped edges

The normal view has periodic boundaries. The map cannot use them, because opposite edges of the canvas have unrelated F and k, and wrapping would let one regime leak into the other. In map mode a neighbour outside the grid is replaced by the edge cell itself.

### Seeding and re-seeding

`reseed()` fills the field with u = 1, v = 0 and then places small spots on a jittered grid, one about every 28 cells, so that every part of the map has a seed nearby. Patterns can die out in some regions, so `tick()` also writes one spot of radius 4 at a random position in every frame while the simulation runs.

A full re-seed also happens 300 ms after the last zoom or pan step, because the old field belongs to different parameter values. Further steps within that time restart the delay.

### Window and limits

The window is the part of the (F, k) plane on screen.

| | k | F |
|---|---|---|
| Default window | 0.038 to 0.068 | 0.004 to 0.08 |
| Outer limits | 0.03 to 0.07 | 0.004 to 0.08 |

The mouse wheel zooms about the last pointer position over the canvas. Zooming in stops when each side of the window is 1/16 of the outer range. Zooming out stops at the outer limits. Dragging pans the window, and the window never moves outside the outer limits. The window is remembered when the map is closed and opened again.

### Overlay canvas

A second, two-dimensional canvas (`#map-overlay`) lies over the WebGPU canvas and is shown only in map mode. It draws:

- the saddle-node curve (solid) and the Hopf curve (dashed), with their names (see [Bifurcation Curves of the Uniform States](reaction-diffusion.md#4-bifurcation-curves-of-the-uniform-states));
- a marker and a name for each preset inside the window;
- tick labels for k along the bottom and F along the left side;
- a readout of F and k next to the cursor.

It is redrawn when the window changes, when the pointer moves or leaves the canvas, and when the container is resized.

### Analytics

Opening the map with the **Map of all patterns** button sends `map-opened`. Opening a point sends `map-point-opened` with F and k rounded to 4 decimals. Both are sent only for trusted events.
