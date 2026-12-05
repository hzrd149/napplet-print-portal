// Holographic panels: a 2D canvas drawn in an immediate-mode style, shown on a
// plane through a scanline and glitch shader. Buttons register hit regions
// while drawing; pointers hit-test them through the ray's UV coordinate.
import {
  CanvasTexture,
  DoubleSide,
  Mesh,
  PlaneGeometry,
  SRGBColorSpace,
  ShaderMaterial,
  type Intersection,
} from 'three';
import { FONT_DISPLAY, FONT_MONO, NEON } from './theme.js';
import type { Pointer, Target } from './input.js';

interface Region {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  onPress?: () => void;
  disabled?: boolean;
}

export interface TextStyle {
  size?: number;
  color?: string;
  font?: 'display' | 'mono';
  align?: CanvasTextAlign;
  baseline?: CanvasTextBaseline;
  max?: number;
  weight?: number;
  glow?: number;
}

export interface ButtonStyle {
  color?: string;
  active?: boolean;
  disabled?: boolean;
  size?: number;
}

export class Painter {
  constructor(
    readonly ctx: CanvasRenderingContext2D,
    readonly width: number,
    readonly height: number,
    private readonly regions: Region[],
    private readonly hovered: Set<string>,
  ) {}

  text(value: string, x: number, y: number, style: TextStyle = {}) {
    const ctx = this.ctx;
    const size = style.size ?? 24;
    ctx.font = `${style.weight ?? (style.font === 'display' ? 700 : 400)} ${size}px ${style.font === 'display' ? FONT_DISPLAY : FONT_MONO}`;
    ctx.textAlign = style.align ?? 'left';
    ctx.textBaseline = style.baseline ?? 'middle';
    ctx.fillStyle = style.color ?? NEON.text;
    ctx.shadowColor = style.color ?? NEON.text;
    ctx.shadowBlur = style.glow ?? 8;
    let text = value;
    if (style.max) text = fit(ctx, value, style.max);
    ctx.fillText(text, x, y);
    ctx.shadowBlur = 0;
    return ctx.measureText(text).width;
  }

  /** Word-wrapped text; returns the y below the last line. */
  paragraph(value: string, x: number, y: number, width: number, style: TextStyle & { lineHeight?: number; lines?: number } = {}) {
    const size = style.size ?? 22;
    this.ctx.font = `${style.weight ?? 400} ${size}px ${style.font === 'display' ? FONT_DISPLAY : FONT_MONO}`;
    const words = value.split(/\s+/);
    const lines: string[] = [];
    let line = '';
    for (const word of words) {
      const next = line ? `${line} ${word}` : word;
      if (this.ctx.measureText(next).width > width && line) {
        lines.push(line);
        line = word;
      } else line = next;
    }
    if (line) lines.push(line);
    const max = style.lines ?? 99;
    const shown = lines.slice(0, max);
    if (lines.length > max) shown[max - 1] = fit(this.ctx, `${shown[max - 1]}…`, width);
    const lh = style.lineHeight ?? size * 1.3;
    shown.forEach((l, i) => this.text(l, x, y + i * lh, { ...style, max: width }));
    return y + shown.length * lh;
  }

  rect(x: number, y: number, w: number, h: number, fill?: string, stroke?: string, lineWidth = 2) {
    const ctx = this.ctx;
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fillRect(x, y, w, h);
    }
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = lineWidth;
      ctx.strokeRect(x + lineWidth / 2, y + lineWidth / 2, w - lineWidth, h - lineWidth);
    }
  }

  /** A cut-corner neon frame. */
  frame(x: number, y: number, w: number, h: number, color: string, fill?: string, cut = 14, lineWidth = 3) {
    const ctx = this.ctx;
    ctx.beginPath();
    ctx.moveTo(x + cut, y);
    ctx.lineTo(x + w, y);
    ctx.lineTo(x + w, y + h - cut);
    ctx.lineTo(x + w - cut, y + h);
    ctx.lineTo(x, y + h);
    ctx.lineTo(x, y + cut);
    ctx.closePath();
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.shadowColor = color;
    ctx.shadowBlur = 12;
    ctx.stroke();
    ctx.shadowBlur = 0;
  }

  bar(x: number, y: number, w: number, h: number, share: number | null, color: string, time = 0) {
    this.rect(x, y, w, h, 'rgba(255,255,255,0.06)', color, 2);
    const ctx = this.ctx;
    ctx.fillStyle = color;
    ctx.shadowColor = color;
    ctx.shadowBlur = 14;
    if (share === null) {
      const seg = w * 0.25;
      const pos = ((time * 0.6) % 1) * (w + seg) - seg;
      ctx.fillRect(Math.max(x + 3, x + pos), y + 3, Math.min(seg, x + w - 3 - Math.max(x + 3, x + pos)), h - 6);
    } else ctx.fillRect(x + 3, y + 3, Math.max(0, (w - 6) * Math.min(1, share)), h - 6);
    ctx.shadowBlur = 0;
  }

  button(id: string, x: number, y: number, w: number, h: number, label: string, onPress: () => void, style: ButtonStyle = {}) {
    const hover = this.hovered.has(id) && !style.disabled;
    const color = style.disabled ? NEON.dim : (style.color ?? NEON.cyan);
    const fill = style.active ? withAlpha(color, 0.35) : hover ? withAlpha(color, 0.22) : 'rgba(255,255,255,0.04)';
    this.frame(x, y, w, h, color, fill, Math.min(12, h / 3), hover ? 4 : 2.5);
    this.text(label, x + w / 2, y + h / 2 + 1, {
      align: 'center',
      size: style.size ?? Math.min(28, h * 0.45),
      color: style.disabled ? NEON.dim : hover || style.active ? '#ffffff' : color,
      font: 'display',
      max: w - 12,
      glow: hover ? 16 : 6,
    });
    this.regions.push({ id, x, y, w, h, onPress, disabled: style.disabled });
  }

  image(source: CanvasImageSource, x: number, y: number, w: number, h: number) {
    this.ctx.drawImage(source, x, y, w, h);
  }
}

