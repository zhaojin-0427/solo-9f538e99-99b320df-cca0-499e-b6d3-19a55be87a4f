# 完工报告：剧场灯光手动调光 / 交回控台演练台

## 一、实现内容

### 1. 演算内核（`engine.py`；浏览器端 `static/timeline.js` 为同规则对齐实现）

- 时间域：时刻 `t ≥ 0`、渐变时长 `d > 0`，均为整数毫秒；目标亮度 0～100（%）。
  对 `1.5` 时长、负时刻、`120%` 亮度、布尔值等均有校验；也兼容整数值字符串与常见字段别名。
- 每盏灯从 **0%** 起步。
- 自动曲线：每条指令从「当时的自动亮度」线性渐变到目标值；新指令可打断未完成的渐变，
  从当前插值继续；手动期间自动曲线照常推进（用预计算起点 + 分段线性 `auto_pieces` 表示）。
- 接管：任何状态可发起，从接管时刻的**实际亮度**（可能是自动值、手动渐变值或交回混合值）
  线性渐变到目标，之后保持。
- 交回：仅在直接手动状态（`fade` / `hold`）接受。公式严格按需求：
  `actual(t) = (1−p)·B交回起点 + p·auto(t)`，`p=(t−t₀)/d`，
  其中 `auto(t)` 是**每个时刻变化中的自动亮度**；p=1 时无缝恢复自动。
- 交回途中再次接管：交回相位在接管时刻截断，新渐变的 `b0` 取混合曲线当前值。
- 状态机三态 `auto / manual(fade|hold) / releasing`：
  无接管的交回 → 报错并忽略；交回进行中再次交回 → 报错（语义约定，见「缺项与说明」）；
  交回自然结束后再交回 → 同样按「不在手动控制状态」报错。
- 唯一性：每灯自动指令同时刻唯一、手动动作同时刻唯一；自动与手动可共享同一时刻
  （该时刻新自动渐变的起点等于旧自动值，不产生跳变）。
- 校验按**时刻排序后**进行，与录入顺序无关：先填交回、后补更早的接管，错误会自动消除。
- 纯函数 `simulate(scenario)` → JSON 安全的分段结果；`brightness_at()` / `state_at()`
  用「右连续相位」取值，保证边界时刻归属于新动作且两端数值连续。

### 2. Flask 服务（`app.py`）

- `GET /` 服务端注入示例并渲染中文演练页；`GET /api/example`、`GET /api/health`。
- `POST /api/simulate`：返回校验错误、horizon、自动分段与实际亮度相位。
- `POST /api/brightness`：`{scenario, time}` 返回各灯亮度与状态，便于程序化核对。
- 域校验错误以 `ok:false + errors[]` 与 HTTP 200 返回（结构化、可直接展示）；非 JSON 请求体返回 400。
- 镜像用 gunicorn（2 workers）启动 `app:app`，非 root 用户运行，带 `/api/health` 健康检查。

### 3. 演练网页（`templates/index.html` + `static/app.js` + `style.css`）

- 暗色控台风格、响应式双列灯卡；可增删灯具、改名、逐灯录入/删除自动指令与接管/交回动作。
- 表单约束 + JS 二次校验 + 服务端引擎校验三重；同时刻重复会被前端拦截，
  时序类错误（如无接管就交回）显示在顶部错误栏与对应灯卡。
- 时间轴四种操作：滑块拖动（step=1ms，已填充进度）、精确毫秒输入框、
  曲线图上点击/拖动（Pointer Events + setPointerCapture）、播放（0.5/1/2/4×）。
- 每张灯卡的读数、状态徽章、游标、曲线上的高亮点随拖动**同步、无异步往返**更新
  （浏览器跑 `timeline.js`，与 Python 同规则），拖动过程不重建表单，焦点/拖拽不被打断。
- SVG 曲线：橙色实线+面积为实际亮度，青色虚线为后台自动亮度，白色游标。
- 内置示例含 12 步「演算脚本」表：每步给出手算预期、页面实时引擎实测值与 ✓ 核对，
  点击行即跳转到该时刻——直接覆盖「交回中自动灯光变化 + 再次接管」。

### 4. 示例（`example_data.py`，打开页面即载入）

- 面光 A：`0ms→100%/1000`、`2000ms→0%/1000`、`5000ms→60%/1000`；
  `1000ms 接管→20%/1000`、`2000ms 交回/2000`、`3000ms 再次接管→80%/1000`、`4000ms 交回/1000`。
- 顶光 B：独立的第二盏灯，演示自动段中接管与移动自动值交回
  （2750ms=45、4250ms=57.8125、4500ms=67.5）。

### 5. 交付/部署物

- `Dockerfile`（python:3.12-slim + 锁定的 `requirements.txt`：Flask 3.1.3、gunicorn 23.0.0）。
- `compose.yaml` 与内容相同的 `docker-compose.yml`（兼容 Compose v1 文件名）：
  端口 `5000:5000`、健康检查、restart 策略。
- `README.md`（启动、用法、公式、API、测试）、本报告、`docs/` 实测截图两张。

## 二、自测过程与实测结果

所有命令在本工作区执行；Python 测试使用临时虚拟环境 `/tmp/venv`（沙箱系统 Python 无 pip/Flask）。

### 1. Python 引擎 + HTTP 接口：`pytest`

```
$ /tmp/venv/bin/python -m pytest /workspace
31 passed in 0.16s
```

