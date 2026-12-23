import type { RotationAngle } from './types.js';

export type SensorOrientation = 'normal' | 'right-up' | 'bottom-up' | 'left-up';

const ORIENTATION_TO_ANGLE: Readonly<Record<SensorOrientation, RotationAngle>> = {
  normal: 0,
  'right-up': 90,
  'bottom-up': 180,
  'left-up': 270,
};

const ORIENTATION_PATTERN =
  /(?:orientation changed:\s*|orientation:\s*)(normal|right-up|bottom-up|left-up)\b/i;

/**
 * Parses a single line of `monitor-sensor` stdout into a `RotationAngle`.
 * Returns `null` if the line does not contain a recognized orientation.
 */
export function parseMonitorSensorLine(line: string): RotationAngle | null {
  const match = ORIENTATION_PATTERN.exec(line);
  const raw = match?.[1]?.toLowerCase() as SensorOrientation | undefined;
  if (!raw) {
    return null;
  }
  return ORIENTATION_TO_ANGLE[raw] ?? null;
}

export interface SensorReadableStream {
  on(event: 'data', listener: (chunk: string | Uint8Array) => void): unknown;
  off?(event: 'data', listener: (chunk: string | Uint8Array) => void): unknown;
}

export interface SensorProcessLike {
  stdout?: SensorReadableStream | null;
  on(event: 'error', listener: (error: Error & { code?: string }) => void): unknown;
  on(event: 'close', listener: (code: number | null) => void): unknown;
  off?(event: 'error', listener: (error: Error & { code?: string }) => void): unknown;
  off?(event: 'close', listener: (code: number | null) => void): unknown;
  kill(signal?: string): unknown;
}

export type SpawnSensorFn = (
  command: string,
  args: readonly string[],
) => SensorProcessLike;

export interface MonitorSensorOptions {
  /** Invoked whenever a valid orientation change is parsed. */
  onAngle: (angle: RotationAngle) => void;
  /** Optional handler invoked when spawning or running the sensor fails. */
  onError?: (error: Error) => void;
  /** Optional handler invoked when the sensor binary is not available (ENOENT). */
  onMissing?: () => void;
  /** Binary name or path. Defaults to `'monitor-sensor'`. */
  command?: string;
  /** Optional arguments passed to the sensor binary. Defaults to `[]`. */
  args?: readonly string[];
  /** Optional custom spawner (useful for tests or non-Node runtimes). */
  spawn?: SpawnSensorFn;
}

export interface SensorHandle {
  /** Stops the sensor watcher and releases listeners. Safe to call multiple times. */
  stop(): void;
  /** Returns `true` while the watcher is active. */
  isRunning(): boolean;
}

export interface PoseSample {
  /** Front-back tilt in degrees (roughly -180..180). */
  beta: number | null | undefined;
  /** Left-right tilt in degrees (roughly -90..90). */
  gamma: number | null | undefined;
}

export interface DevicePoseDetectorOptions {
  /** Initial accepted angle. Defaults to `0`. */
  initialAngle?: RotationAngle;
  /** Deadzone in degrees around flat/face-down where orientation changes are ignored. Defaults to `15`. */
  flatDeadzoneDeg?: number;
  /** Extra margin in degrees required before switching axes to prevent chattering. Defaults to `10`. */
  hysteresisDeg?: number;
  /** Consecutive matching samples required before committing a new angle. Defaults to `3`. */
  confirmSamples?: number;
  /** Invert gamma sign mapping if a device reports mirrored left/right tilt. Defaults to `false`. */
  invertGamma?: boolean;
}

/**
 * Pure, environment-independent orientation detector for `beta`/`gamma` pose samples.
 * Applies flat/face-down deadzone filtering, axis hysteresis, and consecutive-sample confirmation.
 */
export class DevicePoseDetector {
  private currentAngle: RotationAngle;
  private pendingAngle: RotationAngle | null = null;
  private pendingCount = 0;

  private readonly flatDeadzoneDeg: number;
  private readonly hysteresisDeg: number;
  private readonly confirmSamples: number;
  private readonly invertGamma: boolean;

  constructor(options: DevicePoseDetectorOptions = {}) {
    this.currentAngle = options.initialAngle ?? 0;
    this.flatDeadzoneDeg = options.flatDeadzoneDeg ?? 15;
    this.hysteresisDeg = options.hysteresisDeg ?? 10;
    this.confirmSamples = Math.max(1, Math.floor(options.confirmSamples ?? 3));
    this.invertGamma = options.invertGamma ?? false;

    if (!Number.isFinite(this.flatDeadzoneDeg) || this.flatDeadzoneDeg < 0) {
      throw new RangeError('flatDeadzoneDeg must be a non-negative finite number.');
    }
    if (!Number.isFinite(this.hysteresisDeg) || this.hysteresisDeg < 0) {
      throw new RangeError('hysteresisDeg must be a non-negative finite number.');
    }
  }

  /**
   * Processes one pose sample. Returns the newly confirmed `RotationAngle`,
   * or `null` when the sample is ignored, flat/face-down, unchanged, or still confirming.
   */
  public detect(sample: PoseSample): RotationAngle | null {
    const { beta, gamma } = sample;
    if (
      typeof beta !== 'number' ||
      typeof gamma !== 'number' ||
      !Number.isFinite(beta) ||
      !Number.isFinite(gamma)
    ) {
      this.resetPending();
      return null;
    }

    const absBeta = Math.abs(beta);
    const absGamma = Math.abs(gamma);

    // Flat or face-down deadzone: ignore orientation changes.
    if (absBeta < this.flatDeadzoneDeg && absGamma < this.flatDeadzoneDeg) {
      this.resetPending();
      return null;
    }

    const candidate = this.classify(beta, gamma, absBeta, absGamma);
    if (candidate === null || candidate === this.currentAngle) {
      this.resetPending();
      return null;
    }

    if (this.pendingAngle === candidate) {
      this.pendingCount += 1;
    } else {
      this.pendingAngle = candidate;
      this.pendingCount = 1;
    }

    if (this.pendingCount >= this.confirmSamples) {
      this.currentAngle = candidate;
      this.resetPending();
      return candidate;
    }

    return null;
  }

