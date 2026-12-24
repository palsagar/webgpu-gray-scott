import { MAP_DEFAULT_WINDOW, fractionOf, hopfF, panWindow, paramsAt, saddleNodeK, zoomWindow } from './map-math.js';
import { PRESETS, loadSeed } from './presets.js';
import { trackEvent } from './analytics.js';

const MAP_NUM_Y = 1024;
const SEED_SPACING = 28;  // cells between seed spots
const CLICK_THRESHOLD = 4; // CSS px of pointer travel that turns a click into a drag
const RESEED_DELAY = 300; // ms after the last zoom or pan step
const CURVE_SAMPLES = 200;
const LABEL_HEIGHT = 16;  // CSS px
const SADDLE_NODE_COLOR = '#5cd6ff';
const HOPF_COLOR = '#e0b0ff';

/** Tick positions at multiples of 1, 2 or 5 times a power of ten, about 4 to 8 across [lo, hi]. */
function ticks(lo, hi) {
    const raw = (hi - lo) / 8;
    const pow = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 5, 10].find(m => m * pow >= raw) * pow;
    const values = [];
    for (let n = Math.ceil(lo / step); n * step <= hi; n++) values.push(n * step);
    return values;
}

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
        this._press = null;   // pointer held down on the canvas: { id, x, y, lastX, lastY, dragged }
        this._hover = null;   // { x, y } of the cursor over the canvas, in client coordinates
        this._reseedTimer = null;

        this._container = document.getElementById('canvas-container');
        this._overlay = document.createElement('canvas');
        this._overlay.id = 'map-overlay';
        this._container.appendChild(this._overlay);
        // device-pixel-content-box: also fires when only the DPR changes
        new ResizeObserver(() => this._drawOverlay()).observe(this._container, { box: 'device-pixel-content-box' });

        this._bindButtons();
        this._bindPointer();
    }

    enter() {
        const { solver, renderer } = this;
        const aspectRatio = this._container.clientWidth / this._container.clientHeight;
        this._prevGrid = { numX: solver.numX, numY: solver.numY };
        solver.resize(Math.round(MAP_NUM_Y * aspectRatio / 8) * 8, MAP_NUM_Y);
        renderer.resize();
        solver.setParams({ mode: 1, ...this.window });
        this.reseed();
        this._setActive(true);
        this._drawOverlay();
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

    /** Shows another part of the (F, k) plane; the field is re-seeded once the window stops changing. */
    setWindow(win) {
        this.window = { ...win };
        this.solver.setParams(win);
        this._drawOverlay();
        clearTimeout(this._reseedTimer);
        this._reseedTimer = setTimeout(() => this.reseed(), RESEED_DELAY);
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
        clearTimeout(this._reseedTimer); // a late reseed would overwrite the normal view
        this._setActive(false);
        this._hover = null;
        solver.setParams({ mode: 0 });
        solver.resize(this._prevGrid.numX, this._prevGrid.numY);
        renderer.resize();
    }

    _setActive(active) {
        this.active = active;
        this.interaction.enabled = !active;
        this._container.classList.toggle('map-active', active);
        document.querySelectorAll('#slider-f, #slider-k, [data-res]').forEach(el => { el.disabled = active; });
        const btn = document.getElementById('btn-map');
        btn.classList.toggle('active', active);
        btn.textContent = active ? 'Close map' : 'Map of all patterns';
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

    /** Pointer position as fractions of the canvas (from the left, from the bottom); null if it has no size. */
    _fractionAt(clientX, clientY) {
        const rect = this.renderer.canvas.getBoundingClientRect();
        if (!rect.width || !rect.height) return null;
        return { tx: (clientX - rect.left) / rect.width, ty: 1 - (clientY - rect.top) / rect.height };
    }

    _bindPointer() {
        const { canvas } = this.renderer;

        canvas.addEventListener('pointerdown', (e) => {
            if (!this.active || !e.isPrimary || e.button !== 0) return;
            // A touch tap sends its mousedown after pointerup, when the map is
            // already closed: without this the brush would paint the opened view.
            e.preventDefault();
            canvas.setPointerCapture(e.pointerId);
            this._press = { id: e.pointerId, x: e.clientX, y: e.clientY, lastX: e.clientX, lastY: e.clientY, dragged: false };
        });

        canvas.addEventListener('pointermove', (e) => {
            if (!this.active || !e.isPrimary) return;
            const at = this._fractionAt(e.clientX, e.clientY);
            if (!at) return;
            this._hover = { x: e.clientX, y: e.clientY };

            const press = this._press;
            if (press) {
                const from = this._fractionAt(press.lastX, press.lastY);
                press.lastX = e.clientX;
                press.lastY = e.clientY;
                if (Math.hypot(e.clientX - press.x, e.clientY - press.y) >= CLICK_THRESHOLD) press.dragged = true;
                if (press.dragged) {
                    this.setWindow(panWindow(this.window, at.tx - from.tx, at.ty - from.ty));
                    return;
                }
            }
            this._drawOverlay();
        });

        canvas.addEventListener('pointerleave', () => {
            this._hover = null;
            this._drawOverlay();
        });

        canvas.addEventListener('wheel', (e) => {
            if (!this.active) return;
            e.preventDefault();
            // Wheel events carry whole-pixel coordinates; the last pointer position is exact
            const { x, y } = this._hover ?? { x: e.clientX, y: e.clientY };
            const at = this._fractionAt(x, y);
            if (at) this.setWindow(zoomWindow(this.window, at.tx, at.ty, Math.exp(e.deltaY * 0.0015)));
        }, { passive: false });

        // On window: a release outside the canvas must end the press too
        window.addEventListener('pointerup', (e) => {
            const press = this._press;
            if (press?.id !== e.pointerId) return;
            this._press = null;
            if (!this.active || press.dragged || Math.hypot(e.clientX - press.x, e.clientY - press.y) >= CLICK_THRESHOLD) return;

            const at = this._fractionAt(press.x, press.y);
            if (!at) return;
            const { F, k } = paramsAt(this.window, at.tx, at.ty);
            this.openAt(F, k);
            if (e.isTrusted) trackEvent('map-point-opened', { F: Number(F.toFixed(4)), k: Number(k.toFixed(4)) });
        });

        window.addEventListener('pointercancel', () => { this._press = null; });
    }

    /** Redraws curves, preset markers, axis ticks and the cursor readout for the current window. */
    _drawOverlay() {
        if (!this.active) return;
        const w = this._container.clientWidth;
        const h = this._container.clientHeight;
        if (!w || !h) return;

        const canvas = this._overlay;
        const dpr = window.devicePixelRatio || 1;
        const width = Math.round(w * dpr);
        const height = Math.round(h * dpr);
        const ctx = canvas.getContext('2d');
        if (canvas.width !== width || canvas.height !== height) {
            canvas.width = width; // also clears the canvas and resets the transform
            canvas.height = height;
        } else {
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.clearRect(0, 0, width, height);
        }
        ctx.scale(canvas.width / w, canvas.height / h);
        ctx.font = '11px "SF Mono", "Cascadia Code", monospace';
        ctx.textBaseline = 'middle';

        const win = this.window;
        const toPixel = (k, F) => {
            const { tx, ty } = fractionOf(win, k, F);
            return { x: tx * w, y: (1 - ty) * h };
        };

        // Boxes that labels keep clear of, starting with the HUD, the colorbar and the hint
        const origin = this._container.getBoundingClientRect();
        const boxOf = (id) => {
            const r = document.getElementById(id).getBoundingClientRect();
            return { x: r.left - origin.left, y: r.top - origin.top, w: r.width, h: r.height };
        };
        const colorbar = boxOf('colorbar');
        const taken = [boxOf('perf-hud'), colorbar, boxOf('map-hint')];
        const isFree = (b) => b.x >= 0 && b.y >= 0 && b.x + b.w <= w && b.y + b.h <= h
            && !taken.some(t => b.x < t.x + t.w && t.x < b.x + b.w && b.y < t.y + t.h && t.y < b.y + b.h);
        const labelWidth = (text) => ctx.measureText(text).width + 8;
        const drawLabel = (text, box, color) => {
            ctx.fillStyle = 'rgba(0, 0, 0, 0.7)';
            ctx.fillRect(box.x, box.y, box.w, box.h);
            ctx.fillStyle = color;
            ctx.fillText(text, box.x + 4, box.y + box.h / 2);
            taken.push(box);
        };

        const saddleNode = [];
        const hopf = [];
        const kEnd = Math.min(win.kMax, 1 / 16);
        for (let n = 0; n <= CURVE_SAMPLES; n++) {
            const t = n / CURVE_SAMPLES;
            const F = win.fMin + t * (win.fMax - win.fMin);
            saddleNode.push(toPixel(saddleNodeK(F), F));
            // Samples get denser towards kEnd, where the curve turns vertical at k = 1/16
            const k = kEnd - (kEnd - win.kMin) * (1 - t) ** 2;
            const hF = hopfF(k);
            if (Number.isFinite(hF)) hopf.push(toPixel(k, hF));
        }
        this._strokeCurve(ctx, saddleNode, SADDLE_NODE_COLOR, []);
        this._strokeCurve(ctx, hopf, HOPF_COLOR, [6, 4]);

        for (const k of ticks(win.kMin, win.kMax)) {
            const text = 'k ' + k.toFixed(4);
            const bw = labelWidth(text);
            const box = { x: toPixel(k, win.fMin).x - bw / 2, y: h - LABEL_HEIGHT - 4, w: bw, h: LABEL_HEIGHT };
            if (isFree(box)) drawLabel(text, box, '#e6edf3');
        }
        for (const F of ticks(win.fMin, win.fMax)) {
            const text = 'F ' + F.toFixed(4);
            const box = { x: 4, y: toPixel(win.kMin, F).y - LABEL_HEIGHT / 2, w: labelWidth(text), h: LABEL_HEIGHT };
            if (isFree(box)) drawLabel(text, box, '#e6edf3');
        }

        const markers = Object.values(PRESETS)
            .filter(({ F, k }) => k >= win.kMin && k <= win.kMax && F >= win.fMin && F <= win.fMax)
            .map(({ name, F, k }) => ({ name, ...toPixel(k, F) }));
        for (const { x, y } of markers) {
            for (const [color, width] of [['rgba(0, 0, 0, 0.8)', 4], ['#ffffff', 1.5]]) {
                ctx.strokeStyle = color;
                ctx.lineWidth = width;
                ctx.beginPath();
                ctx.arc(x, y, 4, 0, 2 * Math.PI);
                ctx.stroke();
            }
            taken.push({ x: x - 6, y: y - 6, w: 12, h: 12 });
        }
        for (const { name, x, y } of markers) {
            const bw = labelWidth(name);
            const right = { x: x + 7, y: y - LABEL_HEIGHT / 2, w: bw, h: LABEL_HEIGHT };
            const left = { ...right, x: x - 7 - bw };
            drawLabel(name, !isFree(right) && isFree(left) ? left : right, '#ffffff');
        }

        // Each curve label takes the free spot closest to its preferred place, on the side away from the other curve
        const labelCurve = (text, points, color, preferred, boxAt) => {
            const visible = points.filter(({ x, y }) => x >= 0 && x <= w && y >= 0 && y <= h);
            const target = preferred * visible.length;
            const bw = labelWidth(text);
            const box = visible
                .map((p, n) => ({ distance: Math.abs(n - target), box: boxAt(p, bw) }))
                .sort((a, b) => a.distance - b.distance)
                .find(c => isFree(c.box))?.box;
            if (box) drawLabel(text, box, color);
        };
        labelCurve('saddle-node', saddleNode, SADDLE_NODE_COLOR, 0.5,
            ({ x, y }, bw) => ({ x: x + 8, y: y + 4, w: bw, h: LABEL_HEIGHT }));
        labelCurve('Hopf', hopf, HOPF_COLOR, 0.15,
            ({ x, y }, bw) => ({ x: x - 8 - bw, y: y - 4 - LABEL_HEIGHT, w: bw, h: LABEL_HEIGHT }));

        // During a drag the captured pointer can be outside the canvas
        const at = this._hover && this._fractionAt(this._hover.x, this._hover.y);
        if (at && at.tx >= 0 && at.tx <= 1 && at.ty >= 0 && at.ty <= 1) {
            const { F, k } = paramsAt(win, at.tx, at.ty);
            const text = `F ${F.toFixed(4)}  k ${k.toFixed(4)} — click to open`;
            const bw = labelWidth(text);
            const x = at.tx * w;
            const y = (1 - at.ty) * h;
            drawLabel(text, {
                x: x + 14 + bw <= colorbar.x ? x + 14 : Math.max(0, x - 14 - bw),
                y: y + 14 + LABEL_HEIGHT <= h ? y + 14 : y - 14 - LABEL_HEIGHT,
                w: bw,
                h: LABEL_HEIGHT,
            }, '#ffffff');
        }
    }

    /** Coloured line on a dark casing, so it reads over both the black and the bright regions. */
    _strokeCurve(ctx, points, color, dash) {
        ctx.beginPath();
        for (const { x, y } of points) ctx.lineTo(x, y);
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.6)';
        ctx.lineWidth = 5;
        ctx.stroke();
        ctx.setLineDash(dash);
        ctx.strokeStyle = color;
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.setLineDash([]);
    }
}
