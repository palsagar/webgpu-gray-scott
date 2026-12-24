import { test, expect } from '@playwright/test';

/**
 * Onboarding tour.
 *
 * The Tour engine is step-agnostic — steps are injected — so most tests drive
 * tiny custom step arrays via `startTour`. The real 5-step STEPS script gets
 * its own walkthrough test.
 */

test.beforeEach(async ({ page }) => {
  // Seed 'done' so the welcome gate stays out of the way of engine tests.
  // Each Playwright test gets a fresh context, so the seed never leaks
  // between tests; startTour/startRealTour clear it again so flag assertions
  // stay meaningful.
  await page.addInitScript(() => {
    try { localStorage.setItem('grayscott.tour.v1', 'done'); } catch (e) {}
  });
  await page.goto('/');
  await page.waitForFunction(() => window.__grayscott?.solver, null, { timeout: 20_000 });
});

/** Instantiate and start a Tour in the page with a custom step array. */
async function startTour(page, steps) {
  await page.evaluate(async (steps) => {
    const { Tour } = await import('./js/tour.js');
    const { ui, interaction, solver } = window.__grayscott;
    window.__testTour = new Tour({ ui, interaction, solver, steps });
    window.__testTour.start();
  }, steps);
  // Clear the beforeEach seed so the test's own flag writes are what gets asserted.
  await page.evaluate(() => localStorage.removeItem('grayscott.tour.v1'));
}

test('read steps render the overlay, navigate with Next/Back, and tear down on Escape', async ({ page }) => {
  await startTour(page, [
    { target: null, title: 'Step one', body: 'Centered intro.' },
    { target: '#colorbar', title: 'Step two', body: 'Targeted at the colorbar.' },
  ]);

  await expect(page.locator('.tour-dim')).toHaveCount(4);
  await expect(page.locator('.tour-ring')).toHaveCount(1);
  await expect(page.locator('.tour-tooltip')).toHaveCount(1);
  await expect(page.locator('.tour-title')).toHaveText('Step one');
  await expect(page.locator('.tour-counter')).toHaveText('1 / 2');

  await page.locator('.tour-footer .tour-btn-primary').click(); // Next
  await expect(page.locator('.tour-counter')).toHaveText('2 / 2');
  await expect(page.locator('.tour-title')).toHaveText('Step two');

  await page.locator('.tour-footer .tour-btn-secondary').click(); // Back
  await expect(page.locator('.tour-counter')).toHaveText('1 / 2');

  await page.keyboard.press('Escape');
  await expect(page.locator('.tour-dim')).toHaveCount(0);
  await expect(page.locator('.tour-tooltip')).toHaveCount(0);
  const flag = await page.evaluate(() => localStorage.getItem('grayscott.tour.v1'));
  expect(flag).toBe('skipped');
});

test('the dim rects block the page while the hole passes events to the target', async ({ page }) => {
  await startTour(page, [
    { target: '#colorbar', title: 'Only step', body: 'Targeted.' },
  ]);

  const probe = await page.evaluate(() => {
    const dim = document.querySelector('.tour-dim-top');
    const dr = dim.getBoundingClientRect();
    const atDim = document.elementFromPoint(dr.left + dr.width / 2, dr.top + dr.height / 2);
    const cb = document.getElementById('colorbar');
    const cr = cb.getBoundingClientRect();
    const atHole = document.elementFromPoint(cr.left + cr.width / 2, cr.top + cr.height / 2);
    return {
      dimBlocked: atDim?.classList.contains('tour-dim') ?? false,
      holeOpen: atHole === cb || cb.contains(atHole),
    };
  });
  expect(probe.dimBlocked).toBe(true);
  expect(probe.holeOpen).toBe(true);
});

test('a click do-it step has no Next button and advances when the target is clicked', async ({ page }) => {
  await startTour(page, [
    { target: '#btn-play', title: 'Pause it', body: 'Click Pause.', action: { type: 'click' } },
    { target: null, title: 'Done', body: 'Finished.' },
  ]);

  await expect(page.locator('.tour-footer .tour-btn-primary')).toHaveCount(0); // do-it: no Next
  await expect(page.locator('.tour-ring')).toHaveClass(/tour-pulse/);

  await page.click('#btn-play'); // through the hole — must reach the app
  await page.waitForFunction(() => window.__testTour.stepIndex === 1);
  const paused = await page.evaluate(() => window.__grayscott.solver.paused);
  expect(paused).toBe(true);
});

