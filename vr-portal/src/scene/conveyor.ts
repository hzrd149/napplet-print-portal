// Jobs ride a curved conveyor belt to the player's right, newest next to the
// printer. Each job is a holo card colored by status; clicking a card selects
// it (details and Cancel on the panel above), and throwing it into the
// shredder cancels a running job or archives a finished one.
import {
  AdditiveBlending,
  BufferGeometry,
  CylinderGeometry,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  Line,
  LineBasicMaterial,
  Mesh,
  MeshStandardMaterial,
  Quaternion,
  ShaderMaterial,
  Vector3,
  type Scene,
} from 'three';
import type { Job } from '../../../napplet/src/protocol.js';
import type { Grabbed, Input, Pointer, Target, Zone } from './input.js';
import { Panel } from './panel.js';
import { NEON, statusColor } from './theme.js';
import { isTerminal, jobOptionsText } from '../session.js';

const START = 16;
const STEP = 6.5;
const RADIUS = 1.1;
const BELT_Y = 0.86;
export const SLOTS = 7;

const point = (angle: number, r: number, y: number, out = new Vector3()) => {
  const a = (angle * Math.PI) / 180;
  return out.set(Math.sin(a) * r, y, -Math.cos(a) * r);
};

export interface ConveyorActions {
  select(id: string): void;
  drop(id: string, zone: string | null, moved: boolean): void;
}

