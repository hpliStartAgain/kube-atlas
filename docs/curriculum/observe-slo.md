<a id="可观测性与-slo"></a>

# 告警面板上的预算和 p99，自己算一遍

拿一组请求计数和十个延迟值，自己把可用性、错误预算、燃烧率和分位数算一遍，再换成直方图桶看估计差多少。算对了口径，再决定按 RED 还是 USE 往下查。

## 本课问题

失败数、平均延迟和 p99 各说明了什么？拿到一张告警面板，怎么验它的算法？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/observe-slo) · 约 30 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1从样本算可用性-sli"></a>

## 步骤 1：先说清什么算成功，再算 SLI

用 1000 个请求、990 个成功的计数做基线，分子和分母要来自同一个窗口。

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

990/1000=0.99，可用性 SLI 是 99.0%。

算 SLI 之前，要先约定哪些算有效请求、窗口多长、怎样算成功，比如非 5xx 算不算成功。SLO 是给这个指标定的目标，口径不同，就不能共用一份预算。

</details>

<details>
<summary>补充说明</summary>

这个数来自教学构造的计数，不是线上采样。

</details>

<a id="步骤-2算错误预算与消耗"></a>

## 步骤 2：允许失败多少，实际失败多少

窗口和成功定义不变，把 SLO=99.5% 带进去，分别算出预算额度、实际消耗和燃烧率。

### 先预测

同一个完整窗口里有 1000 个有效请求，失败了 10 个，SLO=99.5%。这时错误预算是什么状态？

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

1000×(1−0.995)=5，允许失败 5 个，实际失败 10 个，剩余额度是 −5，已经超支。实际错误率 0.01 除以目标允许的 0.005，燃烧率是 2。

这里比的是同一个请求窗口。要把这个速率推到别的时间段，得先说清流量和口径怎么保持一致，光凭这一个数决定发布还是回滚是不够的。

答案：第 2 项。

允许失败 1000×(1−0.995)=5，减去实际的 10，剩 −5，也就是超支 5 个。

选「还剩 5 个」的，是把允许额度当成了剩余额度。50 来自把 0.5% 看成了 5%。这题算的是可用性预算，用不着延迟样本，延迟 SLI 按它自己的定义另算。

</details>

<details>
<summary>补充说明</summary>

Python 的浮点显示可能带一串尾数，示例按简洁数值写。

</details>

<a id="步骤-3用最近秩法算分位数"></a>

## 步骤 3：这份延迟报告里，哪一行算错了？

下面回放的是一份有错的报告。用给出的 10 个延迟值，按最近秩法重算 p50、p90 和 p99，再数一遍有几个请求快于 300 毫秒。对照四行记录，找出和代码对不上的那一行。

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

最后一行的达标率写错了。小于 300 毫秒的有 40、55、60、80、90、120、150、200，一共 8 个。按代码里的 x&lt;300，结果是 8/10=0.8。350 和 900 都超过阈值，报告里的 0.9 多算了一个。

前三行算得出来。10 个数从小到大排好，取第 ceil(q×n) 个，p50、p90、p99 分别是第 5、9、10 个，也就是 90、350、900 毫秒。均值只有 204.5 毫秒，只看均值，最慢的那两次请求就漏掉了。

</details>

<a id="步骤-4读懂直方图分位数的插值"></a>

## 步骤 4：同一组值，换成累计桶再算

不再保留每个样本的精确位置，只留每个桶的累计数，拿分位数估计和刚才排序得出的结果比一比。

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

le=100、200、500、+Inf 的累计计数分别是 5、8、9、10。在桶内线性插值，得到 p50≈100、p90≈500，最近秩的样本值却是 90、350。桶里每个样本落在哪儿没有保留下来，估计准不准取决于桶有多宽。

经典直方图的 PromQL 可以写成 histogram\_quantile(0.9, sum(rate(http\_request\_duration\_seconds\_bucket\[5m\])) by (le))。要先把相同桶边界的计数聚合起来再求分位数，各实例的 p99 直接取平均是不对的。

