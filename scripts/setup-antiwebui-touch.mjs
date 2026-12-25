#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { stdin, stdout } from 'node:process';
import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';

const ANTIWEBUI_GIT_URL = 'https://github.com/bea4dev/AntiWebUI.git';

const VENDOR_CARGO_TOML = `[package]
name = "anti-webui-wayland"
version = "0.1.0"
edition = "2024"
authors = ["bea4dev"]
license = "MIT OR Apache-2.0"

# Linux only: elsewhere the crate is empty, so that the workspace builds on every OS.
[target.'cfg(target_os = "linux")'.dependencies]
anti-webui-core = { git = "https://github.com/bea4dev/AntiWebUI.git", branch = "main", default-features = false }
wayland-client = "0.31.15"
wayland-backend = { version = "0.3.17", features = ["client_system"] }
wayland-protocols = { version = "0.32.13", features = ["client", "staging", "unstable"] }
wayland-protocols-wlr = { version = "0.3.12", features = ["client"] }
xkbcommon = { version = "0.9", features = ["wayland"] }
raw-window-handle = "0.6.2"
rustix = { version = "1.1", features = ["fs", "event", "pipe", "time"] }

[target.'cfg(target_os = "linux")'.dev-dependencies]
wayland-server = "0.31"
wayland-protocols = { version = "0.32.13", features = ["client", "staging", "unstable", "server"] }
wayland-protocols-wlr = { version = "0.3.12", features = ["client", "server"] }
`;

const WL_TOUCH_DISPATCH_IMPL = `
impl Dispatch<wl_touch::WlTouch, ()> for State {
    fn event(
        state: &mut Self,
        _: &wl_touch::WlTouch,
        event: wl_touch::Event,
        _: &(),
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        let modifiers = state.kb.modifiers;
        match event {
            wl_touch::Event::Down {
                serial,
                time,
                surface,
                id,
                x,
                y,
            } => {
                if !state.owns(&surface) || state.active_touch_id.is_some() {
                    return;
                }
                state.active_touch_id = Some(id);
                state.touch_here = true;
                state.touch_pos = (x, y);
                state.touch_down_pos = (x, y);
                state.touch_scrolling = false;
                state.pointer_surface = surface_id(&surface);
                state.pointer_pos = (x, y);
                state.input_serial = serial;
                state.press_serial = serial;
                state.drag.button_serial = serial;
                let position = state.physical(x, y);
                state.events.push(WindowEvent::PointerMoved {
                    position,
                    modifiers,
                });
                state.events.push(WindowEvent::PointerButton {
                    position,
                    button: PointerButton::Primary,
                    pressed: true,
                    modifiers,
                    time,
                });
            }
            wl_touch::Event::Motion { time, id, x, y } => {
                if state.active_touch_id != Some(id) || !state.touch_here {
                    return;
                }
                let prev = state.touch_pos;
                state.touch_pos = (x, y);
                state.pointer_pos = (x, y);
                let position = state.physical(x, y);

                if !state.touch_scrolling {
                    let total_dx = (x - state.touch_down_pos.0).abs();
                    let total_dy = (y - state.touch_down_pos.1).abs();
                    if total_dy > 10.0 && total_dy > total_dx * 1.2 {
                        state.touch_scrolling = true;
                        state.events.push(WindowEvent::PointerButton {
                            position,
                            button: PointerButton::Primary,
                            pressed: false,
                            modifiers,
                            time,
                        });
                        state.events.push(WindowEvent::PointerLeft);
                        let dy = ((y - prev.1) * state.scale.as_f64()) as f32;
                        state.events.push(WindowEvent::Scroll {
                            position,
                            delta_x: 0.0,
                            delta_y: dy,
                            modifiers,
                            source: ScrollSource::Touchpad,
                            phase: ScrollPhase::Began,
                            time,
                        });
                        return;
                    }
                    state.events.push(WindowEvent::PointerMoved {
                        position,
                        modifiers,
                    });
                } else {
                    let dy = ((y - prev.1) * state.scale.as_f64()) as f32;
                    state.events.push(WindowEvent::Scroll {
                        position,
                        delta_x: 0.0,
                        delta_y: dy,
                        modifiers,
                        source: ScrollSource::Touchpad,
                        phase: ScrollPhase::Moved,
                        time,
                    });
                }
            }
            wl_touch::Event::Up { serial, time, id } => {
                if state.active_touch_id != Some(id) {
                    return;
                }
                state.active_touch_id = None;
                let was_here = std::mem::take(&mut state.touch_here);
                let was_scrolling = std::mem::take(&mut state.touch_scrolling);
                state.input_serial = serial;
                if was_here {
                    let (x, y) = state.touch_pos;
                    let position = state.physical(x, y);
                    if was_scrolling {
                        state.events.push(WindowEvent::Scroll {
                            position,
                            delta_x: 0.0,
                            delta_y: 0.0,
                            modifiers,
                            source: ScrollSource::Touchpad,
                            phase: ScrollPhase::Lifted { fling: true },
                            time,
                        });
                    } else {
                        state.events.push(WindowEvent::PointerButton {
                            position,
                            button: PointerButton::Primary,
                            pressed: false,
                            modifiers,
                            time,
                        });
                        state.events.push(WindowEvent::PointerLeft);
                    }
                }
            }
            wl_touch::Event::Cancel => {
                state.active_touch_id = None;
                let was_scrolling = std::mem::take(&mut state.touch_scrolling);
                if std::mem::take(&mut state.touch_here) {
                    let (x, y) = state.touch_pos;
                    let position = state.physical(x, y);
                    if was_scrolling {
                        state.events.push(WindowEvent::Scroll {
                            position,
                            delta_x: 0.0,
                            delta_y: 0.0,
                            modifiers,
                            source: ScrollSource::Touchpad,
                            phase: ScrollPhase::Lifted { fling: false },
                            time: 0,
                        });
                    } else {
                        state.events.push(WindowEvent::PointerButton {
                            position,
                            button: PointerButton::Primary,
                            pressed: false,
                            modifiers,
                            time: 0,
                        });
                        state.events.push(WindowEvent::PointerLeft);
                    }
                }
            }
            _ => {}
        }
    }
}
`;

