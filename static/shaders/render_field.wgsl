// ============================================================================
// Field Renderer — colormapped V-field visualization
//
// Samples the V storage buffer with manual bilinear filtering and maps values
// through a colormap LUT texture. Ported from FlowLab's render_field.wgsl
// (ADR-0005), minus solid-cell handling. Replaces the CPU putImageData path.
// ============================================================================

// Byte layout must match UNIFORMS in renderer.js
struct RenderParams {
    numX: u32,
    numY: u32,
    minVal: f32,
    maxVal: f32,
};

@group(0) @binding(0) var<uniform> params: RenderParams;
@group(0) @binding(1) var<storage, read> field: array<f32>;
@group(1) @binding(0) var lut: texture_2d<f32>;
@group(1) @binding(1) var lutSampler: sampler;

struct VSOut {
    @builtin(position) pos: vec4<f32>,
    @location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vi: u32) -> VSOut {
    // Fullscreen triangle — no vertex buffer needed
    var corners = array<vec2<f32>, 3>(
        vec2<f32>(-1.0, -1.0),
        vec2<f32>( 3.0, -1.0),
        vec2<f32>(-1.0,  3.0),
    );
    var out: VSOut;
    let p = corners[vi];
    out.pos = vec4<f32>(p, 0.0, 1.0);
    // uv.y follows NDC y (up), matching sim j increasing upward — no flip needed
    out.uv = p * 0.5 + vec2<f32>(0.5, 0.5);
    return out;
}

fn cellIndex(i: i32, j: i32) -> u32 {
    let ci = clamp(i, 0, i32(params.numX) - 1);
    let cj = clamp(j, 0, i32(params.numY) - 1);
    return u32(ci) * params.numY + u32(cj);
}

@fragment
fn fs_main(in: VSOut) -> @location(0) vec4<f32> {
    // Cell-center space: cell (i, j) center sits at (i + 0.5, j + 0.5)
    let gx = in.uv.x * f32(params.numX) - 0.5;
    let gy = in.uv.y * f32(params.numY) - 0.5;

    let i0 = i32(floor(gx));
    let j0 = i32(floor(gy));
    let tx = fract(gx);
    let ty = fract(gy);

    let v00 = field[cellIndex(i0,     j0)];
    let v10 = field[cellIndex(i0 + 1, j0)];
    let v01 = field[cellIndex(i0,     j0 + 1)];
    let v11 = field[cellIndex(i0 + 1, j0 + 1)];
    let value = mix(mix(v00, v10, tx), mix(v01, v11, tx), ty);

    // Epsilon is a divide-by-zero backstop; the display range is fixed [0, 1].
    let t = clamp((value - params.minVal) / (params.maxVal - params.minVal + 1e-10), 0.0, 1.0);
    let color = textureSampleLevel(lut, lutSampler, vec2<f32>(t, 0.5), 0.0);
    return vec4<f32>(color.rgb, 1.0);
}
