import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ANGLE_TO_TRANSFORM,
  createDisplayRotateExtension,
  createOutputTouchMapper,
  getOutputTouchCalibrationMatrix,
  mapTouchToOutput,
  normalizeOutputTransform,
  transformTouchForOutput,
  type OutputTransformInput,
  type RotationAngle,
  type WaylandTransform,
} from '../dist/index.js';
import {
  DevicePoseDetector,
  parseMonitorSensorLine,
  startMonitorSensor,
  type SensorProcessLike,
} from '../dist/sensor.js';
import {
  ANGLE_TO_CALIBRATION_MATRIX,
  applyTouchUdevCalibration,
  buildTouchUdevRulesFile,
  formatLibinputCalibrationMatrix,
  generateTouchUdevRule,
  getTouchCalibrationMatrix,
  normalizeTouchSwipe,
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

    assert.throws(
      () =>
        createDisplayRotateExtension({
          outputName: '   ',
          applyTransform: () => {},
        }),
      TypeError,
    );

    assert.throws(
      () =>
        createDisplayRotateExtension({
          outputName: 'eDP-1',
          cooldownMs: -1,
          applyTransform: () => {},
        }),
      RangeError,
    );
  });

  it('serializes concurrent setAngle and rotateClockwise calls', async () => {
    const order: string[] = [];
    let releaseFirst: (() => void) | undefined;

    const ext = createDisplayRotateExtension({
      outputName: 'eDP-1',
      applyTransform: async (_output, transform) => {
        order.push(`start:${transform}`);
        if (transform === '90') {
          await new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
        }
        order.push(`end:${transform}`);
      },
    });

    const p1 = ext.rotateClockwise(); // 0 -> 90
    const p2 = ext.rotateClockwise(); // queued: 90 -> 180

    // Let microtask start p1
    await Promise.resolve();
    releaseFirst?.();

    assert.deepEqual(await Promise.all([p1, p2]), [true, true]);
    assert.deepEqual(order, ['start:90', 'end:90', 'start:180', 'end:180']);
    assert.equal(ext.getState().angle, 180);
  });

  it('blocks auto rotation when manually locked while allowing manual rotation', async () => {
    const calls: CallRecord[] = [];
    const ext = createDisplayRotateExtension({
      outputName: 'eDP-1',
      initialLocked: true,
      applyTransform: (outputName, transform) => {
        calls.push({ outputName, transform });
      },
    });

    assert.equal(ext.isLocked(), true);
    assert.equal(await ext.setAngle(90, { source: 'auto' }), false);
    assert.equal(ext.getState().angle, 0);
    assert.equal(calls.length, 0);

    // Manual rotation still works while locked.
    assert.equal(await ext.setAngle(180, { source: 'manual' }), true);
    assert.equal(ext.getState().angle, 180);

    ext.setLocked(false);
    assert.equal(ext.isLocked(), false);
    assert.equal(await ext.setAngle(270, { source: 'auto' }), true);
    assert.equal(ext.getState().angle, 270);
  });

  it('enforces default 700ms cooldown for consecutive auto rotations', async () => {
    let clock = 1000;
    const ext = createDisplayRotateExtension({
      outputName: 'eDP-1',
      now: () => clock,
      applyTransform: () => {},
    });

    assert.equal(await ext.setAngle(90, { source: 'auto' }), true);
    clock += 699;
    assert.equal(await ext.setAngle(270, { source: 'auto' }), false);
    assert.equal(ext.getState().angle, 90);

    clock += 1;
    assert.equal(await ext.setAngle(270, { source: 'auto' }), true);
    assert.equal(ext.getState().angle, 270);
  });

  it('invokes onError and preserves previous angle when applyTransform fails', async () => {
    const reported: Array<{ message: string; previousAngle: RotationAngle; angle: RotationAngle }> = [];
    const ext = createDisplayRotateExtension({
      outputName: 'eDP-1',
      initialAngle: 90,
      applyTransform: async () => {
        throw new Error('backend failed');
      },
      onError: (err, ctx) => {
        reported.push({
          message: err instanceof Error ? err.message : String(err),
          previousAngle: ctx.previousAngle,
          angle: ctx.angle,
        });
      },
    });

    await assert.rejects(() => ext.setAngle(270, { source: 'auto' }), /backend failed/);
    assert.equal(ext.getState().angle, 90);
    assert.deepEqual(reported, [
      { message: 'backend failed', previousAngle: 90, angle: 270 },
    ]);
  });

  it('invokes onCalibrationMatrix after successful rotation', async () => {
    const matrices: Array<{
      outputName: string;
      matrix: [number, number, number, number, number, number];
      angle: RotationAngle;
    }> = [];
    const ext = createDisplayRotateExtension({
      outputName: 'eDP-1',
      applyTransform: () => {},
      onCalibrationMatrix: (outputName, matrix, angle) => {
        matrices.push({ outputName, matrix, angle });
      },
    });

    await ext.setAngle(90);
    await ext.setAngle(90); // duplicate: should not re-emit
    await ext.setAngle(270);

    assert.deepEqual(matrices, [
      { outputName: 'eDP-1', matrix: [0, -1, 1, 1, 0, 0], angle: 90 },
      { outputName: 'eDP-1', matrix: [0, 1, 0, -1, 0, 1], angle: 270 },
    ]);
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

  it('decodes Uint8Array chunks, flushes trailing line on close, and reports non-zero exit', () => {
    const angles: RotationAngle[] = [];
    const errors: Error[] = [];
    let dataHandler: ((chunk: string | Uint8Array) => void) | undefined;
    let closeHandler: ((code: number | null) => void) | undefined;

    const fakeProc: SensorProcessLike = {
      stdout: {
        on(_event, listener) {
          dataHandler = listener;
        },
        off() {
          dataHandler = undefined;
        },
      },
      on(event, listener) {
        if (event === 'close') {
          closeHandler = listener as (code: number | null) => void;
        }
      },
      off() {},
      kill() {},
    };

    const encoder = new TextEncoder();
    const handle = startMonitorSensor({
      onAngle: (angle) => angles.push(angle),
      onError: (error) => errors.push(error),
      spawn: () => fakeProc,
    });

    dataHandler?.(encoder.encode('Accelerometer orientation changed: right-up'));
    closeHandler?.(1);

    assert.deepEqual(angles, [90]);
    assert.equal(errors.length, 1);
    assert.match(errors[0]!.message, /exited with code 1/);
    assert.equal(handle.isRunning(), false);
    handle.stop(); // idempotent after close
  });

  it('forwards non-ENOENT process errors and synchronous spawn failures to onError', () => {
    const errors: Error[] = [];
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
      onError: (err) => errors.push(err),
      spawn: () => fakeProc,
    });

    errorHandler?.(Object.assign(new Error('permission denied'), { code: 'EACCES' }));
    assert.equal(errors.length, 1);
    assert.equal(errors[0]!.message, 'permission denied');
    assert.equal(handle.isRunning(), false);

    const syncHandle = startMonitorSensor({
      onAngle: () => {},
      onError: (err) => errors.push(err),
      spawn: () => {
        throw new Error('sync spawn failure');
      },
    });
    assert.equal(errors.length, 2);
    assert.equal(errors[1]!.message, 'sync spawn failure');
    assert.equal(syncHandle.isRunning(), false);
  });
});

