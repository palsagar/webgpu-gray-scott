# Gray-Scott — Documentation Index

Real-time Gray-Scott reaction-diffusion simulation running entirely on the GPU via a single WebGPU compute shader. The solver uses an explicit FTCS (Forward-Time Centered-Space) scheme with a 5-point Laplacian and periodic boundary conditions (the parameter map mode clamps at the edges instead). A WebGPU render pass maps the activator V field through a viridis LUT texture directly from GPU storage — no CPU readback.

A **Map of all patterns** mode shows the (F, k) plane on one screen, with bifurcation curves, preset markers, zoom, pan and click-to-open.

Requires Chrome 113+ with WebGPU.

Hub: [../README.md](../README.md)

## Documentation

| Document | What it covers |
|---|---|
| [System Architecture](architecture.md) | Stack, module graph, frame loop, GPU pipeline, presets, UI, tour, analytics |
| [Numerical Methods](numerical-methods.md) | FTCS scheme, stability, alternative methods, assumptions |
| [Reaction-Diffusion Science](reaction-diffusion.md) | Gray-Scott equations, Turing instability, behavioral regimes |
| [Deployment](../DEPLOYMENT.md) | Coolify/Docker deploy + Umami analytics wiring |

## Tour & Tests

The onboarding tour (`static/js/tour.js`) is a 5-step spotlight walkthrough that ends on the parameter map. It is covered by `tests/tour.spec.js` (23 tests). Analytics wiring is covered by `tests/analytics.spec.js` (7 tests). The GPU field renderer is covered by `tests/render.spec.js` (7 tests). The parameter map is covered by `tests/map.spec.js` (23 tests). The full Playwright suite is 60/60: headed, port 8321, `--enable-unsafe-webgpu`.
