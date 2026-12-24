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

const state = (page) => page.evaluate(() => {
    const { solver, paramMap, interaction } = window.__grayscott;
    return { active: paramMap.active, mode: solver.params.mode, numX: solver.numX, numY: solver.numY,
             F: solver.params.F, k: solver.params.k, brush: interaction.enabled };
});
async function clickCanvas(page, fx, fy) {
    const box = await page.locator('#sim-canvas').boundingBox();
    await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
}

test('Map button enters and leaves map mode and restores the grid', async ({ page }) => {
    await boot(page);
    const before = await state(page);
    await page.click('#btn-map');
    const inMap = await state(page);
    expect(inMap).toMatchObject({ active: true, mode: 1, numY: 1024, brush: false });
    expect(inMap.numX % 8).toBe(0);
    await expect(page.locator('#btn-map')).toHaveClass(/active/);
    await page.click('#btn-map');
    expect(await state(page)).toMatchObject({ active: false, mode: 0, numX: before.numX, numY: before.numY, brush: true });
    await expect(page.locator('[data-preset="default"]')).toHaveClass(/active/);
});

test('the map forms: dead region on the right, uniform state on the upper left', async ({ page }) => {
    await boot(page);
    await page.click('#btn-map');
    await page.evaluate(() => { const g = window.__grayscott; g.ui.substepsPerFrame = 32; g.paramMap.reseedPerFrame = 0; });
    await runFrames(page, 300);
    expect(isBlack(await sampleAt(page, 0.97, 0.97))).toBe(true);
    expect((await sampleAt(page, 0.03, 0.03))[0]).toBeGreaterThan(100);
});

test('clicking a map point opens that F and k in the normal view', async ({ page }) => {
    await boot(page);
    const before = await state(page);
    await page.click('#btn-map');
    await clickCanvas(page, 0.5, 0.5);
    let s = await state(page);
    expect(s).toMatchObject({ active: false, mode: 0, numX: before.numX, numY: before.numY });
    expect(s.k).toBeCloseTo(0.053, 3);
    expect(s.F).toBeCloseTo(0.042, 3);
    await expect(page.locator('#val-f')).toHaveText('0.042');
    await expect(page.locator('[data-preset].active')).toHaveCount(0);
    // Off-centre click pins the orientation: F increases upward
    await page.click('#btn-map');
    await clickCanvas(page, 0.25, 0.25);
    s = await state(page);
    expect(s.k).toBeCloseTo(0.0455, 3);
    expect(s.F).toBeCloseTo(0.061, 3);
    // Reset keeps the opened F and k
    await page.keyboard.press('r');
    expect((await state(page)).F).toBeCloseTo(0.061, 3);
});

test('controls that do not apply are disabled in map mode', async ({ page }) => {
    await boot(page);
    await page.click('#btn-map');
    await expect(page.locator('#slider-f')).toBeDisabled();
    await expect(page.locator('#slider-k')).toBeDisabled();
    for (const b of await page.locator('[data-res]').all()) await expect(b).toBeDisabled();
    const before = await page.evaluate(() => window.__grayscott.paramMap.reseedCount);
    await page.keyboard.press('r');
    await page.keyboard.press('k');
    await page.keyboard.press('l');
    expect(await state(page)).toMatchObject({ active: true, mode: 1, numY: 1024 });
    expect(await page.evaluate(() => window.__grayscott.paramMap.reseedCount)).toBe(before + 1);
    await page.click('#btn-map');
    await expect(page.locator('#slider-f')).toBeEnabled();
    await expect(page.locator('[data-res="512"]')).toBeEnabled();
});

test('a preset button leaves the map and loads the preset', async ({ page }) => {
    await boot(page);
    const before = await state(page);
    await page.click('#btn-map');
    await page.click('[data-preset="mazes"]');
    const s = await state(page);
    expect(s).toMatchObject({ active: false, mode: 0, numX: before.numX, numY: before.numY });
    expect(s.F).toBeCloseTo(0.029, 6);
    await expect(page.locator('[data-preset="mazes"]')).toHaveClass(/active/);
    await expect(page.locator('#btn-map')).not.toHaveClass(/active/);
});

