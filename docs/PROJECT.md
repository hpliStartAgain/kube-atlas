# Kube Atlas 项目卡

Kube Atlas 是面向 Linux 容器学习者和 Kubernetes 值班学习者的中文交互式实验室。目标是从现象出发，操作系统模型、选择证据并验证恢复；同时提供顺序课程和可在隔离环境复现的实验包。

## 当前阶段

首版已实现 [40 节原理课和 17 起演练](curriculum/README.md)，提供[七条学习路线](learning-paths.md)与两套实验包。当前在核对交互、存档、来源和发布内容。

当前任务为 [0001：公开交互式学习实验室](../specs/0001-public-learning-lab.md)。该 SPEC 保存需求、验收与阶段计划；当前恢复入口为 [HANDOFF](../HANDOFF.md)。

## 已确定目标

- 公开中文课程，覆盖 Namespace、cgroup、文件系统、OCI、容器运行时、控制面、网络、存储和运维判断。
- 浏览器回放实验观察并提供可修改的教学模型，附 Linux 和 Kubernetes 两类隔离实验包。
- 学习记录保存在浏览器，可导出与恢复；以实际操作和验证决定进度。
- 提供可读课程目录、使用与自托管说明、来源和贡献入口。
- 代码使用 MIT，原创课程使用 CC BY 4.0。适用范围见 [许可与署名](standards/licensing-and-attribution.md)。

## 里程碑

| 里程碑 | 退出条件 |
| --- | --- |
| M0 规范准备 | 入口、许可、SPEC、恢复记录可读且结构检查通过 |
| M1 首个纵向切片 | PID 视角课和 Service 故障可操作，能验证与恢复本地存档 |
| M2 内容与实验 | 课程、演练、专用互动及两类实验包达到逐项验收要求 |
| M3 冻结与复核 | 同一候选通过独立代码评审、浏览器验证、来源和公开内容检查 |
| M4 公开交付 | GitHub 内容可匿名阅读，独立静态站入口可访问且能回退 |

## 资产入口

| 事实 | 唯一维护入口 |
| --- | --- |
| 跨任务约定 | [规范索引](standards/index.md) |
| 需求、设计、计划与验收 | [SPEC 索引](../specs/README.md) |
| 当前工作区与下一动作 | [HANDOFF](../HANDOFF.md) |
| 课程与案例契约 | [内容契约](standards/content-contract.md)与[构建校验](../scripts/build_validate.py) |
| 来源与署名 | [写作与来源](standards/writing-and-sources.md)、[许可与署名](standards/licensing-and-attribution.md) |

next_action 核对完整构建，对同版课程执行独立复核，再分别核对公开课程书和交互站点。
