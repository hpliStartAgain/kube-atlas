# 从 Linux 机制组装一个可访问的 runc 容器

当一个桥端口关闭时，为什么容器进程仍运行而请求失败，恢复哪个条件能重新读到原文件？

实测日期：2026-12-15。环境：RHEL 9.6；Linux 5.14.0-570.25.1.el9\_6.x86\_64，x86\_64；cgroup v2，ext4；runc 1.3.3（OCI spec 1.2.1），bundle ociVersion=1.2.0；util-linux 2.37.4，iproute2 6.11.0，Python 3.9.21；固定程序 Go 1.27.2。

## 观察 1

```bash
unshare --mount --net --propagation unchanged -- python3 container-lab.py --internal --run-id "$RUN_ID" --host-net "$HOST_NET" --host-mnt "$HOST_MNT"
# 验证实际 net/mnt Namespace 后
mount --make-rprivate /
```

<details>
<summary>展开实测输出与解释</summary>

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

先比较自身 net/mnt Namespace 与宿主句柄，并确认新网络只含 lo。只有检查通过才改变私有挂载传播或创建实验对象；父组限额先于工作负载生效。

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
<summary>展开实测输出与解释</summary>

```text
{
  "phase": "rootfs",
  "lowerMarker": "base-marker",
  "upperMarker": "copy-up-marker",
  "mergedMarker": "copy-up-marker",
  "lowerReadOnly": true
}
```

基础层只读绑定。修改 merged 触发 copy-up，lower 保持 base-marker，upper 和 merged 为 copy-up-marker。服务稍后只读取合并后的根。

</details>

## 观察 3

```bash
runc --root "$STATE" create --bundle "$BUNDLE" "$ID"
runc --root "$STATE" state "$ID"
# 读回新容器 Namespace 与其 cgroup 叶组限额
```

<details>
<summary>展开实测输出与解释</summary>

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

独立 OCI bundle 和 state root 创建新容器。Namespace 实际对照均不同，容器叶组的限额已读回；此时程序尚未 start。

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
<summary>展开实测输出与解释</summary>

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

客户端位于外层私有 netns，网桥只有一个自有 veth 桥端，对端进入容器 netns。两端均没有默认路由；拓扑字段来自实际桥成员和固定配置。

</details>

## 观察 5

```bash
runc --root "$STATE" start "$ID"
# 服务就绪后，在已验证的私有 netns 中以 UID/GID 65534 运行固定 client
command(["/proc/self/fd/%d" % fd, "client"], preexec_fn=bounded(group / "client", True), pass_fds=(fd,))
```

<details>
<summary>展开实测输出与解释</summary>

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

服务 start 后，非 root 固定客户端收到 HTTP 200 和同一 marker。响应同时读回 PID 1、UID/GID 65534、空有效能力、NNP、实际只读根和只读本容器 cgroup 文件。

</details>

## 观察 6

```bash
ip link set bridge-port down
# 同一固定 client 请求一次；请求前后读回同一 runc state
```

<details>
<summary>展开实测输出与解释</summary>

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

仅关闭自有桥端口。客户端退出码为 2，未收到 HTTP 响应（httpStatus=0），错误为连接超时；runc 仍 running，宿主视角 PID 与初始容器相同。

</details>

## 观察 7

```bash
ip link set bridge-port up
# 同一固定 client 再请求一次；请求前后读回同一 runc state
```

<details>
<summary>展开实测输出与解释</summary>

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

只恢复同一桥端口，HTTP 200 与原 marker 恢复。sameProcess 对比宿主视角 PID，避免把不同容器都显示 PID 1 当作同一进程。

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
<summary>展开实测输出与解释</summary>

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

服务响应 TERM 后进入 stopped，delete 成功且独立 list 为空；私有链路、overlay 和 lower 都回收。最终目录与 cgroup 消失、宿主保护状态一致来自另一次独立现场回读。

</details>

## 适用边界

单样本、一个自建固定服务及固定客户端；三次有界请求都在已验证的私有 netns。仅桥端口 down/up 的单变量对照，没有跨节点、CNI、NAT 或真实业务。容器未启用 Seccomp 或 User Namespace；非 root、空能力、NNP、只读根与自有 cgroup 不代表已验收不可信负载的完整隔离。connected 表示本程序取得 HTTP 响应；httpStatus=0 表示未收到 HTTP 状态。未独立采集服务进程 wait 退出码。

## 清理回读

服务 stopped、runc delete rc0、独立 runtime list 为空，私有网卡只剩 lo，overlay/lower 均卸载。另一次现场回读确认唯一目录和自有 cgroup 不存在、宿主相关挂载为 0，宿主网络/根挂载及保护健康字段一致。

[复现包的前提、预检、执行与清理](../../labs/linux/README.md)

## 关联阅读

- [oci-bundle](oci-bundle.md)
- [runc-life](runc-life.md)
- [overlay-copy](overlay-copy.md)
- [bridge-fdb](bridge-fdb.md)
- [veth-pair](veth-pair.md)
- [capabilities](capabilities.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
