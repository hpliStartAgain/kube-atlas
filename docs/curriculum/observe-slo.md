<a id="可观测性与-slo"></a>

# 把错误预算和尾延迟算一遍

用请求计数与一组延迟值复算面板指标，再比较累计桶给出的估计。区分窗口、成功定义和样本分布，最后用 RED、USE 与燃烧率选择调查方向。

## 本课问题

失败数、平均延迟和 p99 分别说明什么，怎样核对一张告警面板的计算口径？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/observe-slo) · 约 30 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1从样本算可用性-sli"></a>

## 步骤 1：先确定成功定义，再算 SLI

用 1000 个请求、990 个成功的计数建立基线，明确分子与分母来自同一窗口。

### 操作

```bash
python3 - <<'EOF'
total, good = 1000, 990
print('availability SLI =', good/total)
EOF
```

<details>
<summary>看输出与解释</summary>

```text
availability SLI = 0.99
```

990/1000=0.99，即可用性 SLI 为 99.0%。这个数来自教学构造的计数，不是线上采样。

SLI 要先约定有效请求、窗口与成功条件，例如是否把非 5xx 作为成功。SLO 才是对这个指标设定的目标，不同口径不能混用同一份预算。

</details>

<a id="步骤-2算错误预算与消耗"></a>

## 步骤 2：对照允许失败数与实际失败数

保持同一窗口和成功定义，把 SLO=99.5% 带入计算，再分别读取预算额度、实际消耗与燃烧率。

### 先预测

同一完整窗口有 1000 个有效请求，其中失败 10 个，SLO=99.5%。错误预算处于哪种状态？

1. 还剩 5 个失败额度
2. 预算已耗尽，超支 5 个
3. 还剩 50 个失败额度
4. 没有延迟数据，暂时算不了

### 操作

```bash
python3 - <<'EOF'
total, good, slo = 1000, 990, 0.995
allowed = total*(1-slo)
errors = total-good
print('allowed errors =', allowed)
print('actual errors =', errors)
print('budget remaining =', allowed-errors)
print('burn rate =', (errors/total)/(1-slo))
EOF
```

<details>
<summary>看输出与解释</summary>

```text
allowed errors = 5.0
actual errors = 10
budget remaining = -5.0
burn rate = 2.0
```

按数学值，1000×(1−0.995)=5 个允许失败，实际为 10，剩余额度为 −5，表示已超支。实际错误率 0.01 除以目标允许错误率 0.005，燃烧率为 2。Python 浮点显示可能带尾数，示例按简洁数值呈现。

这里比较的是同一请求窗口。将该速率外推到其他时间段时，还需说明流量与口径如何保持，不能仅靠这个数直接决定发布或回滚。

答案：第 2 项。

允许失败 1000×(1−0.995)=5，减去实际 10，剩余 −5，即超支 5。允许额度与剩余额度是两个数。

50 来自把 0.5% 当成 5% 的量级错误。题目计算可用性预算，不需要延迟样本，延迟 SLI 应按自己的定义另算。

</details>

<a id="步骤-3用最近秩法算分位数"></a>

## 步骤 3：这份延迟报告里，哪一行算错了？

下面回放的是一份有误的报告。用给出的 10 个延迟值，按最近秩法复算 p50、p90 和 p99，再数一遍有几个请求快于 300 毫秒。对照四行记录，找出和代码不符的那一行。

### 操作

```bash
python3 - <<'EOF'
import math
d = sorted([40,55,60,80,90,120,150,200,350,900])
for q in (0.5,0.9,0.99):
    print(f'p{int(q*100)} =', d[math.ceil(q*len(d))-1])
print('latency SLI (<300ms) =', sum(x<300 for x in d)/len(d))
EOF
```

<details>
<summary>看输出与解释</summary>

```text
p50 = 90
p90 = 350
p99 = 900
latency SLI (<300ms) = 0.9
```