export function findDefaultBarDir() {
  return process.env.SHOJI_BAR_DIR || join(homedir(), '.config', 'shoji-bar-4');
}

export function findAntiWebUiWaylandCheckout() {
  const cargoHome = process.env.CARGO_HOME || join(homedir(), '.cargo');
  const checkoutsDir = join(cargoHome, 'git', 'checkouts');
  if (!existsSync(checkoutsDir)) {
    return null;
  }

  for (const repoDir of readdirSync(checkoutsDir)) {
    if (!repoDir.toLowerCase().startsWith('antiwebui')) continue;
    const repoPath = join(checkoutsDir, repoDir);
    for (const revDir of readdirSync(repoPath)) {
      const candidate = join(repoPath, revDir, 'src', 'anti-webui-wayland');
      if (existsSync(join(candidate, 'src', 'state.rs'))) {
        return candidate;
      }
    }
  }
  return null;
}

export function isAntiWebUiTouchPatched(barDir) {
  const cargoTomlPath = join(barDir, 'Cargo.toml');
  const stateRsPath = join(barDir, 'vendor', 'anti-webui-wayland', 'src', 'state.rs');
  if (!existsSync(cargoTomlPath) || !existsSync(stateRsPath)) {
    return false;
  }
  const cargoToml = readFileSync(cargoTomlPath, 'utf8');
  const stateRs = readFileSync(stateRsPath, 'utf8');
  return (
    cargoToml.includes('anti-webui-wayland = { path = "vendor/anti-webui-wayland" }') &&
    stateRs.includes('impl Dispatch<wl_touch::WlTouch, ()> for State')
  );
}

