# 更硬的边界：gVisor 与 Kata

第九部分 扩展 Kubernetes

普通容器和宿主机共用同一个 Linux 内核，内核一旦出漏洞，Namespace 和 Cgroups 这几道墙会一起失守。这一课在同一台节点上只改一行 YAML，并排跑起普通容器、gVisor 和 Kata，看同一条 uname 为什么答出三个内核版本、宿主机内核到底看到了谁，以及这份隔离要付多少账。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/secure-runtime) · 约 26 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

前两课把 Pod 之间网络上的身份和流量收紧了。可回到第一、二部分学过的底线：普通容器本质上只是被限制了的宿主机进程，所有容器敲的是同一个 Linux 内核的同一扇门。

Namespace、Cgroups 和 capability 全靠这个内核执行。一旦宿主机内核出现漏洞，这几道墙会一起失效。如果要跑第三方或用户提交的不可信代码，更硬的办法是不让应用直接碰到宿主机内核。

这一课在同一台机器上跑起两种路线：gVisor 用一个普通用户态进程扮演内核，Kata 给每个 Pod 开一台轻量虚拟机。我们不做逃逸演示，而是站在宿主机内核里，看它到底看到了谁。

## 只改一行 YAML，怎样换掉底层运行时

换运行时不需要改 Kubernetes 代码。不过后面要用的 Kata，会给每个 Pod 起一台小虚拟机，节点得支持硬件虚拟化，在 Linux 里看有没有 `/dev/kvm` 这个设备。

我们的 node-3 本身已经是虚拟机，所以事先打开了嵌套虚拟化，允许它在虚拟机里再开虚拟机。准备好以后，往它的 containerd 配置里添上 gvisor 和 kata 两个处理程序并重启它。

接着在集群里建出对应的 RuntimeClass，顺手故意建一个没有机器认得的 `nowhere` 留着后面测报错：

```console
[node-3]$ crictl info | jq -c "[.runtimeHandlers[].name | select(.)]"; cat sandboxes.toml runsc.toml setup.sh; ./setup.sh up; crictl info | jq -c "[.runtimeHandlers[].name | select(.)]"
["runc"]
version = 4
[plugins.'io.containerd.cri.v1.runtime'.containerd.runtimes.gvisor]
  runtime_type = 'io.containerd.runsc.v1'
  runtime_path = '/opt/gvisor/containerd-shim-runsc-v1'
  [plugins.'io.containerd.cri.v1.runtime'.containerd.runtimes.gvisor.options]
    TypeUrl = 'io.containerd.runsc.v1.options'
    ConfigPath = '/etc/containerd/runsc.toml'
[plugins.'io.containerd.cri.v1.runtime'.containerd.runtimes.kata]
  runtime_type = 'io.containerd.kata.v2'
  runtime_path = '/opt/kata/runtime-rs/bin/containerd-shim-kata-v2'
  [plugins.'io.containerd.cri.v1.runtime'.containerd.runtimes.kata.options]
    ConfigPath = '/etc/kata-containers/runtime-rs/configuration.toml'
binary_name = "/opt/gvisor/runsc"
...
active
["gvisor","kata","runc"]
[node-1]$ cat classes.yaml; kubectl apply -f classes.yaml; kubectl get runtimeclass
apiVersion: node.k8s.io/v1
kind: RuntimeClass
metadata: {name: gvisor}
handler: gvisor                                       # 和 containerd 配置里的名字对上
scheduling: {nodeSelector: {kubernetes.io/hostname: node-3}}   # 只有 node-3 装了
---
apiVersion: node.k8s.io/v1
kind: RuntimeClass
metadata: {name: kata}
handler: kata
overhead: {podFixed: {cpu: 100m, memory: 160Mi}}       # 虚拟机自己也要吃一点，调度时一起算
scheduling: {nodeSelector: {kubernetes.io/hostname: node-3}}
---
apiVersion: node.k8s.io/v1
kind: RuntimeClass
metadata: {name: nowhere}
handler: nowhere                                      # 没有任何机器认得这个名字
runtimeclass.node.k8s.io/gvisor created
runtimeclass.node.k8s.io/kata created
runtimeclass.node.k8s.io/nowhere created
NAME      HANDLER   AGE
gvisor    gvisor    0s
kata      kata      0s
nowhere   nowhere   0s
```

