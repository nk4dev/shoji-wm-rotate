import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';

const OSK_CANDIDATES = [
  { binary: 'wvkbd-mobintl', archPackage: 'wvkbd', debianPackage: 'wvkbd' },
  { binary: 'wvkbd', archPackage: 'wvkbd', debianPackage: 'wvkbd' },
  { binary: 'squeekboard', archPackage: 'squeekboard', debianPackage: 'squeekboard' },
  { binary: 'maliit-keyboard', archPackage: 'maliit-keyboard', debianPackage: 'maliit-keyboard' },
  { binary: 'onboard', archPackage: 'onboard', debianPackage: 'onboard' },
];

function hasCommand(cmd) {
  const result = spawnSync('which', [cmd], { stdio: 'ignore' });
  return result.status === 0;
}

function detectPackageManager() {
  if (hasCommand('pacman')) return 'pacman';
  if (hasCommand('apt')) return 'apt';
  if (hasCommand('dnf')) return 'dnf';
  return null;
}

function buildInstallArgs(manager, candidate) {
  if (manager === 'pacman') {
    return ['pacman', '-S', candidate.archPackage];
  }
  if (manager === 'apt') {
    return ['apt', 'install', candidate.debianPackage];
  }
  return ['dnf', 'install', candidate.debianPackage];
}

async function main() {
  // Skip entirely on CI or non-interactive installs so postinstall is safe.
  if (process.env.CI || process.env.SHOJI_ROTATE_SKIP_OSK_CHECK === '1') {
    return;
  }

  for (const candidate of OSK_CANDIDATES) {
    if (hasCommand(candidate.binary)) {
      console.log(`[shoji-wm-rotate] OSK detected: ${candidate.binary}`);
      return;
    }
  }

  const manager = detectPackageManager();
  const preferred = OSK_CANDIDATES[0];

  if (!manager) {
    console.log(
      '[shoji-wm-rotate] No on-screen keyboard (OSK) found. Install wvkbd, squeekboard, or maliit-keyboard if you use touch/tablet mode.',
    );
    return;
  }

  const installArgs = buildInstallArgs(manager, preferred);
  const displayCmd = `sudo ${installArgs.join(' ')}`;

  if (!stdin.isTTY || !stdout.isTTY) {
    console.log(
      `[shoji-wm-rotate] No on-screen keyboard (OSK) found. To install one later, run: ${displayCmd}`,
    );
    return;
  }

  const rl = createInterface({ input: stdin, output: stdout });
  try {
    const answer = await rl.question(
      `[shoji-wm-rotate] On-screen keyboard (OSK) not found. Install "${preferred.archPackage}" now (${displayCmd})? [y/N]: `,
    );
    const normalized = answer.trim().toLowerCase();
    if (normalized === 'y' || normalized === 'yes') {
      const result = spawnSync('sudo', installArgs, { stdio: 'inherit' });
      if (result.status !== 0) {
        console.warn(
          `[shoji-wm-rotate] OSK install exited with status ${String(result.status)}. Continuing without OSK.`,
        );
      }
    } else {
      console.log(`[shoji-wm-rotate] Skipped OSK install. You can install it later with: ${displayCmd}`);
    }
  } finally {
    rl.close();
  }
}

await main();
