# 为什么需要编排

第五部分 从一台机器到一个集群

一台机器上的容器网络已经打通了。可是一台机器会坏，也会不够用。把十份 notes 放到三台机器上，手工脚本会在哪里一步步崩掉？

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/why-orchestrate) · 约 26 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

到上一课为止，我们一直待在一台机器上。容器的进程、文件系统、资源限制和网络路由，全都在这台机器的内核里跑通了。

现在把视线抬高一点。记事本服务 notes 跑得不错，一台机器撑不住流量了，而且它一旦断电，整个服务就停了。你新申请了三台机器，取名 node-1、node-2 和 node-3，打算在它们上面跑十份 notes。

先认一下地址，这三台是 192.0.2.11 到 13。前四部分用的那台单机，当时也叫 node-1，地址是 192.0.2.14。它不加入这个集群，以后改叫 lab。

既然我们已经会用命令行启动容器，写个脚本循环登录三台机器，把十份容器依次拉起来不就行了？我们真的这样试一次，看看它会在哪里崩掉。

## 一份看似靠谱的部署脚本

先写一份脚本 `deploy.sh`。它拿着三台机器的名单，循环十次，轮流把 notes-1 到 notes-10 放上去（其中 `--cni` 让网络插件自动分配跨机可通的 IP），再查出每份容器的 IP，记进 `endpoints.txt` 给调用方用。

```bash
nodes=(node-1 node-2 node-3)
: > endpoints.txt
for i in $(seq 1 10); do
  node=${nodes[$(( (i - 1) % 3 ))]}
  ssh $node ctr -n notes run -d --cni --hostname notes-$i \
      docker.io/library/notes:${1:-v2} notes-$i
  ...
  echo "notes-$i $node $ip" | tee -a endpoints.txt
done
```

配套的检查脚本 `check.sh` 只有几行，按 `endpoints.txt` 逐个请求每份容器（若传参数 `ready` 就访问 `/ready`；curl 连不上或超时会打出状态码 `000`）：

```bash
#!/bin/bash
# check.sh：按 endpoints.txt 逐个访问，看谁有回应
ok=0; total=0
while read name node ip; do
  total=$((total + 1))
  r=$(curl -s -m 1 -o /dev/null -w '%{http_code}' http://$ip:8080/${1:-}) && [ "$r" = 200 ] && ok=$((ok + 1)) || echo "$name ($node $ip) 没有正常回应: ${r}"
done < endpoints.txt
echo "$ok / $total 正常"
```

这份脚本写得并不敷衍。它轮流均匀分配机器，遇到错误会停，还自动收集了每份容器的地址。跑一遍看看结果。

```console
[node-1]$ ./deploy.sh
notes-1 node-1 198.51.100.4
notes-2 node-2 198.51.100.67
notes-3 node-3 198.51.100.130
...
notes-10 node-1 198.51.100.7
部署完成
[node-1]$ ./check.sh
10 / 10 正常
```

三台机器分到了 4 份、3 份、3 份。用 `check.sh` 照着 `endpoints.txt` 挨个请求，十份全部返回 200。

第一次跑，一切顺利。所有麻烦，都出在第一次之后。

## 脚本会在四个地方崩掉

现实里的系统不会永远停在第一次部署那一刻。你很快会撞上四件最普通的事：重跑脚本、进程崩溃、升级版本、机器断电。

先试第一件：把刚才成功过的 `deploy.sh` 原样再跑一遍。

```console
[node-1]$ ./deploy.sh; echo "exit=$?"; echo "endpoints.txt 还剩 $(wc -l < endpoints.txt) 行"
ctr: snapshot "notes-1": already exists
exit=1
endpoints.txt 还剩 0 行
```

第一步就报错退出，因为 notes-1 已经存在了。更糟的是，脚本一开头清空了 `endpoints.txt`。十份服务其实还在跑，调用方手里的地址名单却空了。

