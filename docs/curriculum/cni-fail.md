<a id="新-pod-在一个节点上卡在创建"></a>

# 扩容后，只有 node-b 上的新 Pod 一直起不来

## 现场问题

14:10 报表批处理 report-worker 从 6 个副本扩到 10 个。落到 node-b 的 4 个新副本一直是 ContainerCreating，这台节点上已有的 11 个 Pod 照常运行，落在其他节点的新副本也都已 Running。node-b 在 12 月 9 日做过一次磁盘维护。

影响：批处理吞吐只有预期的 70%，夜间报表任务积压，预计赶不上业务约定的 18:00 出数时间。

<details>
<summary>看案情提要</summary>

14:10 扩容后，node-b 上的 4 个新副本卡在 ContainerCreating，其他节点正常。

</details>

[接手这起演练](https://hplistartagain.github.io/kube-atlas/#/case/cni-fail) · 约 30 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

## 自由取证

先想一想：现在最需要区分哪两种解释，哪项检查能帮忙？在网页工作台选择或输入以下命令，回放本案预设证据。先选检查，再按需要看线索与输出。

### 查看 node-b 上未运行的 Pod

```bash
kubectl get pods -A -o wide --field-selector spec.nodeName=node-b,status.phase!=Running
```

<details>
<summary>看检查线索</summary>

这条命令只列 node-b 上 phase 不为 Running 的 Pod，先看 STATUS、IP 和 AGE。IP 列是 API 当前记录的地址，不能单凭它判断网络配置完成到了哪一步。空列表也不包含 Running Pod 的就绪情况。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
NAMESPACE   NAME                            READY   STATUS              RESTARTS   AGE   IP       NODE     NOMINATED NODE   READINESS GATES
report      report-worker-58c6d9f7b-8lq2v   0/1     ContainerCreating   0          14m   <none>   node-b   <none>           <none>
report      report-worker-58c6d9f7b-c6m9x   0/1     ContainerCreating   0          14m   <none>   node-b   <none>           <none>
report      report-worker-58c6d9f7b-g4t7k   0/1     ContainerCreating   0          14m   <none>   node-b   <none>           <none>
report      report-worker-58c6d9f7b-z5w1r   0/1     ContainerCreating   0          14m   <none>   node-b   <none>           <none>
```

</details>

### 查看一个卡住副本的事件

```bash
kubectl describe pod report-worker-58c6d9f7b-8lq2v -n report | sed -n '/^Events:/,$p'
```

<details>
<summary>看检查线索</summary>

从 Message 里分清失败动作、插件名和更内层的错误，再看 Age 与重复次数。若消息涉及地址分配，记下范围，另查网络配置和地址记录来区分实际占用与记录占用，事件本身不提供地址归属。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
Events:
  Type     Reason                  Age                 From               Message
  ----     ------                  ----                ----               -------
  Normal   Scheduled               14m                 default-scheduler  Successfully assigned report/report-worker-58c6d9f7b-8lq2v to node-b
  Warning  FailedCreatePodSandBox  14m                 kubelet            Failed to create pod sandbox: rpc error: code = Unknown desc = failed to setup network for sandbox "9c41d07be2a3f58e61c0d4a7b95e3f20c18a6d7e44b2f90a31c5d8e7f6a2b1c0": plugin type="bridge" failed (add): failed to allocate for range 0: no IP addresses available in range set: 198.51.100.65-198.51.100.126
  Warning  FailedCreatePodSandBox  37s (x58 over 14m)  kubelet            (combined from similar events): Failed to create pod sandbox: rpc error: code = Unknown desc = failed to setup network for sandbox "2be7f04c19d35a6e8b0c7f1d2a9e43b5c6d8f0a1e2b3c4d5e6f7a8b9c0d1e2f3": plugin type="bridge" failed (add): failed to allocate for range 0: no IP addresses available in range set: 198.51.100.65-198.51.100.126
```

</details>

### 在 node-b 上核对网络配置与地址记录

```bash
# node-b 上执行，只读
jq -c '.name, (.plugins[] | {type, ipam})' /etc/cni/net.d/10-atlas-net.conflist
ls /var/lib/cni/networks/atlas-net | wc -l
ls -ltr --time-style=+%F /var/lib/cni/networks/atlas-net | sed -n '2,4p'
tr -d '\r' < /var/lib/cni/networks/atlas-net/198.51.100.100
```

<details>
<summary>看检查线索</summary>

先核对网络名、IPAM 类型、地址范围及 dataDir，未设置 dataDir 时再按默认目录对应记录。ls 的计数包含辅助文件，核算地址数前应另查完整目录，把 lock、last\_reserved\_ip.0 与地址文件分开。日期片段只展示部分记录，文件中的容器 ID 和接口名还要与运行时核对。格式随插件版本可能不同。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
"atlas-net"
{"type":"bridge","ipam":{"type":"host-local","ranges":[[{"subnet":"198.51.100.64/26"}]]}}
{"type":"portmap","ipam":null}
63
-rw-r--r-- 1 root root 70 2026-12-02 198.51.100.71
-rw-r--r-- 1 root root 70 2026-12-02 198.51.100.74
-rw-r--r-- 1 root root 70 2026-12-03 198.51.100.66
5e0a9c1d7b3f8e21a4c6d0b9f7e3a25c18d4b6e0f9a7c3d5b2e8f1a4c6d9b0e7
eth0
```

</details>

### 在 node-b 上确认运行时可用并列出全部沙箱

```bash
crictl info >/dev/null && echo 'runtime: ok' && crictl pods
```

<details>
<summary>看检查线索</summary>

runtime: ok 只表示前面的 crictl info 成功返回，随后列表还要确认是否读取成功。按 POD ID、STATE 和 CREATED 识别现存沙箱，NotReady 也要纳入归属核对。计算占地址的沙箱数还需另查 hostNetwork 等配置，不能直接把列表行数当成地址用量。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
runtime: ok
POD ID          CREATED       STATE      NAME                              NAMESPACE     ATTEMPT   RUNTIME
f4b29c71d8e05   2 hours ago   NotReady   report-archive-29170560-q8w2d     report        0         (default)
c2f81a9e04d7b   2 hours ago   Ready      inventory-5d9c7b6f4-wq7tn         shop          0         (default)
7ab3d95e1c6f0   9 hours ago   Ready      web-7c5d8f9b6-4kd8s               shop          0         (default)
e5d0c34a9b218   9 hours ago   Ready      web-7c5d8f9b6-x2m7p               shop          0         (default)
19f6b7c2d8e43   2 days ago    Ready      cart-6f8b9c7d5-h5rjw              shop          0         (default)
4d8e2a61f3b95   3 days ago    Ready      report-worker-58c6d9f7b-ntz4q     report        0         (default)
b7c19e3f5a2d6   5 days ago    Ready      coredns-7db6d8ff4d-v8l2k          kube-system   0         (default)
0f3a6d8c2b9e1   6 days ago    Ready      metrics-agent-4wq9h               monitoring    0         (default)
8e5b2f71c4a0d   6 days ago    Ready      log-agent-k7c2n                   logging       0         (default)
a3c97d1e6f28b   6 days ago    Ready      web-7c5d8f9b6-p9w4z               shop          0         (default)
6d2e4b8a1f97c   6 days ago    Ready      kube-proxy-r6tjx                  kube-system   0         (default)
51a8c3e9d7f2b   6 days ago    Ready      node-exporter-m8d5s               monitoring    0         (default)
```

</details>

### 在 node-b 上逐条核对地址记录的归属

```bash
# node-b 上执行，只读；中间结果写入本次新建的临时目录
W=$(mktemp -d /tmp/atlas-orphans.XXXXXX) || exit 1
kubectl get pods -A --field-selector spec.nodeName=node-b -o jsonpath='{range .items[*]}{.status.podIP}{"\n"}{end}' > "$W/api-ips.txt" || exit 1
cd /var/lib/cni/networks/atlas-net || exit 1
for f in 198.51.100.*; do
  id=$(sed -n 1p "$f" | tr -d '\r'); ifn=$(sed -n 2p "$f" | tr -d '\r')
  out=$(crictl inspectp "$id" 2>&1)
  if [ $? -eq 0 ]; then s=present
  elif printf '%s' "$out" | grep -q 'code = NotFound'; then s=absent
  else s=unknown; fi
  grep -Fqx -- "$f" "$W/api-ips.txt"
  case $? in 0) a=api-ip ;; 1) a=no-api-ip ;; *) a=unknown ;; esac
  echo "$f ${id:0:12} $ifn $(date -r "$f" +%F) $s $a"
done > "$W/ipam.txt"
awk '{print $5, $6}' "$W/ipam.txt" | sort | uniq -c
grep ' absent ' "$W/ipam.txt" | sort -k4 | sed -n '1p;$p'
```

<details>
<summary>看检查线索</summary>

汇总的两项分别是运行时查询结果和 API 地址匹配结果，present 表示查到沙箱，absent 仅指明确返回 NotFound，unknown 表示尚未查明。核对分类总数与地址文件数。有 absent 记录时，末尾才会列出日期最早和最晚的记录。一次比对不能确认记录长期无主，还要排除创建、删除中的变化并重复采样，unknown 不能算作无主。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
     52 absent no-api-ip
      9 present api-ip
198.51.100.71 a81f4c2e9d06 eth0 2026-12-02 absent no-api-ip
198.51.100.112 0c7d3b9e5a12 eth0 2026-12-09 absent no-api-ip
```

</details>

### 查询报表任务队列积压

```bash
curl -s https://jobs.atlas.example/api/queues/report | jq '{pending, workers}'
```

<details>
<summary>看检查线索</summary>

pending 是待处理任务数，workers 是正在消费的 worker 数。按时间重复读取，比较 worker 数与部署期望，以及积压的增减。一次积压较少，也可能只是新任务来得少。

</details>

<details>
<summary>看当时的原始输出</summary>

```text
{
  "pending": 1840,
  "workers": 6
}
```

</details>

## 提出判断与处置

这些检查能支持什么判断？先选出理由，再考虑要改变哪个条件。

### 判断候选

1. IPAM 残留了已删除沙箱的地址
2. 节点缺少 bridge 插件
3. 节点的 Pod 网段太小
4. 节点上的 Pod 数达到 maxPods 上限

### 处置候选

以下命令是网页模拟选项，包含无效处置；独立实验见[复现与预检](#独立复现与预检)。

1. 按文件名清单直接删除记录

<details>
<summary>看第 1 项的模拟命令</summary>

```bash
# 演练模拟：cordon 后，按一次比对得到的文件名清单逐个删除 /var/lib/cni/networks/atlas-net 下的记录
```

</details>

2. 重启 containerd

<details>
<summary>看第 2 项的模拟命令</summary>

```bash
# 演练模拟：在 node-b 上重启 containerd 服务
```

</details>

3. 给节点换更大的 Pod 网段

<details>
<summary>看第 3 项的模拟命令</summary>

```bash
# 演练模拟：为 node-b 重新分配更大的 podCIDR
```

</details>

4. 核实孤儿后按插件语义释放

<details>
<summary>看第 4 项的模拟命令</summary>

```bash
# 演练模拟，以下是步骤说明，不是可执行命令
# 1. 记录 node-b 当前的调度状态（本案为可调度），再 cordon；cordon 只阻止新调度，已绑定的 4 个副本和 DaemonSet 仍会继续发起 CNI ADD
# 2. 确认 containerd 可用，按 leak-diff 的方法间隔 5 分钟再采一次；只取两次都为 absent、no-api-ip，且 ID 与接口名完整的记录，任何 unknown 不处理
# 3. 确认这些 ID 不属于正在创建或删除中的沙箱，记录中的网络名、配置与 dataDir 与 atlas-net 一致
# 4. 按插件与运行时支持的方法释放：本案的运行时与插件未启用 CNI GC（演练设定），对每条孤儿使用 ADD 时相同的网络配置、容器 ID 与接口名发起 CNI DEL，由插件在自己的锁内删除记录；不直接删除文件，分批进行
# 5. 每批之后复核：9 个现存沙箱的地址记录不变，4 个新副本拿到地址并 Running，孤儿数下降，任务积压回落
# 6. 完成后按第 1 步的记录恢复调度状态（本案执行 uncordon），保存清单、两次采集结果与操作记录
```

</details>

<details>
<summary>看判断与处置的理由</summary>

### 判断说明

- IPAM 残留了已删除沙箱的地址（成立）：地址池 61 个地址全有记录，只有 9 个属于现存沙箱。另外 52 条的容器 ID 运行时明确查不到，API 里也没有 Pod 用这些地址，日期都不晚于磁盘维护。按演练设定，维护时 containerd 的状态目录被重建，旧沙箱再也不会触发 CNI DEL，host-local 的文件就留了下来。
- 节点缺少 bridge 插件（不成立）：错误来自 plugin type="bridge" failed (add) 里的地址分配步骤，插件已经找到并执行了，node-b 上也已经有 9 个沙箱在用这套网络。错误提示 failed to find plugin 或找不到网络配置时，才查插件。
- 节点的 Pod 网段太小（不成立）：/26 可分配 61 个地址，节点上占地址的沙箱只有 9 个，加上 4 个新副本也才 13 个。现存的占地址沙箱真的接近地址池上限时，才是网段不够。
- 节点上的 Pod 数达到 maxPods 上限（不成立）：调度器已经把 Pod 分到了 node-b，失败出在节点上配置沙箱网络的阶段。maxPods 不够时 Pod 会停在 Pending，调度事件里有 Too many pods，看到这种事件再查 maxPods。

### 处置说明

- 按文件名清单直接删除记录（不采用）：一次快照加文件名证明不了归属，读取失败会被误当成不存在。cordon 之后在途的 ADD 还在进行，绕过插件的锁直接删文件，可能删掉刚分给新沙箱的记录，造成地址重复，链里 portmap 等插件的残留也清不掉。节点已排空、kubelet 和运行时都已停止，并按插件文档的手工步骤操作，或者节点马上要重建时，才这样做。
- 重启 containerd（不采用）：本案的 containerd 已经不认识这些旧沙箱，重启不会替它们补发 CNI DEL（演练设定），地址照样被占着，重启期间节点上的沙箱操作还会中断。containerd 自己卡死，或者配置变更需要生效时才重启。运行时和插件支持并启用了 CNI GC 时，按文档确认回收在什么时机触发，不要靠重启碰运气。
- 给节点换更大的 Pod 网段（不采用）：节点的 podCIDR 分配之后不能改，只能重新注册节点。泄漏的根子没有处理，新的地址池迟早也会被占满。现存的占地址沙箱确实接近地址池上限时，才考虑换网段。
- 核实孤儿后按插件语义释放（有效）：只处理有归属证明、在途活动稳定后仍然成立的孤儿：运行时明确查不到，API 里也没有 Pod 用这个地址，两次采集结果一致。CNI 规范要求网络命名空间已经不在时 DEL 也能完成并释放地址，对同一容器 ID 和接口名重复 DEL 也应成功，所以用与 ADD 相同的参数发 DEL，让插件在自己的锁里释放记录，链里其他插件也有机会清理。cordon 停不了在途分配，每条释放前都要复核。改完复查新副本、现存地址、孤儿数和任务积压，再恢复原来的调度状态。

### 证据解释

**查看 node-b 上未运行的 Pod**：这条命令只列 node-b 上 phase 不为 Running 的 Pod，先看 STATUS、IP 和 AGE。IP 列是 API 当前记录的地址，不能单凭它判断网络配置完成到了哪一步。空列表也不包含 Running Pod 的就绪情况。

**查看一个卡住副本的事件**：从 Message 里分清失败动作、插件名和更内层的错误，再看 Age 与重复次数。若消息涉及地址分配，记下范围，另查网络配置和地址记录来区分实际占用与记录占用，事件本身不提供地址归属。

**在 node-b 上核对网络配置与地址记录**：先核对网络名、IPAM 类型、地址范围及 dataDir，未设置 dataDir 时再按默认目录对应记录。ls 的计数包含辅助文件，核算地址数前应另查完整目录，把 lock、last\_reserved\_ip.0 与地址文件分开。日期片段只展示部分记录，文件中的容器 ID 和接口名还要与运行时核对。格式随插件版本可能不同。

**在 node-b 上确认运行时可用并列出全部沙箱**：runtime: ok 只表示前面的 crictl info 成功返回，随后列表还要确认是否读取成功。按 POD ID、STATE 和 CREATED 识别现存沙箱，NotReady 也要纳入归属核对。计算占地址的沙箱数还需另查 hostNetwork 等配置，不能直接把列表行数当成地址用量。

**在 node-b 上逐条核对地址记录的归属**：汇总的两项分别是运行时查询结果和 API 地址匹配结果，present 表示查到沙箱，absent 仅指明确返回 NotFound，unknown 表示尚未查明。核对分类总数与地址文件数。有 absent 记录时，末尾才会列出日期最早和最晚的记录。一次比对不能确认记录长期无主，还要排除创建、删除中的变化并重复采样，unknown 不能算作无主。

**查询报表任务队列积压**：pending 是待处理任务数，workers 是正在消费的 worker 数。按时间重复读取，比较 worker 数与部署期望，以及积压的增减。一次积压较少，也可能只是新任务来得少。

</details>

<details>
<summary>复盘：从影响追到原因</summary>

**原因**：演练设定：12 月 9 日 node-b 磁盘维护时，containerd 的状态目录被重建，维护前的沙箱没有走正常的删除流程。host-local 留在 /var/lib/cni/networks/atlas-net 的 52 条地址记录因此没了主人，运行时明确查不到它们的容器 ID，API 里也没有 Pod 用这些地址。再加上 9 个现存沙箱的记录，61 个可分配地址全被记为占用，新沙箱拿不到地址。

**机制**：kubelet 通过 CRI 让 containerd 创建沙箱，containerd 按网络配置依次调用 CNI 插件。bridge 把地址分配委托给 host-local，host-local 在 dataDir 里为每个地址建一个文件，记下容器 ID 和接口名。沙箱删除时，运行时按相反顺序对各插件发起 DEL，host-local 据此释放记录。CNI 规范要求网络命名空间已经不在时 DEL 也尽量成功，并允许对同一容器 ID 和接口名重复执行。containerd 状态丢失后，不会为它不认识的沙箱发起 DEL，这些记录就成了孤儿。规范 1.1.0 另外定义了 GC：运行时提供仍然有效的附件清单，由插件清理其余资源。不过规范明确说 GC 不能替代 DEL，而且只有运行时和插件都实现并启用时才可用。

回头看证据。4 个新副本都没有 IP，卡在沙箱的网络配置阶段，容器还没开始创建。事件显示 bridge 已经被调用，失败在它委托的地址分配步骤，198.51.100.65 到 198.51.100.126 里没有空闲地址，这个 /26 扣掉网关后可分配 61 个。节点上的网络名是 atlas-net，host-local 没设 dataDir，记录目录就是默认的 /var/lib/cni/networks/atlas-net，范围和事件一致。目录里 63 个条目，其中 61 个是地址文件，另 2 个是辅助文件，地址池已全部被记为占用，最早的文件来自 12 月 2 日。沙箱列表里有 11 个 Ready 和 1 个已完成 Job 的 NotReady 沙箱，后者停止时已释放地址，但仍算现存。按这两个 Pod 的规格（本案给定），11 个 Ready 里 kube-proxy 和 node-exporter 用 hostNetwork，不占地址，所以占地址的现存沙箱是 9 个，最早的创建于 6 天前，也就是 12 月 9 日维护之后。逐条比对的结果是 9 条 present 且对应 API 中的 Pod 地址，52 条 absent 且没有 Pod 在用，没有 unknown，absent 记录的日期从 12 月 2 日到 12 月 9 日，都不晚于磁盘维护。9 加 52 正好是 61。队列这边只有 6 个 worker 在消费，积压 1,840 个任务。

修复后的复验分两层。状态层：卡住的那个 Pod 拿到地址并启动，node-b 上已没有未运行的 Pod，沙箱列表多了 4 个 Ready 的 report-worker。地址目录只剩 15 个条目，即 13 个地址文件加 2 个辅助文件，198.51.100.100 的记录已经释放，逐条比对只剩 13 条 present 记录。业务层：10 个 worker 全部在线，积压降到 37。

**预防**：涉及运行时状态目录的节点维护，先排空节点，让沙箱走完正常删除。维护后用运行时和 API 两个来源比对地址记录。运行时和插件都支持时启用 CNI GC。监控 FailedCreatePodSandBox 事件和地址池使用率，在用尽前告警。

**边界与反例**：运行时读取失败、超时或返回 NotFound 以外的错误时，不能判定记录无主。NotReady 沙箱和正在创建或删除中的沙箱都是运行时认得的对象，要算进现存集合。cordon 只阻止新调度，已绑定的 Pod 和 DaemonSet 仍会触发分配。错误是 failed to find plugin 时，是插件或配置缺失。现存的占地址沙箱真的接近上限时，是容量问题。其他 IPAM（例如用自身数据存储的 CNI）记录方式不同，本案按文件比对的方法不适用。较旧的 host-local 记录可能只有容器 ID 没有接口名，释放前要按插件文档确认参数。

</details>

<details>
<summary>看故障时的对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| kubelet | 事件停在哪个同步阶段 |
| containerd CRI | 先确认读取成功了没有 |
| bridge 插件 | 插件在哪一步失败 |
| host-local IPAM | 按身份比对两个来源 |
| 地址记录目录 | 文件内容对应哪个对象 |

| 区域 | 对象 |
| --- | --- |
| node-b 运行时 | kubelet、containerd CRI |
| CNI 插件 | bridge 插件、host-local IPAM |
| node-b 磁盘 | 地址记录目录 |

| 起点 | 终点 | 关系 | 说明 |
| --- | --- | --- | --- |
| kubelet | containerd CRI | 控制信息 | RunPodSandbox |
| containerd CRI | bridge 插件 | 控制信息 | CNI ADD；旧沙箱的 DEL 在状态重建后不再发生 |
| bridge 插件 | host-local IPAM | 控制信息 | 委托分配地址 |
| host-local IPAM | 地址记录目录 | 请求转发 | 按文件逐个预留地址 |
| 地址记录目录 | host-local IPAM | 返回 | 61 个地址文件均已存在 |
| bridge 插件 | containerd CRI | 返回 | no IP addresses available |

</details>

## 修复后验证

怎样确认刚才的处置真的恢复了服务？分别核对对象状态和请求结果。

<details>
<summary>看复验检查与命令</summary>

以下为案例回放的复验命令。关键证据：查看一个卡住副本的事件、在 node-b 上核对网络配置与地址记录、在 node-b 上逐条核对地址记录的归属。处置生效后重新检查：查看 node-b 上未运行的 Pod、在 node-b 上逐条核对地址记录的归属、查询报表任务队列积压。

### 查看 node-b 上未运行的 Pod

```bash
kubectl get pods -A -o wide --field-selector spec.nodeName=node-b,status.phase!=Running
```

<details>
<summary>看修复后输出与读法</summary>

```text
No resources found
```

这条命令只列 node-b 上 phase 不为 Running 的 Pod，先看 STATUS、IP 和 AGE。IP 列是 API 当前记录的地址，不能单凭它判断网络配置完成到了哪一步。空列表也不包含 Running Pod 的就绪情况。

</details>

### 在 node-b 上逐条核对地址记录的归属

```bash
# node-b 上执行，只读；中间结果写入本次新建的临时目录
W=$(mktemp -d /tmp/atlas-orphans.XXXXXX) || exit 1
kubectl get pods -A --field-selector spec.nodeName=node-b -o jsonpath='{range .items[*]}{.status.podIP}{"\n"}{end}' > "$W/api-ips.txt" || exit 1
cd /var/lib/cni/networks/atlas-net || exit 1
for f in 198.51.100.*; do
  id=$(sed -n 1p "$f" | tr -d '\r'); ifn=$(sed -n 2p "$f" | tr -d '\r')
  out=$(crictl inspectp "$id" 2>&1)
  if [ $? -eq 0 ]; then s=present
  elif printf '%s' "$out" | grep -q 'code = NotFound'; then s=absent
  else s=unknown; fi
  grep -Fqx -- "$f" "$W/api-ips.txt"
  case $? in 0) a=api-ip ;; 1) a=no-api-ip ;; *) a=unknown ;; esac
  echo "$f ${id:0:12} $ifn $(date -r "$f" +%F) $s $a"
