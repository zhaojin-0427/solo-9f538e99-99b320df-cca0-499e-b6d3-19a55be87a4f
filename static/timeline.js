/*
 * timeline.js — browser/Node mirror of engine.py.
 *
 * Pure deterministic lighting timeline math. Keep the two implementations in
 * sync; tests/test_engine.py and tests_js/selftest.js assert the same
 * checkpoints.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.Timeline = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  var DEFAULT_HORIZON_MS = 10000;
  var TAIL_MS = 2000;

  var KIND_ALIASES = {
    takeover: "takeover", manual: "takeover", take: "takeover",
    "接管": "takeover", "手动接管": "takeover",
    release: "release", handback: "release", hand_back: "release",
    "hand-over": "release", return: "release",
    "交回": "release", "交回控台": "release"
  };

  function pick(raw) {
    var keys = Array.prototype.slice.call(arguments, 1);
    for (var i = 0; i < keys.length; i++) {
      if (raw[keys[i]] !== undefined && raw[keys[i]] !== null) return raw[keys[i]];
    }
    return null;
  }

  function clamp01(x) { return x < 0 ? 0 : x > 1 ? 1 : x; }
  function lerp(a, b, p) { return a + (b - a) * p; }
  function isNumber(x) {
    return typeof x === "number" && isFinite(x);
  }

  function parseIntMs(v) {
    if (typeof v === "boolean") return null;
    if (typeof v === "number" && isFinite(v) && Math.floor(v) === v) return v;
    if (typeof v === "string") {
      var s = v.trim();
      if (s === "") return null;
      var n = Number(s);
      if (isFinite(n) && Math.floor(n) === n) return n;
    }
    return null;
  }

  function parseDuration(v) {
    var d = parseIntMs(v);
    return d !== null && d > 0 ? d : null;
  }

  function parseBrightness(v) {
    var b;
    if (isNumber(v)) b = v;
    else if (typeof v === "string") b = Number(v.trim().replace(/%$/, ""));
    else return null;
    if (!isFinite(b) || b < 0 || b > 100) return null;
    return b;
  }

  function normalizeKind(v) {
    if (v === null || v === undefined) return null;
    var key = String(v).trim().toLowerCase().replace(/-/g, "_").replace(/ /g, "_");
    if (KIND_ALIASES[key]) return KIND_ALIASES[key];
    return KIND_ALIASES[String(v).trim()] || null;
  }

  // ---------------------------------------------------------------- auto curve

  function buildAutoPieces(cmds, horizon) {
    if (!cmds.length) return [{ t0: 0, t1: horizon, b0: 0, b1: 0 }];

    var n = cmds.length;
    var starts = new Array(n).fill(0);
    for (var i = 1; i < n; i++) {
      var prev = cmds[i - 1];
      var p = clamp01((cmds[i].t - prev.t) / prev.duration);
      starts[i] = lerp(starts[i - 1], prev.target, p);
    }

    var pieces = [];
    if (cmds[0].t > 0) pieces.push({ t0: 0, t1: cmds[0].t, b0: 0, b1: 0 });

    for (i = 0; i < n; i++) {
      var c = cmds[i];
      var fadeEnd = c.t + c.duration;
      var nextT = i + 1 < n ? cmds[i + 1].t : null;
      if (nextT !== null && nextT < fadeEnd) {
        pieces.push({ t0: c.t, t1: nextT, b0: starts[i], b1: starts[i + 1] });
      } else {
        pieces.push({ t0: c.t, t1: fadeEnd, b0: starts[i], b1: c.target });
        if (nextT !== null && nextT > fadeEnd) {
          pieces.push({ t0: fadeEnd, t1: nextT, b0: c.target, b1: c.target });
        }
      }
    }

    var last = cmds[n - 1];
    var lastEnd = last.t + last.duration;
    if (horizon > lastEnd) {
      pieces.push({ t0: lastEnd, t1: horizon, b0: last.target, b1: last.target });
    }
    return pieces;
  }

  function evalPieces(pieces, t) {
    if (!pieces.length) return 0;
    if (t <= pieces[0].t0) return pieces[0].b0;
    for (var i = 0; i < pieces.length; i++) {
      var p = pieces[i];
      if (t <= p.t1) {
        var dt = p.t1 - p.t0;
        if (dt <= 0) return p.b1;
        var r = clamp01((t - p.t0) / dt);
        return lerp(p.b0, p.b1, r);
      }
    }
    return pieces[pieces.length - 1].b1;
  }

  // ------------------------------------------------------------------ phases

  function evalCur(cur, t, autoEval) {
    if (cur.kind === "auto") return autoEval(t);
    if (cur.kind === "fade") {
      var r = clamp01((t - cur.t0) / (cur.t1 - cur.t0));
      return lerp(cur.b0, cur.b1, r);
    }
    if (cur.kind === "hold") return cur.b;
    if (cur.kind === "release") {
      var p = clamp01((t - cur.t0) / cur.dur);
      return lerp(cur.b0, autoEval(t), p);
    }
    return 0;
  }

  function closePhase(cur, t, autoEval) {
    var t0 = cur.t0;
    if (t < t0) return [];

    if (cur.kind === "auto") {
      return t === t0 ? [] : [{ kind: "auto", t0: t0, t1: t }];
    }
    if (cur.kind === "fade") {
      var end = cur.t1;
      if (t <= t0) return [];
      if (t < end) {
        return [{ kind: "fade", t0: t0, t1: t, b0: cur.b0, b1: evalCur(cur, t, autoEval) }];
      }
      var out = [{ kind: "fade", t0: t0, t1: end, b0: cur.b0, b1: cur.b1 }];
      if (t > end) out.push({ kind: "hold", t0: end, t1: t, b: cur.b1 });
      return out;
    }
    if (cur.kind === "hold") {
      return t === t0 ? [] : [{ kind: "hold", t0: t0, t1: t, b: cur.b }];
    }
    if (cur.kind === "release") {
      if (t <= t0) return [];
      var nominalEnd = cur.t0 + cur.dur;
      return [{ kind: "release", t0: t0, t1: Math.min(t, nominalEnd), dur: cur.dur, b0: cur.b0 }];
    }
    return [];
  }

  function buildPhases(manual, autoEval, horizon, errors) {
    var phases = [];
    var cur = { kind: "auto", t0: 0 };

    manual.forEach(function (a) {
      var t = a.t;

      if (cur.kind === "release" && t >= cur.t0 + cur.dur) {
        var end0 = cur.t0 + cur.dur;
        phases = phases.concat(closePhase(cur, end0, autoEval));
        phases.push({ kind: "auto", t0: end0, t1: t });
        cur = { kind: "auto", t0: t };
      }

      if (a.kind === "takeover") {
        var bt = evalCur(cur, t, autoEval);
        phases = phases.concat(closePhase(cur, t, autoEval));
        cur = { kind: "fade", t0: t, t1: t + a.duration, b0: bt, b1: a.target };
      } else {
        if (cur.kind !== "fade" && cur.kind !== "hold") {
          if (cur.kind === "release") {
            errors.push("t=" + t + "ms：交回仍在进行中，不能再次发起交回；如需重新手动调光，请先在交回途中接管。");
          } else {
            errors.push("t=" + t + "ms：当前不在手动控制状态，无法交回；请先添加一条接管动作。");
          }
          return;
        }
        var br = evalCur(cur, t, autoEval);
        phases = phases.concat(closePhase(cur, t, autoEval));
        cur = { kind: "release", t0: t, t1: t + a.duration, dur: a.duration, b0: br };
      }
    });

    if (cur.kind === "release" && horizon >= cur.t0 + cur.dur) {
      var end = cur.t0 + cur.dur;
      phases = phases.concat(closePhase(cur, end, autoEval));
      if (horizon > end) phases.push({ kind: "auto", t0: end, t1: horizon });
    } else {
      phases = phases.concat(closePhase(cur, horizon, autoEval));
    }

    if (!phases.length) phases = [{ kind: "auto", t0: 0, t1: horizon }];
    if (phases[0].t0 > 0) phases.unshift({ kind: "auto", t0: 0, t1: phases[0].t0 });
    return phases;
  }

  function phaseAt(phases, t) {
    if (!phases.length) return { kind: "auto", t0: 0, t1: 0 };
    var chosen = phases[0];
    for (var i = 0; i < phases.length; i++) {
      if (phases[i].t0 <= t) chosen = phases[i];
      else break;
    }
    return chosen;
  }

  function evalPhase(p, pieces, t) {
    if (p.kind === "auto") return evalPieces(pieces, t);
    if (p.kind === "fade") {
      var dt = p.t1 - p.t0;
      var r = dt <= 0 ? 0 : clamp01((t - p.t0) / dt);
      return lerp(p.b0, p.b1, r);
    }
    if (p.kind === "hold") return p.b;
    if (p.kind === "release") {
      var prog = clamp01((t - p.t0) / p.dur);
      return lerp(p.b0, evalPieces(pieces, t), prog);
    }
    return 0;
  }

  function brightnessAt(lightResult, t) {
    t = Math.max(0, Number(t) || 0);
    var phases = lightResult.phases || [];
    return evalPhase(phaseAt(phases, t), lightResult.auto_pieces || [], t);
  }

  function stateAt(lightResult, t) {
    var p = phaseAt(lightResult.phases || [], Math.max(0, Number(t) || 0));
    if (p.kind === "fade") return "manual_fade";
    if (p.kind === "hold") return "manual_hold";
    if (p.kind === "release") return "releasing";
    return "auto";
  }

  // ------------------------------------------------------------- parsing/API

  function parseAuto(raw, path, errors) {
    if (!raw || typeof raw !== "object") { errors.push(path + "：自动指令必须是对象"); return null; }
    var errs = [];
    var t = parseIntMs(pick(raw, "t", "time", "at", "start"));
    if (t === null || t < 0) errs.push(path + ".t：时刻必须是不小于 0 的整数毫秒");
    var dur = parseDuration(pick(raw, "duration", "dur", "fade", "fade_ms"));
    if (dur === null) errs.push(path + ".duration：渐变时长必须是正整数毫秒");
    var target = parseBrightness(pick(raw, "target", "brightness", "value", "level", "to"));
    if (target === null) errs.push(path + ".target：目标亮度必须是 0～100 之间的数值（%）");
    if (errs.length) { Array.prototype.push.apply(errors, errs); return null; }
    var item = { t: t, duration: dur, target: target };
    if (raw.uid !== undefined && raw.uid !== null) item.uid = raw.uid;
    return item;
  }

  function parseManual(raw, path, errors) {
    if (!raw || typeof raw !== "object") { errors.push(path + "：手动动作必须是对象"); return null; }
    var errs = [];
    var t = parseIntMs(pick(raw, "t", "time", "at", "start"));
    if (t === null || t < 0) errs.push(path + ".t：时刻必须是不小于 0 的整数毫秒");
    var dur = parseDuration(pick(raw, "duration", "dur", "fade", "fade_ms"));
    if (dur === null) errs.push(path + ".duration：渐变时长必须是正整数毫秒");
    var kind = normalizeKind(pick(raw, "kind", "type", "action", "do"));
    if (kind === null) errs.push(path + ".kind：手动动作类型必须是 takeover（接管）或 release（交回）");
    var target = parseBrightness(pick(raw, "target", "brightness", "value", "level", "to"));
    if (kind === "takeover" && target === null) {
      errs.push(path + ".target：接管目标亮度必须是 0～100 之间的数值（%）");
    }
    if (errs.length) { Array.prototype.push.apply(errs, errs); return null; }
    var item = { t: t, duration: dur, kind: kind };
    if (kind === "takeover") item.target = target;
    if (raw.uid !== undefined && raw.uid !== null) item.uid = raw.uid;
    return item;
  }

  function computeHorizon(lights, requested) {
    var wanted = parseIntMs(requested);
    if (wanted !== null && wanted > 0) return wanted;
    var end = 0;
    lights.forEach(function (l) {
      (l.auto || []).forEach(function (c) { end = Math.max(end, c.t + c.duration, c.t); });
      (l.manual || []).forEach(function (m) { end = Math.max(end, m.t + m.duration, m.t); });
    });
    return end <= 0 ? DEFAULT_HORIZON_MS : end + TAIL_MS;
  }

  function simulate(scenario) {
    var topErrors = [];
    var rawLights;
    if (Array.isArray(scenario)) rawLights = scenario;
    else if (scenario && Array.isArray(scenario.lights)) rawLights = scenario.lights;
    else if (scenario && (scenario.auto || scenario.manual)) rawLights = [scenario];
    else rawLights = null;

    if (!rawLights) {
      return {
        ok: false, horizon: DEFAULT_HORIZON_MS,
        errors: [{ light_id: null, message: "场景必须包含 lights 数组" }],
        lights: []
      };
    }

    var parsed = [];
    var allErrors = [];

    rawLights.forEach(function (rawLight, li) {
      var path = "lights[" + li + "]";
      var lightErrors = [];
      if (!rawLight || typeof rawLight !== "object") {
        allErrors.push({ light_id: null, message: path + "：灯具必须是对象" });
        return;
      }
      var id = rawLight.id === undefined || rawLight.id === null ? "light-" + (li + 1) : String(rawLight.id);
      var name = rawLight.name || ("灯具 " + (li + 1));

      var rawAuto = rawLight.auto || [];
      var rawManual = rawLight.manual || [];
      if (!Array.isArray(rawAuto)) { lightErrors.push("auto：必须是指令数组"); rawAuto = []; }
      if (!Array.isArray(rawManual)) { lightErrors.push("manual：必须是动作数组"); rawManual = []; }

      var autoCmds = [];
      var seenAuto = {};
      rawAuto.forEach(function (rawCmd, ai) {
        var item = parseAuto(rawCmd, path + ".auto[" + ai + "]", lightErrors);
        if (!item) return;
        if (seenAuto[item.t]) {
          lightErrors.push("自动指令 t=" + item.t + "ms：同一时刻最多一条自动指令，已忽略重复条目");
          return;
        }
        seenAuto[item.t] = true;
        autoCmds.push(item);
      });
      autoCmds.sort(function (a, b) { return a.t - b.t; });

      var manual = [];
      var seenManual = {};
      rawManual.forEach(function (rawAct, mi) {
        var item = parseManual(rawAct, path + ".manual[" + mi + "]", lightErrors);
        if (!item) return;
        if (seenManual[item.t]) {
          lightErrors.push("手动动作 t=" + item.t + "ms：同一时刻最多一条手动动作，已忽略重复条目");
          return;
        }
        seenManual[item.t] = true;
        manual.push(item);
      });
      manual.sort(function (a, b) { return a.t - b.t; });

      parsed.push({ id: id, name: String(name), errors: lightErrors, auto: autoCmds, manual: manual });
    });

    var horizon = computeHorizon(parsed, scenario && !Array.isArray(scenario) ? scenario.horizon : null);

    var resultLights = parsed.map(function (pl) {
      var lightErrors = pl.errors.slice();
      var pieces = buildAutoPieces(pl.auto, horizon);
      var autoEval = function (t) { return evalPieces(pieces, t); };
      var phases = buildPhases(pl.manual, autoEval, horizon, lightErrors);
      var result = {
        id: pl.id,
        name: pl.name,
        errors: lightErrors,
        auto_commands: pl.auto,
        manual_actions: pl.manual,
        auto_pieces: pieces,
        phases: phases
      };
      lightErrors.forEach(function (msg) {
        allErrors.push({ light_id: pl.id, light_name: pl.name, message: msg });
      });
      return result;
    });

    return { ok: allErrors.length === 0, horizon: horizon, errors: allErrors, lights: resultLights };
  }

  function autoBrightnessAt(lightResult, t) {
    return evalPieces(lightResult.auto_pieces || [], Math.max(0, Number(t) || 0));
  }

  return {
    simulate: simulate,
    brightnessAt: brightnessAt,
    autoBrightnessAt: autoBrightnessAt,
    stateAt: stateAt,
    // exported for tests
    _internal: { buildAutoPieces: buildAutoPieces, buildPhases: buildPhases, evalPieces: evalPieces }
  };
});
