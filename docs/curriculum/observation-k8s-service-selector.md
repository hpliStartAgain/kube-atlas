# Service 选择条件改变时，端点和请求如何变化

Pod 全部 Ready，Service 为什么仍然失败？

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
  "phase": "healthy",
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

健康基线：app=web 匹配两个后端，targetPort=8080，请求返回正文。

</details>

## 观察 2

```bash
kubectl -n "$NS" patch service atlas-web --type=merge -p '{"spec":{"selector":{"app":"api"}}}'
kubectl -n "$NS" get pods -o json
kubectl -n "$NS" get service atlas-web -o json
kubectl -n "$NS" get endpointslices -l kubernetes.io/service-name=atlas-web -o json
kubectl -n "$NS" exec client -- wget -T 2 -q -O - "http://$SERVICE_IP:80/"
```

<details>
<summary>展开实测输出与解释</summary>

```text
{
  "phase": "selector_fault",
  "selector": {
    "app": "api"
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
      "ports": null,
      "endpoints": []
    }
  ],
  "selected": 0,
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

仅 selector 改为 app=api。Pod 仍 Ready，直连返回各自正文；端点归零且 Service 请求失败，rc=1。

</details>

## 观察 3

```bash
kubectl -n "$NS" patch service atlas-web --type=merge -p '{"spec":{"selector":{"app":"web"}}}'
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

修回 app=web 后重新采证：两个 Ready 端点恢复，Service 再次返回正文。

</details>

## 观察 4

```bash
lab.py: cleanup() → get namespace --ignore-not-found
```

<details>
<summary>展开实测输出与解释</summary>

```text
{
  "namespaceRemaining": 0,
  "podsRemaining": 0,
  "servicesRemaining": 0
}
```

核对 Namespace 与对象 UID 后精确清理；再次查询为空。

</details>

## 适用边界

2026-12-15 现场实测节选。真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略；命令以 $NS 和教学变量展示，省略显式 context、kubeconfig 及 resourceVersion 保护，完整执行以 lab.py 为准。输出为实际 JSON 的字段投影；浏览器参数修改产生的输出属于教学模拟。

## 清理回读

本次 Namespace、Pod、Service、自有 containerd task 和 cgroup 均确认归零；后续只读复核中本次全部尝试的 CRI sandbox/container 元数据也归零。节点 Ready=True，Memory/Disk/PID Pressure=False，既有服务 active。

[复现包的前提、预检、执行与清理](../../labs/kubernetes/README.md)

## 关联阅读

- [service-selector](service-selector.md)
- [service-path](service-path.md)
- [controllers](controllers.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