done > "$W/ipam.txt"
awk '{print $5, $6}' "$W/ipam.txt" | sort | uniq -c
grep ' absent ' "$W/ipam.txt" | sort -k4 | sed -n '1p;$p'
```

<details>
<summary>看修复后输出与读法</summary>

```text
     13 present api-ip
```

汇总的两项分别是运行时查询结果和 API 地址匹配结果，present 表示查到沙箱，absent 仅指明确返回 NotFound，unknown 表示尚未查明。核对分类总数与地址文件数。有 absent 记录时，末尾才会列出日期最早和最晚的记录。一次比对不能确认记录长期无主，还要排除创建、删除中的变化并重复采样，unknown 不能算作无主。

</details>

### 查询报表任务队列积压

```bash
curl -s https://jobs.atlas.example/api/queues/report | jq '{pending, workers}'
```

<details>
<summary>看修复后输出与读法</summary>

```text
{
  "pending": 37,
  "workers": 10
}
```

pending 是待处理任务数，workers 是正在消费的 worker 数。按时间重复读取，比较 worker 数与部署期望，以及积压的增减。一次积压较少，也可能只是新任务来得少。

</details>

</details>

<details>
<summary>看其他检查的修复后输出</summary>

### 查看一个卡住副本的事件

```bash
kubectl describe pod report-worker-58c6d9f7b-8lq2v -n report | sed -n '/^Events:/,$p'
```

<details>
<summary>看修复后输出与读法</summary>

```text
Events:
  Type    Reason     Age   From               Message
  ----    ------     ----  ----               -------
  Normal  Scheduled  17m   default-scheduler  Successfully assigned report/report-worker-58c6d9f7b-8lq2v to node-b
  Normal  Pulled     3m    kubelet            Container image "registry.example/atlas/report-worker:4.2.0" already present on machine
  Normal  Created    3m    kubelet            Created container: worker
  Normal  Started    3m    kubelet            Started container: worker
