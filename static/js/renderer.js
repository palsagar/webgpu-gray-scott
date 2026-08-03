/**
 * GPU field renderer: draws the V field directly from the solver's storage
 * buffer via a WebGPU render pass — fullscreen triangle, in-shader bilinear
 * filtering, colormap LUT texture (the app's reference ramp, served as static/colormaps/viridis.png). Replaces the CPU readback + putImageData
 * path. Ported from FlowLab's field-renderer.js (ADR-0005), minus solid-cell
 * handling and multi-colormap support.
 */

/** Byte offsets of the uniform block — must match `RenderParams` in render_field.wgsl. */
const UNIFORMS = { numX: 0, numY: 4, minVal: 8, maxVal: 12, size: 16 };

/** The colormap LUT PNG is a 256x1 strip; the shader samples it as a 1D ramp. */
const LUT_WIDTH = 256;

/** V is clamped to [0, 1] for display — matches the old CPU path's clamp. */
const MIN_VAL = 0.0;
const MAX_VAL = 1.0;

/**
 * Upper bound on either canvas dimension. The field pass shades one fragment
 * per backing-store pixel, and that cost is independent of the grid size.
 * Caps the worst case on very large or high-DPI displays; CSS upscales beyond.
 */
const MAX_BACKING_DIM = 3840;

/** Backing-store size for a container, in device pixels, clamped. */
function backingSize(container) {
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(container.clientWidth * dpr));
    const h = Math.max(1, Math.round(container.clientHeight * dpr));
    const scale = Math.min(1, MAX_BACKING_DIM / Math.max(w, h));
    return { w: Math.max(1, Math.round(w * scale)), h: Math.max(1, Math.round(h * scale)) };
}

export class Renderer {
    constructor(container, device, solver) {
        this.device = device;
        this.solver = solver;
        this.container = container;

        this._canvas = document.createElement('canvas');
        this._canvas.id = 'sim-canvas';
        this._canvas.style.width = '100%';
        this._canvas.style.height = '100%';
        this._canvas.style.display = 'block';
        // Backing store sized to display pixels, not grid cells — grid
        // resolution changes no longer touch the canvas. In-shader bilinear
        // filtering replaces the old pixelated CSS upscaling.
        this.resizeCanvas();
        container.appendChild(this._canvas);

        this.format = navigator.gpu.getPreferredCanvasFormat();
        this._ctx = this._canvas.getContext('webgpu');
        // COPY_SRC enables captureNextFrame() — a presented WebGPU canvas cannot
        // be read back with drawImage or a page screenshot, so tests need the texture.
        this._ctx.configure({
            device,
            format: this.format,
            alphaMode: 'opaque',
            usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
        });

        this._uniformBuf = device.createBuffer({
            size: UNIFORMS.size,
            usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });
        this._uniformData = new DataView(new ArrayBuffer(UNIFORMS.size));

        this._fieldBindGroups = new Map(); // GPUBuffer -> GPUBindGroup, cleared on resize
        this._lutBindGroup = null;
        this._pendingCapture = null;
    }

    get canvas() {
        return this._canvas;
    }

    /**
     * Matches the canvas backing store to the container's display size.
     * Called on construction and whenever the container resizes — without this
     * the backing store keeps its launch-time size and the field is CSS-stretched.
     * @returns {boolean} True if the dimensions actually changed.
     */
    resizeCanvas() {
        const { w, h } = backingSize(this.container);
        if (w === this._canvas.width && h === this._canvas.height) return false;
        this._canvas.width = w;
        this._canvas.height = h;
        return true;
    }

