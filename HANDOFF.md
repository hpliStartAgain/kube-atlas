# 维护与恢复

部署版本见[线上 version](https://hplistartagain.github.io/kube-atlas/data/version.json)。项目范围见[项目卡](docs/PROJECT.md)，设计与验收见 [SPEC 0003](specs/0003-night-chart.md)。维护前核对工作区改动、分支和 HEAD；提交、推送及发布分别按授权执行。

## 文件与构建

| 位置 | 用途 |
| --- | --- |
| `content/` | 40 课、17 案的单一内容来源 |
| `labs/` | 实测数据、隔离实验及说明 |
| `web/data/index.json`、`items/`、`search.json` | 轻量目录、单篇正文、按需搜索全文 |
| `web/ui/`、`web/state.js` | 页面、存档校验、完整回放与增量追加 |
| `web/sim/`、`web/figures/` | 确定性演练引擎、按课加载的机制图 |
| `docs/curriculum/`、`web/downloads/` | 自动生成的课程书与实验包 |
| `scripts/integrate.py` | 重建数据、v=4 模块映射、字体并运行检查 |

完整重建需要外部字体源目录，包含 `NotoSerifSC.ttf`、两种字重的 `IBMPlexMono` TTF 和对应 OFL 文件。字体裁剪使用 fonttools 与 brotli，生成的 WOFF2 和许可证入库，源 TTF 不入库。设置 `FONT_SOURCE` 为该目录，`OUT` 为新的仓库外产物目录后执行：

```sh
python3 -B scripts/integrate.py --font-source "$FONT_SOURCE" --artifacts "$OUT" --regress
```

日常内容修改后运行 `python3 -B scripts/build.py`。只核对生成物时运行 `python3 -B scripts/build.py --check`；常规检查运行 `python3 -B scripts/check.py`。只读离线示例使用 `scripts/check_readonly.py --artifacts "$OUT"` 校验，所需 Linux 或集群环境不满足的示例会单独列出。

## 测试清单

Node 测试覆盖旧档协议、增量与完整回放一致性、命令分组、机制图、演练世界与输入边界。`check.py` 运行 `*.test.mjs` 与旧档状态检查；`integrate.py --regress` 继续运行其余 Node 入口和全部 `ui_*.py`。

浏览器测试覆盖 40 课长文阅读与机制图、17 案错误处置及补救、恢复后继续操作、旧档导入与跨路径迁移、双外观、1440/390/360 宽、键盘补全和焦点、损坏档与配额失败、长历史。先执行 `python3 -m pip install playwright` 与 `python3 -m playwright install chromium`。默认使用 Playwright Chromium，`CHROME` 可指定浏览器可执行文件。结果保存在 `--artifacts` 目录，不写入源码树。

只验证现有产物时，不需要字体源或字体处理库：

```sh
python3 -B scripts/integrate.py --skip-build --regress --artifacts "$OUT"
node tests/sim-recovery-audit.mjs --artifacts "$OUT/recovery"
```

Node 测试的输出目录依次取 `--artifacts`、`KUBE_ATLAS_ARTIFACTS`，都未设置时使用系统临时目录。各测试自行准备所需数据，可以单独执行。

## 档案与缓存

正常档案键为 `kube-atlas:v1:<站点路径>`，外观单独保存。损坏原文写入带唯一标识的独立 `:damaged:` 键；多标签页采用冲突锁，不覆盖另一页的新档。备份写入失败时保留内存练习，分别下载坏档原文和本轮 JSON 后再离开。

HTML、样式、入口与 importmap 使用相同的 v=4 标识。新增模块后运行 `scripts/update_cache_map.py`。发布时核对两处入口的 MIME、压缩、缓存协商、首页、深链、下载和旧档续练；部署版本以目标入口的 `data/version.json` 为准。

## 恢复

发布前记录源码提交、页面树或静态目录及可恢复的上一版本。出现回归时先记录触发、影响和版本，确认恢复点完整且没有需要保留的后续变更，再按发布授权恢复。恢复后核对关键页面、两个入口、下载、缓存及旧档，保护原站和其他服务。

## 非安全 HTTP 验证

`tests/ui_http.py --artifacts "$OUT"` 将 `http://atlas.test` 映射到测试服务器，先断言 `isSecureContext === false`，再检查坏档、新练习、复制、导出与子路径导入。该入口由 `integrate.py --regress` 自动运行。最低浏览器版本和 API 依据见[浏览器与 HTTP 入口](docs/guide.md#浏览器与-http-入口)。