test('replaying the tour leaves the map', async ({ page }) => {
    await boot(page);
    await page.click('#btn-map');
    await page.click('#btn-guide');
    await page.click('#btn-replay-tour');
    expect((await state(page)).active).toBe(false);
});

test('F slider reaches the low-F regimes', async ({ page }) => {
    await boot(page);
    await expect(page.locator('#slider-f')).toHaveAttribute('min', '0.004');
});

test('map analytics events', async ({ page }) => {
    await page.addInitScript(() => {
        localStorage.setItem('grayscott.tour.v1', 'skipped');
        window.__umamiCalls = [];
        window.umami = { track: (n, p) => window.__umamiCalls.push([n, p]) };
    });
    await page.goto('/');
    await page.waitForFunction(() => window.__grayscott?.paramMap, null, { timeout: 20_000 });
    await page.click('#btn-map');
    await clickCanvas(page, 0.5, 0.5);
    const calls = await page.evaluate(() => window.__umamiCalls);
    expect(calls[0][0]).toBe('map-opened');
    expect(calls[1][0]).toBe('map-point-opened');
    expect(calls[1][1].k).toBeCloseTo(0.053, 3);
    expect(calls[1][1].F).toBeCloseTo(0.042, 3);
});

const mapWindow = (page) => page.evaluate(() => ({ ...window.__grayscott.paramMap.window }));
const overlayAlphaNear = (page, k, F) => page.evaluate(async ({ k, F }) => {
    const { fractionOf } = await import('./js/map-math.js');
    const c = document.getElementById('map-overlay');
    const { tx, ty } = fractionOf(window.__grayscott.paramMap.window, k, F);
    const x = Math.round(tx * c.width), y = Math.round((1 - ty) * c.height);
    const d = c.getContext('2d').getImageData(x - 4, y - 4, 9, 9).data;
    let max = 0;
    for (let i = 3; i < d.length; i += 4) max = Math.max(max, d[i]);
    return max;
}, { k, F });

test('overlay is visible only in map mode and draws the saddle-node curve in the right place', async ({ page }) => {
    await boot(page);
    await expect(page.locator('#map-overlay')).toBeHidden();
    await page.click('#btn-map');
    await expect(page.locator('#map-overlay')).toBeVisible();
    // Upper branch at F = 0.07: k = sqrt(F)/2 - F. No preset marker is near this point.
    expect(await overlayAlphaNear(page, Math.sqrt(0.07) / 2 - 0.07, 0.07)).toBeGreaterThan(0);
    // A point well inside the uniform region has nothing drawn on it
    expect(await overlayAlphaNear(page, 0.047, 0.06)).toBe(0);
    await page.click('#btn-map');
    await expect(page.locator('#map-overlay')).toBeHidden();
});

test('wheel zooms about the cursor and re-seeds once', async ({ page }) => {
    await boot(page);
    await page.click('#btn-map');
    const box = await page.locator('#sim-canvas').boundingBox();
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
    const seeds = await page.evaluate(() => window.__grayscott.paramMap.reseedCount);
    for (let n = 0; n < 3; n++) await page.mouse.wheel(0, -200);
    await runFrames(page, 3); // wheel events are delivered asynchronously
    const w = await mapWindow(page);
    expect(w.kMax - w.kMin).toBeLessThan(0.03);
    expect((w.kMin + w.kMax) / 2).toBeCloseTo(0.053, 4);
    expect((w.fMin + w.fMax) / 2).toBeCloseTo(0.042, 4);
    expect(await page.evaluate(() => window.__grayscott.solver.params.kMin)).toBeCloseTo(w.kMin, 9);
    await page.waitForTimeout(600);
    expect(await page.evaluate(() => window.__grayscott.paramMap.reseedCount)).toBe(seeds + 1);
    // Zoom limits
    for (let n = 0; n < 60; n++) await page.mouse.wheel(0, -500);
    await runFrames(page, 3);
    const tiny = await mapWindow(page);
    expect(tiny.kMax - tiny.kMin).toBeCloseTo(0.04 / 16, 9);
    for (let n = 0; n < 60; n++) await page.mouse.wheel(0, 500);
    await runFrames(page, 3);
    const full = await mapWindow(page);
    expect(full.kMin).toBeCloseTo(0.03, 9);
    expect(full.kMax).toBeCloseTo(0.07, 9);
});

