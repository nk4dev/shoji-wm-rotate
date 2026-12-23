export interface OskCandidate {
  binary: string;
  archPackage: string;
  debianPackage: string;
  fedoraPackage?: string;
}

/**
 * Well-known Wayland on-screen keyboards checked in order.
 */
export const OSK_CANDIDATES: readonly OskCandidate[] = [
  { binary: 'wvkbd-mobintl', archPackage: 'wvkbd', debianPackage: 'wvkbd', fedoraPackage: 'wvkbd' },
  { binary: 'wvkbd', archPackage: 'wvkbd', debianPackage: 'wvkbd', fedoraPackage: 'wvkbd' },
  {
    binary: 'squeekboard',
    archPackage: 'squeekboard',
    debianPackage: 'squeekboard',
    fedoraPackage: 'squeekboard',
  },
  {
    binary: 'maliit-keyboard',
    archPackage: 'maliit-keyboard',
    debianPackage: 'maliit-keyboard',
    fedoraPackage: 'maliit-keyboard',
  },
  { binary: 'onboard', archPackage: 'onboard', debianPackage: 'onboard', fedoraPackage: 'onboard' },
];

export interface OskDetectionResult {
  installed: boolean;
  foundBinary: string | null;
}

export interface DetectOskOptions {
  /** Custom lookup function (returns true if `binary` is available). */
  hasBinary?: (binary: string) => boolean;
  /** Optional override for candidate list. */
  candidates?: readonly OskCandidate[];
}

/**
 * Checks whether any supported Wayland on-screen keyboard binary is available.
 * Never installs packages or modifies system state.
 */
export function detectInstalledOsk(
  candidates: readonly OskCandidate[],
  hasBinary: (binary: string) => boolean,
): OskDetectionResult {
  for (const candidate of candidates) {
    if (hasBinary(candidate.binary)) {
      return {
        installed: true,
        foundBinary: candidate.binary,
      };
    }
  }
  return {
    installed: false,
    foundBinary: null,
  };
}

export type PackageManagerId = 'pacman' | 'apt' | 'dnf';

export interface InstallCommand {
  command: string;
  args: string[];
  display: string;
}

/**
 * Builds the non-destructive install command recommendation for a detected
 * Linux package manager.
 */
export function buildOskInstallCommand(
  manager: PackageManagerId,
  candidate: OskCandidate = OSK_CANDIDATES[0]!,
): InstallCommand {
  switch (manager) {
    case 'pacman': {
      const args = ['pacman', '-S', candidate.archPackage];
      return { command: 'sudo', args, display: `sudo ${args.join(' ')}` };
    }
    case 'apt': {
      const args = ['apt', 'install', candidate.debianPackage];
      return { command: 'sudo', args, display: `sudo ${args.join(' ')}` };
    }
    case 'dnf': {
      const pkg = candidate.fedoraPackage ?? candidate.debianPackage;
      const args = ['dnf', 'install', pkg];
      return { command: 'sudo', args, display: `sudo ${args.join(' ')}` };
    }
  }
}
