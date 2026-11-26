/* app.js — rehearsal page interaction layer (no framework, no build step). */
(function () {
  "use strict";

  var Timeline = window.Timeline;
  var INITIAL_EXAMPLE = window.__EXAMPLE__ || { lights: [], walkthrough: [] };

  var uidSeq = 0;
  function nextUid() { uidSeq += 1; return "u" + Date.now().toString(36) + "_" + uidSeq; }

  function cloneExample() {
    var data = JSON.parse(JSON.stringify(INITIAL_EXAMPLE));
    (data.lights || []).forEach(function (l) {
      l.uid = nextUid();
      (l.auto || []).forEach(function (c) { c.uid = nextUid(); });
      (l.manual || []).forEach(function (m) { m.uid = nextUid(); });
    });
    return data;
  }

  var state = {
    lights: [],
    walkthrough: INITIAL_EXAMPLE.walkthrough || [],
    time: 0
  };
  var sim = { ok: true, horizon: 10000, errors: [], lights: [] };

  // ------------------------------------------------------------- utilities

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  // Unambiguous form-field lookup (avoids collisions with built-in form
  // properties such as `target` and works in minimal DOM implementations).
  function field(form, name) {
    var el = form.elements && form.elements.namedItem ? form.elements.namedItem(name) : null;
    return el || form.querySelector('[name="' + name + '"]');
  }

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
    });
  }

  function fmtBrightness(v) {
    if (!isFinite(v)) return "—";
    var snapped = Math.abs(v - Math.round(v)) < 1e-9 ? Math.round(v) : Math.round(v * 100) / 100;
    return String(snapped);
  }

  function findSimLight(id) {
    for (var i = 0; i < sim.lights.length; i++) if (sim.lights[i].id === id) return sim.lights[i];
    return null;
  }

  function recompute() {
    sim = Timeline.simulate({ lights: state.lights });
    if (state.time > sim.horizon) state.time = sim.horizon;
  }

  // ------------------------------------------------------------- templates

  var STATE_META = {
    auto: { text: "自动运行", cls: "st-auto" },
    manual_fade: { text: "手动渐变中", cls: "st-fade" },
    manual_hold: { text: "手动保持", cls: "st-hold" },
    releasing: { text: "交回混合中", cls: "st-release" }
  };

  function autoRow(c) {
    return '<li class="entry-row" data-uid="' + c.uid + '">' +
      '<span class="tag tag-auto">自动</span>' +
      '<span class="entry-text"><b>' + c.t + '</b>ms → <b>' + fmtBrightness(c.target) +
      '%</b><span class="dur"> / ' + c.duration + 'ms</span></span>' +
      '<button type="button" class="row-del" data-action="delete-auto" data-uid="' + c.uid +
      '" aria-label="删除该自动指令">✕</button></li>';
  }

  function manualRow(m) {
    var detail = m.kind === "takeover"
      ? '接管 → <b>' + fmtBrightness(m.target) + '%</b><span class="dur"> / ' + m.duration + 'ms</span>'
      : '交回<span class="dur"> / ' + m.duration + 'ms</span>';
    var tag = m.kind === "takeover"
      ? '<span class="tag tag-take">接管</span>'
      : '<span class="tag tag-release">交回</span>';
    return '<li class="entry-row" data-uid="' + m.uid + '">' + tag +
      '<span class="entry-text"><b>' + m.t + '</b>ms ' + detail + '</span>' +
      '<button type="button" class="row-del" data-action="delete-manual" data-uid="' + m.uid +
      '" aria-label="删除该手动动作">✕</button></li>';
  }

  function chartSvg(id) {
    var W = 620, H = 190;
    var grid = "";
    [0, 50, 100].forEach(function (b) {
      var y = 24 + (1 - b / 100) * (H - 40);
      grid += '<line class="grid-line" x1="34" x2="' + (W - 10) + '" y1="' + y + '" y2="' + y + '"/>';
      grid += '<text class="grid-label" x="28" y="' + (y + 4) + '" text-anchor="end">' + b + '</text>';
    });
    return '<svg class="chart" data-role="chart" viewBox="0 0 ' + W + " " + H +
      '" preserveAspectRatio="none" role="img" aria-label="亮度曲线，点击或拖动可定位时刻">' +
      grid +
      '<path data-role="auto-path" class="path-auto" fill="none"></path>' +
      '<path data-role="actual-area" class="area-actual"></path>' +
      '<path data-role="actual-path" class="path-actual" fill="none"></path>' +
      '<line data-role="cursor-line" class="cursor-line" y1="14" y2="' + (H - 16) + '" x1="34" x2="34"></line>' +
      '<circle data-role="cursor-dot" class="cursor-dot" r="5" cx="34" cy="' + (24 + (H - 40)) + '"></circle>' +
      "</svg>";
  }

  function lightCard(l) {
    var autoItems = (l.auto || []).slice().sort(function (a, b) { return a.t - b.t; }).map(autoRow).join("");
    var manualItems = (l.manual || []).slice().sort(function (a, b) { return a.t - b.t; }).map(manualRow).join("");
    return '<article class="light-card" data-light-id="' + esc(l.id) + '" data-testid="light-card">' +
      '<header class="light-head">' +
        '<input class="light-name" data-action="rename" value="' + esc(l.name) +
          '" aria-label="灯具名称" data-testid="light-name">' +
        '<span class="badge st-auto" data-role="state-badge">自动运行</span>' +
        '<span class="brightness" data-testid="brightness">' +
          '<span class="brightness-value" data-role="brightness-value">0</span><span class="brightness-unit">%</span></span>' +
        '<button type="button" class="btn btn-tiny btn-ghost" data-action="delete-light">删除灯具</button>' +
      "</header>" +
      '<div class="chart-wrap">' + chartSvg(l.id) +
        '<div class="chart-legend"><span><i class="swatch sw-actual"></i>实际亮度</span>' +
        '<span><i class="swatch sw-auto"></i>自动亮度（手动期间照常运行）</span>' +
        '<span class="chart-tip">点击 / 拖动曲线也可定位时刻</span></div>' +
      "</div>" +
      '<div class="card-errors" data-role="errors" hidden></div>' +
      '<div class="entry-cols">' +
        '<section class="entry-col">' +
          "<h3>自动灯光指令</h3>" +
          '<ul class="entry-list" data-role="auto-list">' + autoItems + "</ul>" +
          '<form class="entry-form" data-form="auto" autocomplete="off">' +
            '<label>时刻(ms)<input name="t" type="number" min="0" step="1" required placeholder="0"></label>' +
            '<label>目标(%)<input name="target" type="number" min="0" max="100" step="any" required placeholder="0–100"></label>' +
            '<label>时长(ms)<input name="duration" type="number" min="1" step="1" required placeholder="正整数"></label>' +
            '<button type="submit" class="btn btn-primary btn-add">＋ 添加指令</button>' +
          "</form>" +
        "</section>" +
        '<section class="entry-col">' +
          "<h3>手动动作（接管 / 交回）</h3>" +
          '<ul class="entry-list" data-role="manual-list">' + manualItems + "</ul>" +
          '<form class="entry-form manual-form" data-form="manual" autocomplete="off">' +
            '<label>时刻(ms)<input name="t" type="number" min="0" step="1" required placeholder="0"></label>' +
            '<label>动作<select name="kind">' +
              '<option value="takeover">接管：渐变到目标亮度</option>' +
              '<option value="release">交回：混合回自动灯光</option>' +
            "</select></label>" +
            '<label class="target-field">目标(%)<input name="target" type="number" min="0" max="100" step="any" placeholder="0–100"></label>' +
            '<label>时长(ms)<input name="duration" type="number" min="1" step="1" required placeholder="正整数"></label>' +
            '<button type="submit" class="btn btn-primary btn-add">＋ 添加动作</button>' +
          "</form>" +
          '<p class="form-hint">只有手动控制时才能交回；交回途中可再次接管。同一时刻手动动作至多一条。</p>' +
        "</section>" +
      "</div>" +
    "</article>";
  }

  // ------------------------------------------------------------- rendering

  var grid = $("#lights-grid");
  var emptyState = $("#empty-state");
  var globalErrors = $("#global-errors");
  var slider = $("#time-slider");
  var timeInput = $("#time-input");
  var timeDisplay = $("#time-display");
  var wtBody = $("#walkthrough-body");

  function renderErrors() {
    if (!sim.errors.length) {
      globalErrors.hidden = true;
      globalErrors.innerHTML = "";
    } else {
      globalErrors.hidden = false;
      globalErrors.innerHTML = "<b>录入校验：</b><ul>" + sim.errors.map(function (e) {
        var where = e.light_name ? "【" + esc(e.light_name) + "】" : "";
        return "<li>" + where + esc(e.message) + "</li>";
      }).join("") + "</ul>";
    }

    $$(".light-card", grid).forEach(function (card) {
      var l = findSimLight(card.dataset.lightId);
      var box = $("[data-role=errors]", card);
      if (l && l.errors.length) {
        box.hidden = false;
        box.innerHTML = l.errors.map(function (m) { return "⚠ " + esc(m); }).join("<br>");
      } else {
        box.hidden = true;
        box.innerHTML = "";
      }
    });
  }

  function xForT(t, W) {
    var padL = 34, padR = 10;
    return padL + (t / sim.horizon) * (W - padL - padR);
  }
  function yForB(b, H) {
    var padT = 24, padB = 16;
    return padT + (1 - Math.max(0, Math.min(100, b)) / 100) * (H - padT - padB);
  }

  function buildPaths(card) {
    var l = findSimLight(card.dataset.lightId);
    if (!l) return;
    var W = 620, H = 190, N = 520;
    var dActual = "", dAuto = "", dArea = "";
    var baseY = yForB(0, H);
    for (var i = 0; i <= N; i++) {
      var t = (sim.horizon * i) / N;
      var x = xForT(t, W);
      var ba = Timeline.brightnessAt(l, t);
      var bAuto = Timeline.autoBrightnessAt(l, t);
      var ya = yForB(ba, H);
      var yAuto = yForB(bAuto, H);
      dActual += (i === 0 ? "M" : "L") + x.toFixed(2) + " " + ya.toFixed(2);
      dAuto += (i === 0 ? "M" : "L") + x.toFixed(2) + " " + yAuto.toFixed(2);
      if (i === 0) dArea = "M" + x.toFixed(2) + " " + baseY.toFixed(2) + " L" + x.toFixed(2) + " " + ya.toFixed(2);
      else dArea += " L" + x.toFixed(2) + " " + ya.toFixed(2);
    }
    dArea += " L" + xForT(sim.horizon, W).toFixed(2) + " " + baseY.toFixed(2) + " Z";
    $("[data-role=actual-path]", card).setAttribute("d", dActual);
    $("[data-role=actual-area]", card).setAttribute("d", dArea);
    $("[data-role=auto-path]", card).setAttribute("d", dAuto);
  }

  function renderLights() {
    grid.innerHTML = state.lights.map(lightCard).join("");
    emptyState.hidden = state.lights.length > 0;
    bindCharts();
    state.lights.forEach(function (l) {
      var card = $('.light-card[data-light-id="' + cssEscape(l.id) + '"]', grid);
      if (card) buildPaths(card);
    });
    slider.max = String(sim.horizon);
    timeInput.max = String(sim.horizon);
  }

  function cssEscape(s) {
    return window.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/(["\\])/g, "\\$1");
  }

  function renderWalkthrough() {
    if (!state.walkthrough.length) {
      $(".walkthrough-panel").hidden = true;
      return;
    }
    $(".walkthrough-panel").hidden = false;
    wtBody.innerHTML = state.walkthrough.map(function (w, i) {
      return '<tr data-t="' + w.t + '" data-index="' + i + '" data-testid="wt-row">' +
        '<td class="wt-t">' + w.t + ' ms</td>' +
        "<td>" + esc(w.text) + "</td>" +
        '<td class="wt-expect">' + fmtBrightness(w.expect) + "%</td>" +
        '<td class="wt-actual" data-role="wt-actual">—</td>' +
        '<td class="wt-check" data-role="wt-check">—</td>' +
      "</tr>";
    }).join("");

    $$("tr", wtBody).forEach(function (tr) {
      tr.addEventListener("click", function () { setTime(Number(tr.dataset.t)); });
    });
    updateWalkthroughValues();
  }

  function updateWalkthroughValues() {
    $$("tr[data-t]", wtBody).forEach(function (tr) {
      var idx = Number(tr.dataset.index);
      var w = state.walkthrough[idx];
      var l = w.light ? findSimLight(w.light) : sim.lights[0];
      var actCell = $("[data-role=wt-actual]", tr);
      var checkCell = $("[data-role=wt-check]", tr);
      if (!l) { actCell.textContent = "—"; checkCell.textContent = "—"; return; }
      var v = Timeline.brightnessAt(l, w.t);
      actCell.textContent = fmtBrightness(v) + "%";
      var ok = Math.abs(v - Number(w.expect)) < 0.05;
      checkCell.textContent = ok ? "✓ 一致" : "✗ 不符";
      checkCell.className = "wt-check " + (ok ? "check-ok" : "check-bad");
    });
  }

  // Scrubber update: deliberately does NOT rebuild forms/slider while dragging.
  function updateScrub() {
    var t = state.time;
    timeDisplay.textContent = t + " ms";
    if (document.activeElement !== timeInput) timeInput.value = String(t);
    if (document.activeElement !== slider) slider.value = String(t);
    var fillPct = sim.horizon > 0 ? (t / sim.horizon) * 100 : 0;
    slider.style.setProperty("--fill", fillPct.toFixed(2) + "%");

    $$(".light-card", grid).forEach(function (card) {
      var l = findSimLight(card.dataset.lightId);
      if (!l) return;
      var v = Timeline.brightnessAt(l, t);
      var st = Timeline.stateAt(l, t);
      var meta = STATE_META[st] || STATE_META.auto;

      var valEl = $("[data-role=brightness-value]", card);
      valEl.textContent = fmtBrightness(v);
      card.querySelector("[data-testid=brightness]").setAttribute("data-value", v.toFixed(4));

      var badge = $("[data-role=state-badge]", card);
      badge.textContent = meta.text;
      badge.className = "badge " + meta.cls;

      var W = 620, H = 190;
      var x = xForT(t, W);
      var y = yForB(v, H);
      var line = $("[data-role=cursor-line]", card);
      var dot = $("[data-role=cursor-dot]", card);
      line.setAttribute("x1", x.toFixed(2));
      line.setAttribute("x2", x.toFixed(2));
      dot.setAttribute("cx", x.toFixed(2));
      dot.setAttribute("cy", y.toFixed(2));
    });

    $$("tr[data-t]", wtBody).forEach(function (tr) {
      tr.classList.toggle("wt-active", Number(tr.dataset.t) === t);
    });
  }

  function setTime(t) {
    var n = Math.round(Number(t));
    if (!isFinite(n) || n < 0) n = 0;
    if (n > sim.horizon) n = sim.horizon;
    state.time = n;
    updateScrub();
  }

  function renderAll() {
    recompute();
    renderLights();
    renderErrors();
    renderWalkthrough();
    updateScrub();
  }

  // ------------------------------------------------------------- chart drag

  function bindCharts() {
    $$(".chart", grid).forEach(function (svg) {
      function timeFromEvent(ev) {
        var rect = svg.getBoundingClientRect();
        var xView = ((ev.clientX - rect.left) / rect.width) * 620;
        var padL = 34, padR = 10;
        var ratio = (xView - padL) / (620 - padL - padR);
        return Math.max(0, Math.min(sim.horizon, Math.round(ratio * sim.horizon)));
      }
      svg.addEventListener("pointerdown", function (ev) {
        svg.setPointerCapture(ev.pointerId);
        setTime(timeFromEvent(ev));
      });
      svg.addEventListener("pointermove", function (ev) {
        if (ev.buttons === 1 || ev.pointerType === "touch") {
          if (ev.buttons === 1) setTime(timeFromEvent(ev));
        }
      });
      svg.addEventListener("pointerup", function () { /* capture auto-released */ });
    });
  }

  // ------------------------------------------------------------- grid events

  grid.addEventListener("click", function (ev) {
    var btn = ev.target.closest("[data-action]");
    if (!btn || !grid.contains(btn)) return;
    var card = ev.target.closest(".light-card");
    if (!card) return;
    var light = state.lights.filter(function (l) { return l.id === card.dataset.lightId; })[0];
    if (!light) return;
    var action = btn.dataset.action;

    if (action === "delete-light") {
      state.lights = state.lights.filter(function (l) { return l.id !== light.id; });
      renderAll();
      return;
    }
    var uid = btn.dataset.uid;
    if (action === "delete-auto") {
      light.auto = light.auto.filter(function (c) { return c.uid !== uid; });
      renderAll();
    } else if (action === "delete-manual") {
      light.manual = light.manual.filter(function (m) { return m.uid !== uid; });
      renderAll();
    }
  });

  grid.addEventListener("input", function (ev) {
    var action = ev.target.dataset && ev.target.dataset.action;
    if (action === "rename") {
      var card = ev.target.closest(".light-card");
      var light = state.lights.filter(function (l) { return l.id === card.dataset.lightId; })[0];
      if (light) { light.name = ev.target.value; recompute(); renderErrors(); }
    }
  });

  grid.addEventListener("change", function (ev) {
    if (ev.target.name === "kind") toggleManualTarget(ev.target.form);
  });

  function toggleManualTarget(form) {
    if (!form || form.dataset.form !== "manual") return;
    var kind = field(form, "kind").value;
    var label = $(".target-field", form);
    var input = field(form, "target");
    if (kind === "release") {
      label.classList.add("field-off");
      input.disabled = true;
      input.required = false;
      input.value = "";
    } else {
      label.classList.remove("field-off");
      input.disabled = false;
      input.required = true;
    }
  }

  grid.addEventListener("submit", function (ev) {
    var form = ev.target;
    if (!form.dataset || !form.dataset.form) return;
    ev.preventDefault();
    var card = form.closest(".light-card");
    var light = state.lights.filter(function (l) { return l.id === card.dataset.lightId; })[0];
    if (!light) return;

    var t = Number(field(form, "t").value);
    var duration = Number(field(form, "duration").value);
    if (!Number.isInteger(t) || t < 0) { alert("时刻必须是不小于 0 的整数毫秒"); return; }
    if (!Number.isInteger(duration) || duration <= 0) { alert("渐变时长必须是正整数毫秒"); return; }

    if (form.dataset.form === "auto") {
      var target = Number(field(form, "target").value);
      if (!(target >= 0 && target <= 100)) { alert("自动指令目标亮度必须在 0～100% 之间"); return; }
      if (light.auto.some(function (c) { return c.t === t; })) {
        alert("该灯在 " + t + "ms 已有一条自动指令：同一时刻最多一条自动指令。");
        return;
      }
      light.auto.push({ uid: nextUid(), t: t, target: target, duration: duration });
    } else {
      var kind = field(form, "kind").value;
      if (light.manual.some(function (m) { return m.t === t; })) {
        alert("该灯在 " + t + "ms 已有一条手动动作：同一时刻最多一条手动动作。");
        return;
      }
      if (kind === "takeover") {
        var mt = Number(field(form, "target").value);
        if (!(mt >= 0 && mt <= 100)) { alert("接管目标亮度必须在 0～100% 之间"); return; }
        light.manual.push({ uid: nextUid(), t: t, kind: "takeover", target: mt, duration: duration });
      } else {
        light.manual.push({ uid: nextUid(), t: t, kind: "release", duration: duration });
      }
    }
    state.time = Math.max(state.time, 0);
    renderAll();
  });

  // ------------------------------------------------------------- top buttons

  $("#btn-add-light").addEventListener("click", function () {
    var n = state.lights.length + 1;
    state.lights.push({
      uid: nextUid(), id: "light-" + nextUid(), name: "新灯具 " + n,
      auto: [], manual: []
    });
    renderAll();
    var cards = $$(".light-card");
    var last = cards[cards.length - 1];
    if (last) {
      if (typeof last.scrollIntoView === "function") {
        last.scrollIntoView({ behavior: "smooth", block: "center" });
      }
      var nameInput = $("[data-action=rename]", last);
      if (nameInput) { nameInput.focus(); nameInput.select(); }
    }
  });

  $("#btn-example").addEventListener("click", function () {
    var ex = cloneExample();
    state.lights = ex.lights || [];
    state.walkthrough = ex.walkthrough || [];
    state.time = 0;
    stopPlay();
    renderAll();
  });

  $("#btn-clear").addEventListener("click", function () {
    state.lights = [];
    state.walkthrough = [];
    state.time = 0;
    stopPlay();
    renderAll();
  });

  // ------------------------------------------------------------- timeline controls

  slider.addEventListener("input", function () {
    stopPlay();
    setTime(Number(slider.value));
  });
  timeInput.addEventListener("input", function () {
    var v = Number(timeInput.value);
    if (isFinite(v)) setTime(v);
  });
  timeInput.addEventListener("blur", function () { updateScrub(); });

  // ------------------------------------------------------------- playback

  var playBtn = $("#btn-play");
  var speedSel = $("#play-speed");
  var rafId = null;
  var lastTs = null;

  function stopPlay() {
    if (rafId !== null) cancelAnimationFrame(rafId);
    rafId = null;
    lastTs = null;
    playBtn.textContent = "▶ 播放";
    playBtn.setAttribute("aria-pressed", "false");
  }

  function frame(ts) {
    if (lastTs === null) lastTs = ts;
    var dt = ts - lastTs;
    lastTs = ts;
    var speed = Number(speedSel.value) || 1;
    var next = state.time + dt * speed;
    if (next >= sim.horizon) {
      setTime(sim.horizon);
      stopPlay();
      return;
    }
    setTime(next);
    rafId = requestAnimationFrame(frame);
  }

  playBtn.addEventListener("click", function () {
    if (rafId !== null) { stopPlay(); return; }
    if (state.time >= sim.horizon) state.time = 0;
    playBtn.textContent = "⏸ 暂停";
    playBtn.setAttribute("aria-pressed", "true");
    rafId = requestAnimationFrame(frame);
  });

  // ------------------------------------------------------------- boot

  (function init() {
    var ex = cloneExample();
    state.lights = ex.lights || [];
    state.walkthrough = ex.walkthrough || [];
    recompute();
    slider.max = String(sim.horizon);
    slider.value = "0";
    timeInput.max = String(sim.horizon);
    renderAll();
  })();
})();
