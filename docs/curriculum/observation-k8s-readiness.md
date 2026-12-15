# 就绪数变化会重启容器吗

所有后端都不 Ready 时，Pod IP 直连是否必然失败？

实测日期：2026-12-15。环境：Kubernetes v1.34.10；containerd 1.7.29；Linux 5.14；cgroup v2；BusyBox 1.36.1；单节点测试集群

## 观察 1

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
  "phase": "targetport_fixed",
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

健康基线中两个后端均 Ready。

</details>

## 观察 2

```bash
kubectl -n "$NS" exec web-a -- rm /work/ready
kubectl -n "$NS" get pods -o json
kubectl -n "$NS" get service atlas-web -o json
kubectl -n "$NS" get endpointslices -l kubernetes.io/service-name=atlas-web -o json
kubectl -n "$NS" exec client -- wget -T 2 -q -O - "http://$SERVICE_IP:80/"
```

<details>
<summary>展开实测输出与解释</summary>

```text
{
  "phase": "readiness_one",
  "selector": {
    "app": "web"
  },
  "targetPort": 8080,
  "webPods": [
    {
      "name": "web-a",
      "phase": "Running",
      "ready": false,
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
          "ready": false,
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
  "available": 1,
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

只移除第一个后端的就绪标记。EndpointSlice 仍记录两个目标，但只有一个 ready=true；Service 返回仍就绪的 web-b。

</details>

## 观察 3

```bash
kubectl -n "$NS" exec web-b -- rm /work/ready
kubectl -n "$NS" get pods -o json
kubectl -n "$NS" get service atlas-web -o json
kubectl -n "$NS" get endpointslices -l kubernetes.io/service-name=atlas-web -o json
kubectl -n "$NS" exec client -- wget -T 2 -q -O - "http://$SERVICE_IP:80/"
```

<details>
<summary>展开实测输出与解释</summary>

```text
{
  "phase": "readiness_zero",
  "selector": {
    "app": "web"
  },
  "targetPort": 8080,
  "webPods": [
    {
      "name": "web-a",
      "phase": "Running",
      "ready": false,
      "restarts": 0
    },
    {
      "name": "web-b",
      "phase": "Running",
      "ready": false,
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
          "ready": false,
          "target": "web-a"
        },
        {
          "ready": false,
          "target": "web-b"
        }
      ]
    }
  ],
  "selected": 2,
  "available": 0,
  "request": {
    "rc": 1,
    "body": ""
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

再使第二个后端不就绪。可用端点为零，Service 请求失败；两个 Pod IP 8080 直连均成功，且 restartCount 仍为 0。

</details>

## 观察 4

```bash
kubectl -n "$NS" exec web-a -- touch /work/ready
kubectl -n "$NS" exec web-b -- touch /work/ready
kubectl -n "$NS" get pods -o json
kubectl -n "$NS" get service atlas-web -o json
kubectl -n "$NS" get endpointslices -l kubernetes.io/service-name=atlas-web -o json
kubectl -n "$NS" exec client -- wget -T 2 -q -O - "http://$SERVICE_IP:80/"
```

<details>
<summary>展开实测输出与解释</summary>

```text
{
  "phase": "readiness_fixed",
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
      "ready": false,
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

恢复标记后先读取的 Pod 列表有 1/2 Ready，随后读取的 EndpointSlice 有 2/2 可用端点，Service 请求已成功。各项来自依次执行的 API 请求，并非同一时刻快照；本组不据此判定差异原因或精确延迟，继续复查 Pod、端点和请求。

</details>

## 观察 5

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
  "phase": "final_healthy",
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

同一次试验后续 final\_healthy 观察再次读取 Pod、EndpointSlice 和请求：两份 Pod 均 Ready，2/2 端点可用，Service 返回 atlas-web-b。这次只读复查显示各项均恢复；各 API 仍分别采样，不将它们视为事务快照。

</details>

## 适用边界

2026-12-15 现场实测节选。真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略；命令以 $NS 和教学变量展示，省略显式 context、kubeconfig 及 resourceVersion 保护，完整执行以 lab.py 为准。输出为实际 JSON 的字段投影；浏览器参数修改产生的输出属于教学模拟。

## 清理回读

本次 Namespace、Pod、Service、自有 containerd task 和 cgroup 均确认归零；后续只读复核中本次全部尝试的 CRI sandbox/container 元数据也归零。节点 Ready=True，Memory/Disk/PID Pressure=False，既有服务 active。

[复现包的前提、预检、执行与清理](../../labs/kubernetes/README.md)

## 关联阅读

- [probes](probes.md)
- [probe-loop](probe-loop.md)
- [service-path](service-path.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
