// The print station: builds every object around the player and keeps them in
// step with the session, turning drops and presses into session actions and
// session cues into sound, light and glitches.
import { Quaternion } from 'three';
import type { Audio } from '../audio.js';
import { docProblem } from '../documents.js';
import type { Session } from '../session.js';
import { Conveyor } from './conveyor.js';
import { Input } from './input.js';
import type { Panel } from './panel.js';
import { hudPanel, jobPanel, optionsPanel, type HudActions } from './panels.js';
import { PrinterMachine } from './printer.js';
import { Shredder } from './shredder.js';
import { NEON, statusColor } from './theme.js';
import { DocTray } from './tray.js';
import type { World } from './world.js';

export interface StationOptions extends Omit<HudActions, 'toggleAudio' | 'audioOn'> {
  profile: { name: string };
  audio: Audio;
  pickFiles(): void;
}

export function buildStation(world: World, session: Session, options: StationOptions) {
  const { scene, renderer, camera, rig } = world;
  const audio = options.audio;
  const input = new Input(renderer, camera, rig, (cue) => audio.play(cue));
  input.onLook = (dx, dy) => world.look(dx, dy);
  input.onTurn = (radians) => world.turn(radians);

  const printer = new PrinterMachine({ print: () => void session.print(), stepPrinter: (dir) => session.stepPrinter(dir) });
  scene.add(printer.group);
  input.add(printer.screen);
  input.add(printer.button);
  input.addZone(printer.zone);
  const slotRotation = new Quaternion().setFromRotationMatrix(printer.group.matrixWorld);

  const shredder = new Shredder(scene);
  input.addZone(shredder.zone);

  const tray = new DocTray(scene, input, {
    pickFiles: options.pickFiles,
    drop(id, zone, moved) {
      if (zone === 'printer') {
        audio.play('load');
        session.load(id);
      } else if (zone === 'shredder') {
        shredder.shred(NEON.cyan);
        audio.play('shred');
        world.environment.pulse();
        session.shredDoc(id);
      } else if (!moved) {
        audio.play('load');
        session.load(session.loaded === id ? '' : id);
      } else if (session.loaded === id) session.load('');
      sync();
    },
  });

  const conveyor = new Conveyor(scene, input, {
    select: (id) => session.selectJob(id),
    drop(id, zone, moved) {
      if (zone === 'shredder') {
        const job = session.jobs.find((j) => j.id === id);
        shredder.shred(statusColor(job?.status ?? ''));
        audio.play('shred');
        world.environment.pulse();
        void session.shredJob(id);
      } else if (!moved) session.selectJob(id);
      sync();
    },
  });

  const panels: Panel[] = [
    optionsPanel(session),
    hudPanel(session, options.profile, {
      ...options,
      toggleAudio: () => audio.setMuted(!audio.muted),
      audioOn: () => !audio.muted,
    }),
    jobPanel(session),
  ];
  for (const panel of panels) {
    scene.add(panel.mesh);
    input.add(panel);
  }
  const [, hud] = panels;

  let wasBusy = false;
  let loadedThumb: HTMLCanvasElement | undefined;
  function sync() {
    const loaded = session.loadedDoc;
    if (loaded) loadedThumb = loaded.thumb;
    printer.set({
      printer: session.printer,
      printers: session.printers.length,
      busy: session.busy,
      loaded: loaded?.name ?? '',
      problem: session.problem,
      message: session.message,
    });
    if (session.busy && !wasBusy) audio.play('print');
    wasBusy = !!session.busy;
    tray.sync(
      session.docs,
      session.loaded,
      (doc) => docProblem(doc, session.list.formats[session.printer], session.list.maxBlobBytes),
      printer.slot,
      slotRotation,
    );
    conveyor.sync(session.visibleJobs, session.selectedJob);
    for (const panel of panels) panel.invalidate();
  }

  const offChange = session.onChange(sync);
  const offCue = session.onCue((cue) => {
    switch (cue.type) {
      case 'printed':
        printer.printed(loadedThumb);
        audio.play('success');
        world.environment.pulse();
        break;
      case 'failed':
        printer.failed();
        hud.glitch(1);
        audio.play('error');
        break;
      case 'cancelled':
        hud.glitch(0.5);
        break;
      case 'job-changed':
        audio.play(cue.job.status === 'completed' ? 'success' : ['failed', 'rejected'].includes(cue.job.status) ? 'error' : 'click');
        if (cue.job.status === 'completed') world.environment.pulse();
        break;
      case 'shredded-doc':
        break;
    }
  });
  sync();

  const offFrame = world.onFrame((time, dt) => {
    input.update(performance.now(), dt);
    printer.update(time, dt);
    tray.update(time, dt);
    conveyor.update(time, dt);
    shredder.update(time, dt);
    for (const panel of panels) panel.update(time, dt);
  });

  return {
    sync,
    dispose() {
      offChange();
      offCue();
      offFrame();
    },
  };
}