export function patchStateRsContent(source) {
  if (source.includes('impl Dispatch<wl_touch::WlTouch, ()> for State')) {
    return source;
  }

  let updated = source;

  const importTarget =
    '    wl_data_source, wl_keyboard, wl_pointer, wl_registry, wl_seat, wl_shm, wl_subcompositor,\n    wl_surface,';
  if (!updated.includes(importTarget)) {
    throw new Error('Could not find wayland_client protocol import block in state.rs.');
  }
  updated = updated.replace(importTarget, `${importTarget} wl_touch,`);

  const fieldTarget = '    pub pointer: Option<wl_pointer::WlPointer>,';
  if (!updated.includes(fieldTarget)) {
    throw new Error('Could not find `pub pointer` field in State struct.');
  }
  updated = updated.replace(
    fieldTarget,
    `${fieldTarget}
    pub touch: Option<wl_touch::WlTouch>,
    pub active_touch_id: Option<i32>,
    pub touch_here: bool,
    pub touch_pos: (f64, f64),
    pub touch_down_pos: (f64, f64),
    pub touch_scrolling: bool,`,
  );

  const initTarget = '            pointer: None,';
  if (!updated.includes(initTarget)) {
    throw new Error('Could not find `pointer: None,` initializer in State::new.');
  }
  updated = updated.replace(
    initTarget,
    `${initTarget}
            touch: None,
            active_touch_id: None,
            touch_here: false,
            touch_pos: (0.0, 0.0),
            touch_down_pos: (0.0, 0.0),
            touch_scrolling: false,`,
  );

  const seatTarget = `        if caps.contains(wl_seat::Capability::Keyboard) && state.keyboard.is_none() {
            state.keyboard = Some(seat.get_keyboard(qh, ()));
            if let Some(mgr) = &state.text_input_manager {
                state.text_input = Some(mgr.get_text_input(seat, qh, ()));
            }
        }`;
  if (!updated.includes(seatTarget)) {
    throw new Error('Could not find Keyboard capability block in WlSeat dispatch.');
  }
  updated = updated.replace(
    seatTarget,
    `${seatTarget}
        if caps.contains(wl_seat::Capability::Touch) && state.touch.is_none() {
            state.touch = Some(seat.get_touch(qh, ()));
        }`,
  );

  const pointerEndTarget = `                        source,
                        phase,
                        time: f.time,
                    });
                }
            }
            _ => {}
        }
    }
}

pub(crate) fn surface_id(surface: &wl_surface::WlSurface) -> SurfaceId {`;
  if (!updated.includes(pointerEndTarget)) {
    throw new Error('Could not find end of WlPointer dispatch in state.rs.');
  }
  updated = updated.replace(
    pointerEndTarget,
    `                        source,
                        phase,
                        time: f.time,
                    });
                }
            }
            _ => {}
        }
    }
}
${WL_TOUCH_DISPATCH_IMPL}
pub(crate) fn surface_id(surface: &wl_surface::WlSurface) -> SurfaceId {`,
  );

  return updated;
}