  /** Returns the last confirmed angle. */
  public getCurrentAngle(): RotationAngle {
    return this.currentAngle;
  }

  /** Resets pending sample confirmation state (optionally updating current angle). */
  public reset(angle?: RotationAngle): void {
    if (angle !== undefined) {
      this.currentAngle = angle;
    }
    this.resetPending();
  }

  private resetPending(): void {
    this.pendingAngle = null;
    this.pendingCount = 0;
  }

  private classify(
    beta: number,
    gamma: number,
    absBeta: number,
    absGamma: number,
  ): RotationAngle | null {
    const effectiveGamma = this.invertGamma ? -gamma : gamma;
    const isPortraitCurrent = this.currentAngle === 90 || this.currentAngle === 270;

    if (absBeta >= absGamma) {
      // Switching from portrait to landscape requires exceeding hysteresis margin.
      if (isPortraitCurrent && absBeta - absGamma < this.hysteresisDeg) {
        return null;
      }
      return beta >= 0 ? 0 : 180;
    }

    // Switching from landscape to portrait requires exceeding hysteresis margin.
    if (!isPortraitCurrent && absGamma - absBeta < this.hysteresisDeg) {
      return null;
    }
    return effectiveGamma >= 0 ? 90 : 270;
  }
}

/**
 * Optional, opt-in helper that listens to `monitor-sensor` stdout events.
 * Does not install, enable, or depend on `iio-sensor-proxy` globally.
 * Gracefully stops without throwing if the binary is missing.
 */
export function startMonitorSensor(options: MonitorSensorOptions): SensorHandle {
  const {
    onAngle,
    onError,
    onMissing,
    command = 'monitor-sensor',
    args = [],
    spawn: customSpawn,
  } = options;

  let stopped = false;
  let running = false;
  let child: SensorProcessLike | null = null;
  let buffer = '';
  let decoder: TextDecoder | null = null;
  const hasTextDecoder = typeof TextDecoder === 'function';

  const decodeBytes = (chunk: Uint8Array): string => {
    if (hasTextDecoder) {
      if (!decoder) {
        decoder = new TextDecoder();
      }
      return decoder.decode(chunk, { stream: true });
    }
    let out = '';
    for (let i = 0; i < chunk.length; i += 1) {
      out += String.fromCharCode(chunk[i]!);
    }
    return out;
  };

  const emitLine = (line: string): void => {
    const angle = parseMonitorSensorLine(line);
    if (angle !== null) {
      onAngle(angle);
    }
  };

  const onData = (chunk: string | Uint8Array): void => {
    if (stopped) {
      return;
    }

    buffer += typeof chunk === 'string' ? chunk : decodeBytes(chunk);
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';

    for (const line of lines) {
      emitLine(line);
    }
  };

  const flushBuffer = (): void => {
    const tail = buffer + (decoder ? decoder.decode() : '');
    buffer = '';
    if (tail.length > 0) {
      emitLine(tail);
    }
  };

  const cleanup = (): void => {
    if (child) {
      child.stdout?.off?.('data', onData);
      child.off?.('error', handleError);
      child.off?.('close', handleClose);
      child = null;
    }
    buffer = '';
    running = false;
  };

  const handleError = (error: Error & { code?: string }): void => {
    if (stopped) {
      return;
    }
    stopped = true;
    cleanup();
    if (error.code === 'ENOENT') {
      onMissing?.();
      return;
    }
    onError?.(error);
  };

  const handleClose = (code: number | null): void => {
    if (stopped) {
      return;
    }
    stopped = true;
    flushBuffer();
    cleanup();
    if (code !== null && code !== 0) {
      onError?.(new Error(`${command} exited with code ${String(code)}`));
    }
  };

  const attachProcess = (proc: SensorProcessLike): void => {
    if (stopped) {
      try {
        proc.kill();
      } catch {
        // Ignore errors when terminating an already-stopped process.
      }
      return;
    }
    child = proc;
    running = true;
    proc.stdout?.on('data', onData);
    proc.on('error', handleError);
    proc.on('close', handleClose);
  };

  if (customSpawn) {
    try {
      const proc = customSpawn(command, args);
      attachProcess(proc);
    } catch (err) {
      handleError(err instanceof Error ? err : new Error(String(err)));
    }
  } else {
    void (async () => {
      try {
        const moduleName = 'node:child_process';
        const cp = (await import(moduleName)) as {
          spawn: (cmd: string, cmdArgs: readonly string[], opts: { stdio: readonly string[] }) => SensorProcessLike;
        };
        if (stopped) {
          return;
        }
        const proc = cp.spawn(command, args, { stdio: ['ignore', 'pipe', 'ignore'] });
        attachProcess(proc);
      } catch (err) {
        handleError(err instanceof Error ? err : new Error(String(err)));
      }
    })();
  }

  return {
    stop(): void {
      if (stopped) {
        return;
      }
      stopped = true;
      const proc = child;
      cleanup();
      if (proc) {
        try {
          proc.kill();
        } catch {
          // Process may have already exited.
        }
      }
    },
    isRunning(): boolean {
      return running && !stopped;
    },
  };
}
