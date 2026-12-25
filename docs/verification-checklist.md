# Touch, Rotation, ShojiWM & Tablet Mode Verification Checklist

This checklist covers real-hardware verification for `shoji-wm-rotate` on systems with:

- Touchscreen: `ELAN9008:00 04F3:2C82` (`event8`, `04f3:2c82`, I2C `AMDI0010:00`)
- Stylus: `ELAN9008:00 04F3:2C82 Stylus` (`event11`, `04f3:2c82`, I2C `AMDI0010:00`)
- Tablet mode switch: `AMD SFH tablet mode switch` (`event17`, `SW_TABLET_MODE`)
  - Note: `Asus WMI hotkeys` (`event18`) also advertises `SW_TABLET_MODE` (`SW=2`).
- Accelerometer: `accel_3d` (`iio:device0`, `HID-SENSOR-200073.1.auto`)
- OSK: `wvkbd-mobintl`

> Event numbers (`event8`, `event11`, `event17`, etc.) can shift across reboots. Run `npm run verify:touch -- --probe` to check the current paths.

## 0. Quick CLI Checks

```bash
npm run build
npm run verify:touch -- --probe        # Detect input devices, IIO sensor, OSK, tools
npm run verify:touch -- --matrix-all   # Print matrices, corners, and udev rules for 0/90/180/270
npm run verify:touch -- --tablet-mode  # Print AMD SFH tablet mode check steps (prompts to install evtest if missing)
npm run verify:touch -- --install-tools --tablet-mode  # Auto-install evtest (pacman/apt/dnf) and show check steps
npm run verify:touch                   # Launch interactive verification menu
```

## 1. Touch Coordinate Transform & Stylus (0° / 90° / 180° / 270°)

| Angle | `WaylandTransform` | ShojiWM `OutputTransform` | `LIBINPUT_CALIBRATION_MATRIX` | Touch 4-corners | Stylus 4-corners | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| `0°` | `'normal'` | `'normal'` | `1 0 0 0 1 0` | [ ] | [ ] | |
| `90°` | `'90'` | `'rotate-90'` | `0 -1 1 1 0 0` | [ ] | [ ] | |
| `180°` | `'180'` | `'rotate-180'` | `-1 0 1 0 -1 1` | [ ] | [ ] | |
| `270°` | `'270'` | `'rotate-270'` | `0 1 0 -1 0 1` | [ ] | [ ] | |

Watch for:
- **Double rotation:** If ShojiWM already rotates `wl_touch` / tablet coordinates from `OutputTransform`, do **not** also apply `LIBINPUT_CALIBRATION_MATRIX` via udev.
- **Separate Stylus device:** `ELAN9008:00 04F3:2C82` and `ELAN9008:00 04F3:2C82 Stylus` are distinct input devices. Confirm both touch and pen follow every rotation angle.
- **Pressure / tilt:** With the stylus, verify tip contact, hover distance, and side button still work after rotation.

## 2. ShojiWM Config Integration

In `~/.config/shojiwm/src/index.tsx`:

- [ ] Import via relative path (`../node_modules/shoji-wm-rotate/dist/index.js`).
- [ ] Map `WaylandTransform` (`'normal' | '90' | '180' | '270'`) to `OutputTransform` (`'normal' | 'rotate-90' | 'rotate-180' | 'rotate-270'`).
- [ ] Bind rotation to non-conflicting shortcuts (avoid `Super+Shift+R`, which triggers ShojiWM config hot reload).
- [ ] Confirm `onCalibrationMatrix(outputName, matrix, angle)` fires **only** after `applyTransform` succeeds and does **not** fire on duplicate angles or errors.
- [ ] Confirm OSK detection (`npm run check:osk`) finds `wvkbd-mobintl` and toggle/show behavior works in tablet orientation.

## 3. AMD SFH Tablet Mode Switch

- [ ] Identify which device fires `EV_SW` / `SW_TABLET_MODE` when folding/unfolding:
  - `AMD SFH tablet mode switch` (`/dev/input/event17`)
  - `Asus WMI hotkeys` (`/dev/input/event18`)
- [ ] Verify values with `evtest` or `libinput debug-events` (requires `input` group or `sudo`):
  - Folding to tablet mode emits `SW_TABLET_MODE = 1`.
  - Returning to laptop mode emits `SW_TABLET_MODE = 0`.
- [ ] Check whether duplicate events are emitted by both switches and decide which device to listen to in ShojiWM / auto-rotate integration.
- [ ] Optionally verify `monitor-sensor` output against `accel_3d` (`iio:device0`) when rotating the device in tablet mode.