test('dragging pans the map and does not open a regime', async ({ page }) => {
    await boot(page);
    await page.click('#btn-map');
    const box = await page.locator('#sim-canvas').boundingBox();
    const y = box.y + box.height * 0.5;
    await page.mouse.move(box.x + box.width * 0.5, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.6, y, { steps: 5 });
    await page.mouse.up();
    const w = await mapWindow(page);
    expect(w.kMin).toBeCloseTo(0.035, 3);
    expect(w.kMax).toBeCloseTo(0.065, 3);
    expect((await state(page)).active).toBe(true);
    // A drag that comes back to its start is still a drag
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.7, y, { steps: 5 });
    await page.mouse.move(box.x + box.width * 0.6, y, { steps: 5 });
    await page.mouse.up();
    expect((await state(page)).active).toBe(true);
});

test('click mapping survives a browser resize', async ({ page }) => {
    await boot(page);
    await page.click('#btn-map');
    await page.setViewportSize({ width: 900, height: 700 });
    await runFrames(page, 20);
    await clickCanvas(page, 0.5, 0.5);
    const s = await state(page);
    expect(s.k).toBeCloseTo(0.053, 3);
    expect(s.F).toBeCloseTo(0.042, 3);
});

test('overlay draws without errors where the curves do not exist (k > 1/16)', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await boot(page);
    await page.click('#btn-map');
    await page.evaluate(() => window.__grayscott.paramMap.setWindow({ kMin: 0.064, kMax: 0.0665, fMin: 0.02, fMax: 0.03 }));
    const box = await page.locator('#sim-canvas').boundingBox();
    await page.mouse.move(box.x + 50, box.y + 50);
    await runFrames(page, 5);
    expect(errors).toEqual([]);
    await expect(page.locator('#map-overlay')).toBeVisible();
});

test('the Map button and the hint say what to do', async ({ page }) => {
    await boot(page);
    await expect(page.locator('#btn-map')).toHaveText('Map of all patterns');
    await expect(page.locator('#map-hint')).toBeHidden();
    await page.click('#btn-map');
    await expect(page.locator('#btn-map')).toHaveText('Close map');
    await expect(page.locator('#map-hint')).toBeVisible();
    await expect(page.locator('#map-hint')).toContainText('Click one to open it');
    await page.click('#btn-map');
    await expect(page.locator('#btn-map')).toHaveText('Map of all patterns');
    await expect(page.locator('#map-hint')).toBeHidden();
});

test('guide explains the parameter map', async ({ page }) => {
    await boot(page);
    await page.click('#btn-guide');
    const section = page.locator('.guide-section', { hasText: 'Parameter Map' });
    await section.locator('.guide-section-header').click();
    await expect(section).toHaveClass(/guide-section-open/);
    await expect(section).toContainText('saddle-node');
    await expect(section).toContainText('Hopf');
});

test('leaving the map cancels the pending re-seed', async ({ page }) => {
    await boot(page);
    await page.click('#btn-map');
    const box = await page.locator('#sim-canvas').boundingBox();
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
    const seeds = await page.evaluate(() => window.__grayscott.paramMap.reseedCount);
    const before = await mapWindow(page);
    await page.mouse.wheel(0, -200);
    await runFrames(page, 3); // wheel events are delivered asynchronously
    expect(await mapWindow(page)).not.toEqual(before); // so a re-seed is pending
    await clickCanvas(page, 0.5, 0.5);
    await page.waitForTimeout(600);
    expect((await state(page)).active).toBe(false);
    expect(await page.evaluate(() => window.__grayscott.paramMap.reseedCount)).toBe(seeds);
});