/** "3 min ago" for a job's `created` time, in milliseconds. */
export function ago(created: number) {
  const s = Math.max(0, Math.floor((Date.now() - created) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(created).toLocaleDateString();
}

class Card implements Target {
  readonly panel: Panel;
  readonly object: Group = new Group();
  readonly target = new Vector3();
  readonly targetRotation = new Quaternion();
  selected = false;
  private lift = 0;

  constructor(
    public job: Job,
    private readonly actions: ConveyorActions,
    private readonly scene: Scene,
  ) {
    this.panel = new Panel({ width: 320, height: 400, worldWidth: 0.13, color: statusColor(job.status), draw: (p) => this.draw(p) });
    this.object.add(this.panel.mesh);
    this.object.userData = { kind: 'job', id: job.id };
  }

  setJob(job: Job, selected: boolean) {
    if (job.status !== this.job.status || job.reason !== this.job.reason || selected !== this.selected) {
      if (job.status !== this.job.status) this.panel.glitch(0.8);
      this.job = job;
      this.selected = selected;
      this.panel.invalidate();
    }
  }

  private draw(p: import('./panel.js').Painter) {
    const job = this.job;
    const color = statusColor(job.status);
    p.rect(12, 12, 296, 64, color);
    p.text(job.status.toUpperCase(), 160, 46, { size: 30, align: 'center', font: 'display', color: '#05010f', glow: 0, max: 280 });
    p.text(job.printer, 24, 112, { size: 28, color: NEON.text, max: 272 });
    p.text(ago(job.created), 24, 150, { size: 22, color: NEON.dim });
    p.text(`#${job.id.slice(0, 8)}`, 296, 150, { size: 20, color: NEON.dim, align: 'right' });
    const opts = jobOptionsText(job);
    let y = 196;
    if (opts) y = p.paragraph(opts, 24, y, 272, { size: 20, color: NEON.cyan, lines: 2 }) + 6;
    if (job.reason) p.paragraph(job.reason, 24, y, 272, { size: 20, color: color, lines: 4 });
    if (this.selected) p.frame(4, 4, 312, 392, '#ffffff', undefined, 22, 5);
  }

  hover(pointer: Pointer) {
    pointer.pulse(0.1, 10);
    this.lift = 1;
  }

  leave() {
    this.lift = 0;
  }

  wants() {
    return true;
  }

  grab(): Grabbed {
    this.scene.attach(this.object);
    return {
      object: this.object,
      drop: (zone: Zone | null, moved: boolean) => this.actions.drop(this.job.id, zone?.name ?? null, moved),
    };
  }

  update(time: number, dt: number, held: boolean, phase: number) {
    this.panel.update(time, dt);
    if (held) return;
    const k = Math.min(1, dt * 5);
    const target = this.target.clone();
    target.y += (this.selected ? 0.06 : 0) + this.lift * 0.015;
    if (!isTerminal(this.job)) target.y += Math.sin(time * 3 + phase) * 0.006;
    this.object.position.lerp(target, k);
    this.object.quaternion.slerp(this.targetRotation, k);
  }

  dispose() {
    this.object.removeFromParent();
    this.panel.texture.dispose();
  }
}

export class Conveyor {
  readonly group = new Group();
  private cards = new Map<string, Card>();
  private beltMaterial: ShaderMaterial;
  private flow = 0;
  private stale = 0;

  constructor(
    private readonly scene: Scene,
    private readonly input: Input,
    private readonly actions: ConveyorActions,
  ) {
    const end = START + STEP * (SLOTS - 1) + 6;
    const steps = 40;
    const positions: number[] = [];
    const uvs: number[] = [];
    const index: number[] = [];
    for (let i = 0; i <= steps; i++) {
      const angle = START - 6 + ((end - START + 6) * i) / steps;
      const inner = point(angle, RADIUS - 0.09, BELT_Y);
      const outer = point(angle, RADIUS + 0.09, BELT_Y);
      positions.push(inner.x, inner.y, inner.z, outer.x, outer.y, outer.z);
      uvs.push(i / steps, 0, i / steps, 1);
      if (i < steps) index.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
    geometry.setIndex(index);
    this.beltMaterial = new ShaderMaterial({
      side: DoubleSide,
      transparent: true,
      uniforms: { flow: { value: 0 } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: /* glsl */ `
        varying vec2 vUv; uniform float flow;
        void main(){
          float chevron = fract(vUv.x * 14.0 - abs(vUv.y - 0.5) * 0.8 - flow);
          float on = smoothstep(0.0, 0.08, chevron) * (1.0 - smoothstep(0.18, 0.26, chevron));
          float rail = smoothstep(0.9, 1.0, abs(vUv.y - 0.5) * 2.0);
          vec3 base = vec3(0.05, 0.01, 0.1);
          vec3 col = base + vec3(1.0, 0.16, 0.5) * on * 0.7 + vec3(0.0, 0.9, 1.0) * rail * 1.3;
          gl_FragColor = vec4(col, 0.92);
          #include <colorspace_fragment>
        }`,
    });
    this.group.add(new Mesh(geometry, this.beltMaterial));

    for (const r of [RADIUS - 0.09, RADIUS + 0.09]) {
      const pts: number[] = [];
      for (let i = 0; i <= steps; i++) {
        const p = point(START - 6 + ((end - START + 6) * i) / steps, r, BELT_Y + 0.012);
        pts.push(p.x, p.y, p.z);
      }
      const g = new BufferGeometry();
      g.setAttribute('position', new Float32BufferAttribute(pts, 3));
      this.group.add(new Line(g, new LineBasicMaterial({ color: NEON.cyan, blending: AdditiveBlending, transparent: true })));
    }
    const legMaterial = new MeshStandardMaterial({ color: '#1c1236', metalness: 0.7, roughness: 0.4 });
    for (const angle of [START, START + 22, end - 4]) {
      const leg = new Mesh(new CylinderGeometry(0.018, 0.025, BELT_Y, 6), legMaterial);
      point(angle, RADIUS, BELT_Y / 2, leg.position);
      this.group.add(leg);
    }
    scene.add(this.group);
  }

  private slot(i: number, position: Vector3, rotation: Quaternion) {
    const angle = START + i * STEP;
    point(angle, RADIUS, BELT_Y + 0.095, position);
    rotation.setFromAxisAngle(new Vector3(0, 1, 0), (-angle * Math.PI) / 180);
  }

  sync(jobs: Job[], selected: string) {
    const shown = jobs.slice(0, SLOTS);
    for (const [id, card] of this.cards) {
      if (shown.some((j) => j.id === id)) continue;
      this.input.remove(card);
      card.dispose();
      this.cards.delete(id);
    }
    shown.forEach((job, i) => {
      let card = this.cards.get(job.id);
      if (!card) {
        card = new Card(job, this.actions, this.scene);
        // New cards come out of the printer.
        card.object.position.set(0.12, 0.7, -0.85);
        this.scene.add(card.object);
        this.cards.set(job.id, card);
        this.input.add(card);
        this.flow = 1.2;
      }
      card.setJob(job, job.id === selected);
      this.slot(i, card.target, card.targetRotation);
    });
  }

  objectFor(id: string) {
    return this.cards.get(id)?.object;
  }

  update(time: number, dt: number) {
    if (this.flow > 0) {
      this.flow -= dt;
      this.beltMaterial.uniforms.flow.value += dt * 0.8;
    }
    // Refresh the "min ago" lines now and then.
    this.stale += dt;
    const refresh = this.stale > 30;
    if (refresh) this.stale = 0;
    let n = 0;
    for (const card of this.cards.values()) {
      if (refresh) card.panel.invalidate();
      card.update(time, dt, this.input.isHeld(card.object), n++);
    }
  }
}
