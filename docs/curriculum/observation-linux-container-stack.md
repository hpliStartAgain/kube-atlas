<a id="从-linux-机制组装一个可访问的-runc-容器"></a>

# 把文件层、进程和私有网络接起来

同一个固定服务从正常到请求失败再恢复，怎样分别确认根文件、进程身份和桥端口状态？

[回放这组实测](https://hplistartagain.github.io/kube-atlas/#/labs/linux-container-stack/0) · [实测目录](README.md#实测回放)

实测日期：2026-12-15。环境：RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64，x86\_64；cgroup v2，ext4；runc 1.3.3（OCI spec 1.2.1），bundle ociVersion=1.2.0；util-linux 2.37.4，iproute2 6.11.0，Python 3.9.21；固定程序 Go 1.27.2。

## 观察 1

```bash
unshare --mount --net --propagation unchanged -- python3 container-lab.py --internal --run-id "$RUN_ID" --host-net "$HOST_NET" --host-mnt "$HOST_MNT"
# 验证实际 net/mnt Namespace 后
mount --make-rprivate /
```

<details>
<summary>看实测输出与解释</summary>

```text
{
  "phase": "isolation",
  "outerNetDifferentFromHost": true,
  "outerMountDifferentFromHost": true,
  "initialOnlyLoopback": true,
  "mountPropagationPrivate": true,
  "initialLinkNames": [
    "lo"
  ],
  "aggregateLimits": {
    "cpu.max": "100000 100000",
    "memory.max": "268435456",
    "memory.swap.max": "0",
    "pids.max": "64"
  }
}
```

先读 outerNetDifferentFromHost 与 outerMountDifferentFromHost，确认控制进程的 net/mnt Namespace 确实与宿主不同。initialLinkNames 只有 lo，随后 mountPropagationPrivate=true。只有隔离检查通过，才改变私有挂载传播或创建实验对象。aggregateLimits 记录父组已生效的总限额，先于工作负载约束资源。

</details>

## 观察 2

```bash
mount --bind "$LOWER" "$LOWER"
mount -o remount,bind,ro "$LOWER"
mount -t overlay overlay -o "lowerdir=$LOWER,upperdir=$UPPER,workdir=$SCRATCH" "$MERGED"
# 仅向合并视图写入固定 marker
(merged / "state/marker.txt").write_text("copy-up-marker\n")
```

<details>
<summary>看实测输出与解释</summary>

```text
{
  "phase": "rootfs",
  "lowerMarker": "base-marker",
  "upperMarker": "copy-up-marker",
  "mergedMarker": "copy-up-marker",
  "lowerReadOnly": true
}
```

lower 先在私有空间只读绑定，再挂载 OverlayFS。只向 merged 写 marker 后，lowerMarker 仍为 base-marker，upperMarker 与 mergedMarker 都为 copy-up-marker。把三项并排看，才能确认变化进入 upper。服务稍后读取的是 merged 作为只读根的内容。

</details>

## 观察 3

```bash
runc --root "$STATE" create --bundle "$BUNDLE" "$ID"
runc --root "$STATE" state "$ID"
# 读回新容器 Namespace 与其 cgroup 叶组限额
```

<details>
<summary>看实测输出与解释</summary>

```text
{
  "phase": "created",
  "runtimeStatus": "created",
  "containerNetDifferentFromOuter": true,
  "containerNetDifferentFromHost": true,
  "containerMountDifferentFromOuter": true,
  "containerPidNamespaceDifferent": true,
  "containerCgroupNamespaceDifferent": true,
  "containerLimits": {
    "cpu.max": "100000 100000",
    "memory.max": "134217728",
    "memory.swap.max": "0",
    "pids.max": "32"
  }
}
```

runtimeStatus=created 表示容器已创建、程序尚未 start。下面几个 Namespace 比较结果来自实际句柄对照，容器 net/mnt 与外层不同，PID/cgroup Namespace 也不同。containerLimits 是从容器叶组读回的限额，需要与父组总约束一起理解。

</details>

## 观察 4

```bash
ip link add br-lab type bridge
ip address add 192.0.2.1/24 dev br-lab
ip link set br-lab up
ip link add bridge-port type veth peer name container-port
ip link set container-port netns "$CONTAINER_PID"
ip link set bridge-port master br-lab
ip link set bridge-port up
nsenter --target "$CONTAINER_PID" --net -- ip address add 192.0.2.2/24 dev container-port
nsenter --target "$CONTAINER_PID" --net -- ip link set container-port up
```

<details>
<summary>看实测输出与解释</summary>

```text
{
  "phase": "network",
  "path": [
    "client",
    "br-lab",
    "bridge-port",
    "container-port",
    "server"
  ],
  "bridgePorts": [
    "bridge-port"
  ],
  "outerHasDefaultRoute": false,
  "containerHasDefaultRoute": false,
  "clientNetworkDifferentFromHost": true
}
```

沿 path 读客户端、br-lab、bridge-port、container-port 和服务。客户端位于外层私有 netns，bridgePorts 只含本次桥端，对端进入容器 netns。两端默认路由字段均为 false。拓扑来自固定配置和实际桥成员，后续请求另行验证通信。

</details>

## 观察 5

```bash
runc --root "$STATE" start "$ID"
# 服务就绪后，在已验证的私有 netns 中以 UID/GID 65534 运行固定 client
command(["/proc/self/fd/%d" % fd, "client"], preexec_fn=bounded(group / "client", True), pass_fds=(fd,))
```

<details>
<summary>看实测输出与解释</summary>

```text
{
  "phase": "normal",
  "runtimeStatus": "running",
  "sameProcess": true,
  "bridgePortUp": true,
  "client": {
    "exitCode": 0,
    "clientCapEff": "0000000000000000",
    "clientGid": 65534,
    "clientNoNewPrivs": "1",
    "clientUid": 65534,
    "connected": true,
    "httpStatus": 200,
    "response": {
      "capEff": "0000000000000000",
      "cgroupLimits": {
        "cpu.max": "100000 100000",
        "memory.max": "134217728",
        "memory.swap.max": "0",
        "pids.max": "32"
      },
      "cgroupReadOnly": true,
      "gid": 65534,
      "go": "go1.27.2",
      "marker": "copy-up-marker",
      "noNewPrivs": "1",
      "pid": 1,
      "ppid": 0,
      "rootReadOnly": true,
      "seccomp": "0",
      "uid": 65534
    }
  }
}
```

start 后先等服务就绪，再由私有 netns 中 UID/GID 65534 的固定客户端请求。exitCode=0、httpStatus=200 和 marker=copy-up-marker 分别给出客户端结果、HTTP 状态和文件内容。响应还读回 PID 1、空有效能力、noNewPrivs=1、只读根、只读本容器 cgroup 及实际限额。sameProcess 的依据是宿主视角 PID 对照。

</details>

## 观察 6

```bash
ip link set bridge-port down
# 同一固定 client 请求一次；请求前后读回同一 runc state
```

<details>
<summary>看实测输出与解释</summary>

```text
{
  "phase": "fault",
  "runtimeStatus": "running",
  "sameProcess": true,
  "bridgePortUp": false,
  "client": {
    "exitCode": 2,
    "clientCapEff": "0000000000000000",
    "clientGid": 65534,
    "clientNoNewPrivs": "1",
    "clientUid": 65534,
    "connected": false,
    "error": "Get \"http://192.0.2.2:8080/state\": dial tcp 192.0.2.2:8080: i/o timeout",
    "httpStatus": 0
  }
}
```

只把自有 bridge-port 置 down。客户端 exitCode=2，connected=false，错误为连接超时，httpStatus=0 表示没有收到 HTTP 状态。与此同时 runtimeStatus 仍为 running，sameProcess=true 表明宿主视角 PID 未变。这次请求失败，不能据此认定容器进程已退出。

</details>

## 观察 7

```bash
ip link set bridge-port up
# 同一固定 client 再请求一次；请求前后读回同一 runc state
```

<details>
<summary>看实测输出与解释</summary>

```text
{
  "phase": "recovered",
  "runtimeStatus": "running",
  "sameProcess": true,
  "bridgePortUp": true,
  "client": {
    "exitCode": 0,
    "clientCapEff": "0000000000000000",
    "clientGid": 65534,
    "clientNoNewPrivs": "1",
    "clientUid": 65534,
    "connected": true,
    "httpStatus": 200,
    "response": {
      "capEff": "0000000000000000",
      "cgroupLimits": {
        "cpu.max": "100000 100000",
        "memory.max": "134217728",
        "memory.swap.max": "0",
        "pids.max": "32"
      },
      "cgroupReadOnly": true,
      "gid": 65534,
      "go": "go1.27.2",
      "marker": "copy-up-marker",
      "noNewPrivs": "1",
      "pid": 1,
      "ppid": 0,
      "rootReadOnly": true,
      "seccomp": "0",
      "uid": 65534
    }
  }
}
```

只恢复同一桥端口，再发送相同固定请求，客户端重新拿到 HTTP 200 和 copy-up-marker。sameProcess 继续比较宿主视角 PID，支持服务仍是原进程。容器内 pid=1 本身无法区分不同容器或不同进程，不能用它替代这项比较。

</details>

## 观察 8

```bash
runc --root "$STATE" kill "$ID" TERM
runc --root "$STATE" state "$ID"
runc --root "$STATE" delete --force "$ID"
runc --root "$STATE" list --format json
# 删除私有链路，卸载自有 overlay 与 lower
umount "$MERGED"
umount "$LOWER"
# 控制进程退出后另起会话独立回读
```

<details>
<summary>看实测输出与解释</summary>

```text
{
  "runtimeStatusBeforeStop": "running",
  "stoppedBeforeDelete": true,
  "deleteExitCode": 0,
  "stateAbsent": true,
  "runtimeListEmpty": true,
  "containerCgroupAbsent": true,
  "privateLinksOnlyLoopback": true,
  "overlayUnmounted": true,
  "lowerUnmounted": true,
  "phase": "cleanup",
  "aggregateCgroupAbsent": true,
  "hostOwnedMounts": 0,
  "directoryAbsent": true,
  "noLimitEvents": true,
  "memoryPeakBytes": 36724736,
  "hostNetworkLinksSame": true,
  "hostNetworkRoutesSame": true,
  "hostRootMountSame": true,
  "protectedServicesSame": true,
  "nodeConditionsSame": true,
  "protectedHttpSame": true
}
```

服务响应 TERM 后进入 stopped，deleteExitCode=0 且 runtimeListEmpty=true，随后私有链路只剩 lo，overlay 与 lower 均卸载。最终目录、父 cgroup 消失，宿主网络、根挂载和保护健康字段一致，来自控制进程退出后的另一次独立现场回读。回收成功要逐项核对，不能只看 delete 返回码。

</details>

## 适用边界

单样本使用一个自建固定服务和固定客户端，三次有界请求均在已验证的私有 netns 内，只对照桥端口 down/up。未测试跨节点、CNI、NAT 或真实业务。容器未启用 Seccomp 或 User Namespace，非 root、空能力、NoNewPrivs=1、只读根和自有 cgroup 不能证明不可信负载的完整隔离已验收。connected 表示本程序取得 HTTP 响应，httpStatus=0 表示未收到 HTTP 状态。服务进程的 wait 退出码未独立采集。

## 清理回读

服务状态变为 stopped。runc delete 的退出码是 0，再查独立运行目录，容器列表为空。私有网卡只剩 lo，overlay/lower 已卸载。另一次现场回读确认唯一目录、自有 cgroup 均不存在，宿主相关挂载数为 0，宿主网络、根挂载及保护健康字段与实验前一致。

[复现包的前提、预检、执行与清理](../../labs/linux/README.md)

## 关联阅读

- [运行标准：一个目录加一份 config.json，谁来跑都一样](oci-bundle.md)
- [runc 的一生：创建和启动，为什么是两件事](runc-life.md)
- [OverlayFS：很多容器怎样共用同一份文件](overlay-copy.md)
- [网桥：宿主机里的一台虚拟交换机](bridge-fdb.md)
- [Network Namespace 与 veth：给容器接出第一根网线](veth-pair.md)
- [把 root 拆开：容器里的 root 为什么改不了时间](capabilities.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