末行的达标率写错了。小于 300 毫秒的有 40、55、60、80、90、120、150、200，共 8 个。按代码里的 x&lt;300，结果是 8/10=0.8。350 和 900 都超过阈值，报告里的 0.9 多算了一个。

前三行可以复算出来。把 10 个数从小到大排列，取第 ceil(q×n) 个值，p50、p90、p99 分别对应第 5、9、10 个，也就是 90、350、900 毫秒。均值只有 204.5 毫秒，单看它会漏掉最慢的两次请求。

</details>

<a id="步骤-4读懂直方图分位数的插值"></a>

## 步骤 4：把同一组值换成累计桶

不再保留每个样本的精确位置，只保留桶累计数，比较分位数估计与刚才按排序得到的结果。

### 操作

```bash
python3 - <<'EOF'
# 桶累计计数：le=100:5, le=200:8, le=500:9, +Inf:10
buckets=[(100,5),(200,8),(500,9),(float('inf'),10)]
def hq(q):
    rank=q*10; prev_b,prev_c=0,0
    for b,c in buckets:
        if c>=rank:
            return prev_b+(b-prev_b)*(rank-prev_c)/(c-prev_c)
        prev_b,prev_c=b,c
print('histogram p50 ~', hq(0.5))
print('histogram p90 ~', hq(0.9))
EOF
```

<details>
<summary>看输出与解释</summary>

```text
histogram p50 ~ 100.0
histogram p90 ~ 500.0
```

le=100、200、500、+Inf 的累计计数分别为 5、8、9、10。线性桶内插值给出 p50≈100、p90≈500，而最近秩样本值为 90、350。桶内具体位置没有保留，估计的精度受桶宽影响。

经典直方图的 PromQL 可写成 histogram\_quantile(0.9, sum(rate(http\_request\_duration\_seconds\_bucket\[5m\])) by (le))。应先聚合相同桶边界的计数，再求分位数，不能把各实例的 p99 直接平均。这里的简化函数只演示所给 p50/p90，不能无条件扩展到 +Inf 桶或所有直方图类型。

</details>

<a id="步骤-5用-reduse-与燃烧率组织调查"></a>

## 步骤 5：把指标对回服务与资源，再决定调查顺序

读燃烧率的量级与外推前提，再选择请求侧或资源侧指标，避免把一个告警数值直接当成根因。

### 操作

```bash
python3 - <<'EOF'
errors,total,slo=10,1000,0.995
burn=(errors/total)/(1-slo)
print('burn rate =', burn)
print('1h 窗口按此速度消耗预算比例 =', burn*(3600/ (30*24*3600)))
EOF
```

<details>
<summary>看输出与解释</summary>

```text
burn rate = 2.0
1h 窗口按此速度消耗预算比例 = 0.002777777777777778
（教学推演：30 天预算窗口下，燃烧率 2 持续 1 小时消耗约 0.28% 的月度预算）
```

RED 是 Rate、Errors、Duration，适合请求驱动的服务。USE 是 Utilization、Saturation、Errors，适合资源。先确认 SLI、窗口和影响范围，再按端点或实例拆分，关联近期变更，最后决定干预。

教学公式用 30 天窗口、燃烧率 2 持续 1 小时，得到约 0.28% 的月预算比例。按请求数预算外推时间时，需要相应流量权重近似一致等前提，这不是由 1000 个请求直接测出的整月消耗。

多窗口、多燃烧率告警结合长短观察区间识别快速与持续消耗，相关窗口需共同核对，不能仅凭告警名称决定故障原因。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="slislo错误预算与燃烧率的算术"></a>

### 预算的分母、窗口和外推条件

SLI 是对服务行为的测量，例如成功请求/有效请求，或低于阈值的请求占比。SLO 为它设定目标，SLA 则是带后果的协议。窗口、有效请求与成功定义不同，结果不能直接合并。

请求型错误预算为 (1−SLO)×窗口内有效请求数。SLO=99.5%、总数 1000 时，允许 5 个失败。燃烧率为实际错误率/(1−SLO)，1 表示与目标允许错误率相等，2 表示两倍。预算超支是风险决策的输入，不是自动回滚动作。