还记得第三部分讲过的 containerd 与 shim 吗？containerd 对每个 shim 说的话完全相同——建沙箱、启容器、停容器、收退出码。至于底层是用 runc、用户态内核还是轻量虚拟机，全藏在 shim 后面。

RuntimeClass 把集群里的名字和节点上的 handler 串起来。为适应实验机内存，这里把 Kata 默认 2 GiB 虚拟机内存调成了 512 MiB。

对写 YAML 的业务方，三个 Pod 只差一行 `runtimeClassName`：

```console
[node-1]$ cat pod.yaml; sed "s/NAME/plain/; s/NAME/plain/; /runtimeClassName/d" pod.yaml > plain.yaml; for c in gvisor kata; do sed "s/NAME/$c/; s/NAME/$c/; s/CLASS/$c/" pod.yaml > $c.yaml; done; diff plain.yaml gvisor.yaml; kubectl apply -f plain.yaml -f gvisor.yaml -f kata.yaml; kubectl wait --for=condition=Ready pod --all --timeout=60s; kubectl get pods -o wide | cut -c1-80
apiVersion: v1
kind: Pod
metadata: {name: NAME, namespace: demo, labels: {app: NAME}}
spec:
  runtimeClassName: CLASS                             # 三份 YAML 只有名字和这一行不同
  nodeSelector: {kubernetes.io/hostname: node-3}
  terminationGracePeriodSeconds: 2
  containers:
  - {name: notes, image: "docker.io/library/notes:v2"}
  - {name: box, image: "docker.io/library/debian:bookworm-slim", command: [sleep, "86400"]}
...
NAME     READY   STATUS    RESTARTS   AGE   IP               NODE     NOMINATED 
gvisor   2/2     Running   0          5s    198.51.100.147   node-3   <none>    
kata     2/2     Running   0          5s    198.51.100.148   node-3   <none>    
plain    2/2     Running   0          5s    198.51.100.146   node-3   <none>    
```

镜像、命令、网络和 `kubectl exec` 全部照旧，三个 Pod 都顺利 `2/2 Running`。看 containerd 源码里把名字变成运行时的那几行，非常简单：

`internal/cri/config/config.go:712-720`（containerd v2.4.3）

```go
	if runtimeHandler == "" {
		runtimeHandler = config.DefaultRuntimeName
	}

	r, ok := config.Runtimes[runtimeHandler]
	if !ok {
		return Runtime{}, fmt.Errorf("no runtime for %q is configured", runtimeHandler)
	}
	return r, nil
```

## 同一条 uname，三个答案；宿主机看到了谁

现在钻进三个 Pod，问同一组问题：内核版本、开机日志、内存总量、CPU 核数、开机时间和内核模块数，再和 node-3 自己对照：

