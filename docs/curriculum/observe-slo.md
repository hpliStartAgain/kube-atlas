# 可观测性与 SLO

用一组可手算的小样本理解 SLI、SLO 与错误预算的算术，区分平均值与分位数，读懂直方图分位数的插值边界，并用 RED/USE 与燃烧率组织告警调查。

从 API 对象到请求成功 · 第 15 项 · 预计 30 分钟 · 内容修订 1

[在线练习](https://hplistartagain.github.io/kube-atlas/#/learn/observe-slo) · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 请求样本 | 哪些请求进入统计 |
| SLI 计算 | 成功与失败如何定义 |
| SLO 与预算 | 目标和窗口如何对应 |
| 分位数与直方图 | 桶边界覆盖哪些延迟 |
| RED/USE 指标 | 服务与资源指标如何对齐 |
| 告警调查 | 告警影响范围如何确认 |

## 本课问题

错误预算怎么算，p99 告警而平均值正常时该查什么？

## 步骤 1：从样本算可用性 SLI

SLI 是具体测量，SLO 是目标。先用可手算的样本把算术走通。

### 操作

```bash
python3 - <<'EOF'
total, good = 1000, 990
print('availability SLI =', good/total)
EOF
```

<details>
<summary>展开观察、解释与预测答案</summary>

```text
availability SLI = 0.99
```

本窗口 1000 个请求、990 个成功，可用性 SLI 为 99.0%。SLI 必须指明窗口与『成功』定义（如非 5xx）；不同定义得到不同 SLI。样本为教学构造数据，不是现场实测。

</details>

## 步骤 2：算错误预算与消耗

错误预算把 SLO 变成可消耗的额度，是发布与告警决策的共同语言。

### 先预测

SLO 99.5%，窗口内 1000 个请求失败 10 个，先预测错误预算状态？

1. 预算还剩 5 个失败额度
2. 预算已耗尽并超支 5 个
3. 预算还剩 50 个失败额度
4. 缺少延迟数据，无法判断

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
<summary>展开观察、解释与预测答案</summary>

```text
allowed errors = 5.0
actual errors = 10
budget remaining = -5.0
burn rate = 2.0
```

SLO 99.5% 意味着每 1000 个请求允许 5 个失败；实际 10 个失败，预算剩 -5，已耗尽并超支。燃烧率 = 实际错误率 / 预算错误率 = 0.01/0.005 = 2，表示按当前速度消耗预算的速度是可持续速度的 2 倍。样本为教学构造数据。

答案：第 2 项。

允许失败 = 1000 × (1 − 0.995) = 5，实际 10，剩余 5 − 10 = −5，即耗尽并超支。如何区分其他选项：A 把『允许额度』当成『剩余额度』，剩余额度要减去已消耗；C 把 0.5% 误算成 5%；D 混淆了可用性预算与延迟 SLI，可用性预算只需成功/失败计数。验证就是这一步的算术，任何监控面板都应能复现。

</details>

## 步骤 3：用最近秩法算分位数

平均值掩盖尾部。用 10 个延迟样本手算 p50/p90/p99，建立分位数直觉。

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
<summary>展开观察、解释与预测答案</summary>

```text
p50 = 90
p90 = 350
p99 = 900
latency SLI (<300ms) = 0.9
```

最近秩法：第 ceil(q×n) 个值。p50=90、p90=350、p99=900 毫秒，平均值约 204.5 毫秒，远低于 p99——尾部被平均掩盖。延迟 SLI 定义为小于 300 毫秒的请求占比，9/10=90%。样本为教学构造数据。

</details>

## 步骤 4：读懂直方图分位数的插值

Prometheus 直方图按桶计数，分位数是桶内插值估计，精度受桶宽限制。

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
<summary>展开观察、解释与预测答案</summary>

```text
histogram p50 ~ 100.0
histogram p90 ~ 500.0
```

同样本按桶 le=100/200/500/+Inf 累计为 5/8/9/10。histogram\_quantile 在桶边界间线性插值：p50 落在 le=100 桶上界得 100（真实 90），p90 落在 le=500 桶上界得 500（真实 350）。桶越宽估计越粗，p99 尤其依赖尾部桶设计。PromQL 形如 histogram\_quantile(0.9, sum(rate(http\_request\_duration\_seconds\_bucket\[5m\])) by (le))。样本为教学构造数据。

</details>

## 步骤 5：用 RED/USE 与燃烧率组织调查

指标要按对象类型选框架，告警要按预算消耗速度分级，调查要有顺序。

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
<summary>展开观察、解释与预测答案</summary>

```text
burn rate = 2.0
1h 窗口按此速度消耗预算比例 = 0.002777777777777778
（教学推演：30 天预算窗口下，燃烧率 2 持续 1 小时消耗约 0.28% 的月度预算）
```

RED（Rate、Errors、Duration）面向请求驱动的服务，USE（Utilization、Saturation、Errors）面向资源。告警调查顺序：先确认 SLI 与窗口口径，再算燃烧率与影响范围（哪些端点/实例），再对照近期变更，最后才干预。多窗口多燃烧率告警（SRE Workbook）用短窗口捕捉快速消耗、长窗口捕捉缓慢消耗。本步为教学推演，数值由样本算出。

</details>

## 原理深读

### SLI、SLO、错误预算与燃烧率的算术

SLI 是对服务行为的具体测量（可用性=成功请求/总请求，延迟=低于阈值的请求占比），必须指明窗口与成功定义；SLO 是 SLI 的目标值；SLA 是带后果的协议，三者不能混用。错误预算 = (1 − SLO) × 窗口内总请求，把『还能坏多少』量化：SLO 99.5%、1000 请求允许 5 个失败。

燃烧率 = 实际错误率 / (1 − SLO)，燃烧率 1 表示恰好按可持续速度消耗预算，2 表示两倍速。SRE Workbook 的多窗口多燃烧率告警用短窗口（如 1 小时）高燃烧率捕捉急性故障、长窗口（如 6 小时）低燃烧率捕捉慢性退化，兼顾灵敏度与噪声。预算耗尽是发布冻结与风险决策的输入，不是自动回滚指令。

本课所有数值来自教学构造样本，可手算复核，不是现场实测。反例：把 SLA 当 SLO 对外承诺；用成功数而不指明窗口算预算；把不同成功定义的 SLI 混在同一预算里；把燃烧率告警当根因结论。

### 分位数、直方图与 RED/USE 的适用边界

平均值掩盖尾部：样本均值约 204.5 毫秒而 p99 达 900 毫秒，只看均值会漏掉尾部退化。最近秩法取第 ceil(q×n) 个值，适合小样本手算；生产用直方图。Prometheus 直方图是累计桶计数，histogram\_quantile 在桶边界间线性插值，结果受桶宽限制：本课 p90 真实 350 毫秒、桶估计 500 毫秒，误差来自 le=200 到 le=500 的宽桶。

桶设计要覆盖 SLO 阈值附近并细化尾部；对 counter 用 rate() 再 sum by (le)，跨实例聚合必须先加桶计数再求分位数，不能对分位数求平均。RED 面向请求驱动服务（速率、错误、时长），USE 面向资源（利用率、饱和度、错误），两者互补：服务 RED 异常时下钻节点 USE。

告警调查先核对口径与窗口，再算燃烧率与范围，再对照变更，最后干预。反例：对 p99 再取平均；用宽桶估 p99 并据以定 SLO；把错误计数告警脱离预算上下文；用平均值正常否定 p99 告警。

## 迁移练习

告警 p99 延迟超过 500 毫秒，面板显示平均延迟正常。最有区分度的下一步检查是什么？

1. 重启服务以清除可能的请求积压与连接
2. 按端点/实例拆分布并抽尾部样本
3. 把告警阈值调高到 1 秒观察
4. 立即增加副本数分摊负载

<details>
<summary>展开迁移题答案</summary>

答案：第 2 项。

平均正常而 p99 升高，说明慢请求集中在某个子集（某端点、某实例、某依赖或某时间段），按维度拆分分布并抽尾部样本才能定位。其他选项何时再考虑：重启适用于已确认进程状态异常（如死锁、泄漏），无证据重启会丢现场；调高阈值是掩盖告警，只有确认 SLO 本身定错时才修订；扩副本适用于已确认容量饱和（USE 的饱和度证据），本题尚未定位。若尾部集中在单实例，再查该节点 USE 与近期变更。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

同样的失败数，错误预算消耗一定相同吗？

固定同一完整窗口的 1000 个有效请求，成功定义不变。按请求数计算预算与燃烧率，不推断根因或自动处置。

| 组别 | 窗口失败数 | 可用性目标 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 5 个 | 99% | 剩余预算 5，燃烧率 0.5 | 允许失败 10 个，实际失败 5 个，剩余 5 个。0.5% 错误率除以 1% 预算错误率等于 0.5。 | 复核同窗口总数和失败定义，手算允许失败 10 个，再用实际错误率除以预算错误率。 |
| B | 5 个 | 99.5% | 剩余预算 0，燃烧率 1 | 允许失败 5 个，实际失败 5 个，预算恰好用完。0.5% 除以 0.5% 等于 1，窗口 SLI 恰等于目标。 | 核对目标确为 99.5%，对照 5 个失败的明细，分别算窗口 SLI 和预算余额。 |
| C | 10 个 | 99% | 剩余预算 0，燃烧率 1 | 允许失败 10 个，实际失败 10 个。1% 除以 1% 等于 1，与另一格同燃烧率但实际失败数不同。 | 复核目标为 99%、失败数为 10，保留错误数与请求总数，不能只比较燃烧率数值。 |
| D | 10 个 | 99.5% | 剩余预算 -5，燃烧率 2 | 允许失败 5 个，实际失败 10 个，预算超支 5 个。1% 除以 0.5% 等于 2。 | 以 1000 为共同分母核对 10 个失败与 5 个允许失败，再对照预算策略而非直接决定回滚。 |

| 数值对照 | A | B | C | D |
| --- | --- | --- | --- | --- |
| 允许失败（次） | 10 | 5 | 10 | 5 |
| 实际失败（次） | 5 | 5 | 10 | 10 |

</details>

## 独立复现与预检

本地 Python 3 即可，不需要集群。样本为教学构造数据，全部数值可手算复核。停止条件：Python 不可用时记录并停止。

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

预期与验证：availability=0.99；allowed=5、remaining=-5；burn rate=2.0；p50=90、p90=350、p99=900；mean=204.5；latency SLI=0.9；直方图 p50≈100、p90≈500。所有结果与课文一致。

## 清理

本实验只在本地标准输出打印计算结果，不创建对象、不写文件，无需清理。

## 关联实测

本条采用阅读与自行验证，复现条件见上文。

## 来源

教学推演：本课全部数值来自教学构造的小样本（1000 请求计数与 10 个延迟值），可手算与脚本复核，不是现场实测；SLI/SLO/错误预算/燃烧率概念依据 Google SRE Book 与 Workbook，分位数插值依据 Prometheus 官方函数文档，RED/USE 依据各自提出者的公开文章。配套现场实验未覆盖 SLO 计算，生产口径需按实际监控数据另行核对。

- [Google SRE Book：Service Level Objectives](<https://sre.google/sre-book/service-level-objectives/>)
- [Google SRE Workbook：Implementing SLOs](<https://sre.google/workbook/implementing-slos/>)
- [Prometheus 文档：查询函数（histogram\_quantile）](<https://prometheus.io/docs/prometheus/latest/querying/functions/>)
- [Brendan Gregg：The USE Method](<https://www.brendangregg.com/usemethod.html>)
- [Tom Wilkie · Grafana Labs · The RED Method: How to Instrument Your Services](<https://grafana.com/blog/the-red-method-how-to-instrument-your-services/>)

## 关联课程与演练

- [cpu-latency](cpu-latency.md)
- [hpa-pdb](hpa-pdb.md)
- [node-pressure](node-pressure.md)
- [service-path](service-path.md)
- [api-storm](api-storm.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
