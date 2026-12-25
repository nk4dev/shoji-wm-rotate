import type {
  OutputTransformInput,
  OutputTransformName,
  RotationAngle,
  TouchCalibrationAdjustment,
} from './types.js';
export type {
  OutputTransformInput,
  OutputTransformName,
  TouchCalibrationAdjustment,
};

/**
 * Row-major 2x3 affine transformation matrix compatible with
 * `LIBINPUT_CALIBRATION_MATRIX` (`[a, b, c, d, e, f]`).
 *
 * Maps normalized physical touch coordinates `(u, v)` in `[0, 1]` to logical
 * output coordinates `(x, y)`:
 *   x = a * u + b * v + c
 *   y = d * u + e * v + f
 */
export type CalibrationMatrix = readonly [number, number, number, number, number, number];

export interface TouchPoint {
  x: number;
  y: number;
}

export const ANGLE_TO_CALIBRATION_MATRIX: Readonly<Record<RotationAngle, CalibrationMatrix>> = {
  0: [1, 0, 0, 0, 1, 0],
  90: [0, -1, 1, 1, 0, 0],
  180: [-1, 0, 1, 0, -1, 1],
  270: [0, 1, 0, -1, 0, 1],
};

/**
 * Row-major 2x3 affine calibration matrices for Wayland / Smithay output
 * transforms using the standard counter-clockwise `wl_output::Transform` convention:
 * - `normal`: `(x, y)`
 * - `90`: `(y, 1 - x)`
 * - `180`: `(1 - x, 1 - y)`
 * - `270`: `(1 - y, x)`
 * - `flipped`: `(1 - x, y)`
 * - `flipped-90`: `(y, x)`
 * - `flipped-180`: `(x, 1 - y)`
 * - `flipped-270`: `(1 - y, 1 - x)`
 */
export const TRANSFORM_TO_CALIBRATION_MATRIX: Readonly<
  Record<OutputTransformName, CalibrationMatrix>
> = {
  normal: [1, 0, 0, 0, 1, 0],
  '90': [0, 1, 0, -1, 0, 1],
  '180': [-1, 0, 1, 0, -1, 1],
  '270': [0, -1, 1, 1, 0, 0],
  flipped: [-1, 0, 1, 0, 1, 0],
  'flipped-90': [0, 1, 0, 1, 0, 0],
  'flipped-180': [1, 0, 0, 0, -1, 1],
  'flipped-270': [0, -1, 1, -1, 0, 1],
};

const TRANSFORM_ALIASES: Readonly<Record<string, OutputTransformName>> = {
  normal: 'normal',
  Normal: 'normal',
  '90': '90',
  _90: '90',
  'rotate-90': '90',
  '180': '180',
  _180: '180',
  'rotate-180': '180',
  '270': '270',
  _270: '270',
  'rotate-270': '270',
  flipped: 'flipped',
  Flipped: 'flipped',
  'flipped-90': 'flipped-90',
  Flipped90: 'flipped-90',
  'flipped-rotate-90': 'flipped-90',
  'flipped-180': 'flipped-180',
  Flipped180: 'flipped-180',
  'flipped-rotate-180': 'flipped-180',
  'flipped-270': 'flipped-270',
  Flipped270: 'flipped-270',
  'flipped-rotate-270': 'flipped-270',
};

function cleanZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

function applyCalibrationAdjustment(
  matrix: CalibrationMatrix,
  adjustment?: TouchCalibrationAdjustment,
): [number, number, number, number, number, number] {
  const [a, b, c, d, e, f] = matrix;
  if (!adjustment) {
    return [a, b, c, d, e, f];
  }
  const scaleX = adjustment.scaleX ?? 1;
  const scaleY = adjustment.scaleY ?? 1;
  const offsetX = adjustment.offsetX ?? 0;
  const offsetY = adjustment.offsetY ?? 0;
  for (const [label, value] of [
    ['scaleX', scaleX],
    ['scaleY', scaleY],
    ['offsetX', offsetX],
    ['offsetY', offsetY],
  ] as const) {
    if (!Number.isFinite(value)) {
      throw new RangeError(`${label} must be a finite number. Received ${String(value)}.`);
    }
  }
  return [
    cleanZero(scaleX * a),
    cleanZero(scaleX * b),
    cleanZero(scaleX * c + offsetX),
    cleanZero(scaleY * d),
    cleanZero(scaleY * e),
    cleanZero(scaleY * f + offsetY),
  ];
}

/**
 * Normalizes Wayland (`wl_output::Transform`), ShojiWM (`OutputTransform`),
 * and Smithay (`Transform`) strings to a canonical `OutputTransformName`.
 */
