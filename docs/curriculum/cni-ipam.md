# CNI：Pod 的网络是谁接的

<a id="cni-创建失败ip-地址会归还吗"></a>
<a id="步骤-1读取调用材料"></a>
<a id="步骤-2展开网络配置"></a>
<a id="步骤-3读-add-结果"></a>
<a id="步骤-4检查附件"></a>
<a id="步骤-5清理同一附件"></a>
<a id="插件链是有顺序的协议"></a>
<a id="部分失败需要分别核对"></a>

第六部分 让应用互相找得到

上一部分的时间线里，容器还没启动，节点上先跑起了五个陌生程序。Pod 的网卡和地址究竟是谁配的，为什么节点上明明没有几个 Pod，地址却可能用光？

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/cni-ipam) · 约 26 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一部分最后一课，我们跟着一次 `kubectl apply` 走完了整整一秒。在 node-2 拉起 `/pause` 之前，时间线上连续闪过了五个 `/opt/cni/bin/` 下的程序：flannel、loopback、bridge、host-local 和 portmap。等它们跑完退出，Pod 就已经有了网卡和 IP。

你也许会猜，它们是常驻在节点上的网络服务。其实不是。它们全是用完就退出的普通可执行程序。

这一部分全在和地址打交道，先认清三段。机器这一段前面说过，node-1 到 node-3 是 192.0.2.11 到 13，不在集群里的 lab 是 192.0.2.14。

集群里的 Pod 统一从 198.51.100.0/24 里分，每个节点分 64 个地址。Service 用的虚拟地址则在 203.0.113.0/24 里。

## 五个环境变量加一份 JSON

在第四部分里，我们曾手工给容器拉过 veth 虚拟网线、插上网桥、配过 IP 和默认路由。换到集群里，每台机器每分钟都在新建和销毁 Pod，这些动作不能靠手工，也不能写死在 containerd 里，因为不同机房和云厂商的网络方案各不相同。

于是社区定了一套接口约定，叫做 CNI，全称 Container Network Interface。它不是某个具体软件，而是容器运行时与网络插件之间说话的规矩。

规矩只有两条：运行时用五个环境变量告诉插件「给谁接」，再把一份 JSON 从标准输入喂给插件，告诉它「怎么接」。

为了看清这两条规矩，我们先离开 Kubernetes，在独立的 lab 机器上亲手扮演一次容器运行时。我们先写好一份配置 `bridge.json`，再写一个四行脚本 `cni.sh`。

地址池故意只给 198.51.100.240/29。去掉网络地址、广播地址和网关，只剩 5 个可用地址，方便一会儿把地址池用光。

```console
[lab]$ cat bridge.json cni.sh
{
  "cniVersion": "1.0.0",
  "name": "lab",
  "type": "bridge",
  "bridge": "cni-lab",
  "isGateway": true,
  "ipam": {
    "type": "host-local",
    "ranges": [[{"subnet": "198.51.100.240/29"}]],
    "routes": [{"dst": "0.0.0.0/0"}]
  }
}
#!/bin/bash
# cni.sh <ADD|DEL|CHECK> <容器编号> <网络空间>：扮演容器运行时，把五个环境变量和一份 JSON 交给 bridge 插件
export CNI_COMMAND=$1 CNI_CONTAINERID=$2 CNI_NETNS=/run/netns/$3 CNI_IFNAME=eth0 CNI_PATH=/opt/cni/bin
/opt/cni/bin/bridge < ${CONF:-bridge.json}; rc=$?; echo; exit $rc
```

五个环境变量各管一件事：`CNI_COMMAND` 写要做什么，取值为新增 ADD、撤销 DEL 或核对 CHECK；`CNI_CONTAINERID` 写容器编号；`CNI_NETNS` 写目标网络空间路径。

剩下两个变量是 `CNI_IFNAME` 和 `CNI_PATH`，分别指定容器里网卡的名字、去哪里找其他插件。脚本末尾保存退出码 `rc` 并原样返回。

现在用 `ip netns add pod-a` 造一个空的网络空间，调一次 `cni.sh ADD`，再核对空间内外多出了什么。命令里 `ip -br` 表示精简输出，`leases.sh lab` 会读取 `/var/lib/cni/networks/lab/` 下记录的地址登记文件。