再看第二件。把三台机器清场并重新跑完 `deploy.sh` 铺好十份副本后（重建时每份拿到了新 IP），假设某天夜里 node-2 上的 notes-2 进程意外退出。我们手动发一个 KILL 信号模拟崩溃，等一分钟再查。

```console
[node-1]$ date +%T; ssh node-2 ctr -n notes task kill -s KILL notes-2
18:19:52
[node-1]$ date +%T; ./check.sh
18:20:53
notes-2 (node-2 198.51.100.70) 没有正常回应: 000
9 / 10 正常
```

一分钟过去，十份变成九份，再过十小时还是九份。脚本跑完就退出了，没人盯着这十份还在不在，也没人把死地址从名单里摘掉。

接着看第三件：升级。再次清场重新铺好十份 v2 副本后，新版本 notes v3 做好了。我们写一个不到十行的 `upgrade.sh`，照着 `endpoints.txt` 逐份停删旧容器、拉起新版本：

```bash
#!/bin/bash
# upgrade.sh <版本>：逐份停掉旧的、启动新的
set -e
while read name node ip <&3; do
  ssh $node "ctr -n notes task kill $name; sleep 1; ctr -n notes task rm $name; ctr -n notes c rm $name" >/dev/null 2>&1
  ssh $node ctr -n notes run -d --cni --hostname $name docker.io/library/notes:$1 $name >/dev/null 2>&1
  pid=$(ssh $node ctr -n notes task ls | awk -v n=$name '$1 == n {print $2}')
  new=$(ssh $node nsenter -t $pid -n ip -4 -br addr show eth0 | awk '{split($3, a, "/"); print a[1]}')
  echo "$name $node $ip -> $new"
done 3< endpoints.txt
echo "升级完成"
```

```console
[node-1]$ date +%T; ./upgrade.sh v3; date +%T
18:21:11
notes-1 node-1 198.51.100.12 -> 198.51.100.16
notes-2 node-2 198.51.100.73 -> 198.51.100.76
...
notes-10 node-1 198.51.100.15 -> 198.51.100.19
升级完成
18:21:34
[node-1]$ ./check.sh ready
notes-1 (node-1 198.51.100.12) 没有正常回应: 000
...
notes-10 (node-1 198.51.100.15) 没有正常回应: 000
0 / 10 正常
```

屏幕明明白白写着「升级完成」，结果十份一个也连不上。直接原因是每份重建后都换了新 IP，从 198.51.100.12 变成了 198.51.100.16，脚本没更新名单，客户端全打在旧地址上。

背后还藏着第二个坑。我们特意在 v3 里埋了一个缺陷：它的 `/ready` 接口永远返回 503，表示还没准备好接流量。就算脚本顺手更新了名单，它也从头到尾没做健康检查，一口气把十份全换成了坏版本。

最后看第四件：清场后重新部署，刚跑到一半，node-3 突然断电。

```console
[node-1]$ date +%T; ./deploy.sh; echo "exit=$?"; date +%T
18:21:53
notes-1 node-1 198.51.100.20
notes-2 node-2 198.51.100.79
ssh: connect to host node-3 port 22: Connection timed out
exit=1
18:22:00
```

跑到第三份连不上 node-3，脚本中断，留下两份半成品。既不算部署成功，也不是空机器，直接重跑又会撞上第一个错误，只能人工登上去收拾。

把这四次失败合起来看，多台机器跑服务真正要解的是五个问题：放置（放哪台机器）、故障（挂了谁补）、扩缩（加减份数）、升级（换版本不断服务）和发现（地址变了怎么找）。

脚本的问题在于它只描述了「先做第一步，再做第二步」的动作序列。它只在「从零开始、中途不出错、跑完世界不再变」这一种起点下成立。你越往脚本里补条件分支，漏洞越多。

## 换一种写法：二十行控制循环

既然按步骤指挥行不通，那就换个思路。