```console
[node-1]$ for c in plain gvisor kata; do echo "== $c"; kubectl exec $c -c box -- sh -c "uname -sr; dmesg 2>&1 | head -4 | cut -c1-110; grep -E \"MemTotal\" /proc/meminfo; nproc; cut -d\" \" -f1 /proc/uptime; ls /proc/modules 2>&1; ls /proc/modules >/dev/null 2>&1 && wc -l < /proc/modules"; done
== plain
Linux 5.14.0-570.17.1.el9_6.x86_64
[    0.000000] Linux version 5.14.0-570.17.1.el9_6.x86_64 ...
...
MemTotal:        2512804 kB
2
34821.40
/proc/modules
98
== gvisor
Linux 4.19.0-gvisor
[    0.000000] Starting gVisor...
[    0.453211] Creating cloned children...
[    0.587252] Deleting VFS and rebuilding it from scratch...
[    0.681409] Moving files to filing cabinet...
MemTotal:        2512804 kB
2
5.03
/proc/modules
0
== kata
Linux 6.18.62
[    0.000000] Linux version 6.18.62 (@33ef570f6a16) (gcc (Ubuntu 11.4.0-1ubuntu1~22.04.3) 11.4.0, GNU ld (GNU
[    0.000000] Command line: reboot=k panic=1 systemd.unit=kata-containers.target systemd.mask=systemd-network
[    0.000000] BIOS-provided physical RAM map:
[    0.000000] BIOS-e820: [mem 0x0000000000000000-0x000000000009ffff] usable
MemTotal:         489628 kB
1
5.03
ls: cannot access '/proc/modules': No such file or directory
command terminated with exit code 2
[node-3]$ uname -sr; grep MemTotal /proc/meminfo; cut -d" " -f1 /proc/uptime; wc -l < /proc/modules
Linux 5.14.0-570.17.1.el9_6.x86_64
MemTotal:        2512804 kB
34822.50
98
```

同一条 uname，三个完全不同的答案。plain 和 node-3 分毫不差，连 98 个内核模块和开机 3 万多秒都一模一样，因为它脚下就是宿主机内核。

gvisor 报的是 `4.19.0-gvisor`，开机日志甚至是源码里现编的玩笑话，并不是真跑着老版 4.19 内核（按内核版本号扫漏洞的工具在这里容易误报）。

kata 报出 `6.18.62` 和完整的 BIOS 内存图，可用内存约 480 MB，因为它脚下真是一台刚开机的独立虚拟机。

顺便一提，Kata 虚拟机里仍然用 Namespace 和 Cgroups 把同一个 Pod 的 notes 和 box 分开，外面再套一层虚拟机。

接着站到 node-3 上看进程表和各 Pod 的 cgroup 内存占用，再整机搜叫 notes 的进程：

```console
[node-3]$ cat hostps.sh; ./hostps.sh; echo; pgrep -x notes -a
...
== plain  整个 Pod 的内存 5 MiB
    15 MiB 273773  /usr/bin/containerd-shim-runc-v2 -namespace k8s.io -id 7b5af2557cda46001fbe43ec1709a01c3f24f71f9f459
     1 MiB 273842  /pause
     9 MiB 273915  /notes
     1 MiB 273985  sleep 86400
== gvisor  整个 Pod 的内存 35 MiB
    22 MiB 273811  /opt/gvisor/containerd-shim-runsc-v1 -namespace k8s.io -address /run/containerd/containerd.sock -id 
    14 MiB 273859  runsc-gofer --panic-log=/var/log/pods/demo_gvisor_4847b65a-dbe8-4037-b772-16d9248cbf80/gvisor_panic.
    43 MiB 273860  runsc-sandbox --root=/run/containerd/runsc/k8s.io --log=/run/containerd/io.containerd.runtime.v2.tas
...
== kata  整个 Pod 的内存 142 MiB
    26 MiB 273820  /opt/kata/runtime-rs/bin/containerd-shim-kata-v2 -id 431f96b1efda062525edb2de03ffd07b48aeb305d13768a
     2 MiB 273856  /opt/kata/libexec/virtiofsd --socket-path /run/kata/431f96b1efda062525edb2de03ffd07b48aeb305d13768af
    14 MiB 273873  /opt/kata/libexec/virtiofsd --socket-path /run/kata/431f96b1efda062525edb2de03ffd07b48aeb305d13768af
...
   142 MiB 273876  /opt/kata/bin/cloud-hypervisor --api-socket /run/kata/431f96b1efda062525edb2de03ffd07b48aeb305d13768
...
273915 /notes
```

三个 Pod 都跑着 notes，宿主机上 `pgrep -x notes` 却只找到 plain 那一个。

在 gvisor 里，外面只看到扮演内核的 `runsc-sandbox`（正式名 Sentry）和管文件的帮手 `runsc-gofer`。帮手把准许碰的目录交给它，别的它碰不到。gVisor 默认不需要硬件虚拟化，这两个都是普通进程。

