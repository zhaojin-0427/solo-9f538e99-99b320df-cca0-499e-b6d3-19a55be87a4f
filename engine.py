"""Deterministic lighting timeline engine.

Concepts (all times / durations are integer milliseconds, time starts at 0):

* Every light starts at 0%.
* An auto command ``{t, target, duration}`` starts a linear fade of the
  *auto brightness* from the auto brightness exactly at ``t`` to ``target``
  over ``duration`` ms.  A later auto command interrupts an in-flight fade
  and starts from the current interpolated value.  The auto timeline keeps
  running while a light is under manual control.
* A takeover ``{t, target, duration}`` is valid at any time.  It starts a
  linear fade of the *actual brightness* from the actual brightness exactly
  at ``t`` to ``target``; after the fade the value is held.
* A release / hand-back ``{t, duration}`` is only valid while the light is in
  the direct-manual state (after a takeover, before a release has been
  initiated).  During release the actual brightness is

      p = clamp((now - t) / duration, 0, 1)
      actual(now) = (1 - p) * B_release_start + p * auto(now)

  i.e. it mixes the fixed actual value at the release start with the
  *current* auto value at every moment (which may itself be moving).
  When ``p == 1`` the light follows auto again.
* A takeover arriving during a release immediately interrupts the release
  and starts a new manual fade from the actual brightness at that moment.

The simulation is a pure function of the normalized input, so evaluating the
same timestamp repeatedly (or dragging the scrubber back and forth) always
returns the same brightness.
"""

from __future__ import annotations

import math
from typing import Any, Callable

BRIGHTNESS_MIN = 0.0
BRIGHTNESS_MAX = 100.0
DEFAULT_HORIZON_MS = 10_000
TAIL_MS = 2_000

TAKEOVER = "takeover"
RELEASE = "release"

_KIND_ALIASES = {
    "takeover": TAKEOVER,
    "manual": TAKEOVER,
    "take": TAKEOVER,
    "接管": TAKEOVER,
    "手动接管": TAKEOVER,
    "release": RELEASE,
    "handback": RELEASE,
    "hand_back": RELEASE,
    "hand-over": RELEASE,
    "return": RELEASE,
    "交回": RELEASE,
    "交回控台": RELEASE,
}


# ---------------------------------------------------------------------------
# small helpers
# ---------------------------------------------------------------------------

def _pick(raw: dict, *keys: str, default: Any = None) -> Any:
    for key in keys:
        if key in raw and raw[key] is not None:
            return raw[key]
    return default


def _clamp01(x: float) -> float:
    if x < 0.0:
        return 0.0
    if x > 1.0:
        return 1.0
    return x


def _lerp(a: float, b: float, p: float) -> float:
    return a + (b - a) * p


def _is_number(x: Any) -> bool:
    return isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(float(x))


def parse_int_ms(value: Any) -> int | None:
    """Parse a non-negative integer millisecond time."""
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, float) and math.isfinite(value) and float(value).is_integer():
        return int(value)
    if isinstance(value, str):
        s = value.strip()
        try:
            f = float(s)
        except ValueError:
            return None
        if math.isfinite(f) and f.is_integer():
            return int(f)
    return None


def parse_positive_duration(value: Any) -> int | None:
    d = parse_int_ms(value)
    if d is None or d <= 0:
        return None
    return d


def parse_brightness(value: Any) -> float | None:
    if _is_number(value):
        b = float(value)
    elif isinstance(value, str):
        try:
            b = float(value.strip().rstrip("%"))
        except ValueError:
            return None
    else:
        return None
    if not math.isfinite(b) or b < BRIGHTNESS_MIN or b > BRIGHTNESS_MAX:
        return None
    return b


def normalize_kind(value: Any) -> str | None:
    if value is None:
        return None
    key = str(value).strip().lower().replace("-", "_").replace(" ", "_")
    if key in _KIND_ALIASES:
        return _KIND_ALIASES[key]
    # Chinese labels were stored without normalization of spaces; try raw.
    raw = str(value).strip()
    return _KIND_ALIASES.get(raw)


# ---------------------------------------------------------------------------
# Auto curve
# ---------------------------------------------------------------------------

