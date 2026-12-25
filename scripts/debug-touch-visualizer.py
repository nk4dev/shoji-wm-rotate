#!/usr/bin/env python3
"""Visual touchscreen / pointer debug overlay for Wayland (GTK 4 + Cairo).

Displays real-time touch and pointer coordinates, crosshairs, trails,
numbered tap history, and TOP/BOTTOM/corner targets so inverted axes
(e.g. vertical flip) or rotation mismatches can be spotted at a glance.
"""

from __future__ import annotations

import argparse
from collections import deque
from dataclasses import dataclass, field
import math
import sys
import time

import gi

gi.require_version("Gtk", "4.0")
gi.require_version("Gdk", "4.0")
from gi.repository import Gdk, Gio, Gtk  # noqa: E402
import cairo  # noqa: E402


MAX_HISTORY = 30
MAX_TRAIL_POINTS = 256


@dataclass
class ActivePoint:
    key: str
    kind: str  # "touch" | "stylus" | "pointer"
    device_name: str
    start_x: float
    start_y: float
    x: float
    y: float
    event_name: str
    trail: list[tuple[float, float]] = field(default_factory=list)


@dataclass
class HistoryMarker:
    index: int
    kind: str
    device_name: str
    event_name: str
    x: float
    y: float
    u: float
    v: float
    timestamp: float


def classify_controller_source(ctrl: Gtk.EventController, default_kind: str = "pointer") -> tuple[str, str]:
    """Safely inspect current event/device from a GTK4 EventController."""
    device = None
    etype = None
    try:
        device = ctrl.get_current_event_device()
    except Exception:
        device = None

    try:
        event = ctrl.get_current_event()
        if event is not None:
            etype = event.get_event_type()
            if device is None:
                device = event.get_device()
    except Exception:
        pass

    device_name = device.get_name() if device is not None else "unknown"
    source = device.get_source() if device is not None else None

    if etype in (
        Gdk.EventType.TOUCH_BEGIN,
        Gdk.EventType.TOUCH_UPDATE,
        Gdk.EventType.TOUCH_END,
        Gdk.EventType.TOUCH_CANCEL,
    ):
        return "touch", device_name

    if source in (Gdk.InputSource.PEN, Gdk.InputSource.ERASER, Gdk.InputSource.TABLET_PAD):
        return "stylus", device_name
    if source == Gdk.InputSource.TOUCHSCREEN:
        return "touch", device_name
    if source is not None:
        return "pointer", device_name

    return default_kind, device_name


def color_for_kind(kind: str) -> tuple[float, float, float]:
    if kind == "touch":
        return (0.15, 0.92, 0.95)  # Cyan
    if kind == "stylus":
        return (0.35, 0.95, 0.45)  # Green
    return (1.0, 0.35, 0.85)  # Magenta