SRE Workbook 的多窗口、多燃烧率方法结合不同长度的观察与相应阈值，例如 1 小时、6 小时窗口，用于兼顾响应速度与持续性。按时间比例估算请求型月预算时，必须同时考虑各时段流量权重，不能把任意短窗的错误率直接等比例搬到整月。

本课计数和延迟都是教学构造数据，算术可以逐项核对。把 SLA 当作内部目标、忽略成功定义，或由燃烧率直接推出根因，都会让后续判断失去共同口径。

<a id="分位数直方图与-reduse-的适用边界"></a>

### 先核对样本，再理解桶估计与尾部

这组延迟均值为 204.5 毫秒，最近秩 p99 为 900 毫秒。二者来自同一组值，却强调不同位置。最近秩法使用 ceil(q×n)，便于小样本复算，大规模监控则需按实际聚合方式解释分位数。

经典累计直方图在桶边界之间作线性插值。本课 p90 的排序值为 350 毫秒，桶估计为 500 毫秒，差异来自 le=200 至 le=500 区间缺少精确分布信息。桶应覆盖 SLO 阈值附近并合理细化尾部。counter 先 rate，再 sum by (le)，同边界桶聚合后再求分位数。

阈值占比要另数。这 10 个值中有 8 个小于 300 毫秒，对应 0.8。展示的 0.9 不符合这组输入与比较条件，不能用它来校验生产面板。原记录保留供核对，解释按实际给出的输入计算。

RED 与 USE 互补：服务的速率、错误和时长异常，可继续看资源利用率、饱和度与错误。平均值正常不能否定尾部告警，对 p99 取平均、用过宽桶精确定义尾部或脱离口径看错误数，也不能完成定位。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 请求样本 | 分母纳入哪些有效请求 |
| SLI 计算 | 哪类响应被计为成功 |
| SLO 与预算 | 目标对应哪个完整窗口 |
| 分位数与直方图 | 延迟桶边界放在哪里 |
| RED/USE 指标 | 服务与资源读数怎样对应 |
| 告警调查 | 哪些请求受到影响 |

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

p99 超过 500 毫秒，平均延迟却正常。下一步先查什么？

1. 重启服务，清理可能的积压和连接
2. 按端点、实例拆分分布，并抽取尾部样本
3. 把告警阈值提高到 1 秒再观察
4. 立刻加副本分摊负载

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

先核对分位数口径与桶，再按端点、实例、依赖或时段拆分分布，抽取慢请求样本。均值与尾部的差异提供方向，但不是某个实例故障的直接证明。

重启需要进程异常等证据，调整阈值需要目标与口径依据，扩容需要容量或饱和度证据。尾部若集中于某个实例，再关联该节点 USE 与近期变更。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

相同窗口中，目标与失败数怎样改变预算？

模型固定完整窗口内 1000 个有效请求与同一成功定义，只改变失败数和可用性目标。按请求数算预算与燃烧率，不从算术结果推断根因或自动处置。

| 组别 | 窗口内失败数 | 可用性目标 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 5 个 | 99% | 预算剩 5，燃烧率 0.5 | 目标允许失败 10，实际 5，剩余 5。0.5% 除以 1% 得 0.5。 | 核对共同分母与失败定义，再分别计算允许额度、实际消耗和错误率比值。 |
| B | 5 个 | 99.5% | 预算剩 0，燃烧率 1 | 目标允许失败 5，实际也是 5，完整窗口的 SLI 正好等于 99.5% 目标。 | 核对目标和 5 个失败明细，分别复算 SLI 与剩余额度。 |
| C | 10 个 | 99% | 预算剩 0，燃烧率 1 | 允许与实际失败均为 10，1% 除以 1% 等于 1，和另一格相同燃烧率并非相同失败数。 | 保留 99% 目标、10 个失败与 1000 总数，不只比较最后一个比值。 |
| D | 10 个 | 99.5% | 预算剩 −5，燃烧率 2 | 允许失败 5，实际 10，超支 5。1% 除以 0.5% 得 2。 | 用共同分母核对实际与允许失败，再按预算策略评估，不能由这一格直接决定回滚。 |

