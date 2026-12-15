# 没有节点能匹配的 Pod 如何恢复

Pending 表示容器已经启动后异常吗？

实测日期：2026-12-15。环境：Kubernetes v1.34.10；containerd 1.7.29；Linux 5.14；cgroup v2；BusyBox 1.36.1；单节点测试集群

## 观察 1

```bash
kubectl -n "$NS" get pod schedule-check -o json
```

<details>
<summary>展开实测输出与解释</summary>

```text
{
  "phase": "Running",
  "bound": true
}
```

无额外调度限制的健康样本已绑定并 Running。

</details>

## 观察 2

```bash
lab.py: delete_pod("schedule-check") → create(same_spec + unique_unmatched_nodeSelector)
kubectl -n "$NS" get pod schedule-check -o json
```

<details>
<summary>展开实测输出与解释</summary>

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

重建时只增加一个不存在的节点标签值。实际条件为 Unschedulable，没有绑定节点；没有修改任何节点标签。

</details>

## 观察 3

```bash
kubectl -n "$NS" get pods -o json
kubectl -n "$NS" get service atlas-web -o json
kubectl -n "$NS" get endpointslices -l kubernetes.io/service-name=atlas-web -o json
kubectl -n "$NS" exec client -- wget -T 2 -q -O - "http://$SERVICE_IP:80/"
```

<details>
<summary>展开实测输出与解释</summary>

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

单独的调度样本 Pending 时，两个 web 后端和 Service 仍正常。

</details>

## 观察 4

```bash
lab.py: delete_pod("schedule-check") → create(same_spec_without_nodeSelector)
kubectl -n "$NS" exec schedule-check -- wget -T 2 -q -O - "http://$SERVICE_IP:80/"
```

<details>
<summary>展开实测输出与解释</summary>

```text
{
  "phase": "Running",
  "bound": true,
  "rc": 0,
  "body": "atlas-web-a"
}
```

去掉该调度条件后重建。新 Pod 已绑定并 Running，随后从该 Pod 请求 Service 返回正确正文。

</details>

## 适用边界

2026-12-15 现场实测节选。真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略；命令以 $NS 和教学变量展示，省略显式 context、kubeconfig 及 resourceVersion 保护，完整执行以 lab.py 为准。输出为实际 JSON 的字段投影；浏览器参数修改产生的输出属于教学模拟。 调度字段使用重建对照，各阶段为不同 Pod UID；不是对已绑定 Pod 原地迁移。

## 清理回读

本次 Namespace、Pod、Service、自有 containerd task 和 cgroup 均确认归零；后续只读复核中本次全部尝试的 CRI sandbox/container 元数据也归零。节点 Ready=True，Memory/Disk/PID Pressure=False，既有服务 active。

[复现包的前提、预检、执行与清理](../../labs/kubernetes/README.md)

## 关联阅读

- [pending-fit](pending-fit.md)
- [scheduler](scheduler.md)
- [pod-journey](pod-journey.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
