import { Solver } from './solver.js';
import { Renderer } from './renderer.js';
import { Interaction } from './interaction.js';
import { UI } from './ui.js';
import { loadPreset } from './presets.js';
import { ParamMap } from './map.js';
import { Tour, STEPS } from './tour.js';

async function init() {
    if (!navigator.gpu) {
        document.getElementById('no-webgpu').style.display = 'flex';
        document.getElementById('app').style.display = 'none';
        return;
    }

    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) {
        document.getElementById('no-webgpu').style.display = 'flex';
        document.getElementById('app').style.display = 'none';
        return;
    }
    const device = await adapter.requestDevice();

    const adapterInfo = adapter.info;
    const adapterName = adapterInfo.device || adapterInfo.description
        || [adapterInfo.vendor, adapterInfo.architecture].filter(Boolean).join(' ') || 'Unknown GPU';
    document.getElementById('gpu-adapter-name').textContent = adapterName;

    const overlay = document.getElementById('welcome-overlay');
    const dismissWelcome = () => {
        overlay.classList.add('welcome-hidden');
        overlay.addEventListener('transitionend', () => {
            overlay.style.display = 'none';
        }, { once: true });
    };
    // First-visit CTA. The inline script hides the overlay before first paint
    // when the flag is set, so both buttons exist for first-time visitors. Bind
    // unconditionally: re-reading the flag here would race another tab writing
    // it during async GPU setup, leaving a visible overlay with dead buttons.
    document.getElementById('start-sim-btn').addEventListener('click', () => {
        Tour.writeFlag('skipped');
        dismissWelcome();
    });

    device.lost.then((info) => {
        console.error('GPU device lost:', info.message);
        document.getElementById('device-lost-banner').style.display = 'block';
    });

    const container = document.getElementById('canvas-container');
    const numY = 512;
    const aspectRatio = container.clientWidth / container.clientHeight;
    const numX = Math.round(numY * aspectRatio / 8) * 8;

    const solver = await Solver.create(device, numX, numY);
    const renderer = await Renderer.create(container, device, solver);
    // Debounced: ResizeObserver fires continuously during a window drag
    let resizeTimer;
    new ResizeObserver(() => {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => renderer.resizeCanvas(), 150);
    // device-pixel-content-box: also fires on DPR-only changes (e.g. moving
    // the window across displays), where the CSS content box is unchanged
    }).observe(container, { box: 'device-pixel-content-box' });
    const interaction = new Interaction(renderer.canvas, solver);

    loadPreset('default', solver);

    const ui = new UI(solver, renderer, interaction);

    const paramMap = new ParamMap({ solver, renderer, ui, interaction });
    ui.paramMap = paramMap;

    const tour = new Tour({ ui, interaction, solver, steps: STEPS });
    ui.tour = tour;

    // First visit: Take the Tour dismisses the welcome and starts the walkthrough.
    // Bound unconditionally for the same cross-tab race reason as above.
    document.getElementById('start-tour-btn').addEventListener('click', () => {
        dismissWelcome();
        tour.start();
    });
    // Starting the tour from the Guide dismisses the welcome card too.
    document.getElementById('btn-replay-tour').addEventListener('click', dismissWelcome);
    // The first press on the field counts as "Explore on my own". No-op once
    // the card is hidden (returning visitor) or dismissed (e.g. during the tour).
    renderer.canvas.addEventListener('pointerdown', () => {
        if (overlay.style.display === 'none' || overlay.classList.contains('welcome-hidden')) return;
        Tour.writeFlag('skipped');
        dismissWelcome();
    });

    // Test handle for browser-driven verification
    window.__grayscott = { device, solver, renderer, interaction, ui, tour, paramMap };

    // Welcome card → Guide link
    document.getElementById('open-guide-from-welcome')?.addEventListener('click', (e) => {
        e.preventDefault();
        Tour.writeFlag('skipped');
        dismissWelcome();
        setTimeout(() => ui.openGuide?.(), 350);
    });

    let frameTimeSmoothed = 0;
    let hudCounter = 0;
    const perfHud = document.getElementById('perf-hud');

    function frame() {
        const t0 = performance.now();

        paramMap.tick();
        if (!solver.paused) {
            solver.step(ui.substepsPerFrame);
        }
        renderer.draw();

        const frameTime = performance.now() - t0;
        frameTimeSmoothed = frameTimeSmoothed * 0.9 + frameTime * 0.1;
        hudCounter++;
        if (hudCounter % 10 === 0 && perfHud) {
            perfHud.textContent =
                frameTimeSmoothed.toFixed(1) + ' ms/frame | ' +
                Math.round(1000 / frameTimeSmoothed) + ' fps\n' +
                'grid: ' + solver.numX + '\u00D7' + solver.numY +
                ' | substeps: ' + ui.substepsPerFrame;
        }

        requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
}

init().catch((err) => {
    console.error('Initialization failed:', err);
    // Keep the fatal banners reachable: the welcome overlay (z-index 200)
    // sits above them, and on first visit nothing else dismisses it.
    document.getElementById('welcome-overlay').style.display = 'none';
});
