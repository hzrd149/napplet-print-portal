// One pointer model for every device: a mouse, each touch, and each XR input
// source (Quest and SteamVR controllers, or tracked hands, whose pinch arrives
// as `select`). A pointer is a ray. Pressing on a panel button clicks it,
// pressing on a grabbable picks it up, and releasing a held object over a
// drop zone (the printer intake, the shredder) hands it to that zone.
import {
  AdditiveBlending,
  BufferGeometry,
  Float32BufferAttribute,
  Group,
  Line,
  LineBasicMaterial,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  Object3D,
  PerspectiveCamera,
  Raycaster,
  RingGeometry,
  Vector2,
  Vector3,
  type Intersection,
  type WebGLRenderer,
} from 'three';
import { XRControllerModelFactory } from 'three/examples/jsm/webxr/XRControllerModelFactory.js';
import { XRHandModelFactory } from 'three/examples/jsm/webxr/XRHandModelFactory.js';

export type CueName = 'hover' | 'click' | 'grab' | 'drop' | 'deny';

export interface Grabbed {
  object: Object3D;
  /** Release: over `zone` (or null), and whether the object travelled at all (false = a click). */
  drop(zone: Zone | null, moved: boolean): void;
}

export interface Target {
  object: Object3D;
  hover?(pointer: Pointer, hit: Intersection): void;
  leave?(pointer: Pointer): void;
  /** Whether pressing here does something; the mouse looks around otherwise. */
  wants?(hit: Intersection): boolean;
  press?(pointer: Pointer, hit: Intersection): void;
  grab?(pointer: Pointer, hit: Intersection): Grabbed | null;
}

export interface Zone {
  name: string;
  /** Pointing at this object while releasing drops into the zone. */
  object: Object3D;
  center: Vector3;
  radius: number;
  accepts(object: Object3D): boolean;
  highlight(on: boolean): void;
}

interface Held {
  grabbed: Grabbed;
  distance: number;
  start: Vector3;
  screen?: Vector2;
  moved: boolean;
  zone: Zone | null;
}

const MOVE_METRES = 0.04;
const MOVE_PIXELS = 8;

export class Pointer {
  readonly ray = new Raycaster();
  hovered: { target: Target; hit: Intersection } | null = null;
  held: Held | null = null;
  source?: XRInputSource;
  /** Screen position for the mouse and touches (normalized device coordinates). */
  readonly ndc = new Vector2();
  readonly screen = new Vector2();
  line?: Line;
  cursor?: Mesh;
  private lastTurn = 0;

  constructor(
    readonly id: number,
    readonly kind: 'mouse' | 'touch' | 'xr',
    private readonly onCue: (name: CueName) => void,
    readonly space?: Object3D,
  ) {
    this.ray.far = 30;
    // three.js hits lines within a metre by default, which lets neon outlines steal every click.
    this.ray.params.Line = { threshold: 0.004 };
    this.ray.params.Points = { threshold: 0.01 };
  }

  /** A haptic tick on XR controllers; nothing elsewhere. */
  pulse(intensity: number, ms: number) {
    const actuator = (this.source?.gamepad as (Gamepad & { hapticActuators?: { pulse?(i: number, d: number): void }[] }) | undefined)
      ?.hapticActuators?.[0];
    try {
      actuator?.pulse?.(intensity, ms);
    } catch {
      // Some runtimes expose the actuator but refuse pulses.
    }
  }

  cue(name: CueName) {
    this.onCue(name);
  }

  /** Thumbstick: snap turn (x) and push or pull a held object (y). */
  axes() {
    const axes = this.source?.gamepad?.axes;
    if (!axes || axes.length < 4) return { x: 0, y: 0 };
    return { x: axes[2], y: axes[3] };
  }

  canTurn(now: number) {
    if (now - this.lastTurn < 350) return false;
    this.lastTurn = now;
    return true;
  }
}

export class Input {
  readonly pointers = new Map<number, Pointer>();
  private targets = new Map<Object3D, Target>();
  private zones: Zone[] = [];
  private mouse: Pointer;
  private looking: { id: number; x: number; y: number } | null = null;
  private readonly tmp = new Vector3();
  private readonly tmpMatrix = new Matrix4();
  /** Drag-to-look for the mouse and touch. */
  onLook?: (dx: number, dy: number) => void;
  /** Snap turn from a thumbstick, in radians. */
  onTurn?: (radians: number) => void;

  constructor(
    private readonly renderer: WebGLRenderer,
    private readonly camera: PerspectiveCamera,
    private readonly rig: Group,
    private readonly onCue: (name: CueName) => void,
  ) {
    this.mouse = new Pointer(-1, 'mouse', onCue);
    this.bindScreen(renderer.domElement);
    this.bindXR();
  }

  add(target: Target) {
    this.targets.set(target.object, target);
  }

  remove(target: Target) {
    this.targets.delete(target.object);
    for (const p of this.pointers.values()) if (p.hovered?.target === target) p.hovered = null;
    if (this.mouse.hovered?.target === target) this.mouse.hovered = null;
  }

  addZone(zone: Zone) {
    this.zones.push(zone);
  }

