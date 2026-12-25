#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, accessSync, constants } from 'node:fs';
import { delimiter, join } from 'node:path';
import { stdin, stdout } from 'node:process';
import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';

const ANGLES = [0, 90, 180, 270];

const TO_OUTPUT_TRANSFORM = {
  0: { wayland: 'normal', shoji: 'normal', label: 'Landscape (0°)' },
  90: { wayland: '90', shoji: 'rotate-90', label: 'Portrait Right-Up (90°)' },
  180: { wayland: '180', shoji: 'rotate-180', label: 'Landscape Inverted (180°)' },
  270: { wayland: '270', shoji: 'rotate-270', label: 'Portrait Left-Up (270°)' },
};

const CORNERS = [
  { name: 'Top-Left', u: 0, v: 0 },
  { name: 'Top-Right', u: 1, v: 0 },
  { name: 'Center', u: 0.5, v: 0.5 },
  { name: 'Bottom-Left', u: 0, v: 1 },
  { name: 'Bottom-Right', u: 1, v: 1 },
];

function hasCommand(cmd) {
  const pathEnv = process.env.PATH ?? '';
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    try {
      accessSync(join(dir, cmd), constants.X_OK);
      return true;
    } catch {
      // Ignore missing or non-executable entries.
    }
  }
  return false;
}

function detectPackageManager() {
  if (hasCommand('pacman')) return 'pacman';
  if (hasCommand('apt')) return 'apt';
  if (hasCommand('dnf')) return 'dnf';
  return null;
}

function buildEvtestInstallCommand(manager) {
  switch (manager) {
    case 'pacman':
      return {
        command: 'sudo',
        args: ['pacman', '-S', '--needed', 'evtest'],
        display: 'sudo pacman -S --needed evtest',
      };
    case 'apt':
      return {
        command: 'sudo',
        args: ['apt', 'install', '-y', 'evtest'],
        display: 'sudo apt install -y evtest',
      };
    case 'dnf':
      return {
        command: 'sudo',
        args: ['dnf', 'install', '-y', 'evtest'],
        display: 'sudo dnf install -y evtest',
      };
    default:
      return null;
  }
}

function findPrimaryTabletSwitch(devices) {
  const switches = devices.filter((d) => hasSwTabletMode(d.sw) && d.devicePath);
  const amd = switches.find((d) => d.name.toLowerCase().includes('amd sfh'));
  return amd ?? switches[0] ?? null;
}

function installEvtest() {
  const manager = detectPackageManager();
  const cmd = buildEvtestInstallCommand(manager);
  if (!cmd) {
    console.warn('[verify] No supported package manager (pacman/apt/dnf) found. Install evtest manually.');
    return false;
  }
  console.log(`[verify] Running: ${cmd.display}`);
  const result = spawnSync(cmd.command, cmd.args, { stdio: 'inherit' });
  if (result.status !== 0) {
    console.warn(`[verify] Install command exited with status ${String(result.status)}.`);
    return false;
  }
  return hasCommand('evtest');
}

async function ensureEventTool({ autoInstall = false, rl = null, releaseRl = null } = {}) {
  if (hasCommand('evtest')) return 'evtest';
  if (hasCommand('libinput')) return 'libinput';

  if (process.env.CI || process.env.SHOJI_ROTATE_SKIP_TOOL_INSTALL === '1') {
    return null;
  }

  const manager = detectPackageManager();
  const cmd = buildEvtestInstallCommand(manager);
  if (!cmd) {
    console.log('\n[verify] Neither evtest nor libinput found. Install one with your package manager.');
    return null;
  }

  if (autoInstall) {
    releaseRl?.();
    return installEvtest() ? 'evtest' : null;
  }

  if (!stdin.isTTY || !stdout.isTTY) {
    console.log(`\n[verify] Neither evtest nor libinput found. Run with --install-tools or: ${cmd.display}`);
    return null;
  }

  const ownRl = rl ?? createInterface({ input: stdin, output: stdout });
  let shouldInstall = false;
  try {
    const answer = await ownRl.question(
      `\n[verify] evtest / libinput not found. Install evtest now (${cmd.display})? [Y/n]: `,
    );
    const normalized = answer.trim().toLowerCase();
    shouldInstall = normalized === '' || normalized === 'y' || normalized === 'yes';
  } finally {
    if (!rl) {
      ownRl.close();
    }
  }

  if (shouldInstall) {
    // Fully release readline before invoking interactive `sudo` via spawnSync.
    releaseRl?.();
    return installEvtest() ? 'evtest' : null;
  }

  console.log(`[verify] Skipped install. You can install it later with: ${cmd.display}`);
  return null;
}

