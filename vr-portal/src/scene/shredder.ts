// The shredder: a hazard-striped bin with spinning rollers and a hungry red
// mouth. Dropping a document shard in discards it; dropping a job card cancels
// the job (or archives it when it already finished). Shredding throws a burst
// of paper strips and sparks.
import {
  AdditiveBlending,
  BoxGeometry,
  CanvasTexture,
  Color,
  CylinderGeometry,
  DoubleSide,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
  PlaneGeometry,
  Quaternion,
  SRGBColorSpace,
  Vector3,
  type Scene,
} from 'three';
import type { Zone } from './input.js';
import { NEON, place } from './theme.js';

const PARTICLES = 60;

export class Shredder {
  readonly group = new Group();
  readonly zone: Zone;
  private readonly mouth: Mesh<BoxGeometry, MeshBasicMaterial>;
  private readonly rollers: Mesh[] = [];
  private lit = false;
  private spin = 0;
  private readonly strips: InstancedMesh;
  private readonly velocity: Vector3[] = [];
  private readonly positions: Vector3[] = [];
  private readonly ages: number[] = [];
  private readonly dummy = new Object3D();

  constructor(scene: Scene) {
    place(this.group, 68, 0.86, 0);
    const metal = new MeshStandardMaterial({ color: '#1c1236', metalness: 0.7, roughness: 0.4 });
    const body = new Mesh(new BoxGeometry(0.34, 0.72, 0.28), [metal, metal, metal, metal, new MeshStandardMaterial({ map: hazard(), emissive: '#331100', metalness: 0.3, roughness: 0.6 }), metal]);
    body.position.y = 0.36;
    this.mouth = new Mesh(new BoxGeometry(0.26, 0.02, 0.08), new MeshBasicMaterial({ color: NEON.red }));
    this.mouth.position.y = 0.725;
    for (const z of [-0.022, 0.022]) {
      const roller = new Mesh(new CylinderGeometry(0.02, 0.02, 0.24, 8), new MeshStandardMaterial({ color: '#888', emissive: '#300', metalness: 0.9, roughness: 0.3, flatShading: true }));
      roller.rotation.z = Math.PI / 2;
      roller.position.set(0, 0.715, z);
      this.rollers.push(roller);
    }
    const label = labelPlane();
    label.position.set(0, 0.6, 0.141);
    this.group.add(body, this.mouth, label, ...this.rollers);
    scene.add(this.group);

    this.strips = new InstancedMesh(
      new PlaneGeometry(0.008, 0.05),
      new MeshBasicMaterial({ color: '#ffffff', side: DoubleSide, transparent: true, blending: AdditiveBlending, depthWrite: false }),
      PARTICLES,
    );
    this.strips.count = 0;
    scene.add(this.strips);

    this.group.updateMatrixWorld(true);
    const center = this.mouth.getWorldPosition(new Vector3()).add(new Vector3(0, 0.08, 0));
    const self = this;
    this.zone = {
      name: 'shredder',
      object: this.group,
      center,
      radius: 0.3,
      accepts: (object: Object3D) => object.userData.kind === 'doc' || object.userData.kind === 'job',
      highlight(on: boolean) {
        self.lit = on;
      },
    };
  }

  /** Spit out a burst of strips in `color`. */
  shred(color: string) {
    this.spin = 2;
    const origin = this.zone.center;
    const c = new Color(color);
    const white = new Color('#ffffff');
    for (let i = 0; i < PARTICLES; i++) {
      this.positions[i] = origin.clone().add(new Vector3((Math.random() - 0.5) * 0.2, -0.02, (Math.random() - 0.5) * 0.05));
      this.velocity[i] = new Vector3((Math.random() - 0.5) * 0.9, 0.6 + Math.random() * 1.3, (Math.random() - 0.5) * 0.9);
      this.ages[i] = Math.random() * 0.2;
      this.strips.setColorAt(i, Math.random() < 0.5 ? c : white);
    }
    this.strips.count = PARTICLES;
    if (this.strips.instanceColor) this.strips.instanceColor.needsUpdate = true;
  }

  update(time: number, dt: number) {
    const hungry = this.lit ? 1 : 0.35 + 0.15 * Math.sin(time * 3);
    this.mouth.material.color.set(NEON.red).multiplyScalar(0.5 + hungry);
    this.mouth.scale.set(1, this.lit ? 2.5 : 1, this.lit ? 1.3 : 1);
    this.spin = Math.max(0, this.spin - dt);
    const speed = (this.lit ? 6 : 1) + this.spin * 20;
    this.rollers[0].rotation.x += dt * speed;
    this.rollers[1].rotation.x -= dt * speed;
    if (!this.strips.count) return;
    let alive = 0;
    const m = new Matrix4();
    const q = new Quaternion();
    for (let i = 0; i < PARTICLES; i++) {
      this.ages[i] += dt;
      if (this.ages[i] > 1.8) {
        this.dummy.scale.setScalar(0);
      } else {
        alive++;
        this.velocity[i].y -= 2.4 * dt;
        this.positions[i].addScaledVector(this.velocity[i], dt);
        this.dummy.position.copy(this.positions[i]);
        q.setFromAxisAngle(new Vector3(1, 0.3, 0.2).normalize(), this.ages[i] * 9 + i);
        this.dummy.quaternion.copy(q);
        this.dummy.scale.setScalar(Math.max(0, 1 - this.ages[i] / 1.8));
      }
      this.dummy.updateMatrix();
      m.copy(this.dummy.matrix);
      this.strips.setMatrixAt(i, m);
    }
    this.strips.instanceMatrix.needsUpdate = true;
    if (!alive) this.strips.count = 0;
  }
}

function hazard() {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#120a20';
  ctx.fillRect(0, 0, 256, 512);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 360, 256, 120);
  ctx.clip();
  for (let x = -512; x < 512; x += 48) {
    ctx.fillStyle = '#ffd319';
    ctx.beginPath();
    ctx.moveTo(x, 480);
    ctx.lineTo(x + 24, 480);
    ctx.lineTo(x + 144, 360);
    ctx.lineTo(x + 120, 360);
    ctx.fill();
  }
  ctx.restore();
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

function labelPlane() {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 160;
  const ctx = canvas.getContext('2d')!;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = "900 84px 'Orbitron', monospace";
  ctx.fillStyle = NEON.red;
  ctx.shadowColor = NEON.red;
  ctx.shadowBlur = 24;
  ctx.fillText('SHRED', 256, 70);
  ctx.font = "28px 'Share Tech Mono', monospace";
  ctx.shadowBlur = 0;
  ctx.fillStyle = '#ff8899';
  ctx.fillText('drop to cancel / discard', 256, 132);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return new Mesh(new PlaneGeometry(0.3, 0.094), new MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false }));
}