```console
[lab]$ ip netns add pod-a; ip netns exec pod-a ip -br addr; ip -br link
lo               DOWN           
lo               UNKNOWN        00:00:00:00:00:00 <LOOPBACK,UP,LOWER_UP> 
eth0             UP             02:00:00:00:02:14 <BROADCAST,MULTICAST,UP,LOWER_UP> 
[lab]$ ./cni.sh ADD aaaa pod-a
{
    "cniVersion": "1.0.0",
    "interfaces": [
        {
            "mac": "26:34:ec:d1:48:da",
            "name": "cni-lab"
        },
        {
            "mac": "16:c8:32:fc:7e:61",
            "name": "veth9f96bdc3"
        },
        {
            "mac": "ca:d7:e0:86:99:c9",
            "name": "eth0",
            "sandbox": "/run/netns/pod-a"
        }
    ],
    "ips": [
        {
            "address": "198.51.100.242/29",
            "gateway": "198.51.100.241",
            "interface": 2
        }
    ],
    "routes": [
        {
            "dst": "0.0.0.0/0"
        }
    ]
}
```

插件的标准输出也是一份 JSON，用来向运行时汇报结果。它列出了刚建的三块网卡：网桥 `cni-lab`、宿主端 `veth9f96bdc3` 和容器端 `eth0`。

接着它汇报给下标为 2 的那块网卡，也就是 `eth0`，分了地址 198.51.100.242/29、网关 198.51.100.241，并配了默认路由。

再进空间和宿主机核对真实状态。

```console
[lab]$ ip netns exec pod-a ip -br addr; ip netns exec pod-a ip route; echo ---; ip -br addr; bridge link; echo ---; ./leases.sh lab
lo               DOWN           
eth0@if12        UP             198.51.100.242/29 
default via 198.51.100.241 dev eth0 
198.51.100.240/29 dev eth0 proto kernel scope link src 198.51.100.242 
---
lo               UNKNOWN        127.0.0.1/8 
eth0             UP             192.0.2.14/24 
cni-lab          UP             198.51.100.241/29 
veth9f96bdc3@if2 UP             
12: veth9f96bdc3@eth0: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 master cni-lab state forwarding priority 32 cost 2 
---
198.51.100.242  aaaa  eth0
```

调用前，pod-a 里只有一块停用的 lo。调用后多出的 veth、网桥插口、地址和默认路由，全都是第四部分亲手敲过的东西。

唯一的新东西是最后一行：磁盘上多出了一条地址登记，写着 198.51.100.242 归容器 aaaa 的 eth0 使用。

<strong>给 Pod 接网线的不是常驻服务，而是一个按约定被调用、干完活就退出的可执行文件。</strong>

## 谁负责分地址，CHECK 又在查什么

我们接着建第二个网络空间 pod-b，再调一次 ADD，它拿到 198.51.100.243，和 pod-a 可以直接 ping 通。这时候一个问题冒出来了：`/opt/cni/bin/bridge` 怎么知道 242 已经被占了、该发 243？

给第三个空间 pod-c 执行 ADD 时，用 `strace -f -e trace=execve` 盯住进程创建，看看背后一共跑起了几个程序。

随后我们再测一下 CNI 的另外两个动作：先 DEL 再 ADD，把 ADD 的输出塞进 `prevResult` 字段喂给 CHECK，并故意删掉默认路由再 CHECK 一次。

