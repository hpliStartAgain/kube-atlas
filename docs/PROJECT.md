# Kube Atlas 项目卡

Kube Atlas 是面向 Linux 容器学习者和 Kubernetes 值班学习者的中文交互式实验室。目标是从故障现象或底层问题出发，操作对象与教学模型、核对输出并验证恢复；同时提供 74 页可读课程书与可在隔离环境复现的两套实验包。

## 当前阶段

### 首版公开状态

[SPEC 0001](../specs/0001-public-learning-lab.md) 交付的首版已公开。当前公开入口（[GitHub 仓库](https://github.com/hpliStartAgain/kube-atlas)、[GitHub Pages](https://hplistartagain.github.io/kube-atlas/) 与既有独立静态入口）仍提供首版（`main` 基线提交 `280998dbb94281d3b3a0233c5ea94ad6f7d59fac`）。

### 本次迭代进展（SPEC 0002）

当前迭代为 [SPEC 0002：设备现场与全站交互体验升级](../specs/0002-interactive-workbench.md)。本机工作区已完成以下成果，**尚未提交、推送或上线**：

- **内容与产物集成**：完成 40 节原理课、17 起值班演练、15 组 60 步实测解释与 5 份实验指南的中文改写，并从 `content/` 与 `labs/` 统一生成 `web/data/`、74 页 [Markdown 课程书](curriculum/README.md) 及两套实验 ZIP（22 个成员中 7 份说明与观察文本更新，15 份脚本、原始测量与许可文件逐字保持）。内容版本摘要为 `03fe0fe4ae19a404b35ceac822bf6921346f8b86f4cecb3123b3ce8caba9a68b`，实测版本摘要为 `2cb42f8802354e4ed74c9bdb1d2f5d74bf9d1149ceb402fac7ed7813da315372`。
- **交互与视觉实现**：实现默认夜间、可切亮色的双主题外观（独立于学习档案）、17 案五对象设备现场、19 课 104 条对象职责与已运行标记、手机课堂「看原理图 ↓ / 回到步骤 ↑」往返、9 项修后补充查询（`afterCommand`）与 1 项教学修复参数更正（`probe-loop` 采用 `--type=strategic`），以及 `web/index.html` 的 `?v=3` 缓存标识与 `importmap`。
- **本地验证现状**：已完成构建一致性核对、非浏览器单测与状态校验；在最后四项排版与连线文件调整（`web/style.css`、`web/scene.css`、`web/explore.css`、`web/explore.js`）之前完成了 Chromium 22 个测试入口及 Chromium / WebKit 双引擎 57 项全量通关与跨路径恢复；调整之后完成了 34 组首查位置（0 px 纵向位移）、51 张案例现场图、24 组双主题交互、56 格七路线与 344 个标题采样（最低对比度 5.070:1）、1021 个可靠像素文字样本、4 类旧档 × 两路径 8 组恢复、16 张读者原图与五项本地检查。
- **公开文档与主图**：已更新面向读者与维护者的公开文档及 `docs/assets/workbench.png`（1440×900，展示首案仅执行 Pod 检查后的真实画面），并完成静态结构、构建一致性、链接与引用核对。
- **尚未完成项**：最终冻结候选上的独立代码评审、同版双引擎全量浏览器复测、提交与推送，以及两处公开入口的切换、线上匿名回读与回退验证。

## 阅读与维护入口

- 读者入口：[仓库首页](../README.md)、[使用与运维指南](guide.md)、[七条学习路线](learning-paths.md)、[Markdown 课程书](curriculum/README.md)、[课程与实测覆盖表](curriculum/coverage.md)。
- 维护入口：[贡献说明](../CONTRIBUTING.md)、[维护与恢复](../HANDOFF.md)、[规范索引](standards/index.md)、[SPEC 索引](../specs/README.md)。

## 已确定目标

- 公开中文课程，覆盖 Namespace、cgroup、文件系统、OCI、容器运行时、控制面、网络、存储和运维判断。
- 浏览器回放实测观察并提供可修改的教学模型，附 Linux 和 Kubernetes 两套隔离实验包。
- 学习记录保存在浏览器并支持导出、合并与替换恢复；以实际操作和复查决定进度。
- 提供可读课程书、使用与自托管说明、来源与双许可署名入口。
- 代码与工程说明使用 [MIT](../LICENSE)，原创课程使用 [CC BY 4.0](../LICENSE-CONTENT)，适用范围见 [许可与署名](standards/licensing-and-attribution.md)。

## 里程碑

| 里程碑 | 退出条件 | 当前状态 |
| --- | --- | --- |
| M0 规范准备 | 入口、许可、SPEC、恢复记录可读且结构检查通过 | 首版与 SPEC 0002 均已通过 |
| M1 首个纵向切片 | PID 视角课和 Service 故障可操作，能验证与恢复本地存档 | 首版与 SPEC 0002 均已实现并本地验证 |
| M2 内容与实验 | 课程、演练、专用互动、全书中文改写、统一生成与两套实验包达到逐项要求 | 本机已完成并经定向复测与本地检查 |
| M3 冻结与复核 | 同一最终候选通过独立代码评审、双引擎全套浏览器验证、来源与公开内容核对 | 待在最终冻结候选上执行 |
| M4 公开交付 | GitHub 源码与课程书可匿名阅读，两处静态入口同版可访问且验证可回退 | 未开始；公开入口仍提供首版 |

首版 M0 至 M4 的历史证据保留在 [SPEC 0001](../specs/0001-public-learning-lab.md)。本次体验与中文升级按 [SPEC 0002](../specs/0002-interactive-workbench.md) 的 `UX-01` 至 `UX-28` 验收。

## 资产入口

| 事实 | 唯一维护入口 |
| --- | --- |
| 跨任务约定 | [规范索引](standards/index.md) |
| 需求、设计、计划与验收 | [SPEC 索引](../specs/README.md) |
| 当前工作区与下一动作 | [HANDOFF](../HANDOFF.md) |
| 课程、阶段查询与存档契约 | [内容契约](standards/content-contract.md) 与 [构建校验](../scripts/build_validate.py) |
| 来源与署名 | [写作与来源](standards/writing-and-sources.md)、[许可与署名](standards/licensing-and-attribution.md) |

next_action：冻结当前包含文档与主图更新的最终本地候选，完成同版独立代码评审与双引擎全套浏览器复测；确认无阻断且取得发布授权后，再执行提交、推送、两处公开静态入口切换、线上回读与回退验证，并回写 SPEC 0002 与本页的发布状态。恢复步骤见 [HANDOFF](../HANDOFF.md)。