我们不再告诉电脑怎么一步步操作，而是只在一个叫 `want` 的文件里写下一个数字，表示「我想要几份」。再写一个不退出的小脚本，每三秒醒来一次，去三台机器上数一遍现状。少了就往最空的机器补一份，多了就删一份，正好相等就不动。

下面这二十来行脚本 `reconcile.sh` 是全课最核心的一段，可以慢慢读。

```bash
nodes=(node-1 node-2 node-3)
list() {
  for n in ${nodes[@]}; do
    ssh $n "ctr -n notes task ls | awk '\$3 == \"RUNNING\" {print \$1, \"'$n'\"}'" 2>/dev/null
  done
}
while true; do
  want=$(cat want); have=$(list); count=$(echo -n "$have" | grep -c .)
  if [ $count -lt $want ]; then
    node=$(for n in ${nodes[@]}; do ssh $n true 2>/dev/null && \
      echo "$(echo "$have" | grep -c " $n$") $n"; done | sort -n | awk 'NR == 1 {print $2}')
    name=notes-$(date +%s)
    ssh $node ctr -n notes run -d --cni --hostname $name docker.io/library/notes:v2 $name >/dev/null 2>&1
    echo "$(date +%T) 想要 $want，现有 $count：在 $node 补一份 $name"
  elif [ $count -gt $want ]; then
    read name node <<< "$(echo "$have" | tail -1)"
    ssh $node "ctr -n notes task kill -s KILL $name; sleep .3; ctr -n notes task rm $name; ctr -n notes c rm $name" >/dev/null 2>&1
    echo "$(date +%T) 想要 $want，现有 $count：删掉 $node 上的 $name"
  else
    [ "$count/$want" = "$last" ] || echo "$(date +%T) 想要 $want，现有 $count：不用动"
    last=$count/$want; sleep 3; continue
  fi
  last=
done
```

注意 `while true` 里的结构。每次循环只做三件事：读目标、查现状、算差值并走一步。它从来不问「刚才发生了什么」，也不记自己以前干过什么。

把 `want` 写成 4，启动这个循环，接着依次杀掉一份、把 `want` 改成 6、再改成 2。下面是它打出来的真实日志。

```console
[node-1]$ cat loop.log
18:22:32 想要 4，现有 0：在 node-1 补一份 notes-1798194152
18:22:34 想要 4，现有 1：在 node-2 补一份 notes-1798194154
18:22:37 想要 4，现有 2：在 node-3 补一份 notes-1798194156
18:22:39 想要 4，现有 3：在 node-1 补一份 notes-1798194159
18:22:40 想要 4，现有 4：不用动
18:22:56 >>> 杀掉一份
18:23:00 想要 4，现有 3：在 node-2 补一份 notes-1798194180
18:23:01 想要 4，现有 4：不用动
18:23:12 >>> want 改成 6
18:23:14 想要 6，现有 4：在 node-2 补一份 notes-1798194194
18:23:16 想要 6，现有 5：在 node-3 补一份 notes-1798194196
18:23:17 想要 6，现有 6：不用动
18:23:32 >>> want 改成 2
18:23:37 想要 2，现有 6：删掉 node-3 上的 notes-1798194196
...
18:23:43 想要 2，现有 2：不用动
```

初次部署、故障自愈、扩容、缩容，原本是四套不同的运维剧本，在这里走了同一段代码。

而且它天然不怕重跑，也不怕中途停掉。node-3 断电时连不上它就自动跳过；循环本身重启后只看当前现状，接着对齐，不会因为历史残留报错。

这种「人写下期望状态，程序不停观察现状并向期望靠拢」的机制，叫做控制循环。家里空调的恒温器也是同一个道理：你设 26 度，它只管量室温，高了就制冷，到了就停，不管屋里为什么变热。

先猜一下：这二十行控制循环已经能自动启动、自愈和扩缩容了。如果要拿它管真正的线上服务，下面哪件事是它还做不到的？

