import {
  ANGLE_TO_TRANSFORM,
  type ApplyTransformFn,
  type DisplayRotateExtension,
  type RotateExtensionOptions,
  type RotateState,
  type RotationAngle,
  type WaylandTransform,
} from './types.js';

export {
  ANGLE_TO_TRANSFORM,
  type ApplyTransformFn,
  type DisplayRotateExtension,
  type RotateExtensionOptions,
  type RotateState,
  type RotationAngle,
  type WaylandTransform,
};

const VALID_ANGLES: ReadonlySet<number> = new Set([0, 90, 180, 270]);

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
  const { outputName, applyTransform, initialAngle = 0 } = options;

  if (typeof outputName !== 'string' || outputName.trim().length === 0) {
    throw new TypeError('outputName must be a non-empty string.');
  }

  if (typeof applyTransform !== 'function') {
    throw new TypeError('applyTransform must be a function.');
  }

  assertValidAngle(initialAngle);

  let currentAngle: RotationAngle = initialAngle;

  async function setAngle(angle: RotationAngle): Promise<boolean> {
    assertValidAngle(angle);

    if (angle === currentAngle) {
      return false;
    }

    const transform = ANGLE_TO_TRANSFORM[angle];
    await applyTransform(outputName, transform);
    currentAngle = angle;
    return true;
  }

  function rotateClockwise(): Promise<boolean> {
    return setAngle(advanceAngle(currentAngle, 90));
  }

  function rotateCounterClockwise(): Promise<boolean> {
    return setAngle(advanceAngle(currentAngle, 270));
  }

  function getState(): RotateState {
    return createState(currentAngle);
  }

  return {
    setAngle,
    rotateClockwise,
    rotateCounterClockwise,
    getState,
  };
}