```console
[lab]$ ip netns add pod-c; strace -f -tt -s 200 -e trace=execve -e signal=none -o t.txt ./cni.sh ADD cccc pod-c > /dev/null; grep execve t.txt | grep -v ENOENT | cut -c1-140
4061  21:27:11.268491 execve("./cni.sh", ["./cni.sh", "ADD", "cccc", "pod-c"], 0x7fffda7a47b8 /* 36 vars */) = 0
4062  21:27:11.277171 execve("/opt/cni/bin/bridge", ["/opt/cni/bin/bridge"], 0x55c2f0441dc0 /* 41 vars */) = 0
4072  21:27:11.299965 execve("/opt/cni/bin/host-local", ["/opt/cni/bin/host-local"], 0xc00017c000 /* 41 vars */) = 0
[lab]$ ./cni.sh DEL cccc pod-c; ./cni.sh ADD cccc pod-c > result.json; jq --slurpfile r result.json ". + {prevResult: \$r[0]}" bridge.json > check.json; CONF=check.json ./cni.sh CHECK cccc pod-c; echo "一切正常时 exit=$?"; ip netns exec pod-c ip route del default; CONF=check.json ./cni.sh CHECK cccc pod-c; echo "少了默认路由 exit=$?"

一切正常时 exit=0
{
    "code": 999,
    "msg": "Expected Route {Dst:{IP:0.0.0.0 Mask:00000000} GW:\u003cnil\u003e MTU:0 AdvMSS:0 Priority:0 Table:\u003cnil\u003e Scope:\u003cnil\u003e} not found in routing table"
}
少了默认路由 exit=1
```

`strace` 显示 `bridge` 并没有自己管地址，而是照着配置里的 `"ipam": {"type": "host-local"}`，沿着 `CNI_PATH` 又拉起了另一个程序 `/opt/cni/bin/host-local`。

专门管地址分配和回收的这类插件叫做 IPAM。想换一种地址分配方式，只要改 JSON 里的 `ipam.type` 就行，不用动 `bridge`。

下面的 CHECK 演示了第三种动作：它把当年 ADD 的结果放进 `prevResult` 交给插件，让插件核对现场。一切正常时返回 0；删掉默认路由后返回 1，并指出缺了哪条路由。CHECK 只查不修。

至于 `host-local` 怎么保证两个并发启动的容器不会抢到同一个地址，打开它的源码一看就明白。

`plugins/ipam/host-local/backend/disk/backend.go:60-74`（containernetworking/plugins v1.7.1）

```go
func (s *Store) Reserve(id string, ifname string, ip net.IP, rangeID string) (bool, error) {
	fname := GetEscapedPath(s.dataDir, ip.String())

	f, err := os.OpenFile(fname, os.O_RDWR|os.O_EXCL|os.O_CREATE, 0o600)
	if os.IsExist(err) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if _, err := f.WriteString(strings.TrimSpace(id) + LineBreak + ifname); err != nil {
		f.Close()
		os.Remove(f.Name())
		return false, err
	}
```

这里连数据库都没用。它以 IP 地址做文件名，带着 `O_EXCL | O_CREATE` 标志向内核建文件。

内核保证文件不存在才能创建成功。两个进程同时抢一个地址，只有一个能拿到文件，另一个收到已存在错误，外层循环就换下一个地址继续试。成功之后，把容器编号和网卡名写进文件里。

另外，刚才 pod-c 删完再建，拿到的不是 244 而是 245。因为 `host-local` 会记住上次发到哪，尽量往后轮着用，不马上复用刚还回来的地址。

## 不调 DEL，地址就会一个个漏掉

既然地址占用靠磁盘上的一个文件记录，那如果有人直接删掉了容器和网络空间，却忘了调用 DEL，会发生什么？

我们拿 5 个地址的小池子试一次：连续新建 pod-d、pod-e、pod-f，每次 ADD 完直接 `ip netns del` 删掉空间，不调 DEL。此时网桥上只有最初的三个空间，但再给 pod-g 申请地址看看。

```console
[lab]$ for n in d e f; do ip netns add pod-$n; echo "ADD $n: $(./cni.sh ADD $n$n$n$n pod-$n | jq -c "if .ips then .ips[0].address else .msg end")"; ip netns del pod-$n; done
ADD d: "198.51.100.246/29"
ADD e: "198.51.100.244/29"
ADD f: "failed to allocate for range 0: no IP addresses available in range set: 198.51.100.241-198.51.100.246"
[lab]$ ip netns ls; ls /sys/class/net/cni-lab/brif | wc -l; ./leases.sh lab
pod-c (id: 2)
pod-b (id: 1)
pod-a (id: 0)
3
198.51.100.242  aaaa  eth0
198.51.100.243  bbbb  eth0
198.51.100.244  eeee  eth0
198.51.100.245  cccc  eth0
198.51.100.246  dddd  eth0
[lab]$ ip netns add pod-g; ./cni.sh ADD gggg pod-g; echo "exit=$?"
{
    "code": 999,
    "msg": "failed to allocate for range 0: no IP addresses available in range set: 198.51.100.241-198.51.100.246"
}
exit=1
```