test('a drag do-it step advances on a canvas drag but not on a click', async ({ page }) => {
  await startTour(page, [
    { target: '#sim-canvas', title: 'Drag', body: 'Drag on the field.', action: { type: 'drag' } },
    { target: null, title: 'Done', body: 'Finished.' },
  ]);

  const box = await page.locator('#sim-canvas').boundingBox();
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;

  // A bare click (down/up, no travel) must NOT advance.
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.up();
  expect(await page.evaluate(() => window.__testTour.stepIndex)).toBe(0);

  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 60, cy + 30, { steps: 4 });
  await page.mouse.up();
  await page.waitForFunction(() => window.__testTour.stepIndex === 1);
});

test('drag do-it step advances even if the pointer leaves the canvas mid-drag', async ({ page }) => {
  await startTour(page, [
    { target: '#sim-canvas', title: 'Drag', body: 'Drag on the field.', action: { type: 'drag' } },
    { target: null, title: 'Done', body: 'Finished.' },
  ]);

  const box = await page.locator('#sim-canvas').boundingBox();
  // Start close to the right edge so a fast flick exits the canvas before
  // enough pointermove events would have accumulated inside the element.
  const startX = box.x + box.width - 3;
  const startY = box.y + box.height / 2;

  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + 40, startY + 30, { steps: 2 });
  await page.mouse.up();
  await page.waitForFunction(() => window.__testTour.stepIndex === 1);
});

test('drag step ignores non-left pointer buttons', async ({ page }) => {
  await startTour(page, [
    { target: '#sim-canvas', title: 'Drag', body: 'Drag on the field.', action: { type: 'drag' } },
    { target: null, title: 'Done', body: 'Finished.' },
  ]);

  const box = await page.locator('#sim-canvas').boundingBox();
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;

  // Right-button drag must not advance.
  await page.mouse.move(cx, cy);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(cx + 60, cy + 30, { steps: 4 });
  await page.mouse.up({ button: 'right' });
  expect(await page.evaluate(() => window.__testTour.stepIndex)).toBe(0);

  // Normal left-button drag should advance.
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 60, cy + 30, { steps: 4 });
  await page.mouse.up();
  await page.waitForFunction(() => window.__testTour.stepIndex === 1);
});

test('missing-target action step renders a primary button and advances on click', async ({ page }) => {
  await startTour(page, [
    { target: '#no-such-element', title: 'Ghost action', body: 'Target is missing.', action: { type: 'click' } },
    { target: null, title: 'Step 2', body: 'Done.' },
  ]);

  await expect(page.locator('.tour-footer .tour-btn-primary')).toHaveCount(1);
  await page.locator('.tour-footer .tour-btn-primary').click();
  await page.waitForFunction(() => window.__testTour.stepIndex === 1);
});

test('a missing target falls back to centered placement and stays advanceable', async ({ page }) => {
  await startTour(page, [
    { target: '#no-such-element', title: 'Ghost', body: 'Nowhere to point.' },
  ]);
  await expect(page.locator('.tour-tooltip')).toBeVisible();
  await expect(page.locator('.tour-ring')).toBeHidden();
  await page.locator('.tour-footer .tour-btn-primary').click(); // Done — single read step ends the tour
  expect(await page.evaluate(() => localStorage.getItem('grayscott.tour.v1'))).toBe('done');
});


/** Start a tour with the real 5-step STEPS script. */
async function startRealTour(page) {
  await page.evaluate(async () => {
    const { Tour, STEPS } = await import('./js/tour.js');
    const { ui, interaction, solver } = window.__grayscott;
    window.__testTour = new Tour({ ui, interaction, solver, steps: STEPS });
    window.__testTour.start();
  });
  // Clear the beforeEach seed so the test's own flag writes are what gets asserted.
  await page.evaluate(() => localStorage.removeItem('grayscott.tour.v1'));
}

