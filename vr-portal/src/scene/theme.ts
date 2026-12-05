import { Object3D } from 'three';

export const NEON = {
  cyan: '#00f0ff',
  magenta: '#ff2a6d',
  pink: '#ff6ec7',
  violet: '#9d4edd',
  yellow: '#ffd319',
  green: '#39ff88',
  orange: '#ff8c3a',
  red: '#ff3355',
  ink: '#05010f',
  panel: 'rgba(10, 4, 30, 0.82)',
  text: '#e9e6ff',
  dim: '#8a80b8',
};

export const FONT_DISPLAY = "'Orbitron', 'Share Tech Mono', monospace";
export const FONT_MONO = "'Share Tech Mono', ui-monospace, monospace";

export const TONE_COLORS = { info: NEON.cyan, ok: NEON.green, warn: NEON.yellow, error: NEON.red } as const;

export const STATUS_COLORS: Record<string, string> = {
  completed: NEON.green,
  processing: NEON.cyan,
  pending: NEON.violet,
  'pending-held': NEON.yellow,
  held: NEON.yellow,
  stopped: NEON.orange,
  'processing-stopped': NEON.orange,
  cancelled: NEON.dim,
  failed: NEON.red,
  rejected: NEON.red,
  unknown: NEON.yellow,
  accepted: NEON.pink,
};

export const statusColor = (status: string) => STATUS_COLORS[status] ?? NEON.pink;

/** Place `object` on a circle around the player: `angle` degrees right of straight ahead, `r` metres out, facing the player. */
export function place(object: Object3D, angle: number, r: number, y: number) {
  const a = (angle * Math.PI) / 180;
  object.position.set(Math.sin(a) * r, y, -Math.cos(a) * r);
  object.rotation.set(0, -a, 0);
  return object;
}