export function applyAntiWebUiTouchPatch(barDir, { build = true } = {}) {
  const resolvedBarDir = resolve(barDir);
  const cargoTomlPath = join(resolvedBarDir, 'Cargo.toml');
  if (!existsSync(cargoTomlPath)) {
    throw new Error(`Cargo.toml not found in ${resolvedBarDir}`);
  }

  const vendorDir = join(resolvedBarDir, 'vendor', 'anti-webui-wayland');
  if (!existsSync(join(vendorDir, 'src', 'state.rs'))) {
    const checkout = findAntiWebUiWaylandCheckout();
    if (!checkout) {
      throw new Error(
        'AntiWebUI cargo checkout not found in ~/.cargo/git/checkouts. Run `cargo fetch` in shoji-bar-4 first.',
      );
    }
    mkdirSync(join(resolvedBarDir, 'vendor'), { recursive: true });
    cpSync(checkout, vendorDir, { recursive: true });
  }

  writeFileSync(join(vendorDir, 'Cargo.toml'), VENDOR_CARGO_TOML, 'utf8');

  const stateRsPath = join(vendorDir, 'src', 'state.rs');
  const currentState = readFileSync(stateRsPath, 'utf8');
  const patchedState = patchStateRsContent(currentState);
  if (patchedState !== currentState) {
    writeFileSync(stateRsPath, patchedState, 'utf8');
  }

  const cargoToml = readFileSync(cargoTomlPath, 'utf8');
  if (!cargoToml.includes('anti-webui-wayland = { path = "vendor/anti-webui-wayland" }')) {
    const patchHeader = `[patch."${ANTIWEBUI_GIT_URL}"]`;
    const patchEntry = 'anti-webui-wayland = { path = "vendor/anti-webui-wayland" }';
    const nextCargoToml = cargoToml.includes(patchHeader)
      ? cargoToml.replace(patchHeader, `${patchHeader}\n${patchEntry}`)
      : `${cargoToml.trimEnd()}\n\n${patchHeader}\n${patchEntry}\n`;
    writeFileSync(cargoTomlPath, nextCargoToml, 'utf8');
  }

  if (build) {
    console.log(`[shoji-wm-rotate] Building ${resolvedBarDir} with wl_touch support...`);
    const result = spawnSync('cargo', ['build', '--release'], {
      cwd: resolvedBarDir,
      stdio: 'inherit',
    });
    if (result.status !== 0) {
      throw new Error(`cargo build --release exited with status ${String(result.status)}`);
    }
  }
}

export async function promptAndSetupAntiWebUiTouch({
  barDir = findDefaultBarDir(),
  autoYes = false,
  build = true,
} = {}) {
  const cargoTomlPath = join(barDir, 'Cargo.toml');
  if (!existsSync(cargoTomlPath)) {
    if (autoYes) {
      console.warn(`[shoji-wm-rotate] shoji-bar directory not found: ${barDir}`);
    }
    return false;
  }

  if (isAntiWebUiTouchPatched(barDir)) {
    console.log(`[shoji-wm-rotate] AntiWebUI wl_touch patch already applied in ${barDir}.`);
    return true;
  }

  if (autoYes) {
    applyAntiWebUiTouchPatch(barDir, { build });
    return true;
  }

  if (process.env.CI || process.env.SHOJI_ROTATE_SKIP_ANTIWEBUI_TOUCH === '1') {
    return false;
  }

  if (!stdin.isTTY || !stdout.isTTY) {
    console.log(
      '[shoji-wm-rotate] shoji-bar-4 detected without wl_touch patch. Run `npm run setup:antiwebui-touch` later to enable touch support.',
    );
    return false;
  }

  const rl = createInterface({ input: stdin, output: stdout });
  try {
    const answer = await rl.question(
      `[shoji-wm-rotate] Enable AntiWebUI wl_touch support for "${barDir}" and rebuild? [y/N]: `,
    );
    const normalized = answer.trim().toLowerCase();
    if (normalized === 'y' || normalized === 'yes') {
      rl.close();
      applyAntiWebUiTouchPatch(barDir, { build });
      return true;
    }
    console.log(
      '[shoji-wm-rotate] Skipped AntiWebUI touch setup. You can run `npm run setup:antiwebui-touch` anytime later.',
    );
    return false;
  } finally {
    rl.close();
  }
}

async function main() {
  const args = process.argv.slice(2);
  const flagSet = new Set(args);
  const postinstall = flagSet.has('--postinstall');
  const autoYes = flagSet.has('--yes') || flagSet.has('-y');
  const build = !flagSet.has('--no-build');

  const barDirIdx = args.indexOf('--bar-dir');
  const barDir = barDirIdx !== -1 && args[barDirIdx + 1] ? args[barDirIdx + 1] : findDefaultBarDir();

  await promptAndSetupAntiWebUiTouch({
    barDir,
    autoYes: postinstall ? false : autoYes || (!postinstall && stdin.isTTY && stdout.isTTY && flagSet.has('--yes')),
    build,
  });
}

const isDirectRun =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirectRun) {
  await main();
}