async function loadDistModules() {
  try {
    const touch = await import('../dist/touch.js');
    const osk = await import('../dist/osk.js');
    const core = await import('../dist/index.js');
    return { touch, osk, core };
  } catch (err) {
    console.error('[verify] Built dist/ modules not found. Run `npm run build` first.');
    throw err;
  }
}

export function parseProcInputDevices(text) {
  const blocks = text.trim().split(/\n\n+/);
  const devices = [];
  for (const block of blocks) {
    const lines = block.split('\n');
    const entry = {
      name: '',
      phys: '',
      sysfs: '',
      handlers: [],
      ev: '',
      sw: '',
      prop: '',
      bus: '',
      vendor: '',
      product: '',
    };
    for (const line of lines) {
      if (line.startsWith('I: ')) {
        const bus = /Bus=([0-9a-fA-F]+)/.exec(line);
        const vendor = /Vendor=([0-9a-fA-F]+)/.exec(line);
        const product = /Product=([0-9a-fA-F]+)/.exec(line);
        if (bus) entry.bus = bus[1];
        if (vendor) entry.vendor = vendor[1];
        if (product) entry.product = product[1];
      } else if (line.startsWith('N: Name=')) {
        entry.name = line.slice('N: Name='.length).replace(/^"|"$/g, '');
      } else if (line.startsWith('P: Phys=')) {
        entry.phys = line.slice('P: Phys='.length);
      } else if (line.startsWith('S: Sysfs=')) {
        entry.sysfs = line.slice('S: Sysfs='.length);
      } else if (line.startsWith('H: Handlers=')) {
        entry.handlers = line.slice('H: Handlers='.length).trim().split(/\s+/).filter(Boolean);
      } else if (line.startsWith('B: EV=')) {
        entry.ev = line.slice('B: EV='.length).trim();
      } else if (line.startsWith('B: SW=')) {
        entry.sw = line.slice('B: SW='.length).trim();
      } else if (line.startsWith('B: PROP=')) {
        entry.prop = line.slice('B: PROP='.length).trim();
      }
    }
    if (entry.name) {
      entry.eventNode = entry.handlers.find((h) => /^event\d+$/.test(h)) ?? null;
      entry.devicePath = entry.eventNode ? `/dev/input/${entry.eventNode}` : null;
      devices.push(entry);
    }
  }
  return devices;
}

function hasSwTabletMode(swHex) {
  if (!swHex) return false;
  const lastWord = swHex.trim().split(/\s+/).pop();
  if (!lastWord) return false;
  const value = Number.parseInt(lastWord, 16);
  // SW_TABLET_MODE is bit 1 (0x2).
  return Number.isFinite(value) && (value & 0x2) !== 0;
}

function readOptionalFile(path) {
  try {
    return readFileSync(path, 'utf8').trim();
  } catch {
    return null;
  }
}

function probeIioSensors() {
  const base = '/sys/bus/iio/devices';
  if (!existsSync(base)) return [];
  const results = [];
  for (const name of readdirSync(base)) {
    if (!name.startsWith('iio:device')) continue;
    const dir = join(base, name);
    const sensorName = readOptionalFile(join(dir, 'name')) ?? 'unknown';
    const scaleRaw = readOptionalFile(join(dir, 'in_accel_scale'));
    const xRaw = readOptionalFile(join(dir, 'in_accel_x_raw'));
    const yRaw = readOptionalFile(join(dir, 'in_accel_y_raw'));
    const zRaw = readOptionalFile(join(dir, 'in_accel_z_raw'));
    results.push({ id: name, name: sensorName, scaleRaw, xRaw, yRaw, zRaw });
  }
  return results;
}

