import { test, expect } from '@playwright/test';

const isBlack = (c) => c.every((v) => v <= 8);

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

/** Pixel at fractional position (fx from left, fy from top). */
function sampleAt(page, fx, fy) {
    return page.evaluate(async ({ fx, fy }) => {
        const cap = await window.__grayscott.renderer.captureNextFrame();
        const x = Math.min(cap.width - 1, Math.round(fx * cap.width));
        const y = Math.min(cap.height - 1, Math.round(fy * cap.height));
        const o = (y * cap.width + x) * 4;
        return [cap.data[o], cap.data[o + 1], cap.data[o + 2]];
    }, { fx, fy });
}

/** Writes u and v to all four buffers. `maxColumn` limits the seeded region to columns i < maxColumn. */
function seedColumns(page, maxColumn, uVal, vVal) {
    return page.evaluate(({ maxColumn, uVal, vVal }) => {
        const { solver, device } = window.__grayscott;
        const { numX, numY } = solver;
        const u = new Float32Array(numX * numY).fill(1);
        const v = new Float32Array(numX * numY);
        const n = Math.min(maxColumn, numX) * numY;
        u.fill(uVal, 0, n);
        v.fill(vVal, 0, n);
        solver.resetFlipState();
        for (const [b, d] of [[solver.u, u], [solver.uNew, u], [solver.v, v], [solver.vNew, v]]) device.queue.writeBuffer(b, 0, d);
    }, { maxColumn, uVal, vVal });
}

test('map mode: F and k vary with position', async ({ page }) => {
    await boot(page);
    await page.evaluate(() => {
        const g = window.__grayscott;
        g.ui.substepsPerFrame = 32;
        g.solver.setParams({ mode: 1, kMin: 0.038, kMax: 0.068, fMin: 0.004, fMax: 0.08 });
    });
    await seedColumns(page, Infinity, 0.5, 0.25);
    await runFrames(page, 300);
    // bottom-right: k ≈ 0.067, F ≈ 0.006 — the pattern dies
    expect(isBlack(await sampleAt(page, 0.97, 0.97))).toBe(true);
    // top-left: k ≈ 0.039, F ≈ 0.078 — the uniform V-rich state survives
    expect((await sampleAt(page, 0.03, 0.03))[0]).toBeGreaterThan(100);
});

test('uniform mode still wraps periodically at the left and right edges', async ({ page }) => {
    await boot(page);
    await page.evaluate(() => { window.__grayscott.solver.paused = true; });
    await seedColumns(page, 6, 0.5, 0.5);
    await page.click('#btn-step');
    await runFrames(page, 2);
    expect(isBlack(await sampleAt(page, 0.999, 0.5))).toBe(false);
});

test('map mode does not wrap: the left edge does not leak into the right edge', async ({ page }) => {
    await boot(page);
    await page.evaluate(() => {
        const g = window.__grayscott;
        g.solver.paused = true;
        g.solver.setParams({ mode: 1 });
    });
    await seedColumns(page, 6, 0.5, 0.5);
    await page.click('#btn-step');
    await runFrames(page, 2);
    expect(isBlack(await sampleAt(page, 0.999, 0.5))).toBe(true);
});

const math = (page, fn, ...args) => page.evaluate(async ({ fn, args }) => {
    const m = await import('./js/map-math.js');
    return typeof m[fn] === 'function' ? m[fn](...args) : m[fn];
}, { fn, args });

test('map-math: curve formulas', async ({ page }) => {
    await boot(page);
    // Both branches of the saddle-node curve pass through k = 0.06 (at F = 0.04 and F = 0.09)
    expect(await math(page, 'saddleNodeK', 0.04)).toBeCloseTo(0.06, 9);
    expect(await math(page, 'saddleNodeK', 0.09)).toBeCloseTo(0.06, 9);
    expect(await math(page, 'hopfF', 0.03)).toBeCloseTo(0.008604, 6);
    // The two curves meet at the Takens-Bogdanov point k = F = 1/16
    expect(await math(page, 'saddleNodeK', 1 / 16)).toBeCloseTo(1 / 16, 9);
    expect(await math(page, 'hopfF', 1 / 16)).toBeCloseTo(1 / 16, 9);
    expect(await page.evaluate(async () => Number.isNaN((await import('./js/map-math.js')).hopfF(0.065)))).toBe(true);
});

test('map-math: paramsAt and fractionOf are inverses', async ({ page }) => {
    await boot(page);
    const win = await math(page, 'MAP_DEFAULT_WINDOW');
    const p = await math(page, 'paramsAt', win, 0.5, 0.5);
    expect(p.k).toBeCloseTo(0.053, 9);
    expect(p.F).toBeCloseTo(0.042, 9);
    const f = await math(page, 'fractionOf', win, 0.0455, 0.061);
    expect(f.tx).toBeCloseTo(0.25, 9);
    expect(f.ty).toBeCloseTo(0.75, 9);
});

test('map-math: zoom keeps the cursor point fixed and respects the limits', async ({ page }) => {
    await boot(page);
    const win = await math(page, 'MAP_DEFAULT_WINDOW');
    const ext = await math(page, 'MAP_EXTENT');
    const z = await math(page, 'zoomWindow', win, 0.25, 0.75, 0.5);
    expect(z.kMax - z.kMin).toBeCloseTo(0.015, 9);
    expect(z.fMax - z.fMin).toBeCloseTo(0.038, 9);
    const before = await math(page, 'paramsAt', win, 0.25, 0.75);
    const after = await math(page, 'paramsAt', z, 0.25, 0.75);
    expect(after.k).toBeCloseTo(before.k, 9);
    expect(after.F).toBeCloseTo(before.F, 9);
    // Extreme zoom in, cursor in a corner
    const tiny = await math(page, 'zoomWindow', win, 1, 1, 1e-9);
    expect(tiny.kMax - tiny.kMin).toBeCloseTo(0.04 / 16, 9);
    expect(tiny.fMax - tiny.fMin).toBeCloseTo(0.076 / 16, 9);
    expect(tiny.kMax).toBeLessThanOrEqual(ext.kMax + 1e-12);
    expect(tiny.fMax).toBeLessThanOrEqual(ext.fMax + 1e-12);
    // Extreme zoom out lands exactly on the extent
    const huge = await math(page, 'zoomWindow', win, 0, 0, 1e9);
    for (const key of ['kMin', 'kMax', 'fMin', 'fMax']) expect(huge[key]).toBeCloseTo(ext[key], 9);
});

test('map-math: pan follows the pointer and stops at the extent', async ({ page }) => {
    await boot(page);
    const win = await math(page, 'MAP_DEFAULT_WINDOW');
    const p = await math(page, 'panWindow', win, 0.1, 0);
    expect(p.kMin).toBeCloseTo(0.035, 9);
    expect(p.kMax).toBeCloseTo(0.065, 9);
    const far = await math(page, 'panWindow', win, 5, 5);
    expect(far.kMin).toBeCloseTo(0.03, 9);
    expect(far.kMax).toBeCloseTo(0.06, 9);
    expect(far.fMin).toBeCloseTo(0.004, 9);
    expect(far.fMax).toBeCloseTo(0.08, 9);
});
