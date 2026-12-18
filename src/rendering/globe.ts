// WebGL2 globe preview. Geometry is uploaded once in init(); update() only
// re-uploads the per-vertex color buffer via bufferSubData.

import type { IcoGrid } from '../core/icosphere.ts';
import type { WorldState } from '../core/world.ts';
import { VERTEX_SRC, FRAGMENT_SRC } from './shaders.ts';
import { perspective, translation, rotationX, rotationY, multiply } from './mat4.ts';
import { fillCellColors, type GlobeColorMode } from './colors.ts';

function compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type)!;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    throw new Error(`Shader compile failed: ${gl.getShaderInfoLog(sh)}`);
  }
  return sh;
}

export class GlobeRenderer {
  readonly canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private vao: WebGLVertexArrayObject | null = null;
  private colorBuffer: WebGLBuffer | null = null;
  private colors = new Float32Array(0);
  private indexCount = 0;
  private uProjection: WebGLUniformLocation;
  private uView: WebGLUniformLocation;
  private uRotation: WebGLUniformLocation;
  private uLightDir: WebGLUniformLocation;
  private uLighting: WebGLUniformLocation;
  private projection = perspective(Math.PI / 4, 1, 0.1, 100);
  private yaw = 0;
  private pitch = 0.35;
  private distance = 3.2;
  private dragging = false;
  private lastX = 0;
  private lastY = 0;
  private raf = 0;
  autoRotate = true;
  lighting = true;
  mode: GlobeColorMode = 'elevation';
  private lastState: WorldState | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', { antialias: true });
    if (!gl) throw new Error('WebGL2 is not available in this browser');
    this.gl = gl;
    const prog = gl.createProgram()!;
    gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VERTEX_SRC));
    gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT_SRC));
    gl.bindAttribLocation(prog, 0, 'position');
    gl.bindAttribLocation(prog, 1, 'color');
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error(`Program link failed: ${gl.getProgramInfoLog(prog)}`);
    }
    this.program = prog;
    this.uProjection = gl.getUniformLocation(prog, 'uProjection')!;
    this.uView = gl.getUniformLocation(prog, 'uView')!;
    this.uRotation = gl.getUniformLocation(prog, 'uRotation')!;
    this.uLightDir = gl.getUniformLocation(prog, 'uLightDir')!;
    this.uLighting = gl.getUniformLocation(prog, 'uLighting')!;
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    this.attachInput();
  }

  init(grid: IcoGrid): void {
    const gl = this.gl;
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);

    const posBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
    gl.bufferData(gl.ARRAY_BUFFER, grid.positions, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);

    this.colors = new Float32Array(grid.cellCount * 3).fill(0.5);
    this.colorBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.colorBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, this.colors, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);

    // Icosphere faces wind counter-clockwise seen from outside, matching GL's default front face.
    const idx = grid.faces;
    const ibo = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    this.indexCount = idx.length;
    gl.bindVertexArray(null);

    this.resize(this.canvas.clientWidth || 800, this.canvas.clientHeight || 600);
    if (!this.raf) this.loop();
  }

  update(state: WorldState, mode: GlobeColorMode = this.mode): void {
    if (!this.colorBuffer) throw new Error('GlobeRenderer.init(grid) must be called first');
    this.mode = mode;
    this.lastState = state;
    fillCellColors(state, mode, this.colors);
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.colorBuffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.colors);
  }

  /** Re-color the last state with a different mode (no-op before any update). */
  setMode(mode: GlobeColorMode): void {
    this.mode = mode;
    if (this.lastState) this.update(this.lastState, mode);
  }

  resize(w: number, h: number): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    this.projection = perspective(Math.PI / 4, w / Math.max(1, h), 0.1, 100);
  }

  dispose(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  private loop = (): void => {
    this.raf = requestAnimationFrame(this.loop);
    if (this.autoRotate && !this.dragging) this.yaw += 0.0025;
    this.draw();
  };

  private draw(): void {
    const gl = this.gl;
    gl.clearColor(0.04, 0.05, 0.08, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (!this.vao) return;
    gl.useProgram(this.program);
    const rotation = multiply(rotationX(this.pitch), rotationY(this.yaw));
    gl.uniformMatrix4fv(this.uProjection, false, this.projection);
    gl.uniformMatrix4fv(this.uView, false, translation(0, 0, -this.distance));
    gl.uniformMatrix4fv(this.uRotation, false, rotation);
    gl.uniform3f(this.uLightDir, -0.5, 0.6, 0.8);
    gl.uniform1f(this.uLighting, this.lighting ? 1 : 0);
    gl.bindVertexArray(this.vao);
    gl.drawElements(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_INT, 0);
    gl.bindVertexArray(null);
  }

  /** Called with the unit vector under a click (not a drag) when set. */
  onPick: ((p: [number, number, number]) => void) | null = null;
  private downX = 0;
  private downY = 0;

  /** Unit vector on the planet under a client (CSS pixel) position, or null if it misses. */
  pick(clientX: number, clientY: number): [number, number, number] | null {
    const r = this.canvas.getBoundingClientRect();
    const nx = ((clientX - r.left) / r.width) * 2 - 1;
    const ny = 1 - ((clientY - r.top) / r.height) * 2;
    const t = Math.tan(Math.PI / 8); // half of the 45° vertical field of view
    let dx = nx * t * (r.width / Math.max(1, r.height));
    let dy = ny * t;
    let dz = -1;
    const dl = Math.hypot(dx, dy, dz);
    dx /= dl; dy /= dl; dz /= dl;
    // Camera at the origin; unit sphere centred at (0, 0, -distance).
    const d = this.distance;
    const b = dz * d;
    const disc = b * b - (d * d - 1);
    if (disc < 0) return null;
    const s = -b - Math.sqrt(disc);
    const wx = s * dx, wy = s * dy, wz = s * dz + d;
    // Undo the model rotation R = Rx(pitch)·Ry(yaw): p = Ry(-yaw)·Rx(-pitch)·w.
    const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    const x1 = wx;
    const y1 = cp * wy + sp * wz;
    const z1 = -sp * wy + cp * wz;
    const cy = Math.cos(this.yaw), sy = Math.sin(this.yaw);
    const x = cy * x1 - sy * z1;
    const z = sy * x1 + cy * z1;
    const l = Math.hypot(x, y1, z) || 1;
    return [x / l, y1 / l, z / l];
  }

  private attachInput(): void {
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => {
      this.dragging = true;
      this.lastX = this.downX = e.clientX;
      this.lastY = this.downY = e.clientY;
      c.setPointerCapture(e.pointerId);
    });
    c.addEventListener('pointerup', (e) => {
      if (!this.onPick || Math.hypot(e.clientX - this.downX, e.clientY - this.downY) > 5) return;
      const p = this.pick(e.clientX, e.clientY);
      if (p) this.onPick(p);
    });
    c.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      this.yaw += (e.clientX - this.lastX) * 0.006;
      this.pitch = Math.max(-1.4, Math.min(1.4, this.pitch + (e.clientY - this.lastY) * 0.006));
      this.lastX = e.clientX;
      this.lastY = e.clientY;
    });
    const end = () => { this.dragging = false; };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.distance = Math.max(1.6, Math.min(8, this.distance * Math.exp(e.deltaY * 0.001)));
    }, { passive: false });
  }
}