function printProbeReport(devices, osk) {
  console.log('\n=== Hardware & Environment Probe ===');

  const touchDevices = devices.filter(
    (d) =>
      d.name.includes('ELAN9008') ||
      d.name.toLowerCase().includes('touchscreen') ||
      d.name.toLowerCase().includes('stylus'),
  );
  const tabletSwitches = devices.filter((d) => hasSwTabletMode(d.sw));

  console.log('\n[Touch / Stylus Devices]');
  if (touchDevices.length === 0) {
    console.log('  (none detected)');
  } else {
    for (const d of touchDevices) {
      if (d.name.endsWith('UNKNOWN')) continue;
      console.log(`  - ${d.name}`);
      console.log(`    node=${d.devicePath ?? 'n/a'} bus=${d.bus} id=${d.vendor}:${d.product} prop=${d.prop}`);
    }
  }

  console.log('\n[SW_TABLET_MODE Switch Devices (SW bit 1 / 0x2)]');
  if (tabletSwitches.length === 0) {
    console.log('  (none detected)');
  } else {
    for (const d of tabletSwitches) {
      console.log(`  - ${d.name}`);
      console.log(`    node=${d.devicePath ?? 'n/a'} phys=${d.phys} sw=0x${d.sw}`);
    }
    if (tabletSwitches.length > 1) {
      console.log('  [note] Multiple SW_TABLET_MODE devices found. Verify which one toggles when folding the lid.');
    }
  }

  console.log('\n[IIO Accelerometer]');
  const sensors = probeIioSensors();
  if (sensors.length === 0) {
    console.log('  (none detected)');
  } else {
    for (const s of sensors) {
      console.log(`  - ${s.id}: ${s.name} (raw x=${s.xRaw}, y=${s.yRaw}, z=${s.zRaw}, scale=${s.scaleRaw})`);
    }
  }

  console.log('\n[Tools & OSK]');
  const oskResult = osk.detectInstalledOsk(osk.OSK_CANDIDATES, hasCommand);
  console.log(`  - OSK: ${oskResult.installed ? oskResult.foundBinary : 'not found'}`);
  for (const cmd of ['monitor-sensor', 'libinput', 'evtest', 'udevadm']) {
    console.log(`  - ${cmd}: ${hasCommand(cmd) ? 'available' : 'missing'}`);
  }
}

function printAngleDetails(angle, touch, devices) {
  const info = TO_OUTPUT_TRANSFORM[angle];
  const matrix = touch.getTouchCalibrationMatrix(angle);
  const matrixStr = touch.formatLibinputCalibrationMatrix(angle);

  console.log(`\n=== Angle ${angle}° — ${info.label} ===`);
  console.log(`  WaylandTransform      : '${info.wayland}'`);
  console.log(`  ShojiWM OutputTransform: '${info.shoji}'`);
  console.log(`  LIBINPUT_CALIBRATION_MATRIX: "${matrixStr}"  (${JSON.stringify(matrix)})`);

  console.log('\n  [Normalized Corner Mapping: physical (u, v) -> logical (x, y)]');
  for (const c of CORNERS) {
    const out = touch.transformTouchPoint(c.u, c.v, angle);
    console.log(`    ${c.name.padEnd(13)} (${c.u.toFixed(1)}, ${c.v.toFixed(1)}) -> (${out.x.toFixed(1)}, ${out.y.toFixed(1)})`);
  }

  const targetNames = new Set(
    devices
      .filter((d) => d.name.includes('ELAN9008') && !d.name.endsWith('UNKNOWN'))
      .map((d) => d.name),
  );
  if (targetNames.size === 0) {
    targetNames.add('ELAN9008:00 04F3:2C82');
    targetNames.add('ELAN9008:00 04F3:2C82 Stylus');
  }

  console.log('\n  [udev rule examples (do NOT apply if compositor already rotates touch!)]');
  for (const name of targetNames) {
    console.log(`    ${touch.generateTouchUdevRule({ deviceName: name, angle })}`);
  }
}