明明只有 3 个网络空间、3 个网桥插口，登记目录里却躺着 5 个文件，dddd 和 eeee 的空间早已不在了。结果 pod-f 和 pod-g 全都拿到 `no IP addresses available`。

现在我们给已经删掉的 d 和 e 补上 DEL，并且故意对 d 连续 DEL 两次，然后再给 pod-g 重试 ADD。

先猜一下：给 d 和 e 补上 DEL 释放出两个地址后，立刻对刚才失败过的 pod-g 再次执行 ADD，这次能直接成功吗？

1. 能直接成功，因为地址池里已经空出了两个地址
2. 还会失败，因为上次失败的 ADD 已经在 pod-g 里留下了半成品网卡 eth0
3. 会报网络空间 pod-g 不存在

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

上次执行 bridge ADD 时，先在 pod-g 里建了 veth 网卡 eth0，直到调用 host-local 才因为没地址失败，所以半成品 eth0 留在了空间里。必须先对失败的容器执行一次 DEL 清理现场，再 ADD 才能成功。

</details>

看看实际输出。

```console
[lab]$ for n in d e; do ./cni.sh DEL $n$n$n$n pod-$n; echo "DEL $n exit=$?"; done; ./cni.sh DEL dddd pod-d; echo "再删一次 exit=$?"; ./leases.sh lab

DEL d exit=0

DEL e exit=0

再删一次 exit=0
198.51.100.242  aaaa  eth0
198.51.100.243  bbbb  eth0
198.51.100.245  cccc  eth0
[lab]$ ./cni.sh ADD gggg pod-g | jq -c "if .ips then .ips else .msg end"; ip netns exec pod-g ip -br addr; ./cni.sh DEL gggg pod-g; ./cni.sh ADD gggg pod-g | jq -c .ips; ./leases.sh lab
"container veth name (\"eth0\") peer provided (\"vetha52e1a33\") already exists"
lo               DOWN           
eth0@if19        DOWN           

[{"address":"198.51.100.246/29","gateway":"198.51.100.241","interface":2}]
198.51.100.242  aaaa  eth0
198.51.100.243  bbbb  eth0
198.51.100.245  cccc  eth0
198.51.100.246  gggg  eth0
```

这里有两条规范里的硬要求。第一，对已经删过的 dddd 再 DEL 一次依然返回 0，因为运行时随时可能重试，DEL 必须可重复执行。

第二，pod-g 第一次重试报了 `already exists`，正是因为上次半途而废留下的 `eth0`。先 DEL 清理一次再 ADD，立刻拿到 246。<strong>ADD 失败后也必须补做 DEL，这是容器运行时的责任。</strong>

## 回到集群：Pod CIDR 与插件链泄漏

回到三节点的 Kubernetes 集群，看看真实集群是不是在做同一件事。先看每台节点分到的地址段 `podCIDR`（CIDR 就是「IP/前缀长度」这种写法，表示一整段地址，比如 `/24` 是 256 个、`/26` 是 64 个），再在 node-2 上起一个 Pod notes，对照它的 sandbox 编号、磁盘登记和现场生成的配置。

```console
[node-2]$ cat /run/flannel/subnet.env; ls /var/lib/cni/networks/cbr0
FLANNEL_NETWORK=198.51.100.0/24
FLANNEL_SUBNET=198.51.100.65/26
FLANNEL_MTU=1450
FLANNEL_IPMASQ=true
last_reserved_ip.0
lock
[node-1]$ kubectl get nodes -o custom-columns=NAME:.metadata.name,PODCIDR:.spec.podCIDR
NAME     PODCIDR
node-1   198.51.100.0/26
node-2   198.51.100.64/26
node-3   198.51.100.128/26
[node-1]$ kubectl apply -f pod.yaml; kubectl wait --for=condition=Ready pod/notes --timeout=30s; kubectl get pod notes -o wide
pod/notes created
pod/notes condition met
NAME    READY   STATUS    RESTARTS   AGE   IP              NODE     NOMINATED NODE   READINESS GATES
notes   1/1     Running   0          2s    198.51.100.81   node-2   <none>           <none>
[node-2]$ P=$(crictl pods -q --name "^notes$" --state ready); echo "sandbox $P"; ./leases.sh cbr0
sandbox 38b1fa13e0158f0347a6023346d55fd8c56698d130e2ace6d4c6a9f96b9d5ec2
198.51.100.81  38b1fa13e0158f0347a6023346d55fd8c56698d130e2ace6d4c6a9f96b9d5ec2  eth0
```

