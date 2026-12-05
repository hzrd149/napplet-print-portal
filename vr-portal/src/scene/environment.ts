// The synthwave void: a gradient sky with stars, a striped sun on the horizon,
// an endless neon grid with light pulses rippling out from the player (the
// floor itself never moves, to keep VR comfortable), wireframe mountains,
// light pillars and drifting data motes.
import {
  AdditiveBlending,
  BackSide,
  BufferAttribute,
  BufferGeometry,
  CircleGeometry,
  Color,
  Group,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  Points,
  RingGeometry,
  ShaderMaterial,
  SphereGeometry,
  TorusKnotGeometry,
  type Scene,
} from 'three';

const skyFragment = /* glsl */ `
varying vec3 vDir;
uniform float time;
float hash(vec3 p) { return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
void main() {
  vec3 d = normalize(vDir);
  float h = d.y;
  vec3 top = vec3(0.02, 0.0, 0.08);
  vec3 mid = vec3(0.22, 0.02, 0.32);
  vec3 horizon = vec3(0.75, 0.1, 0.38);
  vec3 col = mix(mid, top, smoothstep(0.05, 0.55, h));
  col = mix(horizon, col, smoothstep(-0.02, 0.18, h));
  col = mix(vec3(0.03, 0.0, 0.06), col, smoothstep(-0.12, 0.0, h));
  vec3 cell = floor(d * 260.0);
  float star = step(0.9965, hash(cell)) * smoothstep(0.08, 0.4, h);
  star *= 0.6 + 0.4 * sin(time * 2.0 + hash(cell + 1.0) * 30.0);
  col += vec3(star);
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}`;

const sunFragment = /* glsl */ `
varying vec2 vUv;
uniform float time;
void main() {
  vec2 p = vUv - 0.5;
  if (length(p) > 0.5) discard;
  float y = vUv.y;
  vec3 col = mix(vec3(1.0, 0.1, 0.55), vec3(1.0, 0.85, 0.15), smoothstep(0.1, 0.85, y));
  if (y < 0.55) {
    float band = fract(y * 14.0 + time * 0.12);
    float gap = mix(0.55, 0.05, y / 0.55);
    if (band < gap) discard;
  }
  gl_FragColor = vec4(col * 0.95, 1.0);
  #include <colorspace_fragment>
}`;

const gridFragment = /* glsl */ `
varying vec3 vWorld;
uniform float time;
uniform float pulse;
float line(float v, float w) {
  float d = abs(fract(v - 0.5) - 0.5) / fwidth(v);
  return 1.0 - min(d / w, 1.0);
}
void main() {
  vec2 p = vWorld.xz;
  float dist = length(p);
  float g = max(line(p.x, 1.2), line(p.y, 1.2));
  float fine = max(line(p.x * 4.0, 0.8), line(p.y * 4.0, 0.8)) * 0.18 * smoothstep(6.0, 1.0, dist);
  float ring = smoothstep(1.2, 0.0, abs(dist - mod(time * 6.0, 90.0))) * 0.9;
  float hit = smoothstep(1.5, 0.0, abs(dist - pulse * 40.0)) * step(0.001, pulse) * (1.0 - pulse);
  vec3 magenta = vec3(1.0, 0.16, 0.5);
  vec3 cyan = vec3(0.0, 0.9, 1.0);
  vec3 col = mix(cyan, magenta, smoothstep(4.0, 60.0, dist));
  float fade = 1.0 - smoothstep(30.0, 180.0, dist);
  vec3 base = vec3(0.025, 0.0, 0.05);
  vec3 c = base + col * (g + fine) * fade * (1.0 + ring * 1.5 + hit * 4.0);
  c = mix(c, vec3(0.28, 0.03, 0.2), smoothstep(80.0, 240.0, dist));
  gl_FragColor = vec4(c, 1.0);
  #include <colorspace_fragment>
}`;

