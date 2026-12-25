export type RotationAngle = 0 | 90 | 180 | 270;

export type WaylandTransform = 'normal' | '90' | '180' | '270';

/**
 * Canonical Wayland / Smithay output transform identifiers (counter-clockwise convention).
 */
export type OutputTransformName =
  | 'normal'
  | '90'
  | '180'
  | '270'
  | 'flipped'
  | 'flipped-90'
  | 'flipped-180'
  | 'flipped-270';

/**
 * Accepted transform representations from Wayland (`wl_output::Transform`),
 * ShojiWM (`OutputTransform`), and Smithay (`Transform`).
 */
export type OutputTransformInput =
  | OutputTransformName
  | 'rotate-90'
  | 'rotate-180'
  | 'rotate-270'
  | 'flipped-rotate-90'
  | 'flipped-rotate-180'
  | 'flipped-rotate-270'
  | 'Normal'
  | '_90'
  | '_180'
  | '_270'
  | 'Flipped'
  | 'Flipped90'
  | 'Flipped180'
  | 'Flipped270';

export const ANGLE_TO_TRANSFORM: Readonly<Record<RotationAngle, WaylandTransform>> = {
  0: 'normal',
  90: '90',
  180: '180',
  270: '270',
};

export type ApplyTransformFn = (
  outputName: string,
  transform: WaylandTransform,
) => void | Promise<void>;

export type RotationSource = 'manual' | 'auto';

export interface SetAngleOptions {
  /** Origin of the rotation request. Defaults to `'manual'`. */
  source?: RotationSource;
}

export interface RotateErrorContext {
  outputName: string;
  angle: RotationAngle;
  previousAngle: RotationAngle;
  transform: WaylandTransform;
  source: RotationSource;
}

export type RotateErrorHandler = (
  error: unknown,
  context: RotateErrorContext,
) => void;

export type CalibrationMatrix = readonly [number, number, number, number, number, number];

export type CalibrationMatrixHandler = (
  outputName: string,
  matrix: [number, number, number, number, number, number],
  angle: RotationAngle,
) => void | Promise<void>;

export interface TouchCalibrationAdjustment {
  offsetX?: number | undefined;
  offsetY?: number | undefined;
  scaleX?: number | undefined;
  scaleY?: number | undefined;
}

export interface RotateExtensionOptions {
  outputName: string;
  applyTransform: ApplyTransformFn;
  initialAngle?: RotationAngle;
  /** Initial manual lock state. When `true`, automatic rotations are ignored. Defaults to `false`. */
  initialLocked?: boolean;
  /** Minimum interval in milliseconds between consecutive automatic rotations. Defaults to `700`. */
  cooldownMs?: number;
  /** Clock function used for cooldown checks. Defaults to `Date.now`. */
  now?: () => number;
  /** Optional callback invoked when `applyTransform` throws or rejects. */
  onError?: RotateErrorHandler;
  /** Optional callback invoked with the corresponding `LIBINPUT_CALIBRATION_MATRIX` after each successful rotation. */
  onCalibrationMatrix?: CalibrationMatrixHandler;
  /** Optional touch calibration offset/scale adjustment combined with rotation matrices. */
  calibrationAdjustment?: TouchCalibrationAdjustment;
}

export interface RotateState {
  angle: RotationAngle;
  transform: WaylandTransform;
  isPortrait: boolean;
}

export interface DisplayRotateExtension {
  setAngle(angle: RotationAngle, options?: SetAngleOptions): Promise<boolean>;
  rotateClockwise(): Promise<boolean>;
  rotateCounterClockwise(): Promise<boolean>;
  getState(): RotateState;
  setLocked(locked: boolean): void;
  isLocked(): boolean;
}
