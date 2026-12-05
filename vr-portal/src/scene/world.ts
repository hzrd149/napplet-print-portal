// Renderer, camera rig and frame loop. On a desktop or a phone the camera
// stands a little behind the player's spot so the whole station fits, and
// dragging looks around; in a headset the player stands on the platform with
// everything within reach. Bloom runs outside XR only: EffectComposer cannot
// render the stereo XR views, so in a headset the glow comes from emissive
// colors and additive sprites.
import {
  Clock,
  FogExp2,
  Group,
  HemisphereLight,
  PerspectiveCamera,
  PointLight,
  Scene,
  SRGBColorSpace,
  Vector2,
  WebGLRenderer,
} from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { buildEnvironment } from './environment.js';

// Landscape screens stand just behind the platform; portrait phones step back to fit the station's width.
const DESK_EYE = { x: 0, y: 1.45, z: 0.6 };
const PORTRAIT_EYE = { x: 0, y: 1.7, z: 1.55 };
const MAX_PITCH = 0.9;

export type FrameFn = (time: number, dt: number) => void;

export function createWorld(container: HTMLElement) {
  const renderer = new WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setSize(container.clientWidth, container.clientHeight);
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.xr.enabled = true;
  renderer.xr.setReferenceSpaceType('local-floor');
  renderer.xr.setFoveation(1);
  container.appendChild(renderer.domElement);

  const scene = new Scene();
  scene.fog = new FogExp2('#1a0530', 0.012);
  scene.add(new HemisphereLight('#7a5cff', '#1a0018', 1.6));
  const key = new PointLight('#ff2a6d', 6, 6, 1.5);
  key.position.set(-1.2, 2.2, -0.4);
  const fill = new PointLight('#00f0ff', 6, 6, 1.5);
  fill.position.set(1.4, 1.8, -0.2);
  scene.add(key, fill);

  const rig = new Group();
  scene.add(rig);
  const camera = new PerspectiveCamera(65, container.clientWidth / container.clientHeight, 0.02, 600);
  rig.add(camera);

  // Desktop and phone look: yaw and pitch around the eye.
  let yaw = 0;
  let pitch = -0.24;
  let eye = DESK_EYE;
  const deskPose = () => {
    camera.position.set(eye.x, eye.y, eye.z);
    camera.rotation.set(pitch, yaw, 0, 'YXZ');
  };
  deskPose();

  const environment = buildEnvironment(scene);

  const lowEnd = (navigator.hardwareConcurrency ?? 8) <= 4 || matchMedia('(pointer: coarse)').matches;
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const size = new Vector2(container.clientWidth, container.clientHeight);
  const bloom = new UnrealBloomPass(size.clone().multiplyScalar(lowEnd ? 0.5 : 1), 0.55, 0.45, 0.5);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  const resize = () => {
    const w = container.clientWidth;
    const h = container.clientHeight;
    camera.aspect = w / h;
    // Portrait phones need a wider view to keep the printer and its panels in frame.
    const portrait = w < h;
    camera.fov = portrait ? 75 : 65;
    camera.updateProjectionMatrix();
    const next = portrait ? PORTRAIT_EYE : DESK_EYE;
    if (next !== eye && !renderer.xr.isPresenting) {
      eye = next;
      pitch = portrait ? -0.3 : -0.24;
      deskPose();
    }
    renderer.setSize(w, h);
    composer.setSize(w, h);
  };
  window.addEventListener('resize', resize);
  resize();

  renderer.xr.addEventListener('sessionstart', () => {
    rig.rotation.set(0, 0, 0);
    camera.position.set(0, 0, 0);
    camera.rotation.set(0, 0, 0);
  });
  renderer.xr.addEventListener('sessionend', () => {
    rig.rotation.set(0, 0, 0);
    deskPose();
    resize();
  });

  const frames = new Set<FrameFn>();
  const clock = new Clock();
  let running = true;
  renderer.setAnimationLoop(() => {
    if (!running) return;
    const dt = Math.min(clock.getDelta(), 0.1);
    const t = clock.elapsedTime;
    environment.update(t, dt);
    for (const fn of frames) fn(t, dt);
    if (renderer.xr.isPresenting) renderer.render(scene, camera);
    else composer.render(dt);
  });

  return {
    renderer,
    scene,
    camera,
    rig,
    environment,
    onFrame(fn: FrameFn) {
      frames.add(fn);
      return () => frames.delete(fn);
    },
    look(dx: number, dy: number) {
      if (renderer.xr.isPresenting) return;
      const speed = 0.005 * (65 / camera.fov);
      yaw = Math.max(-1.6, Math.min(1.6, yaw - dx * speed));
      pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, pitch - dy * speed));
      camera.rotation.set(pitch, yaw, 0, 'YXZ');
    },
    turn(radians: number) {
      rig.rotation.y += radians;
    },
    pause(paused: boolean) {
      running = !paused;
    },
    async enterVR() {
      const xr = navigator.xr;
      if (!xr) throw Error('WebXR is not available in this browser');
      const session = await xr.requestSession('immersive-vr', {
        optionalFeatures: ['local-floor', 'bounded-floor', 'hand-tracking', 'layers'],
      });
      await renderer.xr.setSession(session);
      return session;
    },
    exitVR() {
      return renderer.xr.getSession()?.end();
    },
  };
}

export type World = ReturnType<typeof createWorld>;

export async function vrSupported() {
  try {
    return !!(await navigator.xr?.isSessionSupported('immersive-vr'));
  } catch {
    return false;
  }
}
