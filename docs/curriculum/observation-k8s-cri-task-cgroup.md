# Pod、sandbox、task 与 cgroup 怎样对应

一个 Pod 的 API 身份如何关联到节点上的进程与资源限制？

实测日期：2026-12-15。环境：Kubernetes v1.34.10；containerd 1.7.29；Linux 5.14；cgroup v2；BusyBox 1.36.1；单节点测试集群

## 观察 1

```bash
kubectl -n "$NS" get pod web-a -o json
crictl --timeout 5s inspect "$OWN_CONTAINER_ID"
crictl --timeout 5s inspectp "$OWN_SANDBOX_ID"
```

<details>
<summary>展开实测输出与解释</summary>

```text
{
  "containerState": "CONTAINER_RUNNING",
  "sandboxState": "SANDBOX_READY",
  "podUIDMatchesContainerLabel": true,
  "podUIDMatchesSandboxMetadata": true,
  "containerIDEqualsSandboxID": false
}
```

先从自建 Pod 得到容器 ID，再核对 CRI 标签中的 Pod UID。sandbox 和业务容器是不同对象。

</details>

## 观察 2

```bash
ctr -n k8s.io tasks ls
读取本次容器 /proc/$OWN_PID/status 与父进程 cmdline
```

<details>
<summary>展开实测输出与解释</summary>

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

仅投影本次 task 行。本样本父 shim 使用 sandbox ID，task PID 与容器宿主 PID 一致；不据此推广所有运行时。

</details>

## 观察 3

```bash
读取本次容器 /proc/$OWN_PID/cgroup 与对应 cgroup v2 文件
```

<details>
<summary>展开实测输出与解释</summary>

```text
{
  "hierarchy": "cgroup v2 / kubepods.slice / burstable Pod slice / container scope",
  "cpu.max": "10000 100000",
  "memory.max": "33554432",
  "pids.max": "1644765",
  "pids.current": "7"
}
```

10000/100000 表示该容器 CPU 配额为 0.1 核，33554432 字节为 32 MiB。pids.max 为节点继承值；实验没有施加 64 PID 限额。

</details>

## 观察 4

```bash
lab.py: cleanup() → recheck own task and cgroup
```

<details>
<summary>展开实测输出与解释</summary>

```text
{
  "ownTaskRemaining": 0,
  "ownCgroupRemaining": false,
  "allAttemptSandboxesRemaining": 0,
  "allAttemptContainerMetadataRemaining": 0
}
```

Namespace 精确清理后，本次 task、cgroup 和后续只读检查的 CRI 元数据均归零。

</details>

## 适用边界

2026-12-15 现场实测节选。真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略；命令以 $NS 和教学变量展示，省略显式 context、kubeconfig 及 resourceVersion 保护，完整执行以 lab.py 为准。输出为实际 JSON 的字段投影；浏览器参数修改产生的输出属于教学模拟。 此项仅在实验所在节点获得授权后只读执行；普通集群实验不要求宿主权限。 containerd metadata 未单独采集，CRI 返回 status.id 的显式比较未单独归档；只展示已保存的关联关系。

## 清理回读

本次 Namespace、Pod、Service、自有 containerd task 和 cgroup 均确认归零；后续只读复核中本次全部尝试的 CRI sandbox/container 元数据也归零。节点 Ready=True，Memory/Disk/PID Pressure=False，既有服务 active。

[复现包的前提、预检、执行与清理](../../labs/kubernetes/README.md)

## 关联阅读

- [cri-sandbox](cri-sandbox.md)
- [shim-task](shim-task.md)
- [cpu-quota](cpu-quota.md)
- [kubelet-sync](kubelet-sync.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
