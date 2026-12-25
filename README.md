# shoji-wm-rotate

Non-destructive display rotation extension for **ShojiWM**.

`shoji-wm-rotate` manages display rotation state (`0`, `90`, `180`, `270` degrees) and delegates the actual Wayland output transform through an injected `applyTransform(outputName, transform)` callback. It has **no mandatory runtime dependencies**, does **not** hardcode external binaries like `wlr-randr`, and does **not** modify system-wide Wayland configs, systemd units, or background services.

## Features

- Safe rotation state management (`setAngle`, `rotateClockwise`, `rotateCounterClockwise`, `getState`, `setLocked`, `isLocked`).
- Serializes concurrent async rotation calls and enforces an optional auto-rotation cooldown (default `700ms`).
- Deduplicates consecutive identical angles so `applyTransform` is not called redundantly.
- Keeps state consistent (rolls back to previous angle) and invokes `onError` if `applyTransform` throws or rejects.
- Strict TypeScript types and ESM exports (`shoji-wm-rotate`, `shoji-wm-rotate/sensor`, `shoji-wm-rotate/touch`, `shoji-wm-rotate/osk`).
- Optional `monitor-sensor` stdout helper and pure `DevicePoseDetector` isolated in `src/sensor.ts` with graceful missing-binary handling.

## Installation (Local / Debug)

This package is **not yet published to npm**. Install it from a local clone for development and debugging:

```bash
git clone https://github.com/nk4dev/shoji-wm-rotate.git
cd shoji-wm-rotate
npm run build
```

Then install it into your ShojiWM config directory (e.g. `~/.config/shojiwm`) from the local path:

```bash
cd ~/.config/shojiwm
SHOJI_ROTATE_SKIP_OSK_CHECK=1 npm install /path/to/shoji-wm-rotate
```

Or copy the built package directly to your local `node_modules` directory:

```bash
mkdir -p ~/.local/lib/node_modules/shoji-wm-rotate
cp -r dist scripts package.json README.md LICENSE ~/.local/lib/node_modules/shoji-wm-rotate/
```

When you update the source code, rebuild with `npm run build` and re-copy or reinstall.

## Usage with ShojiWM

```ts
import { createDisplayRotateExtension } from 'shoji-wm-rotate';

const rotate = createDisplayRotateExtension({
  outputName: 'eDP-1',
  initialAngle: 0,
  async applyTransform(outputName, transform) {
    // Call ShojiWM's native output transform API here.
    await shoji.outputs.setTransform(outputName, transform);
  },
});

// Example keybinds
shoji.keybind.add('Super+Shift+R', async () => {
  await rotate.rotateClockwise();
});

shoji.keybind.add('Super+Ctrl+Shift+R', async () => {
  await rotate.rotateCounterClockwise();
});

// Example optional bar button
const barButton = {
  label: () => `${rotate.getState().angle}°`,
  onClick: async () => {
    await rotate.rotateClockwise();
  },
};
```

### ShojiWM Embedded Runtime Notes

When integrating into `~/.config/shojiwm/src/index.tsx`:

1. **Use a relative import path:** ShojiWM's embedded Deno/V8 runtime resolves hardcoded specifiers (such as `shoji_wm` and `shoji_wm/types`) and relative file paths, not arbitrary bare `node_modules/` package names.
   ```ts
   import {
     createDisplayRotateExtension,
     type WaylandTransform,
   } from '../node_modules/shoji-wm-rotate/dist/index.js';
   ```
2. **Map `WaylandTransform` to ShojiWM's `OutputTransform`:** ShojiWM expects `'normal' | 'rotate-90' | 'rotate-180' | 'rotate-270'` (exported from `shoji_wm/types`), whereas `shoji-wm-rotate` outputs `'normal' | '90' | '180' | '270'`.
   ```ts
   import type { OutputTransform } from 'shoji_wm/types';

   const TO_OUTPUT_TRANSFORM: Record<WaylandTransform, OutputTransform> = {
     normal: 'normal',
     '90': 'rotate-90',
     '180': 'rotate-180',
     '270': 'rotate-270',
   };
   ```
3. **Avoid `Super+Shift+R`:** ShojiWM uses `Super+Shift+R` for config hot reload by default, so bind rotation to non-conflicting keys (for example `Super+Alt+R` / `Super+Ctrl+Alt+R`).

### API Reference

#### `createDisplayRotateExtension(options)`

Options:
- `outputName`: Name of the Wayland output (e.g. `'eDP-1'`).
- `applyTransform(outputName, transform)`: Callback invoked when the rotation angle changes (`transform` is `'normal' | '90' | '180' | '270'`).
- `initialAngle` (optional): Initial angle (`0 | 90 | 180 | 270`, defaults to `0`).
- `initialLocked` (optional): Initial manual lock state (`boolean`, defaults to `false`).
- `cooldownMs` (optional): Minimum interval in milliseconds between consecutive `source: 'auto'` rotations (defaults to `700`).
- `now` (optional): Clock function returning milliseconds for cooldown checks (defaults to `Date.now`).
- `onError` (optional): Callback `(error, context)` invoked when `applyTransform` throws or rejects before the error is re-thrown.

Returned methods:
- `setAngle(angle, options?)`: Applies the given angle if it differs from the current angle. `options.source` is `'manual'` (default) or `'auto'`. When locked or within cooldown, `'auto'` calls return `false` without invoking `applyTransform`.
- `rotateClockwise()`: Advances angle by `+90 mod 360` (manual, serialized).
- `rotateCounterClockwise()`: Advances angle by `+270 mod 360` (manual, serialized).
- `getState()`: Returns `{ angle, transform, isPortrait }`.
- `setLocked(locked)`: Enables or disables manual lock (`lockedByUser`).
- `isLocked()`: Returns the current manual lock state.