在 kata 里，外面只看到一台 `cloud-hypervisor` 虚拟机和递文件的 `virtiofsd`。所以靠宿主机按进程名监控或排障的工具，在这两种模式下都得换做法。

看内存要分清两种数。标题行是 cgroup 记的账，下面每个进程那一行还算进了和别人共用的部分，所以单个进程的数反而可能更大。

我们比标题行：Pod 内存从 plain 的 5 MiB 涨到 gVisor 的 35 MiB，再到 Kata 的 142 MiB（另外各自还有 15 到 26 MiB 的 shim）。

再往深一层看。我们在宿主机内核里挂上 bpftrace，监视打开 `debian_version` 和发起 `getpid` 的系统调用；然后让三个 Pod 都读一次文件，再用事先放进容器的小测试程序 `bench` 连问 10 万次进程号：

```console
[node-1]$ for c in plain gvisor kata; do kubectl exec $c -c box -- sh -c "cat /etc/debian_version; bench pid"; done
12.15
12.15
12.15
[node-3]$ cat seen.txt; echo; S=$(pgrep -f "^runsc-sandbox" | head -1); echo "gVisor 的内核是进程 $S，它自己也被关着："; grep -E "Seccomp:|CapEff|NoNewPrivs" /proc/$S/status; ls /proc/$S/root/; echo "普通容器里的 notes："; grep -E "Seccomp:|CapEff" /proc/$(pgrep -x notes | head -1)/status
cat              pid=274811  openat("/etc/debian_version")
3                pid=273860  openat("debian_version")
vring_worker     pid=273873  openat2("debian_version")
@getpid[exe]: 5
@getpid[runsc]: 77
@getpid[bench]: 100013

gVisor 的内核是进程 273860，它自己也被关着：
CapEff:	000000000008001f
NoNewPrivs:	1
Seccomp:	2
etc
proc
普通容器里的 notes：
CapEff:	00000000a80425fb
Seccomp:	0
```

这段输出把隔离讲透了。这份 `seen.txt` 就是 bpftrace 刚录下的。读文件时，宿主机内核对 plain 看到的是 cat 自己；对 gvisor 看到的是 273860 号，也就是 `runsc-sandbox`，前面那个 `3` 只是它的线程名，它拿着 gofer 交来的目录自己去开；对 kata 看到的是 `virtiofsd` 的线程 `vring_worker`。

问 10 万次进程号更明显：宿主机内核只收到一份 10 万次（`bench`），全是 plain 发出的。<strong>另外两份 10 万次根本没有打到宿主机内核，全在沙箱内部答完了。</strong> `runsc` 的 77 次和 `exe` 的 5 次，是 gVisor 自己的程序问的。

gVisor 默认截获系统调用的方式叫 systrap：应用一发请求，宿主机内核不执行，而是发一个 `SIGSYS` 信号把控制权交给 Go 写的 Sentry。

拦得住，靠的是第二部分见过的 seccomp。当时看到它可以放行、报错或者结束进程，其实还有一种处置，就是发信号。Sentry 算完，把结果填回去，应用接着往下跑。看看同一个 `getpid` 在真 Linux 和 gVisor 里的实现，都只有一行：

`kernel/sys.c:923-926`（Linux v5.14）

```c
SYSCALL_DEFINE0(getpid)
{
	return task_tgid_vnr(current);
}
```

`pkg/sentry/syscalls/linux/sys_thread.go:56-59`（gVisor release-20261225.0）

```go
// Getpid implements linux syscall getpid(2).
func Getpid(t *kernel.Task, sysno uintptr, args arch.SyscallArguments) (uintptr, *kernel.SyscallControl, error) {
	return uintptr(t.ThreadGroup().ID()), nil, nil
}
```

而且看最后几行，`runsc-sandbox` 自己也被 `Seccomp: 2`、`NoNewPrivs: 1` 和几乎空荡荡的根目录关在笼子里（普通容器默认 `Seccomp: 0`，需显式配 `RuntimeDefault`）。墙不是消失了，而是换成了一道窄得多的口子。