export function normalizeOutputTransform(
  transform: OutputTransformInput,
): OutputTransformName {
  const canonical = TRANSFORM_ALIASES[transform];
  if (!canonical) {
    throw new RangeError(
      `Unsupported output transform: ${String(transform)}.`,
    );
  }
  return canonical;
}

/**
 * Returns a copy of the 6-element `LIBINPUT_CALIBRATION_MATRIX` for `angle`,
 * optionally combined with logical scale/offset calibration adjustments.
 */
export function getTouchCalibrationMatrix(
  angle: RotationAngle,
  adjustment?: TouchCalibrationAdjustment,
): [number, number, number, number, number, number] {
  return applyCalibrationAdjustment(ANGLE_TO_CALIBRATION_MATRIX[angle], adjustment);
}

/**
 * Returns a copy of the 6-element calibration matrix for a Wayland / Smithay
 * `OutputTransformInput` (counter-clockwise convention), optionally combined
 * with logical scale/offset calibration adjustments.
 */
export function getOutputTouchCalibrationMatrix(
  transform: OutputTransformInput,
  adjustment?: TouchCalibrationAdjustment,
): [number, number, number, number, number, number] {
  const canonical = normalizeOutputTransform(transform);
  return applyCalibrationAdjustment(TRANSFORM_TO_CALIBRATION_MATRIX[canonical], adjustment);
}

/**
 * Transforms normalized `[0, 1]` physical touch coordinates `(u, v)` according
 * to the output's Wayland / Smithay `transform` (counter-clockwise convention).
 */
export function transformTouchForOutput(
  u: number,
  v: number,
  transform: OutputTransformInput,
  adjustment?: TouchCalibrationAdjustment,
): TouchPoint {
  if (!Number.isFinite(u) || !Number.isFinite(v)) {
    throw new RangeError(
      `Touch coordinates must be finite numbers. Received u=${String(u)}, v=${String(v)}.`,
    );
  }
  const [a, b, c, d, e, f] = getOutputTouchCalibrationMatrix(transform, adjustment);
  return {
    x: cleanZero(a * u + b * v + c),
    y: cleanZero(d * u + e * v + f),
  };
}

export interface OutputTouchTarget {
  transform: OutputTransformInput;
  /** Logical output width in compositor coordinates (already reflects 90/270 swap). */
  width: number;
  /** Logical output height in compositor coordinates (already reflects 90/270 swap). */
  height: number;
  /** Optional logical output origin X in global compositor space. Defaults to `0`. */
  x?: number | undefined;
  /** Optional logical output origin Y in global compositor space. Defaults to `0`. */
  y?: number | undefined;
  /** Clamp normalized `(u, v)` to `[0, 1]` before transforming. Defaults to `false`. */
  clampNormalized?: boolean | undefined;
  /** Optional calibration adjustment applied in normalized output space. */
  calibrationAdjustment?: TouchCalibrationAdjustment | undefined;
}

export interface MappedTouchPoint {
  x: number;
  y: number;
  normalizedX: number;
  normalizedY: number;
  transform: OutputTransformName;
}

