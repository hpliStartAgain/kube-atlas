# Kube Atlas 项目卡

Kube Atlas 是一套中文互动课程。你可以[从 Linux 进程开始](https://hplistartagain.github.io/kube-atlas/#/learn/ns-handles)，一路学到 Kubernetes 控制面，也可以先接手一场 [Service 故障](https://hplistartagain.github.io/kube-atlas/#/case/service-selector)。两个 Pod 都是 Ready，客户端为什么还连不上？

## 当前交付

2026 年 12 月 16 日，[新版课程](../specs/0002-interactive-workbench.md)在 [GitHub Pages](https://hplistartagain.github.io/kube-atlas/) 和独立静态站同步上线。[开源仓库](https://github.com/hpliStartAgain/kube-atlas)提供全部源码和课程书。

- **故障演练**默认使用夜间外观，可切换到亮色。17 个案例各有 5 个可检查的对象。选中对象后点「运行检查」才会显示证据。修复后要逐项复查，确认服务恢复。
- **原理课**共 40 节，按 [7 条路线](learning-paths.md)组织。19 节课为图中的 104 个对象逐一解释了职责。在手机上可以来回切换命令和原理图，保留当前步骤。
- **实验与读本**包括 74 页[课程书](curriculum/README.md)、15 组共 60 步[实测回放](curriculum/coverage.md)，以及 [Linux](../labs/linux/README.md) 和 [Kubernetes](../labs/kubernetes/README.md) 两套实验包。实测采集于 2026 年 12 月 15 日。每组都注明环境和版本，方便在隔离环境里复现。
- **学习记录**保存在当前浏览器中。换设备或入口前，先[导出 JSON](guide.md#json-导出预检导入合并与替换)，再到新入口导入进度和笔记。

本次重写了课程、演练和实验说明。九项检查在修复后改查新的对象或时间段，另更正了启动探针案例中的命令参数。旧版记录仍可用，完成条件、实测原始数据和实验程序未变。

上线源码为 [03da13f](https://github.com/hpliStartAgain/kube-atlas/commit/03da13f434f19dcb3e6865f1448e942ded4477a6)，页面为 [5c9bec1](https://github.com/hpliStartAgain/kube-atlas/commit/5c9bec1f62c29180453171d94ce5d068367d3fee)。页面根树与源码 `web/` 子树一致。版本、重跑检查、原站保护和恢复步骤见 [维护与恢复](../HANDOFF.md)。

## 验证与里程碑

| 里程碑 | 已取得的结果 |
| --- | --- |
| 首次练习 | PID 课与 Service 演练支持中途退出、导入记录和继续操作 |
| 内容与实验 | 40 课、17 案、15 组实测、课程书和两套 ZIP 同源生成；原始观察与程序逐项核对 |
| 发布前检查 | 独立代码审查和 Chromium 的 22 项综合检查通过。Chromium 与 WebKit 分别完成全部 57 项练习，并在不同访问路径间恢复记录 |
| 公开交付 | 两站内容一致，无需登录就能读源码、下载实验包。原来的练习和笔记可以接着使用，换站后也能导入。保留了上一版的完整文件和恢复点，实际未回退 |

独立线上抽验已在两个站点分别完成 Service 案全流程，并双向迁移 PID 笔记后继续第二步。线上抽验使用无头 Chromium，窄屏视口为 390 × 844 和 360 × 800；发布前的双引擎全量检查在本地站点副本完成。未覆盖实体手机、系统级输入法或屏幕阅读器。各项测试与限制见 [SPEC 0002](../specs/0002-interactive-workbench.md#验证与证据)。首版历史保留在 [SPEC 0001](../specs/0001-public-learning-lab.md)。

## 阅读与维护入口

- 学习：[仓库首页](../README.md)、[使用指南](guide.md)、[七条路线](learning-paths.md)、[课程书](curriculum/README.md)。
- 贡献：[贡献说明](../CONTRIBUTING.md)、[规范索引](standards/index.md)、[SPEC 索引](../specs/README.md)。
- 数据与恢复：[内容契约](standards/content-contract.md)、[构建校验](../scripts/build_validate.py)、[维护与恢复](../HANDOFF.md)。
- 来源与复用：[写作与来源](standards/writing-and-sources.md)、[许可与署名](standards/licensing-and-attribution.md)。代码及工程说明采用 [MIT](../LICENSE)，原创课程采用 [CC BY 4.0](../LICENSE-CONTENT)。

next_action：按[维护与恢复](../HANDOFF.md)推进后续修订，先确定课程或交互问题，更新对应 SPEC，再重建并验证受影响的内容和读者路径。
