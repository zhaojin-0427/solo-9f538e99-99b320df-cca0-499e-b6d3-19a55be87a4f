"""Flask rehearsal page for manual lighting takeover / console hand-back."""

from __future__ import annotations

import os

from flask import Flask, jsonify, render_template, request

from engine import brightness_map, simulate
from example_data import EXAMPLE_SCENARIO

app = Flask(__name__)


@app.get("/")
def index():
    return render_template("index.html", example=EXAMPLE_SCENARIO)


@app.get("/api/health")
def health():
    return jsonify({"ok": True})


@app.get("/api/example")
def get_example():
    return jsonify(EXAMPLE_SCENARIO)


@app.post("/api/simulate")
def post_simulate():
    scenario = request.get_json(silent=True)
    if scenario is None:
        return jsonify({"ok": False, "errors": [
            {"light_id": None, "message": "请求体必须是 JSON 场景对象"}
        ], "lights": [], "horizon": 10000}), 400
    # Domain validation errors are returned with ok=false and HTTP 200 so the
    # page / scripts can read the structured messages directly.
    return jsonify(simulate(scenario))


@app.post("/api/brightness")
def post_brightness():
    body = request.get_json(silent=True)
    if body is None:
        return jsonify({"ok": False, "error": "请求体必须是 JSON"}), 400
    if isinstance(body.get("scenario"), (dict, list)):
        scenario = body["scenario"]
        t = body.get("time", body.get("t", 0))
    else:
        scenario = body
        t = body.get("time", body.get("t", 0))
    result = simulate(scenario)
    payload = brightness_map(result, t)
    payload["ok"] = result["ok"]
    payload["errors"] = result["errors"]
    return jsonify(payload)


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "5000"))
    app.run(host="0.0.0.0", port=port, debug=False)