1. 把十份容器均匀分到三台机器上
2. 发现某份进程退出后自动补一份新的
3. 在循环所在的那台机器断电后，依然保证有人继续盯着，并且替客户端屏蔽容器 IP 的变化

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

这二十行脚本确实能选最空的机器、也能在进程退出后补位。但它自己只是单机上的一个进程，自己挂了就没人管；同时它不检查服务是否就绪，也没提供稳定的服务入口，多人并发改文件还会打架。

</details>

这二十行脚本把核心思想跑通了，但离线上可用还差四块拼图：循环自己不能挂、不能只数进程活着不看健康探针、客户端不能硬记会变的 IP、多人同时修改不能打架。

<strong>Kubernetes 所做的事情，本质上就是把这套控制循环拆成专业组件、加上持久存储和健康检查，做成一个能长期运行的系统。</strong>

Kubernetes 官方文档也专门强调，自己不是按步骤跑流程的传统编排工具，而是一组彼此独立的控制循环，持续把现状推向你给定的期望状态。

打开 Kubernetes v1.34.10 里维护副本数的真实源码，你会发现核心逻辑和刚才那二十行脚本长得一模一样。

`pkg/controller/replicaset/replica_set.go:596-604`（Kubernetes v1.34.10）

```go
func (rsc *ReplicaSetController) manageReplicas(ctx context.Context, activePods []*v1.Pod, rs *apps.ReplicaSet) error {
	diff := len(activePods) - int(*(rs.Spec.Replicas))
	rsKey, err := controller.KeyFunc(rs)
	if err != nil {
		utilruntime.HandleError(fmt.Errorf("couldn't get key for %v %#v: %v", rsc.Kind, rs, err))
		return nil
	}
	logger := klog.FromContext(ctx)
	if diff < 0 {
```

只看第二行和最后一行。`len(activePods)` 是当前活着的副本数，`*(rs.Spec.Replicas)` 是你写下的期望数，相减得到 `diff`。小于 0 说明少了，去创建；后面的 `else if diff > 0` 说明多了，挑多余的删掉。控制副本数这件事，核心就是这一个减法。

## 同样的事，用一份声明交给 Kubernetes

现在把三台机器合起来交给 Kubernetes 统一管理。合在一起的一组机器叫集群，里面的每一台机器叫节点。这里有 node-1、node-2 和 node-3 三个节点。

你不用再逐台登录敲命令，而是通过一个叫 kubectl 的命令行工具，把期望写成 YAML 文件统一交上去。YAML 是一种靠缩进表达层级的纯文本格式，用来描述对象结构，比 JSON 更适合人眼读写。

下面这份 `notes.yaml` 是你第一次见到的 Kubernetes 声明文件，我们分两段逐行看懂。第一段声明了十份 notes。

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: notes
  namespace: demo
spec:
  replicas: 10
  selector:
    matchLabels: {app: notes}
  template:
    metadata:
      labels: {app: notes}
    spec:
      containers:
      - name: notes
        image: docker.io/library/notes:v2
        ports:
        - containerPort: 8080
        readinessProbe:
          httpGet: {path: /ready, port: 8080}
          periodSeconds: 2
```

从上往下看，这份清单只说了四件事：

- `apiVersion` 和 `kind` 说明我要声明的对象类型是 Deployment，负责管理多份副本和滚动升级。
- `metadata` 里给它起名 notes，放进 `namespace: demo`。这里的 Namespace 是集群里按项目分组用的逻辑抽屉，和前面学过的 Linux 内核 Namespace 同名但不是一回事。
- `spec.replicas: 10` 就是前面那个 `want` 文件里的数字。`selector` 写着 `app: notes`，表示贴着这张标签的副本归它认领。
- `template` 是造副本的图纸：跑 notes:v2 镜像，监听 8080 端口。末尾的 `readinessProbe` 是就绪检查，每两秒访问一次 `/ready`，返回 200 才放流量进来。

文件下半段紧接着写了第二个对象 Service，用来解决地址变化的问题。

```yaml
apiVersion: v1
kind: Service
metadata:
  name: notes
  namespace: demo
