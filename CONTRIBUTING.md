# 贡献说明

参与贡献前，先阅读 [项目卡](docs/PROJECT.md)、[规范索引](docs/standards/index.md) 与 [SPEC 索引](specs/README.md)。涉及交互行为、数据契约或构建流程变更时，先说明问题、预期结果、涉及文件与验证方法，再同步更新对应 SPEC。

## 编辑入口与内容契约

课文以 `content/course/<id>.md` 为唯一编辑来源，顺序与分部在 `content/course/syllabus.json`；值班演练以 `content/incidents/<id>.json` 为唯一编辑来源。`content/revision-1/` 是旧课数据，只在新稿到位后用脚本精简，不再改写。实测说明与脚本位于 `labs/linux/` 与 `labs/kubernetes/`。修改时保持稳定 `id`、`revision` 与 `order`，不要手工编辑生成目录 `web/data/`、`web/downloads/` 或 `docs/curriculum/`。

改动 `content/` 或 `labs/` 的公开输入后，通过构建脚本统一重新生成网页数据、Markdown 课程书、覆盖表与两个实验 ZIP，确保同一版本产物一致。详细规则直接以既有规范为准：

- 课文写法、大纲、值班关联与修订规则：见 [内容与数据契约 · 课文格式](docs/standards/content-contract.md#课文格式)。
- 演练结构、`probes[].afterCommand`、`probeCommand`、命令归一与跨阶段冲突校验、教学修复参数：见 [内容与数据契约 · 演练要求](docs/standards/content-contract.md#演练要求)。
- 稳定检查 ID、档案格式版本与课程 `revision` 的区分、完成判定、合并/替换语义、主题外观键与学习档案的隔离：见 [内容与数据契约 · 存档与输入](docs/standards/content-contract.md#存档与输入)。
- 写作风格、事实边界与外部引用要求：见 [写作与来源](docs/standards/writing-and-sources.md)。

新增课文须能单独读懂，含机制图、至少一处预测、课后题、实测环境与公开来源；新增排障演练须保留误判、无效修复与修复后复查。若修复后对象名称或采样窗口变化，仅对确有差异的检查项填写 `afterCommand`，不新增冗余字段，保持既有检查 ID 与旧档语义；新事件收工采用四项条件。

## 本地构建、预览与测试

在仓库根目录运行以下命令。构建与本地静态预览仅使用 Python 3 标准库；自动化测试另需 Node.js、Python Playwright 及已安装的目标浏览器。已验证环境包括 Python 3.9.6、Node.js 22.22.3、Playwright 1.60.0、Chromium 148.0.7778.96 与 WebKit 26.4（以上为实测记录，不构成最低版本承诺）。

```bash
python3 scripts/build.py
python3 scripts/build.py --check
python3 scripts/check.py
```

[检查入口](scripts/check.py) 依次核对生成文件一致性、构建器测试、互动模型与课堂图单测、实测图和学习档案状态机。只想核对生成物时运行 `python3 scripts/build.py --check`；单独更新实测回放与两个 ZIP 可用 `python3 scripts/build.py --labs-only`，提交前仍须完整运行 `python3 scripts/build.py` 与 `python3 scripts/build.py --check`。

### 根路径与子路径本地预览

```bash
# 根路径预览：http://127.0.0.1:8000/
python3 -m http.server 8000 --bind 127.0.0.1 --directory web

# 子路径预览：http://127.0.0.1:8000/kube-atlas/
STAGE="$(mktemp -d)"
mkdir -p "$STAGE/kube-atlas"
cp -R web/. "$STAGE/kube-atlas/"
python3 -m http.server 8000 --bind 127.0.0.1 --directory "$STAGE"
```

预览结束后停止监听并清理临时目录 `rm -rf "$STAGE"`。

### 浏览器端到端检查

```sh
python3 -m pip install playwright
python3 -m playwright install chromium
OUT="$(mktemp -d)"
python3 -B scripts/integrate.py --skip-build --regress --artifacts "$OUT"
```

以上命令测试现有产物，Node 测试各自准备输入，浏览器默认使用 Playwright Chromium。可用 `CHROME` 指定其他 Chromium 可执行文件。单个引擎测试接受 `--artifacts` 或 `KUBE_ATLAS_ARTIFACTS`，都未提供时写入系统临时目录。


设置 `FONT_SOURCE` 为外部字体源目录，`OUT` 为新的仓库外产物目录，执行完整重建与回归：

```sh
python3 -B scripts/integrate.py --font-source "$FONT_SOURCE" --artifacts "$OUT" --regress
```

`integrate.py` 重建数据、课程书、实验包、v=5 模块映射和字体，运行常规检查、全部 Node 入口及 `tests/ui_*.py`。各浏览器测试启动自己的回环静态服务，结束后关闭。报告与截图保存在产物目录中。浏览器使用 Python Playwright 与已安装的 Chromium，默认使用 Playwright Chromium，`CHROME` 可指定浏览器可执行文件。

| 检查范围 | 入口 |
| --- | --- |
| 生成物、构建器、Node 单测、档案状态 | `python3 -B scripts/check.py` |
| 核心浏览器与多行命令 | `python3 -B scripts/check.py --browser --artifacts "$OUT"` |
| 课程页、课文页、继续阅读与旧版记录 | `tests/ui_course.py` |
| 机制图的计算、课与图的对应、压缩后大小 | `tests/figures-node.test.mjs` |
| 机制图逐个点遍后的画面与动画 | `tests/ui_figures.py` |
| 全部课程与阅读到达 | `tests/ui_lessons_integration.py`、`tests/ui_lesson_arrival.py` |
| 全部案例、四项收工条件与旧档 | `tests/ui_cases_integration.py`、`tests/ui_case_resolution.py`、`tests/ui_case_archive.py` |
| 键盘、双外观、子路径与窄屏 | `tests/ui_night_chart.py`、`tests/ui_review_fixes.py` |
| 输出、段落与对象状态 | `tests/ui_text_map.py`、`tests/ui_command_paste.py`、`tests/ui_chart_review.py` |
| 首开与案例增量传输 | `tests/ui_case_transfer.py` |
| 只读离线示例 | `scripts/check_readonly.py --artifacts "$OUT"` |

浏览器脚本均通过 Python 运行并接收 `--artifacts`。提交说明记录实际工具、浏览器版本、覆盖范围和限制；本地检查不代替真实线上入口验收。

## 静态模块与缓存

站内 HTML、CSS、图标、入口脚本和 importmap 统一使用 `?v=5`。新增 ES 模块后运行 `python3 -B scripts/update_cache_map.py`，并通过 `--check` 核对。完整重建入口也会更新映射。准备发布时核对资源缓存、MIME、根路径、子路径和旧档续练，按[维护与恢复](HANDOFF.md)保存恢复点。

## 公开边界与质量核对

- 公开内容统一采用中性示例名称与文档保留网段，不提交个人学习档案、实验执行回执、私有本地路径、真实内网地址、主机身份或凭据。
- 新增或修改实验包须明确前提、权限、资源预算、默认预览、显式执行确认、停止条件与幂等清理，且仅在自己有权操作的隔离环境中验证。
- 网页交互改动须同时核对夜间与亮色双主题、桌面与窄屏排版、键盘导航和减少动态效果（`prefers-reduced-motion`），修改后复验受影响路径。

## 许可与来源

贡献者应确认有权提供所提交内容。应用源码、构建与实验脚本、测试及工程说明按 [MIT](LICENSE) 许可提供；原创课文、问题、讲解、排障叙述、教学图示及生成课文按 [CC BY 4.0](LICENSE-CONTENT) 许可提供，允许署名转载、改编及商业使用。课文中的原创代码片段按代码许可处理。

引用或改编公开复盘、上游讨论或其他外部资料时，须写明原作者、题名、公开链接、原始时间与版本、改编边界及原许可或适用依据。第三方材料沿用各自原许可，不因写入 JSON 或打包分发而变成 MIT 或 CC BY 4.0。详细规则与署名格式见 [许可与署名](docs/standards/licensing-and-attribution.md)。

HTTP 兼容性使用 `tests/ui_http.py` 验证。它使用非安全测试域名和浏览器 DNS 映射，不能用 localhost 或回环 IP 的安全上下文结果替代。完整回归会自动包含该脚本。
