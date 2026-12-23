struct Params {
    numX : u32,
    numY : u32,
    Du   : f32,
    Dv   : f32,
    F    : f32,
    k    : f32,
    dt   : f32,
    mode : u32,   // 0: uniform F and k, periodic; 1: parameter map, clamped edges
    kMin : f32,
    kMax : f32,
    fMin : f32,
    fMax : f32,
}

@group(0) @binding(0) var<uniform> p : Params;
@group(0) @binding(1) var<storage, read>       uIn  : array<f32>;
@group(0) @binding(2) var<storage, read>       vIn  : array<f32>;
@group(0) @binding(3) var<storage, read_write> uOut : array<f32>;
@group(0) @binding(4) var<storage, read_write> vOut : array<f32>;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id : vec3u) {
    let i = id.x;
    let j = id.y;
    if (i >= p.numX || j >= p.numY) {
        return;
    }

    let idx = i * p.numY + j;
    let u = uIn[idx];
    let v = vIn[idx];

    // 5-point Laplacian: periodic boundary (modular arithmetic) in mode 0,
    // clamped to the edge in map mode, where opposite edges have unrelated F and k
    let periodic = p.mode == 0u;
    let left  = select(max(i, 1u) - 1u,         (i + p.numX - 1u) % p.numX, periodic) * p.numY + j;
    let right = select(min(i + 1u, p.numX - 1u), (i + 1u)         % p.numX, periodic) * p.numY + j;
    let up    = i * p.numY + select(min(j + 1u, p.numY - 1u), (j + 1u)          % p.numY, periodic);
    let down  = i * p.numY + select(max(j, 1u) - 1u,          (j + p.numY - 1u) % p.numY, periodic);

    let lapU = uIn[left] + uIn[right] + uIn[up] + uIn[down] - 4.0 * u;
    let lapV = vIn[left] + vIn[right] + vIn[up] + vIn[down] - 4.0 * v;

    // Reaction: U + 2V -> 3V (autocatalytic)
    let uvv = u * v * v;

    // Map mode: k varies along x, F varies along y
    var F = p.F;
    var k = p.k;
    if (!periodic) {
        k = mix(p.kMin, p.kMax, (f32(i) + 0.5) / f32(p.numX));
        F = mix(p.fMin, p.fMax, (f32(j) + 0.5) / f32(p.numY));
    }

    // Forward Euler update
    uOut[idx] = u + p.dt * (p.Du * lapU - uvv + F * (1.0 - u));
    vOut[idx] = v + p.dt * (p.Dv * lapV + uvv - (F + k) * v);
}
