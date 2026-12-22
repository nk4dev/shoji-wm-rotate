# shoji-wm-rotate

Non-destructive display rotation extension for **ShojiWM**.

`shoji-wm-rotate` manages display rotation state (`0`, `90`, `180`, `270` degrees) and delegates the actual Wayland output transform through an injected `applyTransform(outputName, transform)` callback. It has **no mandatory runtime dependencies**, does **not** hardcode external binaries like `wlr-randr`, and does **not** modify system-wide Wayland configs, systemd units, or background services.

## Features

- Safe rotation state management (`setAngle`, `rotateClockwise`, `rotateCounterClockwise`, `getState`).
- Deduplicates consecutive identical angles so `applyTransform` is not called redundantly.
- Keeps state consistent if `applyTransform` throws or rejects.
- Strict TypeScript types and ESM exports (`shoji-wm-rotate` and `shoji-wm-rotate/sensor`).
- Optional, opt-in `monitor-sensor` stdout helper isolated in `src/sensor.ts` with graceful missing-binary handling.

## Installation

```bash
npm install shoji-wm-rotate
```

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

Returned methods:
- `setAngle(angle)`: Applies the given angle if it differs from the current angle. Resolves to `true` when applied, or `false` if skipped as a duplicate.
- `rotateClockwise()`: Advances angle by `+90 mod 360`.
- `rotateCounterClockwise()`: Advances angle by `+270 mod 360`.
- `getState()`: Returns `{ angle, transform, isPortrait }`.

#### `ANGLE_TO_TRANSFORM`

Maps `RotationAngle` (`0 | 90 | 180 | 270`) to `WaylandTransform` (`'normal' | '90' | '180' | '270'`).

## Optional Sensor Integration (`shoji-wm-rotate/sensor`)

Accelerometer auto-rotation is **disabled by default** and isolated in `shoji-wm-rotate/sensor`. It does **not** install or enable `iio-sensor-proxy`. If `monitor-sensor` is not installed, `onMissing` is called and no exception is thrown.

```ts
import { createDisplayRotateExtension } from 'shoji-wm-rotate';
import { startMonitorSensor } from 'shoji-wm-rotate/sensor';

const rotate = createDisplayRotateExtension({
  outputName: 'eDP-1',
  applyTransform: (outputName, transform) => shoji.outputs.setTransform(outputName, transform),
});

const sensor = startMonitorSensor({
  onAngle: (angle) => {
    void rotate.setAngle(angle);
  },
  onMissing: () => {
    console.warn('monitor-sensor not available; auto-rotation disabled.');
  },
});

// Later, on teardown:
sensor.stop();
```

## Touchscreen (`wl_touch`) Note

This extension only manages and reports the logical output `transform` (`'normal' | '90' | '180' | '270'`). Correct touchscreen (`wl_touch`), tablet, and pointer coordinate mapping under rotated outputs depends on the compositor (ShojiWM) applying the output `transform` to input coordinate transforms natively.

## Development

```bash
npm run typecheck
npm run build
npm test
```

## License

MIT
