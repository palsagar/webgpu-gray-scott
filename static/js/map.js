import { MAP_DEFAULT_WINDOW, paramsAt } from './map-math.js';
import { loadSeed } from './presets.js';
import { trackEvent } from './analytics.js';

const MAP_NUM_Y = 1024;
const SEED_SPACING = 28;  // cells between seed spots
const CLICK_THRESHOLD = 4; // CSS px of pointer travel that turns a click into a drag

/**
 * Parameter map: the whole canvas runs one simulation with k increasing to the
 * right and F increasing upward. Clicking a point opens it in the normal view.
 */
export class ParamMap {
    constructor({ solver, renderer, ui, interaction }) {
        this.solver = solver;
        this.renderer = renderer;
        this.ui = ui;
        this.interaction = interaction;

        this.active = false;
        this.window = { ...MAP_DEFAULT_WINDOW };
        this.reseedPerFrame = 1;
        this.reseedCount = 0; // test seam
        this._prevGrid = null;
        this._press = null;   // { id, x, y } of the pointer held down on the canvas

        this._bindButtons();
        this._bindPointer();
    }

    enter() {
        const { solver, renderer } = this;
        const container = document.getElementById('canvas-container');
        const aspectRatio = container.clientWidth / container.clientHeight;
        this._prevGrid = { numX: solver.numX, numY: solver.numY };
        solver.resize(Math.round(MAP_NUM_Y * aspectRatio / 8) * 8, MAP_NUM_Y);
        renderer.resize();
        solver.setParams({ mode: 1, ...this.window });
        this.reseed();
        this._setActive(true);
        document.querySelectorAll('[data-preset]').forEach(b => b.classList.remove('active'));
    }

    exit() {
        this._leave();
        this.ui.reapplyCurrentPreset();
        document.querySelector(`[data-preset="${this.ui.currentPreset}"]`)?.classList.add('active');
    }

    /** Leaves the map and runs the normal view at the given F and k. */
    openAt(F, k) {
        this._leave();
        this.solver.setParams({ F, k });
        loadSeed('scatteredCircles', this.solver);
        this.ui.showParams(F, k);
        this.ui.currentPreset = null;
    }

    /** Fills the field with a jittered grid of seed spots, so every (F, k) gets one nearby. */
    reseed() {
        const { solver } = this;
        const { numX, numY, device } = solver;
        const uData = new Float32Array(numX * numY).fill(1.0);
        const vData = new Float32Array(numX * numY);
        const jitter = () => (Math.random() - 0.5) * 0.7 * SEED_SPACING;

        for (let gx = SEED_SPACING / 2; gx < numX; gx += SEED_SPACING) {
            for (let gy = SEED_SPACING / 2; gy < numY; gy += SEED_SPACING) {
                const cx = Math.round(gx + jitter());
                const cy = Math.round(gy + jitter());
                const r = 3 + Math.floor(Math.random() * 3);
                for (let i = Math.max(0, cx - r); i <= Math.min(numX - 1, cx + r); i++) {
                    for (let j = Math.max(0, cy - r); j <= Math.min(numY - 1, cy + r); j++) {
                        if ((i - cx) ** 2 + (j - cy) ** 2 > r * r) continue;
                        const idx = i * numY + j;
                        uData[idx] = 0.5 + (Math.random() - 0.5) * 0.02;
                        vData[idx] = 0.25 + (Math.random() - 0.5) * 0.02;
                    }
                }
            }
        }

        solver.resetFlipState();
        device.queue.writeBuffer(solver.u, 0, uData);
        device.queue.writeBuffer(solver.v, 0, vData);
        device.queue.writeBuffer(solver.uNew, 0, uData);
        device.queue.writeBuffer(solver.vNew, 0, vData);
        this.reseedCount++;
    }

    /** Called once per frame: drops random seed spots so regions that died out are retried. */
    tick() {
        const { solver } = this;
        if (!this.active || solver.paused) return;
        const { numX, numY, device } = solver;
        const r = 4;
        for (let n = 0; n < this.reseedPerFrame; n++) {
            const cx = r + Math.floor(Math.random() * (numX - 2 * r));
            const cy = r + Math.floor(Math.random() * (numY - 2 * r));
            for (let i = cx - r; i <= cx + r; i++) {
                // Column-major storage: the spot's cells in one column are contiguous
                const h = Math.floor(Math.sqrt(r * r - (i - cx) ** 2));
                const offset = (i * numY + cy - h) * 4;
                const uSeg = new Float32Array(2 * h + 1).fill(0.5);
                const vSeg = new Float32Array(2 * h + 1).fill(0.25);
                device.queue.writeBuffer(solver.u,    offset, uSeg);
                device.queue.writeBuffer(solver.uNew, offset, uSeg);
                device.queue.writeBuffer(solver.v,    offset, vSeg);
                device.queue.writeBuffer(solver.vNew, offset, vSeg);
            }
        }
    }

    /** Back to the normal view and grid. The resized field is empty: the caller must seed it. */
    _leave() {
        const { solver, renderer } = this;
        this._setActive(false);
        solver.setParams({ mode: 0 });
        solver.resize(this._prevGrid.numX, this._prevGrid.numY);
        renderer.resize();
    }

    _setActive(active) {
        this.active = active;
        this.interaction.enabled = !active;
        document.querySelectorAll('#slider-f, #slider-k, [data-res]').forEach(el => { el.disabled = active; });
        document.getElementById('btn-map').classList.toggle('active', active);
    }

    _bindButtons() {
        document.getElementById('btn-map').addEventListener('click', (e) => {
            if (this.active) { this.exit(); return; }
            this.enter();
            if (e.isTrusted) trackEvent('map-opened');
        });

        // Capture phase: leave the map before the button's own handler runs
        document.addEventListener('click', (e) => {
            if (!this.active) return;
            if (e.target.closest('[data-preset]')) this._leave(); // ui.js seeds the preset right after
            else if (e.target.closest('#btn-replay-tour')) this.exit();
        }, true);
    }

    _bindPointer() {
        const { canvas } = this.renderer;

        canvas.addEventListener('pointerdown', (e) => {
            if (!this.active || !e.isPrimary || e.button !== 0) return;
            // A touch tap sends its mousedown after pointerup, when the map is
            // already closed: without this the brush would paint the opened view.
            e.preventDefault();
            this._press = { id: e.pointerId, x: e.clientX, y: e.clientY };
        });

        // On window: a release outside the canvas must end the press too
        window.addEventListener('pointerup', (e) => {
            const press = this._press;
            if (press?.id !== e.pointerId) return;
            this._press = null;
            if (!this.active || Math.hypot(e.clientX - press.x, e.clientY - press.y) >= CLICK_THRESHOLD) return;

            const rect = canvas.getBoundingClientRect();
            const tx = (press.x - rect.left) / rect.width;
            const ty = 1 - (press.y - rect.top) / rect.height;
            const { F, k } = paramsAt(this.window, tx, ty);
            this.openAt(F, k);
            if (e.isTrusted) trackEvent('map-point-opened', { F: Number(F.toFixed(4)), k: Number(k.toFixed(4)) });
        });

        window.addEventListener('pointercancel', () => { this._press = null; });
    }
}