    /**
     * Async factory: loads the render shader, builds the pipeline with explicit
     * bind group layouts, and uploads the colormap LUT texture.
     * @returns {Promise<Renderer>}
     */
    static async create(container, device, solver) {
        const renderer = new Renderer(container, device, solver);

        const resp = await fetch('/shaders/render_field.wgsl');
        if (!resp.ok) throw new Error(`render_field.wgsl: HTTP ${resp.status}`);
        const module = device.createShaderModule({ code: await resp.text() });

        // createShaderModule does not throw on bad WGSL — it yields an invalid
        // module and the failure only surfaces later as a black field.
        const info = await module.getCompilationInfo();
        const errors = info.messages.filter(m => m.type === 'error');
        if (errors.length) {
            throw new Error('render_field.wgsl failed to compile:\n' + errors.map(m => m.message).join('\n'));
        }

        // Explicit bind group layouts, matching solver.js's style
        renderer._fieldBGL = device.createBindGroupLayout({
            entries: [
                { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
                { binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
            ],
        });
        renderer._lutBGL = device.createBindGroupLayout({
            entries: [
                { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: {} },
                { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
            ],
        });

        renderer._pipeline = device.createRenderPipeline({
            layout: device.createPipelineLayout({ bindGroupLayouts: [renderer._fieldBGL, renderer._lutBGL] }),
            vertex:   { module, entryPoint: 'vs_main' },
            fragment: { module, entryPoint: 'fs_main', targets: [{ format: renderer.format }] },
            primitive: { topology: 'triangle-list' },
        });

        renderer._sampler = device.createSampler({
            magFilter: 'linear', minFilter: 'linear',
            addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge',
        });
        await renderer._loadLut();
        return renderer;
    }

    /** Loads the 256x1 colormap PNG (viridis.png — the app's reference ramp, the filename is historical) as a GPU texture and builds its bind group. */
    async _loadLut() {
        const resp = await fetch('/colormaps/viridis.png');
        if (!resp.ok) throw new Error(`colormap viridis: HTTP ${resp.status}`);
        const bitmap = await createImageBitmap(await resp.blob());
        if (bitmap.width !== LUT_WIDTH || bitmap.height !== 1) {
            throw new Error(`colormap viridis: expected ${LUT_WIDTH}x1, got ${bitmap.width}x${bitmap.height}`);
        }
        const texture = this.device.createTexture({
            size: [LUT_WIDTH, 1],
            format: 'rgba8unorm',
            // RENDER_ATTACHMENT is required: copyExternalImageToTexture is
            // implemented as a render pass, and omitting it silently yields a
            // black LUT (and therefore a black field).
            usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
        });
        this.device.queue.copyExternalImageToTexture({ source: bitmap }, { texture }, [LUT_WIDTH, 1]);
        this._lutBindGroup = this.device.createBindGroup({
            layout: this._lutBGL,
            entries: [
                { binding: 0, resource: texture.createView() },
                { binding: 1, resource: this._sampler },
            ],
        });
    }

    /**
     * Returns (and caches) the bind group for a specific field buffer.
     * The solver ping-pongs V between two buffers, so the cache holds one bind
     * group per buffer. Cleared on resize (the buffers are destroyed).
     * @param {GPUBuffer} fieldBuffer
     */
    _bindGroupFor(fieldBuffer) {
        let bg = this._fieldBindGroups.get(fieldBuffer);
        if (!bg) {
            bg = this.device.createBindGroup({
                layout: this._fieldBGL,
                entries: [
                    { binding: 0, resource: { buffer: this._uniformBuf } },
                    { binding: 1, resource: { buffer: fieldBuffer } },
                ],
            });
            this._fieldBindGroups.set(fieldBuffer, bg);
        }
        return bg;
    }

    /** Renders one frame: the current V field through the colormap LUT. */
    draw() {
        const dv = this._uniformData;
        dv.setUint32(UNIFORMS.numX, this.solver.numX, true);
        dv.setUint32(UNIFORMS.numY, this.solver.numY, true);
        dv.setFloat32(UNIFORMS.minVal, MIN_VAL, true);
        dv.setFloat32(UNIFORMS.maxVal, MAX_VAL, true);
        this.device.queue.writeBuffer(this._uniformBuf, 0, dv.buffer);

        const encoder = this.device.createCommandEncoder();
        const texture = this._ctx.getCurrentTexture();
        const pass = encoder.beginRenderPass({
            colorAttachments: [{
                view: texture.createView(),
                loadOp: 'clear',
                clearValue: { r: 0, g: 0, b: 0, a: 1 },
                storeOp: 'store',
            }],
        });
        pass.setPipeline(this._pipeline);
        pass.setBindGroup(0, this._bindGroupFor(this.solver.vBuffer));
        pass.setBindGroup(1, this._lutBindGroup);
        pass.draw(3);
        pass.end();

        const finishCapture = this._pendingCapture ? this._encodeCapture(encoder, texture) : null;
        this.device.queue.submit([encoder.finish()]);
        if (finishCapture) finishCapture();
    }

    /**
     * Arms a one-shot pixel readback of the next rendered frame.
     * Test seam: a presented canvas texture is unreadable via drawImage or a
     * screenshot, so the copy must ride in the render pass's own encoder.
     * @returns {Promise<{width: number, height: number, data: Uint8Array}>} RGBA8
     */
    captureNextFrame() {
        // Re-arming would orphan the pending promise (it would never settle) —
        // fail fast instead of hanging the awaiting test with no diagnosis.
        if (this._pendingCapture) {
            throw new Error('captureNextFrame: a capture is already armed');
        }
        return new Promise((resolve) => { this._pendingCapture = resolve; });
    }

    /**
     * Appends the capture copy to `encoder` and returns a function that starts
     * the map-and-resolve once the encoder has been submitted.
     */
    _encodeCapture(encoder, texture) {
        const resolve = this._pendingCapture;
        this._pendingCapture = null;

        const { width, height } = texture;
        const bytesPerRow = Math.ceil(width * 4 / 256) * 256; // WebGPU row alignment
        const buffer = this.device.createBuffer({
            size: bytesPerRow * height,
            usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
        });
        encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow }, [width, height]);

        const bgra = this.format.startsWith('bgra');
        return () => {
            buffer.mapAsync(GPUMapMode.READ).then(() => {
                const padded = new Uint8Array(buffer.getMappedRange());
                const data = new Uint8Array(width * height * 4);
                for (let y = 0; y < height; y++) {
                    const src = y * bytesPerRow;
                    const dst = y * width * 4;
                    for (let x = 0; x < width * 4; x += 4) {
                        // Canvas format is platform-dependent; normalize to RGBA
                        data[dst + x]     = padded[src + x + (bgra ? 2 : 0)];
                        data[dst + x + 1] = padded[src + x + 1];
                        data[dst + x + 2] = padded[src + x + (bgra ? 0 : 2)];
                        data[dst + x + 3] = padded[src + x + 3];
                    }
                }
                buffer.unmap();
                buffer.destroy();
                resolve({ width, height, data });
            });
        };
    }

    /**
     * Call after solver.resize(): the old field buffers were destroyed, so
     * every cached bind group is stale. The canvas backing store tracks the
     * display, not the grid, so it needs no update here.
     */
    resize() {
        this._fieldBindGroups.clear();
    }
}
