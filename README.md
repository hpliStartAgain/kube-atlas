# Kube Atlas

Kube Atlas 是一门中文课程，用 70 课和 17 起值班演练讲清 Linux 容器与 Kubernetes 怎样运转。整门课跟着同一个三十来行的小程序 notes 往前走：先把它跑成一个进程，再关进容器，放进集群，最后让很多个集群长期运转。

课程按十部分排成一条线，前一课留下的问题由后一课回答。

在线入口为 [GitHub Pages](https://hplistartagain.github.io/kube-atlas/)，部署版本见[线上 version](https://hplistartagain.github.io/kube-atlas/data/version.json)。

![夜间首页：接手请求故障，沿课程往下读](docs/images/home-night.webp)

## 从哪里开始

- [课程书](docs/curriculum/README.md)：按十部分的顺序，从一个进程读到一群集群。
- [学习路线](docs/learning-paths.md)：每部分在回答什么，手上有故障时该回来读哪几课。
- [使用指南](docs/guide.md)：了解练习、记录迁移和隔离复现。
- [实测覆盖](docs/curriculum/coverage.md)：对照 15 组、60 步原始观察的环境、命令与结果。

课文是一篇从头读到尾的长文。机制图放在讲到它的地方，可以动手推进；「先猜一下」随时可答，也可以跳过。每一小节都翻到、课后题答对后，这一课记为读完。课程页记着上次读到哪一节，下次从那里继续。

每读完一部分，课程页会列出现在接得住的值班；值班复盘里也列着用到的课。

值班演练从一条告警开始。自由输入查询和处置命令，观察曲线、对象与读数，选取依据并写下判断。收工需要四个条件：健康状态恢复、最后改动后成功查询本案状态或请求、有判断、有依据。后续改动会重新计算状态。命令在浏览器内的确定性教学引擎中运行，不连接真实集群。

默认夜间外观，可切换亮色。练习事件与笔记只保存在当前浏览器，按站点路径隔离。导出 JSON 后可迁移到另一入口；旧版档案可导入、回看和续做。无法读取的旧档会独立备份，当前会话另行保存；配额不足时可分别下载旧档原文和本轮记录。

## 本地运行

构建使用 Python 3 标准库，站点使用无依赖原生 ES 模块。

```sh
python3 -B scripts/build.py
python3 -B scripts/check.py
python3 -m http.server 8000 --bind 127.0.0.1 --directory web
```

打开 [本地首页](http://127.0.0.1:8000/)。站点兼容根路径与 `/kube-atlas/` 子路径。数据、模块映射和字体的完整重建，以及浏览器回归方法见[维护与恢复](HANDOFF.md)。

## 运行测试

```sh
python3 -m pip install playwright
python3 -m playwright install chromium
OUT="$(mktemp -d)"
python3 -B scripts/integrate.py --skip-build --regress --artifacts "$OUT"
```

测试需要 Node.js、Python 3 和 Python Playwright。以上命令检查仓库中的现有页面产物，并运行 Node 与浏览器测试。报告写入 `OUT`。单个引擎测试也可运行 `node tests/sim.mjs --artifacts "$OUT"`；省略目录时写入系统临时目录。浏览器默认使用 Playwright Chromium，`CHROME` 可指定其他 Chromium 可执行文件。

## 贡献与许可

课文是 `content/course/<id>.md`，目录顺序在 `content/course/syllabus.json`，案例在 `content/incidents/`，旧课数据在 `content/revision-1/`；机制图在 `web/figures/`；实测与隔离实验在 `labs/`；网页产物在 `web/`；生成的课程书在 `docs/curriculum/`。修改源稿后统一构建，保持稳定 ID、revision 和旧档兼容。详见[贡献说明](CONTRIBUTING.md)、[数据契约](docs/standards/content-contract.md)和 [SPEC 索引](specs/README.md)。

代码、脚本、测试和工程说明采用 [MIT](LICENSE)，原创课程文字和图示采用 [CC BY 4.0](LICENSE-CONTENT)。第三方资料与字体保留原许可，见[许可与署名](docs/standards/licensing-and-attribution.md)。真机实验仅在有权操作、可丢弃的隔离环境中运行，先检查各实验包的预检、资源预算与清理方法。
