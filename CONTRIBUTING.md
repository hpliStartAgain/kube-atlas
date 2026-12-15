# 贡献说明

参与贡献前，先阅读 [项目卡](docs/PROJECT.md)、[规范索引](docs/standards/index.md) 与 [SPEC 索引](specs/README.md)。涉及交互行为、数据契约或构建流程变更时，先说明问题、预期结果、涉及文件与验证方法，再同步更新对应 SPEC。

## 编辑入口

课程与值班演练以 `content/<group>/<id>.json`（`kernel`、`runtime`、`cluster`、`incidents`）为唯一编辑来源。修改时保持稳定 `id`、`revision` 与 `order`，不要手工编辑生成目录 `web/data/`、`web/downloads/` 或 `docs/curriculum/`。

改动 `content/` 或 `labs/` 的公开输入后，通过构建脚本重新生成网页数据、Markdown 课程书、覆盖表与实验下载包，确保同一版本产物一致。具体字段与写作规范见 [内容与数据契约](docs/standards/content-contract.md) 与 [写作与来源](docs/standards/writing-and-sources.md)。新增原理课须含问题、操作、观察、解释、反例、迁移检验、版本与公开依据；新增排障案例须保留误判、无效处置与处置后复验。

## 本地构建与测试

在仓库根目录运行。构建只用 Python 标准库，测试还需要 Node.js。已有验证环境使用 Python 3.9 和 Node.js 22。

```bash
python3 scripts/build.py
python3 scripts/check.py
```

[检查入口](scripts/check.py)依次核对生成文件、构建器测试、互动模型、实测图和学习档案。只想核对生成文件时，用 `python3 scripts/build.py --check`。单独更新实验回放与两个 ZIP 可用 `python3 scripts/build.py --labs-only`，提交前仍需完整构建，确保课程书与站点一致。

### 用浏览器跑完所有课程

在装有 Python Playwright 和 Chromium 的环境运行以下命令。输出目录须在仓库外，由脚本新建。

```bash
OUT="$(mktemp -d)"
python3 scripts/check.py --browser --artifacts "$OUT/results"
```

脚本在回环地址临时提供静态站点，用独立的浏览器实例完成课程和演练，下载 JSON 并恢复到空白档案。专项测试还会检查模型、路线、错误反馈、窄屏和存储异常。[条件对照测试](tests/ui_contrasts.py)逐格核对信号、解释与独立检查，验证键盘操作、参照组和 JSON 恢复。结束后请查看 `$OUT/results/summary.json` 和各项结果。截图和临时档案仅用于本地核对。

若要单独定位问题，可以从下面的入口开始。

| 检查范围 | 从仓库根运行 |
| --- | --- |
| 生成与校验规则 | `python3 -m unittest discover -s tests -p 'build*.py'` |
| 模型与实测图 | `node --test tests/*.test.mjs` |
| 档案与错项 | `node tests/ui_state.mjs web` 和 `node tests/ui_p2_records.mjs web` |
| 40 课、17 案与跨路径恢复 | `python3 tests/journeys.py --artifacts "$OUT/journeys" --full-at nested` |
| 在已安装 Playwright WebKit 的环境复跑同一流程 | `python3 tests/journeys.py --engine webkit --artifacts "$OUT/webkit"` |

提交说明中请写明实际运行的检查、使用的版本和结果。请标出仍需在其他环境验证的部分。

## 公开边界与质量核对

- 公开内容统一采用中性示例名称与文档保留网段，不提交个人学习档案、实验执行回执、私有本地路径、真实内网地址、主机身份或凭据。
- 新增或修改实验包须明确前提、权限、资源预算、默认预览、显式执行确认、停止条件与幂等清理，且仅在自己有权操作的隔离环境中验证。
- 网页交互改动须同时核对桌面与窄屏排版、键盘导航和减少动态效果（`prefers-reduced-motion`），修改后复验受影响路径。

## 许可与来源

贡献者应确认有权提供所提交内容。应用源码、构建与实验脚本、测试及工程说明按 [MIT](LICENSE) 许可提供；原创课文、问题、讲解、排障叙述、教学图示及生成课文按 [CC BY 4.0](LICENSE-CONTENT) 许可提供，允许署名转载、改编及商业使用。课文中的原创代码片段按代码许可处理。

引用或改编公开复盘、上游讨论或其他外部资料时，须写明原作者、题名、公开链接、原始时间与版本、改编边界及原许可或适用依据。第三方材料沿用各自原许可，不因写入 JSON 或打包分发而变成 MIT 或 CC BY 4.0。详细规则与署名格式见 [许可与署名](docs/standards/licensing-and-attribution.md)。
