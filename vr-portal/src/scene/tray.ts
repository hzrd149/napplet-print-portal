// Staged documents float as holographic "data shards" above a shelf to the
// player's left. Grab one and drop it into the printer's intake to load it,
// or into the shredder to discard it; a plain click loads (or unloads) it.
import {
  AdditiveBlending,
  CanvasTexture,
  Color,
  DoubleSide,
  EdgesGeometry,
  Group,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  Object3D,
  PlaneGeometry,
  Quaternion,
  SRGBColorSpace,
  ShaderMaterial,
  Vector3,
  type Scene,
} from 'three';
import type { Grabbed, Input, Pointer, Target, Zone } from './input.js';
import { Panel } from './panel.js';
import { NEON, place } from './theme.js';
import { MAX_STAGED, mib, type StagedDoc } from '../documents.js';

const SHARD_W = 0.12;

const holoFragment = /* glsl */ `
uniform sampler2D map;
uniform float time;
uniform vec3 tint;
uniform float lift;
varying vec2 vUv;
void main() {
  vec4 c = texture2D(map, vUv);
  float edge = max(abs(vUv.x - 0.5), abs(vUv.y - 0.5)) * 2.0;
  float scan = 0.85 + 0.15 * sin(vUv.y * 300.0 - time * 8.0);
  vec3 col = mix(c.rgb, tint, 0.18 + 0.25 * smoothstep(0.7, 1.0, edge)) * scan * (0.7 + lift * 0.35);
  float alpha = 0.88 - 0.25 * smoothstep(0.85, 1.0, edge);
  gl_FragColor = vec4(col, alpha);
  #include <colorspace_fragment>
}`;

export interface TrayActions {
  drop(id: string, zone: string | null, moved: boolean): void;
  pickFiles(): void;
}

class Shard implements Target {
  readonly object = new Group();
  private readonly material: ShaderMaterial;
  private readonly frame: LineSegments<EdgesGeometry, LineBasicMaterial>;
  readonly label: Panel;
  readonly target = new Vector3();
  readonly targetRotation = new Quaternion();
  lit = 0;
  problem = '';

  constructor(
    readonly doc: StagedDoc,
    private readonly actions: TrayActions,
    private readonly scene: Scene,
  ) {
    const thumb = doc.thumb;
    const aspect = thumb ? thumb.height / thumb.width : 1.414;
    const height = SHARD_W * Math.min(1.6, Math.max(0.6, aspect));
    const texture = thumb ? new CanvasTexture(thumb) : null;
    if (texture) texture.colorSpace = SRGBColorSpace;
    this.material = new ShaderMaterial({
      uniforms: { map: { value: texture }, time: { value: 0 }, tint: { value: new Color(NEON.cyan) }, lift: { value: 0 } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: holoFragment,
      transparent: true,
      side: DoubleSide,
      depthWrite: false,
    });
    const plane = new Mesh(new PlaneGeometry(SHARD_W, height), this.material);
    plane.renderOrder = 3;
    this.frame = new LineSegments(
      new EdgesGeometry(new PlaneGeometry(SHARD_W + 0.008, height + 0.008)),
      new LineBasicMaterial({ color: NEON.cyan, transparent: true, blending: AdditiveBlending }),
    );
    this.label = new Panel({
      width: 320,
      height: 72,
      worldWidth: SHARD_W + 0.03,
      bare: true,
      draw: (p) => {
        p.text(doc.name, 160, 22, { size: 24, align: 'center', max: 310, color: this.problem ? NEON.red : NEON.text });
        p.text(`${doc.format.label} · ${mib(doc.bytes.length)}`, 160, 54, { size: 20, align: 'center', color: NEON.dim, max: 310 });
      },
    });
    this.label.mesh.position.y = -height / 2 - 0.022;
    this.object.add(plane, this.frame, this.label.mesh);
    this.object.userData = { kind: 'doc', id: doc.id };
  }

  setProblem(problem: string) {
    if (problem === this.problem) return;
    this.problem = problem;
    this.label.invalidate();
  }

  hover(pointer: Pointer) {
    this.lit = 1;
    pointer.pulse(0.1, 10);
  }

  leave() {
    this.lit = 0;
  }

  grab(): Grabbed {
    this.scene.attach(this.object);
    return {
      object: this.object,
      drop: (zone: Zone | null, moved: boolean) => this.actions.drop(this.doc.id, zone?.name ?? null, moved),
    };
  }

  update(time: number, dt: number, held: boolean) {
    const u = this.material.uniforms;
    u.time.value = time;
    u.lift.value += ((held ? 1 : this.lit) - u.lift.value) * Math.min(1, dt * 10);
    const color = this.problem ? NEON.red : held ? NEON.pink : NEON.cyan;
    (u.tint.value as Color).set(color);
    this.frame.material.color.set(color);
    this.label.update(time, dt);
    if (held) return;
    const k = Math.min(1, dt * 7);
    this.object.position.lerp(this.target, k);
    this.object.quaternion.slerp(this.targetRotation, k);
  }

  dispose() {
    this.object.removeFromParent();
    this.material.uniforms.map.value?.dispose();
  }
}

export class DocTray {
  readonly group = new Group();
  readonly shelf: Panel;
  private shards = new Map<string, Shard>();
  private count = 0;