describe('DevicePoseDetector', () => {
  it('ignores null/NaN samples and flat/face-down deadzone', () => {
    const detector = new DevicePoseDetector({ confirmSamples: 1, flatDeadzoneDeg: 15 });
    assert.equal(detector.detect({ beta: null, gamma: 60 }), null);
    assert.equal(detector.detect({ beta: Number.NaN, gamma: 60 }), null);
    assert.equal(detector.detect({ beta: 5, gamma: -10 }), null);
    assert.equal(detector.getCurrentAngle(), 0);
  });

  it('requires confirmSamples and applies hysteresis for portrait/landscape switches', () => {
    const detector = new DevicePoseDetector({
      initialAngle: 0,
      flatDeadzoneDeg: 15,
      hysteresisDeg: 10,
      confirmSamples: 2,
    });

    // Near boundary (|gamma|-|beta| = 5 < hysteresis 10): ignored.
    assert.equal(detector.detect({ beta: 40, gamma: 45 }), null);
    // Strong right tilt: needs 2 consecutive samples.
    assert.equal(detector.detect({ beta: 10, gamma: 60 }), null);
    assert.equal(detector.detect({ beta: 10, gamma: 60 }), 90);
    assert.equal(detector.getCurrentAngle(), 90);

    // Upside-down portrait / inverted gamma.
    assert.equal(detector.detect({ beta: 10, gamma: -60 }), null);
    assert.equal(detector.detect({ beta: 10, gamma: -60 }), 270);

    // Upside-down landscape (180).
    assert.equal(detector.detect({ beta: -70, gamma: 0 }), null);
    assert.equal(detector.detect({ beta: -70, gamma: 0 }), 180);
  });

  it('supports invertGamma option', () => {
    const detector = new DevicePoseDetector({ confirmSamples: 1, invertGamma: true });
    assert.equal(detector.detect({ beta: 0, gamma: 60 }), 270);
    assert.equal(detector.detect({ beta: 0, gamma: -60 }), 90);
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

  it('rejects non-finite touch coordinates', () => {
    assert.throws(() => transformTouchPoint(Number.NaN, 0, 0), RangeError);
    assert.throws(() => transformTouchPoint(0, Number.POSITIVE_INFINITY, 90), RangeError);
  });

  it('formats LIBINPUT_CALIBRATION_MATRIX and generates udev rules', () => {
    assert.equal(formatLibinputCalibrationMatrix(0), '1 0 0 0 1 0');
    assert.equal(formatLibinputCalibrationMatrix(90), '0 -1 1 1 0 0');
    assert.equal(formatLibinputCalibrationMatrix(180), '-1 0 1 0 -1 1');
    assert.equal(formatLibinputCalibrationMatrix(270), '0 1 0 -1 0 1');

    assert.equal(
      generateTouchUdevRule({ deviceName: 'ELAN9008:00 04F3:2C82', angle: 90 }),
      'ACTION=="add|change", ATTRS{name}=="ELAN9008:00 04F3:2C82", ENV{LIBINPUT_CALIBRATION_MATRIX}="0 -1 1 1 0 0"',
    );
    assert.throws(
      () => generateTouchUdevRule({ deviceName: '   ', angle: 0 }),
      TypeError,
    );
    assert.throws(
      () => generateTouchUdevRule({ deviceName: 'bad"name', angle: 0 }),
      RangeError,
    );

    assert.deepEqual(
      getTouchCalibrationMatrix(0, { offsetY: 0.02, scaleY: 0.98 }),
      [1, 0, 0, 0, 0.98, 0.02],
    );
    assert.equal(
      generateTouchUdevRule({
        deviceName: 'ELAN9008:00 04F3:2C82',
        angle: 0,
        offsetY: 0.02,
      }),
      'ACTION=="add|change", ATTRS{name}=="ELAN9008:00 04F3:2C82", ENV{LIBINPUT_CALIBRATION_MATRIX}="1 0 0 0 1 0.02"',
    );

    const fileContent = buildTouchUdevRulesFile({
      deviceNames: ['ELAN9008:00 04F3:2C82', 'ELAN9008:00 04F3:2C82 Stylus'],
      angle: 180,
    });
    assert.match(fileContent, /ELAN9008:00 04F3:2C82"/);
    assert.match(fileContent, /ELAN9008:00 04F3:2C82 Stylus"/);
    assert.match(fileContent, /-1 0 1 0 -1 1/);
  });

  it('applies udev calibration rules gracefully when permission fails', async () => {
    const res = await applyTouchUdevCalibration({
      deviceNames: ['ELAN9008:00 04F3:2C82'],
      angle: 90,
      writeRulesFile: () => {
        throw new Error('EACCES: permission denied');
      },
    });
    assert.equal(res.ok, false);
    assert.match(res.error ?? '', /EACCES/);
  });

  it('normalizes touch swipe deltas for naturalSwipe, per-axis inversion, and rotation', () => {
    const sample = {
      deltaX: 12,
      deltaY: -8,
      totalX: 40,
      totalY: -20,
      velocityX: 100,
      velocityY: -50,
      fingers: 3,
    };

    assert.deepEqual(normalizeTouchSwipe(sample, { naturalSwipe: true }), {
      deltaX: -12,
      deltaY: 8,
      totalX: -40,
      totalY: 20,
      velocityX: -100,
      velocityY: 50,
      fingers: 3,
    });

    assert.deepEqual(
      normalizeTouchSwipe(sample, {
        naturalSwipe: true,
        invertVertical: false,
      }),
      {
        deltaX: -12,
        deltaY: -8,
        totalX: -40,
        totalY: -20,
        velocityX: -100,
        velocityY: -50,
        fingers: 3,
      },
    );

    assert.deepEqual(
      normalizeTouchSwipe(
        { deltaX: 10, deltaY: 5 },
        { angle: 90 },
      ),
      { deltaX: -5, deltaY: 10 },
    );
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
    assert.equal(
      buildOskInstallCommand('dnf', {
        binary: 'custom-osk',
        archPackage: 'custom-arch',
        debianPackage: 'custom-deb',
        fedoraPackage: 'custom-fedora',
      }).display,
      'sudo dnf install custom-fedora',
    );
  });

  it('returns the first matching OSK candidate in priority order', () => {
    assert.deepEqual(
      detectInstalledOsk(
        OSK_CANDIDATES,
        (bin) => bin === 'onboard' || bin === 'wvkbd',
      ),
      { installed: true, foundBinary: 'wvkbd' },
    );
  });
});

function assertPointClose(
  actual: { x: number; y: number },
  expected: { x: number; y: number },
  epsilon = 1e-12,
): void {
  assert.ok(
    Math.abs(actual.x - expected.x) <= epsilon &&
      Math.abs(actual.y - expected.y) <= epsilon,
    `Expected (${expected.x}, ${expected.y}), received (${actual.x}, ${actual.y})`,
  );
}

describe('output transform touch mapping (ShojiWM)', () => {
  it('normalizes Wayland, ShojiWM, and Smithay transform aliases', () => {
    const cases: Array<[OutputTransformInput, string]> = [
      ['normal', 'normal'],
      ['Normal', 'normal'],
      ['90', '90'],
      ['_90', '90'],
      ['rotate-90', '90'],
      ['180', '180'],
      ['_180', '180'],
      ['rotate-180', '180'],
      ['270', '270'],
      ['_270', '270'],
      ['rotate-270', '270'],
      ['flipped', 'flipped'],
      ['Flipped', 'flipped'],
      ['flipped-90', 'flipped-90'],
      ['Flipped90', 'flipped-90'],
      ['flipped-rotate-90', 'flipped-90'],
      ['flipped-180', 'flipped-180'],
      ['Flipped180', 'flipped-180'],
      ['flipped-rotate-180', 'flipped-180'],
      ['flipped-270', 'flipped-270'],
      ['Flipped270', 'flipped-270'],
      ['flipped-rotate-270', 'flipped-270'],
    ];

    for (const [input, expected] of cases) {
      assert.equal(normalizeOutputTransform(input), expected);
    }

    assert.throws(
      () => normalizeOutputTransform('invalid' as OutputTransformInput),
      RangeError,
    );
  });

  it('transforms normalized coordinates across all 8 Transform variants', () => {
    const expectedByTransform: Array<{
      transform: OutputTransformInput;
      p00: { x: number; y: number };
      p10: { x: number; y: number };
      p28: { x: number; y: number };
    }> = [
      {
        transform: 'Normal',
        p00: { x: 0.0, y: 0.0 },
        p10: { x: 1.0, y: 0.0 },
        p28: { x: 0.2, y: 0.8 },
      },
      {
        transform: '_90',
        p00: { x: 0.0, y: 1.0 },
        p10: { x: 0.0, y: 0.0 },
        p28: { x: 0.8, y: 0.8 },
      },
      {
        transform: '_180',
        p00: { x: 1.0, y: 1.0 },
        p10: { x: 0.0, y: 1.0 },
        p28: { x: 0.8, y: 0.2 },
      },
      {
        transform: '_270',
        p00: { x: 1.0, y: 0.0 },
        p10: { x: 1.0, y: 1.0 },
        p28: { x: 0.2, y: 0.2 },
      },
      {
        transform: 'Flipped',
        p00: { x: 1.0, y: 0.0 },
        p10: { x: 0.0, y: 0.0 },
        p28: { x: 0.8, y: 0.8 },
      },
      {
        transform: 'Flipped90',
        p00: { x: 0.0, y: 0.0 },
        p10: { x: 0.0, y: 1.0 },
        p28: { x: 0.8, y: 0.2 },
      },
      {
        transform: 'Flipped180',
        p00: { x: 0.0, y: 1.0 },
        p10: { x: 1.0, y: 1.0 },
        p28: { x: 0.2, y: 0.2 },
      },
      {
        transform: 'Flipped270',
        p00: { x: 1.0, y: 1.0 },
        p10: { x: 1.0, y: 0.0 },
        p28: { x: 0.2, y: 0.8 },
      },
    ];

    for (const tc of expectedByTransform) {
      assertPointClose(transformTouchForOutput(0.0, 0.0, tc.transform), tc.p00);
      assertPointClose(transformTouchForOutput(1.0, 0.0, tc.transform), tc.p10);
      assertPointClose(transformTouchForOutput(0.2, 0.8, tc.transform), tc.p28);
    }

    assert.deepEqual(getOutputTouchCalibrationMatrix('rotate-90'), [0, 1, 0, -1, 0, 1]);
    assert.throws(() => transformTouchForOutput(Number.NaN, 0, 'normal'), RangeError);
  });

  it('maps normalized touch coordinates to logical output geometry', () => {
    const mapped = mapTouchToOutput(1.0, 0.0, {
      transform: 'rotate-90',
      width: 1080,
      height: 1920,
      x: 1920,
      y: 0,
    });
    assert.equal(mapped.transform, '90');
    assert.equal(mapped.normalizedX, 0);
    assert.equal(mapped.normalizedY, 0);
    assert.equal(mapped.x, 1920);
    assert.equal(mapped.y, 0);

    const clamped = mapTouchToOutput(-0.25, 1.5, {
      transform: 'normal',
      width: 1920,
      height: 1080,
      clampNormalized: true,
    });
    assert.equal(clamped.x, 0);
    assert.equal(clamped.y, 1080);

    assert.throws(
      () => mapTouchToOutput(0.5, 0.5, { transform: 'normal', width: -1, height: 1080 }),
      RangeError,
    );
  });

  it('tracks dynamic output rotations and bound touch devices', () => {
    const mapper = createOutputTouchMapper();
    mapper.setOutput('eDP-1', {
      transform: 'normal',
      width: 1920,
      height: 1080,
    });
    mapper.bindDevice('ELAN9008:00 04F3:2C82', 'eDP-1');

    const before = mapper.mapForDevice('ELAN9008:00 04F3:2C82', 1.0, 0.0);
    assert.equal(before.outputName, 'eDP-1');
    assert.equal(before.x, 1920);
    assert.equal(before.y, 0);

    // Rotate output dynamically (e.g. via wlr-randr or compositor config)
    mapper.setOutput('eDP-1', {
      transform: '_90',
      width: 1080,
      height: 1920,
    });
    const after = mapper.mapForDevice('ELAN9008:00 04F3:2C82', 1.0, 0.0);
    assert.equal(after.transform, '90');
    assert.equal(after.x, 0);
    assert.equal(after.y, 0);

    mapper.setOutputTransform('eDP-1', 'rotate-180');
    const flipped180 = mapper.mapForOutput('eDP-1', 0.0, 0.0);
    assert.equal(flipped180.transform, '180');
    assert.equal(flipped180.x, 1080);
    assert.equal(flipped180.y, 1920);

    assert.throws(() => mapper.mapForDevice('unknown-device', 0, 0), RangeError);
    assert.throws(() => mapper.setOutputTransform('HDMI-A-1', '90'), RangeError);
  });
});
