// Curve formulas and window arithmetic for the parameter map (no DOM, no GPU).
// A "window" is { kMin, kMax, fMin, fMax }; tx is the fraction from the left, ty from the bottom.

export const MAP_EXTENT = { kMin: 0.03, kMax: 0.07, fMin: 0.004, fMax: 0.08 };
export const MAP_DEFAULT_WINDOW = { kMin: 0.038, kMax: 0.068, fMin: 0.004, fMax: 0.08 };
export const MIN_SPAN_FRACTION = 1 / 16;

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

// Saddle-node curve F = (1 - 8k ± √(1 - 16k)) / 8 solved for k: single-valued in F, so it covers both branches.
export function saddleNodeK(F) {
    return Math.sqrt(F) / 2 - F;
}

// Hopf curve; NaN for k > 1/16.
export function hopfF(k) {
    let radicand = k * (1 - 4 * Math.sqrt(k));
    // Rounding can leave the end point k = 1/16 barely negative
    if (radicand < 0 && radicand > -1e-12) radicand = 0;
    return (Math.sqrt(k) - 2 * k - Math.sqrt(radicand)) / 2;
}

export function paramsAt(win, tx, ty) {
    return {
        F: win.fMin + ty * (win.fMax - win.fMin),
        k: win.kMin + tx * (win.kMax - win.kMin),
    };
}

export function fractionOf(win, k, F) {
    return {
        tx: (k - win.kMin) / (win.kMax - win.kMin),
        ty: (F - win.fMin) / (win.fMax - win.fMin),
    };
}

/** Window with the given lower corner and spans, shifted to lie inside MAP_EXTENT. */
function placeWindow(kMin, fMin, kSpan, fSpan) {
    const k = clamp(kMin, MAP_EXTENT.kMin, MAP_EXTENT.kMax - kSpan);
    const f = clamp(fMin, MAP_EXTENT.fMin, MAP_EXTENT.fMax - fSpan);
    return { kMin: k, kMax: k + kSpan, fMin: f, fMax: f + fSpan };
}

/** factor < 1 zooms in; the point under (tx, ty) stays fixed unless the extent forces a shift. */
export function zoomWindow(win, tx, ty, factor) {
    const extK = MAP_EXTENT.kMax - MAP_EXTENT.kMin;
    const extF = MAP_EXTENT.fMax - MAP_EXTENT.fMin;
    const kSpan = clamp((win.kMax - win.kMin) * factor, extK * MIN_SPAN_FRACTION, extK);
    const fSpan = clamp((win.fMax - win.fMin) * factor, extF * MIN_SPAN_FRACTION, extF);
    const { F, k } = paramsAt(win, tx, ty);
    return placeWindow(k - tx * kSpan, F - ty * fSpan, kSpan, fSpan);
}

/** The content follows the pointer, so the window moves the opposite way. */
export function panWindow(win, dtx, dty) {
    const kSpan = win.kMax - win.kMin;
    const fSpan = win.fMax - win.fMin;
    return placeWindow(win.kMin - dtx * kSpan, win.fMin - dty * fSpan, kSpan, fSpan);
}