def build_auto_pieces(cmds: list[dict], horizon: int) -> list[dict]:
    """Build contiguous linear pieces of the auto-brightness curve.

    Each piece is ``{t0, t1, b0, b1}`` and brightness inside it is the linear
    interpolation from ``(t0, b0)`` to ``(t1, b1)``.  Pieces may end after
    ``horizon`` for a fade that is still running at the scrubber horizon;
    evaluators clamp to the final target.
    """
    pieces: list[dict] = []
    if not cmds:
        return [{"t0": 0, "t1": horizon, "b0": 0.0, "b1": 0.0}]

    n = len(cmds)
    starts = [0.0] * n
    for i in range(1, n):
        prev = cmds[i - 1]
        p = _clamp01((cmds[i]["t"] - prev["t"]) / prev["duration"])
        starts[i] = _lerp(starts[i - 1], prev["target"], p)

    first_t = cmds[0]["t"]
    if first_t > 0:
        pieces.append({"t0": 0, "t1": first_t, "b0": 0.0, "b1": 0.0})

    for i, cmd in enumerate(cmds):
        t: int = cmd["t"]
        d: int = cmd["duration"]
        target: float = cmd["target"]
        fade_end = t + d
        next_t = cmds[i + 1]["t"] if i + 1 < n else None

        if next_t is not None and next_t < fade_end:
            # Next command interrupts this fade: end the piece at next_t with
            # the same start value that was precomputed for the next command.
            pieces.append({"t0": t, "t1": next_t,
                           "b0": starts[i], "b1": starts[i + 1]})
        else:
            pieces.append({"t0": t, "t1": fade_end,
                           "b0": starts[i], "b1": target})
            if next_t is not None and next_t > fade_end:
                pieces.append({"t0": fade_end, "t1": next_t,
                               "b0": target, "b1": target})

    last = cmds[-1]
    last_end = last["t"] + last["duration"]
    if horizon > last_end:
        pieces.append({"t0": last_end, "t1": horizon,
                       "b0": last["target"], "b1": last["target"]})
    return pieces


def eval_pieces(pieces: list[dict], t: float) -> float:
    if not pieces:
        return 0.0
    if t <= pieces[0]["t0"]:
        return float(pieces[0]["b0"])
    for p in pieces:
        if t <= p["t1"]:
            dt = p["t1"] - p["t0"]
            if dt <= 0:
                return float(p["b1"])
            r = _clamp01((t - p["t0"]) / dt)
            return _lerp(float(p["b0"]), float(p["b1"]), r)
    return float(pieces[-1]["b1"])


# ---------------------------------------------------------------------------
# Actual-brightness phases
# ---------------------------------------------------------------------------

def _eval_cur(cur: dict, t: float, auto_eval: Callable[[float], float]) -> float:
    kind = cur["kind"]
    if kind == "auto":
        return auto_eval(t)
    if kind == "fade":
        r = _clamp01((t - cur["t0"]) / (cur["t1"] - cur["t0"]))
        return _lerp(cur["b0"], cur["b1"], r)
    if kind == "hold":
        return float(cur["b"])
    if kind == "release":
        p = _clamp01((t - cur["t0"]) / cur["dur"])
        return _lerp(cur["b0"], auto_eval(t), p)
    raise ValueError(f"unknown phase kind: {kind}")


def _close_phase(cur: dict, t: float,
                 auto_eval: Callable[[float], float]) -> list[dict]:
    """Finalize ``cur`` so its serialized interval ends exactly at ``t``."""
    t0 = cur["t0"]
    if t < t0:
        return []
    kind = cur["kind"]

    if kind == "auto":
        if t == t0:
            return []
        return [{"kind": "auto", "t0": t0, "t1": t}]

    if kind == "fade":
        end = cur["t1"]
        if t <= t0:
            return []
        if t < end:
            bt = _eval_cur(cur, t, auto_eval)
            return [{"kind": "fade", "t0": t0, "t1": t,
                     "b0": cur["b0"], "b1": bt}]
        out = [{"kind": "fade", "t0": t0, "t1": end,
                "b0": cur["b0"], "b1": cur["b1"]}]
        if t > end:
            out.append({"kind": "hold", "t0": end, "t1": t, "b": cur["b1"]})
        return out

    if kind == "hold":
        if t == t0:
            return []
        return [{"kind": "hold", "t0": t0, "t1": t, "b": cur["b"]}]

    if kind == "release":
        nominal_end = cur["t0"] + cur["dur"]
        if t <= t0:
            return []
        end = min(t, nominal_end)
        return [{"kind": "release", "t0": t0, "t1": end,
                "dur": cur["dur"], "b0": cur["b0"]}]

    raise ValueError(f"unknown phase kind: {kind}")