spec:
  selector: {app: notes}
  ports:
  - port: 80
    targetPort: 8080
```

它同样按 `app: notes` 找到所有就绪副本，对外给出固定名字 notes，把 80 端口的流量转到副本的 8080 端口。之后副本怎么换 IP，客户端都只认 `http://notes/`。

现在把这份文件交上去，立刻重复交第二次。

```console
[node-1]$ kubectl apply -f notes.yaml; kubectl rollout status deploy/notes --timeout=60s | tail -1; kubectl apply -f notes.yaml
deployment.apps/notes created
service/notes created
deployment "notes" successfully rolled out
deployment.apps/notes unchanged
service/notes unchanged
```

第一次交上去，十份副本三秒就绪。第二次重复提交，系统核对发现现状已符合文件，安静回答 `unchanged`，不会报错也不会丢地址。

看看十份副本落在哪了。默认配置下 node-1 作为控制面节点不跑业务，为了凑出三台可用机器，实验前放开了它的限制。

```console
$ kubectl get pods -o wide
NAME                     READY   STATUS    RESTARTS   AGE   IP               NODE
notes-66fbc56577-9z24p   1/1     Running   0          4s    198.51.100.24    node-1
notes-66fbc56577-bct4p   1/1     Running   0          4s    198.51.100.83    node-2
notes-66fbc56577-flj6d   1/1     Running   0          4s    198.51.100.144   node-3
...
```

输出里把每一份叫做 Pod，它是集群部署和调度的最小单位，下一课我们会专门拆开看。十份被自动分到三台机器上，node-1 三份、node-2 四份、node-3 三份，每份有自己独立的 IP。

现在把刚才让脚本崩掉的另外三场事故重演一遍。

第一场，到 node-2 上强杀一个 notes 进程。

```console
[node-2]$ kill -9 11917
$ kubectl get pod notes-66fbc56577-w8b8q
NAME                     READY   STATUS    RESTARTS     AGE
notes-66fbc56577-w8b8q   1/1     Running   1 (7s ago)   11s
```

18:24:05 被杀，18:24:06 就被节点本地管家重新拉起，退出码 137，正好是 128 加 9。Pod 名字没变，也没惊动全局重新调度，只是 `RESTARTS` 变成了 1。

第二场，升级到刚才那个 `/ready` 永远返回 503 的坏版本 notes v3。

```console
[node-1]$ kubectl set image deploy/notes notes=docker.io/library/notes:v3; kubectl rollout status deploy/notes --timeout=30s
...
Waiting for deployment "notes" rollout to finish: 5 out of 10 new replicas have been updated...
error: timed out waiting for the condition
$ kubectl get deploy notes
NAME    READY   UP-TO-DATE   AVAILABLE   AGE
notes   8/10    5            8           43s
```

升级停在了半路。它起了 5 份新副本，发现新副本始终通不过 `/ready` 检查，一直是 0/1，便停住手，把 8 份健康的旧副本稳稳留在原地。

在这段卡住的时间里，我们请求 `http://notes/` 共 50 次，50 次全返回 200。没通过就绪检查的副本根本不接流量。敲一条 `kubectl rollout undo deploy/notes`，立刻退回全部健康的 v2。

第三场，直接给 node-3 断电，它上面正跑着三份副本。

```console
18:24:55 关掉 node-3 的电源
[node-1]$ cat watch.log
18:24:52 node-3=Ready  可用 10/10  node-1:3 node-2:4 node-3:3
18:25:43 node-3=NotReady  可用 7/10  node-1:3 node-2:4 node-3:3
18:30:44 node-3=NotReady  可用 10/10  node-1:5 node-2:5 node-3(删除中):3
```

