# 贡献说明

参与贡献前，先阅读 [项目卡](docs/PROJECT.md)、[规范索引](docs/standards/index.md) 与 [SPEC 索引](specs/README.md)。涉及交互行为、数据契约或构建流程变更时，先说明问题、预期结果、涉及文件与验证方法，再同步更新对应 SPEC。

## 编辑入口与内容契约

课程与值班演练以 `content/<group>/<id>.json`（`kernel`、`runtime`、`cluster`、`incidents`）为唯一编辑来源，实测说明与脚本位于 `labs/linux/` 与 `labs/kubernetes/`。修改时保持稳定 `id`、`revision` 与 `order`，不要手工编辑生成目录 `web/data/`、`web/downloads/` 或 `docs/curriculum/`。

改动 `content/` 或 `labs/` 的公开输入后，通过构建脚本统一重新生成网页数据、74 页 Markdown 课程书、覆盖表与两个实验 ZIP，确保同一版本产物一致。详细规则直接以既有规范为准：

- 课程结构、`probes[].afterCommand`、`probeCommand`、命令归一与跨阶段冲突校验、教学修复参数：见 [内容与数据契约 · 课程与演练要求](docs/standards/content-contract.md#课程与演练要求)。
- 稳定检查 ID、档案格式版本与课程 `revision` 的区分、完成判定、合并/替换语义、主题外观键与学习档案的隔离：见 [内容与数据契约 · 存档与输入](docs/standards/content-contract.md#存档与输入)。
- 写作风格、事实边界与外部引用要求：见 [写作与来源](docs/standards/writing-and-sources.md)。

新增原理课须含问题、操作、观察、解释、反例、课后题、版本与公开依据；新增排障演练须保留误判、无效修复与修复后复查。若修复后对象名称或采样窗口变化，仅对确有差异的检查项填写 `afterCommand`，不新增冗余字段，也不改变既有检查 ID 与 `verify` 门槛。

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

在装有 Python Playwright 和目标浏览器的环境中运行以下入口。`--artifacts` 必须指向仓库外尚不存在的新目录；示例先创建临时父目录 `$OUT`，由脚本新建 `browser` 与 `webkit` 子目录。

```bash
OUT="$(mktemp -d)"
python3 scripts/check.py --browser --artifacts "$OUT/browser"
python3 tests/journeys.py --engine webkit --full-at root --artifacts "$OUT/webkit"
```

`scripts/check.py --browser` 会在回环地址提供临时静态站点，自动发现全部 `tests/ui_*.py`（包括主交互与体验检查 `tests/ui_experience.py`、修后阶段命令与提示检查 `tests/ui_phase_commands.py`、课堂图与常用检索词检查 `tests/ui_workbench.py`，以及条件对照、模型、实测和韧性专项，均接收 `--url` 与 `--artifacts`），并运行完整旅程测试（`check.py` 给旅程测试 450 秒超时，常规专项 180 秒）。结束后查看 `$OUT/browser/summary.json` 及对应目录结果，不要把截图、日志或临时档案放进仓库。

单独定位问题时，可直接运行下表入口：

| 检查范围 | 从仓库根运行 |
| --- | --- |
| 生成与校验规则 | `python3 -m unittest discover -s tests -p 'build*.py'` |
| 互动模型、课堂图与实测图 | `node --test tests/*.test.mjs` |
| 学习档案与错项复习 | `node tests/ui_state.mjs web` 与 `node tests/ui_p2_records.mjs web` |
| 40 课、17 案与跨路径恢复（Chromium） | `python3 tests/journeys.py --full-at nested --artifacts "$OUT/journeys"` |
| 40 课、17 案与跨路径恢复（WebKit） | `python3 tests/journeys.py --engine webkit --full-at root --artifacts "$OUT/webkit"` |

`tests/journeys.py` 支持 `--full-at root|nested`、`--site <静态目录>`（指向独占静态副本）与 `--timeout`（默认 420 秒）。提交说明中请写明实际运行的命令、工具与浏览器版本、覆盖范围及尚未验证的环境。

## 静态模块与缓存标识维护

`web/index.html` 在站内 CSS、图标、入口脚本以及内联 `<script type="importmap">` 中使用统一的查询版本标识（当前为 `?v=3`），覆盖 `web/` 下所有静态与动态导入的本地模块（例如 `./models/lesson-scenes.js` 与 `./ui/scene-readings.js`）。

- 在 `web/` 下新增本地 ES 模块时，须同步登记到 `web/index.html` 的 `importmap` 中，避免动态或静态加载绕过版本映射。
- 准备公开发行候选时，核对 `web/index.html` 中全部样式、图标、入口脚本与 `importmap` 条目使用一致的版本标识，使从缓存旧页升级的浏览器能成套加载新版资源，读者访问正常站点 URL 无需附加查询参数。

## 公开边界与质量核对

- 公开内容统一采用中性示例名称与文档保留网段，不提交个人学习档案、实验执行回执、私有本地路径、真实内网地址、主机身份或凭据。
- 新增或修改实验包须明确前提、权限、资源预算、默认预览、显式执行确认、停止条件与幂等清理，且仅在自己有权操作的隔离环境中验证。
- 网页交互改动须同时核对夜间与亮色双主题、桌面与窄屏排版、键盘导航和减少动态效果（`prefers-reduced-motion`），修改后复验受影响路径。

## 许可与来源

贡献者应确认有权提供所提交内容。应用源码、构建与实验脚本、测试及工程说明按 [MIT](LICENSE) 许可提供；原创课文、问题、讲解、排障叙述、教学图示及生成课文按 [CC BY 4.0](LICENSE-CONTENT) 许可提供，允许署名转载、改编及商业使用。课文中的原创代码片段按代码许可处理。

引用或改编公开复盘、上游讨论或其他外部资料时，须写明原作者、题名、公开链接、原始时间与版本、改编边界及原许可或适用依据。第三方材料沿用各自原许可，不因写入 JSON 或打包分发而变成 MIT 或 CC BY 4.0。详细规则与署名格式见 [许可与署名](docs/standards/licensing-and-attribution.md)。