  constructor(
    private readonly scene: Scene,
    private readonly input: Input,
    private readonly actions: TrayActions,
  ) {
    place(this.group, -32, 0.82, 0.98);
    this.group.rotation.x = 0;
    this.shelf = new Panel({
      width: 900,
      height: 170,
      worldWidth: 0.6,
      color: NEON.cyan,
      draw: (p) => {
        p.text('DATA SHARDS', 36, 50, { size: 30, font: 'display', color: NEON.cyan });
        p.text(`${this.count}/${MAX_STAGED} staged`, 36, 110, { size: 24, color: NEON.dim });
        p.button('load', 520, 34, 340, 100, '+ LOAD FILE', () => this.actions.pickFiles(), { color: NEON.pink });
      },
    });
    this.shelf.mesh.rotation.x = -0.5;
    this.group.add(this.shelf.mesh);
    scene.add(this.group);
    input.add(this.shelf);
  }

  /** Where slot `i` sits, in world space. */
  private slotPosition(i: number, out: Vector3) {
    const col = i % 4;
    const row = Math.floor(i / 4);
    out.set((col - 1.5) * 0.14, 0.17 + row * 0.21, -0.03 - row * 0.05);
    return this.group.localToWorld(out);
  }

  sync(docs: StagedDoc[], loaded: string, problems: (doc: StagedDoc) => string, slot: Vector3, slotRotation: Quaternion) {
    this.group.updateMatrixWorld(true);
    for (const [id, shard] of this.shards) {
      if (docs.some((d) => d.id === id)) continue;
      this.input.remove(shard);
      shard.dispose();
      this.shards.delete(id);
    }
    const trayRotation = new Quaternion().setFromRotationMatrix(this.group.matrixWorld);
    let i = 0;
    for (const doc of docs) {
      let shard = this.shards.get(doc.id);
      if (!shard) {
        shard = new Shard(doc, this.actions, this.scene);
        this.scene.add(shard.object);
        this.slotPosition(i, shard.object.position);
        shard.object.position.y -= 0.3;
        shard.object.quaternion.copy(trayRotation);
        this.shards.set(doc.id, shard);
        this.input.add(shard);
      }
      shard.setProblem(problems(doc));
      if (doc.id === loaded) {
        shard.target.copy(slot);
        shard.targetRotation.copy(slotRotation);
      } else {
        this.slotPosition(i++, shard.target);
        shard.targetRotation.copy(trayRotation);
      }
    }
    if (this.count !== docs.length) {
      this.count = docs.length;
      this.shelf.invalidate();
    }
  }

  /** The shard object for a document, for effects. */
  objectFor(id: string): Object3D | undefined {
    return this.shards.get(id)?.object;
  }

  update(time: number, dt: number) {
    this.shelf.update(time, dt);
    let n = 0;
    for (const shard of this.shards.values()) {
      const held = this.input.isHeld(shard.object);
      shard.update(time, dt, held);
      // A gentle bob, out of phase per shard.
      if (!held) shard.object.position.y += Math.sin(time * 1.6 + n++) * 0.0004;
    }
  }
}