```

从 Message 里分清失败动作、插件名和更内层的错误，再看 Age 与重复次数。若消息涉及地址分配，记下范围，另查网络配置和地址记录来区分实际占用与记录占用，事件本身不提供地址归属。

</details>

### 在 node-b 上核对网络配置与地址记录

```bash
# node-b 上执行，只读
jq -c '.name, (.plugins[] | {type, ipam})' /etc/cni/net.d/10-atlas-net.conflist
ls /var/lib/cni/networks/atlas-net | wc -l
ls -ltr --time-style=+%F /var/lib/cni/networks/atlas-net | sed -n '2,4p'
tr -d '\r' < /var/lib/cni/networks/atlas-net/198.51.100.100
```

<details>
<summary>看修复后输出与读法</summary>

```text
"atlas-net"
{"type":"bridge","ipam":{"type":"host-local","ranges":[[{"subnet":"198.51.100.64/26"}]]}}
{"type":"portmap","ipam":null}
15
-rw-r--r-- 1 root root 70 2026-12-09 198.51.100.80
-rw-r--r-- 1 root root 70 2026-12-09 198.51.100.97
-rw-r--r-- 1 root root 70 2026-12-09 198.51.100.103
bash: /var/lib/cni/networks/atlas-net/198.51.100.100: No such file or directory
```

先核对网络名、IPAM 类型、地址范围及 dataDir，未设置 dataDir 时再按默认目录对应记录。ls 的计数包含辅助文件，核算地址数前应另查完整目录，把 lock、last\_reserved\_ip.0 与地址文件分开。日期片段只展示部分记录，文件中的容器 ID 和接口名还要与运行时核对。格式随插件版本可能不同。

</details>

### 在 node-b 上确认运行时可用并列出全部沙箱

```bash
crictl info >/dev/null && echo 'runtime: ok' && crictl pods
```

<details>
<summary>看修复后输出与读法</summary>

```text
runtime: ok
POD ID          CREATED          STATE      NAME                              NAMESPACE     ATTEMPT   RUNTIME
d81e5c3a7f9b2   3 minutes ago    Ready      report-worker-58c6d9f7b-8lq2v     report        0         (default)
3fa7c9e1b5d06   3 minutes ago    Ready      report-worker-58c6d9f7b-c6m9x     report        0         (default)
96b2d4f8a1e37   3 minutes ago    Ready      report-worker-58c6d9f7b-g4t7k     report        0         (default)
e0c8a5f3d29b1   3 minutes ago    Ready      report-worker-58c6d9f7b-z5w1r     report        0         (default)
f4b29c71d8e05   2 hours ago      NotReady   report-archive-29170560-q8w2d     report        0         (default)
c2f81a9e04d7b   2 hours ago      Ready      inventory-5d9c7b6f4-wq7tn         shop          0         (default)
7ab3d95e1c6f0   9 hours ago      Ready      web-7c5d8f9b6-4kd8s               shop          0         (default)
e5d0c34a9b218   9 hours ago      Ready      web-7c5d8f9b6-x2m7p               shop          0         (default)
19f6b7c2d8e43   2 days ago       Ready      cart-6f8b9c7d5-h5rjw              shop          0         (default)
4d8e2a61f3b95   3 days ago       Ready      report-worker-58c6d9f7b-ntz4q     report        0         (default)
b7c19e3f5a2d6   5 days ago       Ready      coredns-7db6d8ff4d-v8l2k          kube-system   0         (default)
0f3a6d8c2b9e1   6 days ago       Ready      metrics-agent-4wq9h               monitoring    0         (default)
8e5b2f71c4a0d   6 days ago       Ready      log-agent-k7c2n                   logging       0         (default)
a3c97d1e6f28b   6 days ago       Ready      web-7c5d8f9b6-p9w4z               shop          0         (default)
6d2e4b8a1f97c   6 days ago       Ready      kube-proxy-r6tjx                  kube-system   0         (default)
51a8c3e9d7f2b   6 days ago       Ready      node-exporter-m8d5s               monitoring    0         (default)
```

runtime: ok 只表示前面的 crictl info 成功返回，随后列表还要确认是否读取成功。按 POD ID、STATE 和 CREATED 识别现存沙箱，NotReady 也要纳入归属核对。计算占地址的沙箱数还需另查 hostNetwork 等配置，不能直接把列表行数当成地址用量。

</details>

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

地址分配失败，和记录无主是同一个判断吗？

同一个 host-local 网络和版本，只看一条地址记录。API 读取成功且没有对应地址，两次采样之间没有在途变更。运行时明确不存在和超时分开处理，其余记录归属另查。

| 组别 | 地址池记录余量 | 该记录运行时读取 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | 尚有空闲地址 | 明确不存在 | 还能分配，有孤儿候选 | 有空闲地址，新的 ADD 照常进行。这条记录的 ID 运行时明确查不到，加上 API 结果，才构成孤儿候选。分配正常证明不了历史记录都对。 | 核对网络名、目录、记录里的 ID 和接口名，并确认两次运行时与 API 比对一致。 |
| B | 尚有空闲地址 | 读取超时 | 还能分配，记录归属不明 | 池里有余量，和这个 ID 读取失败可以同时成立。超时没有给出对象的最终状态，不能据此删记录，也不能算进孤儿。 | 保留超时结果，先核对运行时是否可用，拿到明确答复后再和 API 地址比对。 |
| C | 记录已占满 | 明确不存在 | 无地址可分，有孤儿候选 | 记录占满会挡住新的分配。明确无主的记录能解释一部分占用，但清理前仍要复核身份、在途操作和插件语义。 | 把可分配地址数和地址文件数对上，扣掉辅助文件，再逐条核实候选的归属。 |
| D | 记录已占满 | 读取超时 | 无地址可分，归属仍不明 | 地址池耗尽不等于泄漏已经确认。读取超时可能遮住现存沙箱，也可能遮住旧记录，没法据此挑出要释放的对象。 | 分别核对 ADD 错误、地址记录占用和运行时读取结果，未知项保持未决。 |

</details>

## 独立复现与预检

<details>
<summary>看隔离环境的前提与复现方法</summary>

需要一台 Linux 机器，/opt/cni/bin 下有 CNI 官方插件（含 host-local，支持 CNI 1.0.0）。用普通用户执行，不需要 root：只在 mktemp 新建的独占目录里写文件，不创建网络命名空间，也不碰 /var/lib/cni 或任何已有的 dataDir。所有命令在同一个终端里按顺序执行，D 变量才不会丢。

以下命令用于自有隔离环境中的独立复现。先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
CNI_COMMAND=VERSION /opt/cni/bin/host-local
D=$(mktemp -d /tmp/atlas-ipam.XXXXXX) && echo "$D" && printf '%s' '{"cniVersion":"1.0.0","name":"atlas-lab","ipam":{"type":"host-local","dataDir":"'"$D"'/data","ranges":[[{"subnet":"198.51.100.0/29"}]]}}' > "$D/conf.json" && cat "$D/conf.json"
for i in 1 2 3 4 5 6; do CNI_COMMAND=ADD CNI_CONTAINERID=lab$i CNI_NETNS=/dev/null CNI_IFNAME=eth0 CNI_PATH=/opt/cni/bin /opt/cni/bin/host-local < "$D/conf.json"; echo; done
ls "$D/data/atlas-lab"; cat "$D/data/atlas-lab/198.51.100.2"
CNI_COMMAND=DEL CNI_CONTAINERID=lab1 CNI_NETNS=/dev/null CNI_IFNAME=eth0 CNI_PATH=/opt/cni/bin /opt/cni/bin/host-local < "$D/conf.json"; ls "$D/data/atlas-lab"
```