class TouchDebugWindow(Gtk.ApplicationWindow):
    def __init__(self, app: Gtk.Application, windowed: bool = False, print_all: bool = False) -> None:
        super().__init__(application=app, title="ShojiWM Touch Debug Visualizer")
        self.print_all = print_all
        self.is_fullscreen = not windowed
        self.active_points: dict[str, ActivePoint] = {}
        self.history: deque[HistoryMarker] = deque(maxlen=MAX_HISTORY)
        self.tap_counter = 0
        self.last_summary = "Touch or click anywhere on the screen..."
        self.last_event_detail = ""
        self.hover_pos: tuple[float, float] | None = None

        self.set_default_size(1280, 720)
        if self.is_fullscreen:
            self.fullscreen()

        self.drawing_area = Gtk.DrawingArea()
        self.drawing_area.set_hexpand(True)
        self.drawing_area.set_vexpand(True)
        self.drawing_area.set_focusable(True)
        self.drawing_area.set_draw_func(self.on_draw)
        self.set_child(self.drawing_area)

        # GestureDrag handles both touch and pointer press/drag/release reliably without raw GdkEvent.
        drag_ctrl = Gtk.GestureDrag()
        drag_ctrl.set_button(0)  # Listen to all buttons and touch
        drag_ctrl.set_propagation_phase(Gtk.PropagationPhase.CAPTURE)
        drag_ctrl.connect("drag-begin", self.on_drag_begin)
        drag_ctrl.connect("drag-update", self.on_drag_update)
        drag_ctrl.connect("drag-end", self.on_drag_end)
        self.drawing_area.add_controller(drag_ctrl)

        # Stylus gesture for pen devices
        stylus_ctrl = Gtk.GestureStylus()
        stylus_ctrl.set_propagation_phase(Gtk.PropagationPhase.CAPTURE)
        stylus_ctrl.connect("down", self.on_stylus_down)
        stylus_ctrl.connect("motion", self.on_stylus_motion)
        stylus_ctrl.connect("up", self.on_stylus_up)
        self.drawing_area.add_controller(stylus_ctrl)

        # Hover motion controller
        motion_ctrl = Gtk.EventControllerMotion()
        motion_ctrl.connect("motion", self.on_hover_motion)
        motion_ctrl.connect("leave", self.on_hover_leave)
        self.drawing_area.add_controller(motion_ctrl)

        key_ctrl = Gtk.EventControllerKey()
        key_ctrl.connect("key-pressed", self.on_key_pressed)
        self.add_controller(key_ctrl)

    def clear_markers(self) -> None:
        self.history.clear()
        self.active_points.clear()
        self.tap_counter = 0
        self.last_summary = "Cleared markers. Touch or click anywhere..."
        self.last_event_detail = ""
        self.drawing_area.queue_draw()

    def on_key_pressed(
        self,
        _ctrl: Gtk.EventControllerKey,
        keyval: int,
        _keycode: int,
        _state: Gdk.ModifierType,
    ) -> bool:
        if keyval in (Gdk.KEY_Escape, Gdk.KEY_q, Gdk.KEY_Q):
            self.close()
            return True
        if keyval in (Gdk.KEY_c, Gdk.KEY_C, Gdk.KEY_space):
            self.clear_markers()
            return True
        if keyval in (Gdk.KEY_f, Gdk.KEY_F):
            self.is_fullscreen = not self.is_fullscreen
            if self.is_fullscreen:
                self.fullscreen()
            else:
                self.unfullscreen()
            self.drawing_area.queue_draw()
            return True
        return False

    def _record_history(
        self,
        kind: str,
        device_name: str,
        event_name: str,
        x: float,
        y: float,
    ) -> None:
        width = self.drawing_area.get_width()
        height = self.drawing_area.get_height()
        self.tap_counter += 1
        u = x / width if width > 0 else 0.0
        v = y / height if height > 0 else 0.0
        marker = HistoryMarker(
            index=self.tap_counter,
            kind=kind,
            device_name=device_name,
            event_name=event_name,
            x=x,
            y=y,
            u=u,
            v=v,
            timestamp=time.monotonic(),
        )
        self.history.append(marker)

        vert = "TOP" if v < 0.5 else "BOTTOM"
        horiz = "LEFT" if u < 0.5 else "RIGHT"
        self.last_summary = (
            f"#{marker.index} [{event_name}] ({x:.1f}, {y:.1f})  "
            f"norm=({u:.3f}, {v:.3f})  zone={vert}-{horiz}"
        )
        self.last_event_detail = f"device={device_name}  kind={kind}"
        print(
            f"[touch-debug] #{marker.index} {event_name} kind={kind} "
            f"pos=({x:.1f}, {y:.1f}) norm=({u:.3f}, {v:.3f}) "
            f"zone={vert}-{horiz} win={width}x{height} device={device_name!r}",
            flush=True,
        )

    def _gesture_key(self, gesture: Gtk.Gesture, prefix: str) -> str:
        try:
            seq = gesture.get_current_sequence()
            if seq is not None:
                return f"{prefix}:{hash(seq)}"
        except Exception:
            pass
        return f"{prefix}:default"

    def on_drag_begin(self, gesture: Gtk.GestureDrag, start_x: float, start_y: float) -> None:
        kind, device_name = classify_controller_source(gesture, default_kind="touch")
        key = self._gesture_key(gesture, "drag")
        ename = "TOUCH_DOWN" if kind == "touch" else "POINTER_DOWN"
        self.active_points[key] = ActivePoint(
            key=key,
            kind=kind,
            device_name=device_name,
            start_x=start_x,
            start_y=start_y,
            x=start_x,
            y=start_y,
            event_name=ename,
            trail=[(start_x, start_y)],
        )
        self._record_history(kind, device_name, ename, start_x, start_y)
        self.drawing_area.queue_draw()

    def on_drag_update(self, gesture: Gtk.GestureDrag, offset_x: float, offset_y: float) -> None:
        key = self._gesture_key(gesture, "drag")
        pt = self.active_points.get(key)
        if pt is None:
            return
        x = pt.start_x + offset_x
        y = pt.start_y + offset_y
        pt.x = x
        pt.y = y
        pt.event_name = "TOUCH_MOVE" if pt.kind == "touch" else "POINTER_MOVE"
        pt.trail.append((x, y))
        if len(pt.trail) > MAX_TRAIL_POINTS:
            pt.trail.pop(0)
        if self.print_all:
            width = self.drawing_area.get_width()
            height = self.drawing_area.get_height()
            u = x / width if width > 0 else 0.0
            v = y / height if height > 0 else 0.0
            print(f"[touch-debug] {pt.event_name} pos=({x:.1f}, {y:.1f}) norm=({u:.3f}, {v:.3f})", flush=True)
        self.drawing_area.queue_draw()

    def on_drag_end(self, gesture: Gtk.GestureDrag, _offset_x: float, _offset_y: float) -> None:
        key = self._gesture_key(gesture, "drag")
        self.active_points.pop(key, None)
        self.drawing_area.queue_draw()

    def on_stylus_down(self, gesture: Gtk.GestureStylus, x: float, y: float) -> None:
        _kind, device_name = classify_controller_source(gesture, default_kind="stylus")
        key = "stylus:default"
        self.active_points[key] = ActivePoint(
            key=key,
            kind="stylus",
            device_name=device_name,
            start_x=x,
            start_y=y,
            x=x,
            y=y,
            event_name="STYLUS_DOWN",
            trail=[(x, y)],
        )
        self._record_history("stylus", device_name, "STYLUS_DOWN", x, y)
        self.drawing_area.queue_draw()

    def on_stylus_motion(self, _gesture: Gtk.GestureStylus, x: float, y: float) -> None:
        pt = self.active_points.get("stylus:default")
        if pt is not None:
            pt.x = x
            pt.y = y
            pt.event_name = "STYLUS_MOVE"
            pt.trail.append((x, y))
            if len(pt.trail) > MAX_TRAIL_POINTS:
                pt.trail.pop(0)
            self.drawing_area.queue_draw()

    def on_stylus_up(self, _gesture: Gtk.GestureStylus, _x: float, _y: float) -> None:
        self.active_points.pop("stylus:default", None)
        self.drawing_area.queue_draw()

    def on_hover_motion(self, _ctrl: Gtk.EventControllerMotion, x: float, y: float) -> None:
        self.hover_pos = (x, y)
        if not self.active_points:
            self.drawing_area.queue_draw()

    def on_hover_leave(self, _ctrl: Gtk.EventControllerMotion) -> None:
        self.hover_pos = None
        if not self.active_points:
            self.drawing_area.queue_draw()

    def on_draw(self, _area: Gtk.DrawingArea, cr: cairo.Context, width: int, height: int) -> None:
        if width <= 0 or height <= 0:
            return

        # Base dark background
        cr.set_source_rgb(0.06, 0.08, 0.11)
        cr.rectangle(0, 0, width, height)
        cr.fill()

        # Subtle TOP (blue) vs BOTTOM (orange) tint so vertical flip is unmistakable
        cr.set_source_rgba(0.12, 0.35, 0.75, 0.14)
        cr.rectangle(0, 0, width, height / 2.0)
        cr.fill()

        cr.set_source_rgba(0.85, 0.38, 0.12, 0.14)
        cr.rectangle(0, height / 2.0, width, height / 2.0)
        cr.fill()

        # 10% Grid
        cr.set_line_width(1.0)
        for i in range(1, 10):
            gx = width * (i / 10.0)
            gy = height * (i / 10.0)
            is_mid = i == 5
            cr.set_source_rgba(1.0, 1.0, 1.0, 0.22 if is_mid else 0.07)
            cr.move_to(gx, 0)
            cr.line_to(gx, height)
            cr.stroke()
            cr.move_to(0, gy)
            cr.line_to(width, gy)
            cr.stroke()

        # TOP / BOTTOM edge banners
        cr.select_font_face("Sans", cairo.FONT_SLANT_NORMAL, cairo.FONT_WEIGHT_BOLD)
        cr.set_font_size(22)
        cr.set_source_rgba(0.45, 0.75, 1.0, 0.75)
        cr.move_to(width / 2.0 - 95, 34)
        cr.show_text("▲ TOP (v = 0.0) ▲")

        cr.set_source_rgba(1.0, 0.62, 0.35, 0.75)
        cr.move_to(width / 2.0 - 110, height - 18)
        cr.show_text("▼ BOTTOM (v = 1.0) ▼")

        # Corner & Center Targets
        targets = [
            ("TOP-LEFT (0, 0)", 48.0, 48.0, (0.45, 0.75, 1.0)),
            ("TOP-RIGHT (1, 0)", width - 48.0, 48.0, (0.45, 0.75, 1.0)),
            ("CENTER (0.5, 0.5)", width / 2.0, height / 2.0, (0.9, 0.9, 0.9)),
            ("BOTTOM-LEFT (0, 1)", 48.0, height - 48.0, (1.0, 0.62, 0.35)),
            ("BOTTOM-RIGHT (1, 1)", width - 48.0, height - 48.0, (1.0, 0.62, 0.35)),
        ]
        for label, tx, ty, col in targets:
            cr.set_source_rgba(*col, 0.7)
            cr.set_line_width(2.0)
            cr.arc(tx, ty, 24, 0, 2 * math.pi)
            cr.stroke()
            cr.move_to(tx - 32, ty)
            cr.line_to(tx + 32, ty)
            cr.move_to(tx, ty - 32)
            cr.line_to(tx, ty + 32)
            cr.stroke()

            cr.set_font_size(13)
            ext = cr.text_extents(label)
            lx = max(8.0, min(width - ext.width - 8.0, tx - ext.width / 2.0))
            ly = ty + 42 if ty < height / 2.0 else ty - 32
            cr.move_to(lx, ly)
            cr.show_text(label)

        # Hover cursor (subtle)
        if self.hover_pos is not None and not self.active_points:
            hx, hy = self.hover_pos
            cr.set_source_rgba(1.0, 1.0, 1.0, 0.25)
            cr.set_line_width(1.0)
            cr.arc(hx, hy, 10, 0, 2 * math.pi)
            cr.stroke()

        # Tap History markers
        total_hist = len(self.history)
        for idx, m in enumerate(self.history):
            age_alpha = 0.25 + 0.75 * ((idx + 1) / max(1, total_hist))
            r, g, b = color_for_kind(m.kind)
            cr.set_source_rgba(r, g, b, age_alpha)
            cr.set_line_width(2.0)
            cr.arc(m.x, m.y, 16, 0, 2 * math.pi)
            cr.stroke()
            cr.arc(m.x, m.y, 4, 0, 2 * math.pi)
            cr.fill()

            tag = f"#{m.index} ({m.x:.0f},{m.y:.0f})"
            cr.set_font_size(13)
            tx = m.x + 20 if m.x + 140 < width else m.x - 125
            ty = m.y - 10 if m.y > 35 else m.y + 22
            cr.move_to(tx, ty)
            cr.show_text(tag)

        # Active touch / pointer trails & crosshairs
        for pt in self.active_points.values():
            r, g, b = color_for_kind(pt.kind)

            if len(pt.trail) >= 2:
                cr.set_source_rgba(r, g, b, 0.75)
                cr.set_line_width(3.0)
                cr.move_to(pt.trail[0][0], pt.trail[0][1])
                for px, py in pt.trail[1:]:
                    cr.line_to(px, py)
                cr.stroke()

            # Full-screen crosshair
            cr.set_source_rgba(r, g, b, 0.6)
            cr.set_line_width(1.5)
            cr.move_to(pt.x, 0)
            cr.line_to(pt.x, height)
            cr.move_to(0, pt.y)
            cr.line_to(width, pt.y)
            cr.stroke()

            # Outer ring
            cr.set_source_rgba(r, g, b, 0.95)
            cr.set_line_width(3.0)
            cr.arc(pt.x, pt.y, 34, 0, 2 * math.pi)
            cr.stroke()

            u = pt.x / width
            v = pt.y / height
            label = f"{pt.kind.upper()} ({pt.x:.0f}, {pt.y:.0f}) [{u:.2f}, {v:.2f}]"
            cr.set_font_size(15)
            lx = pt.x + 40 if pt.x + 260 < width else pt.x - 250
            ly = pt.y - 14 if pt.y > 40 else pt.y + 28
            cr.move_to(lx, ly)
            cr.show_text(label)

        # HUD panel near top-center
        panel_w = min(760.0, width - 40.0)
        panel_h = 92.0
        panel_x = (width - panel_w) / 2.0
        panel_y = 54.0

        cr.set_source_rgba(0.04, 0.05, 0.08, 0.82)
        cr.rectangle(panel_x, panel_y, panel_w, panel_h)
        cr.fill()
        cr.set_source_rgba(1.0, 1.0, 1.0, 0.2)
        cr.set_line_width(1.0)
        cr.rectangle(panel_x, panel_y, panel_w, panel_h)
        cr.stroke()

        orientation = "PORTRAIT" if height > width else "LANDSCAPE"
        cr.set_source_rgba(0.95, 0.97, 1.0, 0.95)
        cr.set_font_size(15)
        cr.move_to(panel_x + 14, panel_y + 24)
        cr.show_text(
            f"Window: {width}x{height} ({orientation})   |   "
            f"Cyan=Touch   Green=Stylus   Magenta=Pointer"
        )

        cr.set_source_rgba(0.35, 0.95, 0.98, 0.95)
        cr.set_font_size(14)
        cr.move_to(panel_x + 14, panel_y + 48)
        cr.show_text(self.last_summary)

        cr.set_source_rgba(0.75, 0.8, 0.88, 0.85)
        cr.set_font_size(12)
        detail = self.last_event_detail or "Tap the 4 corners & top/bottom halves to verify coordinates."
        cr.move_to(panel_x + 14, panel_y + 68)
        cr.show_text(detail)

        cr.set_source_rgba(0.65, 0.7, 0.78, 0.8)
        cr.move_to(panel_x + 14, panel_y + 84)
        cr.show_text("Keys: [Esc / Q] Quit   [C / Space] Clear markers   [F] Toggle fullscreen")


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Visual touch & pointer coordinate debugger for ShojiWM / Wayland.",
    )
    parser.add_argument(
        "--windowed",
        action="store_true",
        help="Start in a 1280x720 window instead of fullscreen.",
    )
    parser.add_argument(
        "--print-all",
        action="store_true",
        help="Also print continuous drag/move events to stdout.",
    )
    return parser.parse_args(argv)


def main() -> int:
    args = parse_args(sys.argv[1:])

    app = Gtk.Application(
        application_id="dev.shojiwm.TouchDebugVisualizer",
        flags=Gio.ApplicationFlags.NON_UNIQUE,
    )

    def on_activate(application: Gtk.Application) -> None:
        win = TouchDebugWindow(
            application,
            windowed=args.windowed,
            print_all=args.print_all,
        )
        win.present()

    app.connect("activate", on_activate)
    return app.run(None)


if __name__ == "__main__":
    raise SystemExit(main())