## 兼容性、数量级代价与调度账单

用 Go 重新实现一套 Linux 内核，难免有没做全的地方。我们在三个 Pod 里各调用几个偏门系统调用（`bench calls`）：

```console
[node-1]$ for c in plain gvisor kata; do echo "== $c"; kubectl exec $c -c box -- bench calls; done
== plain
getpid             39  返回 48  errno 0
bpf               321  返回 -1  invalid argument
userfaultfd       323  返回 -1  operation not permitted
io_uring_setup    425  返回 -1  operation not permitted
...
没有这个编号           9999  返回 -1  function not implemented
== gvisor
getpid             39  返回 21  errno 0
bpf               321  返回 -1  operation not permitted
userfaultfd       323  返回 -1  function not implemented
io_uring_setup    425  返回 -1  function not implemented
...
没有这个编号           9999  返回 -1  function not implemented
== kata
getpid             39  返回 19  errno 0
bpf               321  返回 -1  invalid argument
userfaultfd       323  返回 -1  function not implemented
io_uring_setup    425  返回 -1  bad address
...
没有这个编号           9999  返回 -1  function not implemented
```

单看 `io_uring_setup` 就有三种回答：plain 宿主机内核默认禁用，gVisor 直接答没有实现（源码里部分支持但默认关闭），Kata 答 `bad address`，说明它真的检查了空指针。

业务搬进沙箱前必须实跑验证，而且 Kata 明确不支持 `hostNetwork` 和 `subPath`。

再看速度和启动耗时。提醒一点：node-3 本身是虚拟机，Kata 在这里属于嵌套虚拟化，物理机上数字会不同（未测物理机与 gVisor KVM 模式）。

所以这里只看「快、慢、差不多」和数量级，不当产品评测。

先用 `bench` 测几类典型操作，一共跑了三轮，下面是第 1 轮，每行三个数依次是普通、gVisor、Kata：

```console
[node-1]$ for i in 1 2 3; do for c in plain gvisor kata; do kubectl exec $c -c box -- bench /root > $c.$i; done; done; ...
第 1 轮（微秒）：普通 / gVisor / Kata
  只算不求人：sha256 64 MiB: 236782.33 / 269764.61 / 248418.67
  getpid: 1.11 / 7.91 / 0.31
  写 4 KiB 文件: 5.02 / 19.65 / 116.51
  打开再关上一个文件: 13.43 / 64.53 / 244.67
  本机 TCP 一来一回: 22.53 / 101.04 / 17.52
  起一个进程并等它结束: 769.38 / 6964.80 / 5142.90
...
```

三轮合起来换成倍数，最后一行另外从 Pod 外面访问 2000 次 notes：

| 操作 | gVisor 相对普通 | Kata 相对普通 | 原因 |
| --- | --- | --- | --- |
| 纯计算（sha256 64 MiB） | 约 1.1 倍 | 约 1.05 倍 | 不经过内核，在哪都差不多 |
| 问进程号（getpid） | 慢 6 到 7 倍 | 没有变慢，还略快 | gVisor 每次截获换人答；Kata 在客机内核内直接答完 |
| 写 4 KiB / 开关文件 | 慢 4 到 5 倍 | 慢十多到二十多倍 | 每次都要跨出沙箱去碰宿主机的文件，Kata 还要先出虚拟机 |
| 本机 TCP 往返 | 慢 4 到 5 倍 | 差不多 | gVisor 走用户态协议栈；Kata 在虚拟机内部完成 |
| 起一个新进程 | 慢 8 到 9 倍 | 慢 6 到 7 倍 | 需要大量内存映射操作 |
| 外面访问 notes（中位数） | 约 0.35 → 0.68 毫秒 | 约 0.35 → 0.61 毫秒 | 多过一层沙箱网络路径 |