/** Perform the gesture the current do-it step asks for. */
async function performCurrentAction(page) {
  const idx = await page.evaluate(() => window.__testTour.stepIndex);
  const box = await page.locator('#sim-canvas').boundingBox();
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  switch (idx) {
    case 0: // paint (drag)
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      await page.mouse.move(cx + 60, cy + 30, { steps: 4 });
      await page.mouse.up();
      break;
    case 1: // switch preset to Mazes
      await page.click('[data-preset="mazes"]');
      break;
    case 2: // open the map
      await page.click('#btn-map');
      break;
    case 3: // open the point at the centre of the map
      await page.mouse.click(cx, cy);
      break;
    default:
      throw new Error(`step ${idx} is not a do-it step`);
  }
  await page.waitForFunction((i) => window.__testTour.stepIndex === i + 1, idx);
}

test('the full STEPS walkthrough ends on the pattern opened from the map', async ({ page }) => {
  await startRealTour(page);
  await expect(page.locator('.tour-counter')).toHaveText('1 / 5');

  for (let guard = 0; guard < 5; guard++) {
    const done = await page.evaluate(() => !window.__testTour.active);
    if (done) break;
    // On the map step the tour's tooltip replaces the map hint line.
    if (await page.evaluate(() => window.__testTour.stepIndex) === 3) {
      await expect(page.locator('#map-hint')).toBeHidden();
      await expect(page.locator('#btn-map')).toHaveText('Close map');
    }
    const hasNext = await page.locator('.tour-footer .tour-btn-primary').count();
    if (hasNext) await page.locator('.tour-footer .tour-btn-primary').click();
    else await performCurrentAction(page);
    // Do-it steps may trigger GPU work (preset load); give the loop a beat.
    await page.waitForTimeout(100);
  }

  expect(await page.evaluate(() => window.__testTour.active)).toBe(false);
  await expect(page.locator('.tour-tooltip')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('grayscott.tour.v1'))).toBe('done');

  // Finishing keeps what the visitor opened: the map is closed, no preset is
  // active, and F and k are those of the clicked point (the map's centre).
  const state = await page.evaluate(() => ({
    mapActive: window.__grayscott.paramMap.active,
    activePresets: document.querySelectorAll('[data-preset].active').length,
    res: document.querySelector('[data-res].active')?.dataset.res,
    paused: window.__grayscott.solver.paused,
    F: window.__grayscott.solver.params.F,
    k: window.__grayscott.solver.params.k,
  }));
  expect(state).toMatchObject({ mapActive: false, activePresets: 0, res: '512', paused: false });
  expect(state.F).toBeCloseTo(0.042, 3);
  expect(state.k).toBeCloseTo(0.053, 3);
});

test('Back onto a map step opens or closes the map to match what the step describes', async ({ page }) => {
  await startRealTour(page);
  for (let i = 0; i < 4; i++) await performCurrentAction(page); // → closing card (index 4)

  const back = page.locator('.tour-footer .tour-btn-secondary');
  const state = () => page.evaluate(() => ({
    step: window.__testTour.stepIndex,
    mapActive: window.__grayscott.paramMap.active,
    F: window.__grayscott.solver.params.F,
    k: window.__grayscott.solver.params.k,
  }));

  // Back to "Pick a point": the map is open again.
  await back.click();
  expect(await state()).toMatchObject({ step: 3, mapActive: true });
  await expect(page.locator('#btn-map')).toHaveText('Close map');

  // Another point of the map advances the tour and opens that point's F and k.
  const box = await page.locator('#sim-canvas').boundingBox();
  await page.mouse.click(box.x + box.width * 0.25, box.y + box.height * 0.25);
  const opened = await state();
  expect(opened).toMatchObject({ step: 4, mapActive: false });
  expect(opened.F).toBeCloseTo(0.061, 3);
  expect(opened.k).toBeCloseTo(0.0455, 3);

  // Back twice to "Open it": the map is closed, so one click opens it and advances.
  await back.click();
  await back.click();
  expect(await state()).toMatchObject({ step: 2, mapActive: false });
  await expect(page.locator('#btn-map')).toHaveText('Map of all patterns');
  await page.click('#btn-map');
  expect(await state()).toMatchObject({ step: 3, mapActive: true });
});

