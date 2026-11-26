"""Built-in rehearsal example.

Light 1 (面光 A) is the headline case: the auto curve is moving *during* the
release crossfade, and the operator takes over again halfway through release.

Hand-computed checkpoints for 面光 A
------------------------------------
auto commands: 0ms ->100%/1000ms, 2000ms ->0%/1000ms, 5000ms ->60%/1000ms
manual: takeover 1000ms ->20%/1000ms
        release  2000ms /2000ms
        takeover 3000ms ->80%/1000ms   (mid-release re-takeover)
        release  4000ms /1000ms

t= 500 auto 50
t=1000 actual 100 at takeover start
t=1500 manual fade 100->20 => 60
t=2000 20 (hold); release starts, auto is 100 at that instant
t=2500 p=.25, auto=50  => .75*20 + .25*50 = 27.5
t=3000 p=.5,  auto=0   => 10; re-takeover starts from 10
t=3500 manual 10->80 halfway => 45
t=4000 80; second release starts
t=4500 p=.5, auto=0 => 40
t=5000 0, release completes, auto resumes; auto cmd 5000 ->60 starts
t=5500 auto 30
t=6000 60
"""

from __future__ import annotations

EXAMPLE_SCENARIO = {
    "name": "交回中自动变化 + 再次接管（示例）",
    "lights": [
        {
            "id": "front-a",
            "name": "面光 A",
            "auto": [
                {"t": 0, "target": 100, "duration": 1000},
                {"t": 2000, "target": 0, "duration": 1000},
                {"t": 5000, "target": 60, "duration": 1000},
            ],
            "manual": [
                {"t": 1000, "kind": "takeover", "target": 20, "duration": 1000},
                {"t": 2000, "kind": "release", "duration": 2000},
                {"t": 3000, "kind": "takeover", "target": 80, "duration": 1000},
                {"t": 4000, "kind": "release", "duration": 1000},
            ],
        },
        {
            "id": "top-b",
            "name": "顶光 B",
            "auto": [
                {"t": 0, "target": 80, "duration": 2000},
                {"t": 4000, "target": 30, "duration": 2000},
            ],
            "manual": [
                {"t": 2500, "kind": "takeover", "target": 10, "duration": 500},
                {"t": 3500, "kind": "release", "duration": 1000},
            ],
        },
    ],
    "walkthrough": [
        {"t": 500, "light": "front-a", "expect": 50.0,
         "text": "0–1000ms：第一条自动指令，0%→100%，此刻自动亮度 50%。"},
        {"t": 1000, "light": "front-a", "expect": 100.0,
         "text": "接管时刻：从当时实际亮度 100% 起，1s 渐变到 20%。"},
        {"t": 1500, "light": "front-a", "expect": 60.0,
         "text": "手动渐变半途：100 与 20 的中点 = 60%。"},
        {"t": 2000, "light": "front-a", "expect": 20.0,
         "text": "手动保持 20%；此刻第二条自动指令启动（100%→0%），同时发起 2s 交回。"},
        {"t": 2500, "light": "front-a", "expect": 27.5,
         "text": "交回进度 25%：当时自动亮度已降到 50%，实际 = 0.75×20 + 0.25×50 = 27.5%。"},
        {"t": 3000, "light": "front-a", "expect": 10.0,
         "text": "交回进度 50%：自动亮度为 0%，实际 = 10%；此时再次接管，从 10% 渐变到 80%。"},
        {"t": 3500, "light": "front-a", "expect": 45.0,
         "text": "再次接管后的手动渐变半途：10%→80%，中点 45%。"},
        {"t": 4000, "light": "front-a", "expect": 80.0,
         "text": "到达手动目标 80%；再次发起 1s 交回（自动亮度此时为 0%）。"},
        {"t": 4500, "light": "front-a", "expect": 40.0,
         "text": "第二次交回半途：0.5×80 + 0.5×0 = 40%。"},
        {"t": 5000, "light": "front-a", "expect": 0.0,
         "text": "交回结束 = 自动亮度 0%，恢复自动；第三条自动指令此刻启动。"},
        {"t": 5500, "light": "front-a", "expect": 30.0,
         "text": "已恢复自动：0%→60% 渐变半途 = 30%。"},
        {"t": 6000, "light": "front-a", "expect": 60.0,
         "text": "自动渐变完成，停在 60%。来回拖动时间轴，同一时刻结果始终一致。"},
    ],
}