注：Kata 测 `getpid` 甚至略快于宿主机，不是虚拟机加速了系统调用，而是查 `/sys/devices/system/cpu/vulnerabilities` 发现宿主机开启了 IBRS（一种防 CPU 硬件漏洞的措施，会拖慢每次进出内核）而客机未开（按机制推断，未关防护复测）。

<strong>一句话规律：只算数几乎不变慢；找内核越勤、跨边界读写越重，代价越大。</strong>

再看启动耗时，每种各起 5 个临时 Pod，`none` 是不写 `runtimeClassName` 的普通容器，数字从 containerd 日志里算出来（不取 `kubectl` 轮询，因为 kubelet 的 PLEG 分辨率是 1 秒，看不出普通和 gVisor 的差别）：

```console
[node-3]$ cat startlog.py; python3 startlog.py
...
none：建沙箱 189 192 196 171 173 毫秒；到应用启动 268 291 278 279 278 毫秒
gvisor：建沙箱 180 173 167 189 186 毫秒；到应用启动 316 317 318 345 316 毫秒
kata：建沙箱 2974 2863 2863 2929 2902 毫秒；到应用启动 3139 3014 2973 3046 3019 毫秒
```

到应用跑起来，普通容器约 0.28 秒，gVisor 约 0.32 秒（几乎差不多），Kata 约 3.0 秒，多出来的主要是开一台嵌套虚拟机的时间。

接着看开头给 kata 配的 overhead 怎样进调度账本，以及两种名字写错分别在哪报错：

```console
[node-1]$ kubectl get pod kata -o json | jq -c '{runtimeClassName: .spec.runtimeClassName, overhead: .spec.overhead, nodeSelector: .spec.nodeSelector}'; kubectl describe node node-3 | grep -E ' (plain|gvisor|kata) '
{"runtimeClassName":"kata","overhead":{"cpu":"100m","memory":"160Mi"},"nodeSelector":{"kubernetes.io/hostname":"node-3"}}
  demo                        gvisor                    0 (0%)        0 (0%)      0 (0%)           0 (0%)         2m13s
  demo                        kata                      100m (5%)     0 (0%)      160Mi (6%)       0 (0%)         2m13s
  demo                        plain                     0 (0%)        0 (0%)      0 (0%)           0 (0%)         2m13s
[node-1]$ sed "s/NAME/lost/; s/NAME/lost/; s/CLASS/nowhere/" pod.yaml | kubectl apply -f -; sleep 4; kubectl get pod lost; kubectl get events --field-selector involvedObject.name=lost -o custom-columns=原因:.reason,内容:.message | tail -1; sed "s/NAME/typo/; s/NAME/typo/; s/CLASS/gviser/" pod.yaml | kubectl apply -f -
pod/lost created
NAME   READY   STATUS              RESTARTS   AGE
lost   0/2     ContainerCreating   0          4s
FailedCreatePodSandBox   Failed to create pod sandbox: rpc error: code = Unknown desc = unable to get OCI runtime for sandbox "ed253360c05b4a91c307669022999591a43b01cdb81c6f48c3ae192f95dae9fe": no runtime for "nowhere" is configured
Error from server (Forbidden): error when creating "STDIN": pods "typo" is forbidden: pod rejected: RuntimeClass "gviser" not found
```

YAML 里没写 overhead，Pod 上却自动多出 `cpu: 100m, memory: 160Mi`，这是准入阶段内置 RuntimeClass 插件填进去的。下面节点那三行，四组数依次是 CPU 的申请和上限、内存的申请和上限，overhead 算进了申请里。

空载的 kata 已经吃了 142 MiB，生产里 overhead 必须按实测填，填小了会把节点撑爆。

报错分两截：gviser 对象不存在，API Server 当场拒收；nowhere 对象在但节点没配 handler，过了调度才卡在 `ContainerCreating`，报 `no runtime for "nowhere" is configured`。

RuntimeClass 在 v1.20 稳定，overhead 在 v1.24 稳定，`scheduling` 仍是 Beta（v1.38 无变化）。