test('onEnter fires when a step is entered by Next and again when it is re-entered by Back', async ({ page }) => {
  await page.evaluate(async () => {
    const { Tour } = await import('./js/tour.js');
    const { ui, interaction, solver } = window.__grayscott;
    window.__onEnterCalls = 0;
    const steps = [
      { target: null, title: 'Step 1', body: 'Intro.' },
      { target: null, title: 'Step 2', body: 'Enter me.', onEnter: () => { window.__onEnterCalls++; } },
      { target: null, title: 'Step 3', body: 'Done.' },
    ];
    window.__testTour = new Tour({ ui, interaction, solver, steps });
    window.__testTour.start();
  });
  expect(await page.evaluate(() => window.__onEnterCalls)).toBe(0);

  await page.locator('.tour-footer .tour-btn-primary').click(); // step 1 → 2
  expect(await page.evaluate(() => window.__onEnterCalls)).toBe(1);

  await page.locator('.tour-footer .tour-btn-primary').click(); // step 2 → 3
  await page.locator('.tour-footer .tour-btn-secondary').click(); // Back: step 3 → 2
  expect(await page.evaluate(() => window.__testTour.stepIndex)).toBe(1);
  expect(await page.evaluate(() => window.__onEnterCalls)).toBe(2);
});

test('skip mid-tour resets state and writes the skipped flag', async ({ page }) => {
  await startRealTour(page);
  await performCurrentAction(page);                  // drag → step 2
  await performCurrentAction(page);                  // → step 3 (preset now mazes)
  await page.keyboard.press('Escape');

  expect(await page.evaluate(() => window.__testTour.active)).toBe(false);
  expect(await page.evaluate(() => localStorage.getItem('grayscott.tour.v1'))).toBe('skipped');
  const clean = await page.evaluate(() => ({
    preset: document.querySelector('.preset-btn.active')?.dataset.preset,
    res: document.querySelector('[data-res].active')?.dataset.res,
  }));
  expect(clean).toEqual({ preset: 'default', res: '512' });
});

test('onLeave fires on Escape-triggered tour exit', async ({ page }) => {
  await page.evaluate(async () => {
    const { Tour } = await import('./js/tour.js');
    const { ui, interaction, solver } = window.__grayscott;
    window.__onLeaveCalls = 0;
    window.__onLeaveActionTornDown = null;
    window.__onLeavePreset = null;
    const steps = [
      { target: null, title: 'Step 1', body: 'Intro.' },
      {
        target: '#btn-play',
        title: 'Step 2',
        body: 'Exit me.',
        action: { type: 'click' },
        onLeave: (ctx) => {
          window.__onLeaveCalls = (window.__onLeaveCalls || 0) + 1;
          window.__onLeaveActionTornDown = window.__testTour._teardownAction === null;
          window.__onLeavePreset = document.querySelector('.preset-btn.active')?.dataset.preset;
        },
      },
    ];
    window.__testTour = new Tour({ ui, interaction, solver, steps });
    window.__testTour.start();
  });
  await page.evaluate(() => localStorage.removeItem('grayscott.tour.v1'));

  await page.locator('.tour-footer .tour-btn-primary').click(); // step 1 → 2
  // Dirty app state via a real click path while the tour overlay is up.
  await page.evaluate(() => {
    document.querySelector('[data-preset="mazes"]').click();
  });
  expect(await page.evaluate(() => typeof window.__testTour._teardownAction === 'function')).toBe(true);
  await page.keyboard.press('Escape');

  expect(await page.evaluate(() => window.__onLeaveCalls)).toBe(1);
  expect(await page.evaluate(() => window.__onLeaveActionTornDown)).toBe(true);
  expect(await page.evaluate(() => window.__onLeavePreset)).toBe('mazes');
  expect(await page.evaluate(() => document.querySelector('.preset-btn.active')?.dataset.preset)).toBe('default');
  expect(await page.evaluate(() => localStorage.getItem('grayscott.tour.v1'))).toBe('skipped');
});