控制面把整个 198.51.100.0/24 切成了互不重叠的 `/26` 小段，每段 64 个地址，记在每个 Node 对象的 `spec.podCIDR` 里。因为各段互不重叠，每台机器只管在自己这一段里用 `host-local` 发地址，不需要跨机器协调。

node-2 上的 flannel 常驻进程把这一段写进 `/run/flannel/subnet.env`。当 containerd 调用 CNI 时，flannel 插件读这个文件，现场拼出一份给 `bridge` 的 JSON，里面指定的正是 `"subnet": "198.51.100.64/26"` 和 `"type": "host-local"`。

你看登记文件里写着的那串编号 `38b1fa13...`，正是 `crictl pods` 查到的 sandbox 编号。

至于 containerd 到底在什么时候调用 CNI，看它的 `sandbox_run.go` 就清楚了：收到建沙箱请求后，先创建网络空间，然后立刻调 `setupPodNetwork` 跑 CNI，全都成功之后才调 `CreateSandbox` 拉起 `/pause`。

这正好对应上一部分时间线里 CNI 先跑、`/pause` 后起的顺序，而前面讲 runc 时说过，create 与 start 之间的那个空档，可以用来给容器接网。containerd 做得更早，它先建好网络空间、接好网，再把现成的交给 runc。业务进程一醒来，网络就已经通了。

不过真实集群里不是只跑一个插件，而是按顺序跑一条插件链。本集群的链条有两棒：第一棒是 flannel，它会再调用 bridge 和 host-local 分地址；第二棒是 portmap，负责处理宿主机端口映射。

现在我们在 node-2 上做一个故障实验：用小脚本 `chain.sh break` 把 `/opt/cni/bin/portmap` 暂时挪走改名，然后重新创建 Pod notes，等 45 秒看会发生什么。

```console
[node-1]$ kubectl delete pod notes
pod "notes" deleted from demo namespace
[node-2]$ ./chain.sh break
portmap.away
[node-1]$ kubectl apply -f pod.yaml; sleep 45; kubectl get pod notes -o wide; kubectl get events --field-selector involvedObject.name=notes --sort-by=.lastTimestamp -o custom-columns=LAST:.lastTimestamp,COUNT:.count,REASON:.reason,MESSAGE:.message | grep Sandbox | tail -3
pod/notes created
NAME    READY   STATUS              RESTARTS   AGE   IP       NODE     NOMINATED NODE   READINESS GATES
notes   0/1     ContainerCreating   0          45s   <none>   node-2   <none>           <none>
[node-2]$ ./leases.sh cbr0; echo "--- 活着的 sandbox："; crictl pods -q --namespace demo --state ready | wc -l
198.51.100.82  17af24c37282c75b54a3692ff99d3741e9665073811e57a91b4425207fc603dd  eth0
198.51.100.83  e11a8522061ece8b0884c096d1fb9322c981f7ec3437790618b23c6ad23eba1e  eth0
198.51.100.84  abe11d649be03b2245089264570e6dcdb06d992350e24b534974413a9e3382e9  eth0
198.51.100.85  354404ddb0611a564596f16710d701ed7017f847ecaba0419db4f59481d49143  eth0
--- 活着的 sandbox：
0
```

Pod 一直卡在 `ContainerCreating`，说明停在这个状态不一定是拉镜像慢，也可能是网络插件报错。更棘手的是，45 秒里 kubelet 重试了 4 次，活着的 sandbox 是 0 个，登记目录里却多出 82、83、84、85 四个地址。

