# 两个 Ready 端点为何仍无法提供请求

EndpointSlice 中有两个 Ready 后端，能否据此排除端口错误？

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
  "phase": "selector_fixed",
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
    "body": "atlas-web-a"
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

端口故障前沿用已经恢复的健康状态。

</details>

## 观察 2

```bash
kubectl -n "$NS" patch service atlas-web --type=merge -p '{"spec":{"ports":[{"port":80,"targetPort":80}]}}'
kubectl -n "$NS" get pods -o json
kubectl -n "$NS" get service atlas-web -o json
kubectl -n "$NS" get endpointslices -l kubernetes.io/service-name=atlas-web -o json
kubectl -n "$NS" exec client -- wget -T 2 -q -O - "http://$SERVICE_IP:80/"
```

<details>
<summary>展开实测输出与解释</summary>

```text
{
  "phase": "targetport_fault",
  "selector": {
    "app": "web"
  },
  "targetPort": 80,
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
          "port": 80,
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

只改 targetPort=80。EndpointSlice 端口相应为 80，两个端点仍 Ready；服务请求失败，而直连 Pod 8080 仍返回正文。

</details>

## 观察 3

```bash
kubectl -n "$NS" patch service atlas-web --type=merge -p '{"spec":{"ports":[{"port":80,"targetPort":8080}]}}'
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

修回 8080 后从相同客户端重新请求，返回 atlas-web-b。

</details>

## 适用边界

2026-12-15 现场实测节选。真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略；命令以 $NS 和教学变量展示，省略显式 context、kubeconfig 及 resourceVersion 保护，完整执行以 lab.py 为准。输出为实际 JSON 的字段投影；浏览器参数修改产生的输出属于教学模拟。

## 清理回读

本次 Namespace、Pod、Service、自有 containerd task 和 cgroup 均确认归零；后续只读复核中本次全部尝试的 CRI sandbox/container 元数据也归零。节点 Ready=True，Memory/Disk/PID Pressure=False，既有服务 active。

[复现包的前提、预检、执行与清理](../../labs/kubernetes/README.md)

## 关联阅读

- [service-selector](service-selector.md)
- [service-path](service-path.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