市面上还有个常见名字 Firecracker（未实测，取自官方规格书）：它是极简虚拟机监控程序，官方指标 125 毫秒内启动、自身开销不到 5 MiB，但只是虚拟机程序，接入 Kubernetes 仍要通过 Kata 这类运行时层。

先猜一下：某节点只装了普通 `runc`，没装 Kata。管理员在集群建好了名叫 `kata` 的 `RuntimeClass` 但忘了写 `scheduling` 节点选择，用户提交了一个指定 `runtimeClassName: kata` 的 Pod。调度器把它派到了这台节点上，接下来会怎样？

1. API Server 在提交时就报错 Forbidden
2. Pod 通过调度后停在 ContainerCreating，事件里报 `no runtime for "kata" is configured`
3. containerd 自动降级回普通 `runc` 启动这个 Pod

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

RuntimeClass 对象存在，所以 API Server 准入通过；忘记配 `scheduling` 导致调度到没装 handler 的节点；到了节点上 containerd 查不到 `kata`，不会悄悄降级成不安全的 `runc`，而是直接报错卡在 ContainerCreating。

</details>

把一次读文件走的三条路，以及 `runtimeClassName` 怎样找到对应 shim 的链路放进图里看。先留在「三条调用路」，点「下一步」看 10 万次 `getpid` 和打开文件分别停在哪一层、宿主机内核看到谁；再切到「找到对应 shim」，依次看正常启动和两种写错分别停在哪一步：

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/secure-runtime)

## 它挡什么、不挡什么，以及怎么选

安全运行时不是万能盾牌，先把边界划清：

| 风险 | 普通容器 | gVisor / Kata |
| --- | --- | --- |
| 利用内核漏洞逃到宿主机 | 靠补丁、capability 与 seccomp 缩面 | 碰不到宿主机内核，须先突破中间层 |
| 应用自身漏洞泄露密码 | 不挡 | 不挡 |
| 从网络攻击其他 Pod | 不挡（靠 NetworkPolicy） | 不挡 |
| ServiceAccount 权限过大 | 不挡（靠 RBAC） | 不挡 |
| CPU 硬件漏洞（隔着边界偷看缓存里的数据） | 不挡 | 不能完全挡 |

选型时按实际负载对号入座就行：

| 场景 | 建议 |
| --- | --- |
| 自己团队写的常规业务 | 普通容器，加非 root、去多余 capability、`RuntimeDefault` seccomp |
| 跑不可信代码（评测、构建、AI 生成代码） | gVisor 或 Kata |
| 要求完整内核兼容或重度读写 | Kata，配合直接挂进虚拟机的块设备 |
| 宿主机没有硬件虚拟化 | gVisor |
| 需要 `hostNetwork` 或直通宿主设备 | 两者都不适合 |

## 总结

普通容器把进程隔开了，却留下了共享宿主机内核这条缝。gVisor 和 Kata 都通过 shim 和 RuntimeClass 接进 Kubernetes，前者用受限用户态进程截获系统调用，后者给每个 Pod 套上独立内核的轻量虚拟机。

加厚这层墙的代价落在一快一慢和内存上：系统调用与跨边界 I/O 延迟放大，每个 Pod 多出几十到上百 MB 内存和调度 overhead。

整个第九部分走到这里，我们添了自定义对象、写了控制器、给每个 Pod 塞了三十多 MB 的代理，又给高风险负载套上了上百 MB 的轻量虚拟机。

多出来的每一兆内存和临时文件，最终都压在同一台节点的物理资源上。当节点内存或磁盘告急时，kubelet 按什么顺序赶走 Pod、为什么有时没等驱逐内核就先动了手？下一部分，我们来看节点压力与驱逐。

## 换个地方想一想

运维把一批跑用户提交脚本的在线评测 Pod 迁到了 gVisor，结果安全团队的镜像与主机扫描器当天就发出高危告警，称「检测到多台容器运行过时的 Linux 4.19.0 内核」。最准确的判断和回应是？

