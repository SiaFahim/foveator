import type { LensMode, MemoryParams, OpticalParams, RetinalTelemetry } from '../types/foveator';
import {
  FULLSCREEN_VERT,
  GAUSSIAN_BLUR_FRAG,
  MEMORY_UPDATE_FRAG,
  RETINA_COMPOSITE_FRAG,
} from './shaders';
import { computeEccentricityDeg, TelemetryMemoryGrid } from './visionMath';

const PYRAMID_LEVELS = 7; // Level 0 (full res) .. Level 6 (1/64 res)
const MEMORY_TEX_SIZE = 512;

interface RenderTarget {
  texture: WebGLTexture;
  framebuffer: WebGLFramebuffer;
  width: number;
  height: number;
}

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) {
    throw new Error('Failed to allocate WebGL2 shader object.');
  }
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) || 'Unknown GLSL compile error';
    gl.deleteShader(shader);
    throw new Error(`Shader compilation failed:\n${log}`);
  }
  return shader;
}

function createProgram(gl: WebGL2RenderingContext, vertSrc: string, fragSrc: string): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vertSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    throw new Error('Failed to allocate WebGL2 program.');
  }
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);

  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program) || 'Unknown GLSL link error';
    gl.deleteProgram(program);
    throw new Error(`Program link failed:\n${log}`);
  }
  return program;
}

function lensModeToInt(mode: LensMode): number {
  switch (mode) {
    case 'retina':
      return 0;
    case 'memory-map':
      return 1;
    case 'split':
      return 2;
    case 'original':
      return 3;
  }
}

