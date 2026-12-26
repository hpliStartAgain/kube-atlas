<a id="两个-ready-端点为何仍无法提供请求"></a>

# 端点 Ready，还要对照目标端口

两个后端都有 Ready 端点时，怎样用 Service 端口、EndpointSlice 端口和 Pod IP 直连继续判断？

[回放这组实测](https://hplistartagain.github.io/kube-atlas/#/labs/k8s-service-targetport/0) · [实测目录](README.md#实测回放)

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

本组沿用上一组修复后的 selector\_fixed 状态。selector 为 app=web，targetPort 与 EndpointSlice 端口均为 8080，两个端点 Ready，Service 和两条直连都返回正文。先确认这份基线，才能判断接下来只改端口带来的差别。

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
<summary>看实测输出与解释</summary>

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

只把 targetPort 改为 80，EndpointSlice 的端口也随之变成 80，两个目标仍然 ready=true。request 变成 rc=1、空正文，direct 中两个 Pod 的 8080 直连却继续成功。Ready 说明就绪条件成立，没有保证 Service 配出的目标端口能提供请求。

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

恢复 targetPort=8080 后，EndpointSlice 端口重新为 8080。相同客户端本次收到 atlas-web-b，rc=0，说明这次经 Service 的请求恢复。端点选择和端口配置仍要分别检查，返回的后端无需与前一次恰好相同。

</details>

## 适用边界

这些字段节选自 2026-12-15 的现场实测 JSON，真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略。命令用 $NS 和教学变量展示，省略了显式 context、kubeconfig 及 resourceVersion 保护。复现须使用完整 lab.py，不能把节选当作执行脚本。浏览器修改参数后生成的输出属于教学模拟。

## 清理回读

本次 Namespace、Pod、Service、自有 containerd task 和 cgroup 均已确认归零。后续只读复核另确认本次全部尝试的 CRI sandbox/container 元数据归零。节点 Ready=True，Memory/Disk/PID Pressure=False，既有服务为 active。

[复现包的前提、预检、执行与清理](../../labs/kubernetes/README.md)

## 关联阅读

- [两个 Pod 都是 Ready，为什么首页还打不开？](service-selector.md)
- [Service：给一群会变的 Pod 一个不变的地址](service-path.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