  /** The held object of any pointer, so its owner can skip animating it. */
  isHeld(object: Object3D) {
    for (const p of [this.mouse, ...this.pointers.values()]) if (p.held?.grabbed.object === object) return true;
    return false;
  }

  private bindScreen(canvas: HTMLCanvasElement) {
    canvas.style.touchAction = 'none';
    const pointerFor = (e: PointerEvent) => {
      if (e.pointerType === 'mouse') return this.mouse;
      let p = this.pointers.get(e.pointerId);
      if (!p) {
        p = new Pointer(e.pointerId, 'touch', this.onCue);
        this.pointers.set(e.pointerId, p);
      }
      return p;
    };
    const setScreen = (p: Pointer, e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      p.screen.set(e.clientX, e.clientY);
      p.ndc.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      p.ray.setFromCamera(p.ndc, this.camera);
    };
    canvas.addEventListener('pointerdown', (e) => {
      if (this.renderer.xr.isPresenting) return;
      canvas.setPointerCapture(e.pointerId);
      const p = pointerFor(e);
      setScreen(p, e);
      const hit = this.cast(p);
      if (!this.begin(p, hit, true)) this.looking = { id: e.pointerId, x: e.clientX, y: e.clientY };
    });
    canvas.addEventListener('pointermove', (e) => {
      if (this.renderer.xr.isPresenting) return;
      const p = pointerFor(e);
      setScreen(p, e);
      if (this.looking?.id === e.pointerId) {
        this.onLook?.(e.clientX - this.looking.x, e.clientY - this.looking.y);
        this.looking.x = e.clientX;
        this.looking.y = e.clientY;
      }
    });
    const up = (e: PointerEvent) => {
      const p = pointerFor(e);
      setScreen(p, e);
      if (this.looking?.id === e.pointerId) this.looking = null;
      this.end(p);
      if (p.kind === 'touch') {
        this.setHover(p, null);
        this.pointers.delete(e.pointerId);
      }
    };
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);
    canvas.addEventListener('pointerleave', () => this.setHover(this.mouse, null));
    canvas.addEventListener(
      'wheel',
      (e) => {
        if (this.mouse.held) {
          this.mouse.held.distance = Math.min(3, Math.max(0.25, this.mouse.held.distance - e.deltaY * 0.001));
          e.preventDefault();
        }
      },
      { passive: false },
    );
  }

  private bindXR() {
    const controllerModels = new XRControllerModelFactory();
    const handModels = new XRHandModelFactory();
    for (let i = 0; i < 2; i++) {
      const controller = this.renderer.xr.getController(i);
      const grip = this.renderer.xr.getControllerGrip(i);
      grip.add(controllerModels.createControllerModel(grip));
      const hand = this.renderer.xr.getHand(i);
      hand.add(handModels.createHandModel(hand, 'spheres'));
      this.rig.add(controller, grip, hand);
      let pointer: Pointer | null = null;
      controller.addEventListener('connected', (event) => {
        const source = (event as unknown as { data: XRInputSource }).data;
        if (source.targetRayMode !== 'tracked-pointer') return;
        pointer = new Pointer(1000 + i, 'xr', this.onCue, controller);
        pointer.source = source;
        pointer.line = laser(source.hand ? '#ff6ec7' : '#00f0ff');
        pointer.cursor = cursorRing();
        controller.add(pointer.line);
        this.rig.parent?.add(pointer.cursor);
        this.pointers.set(pointer.id, pointer);
      });
      controller.addEventListener('disconnected', () => {
        if (!pointer) return;
        this.end(pointer);
        this.setHover(pointer, null);
        pointer.line?.removeFromParent();
        pointer.cursor?.removeFromParent();
        this.pointers.delete(pointer.id);
        pointer = null;
      });
      const start = (grabOnly: boolean) => () => {
        if (!pointer || pointer.held) return;
        this.aim(pointer);
        this.begin(pointer, this.cast(pointer), !grabOnly);
      };
      controller.addEventListener('selectstart', start(false));
      controller.addEventListener('squeezestart', start(true));
      controller.addEventListener('selectend', () => pointer && this.end(pointer));
      controller.addEventListener('squeezeend', () => pointer && this.end(pointer));
    }
  }

  private aim(p: Pointer) {
    if (!p.space) return;
    this.tmpMatrix.identity().extractRotation(p.space.matrixWorld);
    p.ray.ray.origin.setFromMatrixPosition(p.space.matrixWorld);
    p.ray.ray.direction.set(0, 0, -1).applyMatrix4(this.tmpMatrix).normalize();
  }

  private cast(p: Pointer): { target: Target; hit: Intersection } | null {
    const held = p.held?.grabbed.object;
    const hits = p.ray.intersectObjects([...this.targets.keys()], true);
    for (const hit of hits) {
      if (held && isWithin(hit.object, held)) continue;
      if (!hit.object.visible) continue;
      let o: Object3D | null = hit.object;
      while (o && !this.targets.has(o)) o = o.parent;
      if (o) return { target: this.targets.get(o)!, hit };
    }
    return null;
  }

  /** Press: grab, or click. False when nothing wanted it. */
  private begin(p: Pointer, found: { target: Target; hit: Intersection } | null, click: boolean) {
    if (!found) return false;
    const { target, hit } = found;
    const grabbed = target.grab?.(p, hit);
    if (grabbed) {
      p.held = {
        grabbed,
        distance: hit.distance,
        start: grabbed.object.getWorldPosition(new Vector3()),
        screen: p.kind === 'xr' ? undefined : p.screen.clone(),
        moved: false,
        zone: null,
      };
      p.pulse(0.6, 40);
      p.cue('grab');
      return true;
    }
    if (click && (target.wants?.(hit) ?? !!target.press)) {
      target.press?.(p, hit);
      return true;
    }
    return false;
  }

  private end(p: Pointer) {
    const held = p.held;
    if (!held) return;
    p.held = null;
    held.zone?.highlight(false);
    p.pulse(0.4, 30);
    p.cue('drop');
    held.grabbed.drop(held.moved ? held.zone : null, held.moved);
  }

  private setHover(p: Pointer, found: { target: Target; hit: Intersection } | null) {
    if (p.hovered && p.hovered.target !== found?.target) p.hovered.target.leave?.(p);
    p.hovered = found;
    if (found) found.target.hover?.(p, found.hit);
  }

  update(now: number, dt: number) {
    const presenting = this.renderer.xr.isPresenting;
    const all = presenting ? [...this.pointers.values()].filter((p) => p.kind === 'xr') : [this.mouse, ...[...this.pointers.values()].filter((p) => p.kind !== 'xr')];
    for (const p of all) {
      if (p.kind === 'xr') this.aim(p);
      else if (p !== this.mouse || !this.looking) p.ray.setFromCamera(p.ndc, this.camera);
      const found = this.cast(p);
      if (!p.held && (p.kind !== 'touch' || this.looking?.id !== p.id)) this.setHover(p, found);
      this.follow(p, dt, now);
      if (p.line && p.cursor) {
        const length = p.held ? p.held.distance : (found?.hit.distance ?? 1.2);
        p.line.scale.z = length;
        p.cursor.visible = !!found && !p.held;
        if (found) {
          p.cursor.position.copy(found.hit.point);
          if (found.hit.face) {
            const normal = found.hit.face.normal.clone().transformDirection(found.hit.object.matrixWorld);
            p.cursor.lookAt(this.tmp.copy(found.hit.point).add(normal));
          }
        }
      }
    }
  }

  private follow(p: Pointer, dt: number, now: number) {
    const stick = p.axes();
    if (!p.held) {
      if (Math.abs(stick.x) > 0.7 && p.canTurn(now)) this.onTurn?.(stick.x > 0 ? -Math.PI / 6 : Math.PI / 6);
      return;
    }
    const held = p.held;
    if (Math.abs(stick.y) > 0.2) held.distance = Math.min(3, Math.max(0.2, held.distance - stick.y * dt * 1.5));
    const object = held.grabbed.object;
    const target = p.ray.ray.at(held.distance, this.tmp);
    const parent = object.parent;
    if (parent) parent.worldToLocal(target);
    object.position.lerp(target, Math.min(1, dt * 20));
    // Face the viewer while carried.
    const eye = this.camera.getWorldPosition(new Vector3());
    object.lookAt(eye);
    if (!held.moved) {
      const world = object.getWorldPosition(new Vector3());
      held.moved = held.screen ? held.screen.distanceTo(p.screen) > MOVE_PIXELS : world.distanceTo(held.start) > MOVE_METRES;
    }
    const zone = this.zoneFor(p, object);
    if (zone !== held.zone) {
      held.zone?.highlight(false);
      zone?.highlight(true);
      if (zone) p.pulse(0.3, 20);
      held.zone = zone;
    }
  }

  private zoneFor(p: Pointer, object: Object3D) {
    const position = object.getWorldPosition(new Vector3());
    for (const zone of this.zones) {
      if (!zone.accepts(object)) continue;
      if (position.distanceTo(zone.center) < zone.radius) return zone;
      // Aiming at the zone counts, whether or not the ray touches a mesh.
      if (p.ray.ray.distanceToPoint(zone.center) < zone.radius * 0.6) return zone;
      if (p.ray.intersectObject(zone.object, true).length) return zone;
    }
    return null;
  }
}

function isWithin(object: Object3D, ancestor: Object3D) {
  for (let o: Object3D | null = object; o; o = o.parent) if (o === ancestor) return true;
  return false;
}

function laser(color: string) {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute([0, 0, 0, 0, 0, -1], 3));
  geometry.setAttribute('color', new Float32BufferAttribute([1, 1, 1, 0.2, 0.2, 0.2], 3));
  const line = new Line(
    geometry,
    new LineBasicMaterial({ color, vertexColors: true, blending: AdditiveBlending, transparent: true, depthWrite: false }),
  );
  line.renderOrder = 10;
  return line;
}

function cursorRing() {
  const ring = new Mesh(
    new RingGeometry(0.008, 0.014, 24),
    new MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.9, depthTest: false }),
  );
  ring.renderOrder = 20;
  return ring;
}
