import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ANGLE_TO_TRANSFORM,
  createDisplayRotateExtension,
  type RotationAngle,
  type WaylandTransform,
} from '../dist/index.js';
import {
  parseMonitorSensorLine,
  startMonitorSensor,
  type SensorProcessLike,
} from '../dist/sensor.js';
import {
  ANGLE_TO_CALIBRATION_MATRIX,
  getTouchCalibrationMatrix,
  transformTouchPoint,
} from '../dist/touch.js';
import {
  OSK_CANDIDATES,
  buildOskInstallCommand,
  detectInstalledOsk,
} from '../dist/osk.js';

interface CallRecord {
  outputName: string;
  transform: WaylandTransform;
}

describe('ANGLE_TO_TRANSFORM', () => {
  it('maps all rotation angles to Wayland transforms', () => {
    assert.deepEqual(ANGLE_TO_TRANSFORM, {
      0: 'normal',
      90: '90',
      180: '180',
      270: '270',
    });
  });
});

describe('createDisplayRotateExtension', () => {
  it('cycles clockwise 0 -> 90 -> 180 -> 270 -> 0', async () => {
    const calls: CallRecord[] = [];
    const ext = createDisplayRotateExtension({
      outputName: 'eDP-1',
      applyTransform: (outputName, transform) => {
        calls.push({ outputName, transform });
      },
    });

    assert.deepEqual(ext.getState(), {
      angle: 0,
      transform: 'normal',
      isPortrait: false,
    });

    const expected: Array<{ angle: RotationAngle; transform: WaylandTransform; isPortrait: boolean }> = [
      { angle: 90, transform: '90', isPortrait: true },
      { angle: 180, transform: '180', isPortrait: false },
      { angle: 270, transform: '270', isPortrait: true },
      { angle: 0, transform: 'normal', isPortrait: false },
    ];

    for (const step of expected) {
      const changed = await ext.rotateClockwise();
      assert.equal(changed, true);
      assert.deepEqual(ext.getState(), step);
    }

    assert.deepEqual(calls, [
      { outputName: 'eDP-1', transform: '90' },
      { outputName: 'eDP-1', transform: '180' },
      { outputName: 'eDP-1', transform: '270' },
      { outputName: 'eDP-1', transform: 'normal' },
    ]);
  });

  it('cycles counter-clockwise 0 -> 270 -> 180 -> 90 -> 0', async () => {
    const calls: CallRecord[] = [];
    const ext = createDisplayRotateExtension({
      outputName: 'DP-1',
      applyTransform: (outputName, transform) => {
        calls.push({ outputName, transform });
      },
    });

    const expected: Array<{ angle: RotationAngle; transform: WaylandTransform; isPortrait: boolean }> = [
      { angle: 270, transform: '270', isPortrait: true },
      { angle: 180, transform: '180', isPortrait: false },
      { angle: 90, transform: '90', isPortrait: true },
      { angle: 0, transform: 'normal', isPortrait: false },
    ];

    for (const step of expected) {
      const changed = await ext.rotateCounterClockwise();
      assert.equal(changed, true);
      assert.deepEqual(ext.getState(), step);
    }

    assert.deepEqual(calls, [
      { outputName: 'DP-1', transform: '270' },
      { outputName: 'DP-1', transform: '180' },
      { outputName: 'DP-1', transform: '90' },
      { outputName: 'DP-1', transform: 'normal' },
    ]);
  });

  it('deduplicates consecutive identical angles without invoking applyTransform', async () => {
    let callCount = 0;
    const ext = createDisplayRotateExtension({
      outputName: 'eDP-1',
      initialAngle: 0,
      applyTransform: () => {
        callCount += 1;
      },
    });

    assert.equal(await ext.setAngle(0), false);
    assert.equal(callCount, 0);

    assert.equal(await ext.setAngle(90), true);
    assert.equal(callCount, 1);

    assert.equal(await ext.setAngle(90), false);
    assert.equal(callCount, 1);
  });

  it('reports isPortrait as true only for 90 and 270', async () => {
    const ext = createDisplayRotateExtension({
      outputName: 'eDP-1',
      applyTransform: () => {},
    });

    assert.equal(ext.getState().isPortrait, false);
    await ext.setAngle(90);
    assert.equal(ext.getState().isPortrait, true);
    await ext.setAngle(180);
    assert.equal(ext.getState().isPortrait, false);
    await ext.setAngle(270);
    assert.equal(ext.getState().isPortrait, true);
    await ext.setAngle(0);
    assert.equal(ext.getState().isPortrait, false);
  });

  it('surfaces async rejection without corrupting state', async () => {
    let shouldFail = true;
    const ext = createDisplayRotateExtension({
      outputName: 'eDP-1',
      initialAngle: 90,
      applyTransform: async () => {
        if (shouldFail) {
          throw new Error('compositor rejected transform');
        }
      },
    });

    await assert.rejects(() => ext.setAngle(180), /compositor rejected transform/);
    assert.deepEqual(ext.getState(), {
      angle: 90,
      transform: '90',
      isPortrait: true,
    });

    shouldFail = false;
    assert.equal(await ext.setAngle(180), true);
    assert.deepEqual(ext.getState(), {
      angle: 180,
      transform: '180',
      isPortrait: false,
    });
  });

  it('surfaces synchronous errors without corrupting state', async () => {
    const ext = createDisplayRotateExtension({
      outputName: 'eDP-1',
      applyTransform: () => {
        throw new Error('sync boom');
      },
    });

    await assert.rejects(() => ext.rotateClockwise(), /sync boom/);
    assert.deepEqual(ext.getState(), {
      angle: 0,
      transform: 'normal',
      isPortrait: false,
    });
  });

  it('validates options and angles', async () => {
    assert.throws(
      () =>
        createDisplayRotateExtension({
          outputName: '',
          applyTransform: () => {},
        }),
      TypeError,
    );

    const ext = createDisplayRotateExtension({
      outputName: 'eDP-1',
      applyTransform: () => {},
    });

    await assert.rejects(
      () => ext.setAngle(45 as RotationAngle),
      RangeError,
    );
  });
});

