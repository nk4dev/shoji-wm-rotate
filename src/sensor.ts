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

function decodeChunk(chunk: string | Uint8Array): string {
  if (typeof chunk === 'string') {
    return chunk;
  }
  return new TextDecoder().decode(chunk);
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

  const onData = (chunk: string | Uint8Array): void => {
    if (stopped) {
      return;
    }

    buffer += decodeChunk(chunk);
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';

    for (const line of lines) {
      const angle = parseMonitorSensorLine(line);
      if (angle !== null) {
        onAngle(angle);
      }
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

  const handleClose = (): void => {
    if (stopped) {
      return;
    }
    stopped = true;
    cleanup();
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