test('first visit shows the welcome and Take the Tour starts the tour', async ({ page }) => {
  // Undo the beforeEach seed before navigating, so the gate sees no flag.
  // Init scripts re-run on every navigation, in the order added.
  await page.addInitScript(() => {
    try { localStorage.removeItem('grayscott.tour.v1'); } catch (e) {}
  });
  await page.goto('/');
  await page.waitForFunction(() => window.__grayscott?.solver, null, { timeout: 20_000 });

  await expect(page.locator('#welcome-overlay')).toBeVisible();
  await expect(page.locator('#start-tour-btn')).toBeVisible();

  await page.click('#start-tour-btn');
  await page.waitForFunction(() => window.__grayscott.tour?.active === true);
  expect(await page.evaluate(() => window.__grayscott.tour.stepIndex)).toBe(0);
  await expect(page.locator('#welcome-overlay')).toBeHidden();
});

test('a seeded flag suppresses the welcome entirely', async ({ page }) => {
  await page.addInitScript(() => {
    try { localStorage.setItem('grayscott.tour.v1', 'done'); } catch (e) {}
  });
  await page.goto('/');
  await page.waitForFunction(() => window.__grayscott?.solver, null, { timeout: 20_000 });

  await expect(page.locator('#welcome-overlay')).toBeHidden();
  expect(await page.evaluate(() => window.__grayscott.tour?.active ?? false)).toBe(false);
});

test('Explore on my own writes the flag and dismisses without starting the tour', async ({ page }) => {
  await page.addInitScript(() => {
    try { localStorage.removeItem('grayscott.tour.v1'); } catch (e) {}
  });
  await page.goto('/');
  await page.waitForFunction(() => window.__grayscott?.solver, null, { timeout: 20_000 });

  await page.click('#start-sim-btn');
  await expect(page.locator('#welcome-overlay')).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('grayscott.tour.v1'))).toBe('skipped');
  expect(await page.evaluate(() => window.__grayscott.tour?.active ?? false)).toBe(false);
});

test('starting the tour from the guide on a first visit dismisses the welcome card', async ({ page }) => {
  await page.addInitScript(() => {
    try { localStorage.removeItem('grayscott.tour.v1'); } catch (e) {}
  });
  await page.goto('/');
  await page.waitForFunction(() => window.__grayscott?.solver, null, { timeout: 20_000 });
  await expect(page.locator('#welcome-overlay')).toBeVisible();

  await page.click('#btn-guide');
  await page.click('#btn-replay-tour');
  await page.waitForFunction(() => window.__grayscott.tour?.active === true);
  await expect(page.locator('#welcome-overlay')).toBeHidden();

  await page.keyboard.press('Escape');
  await page.waitForFunction(() => window.__grayscott.tour.active === false);
  await expect(page.locator('#welcome-overlay')).toBeHidden();
});

test('Replay the Tour from the guide restarts from step 1 on a clean state', async ({ page }) => {
  await page.addInitScript(() => {
    try { localStorage.setItem('grayscott.tour.v1', 'done'); } catch (e) {}
  });
  await page.goto('/');
  await page.waitForFunction(() => window.__grayscott?.solver, null, { timeout: 20_000 });

  // Dirty the state: switch preset, then open the guide and replay.
  await page.click('[data-preset="mazes"]');
  await page.click('#btn-guide');
  await expect(page.locator('#guide-overlay')).toHaveClass(/guide-visible/);
  await page.click('#btn-replay-tour');

  await page.waitForFunction(() => window.__grayscott.tour?.active === true);
  expect(await page.evaluate(() => window.__grayscott.tour.stepIndex)).toBe(0);
  // Guide closed by start(); state reset by start().
  await expect(page.locator('#guide-overlay')).not.toHaveClass(/guide-visible/);
  const preset = await page.evaluate(() => document.querySelector('.preset-btn.active')?.dataset.preset);
  expect(preset).toBe('default');
});

test('keyboard shortcuts are gated while the tour is active', async ({ page }) => {
  await page.addInitScript(() => {
    try { localStorage.setItem('grayscott.tour.v1', 'done'); } catch (e) {}
  });
  await page.goto('/');
  await page.waitForFunction(() => window.__grayscott?.solver, null, { timeout: 20_000 });

  await page.click('#btn-guide');
  await page.click('#btn-replay-tour');
  await page.waitForFunction(() => window.__grayscott.tour?.active === true);

  await page.keyboard.press('p');
  expect(await page.evaluate(() => window.__grayscott.solver.paused)).toBe(false);

  await page.keyboard.press('Escape'); // end tour (flag: skipped)
  await page.waitForFunction(() => window.__grayscott.tour.active === false);
  await page.keyboard.press('p');
  expect(await page.evaluate(() => window.__grayscott.solver.paused)).toBe(true);
});

