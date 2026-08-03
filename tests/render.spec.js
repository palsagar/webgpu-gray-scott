import { test, expect } from '@playwright/test';

/**
 * Render-path tests for the GPU field renderer (render_field.wgsl).
 *
 * A presented WebGPU canvas cannot be read back via drawImage or a page
 * screenshot, so every assertion samples pixels through the renderer's
 * captureNextFrame() test seam.
 */

// The app ships pmneila/grayscott's jet-like reference ramp as
// static/colormaps/viridis.png (the filename is historical). Reference values:
// v = 0 renders black; v = 0.5 (brush paint) renders [255, 128, 128].
const LUT_ZERO = [0, 0, 0];
const LUT_MID  = [255, 128, 128];

const near = (c, ref, tol = 8) => c.every((v, i) => Math.abs(v - ref[i]) <= tol);

/** Boots the app with the welcome tour suppressed. */
async function boot(page) {
    await page.addInitScript(() => localStorage.setItem('grayscott.tour.v1', 'skipped'));
    await page.goto('/');
    await page.waitForFunction(() => window.__grayscott?.renderer?.captureNextFrame, null, { timeout: 20_000 });
}

function runFrames(page, n) {
    return page.evaluate((n) => new Promise((resolve) => {
        let seen = 0;
        const tick = () => (++seen >= n ? resolve() : requestAnimationFrame(tick));
        requestAnimationFrame(tick);
    }), n);
}

/** Captures a frame and returns an (n-1)-by-(n-1) grid of [r,g,b] samples. */
function sampleGrid(page, n = 10) {
    return page.evaluate(async (n) => {
        const cap = await window.__grayscott.renderer.captureNextFrame();
        const out = [];
        for (let j = 1; j < n; j++) {
            for (let i = 1; i < n; i++) {
                const x = Math.round((i / n) * cap.width);
                const y = Math.round((j / n) * cap.height);
                const o = (y * cap.width + x) * 4;
                out.push([cap.data[o], cap.data[o + 1], cap.data[o + 2]]);
            }
        }
        return out;
    }, n);
}

/** Captures a frame and samples the pixel at fractional position (fx, fy). */
function sampleAt(page, fx, fy) {
    return page.evaluate(async ({ fx, fy }) => {
        const cap = await window.__grayscott.renderer.captureNextFrame();
        const x = Math.min(cap.width - 1, Math.round(fx * cap.width));
        const y = Math.min(cap.height - 1, Math.round(fy * cap.height));
        const o = (y * cap.width + x) * 4;
        return [cap.data[o], cap.data[o + 1], cap.data[o + 2]];
    }, { fx, fy });
}

/** Pauses the sim, optionally clears the field, and paints one brush dot at (fx, fy). */
async function clearAndPaint(page, fx, fy, brushRadius, { clear = true } = {}) {
    await page.evaluate(({ brushRadius }) => {
        window.__grayscott.solver.paused = true;
        if (brushRadius) window.__grayscott.interaction.brushRadius = brushRadius;
    }, { brushRadius });
    if (clear) await page.click('#btn-clear');
    const box = await page.locator('#sim-canvas').boundingBox();
    const cx = box.x + box.width * fx;
    const cy = box.y + box.height * fy;
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.up();
    await runFrames(page, 2); // let a frame render with the paint applied
}

test('painted field renders non-uniform colormap colors', async ({ page }) => {
    await boot(page);
    // Paint onto the default seeded field — do NOT clear first. A cleared
    // field with a single blob collapses to v ≈ 0 within a few frames (the
    // blob's core starves: uv² burns u faster than diffusion replenishes it),
    // leaving a uniform field with nothing to sample.
    await clearAndPaint(page, 0.5, 0.5, 30, { clear: false });
    await page.evaluate(() => { window.__grayscott.solver.paused = false; });
    await runFrames(page, 30);
    const samples = await sampleGrid(page, 20);
    const unique = new Set(samples.map((c) => c.join(',')));
    // A black canvas (broken shader or empty LUT) collapses to a single color
    expect(unique.size).toBeGreaterThan(3);
    expect(samples.some((c) => near(c, LUT_ZERO))).toBe(true);
});

test('brush paint maps v=0.5 through the colormap LUT', async ({ page }) => {
    await boot(page);
    await clearAndPaint(page, 0.5, 0.5);
    expect(near(await sampleAt(page, 0.5, 0.5), LUT_MID)).toBe(true);
    expect(near(await sampleAt(page, 0.05, 0.05), LUT_ZERO)).toBe(true);
});

test('painted dot appears at the painted screen position', async ({ page }) => {
    await boot(page);
    await clearAndPaint(page, 0.25, 0.25);
    expect(near(await sampleAt(page, 0.25, 0.25), LUT_MID)).toBe(true);
    // Mirrored positions must stay background — guards X- and Y-flip regressions
    for (const [fx, fy] of [[0.25, 0.75], [0.75, 0.25], [0.75, 0.75]]) {
        expect(near(await sampleAt(page, fx, fy), LUT_ZERO)).toBe(true);
    }
});

test('resolution switch re-renders without GPU errors', async ({ page }) => {
    const pageErrors = [];
    const consoleErrors = [];
    page.on('pageerror', (e) => pageErrors.push(String(e)));
    // WebGPU validation failures surface as console errors, not exceptions.
    // 'Failed to load resource' is excluded: /favicon.ico 404s on every boot.
    page.on('console', (m) => {
        if (m.type() === 'error' && !m.text().includes('Failed to load resource')) {
            consoleErrors.push(m.text());
        }
    });

    await boot(page);
    for (const res of [256, 1024, 512]) {
        await page.click(`[data-res="${res}"]`);
        await page.waitForFunction((y) => window.__grayscott.solver.numY === y, res);
        await clearAndPaint(page, 0.5, 0.5);
        expect(near(await sampleAt(page, 0.5, 0.5), LUT_MID)).toBe(true);
    }
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
});

test('canvas backing store is decoupled from grid resolution', async ({ page }) => {
    await boot(page);
    const before = await page.evaluate(() => ({
        canvasW: window.__grayscott.renderer.canvas.width,
        numX: window.__grayscott.solver.numX,
        containerW: document.getElementById('canvas-container').clientWidth,
    }));
    expect(before.canvasW).not.toBe(before.numX);
    expect(before.canvasW).toBeGreaterThanOrEqual(before.containerW);

    // Switching grid resolution must not touch the canvas backing store
    await page.click('[data-res="256"]');
    await page.waitForFunction(() => window.__grayscott.solver.numY === 256);
    expect(await page.evaluate(() => window.__grayscott.renderer.canvas.width)).toBe(before.canvasW);
});

test('canvas follows the container on window resize', async ({ page }) => {
    await boot(page);
    await clearAndPaint(page, 0.5, 0.5);
    const w0 = await page.evaluate(() => window.__grayscott.renderer.canvas.width);
    await page.setViewportSize({ width: 900, height: 650 });
    // 150 ms debounce in main.js, so poll rather than assert immediately
    await page.waitForFunction((w) => window.__grayscott.renderer.canvas.width !== w, w0, { timeout: 5_000 });
    // Rendering still works at the new backing size (sim state is untouched)
    expect(near(await sampleAt(page, 0.5, 0.5), LUT_MID)).toBe(true);
});

test('captureNextFrame throws when a capture is already armed', async ({ page }) => {
    await boot(page);
    await expect(page.evaluate(() => {
        window.__grayscott.renderer.captureNextFrame();
        return window.__grayscott.renderer.captureNextFrame();
    })).rejects.toThrow('already armed');
});
