// The printer: a dark metal unit on a hex pedestal with an intake slot on top
// (the drop zone for documents), a big PRINT button, a progress ring, a
// holo screen above with the queue selector and status, and an output tray
// where the printed page slides out.
import {
  AdditiveBlending,
  BoxGeometry,
  CanvasTexture,
  Color,
  CylinderGeometry,
  DoubleSide,
  EdgesGeometry,
  Group,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
  PlaneGeometry,
  RingGeometry,
  ShaderMaterial,
  SRGBColorSpace,
  TorusGeometry,
  Vector3,
  type Intersection,
} from 'three';
import type { Pointer, Target, Zone } from './input.js';
import { Panel } from './panel.js';
import { NEON, TONE_COLORS, place } from './theme.js';

export interface PrinterView {
  printer: string;
  printers: number;
  busy: { label: string; progress: number | null } | null;
  loaded: string;
  problem: string;
  message: { text: string; tone: keyof typeof TONE_COLORS };
}

export class PrinterMachine {
  readonly group = new Group();
  readonly screen: Panel;
  readonly zone: Zone;
  readonly button: Target;
  /** Where a loaded document hologram sits, in world space. */
  readonly slot = new Vector3();
  private readonly intake: Mesh<BoxGeometry, MeshBasicMaterial>;
  private readonly buttonCap: Mesh<CylinderGeometry, MeshStandardMaterial>;
  private readonly ring: Mesh<RingGeometry, ShaderMaterial>;
  private readonly scanner: Mesh<PlaneGeometry, MeshBasicMaterial>;
  private readonly paper: Mesh<PlaneGeometry, MeshBasicMaterial>;
  private readonly edges: LineSegments<EdgesGeometry, LineBasicMaterial>;
  private view: PrinterView = { printer: '', printers: 0, busy: null, loaded: '', problem: '', message: { text: '', tone: 'info' } };
  private zoneLit = false;
  private pressed = 0;
  private paperT = -1;
  private alarm = 0;

