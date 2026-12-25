<a id="没有节点能匹配的-pod-如何恢复"></a>

# Pending 时，先确认 Pod 绑定了吗

给新 Pod 加入无法匹配的 nodeSelector 后，怎样区分尚未调度、容器异常和其他服务受影响？

[回放这组实测](https://hplistartagain.github.io/kube-atlas/#/labs/k8s-pending-selector/0) · [实测目录](README.md#实测回放)

实测日期：2026-12-15。环境：Kubernetes v1.34.10；containerd 1.7.29；Linux 5.14；cgroup v2；BusyBox 1.36.1；单节点测试集群

## 观察 1

```bash
kubectl -n "$NS" get pod schedule-check -o json
```

<details>
<summary>看实测输出与解释</summary>

```text
{
  "phase": "Running",
  "bound": true
}
```

先看无额外调度条件的 schedule-check：phase=Running、bound=true。它提供后续重建对照的健康状态。这里先确认绑定与运行，尚未用这份读数证明该 Pod 的 Service 请求结果。

</details>

## 观察 2

```bash
lab.py: delete_pod("schedule-check") → create(same_spec + unique_unmatched_nodeSelector)
kubectl -n "$NS" get pod schedule-check -o json
```

<details>
<summary>看实测输出与解释</summary>

```text
{
  "phase": "Pending",
  "bound": false,
  "condition": {
    "message": "0/1 nodes are available: 1 node(s) didn't match Pod's node affinity/selector. no new claims to deallocate, preemption: 0/1 nodes are available: 1 Preemption is not helpful for scheduling.",
    "reason": "Unschedulable",
    "status": "False",
    "type": "PodScheduled"
  }
}
```

脚本删除并重建 schedule-check，只增加一个不存在的节点标签值。此时 phase=Pending、bound=false，PodScheduled=False 的 reason 为 Unschedulable，message 明确指出节点亲和或 selector 不匹配。记录支持尚未绑定节点，没有修改节点标签，也不是把已绑定的 Pod 原地迁移。

</details>

## 观察 3

```bash
kubectl -n "$NS" get pods -o json
kubectl -n "$NS" get service atlas-web -o json
kubectl -n "$NS" get endpointslices -l kubernetes.io/service-name=atlas-web -o json
kubectl -n "$NS" exec client -- wget -T 2 -q -O - "http://$SERVICE_IP:80/"
```

<details>
<summary>看实测输出与解释</summary>

```text
{
  "phase": "pending_unrelated_service",
  "selector": {
    "app": "web"
  },
  "targetPort": 8080,
  "webPods": [
    {
      "name": "web-a",
      "phase": "Running",
      "ready": true,
      "restarts": 0
    },
    {
      "name": "web-b",
      "phase": "Running",
      "ready": true,
      "restarts": 0
    }
  ],
  "slices": [
    {
      "ports": [
        {
          "name": "",
          "port": 8080,
          "protocol": "TCP"
        }
      ],
      "endpoints": [
        {
          "ready": true,
          "target": "web-a"
        },
        {
          "ready": true,
          "target": "web-b"
        }
      ]
    }
  ],
  "selected": 2,
  "available": 2,
  "request": {
    "rc": 0,
    "body": "atlas-web-b"
  },
  "direct": {
    "web-a": {
      "rc": 0,
      "body": "atlas-web-a"
    },
    "web-b": {
      "rc": 0,
      "body": "atlas-web-b"
    }
  }
}
```

再看与调度样本分开的两个 web 后端。它们仍 Ready，两个端点可用，Service 返回 atlas-web-b。一个对照 Pod Pending 没有使本次 web 服务同时失败，影响范围要按各自对象和请求分别确认。

</details>

## 观察 4

```bash
lab.py: delete_pod("schedule-check") → create(same_spec_without_nodeSelector)
kubectl -n "$NS" exec schedule-check -- wget -T 2 -q -O - "http://$SERVICE_IP:80/"
```

<details>
<summary>看实测输出与解释</summary>

```text
{
  "phase": "Running",
  "bound": true,
  "rc": 0,
  "body": "atlas-web-a"
}
```

移除新增的 nodeSelector 后再重建，得到不同 UID 的新 Pod。phase=Running、bound=true 表示它已绑定运行，随后从该 Pod 发出的请求 rc=0、正文为 atlas-web-a，另行确认了这次 Service 访问。

</details>

## 适用边界

这些字段节选自 2026-12-15 的现场实测 JSON，真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略。命令用 $NS 和教学变量展示，省略了显式 context、kubeconfig 及 resourceVersion 保护。复现须使用完整 lab.py，不能把节选当作执行脚本。浏览器修改参数后生成的输出属于教学模拟。调度对照通过重建完成，各阶段的 Pod UID 不同，没有对已绑定 Pod 进行原地迁移。

## 清理回读

本次 Namespace、Pod、Service、自有 containerd task 和 cgroup 均已确认归零。后续只读复核另确认本次全部尝试的 CRI sandbox/container 元数据归零。节点 Ready=True，Memory/Disk/PID Pressure=False，既有服务为 active。

[复现包的前提、预检、执行与清理](../../labs/kubernetes/README.md)

## 关联阅读

- [内存还空着一大半，扩出来的副本却排不上](pending-fit.md)
- [Pod 一直 Pending，先看它绑没绑上节点](scheduler.md)
- [apply 成功后，Pod 还在等谁？](pod-journey.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