预期与验证：第一条输出的 supportedVersions 包含 1.0.0。/29 扣掉网络地址、广播地址和网关后可分配 5 个地址，前 5 次 ADD 依次拿到 198.51.100.2 至 198.51.100.6，第 6 次报 no IP addresses available in range set。每个地址对应一个同名文件。以 host-local v1.5.1 为例，第一行是容器 ID，第二行是接口名，本实验中是 eth0。查看旧记录时要核对插件版本，不能假定格式都一样。对 lab1 执行 DEL 后，198.51.100.2 的文件消失，这个地址可以再次分配。

</details>

## 清理

<details>
<summary>看实验清理与回读</summary>

在同一终端执行，先核对 D 是本次 mktemp 的目录：case "$D" in /tmp/atlas-ipam.\*) ;; \*) echo '目录不是本次创建的，停止'; false ;; esac &amp;&amp; for i in 2 3 4 5; do CNI\_COMMAND=DEL CNI\_CONTAINERID=lab$i CNI\_NETNS=/dev/null CNI\_IFNAME=eth0 CNI\_PATH=/opt/cni/bin /opt/cni/bin/host-local &lt; "$D/conf.json"; done &amp;&amp; rm -f -- "$D/data/atlas-lab/lock" "$D/data/atlas-lab/last\_reserved\_ip.0" "$D/conf.json" &amp;&amp; rmdir -- "$D/data/atlas-lab" "$D/data" "$D"。先用 DEL 释放本次分配的地址，再删除 host-local 已知的两个辅助文件；rmdir 只删除空目录，出现意外文件时会失败，此时检查目录内容，不改用递归删除。

