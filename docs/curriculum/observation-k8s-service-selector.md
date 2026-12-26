<a id="service-选择条件改变时端点和请求如何变化"></a>

# 两个 Pod 都 Ready，再看 Service 选中了谁

后端仍在运行时，改变 Service selector 会怎样影响端点与同一客户端的请求？

[回放这组实测](https://hplistartagain.github.io/kube-atlas/#/labs/k8s-service-selector/0) · [实测目录](README.md#实测回放)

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

先留住健康基线：selector 为 app=web，targetPort 为 8080，两个 webPods 都是 Running、ready=true、restarts=0。slices 中两个目标也都 ready=true。最后单独读 request 的 rc=0 和 atlas-web-a，确认本次通过 Service 收到了预期正文，direct 则记录两条直连结果。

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
<summary>看实测输出与解释</summary>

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

本步只把 selector 改为 app=api。先对照 webPods，两个后端仍 Ready 且没有重启，direct 也仍能取到各自正文。再看 slices 的空 endpoints、selected=0 和 available=0，Service 请求此时 rc=1、正文为空。这些读数把未选中后端与后端退出区分开，EndpointSlice 本身不是转发请求的设备。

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
<summary>看实测输出与解释</summary>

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

把 selector 改回 app=web 后重新读取配置、Pod、端点和请求。两个 Ready 端点恢复，request 的 rc 再次为 0，正文为 atlas-web-a。恢复判断依赖新的端点与请求读数，不能只看 patch 是否成功。

</details>

## 观察 4

```bash
lab.py: cleanup() → get namespace --ignore-not-found
```

<details>
<summary>看实测输出与解释</summary>

```text
{
  "namespaceRemaining": 0,
  "podsRemaining": 0,
  "servicesRemaining": 0
}
```

清理前先核对本次 Namespace 与对象 UID，再精确删除。namespaceRemaining、podsRemaining、servicesRemaining 都为 0，是删除后再次查询的结果。节点侧 task、cgroup 与 CRI 元数据另有后续只读复核。

</details>

## 适用边界

这些字段节选自 2026-12-15 的现场实测 JSON，真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略。命令用 $NS 和教学变量展示，省略了显式 context、kubeconfig 及 resourceVersion 保护。复现须使用完整 lab.py，不能把节选当作执行脚本。浏览器修改参数后生成的输出属于教学模拟。

## 清理回读

本次 Namespace、Pod、Service、自有 containerd task 和 cgroup 均已确认归零。后续只读复核另确认本次全部尝试的 CRI sandbox/container 元数据归零。节点 Ready=True，Memory/Disk/PID Pressure=False，既有服务为 active。

[复现包的前提、预检、执行与清理](../../labs/kubernetes/README.md)

## 关联阅读

- [两个 Pod 都是 Ready，为什么首页还打不开？](service-selector.md)
- [Service：给一群会变的 Pod 一个不变的地址](service-path.md)
- [控制循环：看一眼，补一点，再看一眼](controllers.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