def build_phases(manual: list[dict],
                 auto_eval: Callable[[float], float],
                 horizon: int,
                 errors: list[str]) -> list[dict]:
    """Fold sorted manual actions into explicit actual-brightness phases."""
    phases: list[dict] = []
    cur: dict = {"kind": "auto", "t0": 0}

    for action in manual:
        t: int = action["t"]

        # A release blend that reached its nominal end before this action has
        # already restored the auto state.
        if cur["kind"] == "release" and t >= cur["t0"] + cur["dur"]:
            end = cur["t0"] + cur["dur"]
            phases.extend(_close_phase(cur, end, auto_eval))
            phases.append({"kind": "auto", "t0": end, "t1": t})
            cur = {"kind": "auto", "t0": t}

        kind = action["kind"]
        if kind == TAKEOVER:
            bt = _eval_cur(cur, t, auto_eval)
            phases.extend(_close_phase(cur, t, auto_eval))
            cur = {"kind": "fade", "t0": t, "t1": t + action["duration"],
                   "b0": bt, "b1": action["target"]}
        else:  # release
            if cur["kind"] != "fade" and cur["kind"] != "hold":
                if cur["kind"] == "release":
                    errors.append(
                        f"t={t}ms：交回仍在进行中，不能再次发起交回；"
                        f"如需重新手动调光，请先在交回途中接管。")
                else:
                    errors.append(
                        f"t={t}ms：当前不在手动控制状态，无法交回；"
                        f"请先添加一条接管动作。")
                continue
            bt = _eval_cur(cur, t, auto_eval)
            phases.extend(_close_phase(cur, t, auto_eval))
            cur = {"kind": "release", "t0": t,
                   "t1": t + action["duration"],
                   "dur": action["duration"], "b0": bt}

    # finalize up to the horizon, expanding a completed release into auto
    if cur["kind"] == "release" and horizon >= cur["t0"] + cur["dur"]:
        end = cur["t0"] + cur["dur"]
        phases.extend(_close_phase(cur, end, auto_eval))
        if horizon > end:
            phases.append({"kind": "auto", "t0": end, "t1": horizon})
    else:
        phases.extend(_close_phase(cur, horizon, auto_eval))

    # Safety: make sure the timeline starts at 0 and phases are contiguous.
    if not phases:
        phases = [{"kind": "auto", "t0": 0, "t1": horizon}]
    if phases[0].get("t0", 0) > 0:
        phases.insert(0, {"kind": "auto", "t0": 0, "t1": phases[0]["t0"]})
    return phases


def phase_at(phases: list[dict], t: float) -> dict:
    """Right-continuous phase at time t (the phase starting at t wins)."""
    if not phases:
        return {"kind": "auto", "t0": 0, "t1": 0}
    chosen = phases[0]
    for p in phases:
        if p["t0"] <= t:
            chosen = p
        else:
            break
    return chosen


def eval_phase(p: dict, pieces: list[dict], t: float) -> float:
    kind = p["kind"]
    if kind == "auto":
        return eval_pieces(pieces, t)
    if kind == "fade":
        dt = p["t1"] - p["t0"]
        r = 0.0 if dt <= 0 else _clamp01((t - p["t0"]) / dt)
        return _lerp(float(p["b0"]), float(p["b1"]), r)
    if kind == "hold":
        return float(p["b"])
    if kind == "release":
        prog = _clamp01((t - p["t0"]) / p["dur"])
        return _lerp(float(p["b0"]), eval_pieces(pieces, t), prog)
    raise ValueError(f"unknown phase kind: {kind}")