function clampUnit(value: number): number {
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

/**
 * Maps raw normalized `[0, 1]` touch coordinates `(u, v)` to logical output
 * coordinates `(x, y)` using the output's current `transform` and geometry.
 */
export function mapTouchToOutput(
  u: number,
  v: number,
  target: OutputTouchTarget,
): MappedTouchPoint {
  if (!Number.isFinite(u) || !Number.isFinite(v)) {
    throw new RangeError(
      `Touch coordinates must be finite numbers. Received u=${String(u)}, v=${String(v)}.`,
    );
  }
  const originX = target.x ?? 0;
  const originY = target.y ?? 0;
  if (!Number.isFinite(target.width) || target.width < 0) {
    throw new RangeError(
      `Output width must be a non-negative finite number. Received ${String(target.width)}.`,
    );
  }
  if (!Number.isFinite(target.height) || target.height < 0) {
    throw new RangeError(
      `Output height must be a non-negative finite number. Received ${String(target.height)}.`,
    );
  }
  if (!Number.isFinite(originX) || !Number.isFinite(originY)) {
    throw new RangeError(
      `Output origin must be finite numbers. Received x=${String(originX)}, y=${String(originY)}.`,
    );
  }

  const canonical = normalizeOutputTransform(target.transform);
  const nu = target.clampNormalized ? clampUnit(u) : u;
  const nv = target.clampNormalized ? clampUnit(v) : v;
  const normalized = transformTouchForOutput(
    nu,
    nv,
    canonical,
    target.calibrationAdjustment,
  );

  return {
    x: cleanZero(originX + normalized.x * target.width),
    y: cleanZero(originY + normalized.y * target.height),
    normalizedX: normalized.x,
    normalizedY: normalized.y,
    transform: canonical,
  };
}

export interface OutputTouchConfig extends OutputTouchTarget {}

export interface OutputTouchMapper {
  setOutput(outputName: string, config: OutputTouchConfig): void;
  setOutputTransform(outputName: string, transform: OutputTransformInput): void;
  getOutput(outputName: string): OutputTouchConfig | undefined;
  removeOutput(outputName: string): boolean;
  bindDevice(deviceId: string, outputName: string): void;
  unbindDevice(deviceId: string): boolean;
  getDeviceOutput(deviceId: string): string | undefined;
  mapForOutput(outputName: string, u: number, v: number): MappedTouchPoint;
  mapForDevice(
    deviceId: string,
    u: number,
    v: number,
  ): MappedTouchPoint & { outputName: string };
}

/**
 * Creates a dynamic per-output and per-device touch coordinate mapper for
 * ShojiWM. Tracks each output's current transform/geometry and resolves
 * bound touch devices dynamically when outputs are rotated (e.g. via `wlr-randr`).
 */
export function createOutputTouchMapper(): OutputTouchMapper {
  const outputs = new Map<string, OutputTouchConfig>();
  const deviceToOutput = new Map<string, string>();

  function assertNonEmptyName(name: string, label: string): void {
    if (typeof name !== 'string' || name.trim().length === 0) {
      throw new TypeError(`${label} must be a non-empty string.`);
    }
  }

  function setOutput(outputName: string, config: OutputTouchConfig): void {
    assertNonEmptyName(outputName, 'outputName');
    const canonical = normalizeOutputTransform(config.transform);
    if (!Number.isFinite(config.width) || config.width < 0) {
      throw new RangeError(
        `Output width must be a non-negative finite number. Received ${String(config.width)}.`,
      );
    }
    if (!Number.isFinite(config.height) || config.height < 0) {
      throw new RangeError(
        `Output height must be a non-negative finite number. Received ${String(config.height)}.`,
      );
    }
    outputs.set(outputName, {
      ...config,
      transform: canonical,
    });
  }

  function setOutputTransform(
    outputName: string,
    transform: OutputTransformInput,
  ): void {
    assertNonEmptyName(outputName, 'outputName');
    const existing = outputs.get(outputName);
    if (!existing) {
      throw new RangeError(`Unknown output: ${outputName}.`);
    }
    existing.transform = normalizeOutputTransform(transform);
  }

  function getOutput(outputName: string): OutputTouchConfig | undefined {
    const existing = outputs.get(outputName);
    return existing ? { ...existing } : undefined;
  }

  function removeOutput(outputName: string): boolean {
    return outputs.delete(outputName);
  }

  function bindDevice(deviceId: string, outputName: string): void {
    assertNonEmptyName(deviceId, 'deviceId');
    assertNonEmptyName(outputName, 'outputName');
    deviceToOutput.set(deviceId, outputName);
  }

  function unbindDevice(deviceId: string): boolean {
    return deviceToOutput.delete(deviceId);
  }

  function getDeviceOutput(deviceId: string): string | undefined {
    return deviceToOutput.get(deviceId);
  }

  function mapForOutput(
    outputName: string,
    u: number,
    v: number,
  ): MappedTouchPoint {
    const config = outputs.get(outputName);
    if (!config) {
      throw new RangeError(`Unknown output: ${outputName}.`);
    }
    return mapTouchToOutput(u, v, config);
  }

  function mapForDevice(
    deviceId: string,
    u: number,
    v: number,
  ): MappedTouchPoint & { outputName: string } {
    const outputName = deviceToOutput.get(deviceId);
    if (!outputName) {
      throw new RangeError(`Touch device is not bound to an output: ${deviceId}.`);
    }
    return {
      ...mapForOutput(outputName, u, v),
      outputName,
    };
  }

  return {
    setOutput,
    setOutputTransform,
    getOutput,
    removeOutput,
    bindDevice,
    unbindDevice,
    getDeviceOutput,
    mapForOutput,
    mapForDevice,
  };
}

/**
 * Transforms normalized `[0, 1]` physical touch coordinates for the given
 * display `RotationAngle`.
 */
export function transformTouchPoint(
  u: number,
  v: number,
  angle: RotationAngle,
): TouchPoint {
  if (!Number.isFinite(u) || !Number.isFinite(v)) {
    throw new RangeError(
      `Touch coordinates must be finite numbers. Received u=${String(u)}, v=${String(v)}.`,
    );
  }
  const [a, b, c, d, e, f] = ANGLE_TO_CALIBRATION_MATRIX[angle];
  return {
    x: a * u + b * v + c,
    y: d * u + e * v + f,
  };
}

/**
 * Formats the 6-element `LIBINPUT_CALIBRATION_MATRIX` as a space-separated string
 * suitable for udev rules or environment variables.
 */
export function formatLibinputCalibrationMatrix(
  angle: RotationAngle,
  adjustment?: TouchCalibrationAdjustment,
): string {
  return getTouchCalibrationMatrix(angle, adjustment)
    .map((n) => (Object.is(n, -0) ? 0 : Number(n.toFixed(6))))
    .join(' ');
}

export interface TouchUdevRuleOptions extends TouchCalibrationAdjustment {
  /** Input device name as reported by libinput / `/proc/bus/input/devices` (e.g. `'ELAN9008:00 04F3:2C82'`). */
  deviceName: string;
  /** Target display rotation angle. */
  angle: RotationAngle;
}

/**
 * Generates a single udev rule line applying `LIBINPUT_CALIBRATION_MATRIX`
 * to a specific touchscreen or stylus device. Pure string helper; does not write files.
 */
export function generateTouchUdevRule(options: TouchUdevRuleOptions): string {
  const { deviceName, angle, offsetX, offsetY, scaleX, scaleY } = options;
  if (typeof deviceName !== 'string' || deviceName.trim().length === 0) {
    throw new TypeError('deviceName must be a non-empty string.');
  }
  if (/["\\\r\n]/.test(deviceName)) {
    throw new RangeError('deviceName must not contain quotes, backslashes, or newlines.');
  }
  const adjustment =
    offsetX !== undefined ||
    offsetY !== undefined ||
    scaleX !== undefined ||
    scaleY !== undefined
      ? { offsetX, offsetY, scaleX, scaleY }
      : undefined;
  const matrix = formatLibinputCalibrationMatrix(angle, adjustment);
  return `ACTION=="add|change", ATTRS{name}=="${deviceName}", ENV{LIBINPUT_CALIBRATION_MATRIX}="${matrix}"`;
}

export interface TouchUdevRulesFileOptions extends TouchCalibrationAdjustment {
  deviceNames: readonly string[];
  angle: RotationAngle;
}

/**
 * Builds a complete udev rules file content for multiple touch/stylus devices.
 */
export function buildTouchUdevRulesFile(options: TouchUdevRulesFileOptions): string {
  const { deviceNames, angle, offsetX, offsetY, scaleX, scaleY } = options;
  if (!Array.isArray(deviceNames) || deviceNames.length === 0) {
    throw new TypeError('deviceNames must be a non-empty array.');
  }
  const lines = [
    '# Generated by shoji-wm-rotate',
    ...deviceNames.map((deviceName) =>
      generateTouchUdevRule({
        deviceName,
        angle,
        offsetX,
        offsetY,
        scaleX,
        scaleY,
      }),
    ),
  ];
  return `${lines.join('\n')}\n`;
}

export interface ApplyTouchUdevOptions extends TouchUdevRulesFileOptions {
  /** Target rules path. Defaults to `/run/udev/rules.d/99-shoji-rotate-touch.rules`. */
  rulesPath?: string;
  /** Whether to re-trigger udev input events (`remove` then `add`). Defaults to `true`. */
  retrigger?: boolean;
  /** Optional custom command runner for testing or non-root wrappers (e.g. sudo). */
  runCommand?: (command: string, args: readonly string[]) => { status: number | null; stderr?: string };
  /** Optional custom file writer. */
  writeRulesFile?: (path: string, content: string) => void;
}

/**
 * Best-effort runtime helper that writes `LIBINPUT_CALIBRATION_MATRIX` udev rules
 * and reloads udev. Returns `{ ok, rulesContent, error? }` without throwing so
 * compositor callers never crash on permission errors.
 */
export async function applyTouchUdevCalibration(
  options: ApplyTouchUdevOptions,
): Promise<{ ok: boolean; rulesPath: string; rulesContent: string; error?: string }> {
  const rulesPath = options.rulesPath ?? '/run/udev/rules.d/99-shoji-rotate-touch.rules';
  const rulesContent = buildTouchUdevRulesFile(options);

  try {
    if (options.writeRulesFile) {
      options.writeRulesFile(rulesPath, rulesContent);
    } else {
      const fsModule = 'node:fs';
      const pathModule = 'node:path';
      const fs = (await import(fsModule)) as {
        mkdirSync: (p: string, opts: { recursive: boolean }) => void;
        writeFileSync: (p: string, data: string, encoding: string) => void;
      };
      const path = (await import(pathModule)) as {
        dirname: (p: string) => string;
      };
      fs.mkdirSync(path.dirname(rulesPath), { recursive: true });
      fs.writeFileSync(rulesPath, rulesContent, 'utf8');
    }

    const runner =
      options.runCommand ??
      (await (async () => {
        const cpModule = 'node:child_process';
        const cp = (await import(cpModule)) as {
          spawnSync: (
            cmd: string,
            args: string[],
            opts: { encoding: string },
          ) => { status: number | null; stderr?: string };
        };
        return (command: string, args: readonly string[]) =>
          cp.spawnSync(command, [...args], { encoding: 'utf8' });
      })());

    const reload = runner('udevadm', ['control', '--reload-rules']);
    if (reload.status !== 0) {
      return {
        ok: false,
        rulesPath,
        rulesContent,
        error: reload.stderr?.trim() || `udevadm control exited with ${String(reload.status)}`,
      };
    }

    if (options.retrigger !== false) {
      for (const action of ['remove', 'add'] as const) {
        const trig = runner('udevadm', [
          'trigger',
          '--subsystem-match=input',
          `--action=${action}`,
        ]);
        if (trig.status !== 0) {
          return {
            ok: false,
            rulesPath,
            rulesContent,
            error: trig.stderr?.trim() || `udevadm trigger (${action}) exited with ${String(trig.status)}`,
          };
        }
      }
    }

    return { ok: true, rulesPath, rulesContent };
  } catch (err) {
    return {
      ok: false,
      rulesPath,
      rulesContent,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export interface SwipeDelta {
  deltaX: number;
  deltaY: number;
  totalX?: number;
  totalY?: number;
  velocityX?: number;
  velocityY?: number;
}

export interface TouchSwipeOrientationOptions {
  /**
   * Shorthand to invert both swipe axes so movement matches natural finger direction
   * when Linux/compositor defaults feel reversed. Defaults to `false`.
   */
  naturalSwipe?: boolean;
  /** Invert horizontal swipe delta (`deltaX`, `totalX`, `velocityX`). Overrides `naturalSwipe`. */
  invertHorizontal?: boolean;
  /** Invert vertical swipe delta (`deltaY`, `totalY`, `velocityY`). Overrides `naturalSwipe`. */
  invertVertical?: boolean;
  /**
   * Optional display rotation angle (`0 | 90 | 180 | 270`) to rotate swipe vectors
   * into the logical output orientation. Defaults to `0`.
   */
  angle?: RotationAngle;
}

function transformVector(
  x: number,
  y: number,
  angle: RotationAngle,
  invertX: boolean,
  invertY: boolean,
): TouchPoint {
  const sx = invertX ? -x : x;
  const sy = invertY ? -y : y;
  // Reuse the linear 2x2 rotation part [a, b; d, e] of ANGLE_TO_CALIBRATION_MATRIX.
  const [a, b, , d, e] = ANGLE_TO_CALIBRATION_MATRIX[angle];
  return {
    x: a * sx + b * sy,
    y: d * sx + e * sy,
  };
}

/**
 * Normalizes a swipe/gesture event (`deltaX`/`deltaY` and optional `totalX`/`totalY`,
 * `velocityX`/`velocityY`) according to axis inversion and display rotation options.
 * Returns a new object without mutating the input event.
 */
export function normalizeTouchSwipe<T extends SwipeDelta>(
  event: T,
  options: TouchSwipeOrientationOptions = {},
): T {
  const angle: RotationAngle = options.angle ?? 0;
  const invertX = options.invertHorizontal ?? options.naturalSwipe ?? false;
  const invertY = options.invertVertical ?? options.naturalSwipe ?? false;

  const delta = transformVector(event.deltaX, event.deltaY, angle, invertX, invertY);
  const next: T = {
    ...event,
    deltaX: delta.x,
    deltaY: delta.y,
  };

  if (typeof event.totalX === 'number' && typeof event.totalY === 'number') {
    const total = transformVector(event.totalX, event.totalY, angle, invertX, invertY);
    next.totalX = total.x;
    next.totalY = total.y;
  }

  if (typeof event.velocityX === 'number' && typeof event.velocityY === 'number') {
    const velocity = transformVector(
      event.velocityX,
      event.velocityY,
      angle,
      invertX,
      invertY,
    );
    next.velocityX = velocity.x;
    next.velocityY = velocity.y;
  }

  return next;
}
