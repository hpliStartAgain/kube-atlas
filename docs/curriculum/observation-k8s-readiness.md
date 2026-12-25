<a id="就绪数变化会重启容器吗"></a>

# 不 Ready 的 Pod，直连还能回包吗

只改变就绪标记，Pod 状态、EndpointSlice 的 ready 条件与请求结果会怎样分开变化？

[回放这组实测](https://hplistartagain.github.io/kube-atlas/#/labs/k8s-readiness/0) · [实测目录](README.md#实测回放)

实测日期：2026-12-15。环境：Kubernetes v1.34.10；containerd 1.7.29；Linux 5.14；cgroup v2；BusyBox 1.36.1；单节点测试集群

## 观察 1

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

先读两个后端的 phase、ready 与 restarts，再读 EndpointSlice。此时 Pod 均 Running 且 Ready，没有重启，selected=2、available=2。request 的 rc=0 与 atlas-web-b 记录了健康请求，direct 也分别返回两个后端的正文。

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
<summary>看实测输出与解释</summary>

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

只删除 web-a 的 /work/ready。web-a 仍 Running、restarts=0，但 ready=false。EndpointSlice 仍记录两个目标，其中只有 web-b 为 ready=true，所以 selected 仍为 2，available 降为 1。这次 Service 返回 atlas-web-b，web-a 的直连仍成功。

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
<summary>看实测输出与解释</summary>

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

再删除 web-b 的就绪标记。两个 Pod 都仍 Running，restarts 也仍为 0，EndpointSlice 的两个 ready 条件却都变成 false。available=0 时 Service 请求 rc=1，但两条 Pod IP 8080 直连仍能返回正文。本例的 readiness 变化没有重启 HTTP 进程。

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
<summary>看实测输出与解释</summary>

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

恢复两份标记后，先读到的 Pod 列表只有一个 Ready，后读到的 EndpointSlice 却有两个 Ready 端点，Service 也已返回正文。它们来自依次执行的 API 请求，不是同一时刻的快照。这组差异不能确定原因或精确延迟，下一步继续读 Pod、端点和请求。

</details>

## 观察 5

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

后续 final\_healthy 再次取证，两份 Pod 均 Ready，selected=2、available=2，Service 返回 atlas-web-b。这次复查支持各项均已恢复。各 API 仍是分别采样，不能把这份记录当成事务快照，也不能倒推前一步差异的具体原因。

</details>

## 适用边界

这些字段节选自 2026-12-15 的现场实测 JSON，真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略。命令用 $NS 和教学变量展示，省略了显式 context、kubeconfig 及 resourceVersion 保护。复现须使用完整 lab.py，不能把节选当作执行脚本。浏览器修改参数后生成的输出属于教学模拟。

## 清理回读

本次 Namespace、Pod、Service、自有 containerd task 和 cgroup 均已确认归零。后续只读复核另确认本次全部尝试的 CRI sandbox/container 元数据归零。节点 Ready=True，Memory/Disk/PID Pressure=False，既有服务为 active。

[复现包的前提、预检、执行与清理](../../labs/kubernetes/README.md)

## 关联阅读

- [删掉一个 ready 文件，哪些状态会跟着变](probes.md)
- [发布 3.8.0 后，订单服务一直在重启](probe-loop.md)
- [Pod 都好好的，经 Service 就是连不上](service-path.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