test('prefers-reduced-motion disables overlay transitions', async ({ page }) => {
  await page.addInitScript(() => {
    try { localStorage.removeItem('grayscott.tour.v1'); } catch (e) {}
  });
  await page.goto('/');
  await page.waitForFunction(() => window.__grayscott?.solver, null, { timeout: 20_000 });
  await page.emulateMedia({ reducedMotion: 'reduce' });

  await page.click('#start-sim-btn');
  await expect(page.locator('#welcome-overlay')).toBeHidden();

  await startTour(page, [
    { target: '#btn-play', title: 'Step 1', body: 'An action step so the ring pulses.', action: { type: 'click' } },
    { target: null, title: 'Step 2', body: 'Done.' },
  ]);

  const styles = await page.evaluate(() => ({
    welcomeTransition: getComputedStyle(document.getElementById('welcome-overlay')).transitionDuration,
    guideTransition: getComputedStyle(document.getElementById('guide-overlay')).transitionDuration,
    pulseAnimation: getComputedStyle(document.querySelector('.tour-ring.tour-pulse')).animationName,
  }));

  expect(styles.welcomeTransition).toBe('0s');
  expect(styles.guideTransition).toBe('0s');
  expect(styles.pulseAnimation).toBe('none');
});

// ── Challenge-review regression tests ─────────────────────────────────────

test('fatal boot path hides the welcome overlay', async ({ page }) => {
  // Real-path stub: force requestDevice to reject so init().catch runs.
  await page.addInitScript(() => {
    try { localStorage.removeItem('grayscott.tour.v1'); } catch (e) {}
  });
  await page.addInitScript(() => {
    GPUAdapter.prototype.requestDevice = async function () {
      throw new Error('injected device failure');
    };
  });
  await page.goto('/');

  await expect(page.locator('#welcome-overlay')).toHaveCSS('display', 'none');
});

test('skipping restores the default resolution tier after a hole click changes it', async ({ page }) => {
  await startTour(page, [
    { target: '.resolution-picker', title: 'Grid', body: 'A read step whose hole exposes the picker.' },
    { target: null, title: 'Step 2', body: 'Done.' },
  ]);

  // Click a lower resolution through the spotlight hole while the overlay is up.
  await page.click('[data-res="256"]');
  await expect(page.locator('[data-res="256"]')).toHaveClass(/active/);

  await page.keyboard.press('Escape');

  await expect(page.locator('.tour-tooltip')).toHaveCount(0);
  const state = await page.evaluate(() => ({
    preset: document.querySelector('.preset-btn.active')?.dataset.preset,
    res: document.querySelector('[data-res].active')?.dataset.res,
  }));
  expect(state.preset).toBe('default');
  expect(state.res).toBe('512');
});

test('the welcome card leaves the field uncovered and the first press on the field dismisses it', async ({ page }) => {
  await page.addInitScript(() => {
    try { localStorage.removeItem('grayscott.tour.v1'); } catch (e) {}
  });
  await page.goto('/');
  await page.waitForFunction(() => window.__grayscott?.solver, null, { timeout: 20_000 });
  await expect(page.locator('#welcome-modal')).toBeVisible();

  // The card covers a corner only: the centre of the field still receives the pointer.
  const hit = await page.evaluate(() => {
    const r = document.getElementById('sim-canvas').getBoundingClientRect();
    return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.id;
  });
  expect(hit).toBe('sim-canvas');
  const card = await page.locator('#welcome-modal').boundingBox();
  const field = await page.locator('#sim-canvas').boundingBox();
  expect(card.width * card.height).toBeLessThan(0.2 * field.width * field.height);

  // Painting on the field counts as "Explore on my own".
  const cx = field.x + field.width / 2, cy = field.y + field.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 60, cy + 30, { steps: 4 });
  await page.mouse.up();
  await expect(page.locator('#welcome-overlay')).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('grayscott.tour.v1'))).toBe('skipped');
  expect(await page.evaluate(() => window.__grayscott.tour.active)).toBe(false);
});
