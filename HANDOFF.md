# 维护与恢复

部署版本见[线上 version](https://hplistartagain.github.io/kube-atlas/data/version.json)。项目范围见[项目卡](docs/PROJECT.md)，课程改版的设计与验收见 [SPEC 0004](specs/0004-course-narrative.md)，视觉与演练见 [SPEC 0003](specs/0003-night-chart.md)。维护前核对工作区改动、分支和 HEAD；提交、推送及发布分别按授权执行。

## 文件与构建

| 位置 | 用途 |
| --- | --- |
| `content/course/` | 课程大纲 `syllabus.json` 与每课一份 `<id>.md` |
| `content/incidents/` | 17 起值班演练 |
| `content/revision-1/` | 旧课数据，只供旧记录回放 |
| `labs/` | 实测数据、隔离实验及说明 |
| `web/data/index.json`、`syllabus.json`、`items/`、`search.json` | 轻量目录、十部分大纲、单篇正文、按需搜索全文 |
| `web/data/revision-1/` | 已重写课程的旧版回放数据，读旧记录时才加载 |
| `web/ui/`、`web/state.js` | 页面、存档校验、完整回放与增量追加 |
| `web/sim/`、`web/figures/` | 确定性演练引擎、按课加载的机制图 |
| `docs/curriculum/`、`web/downloads/` | 自动生成的课程书与实验包 |
| `scripts/integrate.py` | 重建数据、v=5 模块映射、字体并运行检查 |

完整重建需要外部字体源目录，包含 `NotoSerifSC.ttf`、两种字重的 `IBMPlexMono` TTF 和对应 OFL 文件。字体裁剪使用 fonttools 与 brotli，生成的 WOFF2 和许可证入库，源 TTF 不入库。设置 `FONT_SOURCE` 为该目录，`OUT` 为新的仓库外产物目录后执行：

```sh
python3 -B scripts/integrate.py --font-source "$FONT_SOURCE" --artifacts "$OUT" --regress
```

日常内容修改后运行 `python3 -B scripts/build.py`。只核对生成物时运行 `python3 -B scripts/build.py --check`；常规检查运行 `python3 -B scripts/check.py`。只读离线示例使用 `scripts/check_readonly.py --artifacts "$OUT"` 校验，所需 Linux 或集群环境不满足的示例会单独列出。

## 接入一课新稿

1. 把课文放到 `content/course/<id>.md`，本课用到的机制图放到 `web/figures/<图 id>.js`。`<id>` 必须已在 `syllabus.json` 中。写法见[内容契约](docs/standards/content-contract.md#课文格式)。
2. 运行 `python3 -B scripts/build.py`。拼错的指令、缺图、越界的答案会报出文件和行号。
3. 如果这是一节旧课的新稿，运行 `python3 -B scripts/trim_rewritten.py`，把 `content/revision-1/<id>.json` 精简为回放数据。
4. 沿用旧机制图时，核对图上读数与课文一致。换图或改了图的导出函数时，同步更新 `tests/figures-node.test.mjs` 中针对该图的断言，标为实测的数用 `has('<id>', …)` 检查确实出现在课文里，写法参照 `pid-proc`。只有算错会误导读者的计算才需要断言，纯分步说明的图不必写。再运行 `python3 -B tests/ui_figures.py --ids <id> --artifacts "$OUT"`，它在 1440 与 390 两种宽度下点遍控件，报告坏值、跑出画布的动画和越界、重叠的文字，并给出最短的点击步骤和截图。
5. 按上一节的命令完整重建并回归。标题用字会随新标题变化，字体须重新裁剪。只看新课时运行 `python3 -B tests/ui_course.py --ids <id> --artifacts "$OUT"`。

不改 `syllabus.json` 就不需要改代码：目录、继续阅读、前后课、值班双向链接、搜索和课程书都由构建生成。正式发布前运行 `python3 -B scripts/build.py --check --require-complete`；只要还有课没写，或有值班没被任何课文列出，它就会失败并列出名单。

## 测试清单

Node 测试覆盖旧档协议、增量与完整回放一致性、命令分组、机制图的计算部分、演练世界与输入边界。`check.py` 运行 `*.test.mjs` 与旧档状态检查；`integrate.py --regress` 继续运行其余 Node 入口和全部 `ui_*.py`。

浏览器测试覆盖全部可读课程与机制图、十部分课程页与继续阅读、旧版课程记录、17 案错误处置及补救、恢复后继续操作、旧档导入与跨路径迁移、双外观、1440/390/360 宽、键盘补全和焦点、损坏档与配额失败、长历史。先执行 `python3 -m pip install playwright` 与 `python3 -m playwright install chromium`。默认使用 Playwright Chromium，`CHROME` 可指定浏览器可执行文件。结果保存在 `--artifacts` 目录，不写入源码树。

只验证现有产物时，不需要字体源或字体处理库：

```sh
python3 -B scripts/integrate.py --skip-build --regress --artifacts "$OUT"
node tests/sim-recovery-audit.mjs --artifacts "$OUT/recovery"
```

Node 测试的输出目录依次取 `--artifacts`、`KUBE_ATLAS_ARTIFACTS`，都未设置时使用系统临时目录。各测试自行准备所需数据，可以单独执行。

## 档案与缓存

正常档案键为 `kube-atlas:v1:<站点路径>`，外观单独保存。损坏原文写入带唯一标识的独立 `:damaged:` 键；多标签页采用冲突锁，不覆盖另一页的新档。备份写入失败时保留内存练习，分别下载坏档原文和本轮 JSON 后再离开。

HTML、样式、入口与 importmap 使用相同的 v=5 标识。新增模块后运行 `scripts/update_cache_map.py`。发布时核对两处入口的 MIME、压缩、缓存协商、首页、深链、下载和旧档续练；部署版本以目标入口的 `data/version.json` 为准。

## 恢复

发布前记录源码提交、页面树或静态目录及可恢复的上一版本。出现回归时先记录触发、影响和版本，确认恢复点完整且没有需要保留的后续变更，再按发布授权恢复。恢复后核对关键页面、两个入口、下载、缓存及旧档，保护原站和其他服务。

## 非安全 HTTP 验证

`tests/ui_http.py --artifacts "$OUT"` 将 `http://atlas.test` 映射到测试服务器，先断言 `isSecureContext === false`，再检查坏档、新练习、复制、导出与子路径导入。该入口由 `integrate.py --regress` 自动运行。最低浏览器版本和 API 依据见[浏览器与 HTTP 入口](docs/guide.md#浏览器与-http-入口)。
