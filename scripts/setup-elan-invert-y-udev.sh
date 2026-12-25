#!/usr/bin/env bash
set -euo pipefail

MODE="${1:-invert-y}"
case "${MODE}" in
  invert-y|--invert-y)
    MATRIX="1 0 0 0 -1 1"
    ;;
  invert-xy|--invert-xy|180|--180)
    MATRIX="-1 0 1 0 -1 1"
    ;;
  invert-x|--invert-x)
    MATRIX="-1 0 1 0 1 0"
    ;;
  *)
    echo "Usage: sudo bash $0 [--invert-y | --invert-xy | --invert-x]" >&2
    exit 1
    ;;
esac

RULES_PATH="/etc/udev/rules.d/99-elan-touch-invert-y.rules"
RULE_CONTENT="ACTION==\"add|change\", KERNEL==\"event*\", ENV{ID_INPUT_TOUCHSCREEN}==\"1\", ATTRS{id/vendor}==\"04f3\", ATTRS{id/product}==\"2c82\", ENV{LIBINPUT_CALIBRATION_MATRIX}=\"${MATRIX}\""

if [[ "${EUID}" -ne 0 ]]; then
  echo "Run with sudo: sudo bash $0 ${MODE}" >&2
  exit 1
fi

install -d /etc/udev/rules.d
printf '%s\n' "${RULE_CONTENT}" > "${RULES_PATH}"
echo "Wrote ${RULES_PATH} (matrix=${MATRIX})"

udevadm control --reload-rules
udevadm trigger --subsystem-match=input --action=remove
udevadm trigger --subsystem-match=input --action=add
udevadm settle
echo "Reloaded and triggered udev input rules."

for dev in /dev/input/event*; do
  if udevadm info -q property -n "${dev}" 2>/dev/null | grep -q '^ID_INPUT_TOUCHSCREEN=1$'; then
    echo "--- ${dev} ---"
    udevadm info -q property -n "${dev}" | grep -E '^(DEVNAME|ID_INPUT_TOUCHSCREEN|LIBINPUT_CALIBRATION_MATRIX)=' || true
  fi
done