def brightness_at(light_result: dict, t: float) -> float:
    t = max(0.0, float(t))
    phases = light_result.get("phases") or []
    p = phase_at(phases, t)
    return eval_phase(p, light_result.get("auto_pieces") or [], t)


def state_at(light_result: dict, t: float) -> str:
    """Coarse control state used by the UI badge."""
    p = phase_at(light_result.get("phases") or [], max(0.0, float(t)))
    kind = p["kind"]
    if kind == "auto":
        return "auto"
    if kind == "fade":
        return "manual_fade"
    if kind == "hold":
        return "manual_hold"
    if kind == "release":
        return "releasing"
    return "auto"


# ---------------------------------------------------------------------------
# Input parsing / validation / simulation
# ---------------------------------------------------------------------------

def _parse_auto(raw: Any, path: str) -> tuple[dict | None, list[str]]:
    errs: list[str] = []
    if not isinstance(raw, dict):
        return None, [f"{path}：自动指令必须是对象"]
    t = parse_int_ms(_pick(raw, "t", "time", "at", "start"))
    if t is None or t < 0:
        errs.append(f"{path}.t：时刻必须是不小于 0 的整数毫秒")
    dur = parse_positive_duration(_pick(raw, "duration", "dur", "fade", "fade_ms"))
    if dur is None:
        errs.append(f"{path}.duration：渐变时长必须是正整数毫秒")
    target = parse_brightness(_pick(raw, "target", "brightness", "value", "level", "to"))
    if target is None:
        errs.append(f"{path}.target：目标亮度必须是 0～100 之间的数值（%）")
    if errs:
        return None, errs
    item = {"t": t, "duration": dur, "target": target}
    if raw.get("uid") is not None:
        item["uid"] = raw["uid"]
    return item, errs


def _parse_manual(raw: Any, path: str) -> tuple[dict | None, list[str]]:
    errs: list[str] = []
    if not isinstance(raw, dict):
        return None, [f"{path}：手动动作必须是对象"]
    t = parse_int_ms(_pick(raw, "t", "time", "at", "start"))
    if t is None or t < 0:
        errs.append(f"{path}.t：时刻必须是不小于 0 的整数毫秒")
    dur = parse_positive_duration(_pick(raw, "duration", "dur", "fade", "fade_ms"))
    if dur is None:
        errs.append(f"{path}.duration：渐变时长必须是正整数毫秒")
    kind = normalize_kind(_pick(raw, "kind", "type", "action", "do"))
    if kind is None:
        errs.append(f"{path}.kind：手动动作类型必须是 takeover（接管）或 release（交回）")

    target = None
    if kind == TAKEOVER or (kind is None and _pick(raw, "target", "brightness", "value", "level", "to") is not None):
        target = parse_brightness(_pick(raw, "target", "brightness", "value", "level", "to"))
        if kind == TAKEOVER and target is None:
            errs.append(f"{path}.target：接管目标亮度必须是 0～100 之间的数值（%）")

    if errs:
        return None, errs
    item = {"t": t, "duration": dur, "kind": kind}
    if kind == TAKEOVER:
        item["target"] = target
    if raw.get("uid") is not None:
        item["uid"] = raw["uid"]
    return item, errs


def compute_horizon(lights: list[dict], requested: Any = None) -> int:
    wanted = parse_int_ms(requested)
    if wanted is not None and wanted > 0:
        return wanted
    end = 0
    for light in lights:
        for c in light.get("auto", []):
            end = max(end, int(c["t"]) + int(c["duration"]), int(c["t"]))
        for m in light.get("manual", []):
            end = max(end, int(m["t"]) + int(m["duration"]), int(m["t"]))
    if end <= 0:
        return DEFAULT_HORIZON_MS
    return end + TAIL_MS


