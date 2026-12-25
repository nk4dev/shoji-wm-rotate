import {
  ANGLE_TO_TRANSFORM,
  type ApplyTransformFn,
  type CalibrationMatrix,
  type CalibrationMatrixHandler,
  type DisplayRotateExtension,
  type OutputTransformInput,
  type OutputTransformName,
  type RotateErrorContext,
  type RotateErrorHandler,
  type RotateExtensionOptions,
  type RotateState,
  type RotationAngle,
  type RotationSource,
  type SetAngleOptions,
  type TouchCalibrationAdjustment,
  type WaylandTransform,
} from './types.js';
import {
  TRANSFORM_TO_CALIBRATION_MATRIX,
  createOutputTouchMapper,
  getOutputTouchCalibrationMatrix,
  getTouchCalibrationMatrix,
  mapTouchToOutput,
  normalizeOutputTransform,
  transformTouchForOutput,
  type MappedTouchPoint,
  type OutputTouchConfig,
  type OutputTouchMapper,
  type OutputTouchTarget,
} from './touch.js';

export {
  ANGLE_TO_TRANSFORM,
  TRANSFORM_TO_CALIBRATION_MATRIX,
  createOutputTouchMapper,
  getOutputTouchCalibrationMatrix,
  mapTouchToOutput,
  normalizeOutputTransform,
  transformTouchForOutput,
  type ApplyTransformFn,
  type CalibrationMatrix,
  type CalibrationMatrixHandler,
  type DisplayRotateExtension,
  type MappedTouchPoint,
  type OutputTouchConfig,
  type OutputTouchMapper,
  type OutputTouchTarget,
  type OutputTransformInput,
  type OutputTransformName,
  type RotateErrorContext,
  type RotateErrorHandler,
  type RotateExtensionOptions,
  type RotateState,
  type RotationAngle,
  type RotationSource,
  type SetAngleOptions,
  type TouchCalibrationAdjustment,
  type WaylandTransform,
};

const VALID_ANGLES: ReadonlySet<number> = new Set([0, 90, 180, 270]);
const DEFAULT_COOLDOWN_MS = 700;

function assertValidAngle(angle: number): asserts angle is RotationAngle {
  if (!VALID_ANGLES.has(angle)) {
    throw new RangeError(
      `Invalid rotation angle: ${String(angle)}. Expected one of 0, 90, 180, 270.`,
    );
  }
}

function advanceAngle(current: RotationAngle, delta: 90 | 270): RotationAngle {
  const next = (current + delta) % 360;
  assertValidAngle(next);
  return next;
}

function createState(angle: RotationAngle): RotateState {
  return {
    angle,
    transform: ANGLE_TO_TRANSFORM[angle],
    isPortrait: angle === 90 || angle === 270,
  };
}

export function createDisplayRotateExtension(
  options: RotateExtensionOptions,
): DisplayRotateExtension {
  const {
    outputName,
    applyTransform,
    initialAngle = 0,
    initialLocked = false,
    cooldownMs = DEFAULT_COOLDOWN_MS,
    now = Date.now,
    onError,
    onCalibrationMatrix,
    calibrationAdjustment,
  } = options;

  if (typeof outputName !== 'string' || outputName.trim().length === 0) {
    throw new TypeError('outputName must be a non-empty string.');
  }

  if (typeof applyTransform !== 'function') {
    throw new TypeError('applyTransform must be a function.');
  }

  if (!Number.isFinite(cooldownMs) || cooldownMs < 0) {
    throw new RangeError('cooldownMs must be a non-negative finite number.');
  }

  assertValidAngle(initialAngle);

  let currentAngle: RotationAngle = initialAngle;
  let lockedByUser: boolean = Boolean(initialLocked);
  let lastAutoApplyAt: number | null = null;
  let queue: Promise<void> = Promise.resolve();

  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = queue.then(task, task);
    queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async function applyAngleInternal(
    angle: RotationAngle,
    source: RotationSource,
  ): Promise<boolean> {
    assertValidAngle(angle);

    if (source === 'auto') {
      if (lockedByUser) {
        return false;
      }
      const timestamp = now();
      if (lastAutoApplyAt !== null && timestamp - lastAutoApplyAt < cooldownMs) {
        return false;
      }
    }

    if (angle === currentAngle) {
      return false;
    }

    const previousAngle = currentAngle;
    const transform = ANGLE_TO_TRANSFORM[angle];

    try {
      await applyTransform(outputName, transform);
    } catch (error) {
      currentAngle = previousAngle;
      onError?.(error, {
        outputName,
        angle,
        previousAngle,
        transform,
        source,
      });
      throw error;
    }

    currentAngle = angle;
    if (source === 'auto') {
      lastAutoApplyAt = now();
    }
    if (onCalibrationMatrix) {
      await onCalibrationMatrix(
        outputName,
        getTouchCalibrationMatrix(angle, calibrationAdjustment),
        angle,
      );
    }
    return true;
  }

  function setAngle(
    angle: RotationAngle,
    angleOptions?: SetAngleOptions,
  ): Promise<boolean> {
    const source: RotationSource = angleOptions?.source ?? 'manual';
    return enqueue(() => applyAngleInternal(angle, source));
  }

  function rotateClockwise(): Promise<boolean> {
    return enqueue(() => applyAngleInternal(advanceAngle(currentAngle, 90), 'manual'));
  }

  function rotateCounterClockwise(): Promise<boolean> {
    return enqueue(() => applyAngleInternal(advanceAngle(currentAngle, 270), 'manual'));
  }

  function getState(): RotateState {
    return createState(currentAngle);
  }

  function setLocked(locked: boolean): void {
    lockedByUser = Boolean(locked);
  }

  function isLocked(): boolean {
    return lockedByUser;
  }

  return {
    setAngle,
    rotateClockwise,
    rotateCounterClockwise,
    getState,
    setLocked,
    isLocked,
  };
}
