<a id="podsandboxtask-与-cgroup-怎样对应"></a>

# 从 Pod UID 追到节点进程与限额

获得实验节点的只读权限后，怎样逐层核对 Pod、CRI sandbox、业务容器、task 和 cgroup 的身份？

[回放这组实测](https://hplistartagain.github.io/kube-atlas/#/labs/k8s-cri-task-cgroup/0) · [实测目录](README.md#实测回放)

实测日期：2026-12-15。环境：Kubernetes v1.34.10；containerd 1.7.29；Linux 5.14；cgroup v2；BusyBox 1.36.1；单节点测试集群

## 观察 1

```bash
kubectl -n "$NS" get pod web-a -o json
crictl --timeout 5s inspect "$OWN_CONTAINER_ID"
crictl --timeout 5s inspectp "$OWN_SANDBOX_ID"
```

<details>
<summary>看实测输出与解释</summary>

```text
{
  "containerState": "CONTAINER_RUNNING",
  "sandboxState": "SANDBOX_READY",
  "podUIDMatchesContainerLabel": true,
  "podUIDMatchesSandboxMetadata": true,
  "containerIDEqualsSandboxID": false
}
```

只从自建 web-a 的 API 记录取得容器 ID，再查对应 CRI 对象。podUIDMatchesContainerLabel 与 podUIDMatchesSandboxMetadata 均为 true，支持两条身份关联。containerIDEqualsSandboxID=false 提醒这里是两个对象，CONTAINER\_RUNNING 与 SANDBOX\_READY 也各描述自己的状态。

</details>

## 观察 2

```bash
ctr -n k8s.io tasks ls
读取本次容器 /proc/$OWN_PID/status 与父进程 cmdline
```

<details>
<summary>看实测输出与解释</summary>

```text
{
  "taskStatus": "RUNNING",
  "taskPIDEqualsContainerPID": true,
  "shimBinary": "containerd-shim-runc-v2",
  "shimArgumentMatchesSandboxID": true,
  "shimArgumentMatchesContainerID": false,
  "podContainerIDEqualsMatchedTaskID": true
}
```

这里只投影本次 task 行，并对照容器宿主 PID 与父进程。taskPIDEqualsContainerPID 和 podContainerIDEqualsMatchedTaskID 都为 true。父进程为 containerd-shim-runc-v2，本样本的 shim 参数匹配 sandbox ID 而非业务容器 ID，不能据此假定所有运行时都是一容器一 shim。

</details>

## 观察 3

```bash
读取本次容器 /proc/$OWN_PID/cgroup 与对应 cgroup v2 文件
```

<details>
<summary>看实测输出与解释</summary>

```text
{
  "hierarchy": "cgroup v2 / kubepods.slice / burstable Pod slice / container scope",
  "cpu.max": "10000 100000",
  "memory.max": "33554432",
  "pids.max": "1644765",
  "pids.current": "7"
}
```

沿 /proc 里记录的路径找到容器的 cgroup。cpu.max=10000 100000 对应 0.1 核，memory.max=33554432 对应 32 MiB。采样时这一层有 7 个任务，pids.max 读到 1644765。要判断整个 Pod 受哪一层限制，还要查上级 cgroup 和 kubelet 配置。

</details>

## 观察 4

```bash
lab.py: cleanup() → recheck own task and cgroup
```

<details>
<summary>看实测输出与解释</summary>

```text
{
  "ownTaskRemaining": 0,
  "ownCgroupRemaining": false,
  "allAttemptSandboxesRemaining": 0,
  "allAttemptContainerMetadataRemaining": 0
}
```

精确清理 Namespace 后，分别核对本次 task、cgroup，以及本次全部尝试的 CRI sandbox/container 元数据。四项残留值均为空或 0。task 消失与元数据消失分别有读数，后两项来自后续只读检查，不能只用 API 对象删除替代节点侧回读。

</details>

## 适用边界

这些字段节选自 2026-12-15 的现场实测 JSON，真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略。命令用 $NS 和教学变量展示，省略了显式 context、kubeconfig 及 resourceVersion 保护。复现须使用完整 lab.py，不能把节选当作执行脚本。浏览器修改参数后生成的输出属于教学模拟。此项只在实验所在节点获得授权后只读执行，普通集群实验不要求宿主权限。containerd metadata 未单独采集，CRI 返回 status.id 的显式比较也未单独归档，只展示已保存的关联关系。

## 清理回读

本次 Namespace、Pod、Service、自有 containerd task 和 cgroup 均已确认归零。后续只读复核另确认本次全部尝试的 CRI sandbox/container 元数据归零。节点 Ready=True，Memory/Disk/PID Pressure=False，既有服务为 active。

[复现包的前提、预检、执行与清理](../../labs/kubernetes/README.md)

## 关联阅读

- [业务容器重启了，Pod 的 IP 为什么没变？](cri-sandbox.md)
- [容器配置查得到，Task 列表里却没有它](shim-task.md)
- [机器明明有空闲 CPU，任务却在等配额](cpu-quota.md)
- [API 里的 Running Pod，在节点上是哪个进程](kubelet-sync.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
