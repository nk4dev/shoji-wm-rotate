export type RotationAngle = 0 | 90 | 180 | 270;

export type WaylandTransform = 'normal' | '90' | '180' | '270';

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

export interface RotateExtensionOptions {
  outputName: string;
  applyTransform: ApplyTransformFn;
  initialAngle?: RotationAngle;
}

export interface RotateState {
  angle: RotationAngle;
  transform: WaylandTransform;
  isPortrait: boolean;
}

export interface DisplayRotateExtension {
  setAngle(angle: RotationAngle): Promise<boolean>;
  rotateClockwise(): Promise<boolean>;
  rotateCounterClockwise(): Promise<boolean>;
  getState(): RotateState;
}