  constructor(
    private readonly actions: { print(): void; stepPrinter(dir: 1 | -1): void },
  ) {
    place(this.group, 0, 1.0, 0);
    const metal = new MeshStandardMaterial({ color: '#1c1236', metalness: 0.75, roughness: 0.35, emissive: '#0a0418' });

    const pedestal = new Mesh(new CylinderGeometry(0.16, 0.24, 0.55, 6), metal);
    pedestal.position.y = 0.275;
    const base = new Mesh(new TorusGeometry(0.25, 0.008, 8, 6), glow(NEON.magenta));
    base.rotation.x = Math.PI / 2;
    base.rotation.z = Math.PI / 6;
    base.position.y = 0.02;

    const bodyGeometry = new BoxGeometry(0.6, 0.3, 0.44);
    const body = new Mesh(bodyGeometry, metal);
    body.position.y = 0.7;
    this.edges = new LineSegments(new EdgesGeometry(bodyGeometry), new LineBasicMaterial({ color: NEON.magenta }));
    this.edges.position.copy(body.position);

    this.intake = new Mesh(new BoxGeometry(0.42, 0.012, 0.05), glow(NEON.cyan));
    this.intake.position.set(0, 0.852, -0.08);
    this.scanner = new Mesh(
      new PlaneGeometry(0.44, 0.012),
      new MeshBasicMaterial({ color: NEON.cyan, transparent: true, opacity: 0, blending: AdditiveBlending, depthWrite: false, side: DoubleSide }),
    );
    this.scanner.position.set(0, 0.9, -0.08);

    const outSlot = new Mesh(new BoxGeometry(0.42, 0.018, 0.02), glow(NEON.pink));
    outSlot.position.set(0, 0.62, 0.222);
    const tray = new Mesh(new BoxGeometry(0.44, 0.008, 0.2), metal);
    tray.position.set(0, 0.6, 0.31);
    tray.rotation.x = 0.22;

    this.paper = new Mesh(
      new PlaneGeometry(0.21, 0.297),
      new MeshBasicMaterial({ color: '#9a96a8', transparent: true, opacity: 0, side: DoubleSide }),
    );
    this.paper.rotation.x = -Math.PI / 2 + 0.22;
    this.paper.visible = false;

    this.ring = new Mesh(
      new RingGeometry(0.035, 0.05, 48),
      new ShaderMaterial({
        transparent: true,
        depthWrite: false,
        uniforms: { progress: { value: 0 }, color: { value: new Color(NEON.cyan) }, time: { value: 0 }, spin: { value: 0 } },
        vertexShader: 'varying vec2 vPos; void main(){ vPos = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
        fragmentShader: /* glsl */ `
          varying vec2 vPos; uniform float progress; uniform vec3 color; uniform float time; uniform float spin;
          void main(){
            float a = fract(atan(vPos.x, vPos.y) / 6.2831853 + 0.5 - spin * time * 0.5);
            float on = spin > 0.5 ? step(a, 0.25) : step(a, progress);
            vec3 c = mix(color * 0.15, color * 1.6, on);
            gl_FragColor = vec4(c, 0.35 + on * 0.65);
            #include <colorspace_fragment>
          }`,
      }),
    );
    this.ring.position.set(-0.2, 0.72, 0.222);

    this.buttonCap = new Mesh(
      new CylinderGeometry(0.055, 0.06, 0.03, 32),
      new MeshStandardMaterial({ color: '#0c3', emissive: NEON.green, emissiveIntensity: 1, metalness: 0.2, roughness: 0.4 }),
    );
    this.buttonCap.position.set(0.19, 0.865, 0.1);
    const buttonRim = new Mesh(new TorusGeometry(0.065, 0.006, 8, 32), glow(NEON.green));
    buttonRim.rotation.x = Math.PI / 2;
    buttonRim.position.set(0.19, 0.852, 0.1);
    const buttonLabel = labelPlane('PRINT', NEON.green);
    buttonLabel.position.set(0.19, 0.853, 0.19);
    buttonLabel.rotation.x = -Math.PI / 2;

    this.screen = new Panel({ width: 1024, height: 360, worldWidth: 0.62, draw: (p, time) => this.drawScreen(p, time), color: NEON.magenta });
    this.screen.mesh.position.set(0, 1.14, -0.06);
    this.screen.mesh.rotation.x = -0.12;
    this.screen.animated = true;

    this.group.add(pedestal, base, body, this.edges, this.intake, this.scanner, outSlot, tray, this.paper, this.ring, this.buttonCap, buttonRim, buttonLabel, this.screen.mesh);

    this.group.updateMatrixWorld(true);
    this.slot.copy(this.intake.position).add(new Vector3(0, 0.1, 0));
    this.group.localToWorld(this.slot);

    const center = this.intake.getWorldPosition(new Vector3()).add(new Vector3(0, 0.06, 0));
    const machine = this;
    this.zone = {
      name: 'printer',
      object: this.group,
      center,
      radius: 0.32,
      accepts: (object: Object3D) => object.userData.kind === 'doc',
      highlight(on: boolean) {
        machine.zoneLit = on;
      },
    };

    this.button = {
      object: this.buttonCap,
      wants: () => true,
      hover: (p: Pointer) => {
        if (!this.ready) return;
        p.pulse(0.1, 10);
      },
      press: (p: Pointer, _hit: Intersection) => {
        this.pressed = 1;
        if (!this.ready) {
          p.cue('deny');
          this.screen.glitch(0.6);
        }
        this.actions.print();
      },
    };
  }

  get ready() {
    return !!this.view.loaded && !this.view.problem && !this.view.busy;
  }

  set(view: PrinterView) {
    this.view = view;
  }

  /** The printed page slides out of the tray, showing the document. */
  printed(thumb?: HTMLCanvasElement) {
    const material = this.paper.material;
    material.map?.dispose();
    if (thumb) {
      material.map = new CanvasTexture(thumb);
      material.map.colorSpace = SRGBColorSpace;
    } else material.map = null;
    material.needsUpdate = true;
    this.paperT = 0;
    this.paper.visible = true;
  }

  failed() {
    this.alarm = 1;
    this.screen.glitch(1);
  }