describe('sensor helper', () => {
  it('parses monitor-sensor orientation lines', () => {
    assert.equal(parseMonitorSensorLine('=== Has accelerometer (orientation: normal)'), 0);
    assert.equal(parseMonitorSensorLine('    Accelerometer orientation changed: right-up'), 90);
    assert.equal(parseMonitorSensorLine('    Accelerometer orientation changed: bottom-up'), 180);
    assert.equal(parseMonitorSensorLine('    Accelerometer orientation changed: left-up'), 270);
    assert.equal(parseMonitorSensorLine('    Accelerometer orientation changed: undefined'), null);
    assert.equal(parseMonitorSensorLine('Waiting for iio-sensor-proxy to appear'), null);
  });

  it('emits parsed angles from chunked stdout and stops cleanly', () => {
    const angles: RotationAngle[] = [];
    let dataHandler: ((chunk: string | Uint8Array) => void) | undefined;
    let killed = false;

    const fakeProc: SensorProcessLike = {
      stdout: {
        on(_event, listener) {
          dataHandler = listener;
        },
        off() {
          dataHandler = undefined;
        },
      },
      on() {},
      off() {},
      kill() {
        killed = true;
      },
    };

    const handle = startMonitorSensor({
      onAngle: (angle) => angles.push(angle),
      spawn: () => fakeProc,
    });

    assert.equal(handle.isRunning(), true);
    dataHandler?.('Accelerometer orientation ');
    dataHandler?.('changed: left-up\nAccelerometer orientation changed: normal\n');
    assert.deepEqual(angles, [270, 0]);

    handle.stop();
    handle.stop(); // idempotent
    assert.equal(killed, true);
    assert.equal(handle.isRunning(), false);
  });

  it('handles missing binary (ENOENT) gracefully without throwing', () => {
    let missingCalled = false;
    let errorHandler: ((err: Error & { code?: string }) => void) | undefined;

    const fakeProc: SensorProcessLike = {
      on(event, listener) {
        if (event === 'error') {
          errorHandler = listener as (err: Error & { code?: string }) => void;
        }
      },
      kill() {},
    };

    const handle = startMonitorSensor({
      onAngle: () => {},
      onMissing: () => {
        missingCalled = true;
      },
      spawn: () => fakeProc,
    });

    const enoent = Object.assign(new Error('spawn monitor-sensor ENOENT'), {
      code: 'ENOENT',
    });
    errorHandler?.(enoent);

    assert.equal(missingCalled, true);
    assert.equal(handle.isRunning(), false);
  });
});

describe('touch helper', () => {
  it('returns defensive copies of libinput calibration matrices', () => {
    assert.deepEqual(ANGLE_TO_CALIBRATION_MATRIX[0], [1, 0, 0, 0, 1, 0]);
    assert.deepEqual(ANGLE_TO_CALIBRATION_MATRIX[90], [0, -1, 1, 1, 0, 0]);
    assert.deepEqual(ANGLE_TO_CALIBRATION_MATRIX[180], [-1, 0, 1, 0, -1, 1]);
    assert.deepEqual(ANGLE_TO_CALIBRATION_MATRIX[270], [0, 1, 0, -1, 0, 1]);

    const copy = getTouchCalibrationMatrix(90);
    copy[0] = 999;
    assert.deepEqual(ANGLE_TO_CALIBRATION_MATRIX[90], [0, -1, 1, 1, 0, 0]);
  });

  it('transforms normalized touch coordinates across all rotation angles', () => {
    assert.deepEqual(transformTouchPoint(0, 0, 0), { x: 0, y: 0 });
    assert.deepEqual(transformTouchPoint(0, 0, 90), { x: 1, y: 0 });
    assert.deepEqual(transformTouchPoint(0, 1, 90), { x: 0, y: 0 });
    assert.deepEqual(transformTouchPoint(0, 0, 180), { x: 1, y: 1 });
    assert.deepEqual(transformTouchPoint(1, 0, 270), { x: 0, y: 0 });
    assert.deepEqual(transformTouchPoint(0, 0, 270), { x: 0, y: 1 });
  });
});

describe('OSK helper', () => {
  it('detects installed OSK candidates in order', () => {
    assert.deepEqual(
      detectInstalledOsk(OSK_CANDIDATES, (bin) => bin === 'squeekboard'),
      { installed: true, foundBinary: 'squeekboard' },
    );
    assert.deepEqual(
      detectInstalledOsk(OSK_CANDIDATES, () => false),
      { installed: false, foundBinary: null },
    );
  });

  it('builds install commands for supported package managers', () => {
    assert.equal(buildOskInstallCommand('pacman').display, 'sudo pacman -S wvkbd');
    assert.equal(buildOskInstallCommand('apt').display, 'sudo apt install wvkbd');
    assert.equal(buildOskInstallCommand('dnf').display, 'sudo dnf install wvkbd');
  });
});
