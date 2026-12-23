import { loadPreset, loadSeed, clearField, PRESETS } from './presets.js';
import { trackEvent } from './analytics.js';

export class UI {
    constructor(solver, renderer, interaction) {
        this.solver = solver;
        this.renderer = renderer;
        this.interaction = interaction;

        this.currentPreset = 'default';
        this.substepsPerFrame = 16;

        this._bindPresetButtons();
        this._bindSliders();
        this._bindPlayback();
        this._bindResolution();
        this._bindKeyboard();
        this._bindGuideModal();
    }

    _loadAndApplyPreset(presetKey) {
        this.currentPreset = presetKey;
        loadPreset(presetKey, this.solver);
        const preset = PRESETS[presetKey];
        this.showParams(preset.F, preset.k);
    }

    /** Sets both sliders and their value labels; does not touch the solver. */
    showParams(F, k) {
        const fSlider = document.getElementById('slider-f');
        const kSlider = document.getElementById('slider-k');
        if (fSlider) { fSlider.value = F; document.getElementById('val-f').textContent = F.toFixed(3); }
        if (kSlider) { kSlider.value = k; document.getElementById('val-k').textContent = k.toFixed(4); }
    }

    reapplyCurrentPreset() {
        if (this.paramMap?.active) { this.paramMap.reseed(); return; }
        // No preset after opening a map point: reseed, keep the opened F and k
        if (this.currentPreset === null) { loadSeed('scatteredCircles', this.solver); return; }
        this._loadAndApplyPreset(this.currentPreset);
    }

    _bindPresetButtons() {
        document.querySelectorAll('[data-preset]').forEach(btn => {
            btn.addEventListener('click', (e) => {
                const presetKey = btn.dataset.preset;
                if (!PRESETS[presetKey]) return;
                this._loadAndApplyPreset(presetKey);
                if (e.isTrusted) trackEvent('preset-changed', { preset: presetKey });
                document.querySelectorAll('[data-preset]').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
            });
        });
    }

    _bindSliders() {
        const fSlider = document.getElementById('slider-f');
        const kSlider = document.getElementById('slider-k');
        const substepsSlider = document.getElementById('slider-substeps');
        const brushSlider = document.getElementById('slider-brush');

        fSlider?.addEventListener('input', () => {
            const v = parseFloat(fSlider.value);
            document.getElementById('val-f').textContent = v.toFixed(3);
            this.solver.setParams({ F: v });
        });

        kSlider?.addEventListener('input', () => {
            const v = parseFloat(kSlider.value);
            document.getElementById('val-k').textContent = v.toFixed(4);
            this.solver.setParams({ k: v });
        });

        substepsSlider?.addEventListener('input', () => {
            this.substepsPerFrame = parseInt(substepsSlider.value);
            document.getElementById('val-substeps').textContent = this.substepsPerFrame;
        });

        brushSlider?.addEventListener('input', () => {
            this.interaction.brushRadius = parseInt(brushSlider.value);
            document.getElementById('val-brush').textContent = brushSlider.value;
        });
    }

    _bindPlayback() {
        const btnPlay  = document.getElementById('btn-play');
        const btnStep  = document.getElementById('btn-step');
        const btnReset = document.getElementById('btn-reset');

        const togglePause = () => {
            this.solver.paused = !this.solver.paused;
            if (btnPlay) btnPlay.textContent = this.solver.paused ? '\u25B6 Play' : '\u23F8 Pause';
        };

        const stepOnce = () => {
            if (this.solver.paused) {
                this.solver.step(this.substepsPerFrame);
                this.renderer.draw();
            }
        };

        btnPlay?.addEventListener('click', togglePause);
        btnStep?.addEventListener('click', stepOnce);
        btnReset?.addEventListener('click', () => this.reapplyCurrentPreset());

        const btnClear = document.getElementById('btn-clear');
        btnClear?.addEventListener('click', () => clearField(this.solver));

        this._togglePause = togglePause;
        this._stepOnce = stepOnce;
    }

    _bindResolution() {
        document.querySelectorAll('[data-res]').forEach(btn => {
            btn.addEventListener('click', (e) => {
                const numY = parseInt(btn.dataset.res);
                const container = document.getElementById('canvas-container');
                const aspectRatio = container.clientWidth / container.clientHeight;
                const numX = Math.round(numY * aspectRatio / 8) * 8;
                this.solver.resize(numX, numY);
                this.renderer.resize();
                this.reapplyCurrentPreset();
                if (e.isTrusted) trackEvent('resolution-changed', { res: numY });
                document.querySelectorAll('[data-res]').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
            });
        });
    }

    _nudgeParam(param, delta) {
        if (this.paramMap?.active) return;
        const slider = document.getElementById(param === 'F' ? 'slider-f' : 'slider-k');
        if (!slider) return;
        const min = parseFloat(slider.min);
        const max = parseFloat(slider.max);
        const v = Math.min(max, Math.max(min, this.solver.params[param] + delta));
        this.solver.setParams({ [param]: v });
        slider.value = v;
        const decimals = param === 'F' ? 3 : 4;
        document.getElementById(param === 'F' ? 'val-f' : 'val-k').textContent = v.toFixed(decimals);
    }

    _bindKeyboard() {
        document.addEventListener('keydown', (e) => {
            if (e.target.tagName === 'INPUT') return;
            if (document.getElementById('guide-overlay')?.classList.contains('guide-visible')) return;
            if (this.tour?.active) return;
            switch (e.key) {
                case 'p': this._togglePause?.(); break;
                case 'm': this._stepOnce?.(); break;
                case 'r': this.reapplyCurrentPreset(); break;
                case 'c': clearField(this.solver); break;
                case 'j': this._nudgeParam('F', -0.001); break;
                case 'k': this._nudgeParam('F',  0.001); break;
                case 'h': this._nudgeParam('k', -0.0001); break;
                case 'l': this._nudgeParam('k',  0.0001); break;
            }
        });
    }

    _bindGuideModal() {
        const overlay = document.getElementById('guide-overlay');
        if (!overlay) return;

        const openGuide = () => overlay.classList.add('guide-visible');
        const closeGuide = () => overlay.classList.remove('guide-visible');

        document.getElementById('btn-guide')?.addEventListener('click', openGuide);
        document.getElementById('guide-close')?.addEventListener('click', closeGuide);
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) closeGuide();
        });

        // Replay entry point — the guide is the help home, so re-entry lives here.
        document.getElementById('btn-replay-tour')?.addEventListener('click', () => {
            this.tour?.start();
        });

        // Accordion: single-open behavior
        overlay.querySelectorAll('.guide-section-header').forEach(header => {
            header.addEventListener('click', () => {
                const section = header.parentElement;
                const wasOpen = section.classList.contains('guide-section-open');
                overlay.querySelectorAll('.guide-section').forEach(s => s.classList.remove('guide-section-open'));
                if (!wasOpen) section.classList.add('guide-section-open');
            });
        });

        // Learn-more expanders: independent toggle
        overlay.querySelectorAll('.guide-learn-more-toggle').forEach(toggle => {
            toggle.addEventListener('click', () => {
                const lm = toggle.parentElement;
                lm.classList.toggle('learn-more-open');
                toggle.textContent = lm.classList.contains('learn-more-open')
                    ? toggle.textContent.replace('\u25B8', '\u25BE')
                    : toggle.textContent.replace('\u25BE', '\u25B8');
            });
        });

        this.openGuide = openGuide;
    }
}