  private drawScreen(p: import('./panel.js').Painter, time: number) {
    const { width } = p;
    const v = this.view;
    const multi = v.printers > 1;
    p.text('QUEUE', 40, 48, { size: 22, color: NEON.dim, font: 'display' });
    if (multi) p.button('prev', 36, 80, 90, 90, '◀', () => this.actions.stepPrinter(-1), { color: NEON.magenta, size: 40 });
    p.text(v.printer ? v.printer.toUpperCase() : 'NO ACCESS', width / 2, 125, {
      size: 56,
      align: 'center',
      font: 'display',
      color: v.printer ? NEON.cyan : NEON.red,
      max: width - 300,
      glow: 18,
    });
    if (multi) p.button('next', width - 126, 80, 90, 90, '▶', () => this.actions.stepPrinter(1), { color: NEON.magenta, size: 40 });

    if (v.busy) {
      p.text(v.busy.label.toUpperCase(), 40, 220, { size: 26, color: NEON.yellow, font: 'display', max: width - 200 });
      if (v.busy.progress !== null) p.text(`${Math.floor(v.busy.progress * 100)}%`, width - 40, 220, { size: 26, align: 'right', color: NEON.yellow });
      p.bar(40, 250, width - 80, 30, v.busy.progress, NEON.yellow, time);
    } else if (v.problem) {
      p.paragraph(v.problem, 40, 220, width - 80, { size: 26, color: NEON.red, lines: 2 });
    } else if (v.loaded) {
      p.text('LOADED', 40, 220, { size: 22, color: NEON.dim, font: 'display' });
      p.text(v.loaded, 180, 220, { size: 28, color: NEON.text, max: width - 220 });
      const blink = Math.sin(time * 4) > 0;
      p.text('PRESS PRINT ▼', width / 2, 290, { size: 30, align: 'center', font: 'display', color: blink ? NEON.green : '#1c6' });
    } else {
      p.paragraph('Grab a document and drop it in the intake slot', 40, 220, width - 80, { size: 26, color: NEON.dim, lines: 2 });
    }
  }

  update(time: number, dt: number) {
    this.screen.update(time, dt);
    const ready = this.ready;
    const cap = this.buttonCap.material;
    const pulse = 0.6 + 0.4 * Math.sin(time * 5);
    cap.emissive.set(ready ? NEON.green : this.view.busy ? NEON.yellow : '#145');
    cap.emissiveIntensity = ready ? pulse * 1.4 : 0.6;
    this.pressed = Math.max(0, this.pressed - dt * 5);
    this.buttonCap.position.y = 0.865 - this.pressed * 0.012;

    this.intake.material.color.set(this.zoneLit ? '#ffffff' : this.view.loaded ? NEON.green : NEON.cyan);
    this.intake.scale.set(this.zoneLit ? 1.08 : 1, this.zoneLit ? 3 : 1, this.zoneLit ? 1.6 : 1);

    const ring = this.ring.material.uniforms;
    ring.time.value = time;
    const busy = this.view.busy;
    ring.progress.value = busy?.progress ?? (this.view.loaded ? 1 : 0);
    ring.spin.value = busy && busy.progress === null ? 1 : 0;
    (ring.color.value as Color).set(busy ? NEON.yellow : this.alarm > 0 ? NEON.red : this.view.loaded ? NEON.green : NEON.cyan);

    this.scanner.material.opacity = busy ? 0.9 : 0;
    if (busy) this.scanner.position.z = -0.08 + Math.sin(time * 6) * 0.15;

    this.alarm = Math.max(0, this.alarm - dt * 0.7);
    this.edges.material.color.set(this.alarm > 0 && Math.sin(time * 30) > 0 ? NEON.red : NEON.magenta);

    if (this.paperT >= 0) {
      this.paperT += dt;
      const slide = Math.min(1, this.paperT / 1.4);
      const ease = 1 - Math.pow(1 - slide, 3);
      this.paper.position.set(0, 0.612 + ease * 0.025, 0.2 + ease * 0.13);
      this.paper.material.opacity = this.paperT < 4 ? Math.min(1, this.paperT * 3) : Math.max(0, 1 - (this.paperT - 4));
      if (this.paperT > 5) {
        this.paperT = -1;
        this.paper.visible = false;
      }
    }
  }
}

function glow(color: string) {
  return new MeshBasicMaterial({ color, toneMapped: false });
}

function labelPlane(text: string, color: string) {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ctx.font = "700 40px 'Orbitron', monospace";
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = color;
  ctx.shadowColor = color;
  ctx.shadowBlur = 12;
  ctx.fillText(text, 128, 34);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return new Mesh(new PlaneGeometry(0.1, 0.025), new MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false }));
}