function printTabletModeGuide(devices) {
  const tabletSwitches = devices.filter((d) => hasSwTabletMode(d.sw));
  const primary = findPrimaryTabletSwitch(devices);
  console.log('\n=== AMD SFH Tablet Mode Switch Verification ===');
  if (tabletSwitches.length === 0) {
    console.log('No SW_TABLET_MODE devices were found in /proc/bus/input/devices.');
    return;
  }
  for (const d of tabletSwitches) {
    console.log(`  Device : ${d.name} (${d.devicePath ?? 'n/a'})`);
    console.log(`  Sysfs  : ${d.sysfs}`);
    console.log(`  SW caps: 0x${d.sw}`);
  }
  const targetPath = primary?.devicePath ?? '/dev/input/eventX';
  console.log('\nManual event check commands (requires input group or sudo):');
  if (hasCommand('evtest')) {
    console.log(`  sudo evtest ${targetPath}`);
  } else if (hasCommand('libinput')) {
    console.log('  sudo libinput debug-events --show-keycodes');
  } else {
    const cmd = buildEvtestInstallCommand(detectPackageManager());
    console.log('  # evtest / libinput-tools not installed; run with --install-tools or:');
    console.log(`  ${cmd ? cmd.display : 'Install evtest or libinput-tools'}`);
    console.log(`  sudo evtest ${targetPath}`);
  }
  console.log('\nExpected event when folding/unfolding into tablet mode:');
  console.log('  EV_SW  SW_TABLET_MODE  value 1 (tablet mode ON)');
  console.log('  EV_SW  SW_TABLET_MODE  value 0 (laptop mode OFF)');
  console.log('Check whether "AMD SFH tablet mode switch" or "Asus WMI hotkeys" fires first.');
}