你可能会问：刚才不是说 ADD 失败后容器运行时会调用 DEL 清理吗？containerd 确实调了，日志里报了 `plugin type="portmap" failed (add)` 后也尝试了清理，可为什么没还回地址？答案藏在 CNI 库的撤销循环里。

`libcni/api.go:603-613`（containernetworking/cni v1.3.1）

```go
	for i := len(list.Plugins) - 1; i >= 0; i-- {
		net := list.Plugins[i]
		if err := c.delNetwork(ctx, list.Name, list.CNIVersion, net, cachedResult, rt); err != nil {
			return fmt.Errorf("plugin %s failed (delete): %w", pluginDescription(net.Network), err)
		}
	}

	_ = c.cacheDel(list.Name, rt)

	return nil
}
```

ADD 是从第 0 个插件正着走，DEL 规范要求从最后一个插件倒着走。第一棒执行撤销的，正好就是找不到的 portmap。`delNetwork` 报错后循环当场 `return`，根本轮不到前面的 flannel 和 bridge 去还地址。

把 portmap 放回去，notes 立刻在 198.51.100.86 上跑起来，但刚才漏掉的 82 到 85 不会自己回来。

只有删掉 Pod 后，拿每个登记文件里的 sandbox 编号去问 `crictl inspectp`，确认主人确实不在了，再手动删文件才能清干净。要注意，只有确认主人不存在才能删，删错会让两个 Pod 拿到同一个 IP。

```console
[node-2]$ ./chain.sh fix
portmap
[node-1]$ kubectl wait --for=condition=Ready pod/notes --timeout=60s; kubectl get pod notes -o wide
pod/notes condition met
NAME    READY   STATUS    RESTARTS   AGE   IP              NODE     NOMINATED NODE   READINESS GATES
notes   1/1     Running   0          53s   198.51.100.86   node-2   <none>           <none>
```

每十几秒漏一个，一个 `/26` 节点用不了二十分钟就会枯竭。到时候就算修好插件，新 Pod 报的错也会变成「没有可用地址」，已经看不出最初的病因是少了一个插件。这是线上 `cni-fail` 值班最常见的模样。

补充一句，CNI 规范 1.1.0 引入了 GC 操作，允许运行时把活着的容器清单交给插件做垃圾回收，但需要配置声明 1.1.0 版本。本集群配置还是 1.0.0，没有启用。

下面这张互动图把插件链的正常 ADD、portmap 缺失失败、倒序 DEL 卡住泄漏和修复清理串在一起，你可以一步步点看磁盘登记怎么变化。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/cni-ipam)

## Kubernetes 的三条网络约定

最后我们看一眼集群的整体效果。把刚才用于清泄漏的旧 notes 删掉重建后，我们在 node-3 上起一个 client（198.51.100.142），访问 node-2 上新拿到的 notes（198.51.100.87），同时在 notes 的网络空间里抓包。

```console
[node-1]$ kubectl exec client -- curl -s -o /dev/null -w "%{http_code} 本地 %{local_ip}:%{local_port} 对方 %{remote_ip}:%{remote_port}\n" http://$(kubectl get pod notes -o jsonpath="{.status.podIP}"):8080/
200 本地 198.51.100.142:40148 对方 198.51.100.87:8080
[node-2]$ cat cap.txt
21:28:28.060942 IP 198.51.100.142.40148 > 198.51.100.87.8080: Flags [S], seq 3175212920, win 64860, options [mss 1410,sackOK,TS val 1463115434 ecr 0,nop,wscale 7], length 0
...
21:28:28.061278 IP 198.51.100.142.40148 > 198.51.100.87.8080: Flags [P.], seq 1:83, ack 1, win 507, options [nop,nop,TS val 1463115435 ecr 1112419508], length 82: HTTP: GET / HTTP/1.1
```

对比第四部分讲的容器访问外网，那里出门要做 SNAT 改掉源地址。这里跨了两台节点，client 发出的源地址和端口是 198.51.100.142:40148，notes 收到的来源原封不动还是 198.51.100.142:40148。