export interface PanelOptions {
  /** Canvas size in pixels. */
  width: number;
  height: number;
  /** Width in metres; the height follows the canvas aspect. */
  worldWidth: number;
  draw: (p: Painter, time: number) => void;
  /** Draw no background frame (for labels). */
  bare?: boolean;
  color?: string;
  opacity?: number;
}

const vertex = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const fragment = /* glsl */ `
uniform sampler2D map;
uniform float time;
uniform float glitch;
uniform float opacity;
varying vec2 vUv;
float hash(float n) { return fract(sin(n) * 43758.5453); }
void main() {
  vec2 uv = vUv;
  float row = floor(uv.y * 48.0);
  float tear = step(1.0 - glitch * 0.35, hash(row + floor(time * 24.0)));
  uv.x += tear * glitch * 0.04 * (hash(row * 7.1 + time) - 0.5);
  vec4 c = texture2D(map, uv);
  if (glitch > 0.01) {
    c.r = texture2D(map, uv + vec2(glitch * 0.008, 0.0)).r;
    c.b = texture2D(map, uv - vec2(glitch * 0.008, 0.0)).b;
  }
  float scan = 0.93 + 0.07 * sin(uv.y * 420.0 - time * 5.0);
  c.rgb *= scan;
  gl_FragColor = vec4(c.rgb, c.a * opacity);
  #include <colorspace_fragment>
}`;

export class Panel implements Target {
  readonly canvas = document.createElement('canvas');
  readonly ctx: CanvasRenderingContext2D;
  readonly texture: CanvasTexture;
  readonly mesh: Mesh<PlaneGeometry, ShaderMaterial>;
  readonly object: Mesh;
  private regions: Region[] = [];
  private hovered = new Map<number, string>();
  private dirty = true;
  /** Redraw every frame (animated contents). */
  animated = false;
  private glitchLevel = 0;

  constructor(private readonly options: PanelOptions) {
    this.canvas.width = options.width;
    this.canvas.height = options.height;
    this.ctx = this.canvas.getContext('2d')!;
    this.texture = new CanvasTexture(this.canvas);
    this.texture.colorSpace = SRGBColorSpace;
    this.texture.anisotropy = 4;
    const worldHeight = (options.worldWidth * options.height) / options.width;
    const material = new ShaderMaterial({
      uniforms: { map: { value: this.texture }, time: { value: 0 }, glitch: { value: 0 }, opacity: { value: options.opacity ?? 1 } },
      vertexShader: vertex,
      fragmentShader: fragment,
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
    });
    this.mesh = new Mesh(new PlaneGeometry(options.worldWidth, worldHeight), material);
    this.mesh.renderOrder = 2;
    this.object = this.mesh;
  }

  get worldHeight() {
    return (this.options.worldWidth * this.options.height) / this.options.width;
  }

  invalidate() {
    this.dirty = true;
  }

  glitch(amount = 1) {
    this.glitchLevel = Math.max(this.glitchLevel, amount);
  }

  update(time: number, dt: number) {
    const u = this.mesh.material.uniforms;
    u.time.value = time;
    this.glitchLevel = Math.max(0, this.glitchLevel - dt * 2.5);
    // A faint idle flicker keeps the holograms alive.
    u.glitch.value = this.glitchLevel + (Math.random() < 0.004 ? 0.25 : 0);
    if (!this.dirty && !this.animated) return;
    this.dirty = false;
    this.redraw(time);
  }

  private redraw(time: number) {
    const { ctx, canvas } = this;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    this.regions = [];
    const painter = new Painter(ctx, canvas.width, canvas.height, this.regions, new Set(this.hovered.values()));
    if (!this.options.bare) painter.frame(3, 3, canvas.width - 6, canvas.height - 6, this.options.color ?? NEON.cyan, NEON.panel, 22, 3);
    this.options.draw(painter, time);
    this.texture.needsUpdate = true;
  }

  private regionAt(hit: Intersection) {
    if (!hit.uv) return undefined;
    const x = hit.uv.x * this.canvas.width;
    const y = (1 - hit.uv.y) * this.canvas.height;
    return this.regions.find((r) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h);
  }

  hover(pointer: Pointer, hit: Intersection) {
    const region = this.regionAt(hit);
    const id = region && !region.disabled ? region.id : undefined;
    if (this.hovered.get(pointer.id) === id) return;
    if (id) {
      this.hovered.set(pointer.id, id);
      pointer.pulse(0.15, 15);
      pointer.cue('hover');
    } else this.hovered.delete(pointer.id);
    this.dirty = true;
  }

  leave(pointer: Pointer) {
    if (this.hovered.delete(pointer.id)) this.dirty = true;
  }

  /** True when the hit lands on a button. */
  wants(hit: Intersection) {
    const region = this.regionAt(hit);
    return !!region && !region.disabled;
  }

  press(pointer: Pointer, hit: Intersection) {
    const region = this.regionAt(hit);
    if (!region || region.disabled || !region.onPress) return;
    pointer.pulse(0.5, 30);
    pointer.cue('click');
    region.onPress();
    this.dirty = true;
  }
}

function fit(ctx: CanvasRenderingContext2D, text: string, max: number) {
  if (ctx.measureText(text).width <= max) return text;
  let out = text;
  while (out.length > 1 && ctx.measureText(`${out}…`).width > max) out = out.slice(0, -1);
  return `${out}…`;
}

export function withAlpha(hex: string, alpha: number) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}
