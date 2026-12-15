# 维护与恢复

[新版课程](specs/0002-interactive-workbench.md)于 2026 年 12 月 16 日上线，包含可直接取证的故障现场、夜间与亮色两种外观、课程书和实验包。接手前依次阅读 [项目入口](AGENTS.md)、[项目卡](docs/PROJECT.md)、[规范索引](docs/standards/index.md) 和 [SPEC 索引](specs/README.md)，再核对分支、HEAD、跟踪引用与未提交文件，保留已有改动。

## 上线版本与入口

| 对象 | 当前版本与用途 |
| --- | --- |
| [公开源码](https://github.com/hpliStartAgain/kube-atlas) | `main` 的上线提交为 [03da13f](https://github.com/hpliStartAgain/kube-atlas/commit/03da13f434f19dcb3e6865f1448e942ded4477a6)，包含 260 项源码、课程和配套文件 |
| [GitHub Pages](https://hplistartagain.github.io/kube-atlas/) | 页面提交为 [5c9bec1](https://github.com/hpliStartAgain/kube-atlas/commit/5c9bec1f62c29180453171d94ce5d068367d3fee)，根树与上线源码的 `web/` 子树相同，共 58 项 |
| 独立静态站 `/kube-atlas/` | 与 GitHub Pages 提供相同内容。原站首页、监听端口、配置和其他服务均未改动 |
| [课程书](docs/curriculum/README.md)与[实测覆盖](docs/curriculum/coverage.md) | 40 课、17 案、74 页课程书；15 组 60 步实测保留 2026 年 12 月 15 日的原始日期、环境与来源 |
| 实验包 | [Linux](https://hplistartagain.github.io/kube-atlas/downloads/linux.zip)与[Kubernetes](https://hplistartagain.github.io/kube-atlas/downloads/kubernetes.zip)；运行前阅读各自指南的预检、资源预算和清理要求 |

学习进度与笔记保存在浏览器，外观偏好单独保存。换入口前先[导出 JSON 并预检导入](docs/guide.md#json-导出预检导入合并与替换)。如果两个入口都改过同一次练习，合并时会提示冲突。先分别导出备份，再决定是否替换。替换会覆盖当前入口的全部记录。

## 已验证范围

- 发布前，在同版本地站点副本上，独立代码审查和 Chromium 148.0.7778.96 的 22 项综合检查通过。Chromium 与 WebKit 26.4 各完成 40 节课和 17 个案例。将记录从根路径导入子路径或反向导入后，两份档案各自的 57 次练习、1,005 个事件和笔记均与导出时一致。
- 发布后，匿名核对了源码、两个站点的静态文件和两套 ZIP。随后在浏览器中使用旧版记录继续练习，切到亮色后刷新，笔记和外观都还在。另用同一份记录验证了跨站导入、冲突提示和备份后替换。
- 独立线上抽验在两个站点分别完成 Service 案的取证、判断、处置和复查，并在模拟手机宽度下双向迁移 PID 笔记、继续课程第二步。范围为无头 Chromium 与两种模拟窄屏，详细边界见下述验证记录。
- 本次更新了实测说明和读图方式，沿用原始测量结果。检查范围见 [SPEC 0002 验证记录](specs/0002-interactive-workbench.md#验证与证据)。

## 重跑检查与日常维护

课程和案例只编辑 `content/`，实测解释及实验源码只编辑 `labs/`。按[贡献说明](CONTRIBUTING.md)统一生成数据、课程书与 ZIP，核对[阶段查询、修订号和档案兼容](docs/standards/content-contract.md)。

在仓库根目录运行以下命令。浏览器检查需已安装 Node.js、Python Playwright 和对应浏览器；结果目录放在仓库外。

```bash
python3 -B scripts/build.py --check
python3 -B scripts/check.py
OUT="$(mktemp -d)"
python3 -B scripts/check.py --browser --artifacts "$OUT/browser"
python3 -B tests/journeys.py --engine webkit --full-at root --artifacts "$OUT/webkit"
```

发布后先更新跟踪引用，再比较源码与页面树。

```bash
git fetch origin
git rev-parse origin/main:web
git rev-parse 'origin/gh-pages^{tree}'
```

两值应相同。随后在两处站点分别核对默认页、深链、双主题、[Service 演练](https://hplistartagain.github.io/kube-atlas/#/case/service-selector)的修复与复查、两套下载包，以及旧档续练与跨入口恢复。检查 `web/index.html` 的样式、入口和 `importmap` 是否使用同一缓存标识（本版为 `?v=3`）。

## 恢复点与恢复步骤

上一版源码 [280998d](https://github.com/hpliStartAgain/kube-atlas/commit/280998dbb94281d3b3a0233c5ea94ad6f7d59fac)及页面 [57ce214](https://github.com/hpliStartAgain/kube-atlas/commit/57ce214da9134aa96ca558cabcb86cebb6016294)均保留在 Git 历史中。独立静态站保留上一完整目录与本次切换的恢复点。本版发布未触发实际回退。

1. 出现可复现的页面、HTTP 或关键交互回归时，先记录当前源码提交、页面提交、静态目录指向与异常范围。
2. 核对恢复点仍完整，且当前引用、目录和保护对象与发布记录相符。出现后续独立变更时先评估影响，停止覆盖受影响对象。
3. Git 使用保留历史的恢复提交，成对恢复源码与页面；独立静态站按部署记录恢复旧目录指向。
4. 回读源码与页面树、默认入口、MIME、压缩、深链、ZIP 和关键练习，再核对原站、监听和其他服务。学习档案由浏览器保留。

next_action：后续课程或交互修订从对应 SPEC 开始，按贡献说明完成生成与受影响验证，再更新版本和维护记录。隔离实验的环境、对象归属或清理条件不满足时停止执行。
