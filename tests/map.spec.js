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