</details>


## 关联实测

<details>
<summary>看另做的实测与适用范围</summary>

本条采用阅读与自行验证，复现条件见上文。

</details>

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

教学推演：本案的节点、地址、容器 ID、事件与命令输出为教学推演，不是实测样本。本案做了以下假设：磁盘维护时 containerd 状态目录被重建，节点上的 host-local 在记录文件里写入容器 ID 与接口名两行，运行时与插件没有启用 CNI GC，node-b 上可以用 kubectl 读取本节点的 Pod 地址。现场遇到地址泄漏时，来源还可能是运行时异常退出、插件 DEL 失败等，要按实际日志判断。

DEL 与 GC 的语义以 CNI 规范 1.1.0 为准，host-local 的文件布局与默认 dataDir 以 CNI 插件文档为准。实验命令未经课程作者在主机或集群上执行，属于未实测步骤，预期结果按官方文档与机制推演，实际输出以读者环境为准。

本案事件输出分别表示两次查询的给定样本，查询对象都为 report-worker-58c6d9f7b-8lq2v。事件的历史覆盖需结合各次采集时刻、事件保留范围与采样完整性核对。

内容修订：1。

- [CNI Specification 1.1.0（DEL、GC 与附件参数）](<https://www.cni.dev/docs/spec/>)
- [CNI 插件文档：host-local IP address management plugin](<https://www.cni.dev/plugins/current/ipam/host-local/>)
- [CNI plugins v1.5.1 中 host-local 的分配与释放实现](<https://github.com/containernetworking/plugins/blob/v1.5.1/plugins/ipam/host-local/backend/disk/backend.go#L60-L77>)
- [CNI 插件文档：bridge plugin](<https://www.cni.dev/plugins/current/main/bridge/>)

</details>

## 关联课程与演练

<details>
<summary>继续读相关主题</summary>

- [ADD 失败后，地址还占着吗？](cni-ipam.md)
- [先有 sandbox，再启动业务容器](cri-sandbox.md)
- [沿一对 veth 查收发方向](veth-pair.md)
- [清晨一批节点接连失联，新补的节点却没事](missing-rule.md)

</details>

上一篇：[同一个镜像标签，为什么只有一半副本拉得下来？](pull-fail.md) · 下一篇：[卷已经绑好了，报表缓存还是排不上节点](pvc-pending.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
