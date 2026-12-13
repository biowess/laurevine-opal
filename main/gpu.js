// GPU policy, applied before the app is ready. Chromium's driver blocklist stays in force, so an unsupported driver falls back to
// software rendering instead of crashing. After the GPU process crashes or fails to launch, later launches stay on software
// until the `gpu-disabled` file in the user-data folder is deleted. OPAL_DISABLE_GPU=1 forces software for one launch.
// Frames follow Chromium's normal vsync pacing; OPAL_UNLOCK_FPS=1 (Linux) lifts the limit and can freeze the UI, see below.
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

const FATAL = new Set(['crashed', 'launch-failed', 'integrity-failure']);

export function applyGpuPolicy() {
  const marker = path.join(app.getPath('userData'), 'gpu-disabled');
  if (process.env.OPAL_DISABLE_GPU === '1' || fs.existsSync(marker)) {
    app.disableHardwareAcceleration();
  } else {
    app.commandLine.appendSwitch('enable-gpu-rasterization'); // does not override the blocklist (ignore-gpu-blocklist did)
    // Opt-in only. disable-frame-rate-limit swaps Chromium's frame pacing for back-to-back frames, so any main-thread animation (view transitions,
    // the sidebar and backstage animations) re-renders as fast as the CPU allows and starves input: Organizer, About and workspace switches freeze the window.
    // shortcut: a 60 fps cap on Linux has to be fixed in the display stack (native Wayland, a driver with vsync); upgrade to a vsync-paced switch if Chromium gets one.
    if (process.platform === 'linux' && process.env.OPAL_UNLOCK_FPS === '1') app.commandLine.appendSwitch('disable-frame-rate-limit');
    app.on('child-process-gone', (_e, d) => {
      if (d.type !== 'GPU' || !FATAL.has(d.reason)) return;
      try { fs.writeFileSync(marker, `${d.reason} ${new Date().toISOString()}\n`); } catch { /* read-only profile: Chromium still falls back on its own */ }
    });
  }
  if (process.platform === 'linux' && !process.env.ELECTRON_OZONE_PLATFORM_HINT) app.commandLine.appendSwitch('ozone-platform-hint', 'auto');
}