async function runInteractive(touch, osk, devices) {
  let rl = createInterface({ input: stdin, output: stdout });
  const results = new Map();

  const releaseRl = () => {
    if (rl) {
      rl.close();
      rl = null;
    }
    if (stdin.isTTY && typeof stdin.setRawMode === 'function') {
      try {
        stdin.setRawMode(false);
      } catch {
        // Ignore if terminal state cannot be adjusted.
      }
    }
    stdin.pause();
  };

  const ensureRl = () => {
    if (!rl) {
      stdin.resume();
      rl = createInterface({ input: stdin, output: stdout });
    }
    return rl;
  };

  try {
    printProbeReport(devices, osk);

    while (true) {
      console.log('\n--- shoji-wm-rotate Verification Menu ---');
      console.log('  1) Show hardware & environment probe');
      console.log('  2) Inspect matrix & corners for all angles (0/90/180/270)');
      console.log('  3) Interactive tap test checklist (0/90/180/270)');
      console.log('  4) AMD SFH tablet mode switch check guide');
      console.log('  5) Show session summary');
      console.log('  q) Quit');

      const choice = (await ensureRl().question('\nSelect option: ')).trim().toLowerCase();
      if (choice === 'q' || choice === 'quit') {
        break;
      }

      if (choice === '1') {
        printProbeReport(devices, osk);
      } else if (choice === '2') {
        for (const angle of ANGLES) {
          printAngleDetails(angle, touch, devices);
        }
      } else if (choice === '3') {
        for (const angle of ANGLES) {
          printAngleDetails(angle, touch, devices);
          const status = (
            await ensureRl().question(
              `  Tap & Stylus alignment at ${angle}°? [ok / offset / double / skip]: `,
            )
          )
            .trim()
            .toLowerCase();
          const note = (await ensureRl().question('  Notes (optional): ')).trim();
          results.set(angle, { status: status || 'skip', note });
        }
      } else if (choice === '4') {
        printTabletModeGuide(devices);
        const tool = await ensureEventTool({ rl: ensureRl(), releaseRl });
        const primary = findPrimaryTabletSwitch(devices);
        if (tool === 'evtest' && primary?.devicePath) {
          const runNow = (
            await ensureRl().question(`  Run "sudo evtest ${primary.devicePath}" now? [y/N]: `)
          )
            .trim()
            .toLowerCase();
          if (runNow === 'y' || runNow === 'yes') {
            releaseRl();
            console.log(
              `\n[verify] Running: sudo evtest ${primary.devicePath}\n[verify] Fold/unfold the lid to observe SW_TABLET_MODE events. Press Ctrl+C to stop.\n`,
            );
            spawnSync('sudo', ['evtest', primary.devicePath], { stdio: 'inherit' });
            console.log('\n[verify] evtest exited.');
          }
        }
      } else if (choice === '5') {
        console.log('\n=== Session Summary ===');
        if (results.size === 0) {
          console.log('  No tap tests recorded yet.');
        } else {
          for (const angle of ANGLES) {
            const r = results.get(angle);
            if (!r) continue;
            console.log(`  ${String(angle).padStart(3)}° : ${r.status}${r.note ? ` — ${r.note}` : ''}`);
          }
        }
      } else {
        console.log('  Unknown option. Choose 1-5 or q.');
      }
    }
  } finally {
    releaseRl();
  }
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const autoInstall = args.has('--install-tools');
  const { touch, osk } = await loadDistModules();

  const procText = readOptionalFile('/proc/bus/input/devices') ?? '';
  const devices = procText ? parseProcInputDevices(procText) : [];

  if (autoInstall) {
    await ensureEventTool({ autoInstall: true });
    if (!args.has('--tablet-mode') && !args.has('--probe')) {
      return;
    }
  }

  const angleArgIdx = process.argv.indexOf('--angle');
  if (args.has('--probe')) {
    printProbeReport(devices, osk);
    return;
  }

  if (angleArgIdx !== -1) {
    const raw = Number(process.argv[angleArgIdx + 1]);
    if (!ANGLES.includes(raw)) {
      console.error('Invalid --angle value. Expected one of: 0, 90, 180, 270.');
      process.exitCode = 1;
      return;
    }
    if (args.has('--apply-udev')) {
      const targetNames = [
        ...new Set(
          devices
            .filter((d) => d.name.includes('ELAN9008') && !d.name.endsWith('UNKNOWN'))
            .map((d) => d.name),
        ),
      ];
      const names =
        targetNames.length > 0
          ? targetNames
          : ['ELAN9008:00 04F3:2C82', 'ELAN9008:00 04F3:2C82 Stylus'];
      const content = touch.buildTouchUdevRulesFile({ deviceNames: names, angle: raw });
      const rulesPath = '/run/udev/rules.d/99-shoji-rotate-touch.rules';
      console.log(`[verify] Applying udev calibration rules for ${raw}° to ${rulesPath}...`);
      const mkdirRes = spawnSync('sudo', ['mkdir', '-p', '/run/udev/rules.d'], {
        stdio: 'inherit',
      });
      if (mkdirRes.status !== 0) {
        console.error('[verify] Failed to create /run/udev/rules.d.');
        process.exitCode = 1;
        return;
      }
      const res = spawnSync('sudo', ['tee', rulesPath], {
        input: content,
        stdio: ['pipe', 'ignore', 'inherit'],
      });
      if (res.status === 0) {
        spawnSync('sudo', ['udevadm', 'control', '--reload-rules'], { stdio: 'inherit' });
        spawnSync('sudo', ['udevadm', 'trigger', '--subsystem-match=input', '--action=remove'], {
          stdio: 'inherit',
        });
        spawnSync('sudo', ['udevadm', 'trigger', '--subsystem-match=input', '--action=add'], {
          stdio: 'inherit',
        });
        console.log('[verify] Applied.');
      } else {
        console.error('[verify] Failed to write udev rules.');
        process.exitCode = 1;
      }
      return;
    }
    printAngleDetails(raw, touch, devices);
    return;
  }

  if (args.has('--tablet-mode')) {
    printTabletModeGuide(devices);
    if (!autoInstall) {
      await ensureEventTool();
    }
    return;
  }

  if (args.has('--matrix-all')) {
    for (const angle of ANGLES) {
      printAngleDetails(angle, touch, devices);
    }
    return;
  }

  if (!stdin.isTTY || !stdout.isTTY) {
    printProbeReport(devices, osk);
    for (const angle of ANGLES) {
      printAngleDetails(angle, touch, devices);
    }
    printTabletModeGuide(devices);
    return;
  }

  await runInteractive(touch, osk, devices);
}

const isDirectRun =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirectRun) {
  await main();
}