export class FoveationRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGL2RenderingContext;
  private readonly vao: WebGLVertexArrayObject;

  private readonly blurProgram: WebGLProgram;
  private readonly memoryProgram: WebGLProgram;
  private readonly compositeProgram: WebGLProgram;

  private readonly useHalfFloatTargets: boolean;

  private sourceTexture: WebGLTexture | null = null;
  private pyramidTargets: RenderTarget[] = []; // Indices 1..PYRAMID_LEVELS-1
  private tempBlurTarget: RenderTarget | null = null;

  private memoryTargets: [RenderTarget, RenderTarget];
  private memoryReadIndex = 0;

  private imageWidth = 1;
  private imageHeight = 1;
  private hasImage = false;

  // Normalized screen-space gaze [0..1 left->right, 0..1 top->bottom]
  private gazeX = 0.5;
  private gazeY = 0.5;
  private prevGazeX = 0.5;
  private prevGazeY = 0.5;
  private smoothedGazeSpeed = 0;
  private hasGaze = true;

  private optical: OpticalParams;
  private memory: MemoryParams;
  private lensMode: LensMode = 'retina';
  private splitPos = 0.5;
  private currentCurvature = 0;

  private readonly telemetryGrid = new TelemetryMemoryGrid(48, 30);
  private lastTelemetryTime = 0;
  private lastFrameTime = 0;
  private fpsSamples: number[] = [];
  private currentFps = 60;
  private latestTelemetry: RetinalTelemetry;

  private rafId: number | null = null;
  private isPaused = false;
  private disposed = false;

  private onTelemetry?: (t: RetinalTelemetry) => void;

  // Cached uniform locations
  private readonly uBlur: Record<string, WebGLUniformLocation | null>;
  private readonly uMem: Record<string, WebGLUniformLocation | null>;
  private readonly uComp: Record<string, WebGLUniformLocation | null>;

  constructor(
    canvas: HTMLCanvasElement,
    initialOptical: OpticalParams,
    initialMemory: MemoryParams,
    onTelemetry?: (t: RetinalTelemetry) => void
  ) {
    this.canvas = canvas;
    this.optical = { ...initialOptical };
    this.memory = { ...initialMemory };
    this.currentCurvature = this.getTargetSignedCurvature(initialOptical);
    this.onTelemetry = onTelemetry;

    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: true, // Enables crisp snapshot export at any time
      powerPreference: 'high-performance',
    });

    if (!gl) {
      throw new Error('WebGL2 is required for Foveator retinal rendering.');
    }
    this.gl = gl;

    // Detect half-float FBO support for true linear-light pyramid & high-precision memory PDE
    const extFloat = gl.getExtension('EXT_color_buffer_float');
    const extHalfFloat = gl.getExtension('EXT_color_buffer_half_float');
    this.useHalfFloatTargets = Boolean(extFloat || extHalfFloat);

    const vao = gl.createVertexArray();
    if (!vao) {
      throw new Error('Failed to create WebGL2 VAO.');
    }
    this.vao = vao;

    this.blurProgram = createProgram(gl, FULLSCREEN_VERT, GAUSSIAN_BLUR_FRAG);
    this.memoryProgram = createProgram(gl, FULLSCREEN_VERT, MEMORY_UPDATE_FRAG);
    this.compositeProgram = createProgram(gl, FULLSCREEN_VERT, RETINA_COMPOSITE_FRAG);

    this.uBlur = {
      uSource: gl.getUniformLocation(this.blurProgram, 'uSource'),
      uTexelStep: gl.getUniformLocation(this.blurProgram, 'uTexelStep'),
      uDecodeSrgb: gl.getUniformLocation(this.blurProgram, 'uDecodeSrgb'),
      uEncodeSrgb: gl.getUniformLocation(this.blurProgram, 'uEncodeSrgb'),
    };

    this.uMem = {
      uPrevMemory: gl.getUniformLocation(this.memoryProgram, 'uPrevMemory'),
      uGaze: gl.getUniformLocation(this.memoryProgram, 'uGaze'),
      uAspect: gl.getUniformLocation(this.memoryProgram, 'uAspect'),
      uFovDeg: gl.getUniformLocation(this.memoryProgram, 'uFovDeg'),
      uE2Spatial: gl.getUniformLocation(this.memoryProgram, 'uE2Spatial'),
      uDt: gl.getUniformLocation(this.memoryProgram, 'uDt'),
      uGazeSpeed: gl.getUniformLocation(this.memoryProgram, 'uGazeSpeed'),
      uInitialRecall: gl.getUniformLocation(this.memoryProgram, 'uInitialRecall'),
      uRevisitGain: gl.getUniformLocation(this.memoryProgram, 'uRevisitGain'),
      uHalfLife: gl.getUniformLocation(this.memoryProgram, 'uHalfLife'),
      uInterference: gl.getUniformLocation(this.memoryProgram, 'uInterference'),
      uMemoryEnabled: gl.getUniformLocation(this.memoryProgram, 'uMemoryEnabled'),
      uHasGaze: gl.getUniformLocation(this.memoryProgram, 'uHasGaze'),
    };

    this.uComp = {
      uPyramid0: gl.getUniformLocation(this.compositeProgram, 'uPyramid0'),
      uPyramid1: gl.getUniformLocation(this.compositeProgram, 'uPyramid1'),
      uPyramid2: gl.getUniformLocation(this.compositeProgram, 'uPyramid2'),
      uPyramid3: gl.getUniformLocation(this.compositeProgram, 'uPyramid3'),
      uPyramid4: gl.getUniformLocation(this.compositeProgram, 'uPyramid4'),
      uPyramid5: gl.getUniformLocation(this.compositeProgram, 'uPyramid5'),
      uPyramid6: gl.getUniformLocation(this.compositeProgram, 'uPyramid6'),
      uMemoryTex: gl.getUniformLocation(this.compositeProgram, 'uMemoryTex'),
      uGaze: gl.getUniformLocation(this.compositeProgram, 'uGaze'),
      uAspect: gl.getUniformLocation(this.compositeProgram, 'uAspect'),
      uImageSize: gl.getUniformLocation(this.compositeProgram, 'uImageSize'),
      uPyramidIsLinear: gl.getUniformLocation(this.compositeProgram, 'uPyramidIsLinear'),
      uFovDeg: gl.getUniformLocation(this.compositeProgram, 'uFovDeg'),
      uE2Spatial: gl.getUniformLocation(this.compositeProgram, 'uE2Spatial'),
      uE2RedGreen: gl.getUniformLocation(this.compositeProgram, 'uE2RedGreen'),
      uE2BlueYellow: gl.getUniformLocation(this.compositeProgram, 'uE2BlueYellow'),
      uBlurScale: gl.getUniformLocation(this.compositeProgram, 'uBlurScale'),
      uConeLossStrength: gl.getUniformLocation(this.compositeProgram, 'uConeLossStrength'),
      uRodPurkinjeShift: gl.getUniformLocation(this.compositeProgram, 'uRodPurkinjeShift'),
      uPeripheralCrowding: gl.getUniformLocation(this.compositeProgram, 'uPeripheralCrowding'),
      uRetinalCurvature: gl.getUniformLocation(this.compositeProgram, 'uRetinalCurvature'),
      uMemoryEnabled: gl.getUniformLocation(this.compositeProgram, 'uMemoryEnabled'),
      uLensMode: gl.getUniformLocation(this.compositeProgram, 'uLensMode'),
      uSplitPos: gl.getUniformLocation(this.compositeProgram, 'uSplitPos'),
    };

    this.memoryTargets = [
      this.createRenderTarget(MEMORY_TEX_SIZE, MEMORY_TEX_SIZE, this.useHalfFloatTargets),
      this.createRenderTarget(MEMORY_TEX_SIZE, MEMORY_TEX_SIZE, this.useHalfFloatTargets),
    ];
    this.clearMemory();

    this.latestTelemetry = {
      imageWidth: 0,
      imageHeight: 0,
      rawMegapixels: 0,
      effectiveMegapixels: 0,
      bandwidthSavedPct: 0,
      memoryCoveragePct: 0,
      peakConsolidationPct: 0,
      gazeEccentricityDeg: 0,
      gazeX: 0.5,
      gazeY: 0.5,
      fps: 60,
    };
  }

  private createRenderTarget(width: number, height: number, halfFloat: boolean): RenderTarget {
    const gl = this.gl;
    const texture = gl.createTexture();
    const framebuffer = gl.createFramebuffer();
    if (!texture || !framebuffer) {
      throw new Error('Failed to create WebGL2 render target.');
    }

    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    const internalFormat = halfFloat ? gl.RGBA16F : gl.RGBA8;
    const type = halfFloat ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;
    gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, width, height, 0, gl.RGBA, type, null);

    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);

    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    if (status !== gl.FRAMEBUFFER_COMPLETE && halfFloat) {
      // Fallback safely to RGBA8 if half-float attachment rejected by driver
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return { texture, framebuffer, width, height };
  }

  private destroyRenderTarget(target: RenderTarget | null): void {
    if (!target) return;
    this.gl.deleteFramebuffer(target.framebuffer);
    this.gl.deleteTexture(target.texture);
  }

  private destroyPyramid(): void {
    for (const target of this.pyramidTargets) {
      this.destroyRenderTarget(target);
    }
    this.pyramidTargets = [];
    this.destroyRenderTarget(this.tempBlurTarget);
    this.tempBlurTarget = null;
  }

  setImage(source: HTMLImageElement | ImageBitmap): { width: number; height: number } {
    const gl = this.gl;
    const rawW = 'naturalWidth' in source ? source.naturalWidth : source.width;
    const rawH = 'naturalHeight' in source ? source.naturalHeight : source.height;
    const maxTex = Math.min(4096, gl.getParameter(gl.MAX_TEXTURE_SIZE) as number);

    let w = rawW;
    let h = rawH;
    if (w > maxTex || h > maxTex) {
      const scale = Math.min(maxTex / w, maxTex / h);
      w = Math.max(1, Math.round(w * scale));
      h = Math.max(1, Math.round(h * scale));
    }

    this.imageWidth = w;
    this.imageHeight = h;

    if (this.sourceTexture) {
      gl.deleteTexture(this.sourceTexture);
    }

    const tex = gl.createTexture();
    if (!tex) {
      throw new Error('Failed to create source image texture.');
    }
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    if (w !== rawW || h !== rawH) {
      const offscreen = document.createElement('canvas');
      offscreen.width = w;
      offscreen.height = h;
      const ctx = offscreen.getContext('2d');
      ctx?.drawImage(source, 0, 0, w, h);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, offscreen);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source);
    }
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.sourceTexture = tex;

    this.buildGaussianPyramid(w, h);
    this.clearMemory();
    this.hasImage = true;
    this.syncCanvasSize();
    this.renderSingleFrame(0);
    return { width: w, height: h };
  }

  private buildGaussianPyramid(baseW: number, baseH: number): void {
    const gl = this.gl;
    this.destroyPyramid();

    const encodeSrgb = this.useHalfFloatTargets ? 0 : 1;
    let prevTex = this.sourceTexture!;
    let prevW = baseW;
    let prevH = baseH;

    gl.useProgram(this.blurProgram);
    gl.bindVertexArray(this.vao);

    for (let level = 1; level < PYRAMID_LEVELS; level += 1) {
      const nextW = Math.max(8, Math.round(prevW / 2));
      const nextH = Math.max(8, Math.round(prevH / 2));

      const horizTemp = this.createRenderTarget(nextW, prevH, this.useHalfFloatTargets);
      const destTarget = this.createRenderTarget(nextW, nextH, this.useHalfFloatTargets);

      // Horizontal 9-tap Gaussian downsample
      gl.bindFramebuffer(gl.FRAMEBUFFER, horizTemp.framebuffer);
      gl.viewport(0, 0, nextW, prevH);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, prevTex);
      gl.uniform1i(this.uBlur.uSource, 0);
      gl.uniform2f(this.uBlur.uTexelStep, 1.0 / prevW, 0.0);
      gl.uniform1i(this.uBlur.uDecodeSrgb, level === 1 ? 1 : encodeSrgb);
      gl.uniform1i(this.uBlur.uEncodeSrgb, encodeSrgb);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // Vertical 9-tap Gaussian downsample
      gl.bindFramebuffer(gl.FRAMEBUFFER, destTarget.framebuffer);
      gl.viewport(0, 0, nextW, nextH);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, horizTemp.texture);
      gl.uniform1i(this.uBlur.uSource, 0);
      gl.uniform2f(this.uBlur.uTexelStep, 0.0, 1.0 / prevH);
      gl.uniform1i(this.uBlur.uDecodeSrgb, encodeSrgb);
      gl.uniform1i(this.uBlur.uEncodeSrgb, encodeSrgb);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      this.destroyRenderTarget(horizTemp);
      this.pyramidTargets.push(destTarget);
      prevTex = destTarget.texture;
      prevW = nextW;
      prevH = nextH;
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindVertexArray(null);
  }

  syncCanvasSize(): void {
    if (!this.hasImage) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = this.canvas.getBoundingClientRect();
    const targetW = Math.max(2, Math.round(rect.width * dpr));
    const targetH = Math.max(2, Math.round(rect.height * dpr));
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }
  }

  setGaze(normX: number, normY: number, active = true): void {
    this.gazeX = Math.min(1, Math.max(0, normX));
    this.gazeY = Math.min(1, Math.max(0, normY));
    this.hasGaze = active;
  }

  setOpticalParams(params: OpticalParams): void {
    this.optical = { ...params };
  }

  setMemoryParams(params: MemoryParams): void {
    const wasEnabled = this.memory.enabled;
    this.memory = { ...params };
    if (wasEnabled && !params.enabled) {
      this.clearMemory();
    }
  }

  setLensMode(mode: LensMode): void {
    this.lensMode = mode;
  }

  setSplitPosition(pos: number): void {
    this.splitPos = Math.min(0.95, Math.max(0.05, pos));
  }

  clearMemory(): void {
    const gl = this.gl;
    for (const rt of this.memoryTargets) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, rt.framebuffer);
      gl.viewport(0, 0, rt.width, rt.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.telemetryGrid.reset();
  }

  start(): void {
    if (this.disposed || this.rafId !== null) return;
    this.isPaused = false;
    this.lastFrameTime = performance.now();
    const tick = (now: number) => {
      if (this.disposed || this.isPaused) {
        this.rafId = null;
        return;
      }
      const dt = Math.min(0.1, Math.max(0, (now - this.lastFrameTime) / 1000));
      this.lastFrameTime = now;

      if (dt > 0.0005) {
        this.fpsSamples.push(1 / dt);
        if (this.fpsSamples.length > 24) this.fpsSamples.shift();
        const sum = this.fpsSamples.reduce((a, b) => a + b, 0);
        this.currentFps = Math.round(sum / this.fpsSamples.length);
      }

      this.syncCanvasSize();
      this.renderSingleFrame(dt, now);
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  pause(): void {
    this.isPaused = true;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  resume(): void {
    if (!this.disposed && this.isPaused) {
      this.start();
    }
  }

  private getTargetSignedCurvature(opt: OpticalParams): number {
    if (opt.geometryMode === 'concave') return opt.retinalCurvature;
    if (opt.geometryMode === 'retinal-map') return -opt.retinalCurvature;
    return 0;
  }

  private renderSingleFrame(dt: number, now = performance.now()): void {
    if (!this.hasImage || !this.sourceTexture || this.pyramidTargets.length < PYRAMID_LEVELS - 1) {
      return;
    }
    const gl = this.gl;
    const aspect = this.imageWidth / Math.max(1, this.imageHeight);

    // Track gaze angular velocity for saccadic interference
    if (dt > 0.0005) {
      const dx = this.gazeX - this.prevGazeX;
      const dy = (this.gazeY - this.prevGazeY) / Math.max(aspect, 0.001);
      const instantSpeed = Math.hypot(dx, dy) / dt;
      this.smoothedGazeSpeed = this.smoothedGazeSpeed * 0.84 + instantSpeed * 0.16;
      this.prevGazeX = this.gazeX;
      this.prevGazeY = this.gazeY;
    }

    // Flip Y once at the WebGL UV boundary (0=bottom, 1=top)
    const glGazeX = this.gazeX;
    const glGazeY = 1.0 - this.gazeY;

    gl.bindVertexArray(this.vao);

    // Pass 1: Update Ping-Pong Perceptual Scene Memory FBO
    const readMem = this.memoryTargets[this.memoryReadIndex];
    const writeMemIndex = 1 - this.memoryReadIndex;
    const writeMem = this.memoryTargets[writeMemIndex];

    gl.useProgram(this.memoryProgram);
    gl.bindFramebuffer(gl.FRAMEBUFFER, writeMem.framebuffer);
    gl.viewport(0, 0, writeMem.width, writeMem.height);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, readMem.texture);
    gl.uniform1i(this.uMem.uPrevMemory, 0);
    gl.uniform2f(this.uMem.uGaze, glGazeX, glGazeY);
    gl.uniform1f(this.uMem.uAspect, aspect);
    gl.uniform1f(this.uMem.uFovDeg, this.optical.fovDegrees);
    gl.uniform1f(this.uMem.uE2Spatial, this.optical.e2Spatial);
    gl.uniform1f(this.uMem.uDt, dt);
    gl.uniform1f(this.uMem.uGazeSpeed, this.smoothedGazeSpeed);
    gl.uniform1f(this.uMem.uInitialRecall, this.memory.initialRecallAcuity);
    gl.uniform1f(this.uMem.uRevisitGain, this.memory.revisitGain);
    gl.uniform1f(this.uMem.uHalfLife, this.memory.forgettingHalfLifeSec);
    gl.uniform1f(this.uMem.uInterference, this.memory.saccadicInterference);
    gl.uniform1i(this.uMem.uMemoryEnabled, this.memory.enabled ? 1 : 0);
    gl.uniform1i(this.uMem.uHasGaze, this.hasGaze ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    this.memoryReadIndex = writeMemIndex;

    // Pass 2: Composite final retinal frame to canvas
    gl.useProgram(this.compositeProgram);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);

    // Bind source + 6 Gaussian pyramid textures on units 0..6
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sourceTexture);
    gl.uniform1i(this.uComp.uPyramid0, 0);

    for (let i = 0; i < this.pyramidTargets.length; i += 1) {
      gl.activeTexture(gl.TEXTURE1 + i);
      gl.bindTexture(gl.TEXTURE_2D, this.pyramidTargets[i].texture);
      gl.uniform1i(this.uComp[`uPyramid${i + 1}`], i + 1);
    }

    // Bind updated perceptual memory texture on unit 7
    gl.activeTexture(gl.TEXTURE7);
    gl.bindTexture(gl.TEXTURE_2D, writeMem.texture);
    gl.uniform1i(this.uComp.uMemoryTex, 7);

    gl.uniform2f(this.uComp.uGaze, glGazeX, glGazeY);
    gl.uniform1f(this.uComp.uAspect, aspect);
    gl.uniform2f(this.uComp.uImageSize, this.imageWidth, this.imageHeight);
    gl.uniform1i(this.uComp.uPyramidIsLinear, this.useHalfFloatTargets ? 1 : 0);

    gl.uniform1f(this.uComp.uFovDeg, this.optical.fovDegrees);
    gl.uniform1f(this.uComp.uE2Spatial, this.optical.e2Spatial);
    gl.uniform1f(this.uComp.uE2RedGreen, this.optical.e2RedGreen);
    gl.uniform1f(this.uComp.uE2BlueYellow, this.optical.e2BlueYellow);
    gl.uniform1f(this.uComp.uBlurScale, this.optical.blurScale);
    gl.uniform1f(this.uComp.uConeLossStrength, this.optical.coneLossStrength);
    // Smoothly morph screen curvature across Retinal/V1 Map (-c) <-> Flat (0) <-> Concave Dome (+c)
    const targetCurv = this.getTargetSignedCurvature(this.optical);
    if (dt > 0.0005) {
      const alpha = 1 - Math.exp(-dt * 9.5);
      this.currentCurvature += (targetCurv - this.currentCurvature) * alpha;
      if (Math.abs(targetCurv - this.currentCurvature) < 0.0008) {
        this.currentCurvature = targetCurv;
      }
    } else {
      this.currentCurvature = targetCurv;
    }

    gl.uniform1f(this.uComp.uRodPurkinjeShift, this.optical.rodPurkinjeShift);
    gl.uniform1f(this.uComp.uPeripheralCrowding, this.optical.peripheralCrowding);
    gl.uniform1f(this.uComp.uRetinalCurvature, this.currentCurvature);

    gl.uniform1i(this.uComp.uMemoryEnabled, this.memory.enabled ? 1 : 0);
    gl.uniform1i(this.uComp.uLensMode, lensModeToInt(this.lensMode));
    gl.uniform1f(this.uComp.uSplitPos, this.splitPos);

    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);

    // Step lightweight shadow telemetry grid every frame (0.03ms) and publish throttled at ~10Hz
    const gridStats = this.telemetryGrid.step(
      dt,
      this.gazeX,
      this.gazeY,
      this.smoothedGazeSpeed,
      aspect,
      this.optical,
      this.memory,
      this.hasGaze
    );

    if (now - this.lastTelemetryTime >= 110 || dt === 0) {
      this.lastTelemetryTime = now;
      const rawMp = (this.imageWidth * this.imageHeight) / 1_000_000;
      const effectiveMp =
        this.lensMode === 'original' ? rawMp : rawMp * gridStats.effectivePixelFraction;
      const savedPct =
        this.lensMode === 'original'
          ? 0
          : Math.max(0, Math.min(99.5, (1 - gridStats.effectivePixelFraction) * 100));

      const eccFromCenter = computeEccentricityDeg(
        this.gazeX,
        this.gazeY,
        0.5,
        0.5,
        aspect,
        this.optical.fovDegrees
      );

      this.latestTelemetry = {
        imageWidth: this.imageWidth,
        imageHeight: this.imageHeight,
        rawMegapixels: rawMp,
        effectiveMegapixels: effectiveMp,
        bandwidthSavedPct: savedPct,
        memoryCoveragePct: gridStats.memoryCoveragePct,
        peakConsolidationPct: gridStats.peakConsolidationPct,
        gazeEccentricityDeg: eccFromCenter,
        gazeX: this.gazeX,
        gazeY: this.gazeY,
        fps: this.currentFps,
      };
      this.onTelemetry?.(this.latestTelemetry);
    }
  }

  getTelemetry(): RetinalTelemetry {
    return this.latestTelemetry;
  }

  exportSnapshotDataUrl(mimeType = 'image/png'): string {
    this.renderSingleFrame(0);
    return this.canvas.toDataURL(mimeType, 0.94);
  }

  dispose(): void {
    this.disposed = true;
    this.pause();
    const gl = this.gl;
    this.destroyPyramid();
    if (this.sourceTexture) {
      gl.deleteTexture(this.sourceTexture);
      this.sourceTexture = null;
    }
    this.destroyRenderTarget(this.memoryTargets[0]);
    this.destroyRenderTarget(this.memoryTargets[1]);
    gl.deleteProgram(this.blurProgram);
    gl.deleteProgram(this.memoryProgram);
    gl.deleteProgram(this.compositeProgram);
    gl.deleteVertexArray(this.vao);
  }
}