#### `ANGLE_TO_TRANSFORM`

Maps `RotationAngle` (`0 | 90 | 180 | 270`) to `WaylandTransform` (`'normal' | '90' | '180' | '270'`).

## Optional Sensor Integration (`shoji-wm-rotate/sensor`)

Accelerometer auto-rotation is **disabled by default** and isolated in `shoji-wm-rotate/sensor`. It does **not** install or enable `iio-sensor-proxy`. If `monitor-sensor` is not installed, `onMissing` is called and no exception is thrown.

```ts
import { createDisplayRotateExtension } from 'shoji-wm-rotate';
import { DevicePoseDetector, startMonitorSensor } from 'shoji-wm-rotate/sensor';

const rotate = createDisplayRotateExtension({
  outputName: 'eDP-1',
  applyTransform: (outputName, transform) => shoji.outputs.setTransform(outputName, transform),
});

const sensor = startMonitorSensor({
  onAngle: (angle) => {
    void rotate.setAngle(angle, { source: 'auto' });
  },
  onMissing: () => {
    console.warn('monitor-sensor not available; auto-rotation disabled.');
  },
});

// Pure beta/gamma orientation detector with deadzone, hysteresis, and confirmSamples:
const pose = new DevicePoseDetector({
  flatDeadzoneDeg: 15,
  hysteresisDeg: 10,
  confirmSamples: 3,
});
const nextAngle = pose.detect({ beta: 10, gamma: 60 });

// Later, on teardown:
sensor.stop();
```

## Touchscreen Calibration Helper (`shoji-wm-rotate/touch`)

This extension only manages and reports the logical output `transform` (`'normal' | '90' | '180' | '270'`). Correct touchscreen (`wl_touch`), tablet, and pointer coordinate mapping under rotated outputs depends on the compositor (ShojiWM) applying the output `transform` to input coordinate transforms natively.

For environments that need `LIBINPUT_CALIBRATION_MATRIX` values, `shoji-wm-rotate/touch` exports `ANGLE_TO_CALIBRATION_MATRIX`, `getTouchCalibrationMatrix(angle)`, and `transformTouchPoint(u, v, angle)` (which throws `RangeError` for non-finite coordinates).

If you want to enable or verify touchscreen support, first run `npm run verify:touch -- --probe` to inspect detected touch/stylus devices, `SW_TABLET_MODE` switches, IIO accelerometer values, and installed tools:

```bash
npm run verify:touch -- --probe
```

To inspect angle-to-matrix mappings or run the interactive verification menu:

```bash
npm run verify:touch
npm run verify:touch -- --matrix-all
npm run verify:touch -- --tablet-mode
npm run verify:touch -- --install-tools --tablet-mode
```

### Swipe Direction Normalization (`naturalSwipe` / Axis Inversion)

To fix inverted swipe directions on Linux touchscreens/touchpads (or rotate swipe deltas with the display), use `normalizeTouchSwipe` from `shoji-wm-rotate/touch`:

```ts
// ~/.config/shojiwm/src/my-config.ts
export const MY_CONFIG = {
  // ...
  touch: {
    naturalSwipe: true, // Invert both axes so swipe matches finger direction
    invertHorizontal: undefined as boolean | undefined,
    invertVertical: undefined as boolean | undefined,
    rotateSwipeWithDisplay: false,
  },
} as const;
```

Then wire it into `COMPOSITOR.event.onGestureSwipe` in `~/.config/shojiwm/src/index.tsx`:

```ts
import { normalizeTouchSwipe } from '../node_modules/shoji-wm-rotate/dist/touch.js';

COMPOSITOR.event.onGestureSwipe((event) => {
  const normalized = normalizeTouchSwipe(event, {
    naturalSwipe: MY_CONFIG.touch.naturalSwipe,
    invertHorizontal: MY_CONFIG.touch.invertHorizontal,
    invertVertical: MY_CONFIG.touch.invertVertical,
    angle: MY_CONFIG.touch.rotateSwipeWithDisplay
      ? MAIN_DISPLAY_ROTATE.getState().angle
      : 0,
  });
  HYBRID_WINDOW_MANAGER.onGestureSwipe(normalized);
});
```

### AntiWebUI / `shoji-bar-4` Touch Support (`wl_touch`)

During `npm install`, `postinstall` also checks whether `~/.config/shoji-bar-4` exists without an AntiWebUI `wl_touch` patch and prompts to apply and build it. You can skip this prompt with `SHOJI_ROTATE_SKIP_ANTIWEBUI_TOUCH=1`, or run it anytime later via:

```bash
npm run setup:antiwebui-touch
npm run setup:antiwebui-touch -- --yes --no-build
```

See [docs/verification-checklist.md](docs/verification-checklist.md) for the full hardware verification checklist.

## On-Screen Keyboard Helper (`shoji-wm-rotate/osk`)

`shoji-wm-rotate/osk` exports `OSK_CANDIDATES`, `detectInstalledOsk`, and `buildOskInstallCommand` (`pacman`, `apt`, `dnf`).

During `npm install`, `postinstall` runs `scripts/check-osk.mjs` to check for installed Wayland OSKs using `PATH` lookup (reusing `dist/osk.js` when built). It skips automatically when `CI` is set, when stdout/stdin is non-interactive, or when `SHOJI_ROTATE_SKIP_OSK_CHECK=1`.

```bash
SHOJI_ROTATE_SKIP_OSK_CHECK=1 npm install
npm run check:osk
```

## Development

```bash
npm run typecheck
npm run build
npm test
```

## License

MIT