</details>

<details>
<summary>补充说明</summary>

这里的简化函数只演示题目里的 p50/p90，不能无条件推到 +Inf 桶或所有类型的直方图上。

</details>

<a id="步骤-5用-reduse-与燃烧率组织调查"></a>

## 步骤 5：指标对回服务和资源，再定调查顺序

看燃烧率的量级和外推的前提，再挑请求侧或资源侧的指标，别把一个告警数值直接当成根因。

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

RED 是 Rate、Errors、Duration，适合请求驱动的服务。USE 是 Utilization、Saturation、Errors，适合资源。先弄清 SLI、窗口和影响范围，再按端点或实例拆开，关联近期变更，最后才决定怎么干预。

教学公式用 30 天窗口，燃烧率 2 持续 1 小时，大约用掉月预算的 0.28%。拿请求数预算去推时间，前提是各时段的流量权重大致一样，这个数不是 1000 个请求直接测出来的整月消耗。

多窗口、多燃烧率告警结合长短两种观察区间，分辨快速消耗和持续消耗，几个窗口要一起看，光凭告警名字定不了故障原因。

</details>

<details>
<summary>补充说明</summary>

输出为教学推演，按 30 天预算窗口计算。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="slislo错误预算与燃烧率的算术"></a>

### 预算的分母、窗口和外推前提

SLI 是对服务行为的测量，比如成功请求占有效请求的比例，或者低于阈值的请求占比。SLO 给它定目标，SLA 是带后果的协议。窗口、有效请求和成功定义不一样，结果就不能直接合在一起。

请求型错误预算是 (1−SLO)×窗口内的有效请求数。SLO=99.5%、总数 1000 时，允许 5 个失败。燃烧率是实际错误率/(1−SLO)，1 表示正好等于目标允许的错误率，2 表示两倍。预算超支是做风险决策的一个输入，它本身不会触发自动回滚。

SRE Workbook 的多窗口、多燃烧率方法，用不同长度的观察区间配不同的阈值，比如 1 小时和 6 小时窗口，兼顾响应速度和持续性。按时间比例估算请求型的月预算时，必须把各时段的流量权重算进去，随便一个短窗口的错误率，不能等比例搬到整月。

本课的计数和延迟都是教学构造的数据，每一步算术都能自己重算。把 SLA 当内部目标、忽略成功定义、或者由燃烧率直接推出根因，后面的判断就没了共同的口径。

<a id="分位数直方图与-reduse-的适用边界"></a>

### 先把样本算对，再看桶估计和尾部

这组延迟均值 204.5 毫秒，最近秩 p99 是 900 毫秒。两个数来自同一组值，强调的位置不同。最近秩法用 ceil(q×n)，小样本时好重算，大规模监控里要按实际的聚合方式来理解分位数。

经典累计直方图在桶边界之间做线性插值。本课 p90 的排序值是 350 毫秒，桶估计是 500 毫秒，差在 le=200 到 le=500 这一段没有精确的分布信息。桶要覆盖 SLO 阈值附近，尾部也要切得够细。counter 先 rate，再 sum by (le)，同边界的桶聚合以后再求分位数。

阈值占比要单独数。这 10 个值里有 8 个小于 300 毫秒，是 0.8。展示出来的 0.9 跟这组输入和比较条件对不上，不能拿它去校验生产面板。原记录留着供对照，解释按实际给的输入来算。

RED 和 USE 互相补充，服务的速率、错误和时长出了异常，可以接着看资源的利用率、饱和度和错误。平均值正常，尾部告警照样可能是真的。对 p99 取平均、用过宽的桶去精确定义尾部、或者脱离口径看错误数，都定位不到问题。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 请求样本 | 分母里算了哪些有效请求 |
| SLI 计算 | 哪类响应算作成功 |
| SLO 与预算 | 目标对应的是哪个完整窗口 |
| 分位数与直方图 | 延迟桶的边界放在哪儿 |
| RED/USE 指标 | 服务和资源的读数怎么对应 |
| 告警调查 | 哪些请求受到了影响 |

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