覆盖：0% 起步、线性自动渐变、指令打断、接管从实际值渐变并保持、手动期间自动继续、
**示例全部 16 个检查点（含 t=2500 → 27.5、t=2750 → 21.875 的逐步复算）**、
交回状态徽章与结束恢复自动、交回途中再次接管、第二盏灯独立性、
无接管交回/交回中重复交回/交回结束后再交回三类非法时序、
同时刻重复自动/手动、自动与手动同时刻可共存、字段边界参数化、接管缺目标、
重复与往返取值完全相等（精确 `==`）、录入逆序不影响结果、事件边界无跳变、
Flask 首页/示例/模拟/亮度接口/400。

关键实测（直接调 API）：

```
POST /api/brightness {"time":2500, ...示例...}
→ front-a: brightness 27.5, state "releasing"
→ top-b:   brightness 80.0, state "manual_fade"   # 2500 恰为接管起点，右连续
```

### 2. 浏览器端同款引擎：Node 对齐自测

```
$ node tests_js/selftest.js
ok  headline front-a checkpoints: 16
ok  state badges
ok  top-b independence + moving-auto blend
ok  back-and-forth determinism
ok  validation rules
ok  entry-order independence
ALL JS SELF-TESTS PASSED
```

### 3. 真实 DOM 交互（jsdom 25 对运行中的 Flask 页面）

```
24 DOM CHECKS PASSED
```

包含：初始 0%、滑块 max=8000、拖到 2500 显示 `27.5` + 「交回混合中」、
3000 显示 `10` + 「手动渐变中」（再次接管）、**拖回 2500 仍为 `27.5`**、
精确时刻框 5500→30 / 1500→60、演算表 12 行全部 ✓、点表格行跳转、
添加灯具、三个表单提交流程、交回时目标框自动禁用、非法交回出现全局错误、
同时刻重复被 alert 拦截、删除动作行、重载示例复位。
（该测试还真的抓到并促使修复了一个隐患：表单字段不能用 `form.target` 这类
与内置属性冲突的直接访问，已统一改为 `elements.namedItem()`。）

### 4. 真实 Chromium（Playwright 1.58 + headless shell）

沙箱缺 `libnspr4.so` 等系统库且无 root，通过 `apt-get download` 取 16 个 deb
解包到 `/tmp/debs` 并以 `LD_LIBRARY_PATH` 运行；另装文泉驿字体以便截图显示中文。
实测输出：

```
cards: 2
at 2500 brightness: 27.5 badge: 交回混合中
after Home+300 arrows: t = 300 brightness = 30      # 键盘逐 ms 拖动
mouse drag ~3000: t = 2978 brightness = 11.3        # 鼠标拖动（含滑块内边距误差，数值与公式一致）
back to 2500: 27.5                                   # 往返一致性
walkthrough ok/bad: 12 0
JS errors: none
```

截图：`docs/screenshot-t2500.png`（2500ms，27.5%，交回混合中）、
`docs/screenshot-full.png`（整页含 12 步全绿演算表）。

### 5. 部署相关实测

- `gunicorn --bind 127.0.0.1:5055 --workers 2 app:app` 实际启动，
  `GET /api/health` → `{"ok":true}`；`POST /api/brightness` 计算正确。
- `pip install -r requirements.txt` 可解析，版本 Flask 3.1.3 / gunicorn 23.0.0。
- `compose.yaml`、`docker-compose.yml` 均经 PyYAML 解析，服务名与 `5000:5000` 端口正确。
- `node --check static/app.js`、`static/timeline.js` 语法通过。

## 三、缺项与说明（如实列出）

1. **本沙箱没有 Docker 引擎**（`docker: command not found`），因此
   `docker compose up --build` 的镜像构建/启动未能在本环境实跑验证；
   已用「锁定依赖可安装 + gunicorn 实启动 + Compose YAML 解析」尽量前移验证，
   但首次在评审机构建时仍可能出现网络拉取基础镜像/pip 包之类的环境问题。
2. **未接 DMX/Art-Net 等真实灯光协议**，也没有音频/控台硬件对接——题目要求的是
   手动调光交回控台的**逻辑演练网页**，输出为亮度数值与曲线。
3. **无服务端持久化/多会话**：录入状态保存在浏览器内存，刷新页面会回到内置示例；
   引擎本身无状态，第三方可直接 POST JSON 调用。需要的话可再加 localStorage 或后端存储。
4. **一条语义约定需说明**：需求只明确「交回途中可再次接管」，未规定交回途中能否再次交回。
   本实现把「交回中」视为独立于直接手动的过渡态，**拒绝重复交回并提示先接管**
   （README 规则区与页内说明均已写明）；若期望「允许用新时长重新开始交回」，
   只需调整 `engine.build_phases` 与 `timeline.js` 中 `cur.kind === "release"` 分支，
   其余公式不变。
5. 播放功能做了代码与语法检查，但未用浏览器自动化逐帧断言；拖动/输入/曲线三条
   查询路径均已实测。
6. 沙箱截图中的中文最初因缺字体显示为方框，已在**测试系统用户字体目录**加装字体后重截；
   应用本身始终输出正确的中文文本与 `lang="zh-CN"`，Docker 镜像内不需要中文字体
   （页面由访问者的浏览器渲染字体）。
7. 按环境约定**未创建 git 提交**，所有改动均在工作区未跟踪文件中，等待你确认后再提交。
