# 许可与署名

Copyright © 2026 hpliStartAgain and contributors.

项目按材料类型分别授权。代码的标准许可正文见 [LICENSE](../../LICENSE)；原创课程的标准许可正文见 [LICENSE-CONTENT](../../LICENSE-CONTENT)。

| 材料 | 许可 |
| --- | --- |
| 应用实现、脚本、测试、课程中的原创示例代码、配置及配套工程说明（包括项目规范与 SPEC） | MIT |
| 原创课程文字、问题、题解、排障叙述、教学图示，以及由其生成的课文和目录正文 | CC BY 4.0 |
| 外部引用、改编资料、第三方代码、字体、图标或商标 | 各自的原许可及权利说明 |

课文 Markdown 与案例 JSON 中的原创文字、问题和解释适用 CC BY 4.0；读取和处理这些数据的程序适用 MIT。教学图示本身与其渲染程序分别按内容和代码处理。文件内另有有效第三方声明的，保留该声明。标准许可文本本身依其发布条款使用。

## 原创课程的复用

[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 允许转载、分享、改编及商业使用。复用时合理保留作者与已提供的归属信息，附许可链接，说明所作修改并保留已有修改说明；不得暗示原作者背书，也不得追加限制他人行使许可权利的条款或技术措施。权利义务以 [完整法律文本](https://creativecommons.org/licenses/by/4.0/legalcode) 为准。

建议署名格式如下，将章节题名和来源替换为所用内容的实际信息：

> 《Kube Atlas：PID Namespace：让一个进程以为自己是 1 号》，hpliStartAgain and contributors。来源：https://github.com/hpliStartAgain/kube-atlas/blob/main/docs/curriculum/pid-proc.md。许可：CC BY 4.0（https://creativecommons.org/licenses/by/4.0/）。修改说明：列明翻译、删节、改绘或内容调整；直接转载时说明未修改。

上例是便于使用的署名方式；许可允许其他合理方式。

## 第三方边界

外部链接只标记参考来源，不授予该页面的复用权利。收录第三方材料前，核对其许可或适用使用依据，记录作者、题名、原链接、许可链接及改动。第三方内容不会因被引用、写入 JSON 或打包而自动获得本项目的双许可。

引用优先保留短摘录并链接原文。无法确认再分发依据的完整文章、图片、代码或字体不纳入项目。新增第三方材料时在实际文件或相邻说明中记录适用声明，并确保网页和分发包保留归属。

### 当前公开内容中的第三方参考与改编

当前已集成的课程、17 起值班演练及 [实测回放目录](../curriculum/README.md#实测回放) 所列观察记录中，第三方归属范围如下。

- 静态站点、构建脚本、实验脚本与测试均为原创实现，未打包分发第三方前端框架或第三方图标库。界面使用系统正文字体、裁剪字体和原创 SVG。本地浏览器测试可选依赖 Playwright，不随静态站点分发。
- 课文、实验指南与实测回放中引用的 Linux man-pages、Linux 内核文档与源码、OCI Runtime Specification、Kubernetes、containerd、CoreDNS、systemd 与 BusyBox 资料仅作参考链接和机制核对依据，归各自作者与原许可。
- 以下 6 起值班演练（5 篇公开事故文章与 1 起上游 issue 讨论）在各自 `content/incidents/<id>.json` 的 `source` 字段及生成课文的「来源」节中分别说明原文事实与教学模拟边界。演练中的集群规模、对象名、地址、指标、日志与命令输出均为教学构造，不是原事故现场数据，外部链接不授予原文转载权。

| 演练与课内来源 | 原作者与公开来源 | 改编与模拟边界 |
| --- | --- | --- |
| [多个服务同时报错，值班的 kubectl 也开始超时](../curriculum/api-storm.md#来源)（`api-storm`） | OpenAI，2024-12-11 事故复盘（[OpenAI 状态页](https://status.openai.com/incidents/ctrsv3lwd797/write-up)） | 原文未披露 Kubernetes 版本且时间线表述存在差异；演练规模、组件名、指标、日志与应急身份为模拟 |
| [清晨一批节点接连失联，新补的节点却没事](../curriculum/missing-rule.md#来源)（`missing-rule`） | Datadog，2023-03-08 多区域连通性事故（[事故说明](https://www.datadoghq.com/blog/2023-03-08-multiregion-infrastructure-connectivity-issue/)、[平台层深度复盘](https://www.datadoghq.com/blog/engineering/2023-03-08-deep-dive-into-platform-level-impact/)） | 沿用原文日期、Ubuntu 22.04 / systemd 249 触发条件；节点数量、规则编号、代理名称与命令输出为简化模拟 |
| [偶尔有请求正好多等 5 秒](../curriculum/dns-delay.md#来源)（`dns-delay`） | `kubernetes/kubernetes#56903`（[issue #56903](https://github.com/kubernetes/kubernetes/issues/56903)）与 Martynas Pumputis 的 conntrack/DNS 说明（[Weave 博客 Web Archive 快照](https://web.archive.org/web/20191212062504/https://www.weave.works/blog/racy-conntrack-and-dns-lookup-timeouts)） | Weave 原站已下线，仅链接 Web Archive 快照；服务、地址、计数、抓包与延迟样本为模拟 |
| [CPU 只用了三成，p99 为什么快到 2 秒？](../curriculum/cpu-latency.md#来源)（`cpu-latency`） | Indeed / Dave Chiluk，2019 年 12 月 CPU 限流回归复盘（[文章一](https://engineering.indeedblog.com/blog/2019/12/unthrottled-fixing-cpu-limits-in-the-cloud/)、[文章二](https://engineering.indeedblog.com/blog/2019/12/cpu-throttling-regression-fix/)） | 演练服务、机型、线程数、计数、GC 日志与延迟为模拟；配套 cgroup v2 配额实测不等于复现历史内核回归 |
| [新租户刚上线，生产写入就开始大面积 503](../curriculum/priority-chain.md#来源)（`priority-chain`） | Grafana Labs / Tom Wilkie，2019 年 7 月 Pod 优先级抢占故障（[Grafana Labs 博客](https://grafana.com/blog/how-a-production-outage-was-caused-using-kubernetes-pod-priorities/)） | 命名空间、节点、数值、写入网关与输出为模拟；写入协议经教学简化 |
| [刚报完创建超时，容器名又说被占了](../curriculum/cri-timeout.md#来源)（`cri-timeout`） | 上游讨论 `kubernetes/kubernetes#94085`（2020–2021 年 `CreateContainer` 超时与名字保留冲突，[issue #94085](https://github.com/kubernetes/kubernetes/issues/94085)） | 仅按维护者延迟复现的 `attempt` 时序构造教学演练；原讨论未披露慢调用根因，演练中保留为未知 |

各分发面中的许可与署名文件包括根目录的 [LICENSE](../../LICENSE) 与 [LICENSE-CONTENT](../../LICENSE-CONTENT)、[课程书目录](../curriculum/README.md) 及生成课文页脚、[覆盖表](../curriculum/coverage.md)、[下载目录说明](../../web/downloads/README.md)，以及 [Linux 实验署名](../../labs/linux/ATTRIBUTION.md)、[Kubernetes 实验署名](../../labs/kubernetes/ATTRIBUTION.md) 与打包后的 `linux.zip`、`kubernetes.zip` 内置许可和归属文件。

## 代码复用

MIT 代码复用须按 [LICENSE](../../LICENSE) 保留版权与许可声明。完整许可和免责声明随源码及适用的分发包保留。MIT 标准文本来源为 [Open Source Initiative](https://opensource.org/license/mit)。

## 界面字体

标题使用 Google Noto 项目的 Noto Serif SC（Google LLC 与 Noto contributors），按字形裁剪并固定为 600 字重，分发名为 Atlas Serif。命令使用 IBM Plex 项目的 IBM Plex Mono（IBM Corp.，Mike Abbink 与 Bold Monday），裁剪为 Latin 字形，分发名为 Atlas Mono。两者均按 SIL Open Font License 1.1 分发，原作者、版权与完整条款分别保留在 [Noto 字体许可](../../web/fonts/OFL-NotoSerifSC.txt) 和 [IBM Plex 字体许可](../../web/fonts/OFL-IBMPlexMono.txt)。

原项目：[Noto CJK](https://github.com/notofonts/noto-cjk)、[IBM Plex](https://github.com/IBM/plex)。字体经过裁剪、标题字体固定字重并重新命名。源 TTF 不随仓库分发；[字体构建脚本](../../scripts/subset_fonts.py) 接受仓库外的原始文件，读取课程标题、界面和机制图用字，生成 WOFF2 和许可文件。标题字体分成两个文件，首页与目录用字随首页加载，其余标题用字按需加载；脚本同时改写 `web/chart.css` 中对应的 `@font-face`。