def simulate(scenario: Any) -> dict:
    """Validate + build the full deterministic result for a scenario."""
    errors: list[dict] = []

    if isinstance(scenario, list):
        raw_lights = scenario
        scenario = {}
    elif isinstance(scenario, dict):
        raw_lights = scenario.get("lights")
        if raw_lights is None and ("auto" in scenario or "manual" in scenario):
            raw_lights = [scenario]
    else:
        raw_lights = None

    if not isinstance(raw_lights, list):
        return {
            "ok": False,
            "horizon": DEFAULT_HORIZON_MS,
            "errors": [{"light_id": None, "message": "场景必须包含 lights 数组"}],
            "lights": [],
        }

    # First pass: parse + validate items per light.
    parsed_lights: list[dict] = []
    for li, raw_light in enumerate(raw_lights):
        path = f"lights[{li}]"
        light_errors: list[str] = []
        if not isinstance(raw_light, dict):
            errors.append({"light_id": None,
                           "message": f"{path}：灯具必须是对象"})
            continue

        light_id = raw_light.get("id")
        if light_id is None:
            light_id = f"light-{li + 1}"
        name = raw_light.get("name") or f"灯具 {li + 1}"

        raw_auto = raw_light.get("auto", [])
        raw_manual = raw_light.get("manual", [])
        if raw_auto is None:
            raw_auto = []
        if raw_manual is None:
            raw_manual = []
        if not isinstance(raw_auto, list):
            light_errors.append("auto：必须是指令数组")
            raw_auto = []
        if not isinstance(raw_manual, list):
            light_errors.append("manual：必须是动作数组")
            raw_manual = []

        auto_cmds: list[dict] = []
        seen_auto_t: set[int] = set()
        for ai, raw_cmd in enumerate(raw_auto):
            item, errs = _parse_auto(raw_cmd, f"{path}.auto[{ai}]")
            if errs:
                light_errors.extend(errs)
                continue
            if item["t"] in seen_auto_t:
                light_errors.append(
                    f"自动指令 t={item['t']}ms：同一时刻最多一条自动指令，已忽略重复条目")
                continue
            seen_auto_t.add(item["t"])
            auto_cmds.append(item)
        auto_cmds.sort(key=lambda c: c["t"])

        manual_actions: list[dict] = []
        seen_manual_t: set[int] = set()
        for mi, raw_act in enumerate(raw_manual):
            item, errs = _parse_manual(raw_act, f"{path}.manual[{mi}]")
            if errs:
                light_errors.extend(errs)
                continue
            if item["t"] in seen_manual_t:
                light_errors.append(
                    f"手动动作 t={item['t']}ms：同一时刻最多一条手动动作，已忽略重复条目")
                continue
            seen_manual_t.add(item["t"])
            manual_actions.append(item)
        manual_actions.sort(key=lambda a: a["t"])

        parsed_lights.append({
            "id": str(light_id),
            "name": str(name),
            "errors": light_errors,
            "auto": auto_cmds,
            "manual": manual_actions,
        })

    horizon = compute_horizon(parsed_lights,
                              scenario.get("horizon") if isinstance(scenario, dict) else None)

    # Second pass: curves + state-machine checks.
    result_lights: list[dict] = []
    for pl in parsed_lights:
        light_errors = list(pl["errors"])
        pieces = build_auto_pieces(pl["auto"], horizon)
        auto_eval: Callable[[float], float] = lambda t, p=pieces: eval_pieces(p, t)
        phases = build_phases(pl["manual"], auto_eval, horizon, light_errors)

        result = {
            "id": pl["id"],
            "name": pl["name"],
            "errors": light_errors,
            "auto_commands": pl["auto"],
            "manual_actions": pl["manual"],
            "auto_pieces": pieces,
            "phases": phases,
        }
        result_lights.append(result)
        for msg in light_errors:
            errors.append({"light_id": pl["id"], "light_name": pl["name"],
                           "message": msg})

    return {
        "ok": not errors,
        "horizon": horizon,
        "errors": errors,
        "lights": result_lights,
    }


def brightness_map(result: dict, t: Any) -> dict:
    tt = parse_int_ms(t)
    if tt is None or tt < 0:
        tt = 0
    out = {"t": tt, "lights": {}}
    for light in result.get("lights", []):
        out["lights"][light["id"]] = {
            "name": light["name"],
            "brightness": brightness_at(light, tt),
            "state": state_at(light, tt),
        }
    return out