1. 立刻把宿主机内核升级到 6.x，再重建 gVisor Pod
2. `4.19.0-gvisor` 是 gVisor 用户态内核上报的固定伪装版本号，不代表机器真跑着老版 4.19 Linux 内核，属于扫描器误报；宿主机实际仍是自己的内核，应核查 gVisor 版本及宿主机内核补丁而非 4.19 漏洞清单
3. 说明 gVisor 启动失败退回到了旧内核，需要改用 Kata

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

gVisor 用 Go 实现了用户态内核，`uname` 返回的 `4.19.0-gvisor` 是程序写死的兼容标识，并不存在真实的 Linux 4.19 内核。升级宿主机内核也不会改变这个字符串；安全评估应关注 gVisor 自身发布版本与宿主机真实内核。

</details>

## 来源

2026-12-26 实测，Kubernetes v1.34.10，Linux 5.14，runc 1.5.3，gVisor release-20261225.0，Kata Containers 4.5.0（Rust shim + cloud-hypervisor v54.1）。node-3 本身为开启嵌套虚拟化的虚拟机，Kata 为虚拟机内再开虚拟机，启动耗时取自同一次会话的 containerd 日志提取结果，性能数字仅作数量级说明。Firecracker 只有官方文档依据，物理机性能、gVisor 的 KVM 方式与 CPU 漏洞防护对照未实测，未做攻击或逃逸演示，正文已标明。实验集群已使用文档网段，未做地址替换。源码引自 Linux v5.14、gVisor release-20261225.0、Kubernetes v1.34.10 与 containerd v2.4.3。

- [Runtime Class](<https://v1-34.docs.kubernetes.io/docs/concepts/containers/runtime-class/>)：RuntimeClass、handler、overhead 与 scheduling 规范
- [gVisor Architecture Guide](<https://gvisor.dev/docs/architecture_guide/intro/>)：Sentry 与 Gofer 架构分工
- [gVisor Platforms](<https://gvisor.dev/docs/architecture_guide/platforms/>)：systrap 利用 seccomp SIGSYS 拦截系统调用
- [gVisor Filesystem](<https://gvisor.dev/docs/user_guide/filesystem/>)：gofer 交出目录，Sentry 直接打开其中的文件
- [gVisor Security Model](<https://gvisor.dev/docs/architecture_guide/security/>)：用户态内核与受限宿主机入口边界
- [gVisor Compatibility](<https://gvisor.dev/docs/user_guide/compatibility/>)：系统调用支持边界
- [Kata Containers Architecture](<https://github.com/kata-containers/kata-containers/blob/4.5.0/docs/design/architecture/README.md>)：shim v2、轻量虚拟机与 virtiofsd 架构
- [Kata Containers Limitations](<https://github.com/kata-containers/kata-containers/blob/4.5.0/docs/Limitations.md>)：不支持 hostNetwork、subPath 等限制
- [Firecracker Specification](<https://github.com/firecracker-microvm/firecracker/blob/main/SPECIFICATION.md>)：Firecracker 官方启动时间与内存开销指标
- [Linux v5.14 sys.c](<https://github.com/torvalds/linux/blob/v5.14/kernel/sys.c#L923-L926>)：原生 Linux getpid 系统调用实现
- [gVisor release-20261225.0 sys\_thread.go](<https://github.com/google/gvisor/blob/release-20261225.0/pkg/sentry/syscalls/linux/sys_thread.go#L56-L59>)：gVisor 用户态重写的 Getpid
- [Kubernetes v1.34.10 runtimeclass\_manager.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/kubelet/runtimeclass/runtimeclass_manager.go#L61-L78>)：kubelet 将 runtimeClassName 查表映射为 handler
- [containerd v2.4.3 config.go](<https://github.com/containerd/containerd/blob/v2.4.3/internal/cri/config/config.go#L712-L720>)：containerd 按 handler 查找运行时与未配置报错

上一篇：[网格的控制面：规则怎样变成代理配置](mesh-control.md) · 下一篇：[节点压力与驱逐：机器自己撑不住的时候](node-pressure.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