这里有两件容易被误解的事实必须说清。

第一，它不是机器一坏就瞬间恢复。从断电到判成 NotReady 花了 48 秒，这是节点失联的默认 50 秒宽限；从 NotReady 到在别处补出三份，又等了 300 秒默认容忍，前后将近六分钟。等这么久是为了防止机房网络抖一下就大规模搬家。

第二，原来的三个 Pod 并没有被「搬」去 node-1 和 node-2。它们在 node-3 上被标成 Terminating，另两台机器上造出了名字和 IP 全新的三个 Pod。等 18:31:58 把 node-3 重新开机，旧记录随后清理，十份副本依然待在 node-1 和 node-2 上，不会自动搬回来。

下面这张互动图把「命令式脚本」和「Kubernetes 控制循环」面对同样四件事的表现放在一起，你可以切换模式逐个触发看变化。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/why-orchestrate)

## 打开盖子：这些活到底是谁在干

刚才的一切没有魔法。登录到 node-1 和 node-2 上敲一遍 `ps`，就能看见全部幕后角色，它们全是普通的 Linux 进程。

```console
[node-1]$ ps -eo pid,comm,args --sort=pid | grep -E "etcd |kube-apiserver |kube-controller|kube-scheduler |kube-proxy |/usr/bin/kubelet|/usr/bin/containerd$"
    949 containerd      /usr/bin/containerd
   2302 etcd            etcd --advertise-client-urls=https://192.0.2.11:2379 ...
   2408 kubelet         /usr/bin/kubelet --bootstrap-kubeconfig=/etc/kubernetes/...
   2510 kube-proxy      /usr/local/bin/kube-proxy --config=/var/lib/kube-proxy/...
   4778 kube-controller kube-controller-manager --allocate-node-cidrs=true ...
   4784 kube-scheduler  kube-scheduler --authentication-kubeconfig=/etc/kubernetes/...
   5198 kube-apiserver  kube-apiserver --audit-policy-file=/etc/kubernetes/...
[node-2]$ ps -eo pid,comm,args --sort=pid | grep -E "etcd |kube-apiserver |kube-controller|kube-scheduler |kube-proxy |/usr/bin/kubelet|/usr/bin/containerd$"
    934 containerd      /usr/bin/containerd
   1931 kubelet         /usr/bin/kubelet --bootstrap-kubeconfig=/etc/kubernetes/...
   2049 kube-proxy      /usr/local/bin/kube-proxy --config=/var/lib/kube-proxy/...
```

两台机器一对比，集群骨架一眼看清。每台节点上都有相同的三个进程：containerd 启停容器，kubelet 管分给本节点的 Pod，kube-proxy 维护服务转发规则。

node-1 上多出来的四个进程合起来叫控制面，负责全局记账和决策。拿它们对照刚才那二十行 `reconcile.sh`，每个组件一句话就能记住。

| 组件 | 位置 | 一句话职责 | 对应二十行脚本里的哪一段 |
| --- | --- | --- | --- |
| kube-apiserver | 控制面 | 集群唯一读写入口，所有改动都先找它 | `want` 文件的读写口 |
| etcd | 控制面 | 保存全部期望与现状的分布式数据库 | `want` 文件本身，带多副本容错 |
| kube-scheduler | 控制面 | 给还没落脚的 Pod 挑一台合适的节点 | 挑最空机器的那一行 |
| kube-controller-manager | 控制面 | 跑着几十个「比对并补齐」的控制循环 | `while true` 主循环 |
| kubelet | 每个节点 | 领回分给本节点的 Pod，管容器启停与探针 | `ssh $node ctr run` |
| kube-proxy | 每个节点 | 把 Service 的固定地址和端口转成内核转发规则 | 脚本里缺了这块，只能手写名单 |
| containerd | 每个节点 | 按指令真正创建和运行容器的底层运行时 | 脚本里调用的 `ctr` |