这正是 Kubernetes 网络模型的三条要求：第一，每个 Pod 有集群内唯一的 IP，同 Pod 容器共用；第二，任意两个 Pod 可以直接用各自 IP 通信，中间不做地址转换；第三，节点上的程序能直接访问本节点的所有 Pod。

Kubernetes 只提这三条结果，不管你怎么实现，所以才长出了 flannel、Calico、Cilium 等不同流派。

## 总结

Pod 的网线是 CNI 插件接上的。containerd 在拉起 `/pause` 之前，用五个环境变量和一份 JSON 调用 `/opt/cni/bin/` 下的可执行程序链，依次接上 veth、插上网桥、用 `host-local` 在磁盘上抢建文件登记地址。

正序 ADD、倒序 DEL 遇错即停，一旦链条后端失败，就会留下无主登记文件造成地址泄漏。

顺便留意刚才抓包里的一个细节：`options [mss 1410, ...]`。普通以太网的 MSS 是 1460，这里少了 50 个字节。物理网络只认识 192.0.2.11 和 12 这样的节点地址，根本不认识 Pod 的 198.51.100.142，这个包到底是怎么穿过两台机器、又为什么少了 50 字节？下一课我们把外层包拆开看。

## 换个地方想一想

某节点上只剩 2 个正在运行的 Pod，但新调度上来的 Pod 一直停在 `ContainerCreating`，事件提示 `no IP addresses available`。排查时下面哪项做法是正确的？

1. 直接把 `/var/lib/cni/networks/cbr0/` 目录下的所有地址文件全部清空
2. 逐个读取登记文件里的 sandbox 编号，用 `crictl inspectp` 确认对应沙箱确实不存在后再删除该文件，并排查导致插件链 DEL 失败的原因
3. 重启 kube-apiserver，让控制面重新分配该节点的 Pod CIDR

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

直接清空目录会删掉仍在运行的那 2 个 Pod 的地址登记，导致新 Pod 拿到冲突 IP；Pod CIDR 是节点级静态划分，重启 API Server 不会清理节点磁盘上的残留租约。正确做法是先核对沙箱是否存活再清理无主租约，并修复插件链故障。

</details>

## 关联实测

- [关闭桥端口后，再发同一个 ping](observation-linux-veth-bridge.md)：192.0.2.0/24 只用于隔离实验中的文档地址。端点计数包含 ARP 等协议，本次没有逐包抓包，也未测试跨节点路由、CNI、Service、DNS 或 NetworkPolicy。

## 来源

2026-12-25 实测，同一次会话（21:27:05 至 21:29:03）；kubernetes-cni 1.7.1，containerd 2.4.3，flannel v0.29.0。集群与 lab 均使用文档网段，读数为真实值。源码引自 containernetworking/plugins v1.7.1、containernetworking/cni v1.3.1、containerd v2.4.3。

- [CNI Specification v1.3.0](<https://github.com/containernetworking/cni/blob/v1.3.0/SPEC.md#deleting-an-attachment>)：CNI 环境变量约定、插件链及倒序删除规范
- [The Kubernetes network model](<https://v1-34.docs.kubernetes.io/docs/concepts/services-networking/>)：Kubernetes 网络模型三条核心要求
- [containernetworking/plugins host-local backend.go](<https://github.com/containernetworking/plugins/blob/v1.7.1/plugins/ipam/host-local/backend/disk/backend.go#L60-L74>)：host-local 使用 O\_EXCL|O\_CREATE 抢建文件登记 IP 的源码
- [containernetworking/cni libcni/api.go](<https://github.com/containernetworking/cni/blob/v1.3.1/libcni/api.go#L603-L613>)：插件链倒序执行 DEL 且遇错立即返回的源码
- [containerd sandbox\_run.go](<https://github.com/containerd/containerd/blob/v2.4.3/internal/cri/server/sandbox_run.go#L237-L283>)：containerd 先配置 CNI 网络再启动 pause 沙箱的调用时机

## 相关的值班

- [扩容后，只有 node-b 上的新 Pod 一直起不来](cni-fail.md)

上一篇：[一次 apply 的全程](pod-journey.md) · 下一篇：[跨主机网络：VXLAN 与 MTU](vxlan-mtu.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