export function buildEnvironment(scene: Scene) {
  const root = new Group();
  scene.add(root);
  const time = { value: 0 };
  const pulse = { value: 0 };

  const sky = new Mesh(
    new SphereGeometry(400, 32, 16),
    new ShaderMaterial({
      side: BackSide,
      depthWrite: false,
      fog: false,
      uniforms: { time },
      vertexShader: 'varying vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: skyFragment,
    }),
  );
  sky.renderOrder = -10;
  root.add(sky);

  const sun = new Mesh(
    new CircleGeometry(70, 64),
    new ShaderMaterial({
      uniforms: { time },
      fog: false,
      transparent: true,
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: sunFragment,
    }),
  );
  sun.position.set(0, 38, -330);
  sun.renderOrder = -9;
  root.add(sun);

  const grid = new Mesh(
    new PlaneGeometry(800, 800),
    new ShaderMaterial({
      uniforms: { time, pulse },
      vertexShader:
        'varying vec3 vWorld; void main(){ vec4 w = modelMatrix * vec4(position,1.0); vWorld = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
      fragmentShader: gridFragment,
    }),
  );
  grid.rotation.x = -Math.PI / 2;
  root.add(grid);

  // The platform the player stands on.
  const ring = new Mesh(
    new RingGeometry(0.62, 0.66, 64),
    new MeshBasicMaterial({ color: '#00f0ff', transparent: true, opacity: 0.85, blending: AdditiveBlending, depthWrite: false }),
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.005;
  root.add(ring);
  const disc = new Mesh(new CircleGeometry(0.62, 64), new MeshBasicMaterial({ color: '#12052a', transparent: true, opacity: 0.85 }));
  disc.rotation.x = -Math.PI / 2;
  disc.position.y = 0.003;
  root.add(disc);

  root.add(mountains(-1), mountains(1));
  root.add(pillars());

  const knot = new Mesh(
    new TorusKnotGeometry(9, 2.2, 120, 10, 2, 3),
    new MeshBasicMaterial({ color: '#9d4edd', wireframe: true, transparent: true, opacity: 0.35, fog: false }),
  );
  knot.position.set(-60, 45, -140);
  root.add(knot);

  const motes = dataMotes();
  root.add(motes);

  return {
    root,
    /** A light pulse ripples out across the grid (prints, shredding). */
    pulse() {
      pulse.value = 0.0001;
    },
    update(t: number, dt: number) {
      time.value = t;
      if (pulse.value > 0) pulse.value = pulse.value + dt * 0.8 >= 1 ? 0 : pulse.value + dt * 0.8;
      knot.rotation.y += dt * 0.05;
      knot.rotation.x += dt * 0.02;
      const pos = motes.geometry.getAttribute('position') as BufferAttribute;
      for (let i = 0; i < pos.count; i++) {
        let y = pos.getY(i) + dt * (0.05 + (i % 7) * 0.02);
        if (y > 12) y = 0.2;
        pos.setY(i, y);
      }
      pos.needsUpdate = true;
    },
  };
}

function mountains(side: -1 | 1) {
  const group = new Group();
  const geometry = new PlaneGeometry(220, 40, 44, 8);
  const pos = geometry.getAttribute('position') as BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const edge = (y + 20) / 40; // 0 at the far base, 1 nearest
    const fromCenter = Math.abs(x * side + 110) / 220; // 0 next to the sun, 1 far out
    const noise = Math.sin(x * 0.21 + side) * Math.cos(x * 0.083) + Math.sin(x * 0.5 + y) * 0.35;
    pos.setZ(i, Math.max(0, (1 - edge) * edge * 4 * (12 + 22 * fromCenter) * (0.6 + 0.4 * noise)));
  }
  geometry.computeVertexNormals();
  const wire = new Mesh(geometry, new MeshBasicMaterial({ color: '#ff2a6d', wireframe: true, transparent: true, opacity: 0.55 }));
  const fill = new Mesh(geometry, new MeshBasicMaterial({ color: '#0a0118' }));
  fill.position.z = -0.05;
  group.add(fill, wire);
  group.rotation.x = -Math.PI / 2;
  group.position.set(side * 125, 0.01, -210);
  return group;
}

function pillars() {
  const group = new Group();
  const colors = ['#00f0ff', '#ff2a6d', '#9d4edd'];
  for (let i = 0; i < 14; i++) {
    const angle = (i / 14) * Math.PI * 2 + 0.3;
    const r = 45 + (i % 3) * 25;
    const height = 20 + ((i * 37) % 30);
    const beam = new Mesh(
      new PlaneGeometry(0.6, height),
      new MeshBasicMaterial({
        color: new Color(colors[i % 3]),
        transparent: true,
        opacity: 0.35,
        blending: AdditiveBlending,
        depthWrite: false,
      }),
    );
    beam.position.set(Math.sin(angle) * r, height / 2, Math.cos(angle) * r);
    beam.lookAt(0, height / 2, 0);
    group.add(beam);
  }
  return group;
}

function dataMotes() {
  const count = 500;
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const cyan = new Color('#00f0ff');
  const pink = new Color('#ff6ec7');
  for (let i = 0; i < count; i++) {
    const r = 2 + Math.random() * 28;
    const a = Math.random() * Math.PI * 2;
    positions.set([Math.sin(a) * r, Math.random() * 12, Math.cos(a) * r], i * 3);
    const c = Math.random() < 0.5 ? cyan : pink;
    colors.set([c.r, c.g, c.b], i * 3);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setAttribute('color', new BufferAttribute(colors, 3));
  return new Points(
    geometry,
    new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
      vertexColors: true,
      vertexShader:
        'varying vec3 vColor; void main(){ vColor = color; vec4 mv = modelViewMatrix * vec4(position,1.0); gl_PointSize = clamp(60.0 / -mv.z, 1.0, 6.0); gl_Position = projectionMatrix * mv; }',
      fragmentShader:
        'varying vec3 vColor; void main(){ float d = length(gl_PointCoord - 0.5); if (d > 0.5) discard; gl_FragColor = vec4(vColor, 1.0 - d * 2.0); }',
    }),
  );
}