p99 超过了 500 毫秒，平均延迟却正常。下一步先查什么？

1. 重启服务，清理可能的积压和连接
2. 按端点、实例拆分分布，并抽取尾部样本
3. 把告警阈值提高到 1 秒再观察
4. 立刻加副本分摊负载

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

先看分位数的口径和桶，再按端点、实例、依赖或时段把分布拆开，抽几条慢请求的样本。均值和尾部的差别给了方向，但证明不了是哪个实例出了故障。

重启、调阈值、加副本，都是还没定位就先动手了。重启要有进程异常之类的证据，调阈值要有目标和口径上的依据，扩容要有容量或饱和度的证据。尾部要是集中在某个实例上，再去关联那个节点的 USE 和近期变更。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

同一个窗口里，目标和失败数怎么改变预算？

完整窗口内 1000 个有效请求，成功定义不变，只改失败数和可用性目标。按请求数算预算和燃烧率，不从算术结果推根因，也不据此自动处置。

| 组别 | 窗口内失败数 | 可用性目标 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 5 个 | 99% | 预算剩 5，燃烧率 0.5 | 目标允许失败 10 个，实际 5 个，剩 5 个。0.5% 除以 1% 是 0.5。 | 先看分母和失败定义是不是同一套，再分别算允许额度、实际消耗和错误率之比。 |
| B | 5 个 | 99.5% | 预算剩 0，燃烧率 1 | 目标允许失败 5 个，实际也是 5 个，完整窗口的 SLI 正好等于 99.5% 的目标。 | 对一下目标和 5 个失败的明细，SLI 和剩余额度分别重算。 |
| C | 10 个 | 99% | 预算剩 0，燃烧率 1 | 允许和实际失败都是 10 个，1% 除以 1% 等于 1。和另一格燃烧率相同，失败数却不一样。 | 把 99% 的目标、10 个失败和 1000 的总数都留着，别只比最后那个比值。 |
| D | 10 个 | 99.5% | 预算剩 −5，燃烧率 2 | 允许失败 5 个，实际 10 个，超支 5 个。1% 除以 0.5% 是 2。 | 用同一个分母对实际和允许的失败数，再按预算策略评估，这一格本身决定不了要不要回滚。 |

| 数值对照 | A | B | C | D |
| --- | --- | --- | --- | --- |
| 允许失败（次） | 10 | 5 | 10 | 5 |
| 实际失败（次） | 5 | 5 | 10 | 10 |

</details>

## 独立复现与预检

只要本地有 Python 3，不依赖集群。输入全是教学构造的数据，可以先手算一遍。没有 Python 就记下来并停止。展示的输出和输入对不上时，两份都留着，找出具体是哪一项算错了。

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

预期与验证：按计数能得到 availability≈0.99、allowed≈5、remaining≈−5、burn rate≈2。最近秩 p50=90、p90=350、p99=900，mean=204.5，桶估计 p50≈100、p90≈500。按所给输入，x&lt;300 的占比是 0.8，原示意里的 latency SLI=0.9 和这段代码对不上。浮点显示可能带尾数，简写的输出不要当成逐字的运行结果。


## 清理

本实验只往本地标准输出打印，不建集群对象，也不写文件，不用清理。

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
- [CPU 早就超了目标，HPA 怎么一动不动？](hpa-pdb.md)
- [Pod 被驱逐了，是节点有压力还是失联了](node-pressure.md)
- [Pod 都好好的，经 Service 就是连不上](service-path.md)
- [多个服务同时报错，值班的 kubectl 也开始超时](api-storm.md)

上一篇：[Pod 被驱逐了，是节点有压力还是失联了](node-pressure.md) · 下一篇：[CPU 早就超了目标，HPA 怎么一动不动？](hpa-pdb.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
