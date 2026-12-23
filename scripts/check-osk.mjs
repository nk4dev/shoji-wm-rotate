import { spawnSync } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { delimiter, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';

function hasCommand(cmd) {
  const pathEnv = process.env.PATH ?? '';
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    try {
      accessSync(join(dir, cmd), constants.X_OK);
      return true;
    } catch {
      // Not found or not executable in this PATH entry.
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

async function loadOskHelpers() {
  try {
    return await import('../dist/osk.js');
  } catch {
    // Package may not be built yet (e.g. fresh clone before `npm run build`).
    return null;
  }
}

async function main() {
  // Skip entirely on CI or non-interactive installs so postinstall is safe.
  if (process.env.CI || process.env.SHOJI_ROTATE_SKIP_OSK_CHECK === '1') {
    return;
  }

  const osk = await loadOskHelpers();
  if (!osk) {
    return;
  }

  const { OSK_CANDIDATES, detectInstalledOsk, buildOskInstallCommand } = osk;
  const detection = detectInstalledOsk(OSK_CANDIDATES, hasCommand);
  if (detection.installed) {
    console.log(`[shoji-wm-rotate] OSK detected: ${detection.foundBinary}`);
    return;
  }

  const manager = detectPackageManager();
  const preferred = OSK_CANDIDATES[0];

  if (!manager || !preferred) {
    console.log(
      '[shoji-wm-rotate] No on-screen keyboard (OSK) found. Install wvkbd, squeekboard, or maliit-keyboard if you use touch/tablet mode.',
    );
    return;
  }

  const installCmd = buildOskInstallCommand(manager, preferred);

  if (!stdin.isTTY || !stdout.isTTY) {
    console.log(
      `[shoji-wm-rotate] No on-screen keyboard (OSK) found. To install one later, run: ${installCmd.display}`,
    );
    return;
  }

  const rl = createInterface({ input: stdin, output: stdout });
  try {
    const answer = await rl.question(
      `[shoji-wm-rotate] On-screen keyboard (OSK) not found. Install "${preferred.archPackage}" now (${installCmd.display})? [y/N]: `,
    );
    const normalized = answer.trim().toLowerCase();
    if (normalized === 'y' || normalized === 'yes') {
      const result = spawnSync(installCmd.command, installCmd.args, { stdio: 'inherit' });
      if (result.status !== 0) {
        console.warn(
          `[shoji-wm-rotate] OSK install exited with status ${String(result.status)}. Continuing without OSK.`,
        );
      }
    } else {
      console.log(
        `[shoji-wm-rotate] Skipped OSK install. You can install it later with: ${installCmd.display}`,
      );
    }
  } finally {
    rl.close();
  }
}

await main();
