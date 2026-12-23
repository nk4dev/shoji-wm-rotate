import type { RotationAngle } from './types.js';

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
 * Returns a copy of the 6-element `LIBINPUT_CALIBRATION_MATRIX` for `angle`.
 */
export function getTouchCalibrationMatrix(angle: RotationAngle): [
  number,
  number,
  number,
  number,
  number,
  number,
] {
  const matrix = ANGLE_TO_CALIBRATION_MATRIX[angle];
  return [matrix[0], matrix[1], matrix[2], matrix[3], matrix[4], matrix[5]];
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
export function formatLibinputCalibrationMatrix(angle: RotationAngle): string {
  return ANGLE_TO_CALIBRATION_MATRIX[angle].join(' ');
}

export interface TouchUdevRuleOptions {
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
  const { deviceName, angle } = options;
  if (typeof deviceName !== 'string' || deviceName.trim().length === 0) {
    throw new TypeError('deviceName must be a non-empty string.');
  }
  if (/["\\\r\n]/.test(deviceName)) {
    throw new RangeError('deviceName must not contain quotes, backslashes, or newlines.');
  }
  const matrix = formatLibinputCalibrationMatrix(angle);
  return `ACTION=="add|change", ATTRS{name}=="${deviceName}", ENV{LIBINPUT_CALIBRATION_MATRIX}="${matrix}"`;
}