## 这套思路从哪来

Kubernetes 不是凭空想出来的。在它之前，Google 内部已经用一套叫 Borg 的系统，在数万台机器规模的集群里跑了十几年，Kubernetes 的核心设计者正是当年做过 Borg 的同一批人。

不过别把 Kubernetes 说成「Borg 的开源版」，它们代码完全不同，而是吸取十几年教训后的重新设计。其中四样核心概念直接承自 Borg 经验：把紧密协作的进程打包的 Pod、标签、解耦地址变化的 Service，以及一条最关键的改进：给每个 Pod 分配独立 IP。

早年 Borg 里同一台机器的任务共用宿主机 IP，端口像内存一样稀缺，应用必须改造代码去适应系统塞给它的端口。Kubernetes 让每个 Pod 拥有独立网络空间和 IP，今天这十份 notes 才能全都直接监听 8080 端口，互不打架。

## 总结

脚本只会照着步骤走一遍，重跑、进程崩溃、换版本、断电，四件最普通的事就能让它停在半路。它描述的是动作，不是结果。

控制循环换了一种写法：只写下想要几份，程序反复去数现状，差多少补多少。Kubernetes 就是把这个循环拆给几个普通的 Linux 进程，再补上存储、健康检查和稳定的访问地址。它也有代价，节点断电后要等将近六分钟才会在别处补齐，因为它得先确认那台机器是真的坏了，不是网络抖了一下。

现在你已经见过集群如何替你操心放置、自愈、扩缩、升级和服务发现。不过刚才看列表时，你大概注意到了一个反复出现的新词：我们交上去的是容器镜像，集群查出来的却是 Pod。

既然一台机器上跑的是容器，集群管理的最小单位为什么偏偏不是容器，而是多包了一层的 Pod？下一课我们就登录到 node-2 上，把它一层层剥开。

## 换个地方想一想

在三台节点的集群里，node-2 上的一个 notes 业务进程被 `kill -9` 杀掉了。下面哪种描述符合真实发生的过程？

1. 调度器立刻介入，在 node-1 上新建一个 Pod 顶替它
2. node-2 上的 kubelet 发现容器退出后在原地重启，Pod 名字不变，`RESTARTS` 加 1
3. 控制面等 5 分多钟确认失联后，才把旧 Pod 删除并在别处重建

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

进程崩溃与节点断电走的是两条路。单个容器退出时，本机 kubelet 会立刻在原地拉起新容器，不经过调度器，Pod 名字不变；只有整台节点失联时，控制面才会等宽限与容忍时间，随后删除旧 Pod 并在其他节点新建。

</details>

## 来源

Kubernetes v1.34.10，containerd 2.4.3，Linux 5.14.0-570.17.1.el9\_6

- [Kubernetes Overview: What Kubernetes is not](<https://v1-34.docs.kubernetes.io/docs/concepts/overview/#what-kubernetes-is-not>)：官方界定 Kubernetes 是持续对齐期望状态的控制进程集合
- [Kubernetes Components](<https://v1-34.docs.kubernetes.io/docs/concepts/overview/components/>)：控制面与节点各组件的官方职责定义
- [Controllers](<https://v1-34.docs.kubernetes.io/docs/concepts/architecture/controller/>)：控制循环与恒温器类比的官方说明
- [Borg: The Predecessor to Kubernetes](<https://kubernetes.io/blog/2015/04/borg-predecessor-to-kubernetes/>)：Kubernetes 与 Borg 渊源及每 Pod 独立 IP 的设计演进
- [Kubernetes v1.34.10 replica\_set.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/controller/replicaset/replica_set.go#L596-L604>)：ReplicaSet 控制器计算期望与现状差值的核心代码

上一篇：[路由与 NAT：让容器走出这台机器](route-nat.md) · 下一篇：[为什么是 Pod](cri-sandbox.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