| 数值对照 | A | B | C | D |
| --- | --- | --- | --- | --- |
| 允许失败（次） | 10 | 5 | 10 | 5 |
| 实际失败（次） | 5 | 5 | 10 | 10 |

</details>

## 独立复现与预检

只需本地 Python 3，不依赖集群。所有输入为教学构造数据，可以先手算核对。Python 不可用时记录并停止，展示输出与输入不符时保留两者并定位具体计算项。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
python3 - <<'EOF'
import math
total, good, slo = 1000, 990, 0.995
allowed = total*(1-slo); errors = total-good
print('availability =', good/total)
print('allowed errors =', allowed, 'remaining =', allowed-errors)
print('burn rate =', (errors/total)/(1-slo))
d = sorted([40,55,60,80,90,120,150,200,350,900])
for q in (0.5,0.9,0.99):
    print(f'p{int(q*100)} =', d[math.ceil(q*len(d))-1])
print('mean =', sum(d)/len(d))
print('latency SLI (<300ms) =', sum(x<300 for x in d)/len(d))
buckets=[(100,5),(200,8),(500,9),(float('inf'),10)]
def hq(q):
    rank=q*10; pb,pc=0,0
    for b,c in buckets:
        if c>=rank: return pb+(b-pb)*(rank-pc)/(c-pc)
        pb,pc=b,c
print('histogram p50 ~', hq(0.5), 'p90 ~', hq(0.9))
EOF
```

预期与验证：按计数可得 availability≈0.99、allowed≈5、remaining≈−5、burn rate≈2。最近秩 p50=90、p90=350、p99=900，mean=204.5，桶估计 p50≈100、p90≈500。按所给输入，x&lt;300 的占比为 0.8，原示意中的 latency SLI=0.9 不与这段代码对应。浮点显示可能带尾数，不把简写输出当成逐字运行结果。


## 清理

本实验仅向本地标准输出打印，不创建集群对象或文件，无需清理。

## 关联实测

本条采用阅读与自行验证，复现条件见上文。

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

教学推演：本课使用教学构造的 1000 个请求计数与 10 个延迟值，不是现场实测。SLI、SLO、预算与燃烧率依据 Google SRE Book/Workbook，经典直方图插值依据 Prometheus 文档，RED/USE 依据提出者的公开文章。

输入与原示意输出分别保留，其中小于 300 毫秒的占比应按输入核对为 0.8，原 0.9 不作为计算依据。配套现场实验未覆盖 SLO，时间外推还需实际请求流量权重，生产口径应另行确认。

内容修订：1。

- [Google SRE Book：Service Level Objectives](<https://sre.google/sre-book/service-level-objectives/>)
- [Google SRE Workbook：Implementing SLOs](<https://sre.google/workbook/implementing-slos/>)
- [Prometheus 文档：查询函数（histogram\_quantile）](<https://prometheus.io/docs/prometheus/latest/querying/functions/>)
- [Brendan Gregg：The USE Method](<https://www.brendangregg.com/usemethod.html>)
- [Tom Wilkie · Grafana Labs · The RED Method: How to Instrument Your Services](<https://grafana.com/blog/the-red-method-how-to-instrument-your-services/>)

</details>

## 关联课程与演练

- [CPU 只用了三成，p99 为什么快到 2 秒？](cpu-latency.md)
- [HPA 在算什么，PDB 又在等什么](hpa-pdb.md)
- [节点有压力，先读条件和时间](node-pressure.md)
- [沿 Service 查一次连接失败](service-path.md)
- [多个服务同时报错，值班的 kubectl 也开始超时](api-storm.md)

上一篇：[节点有压力，先读条件和时间](node-pressure.md) · 下一篇：[HPA 在算什么，PDB 又在等什么](hpa-pdb.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
