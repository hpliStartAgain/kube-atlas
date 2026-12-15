# 服务仍回包，滚动发布却停住了

为什么用户请求成功，仍不能认定最新 Deployment 发布完成？

实测日期：2026-12-15。环境：单节点 Kubernetes v1.34.10；containerd 1.7.29；Linux 5.14；BusyBox 1.36.1；maxSurge=1，maxUnavailable=0，progressDeadlineSeconds=30

## 观察 1

```bash
rollout-lab.py: create → observe healthy (Deployment / ReplicaSet / Pod / EndpointSlice / client wget)
```

<details>
<summary>展开实测输出与解释</summary>

```text
{
  "phase": "healthy",
  "deployment": {
    "generation": 1,
    "observedGeneration": 1,
    "desired": 1,
    "replicas": 1,
    "updated": 1,
    "ready": 1,
    "available": 1,
    "conditions": [
      {
        "type": "Available",
        "status": "True",
        "reason": "MinimumReplicasAvailable",
        "lastUpdateTime": "2026-12-15T07:34:10Z",
        "lastTransitionTime": "2026-12-15T07:34:10Z"
      },
      {
        "type": "Progressing",
        "status": "True",
        "reason": "NewReplicaSetAvailable",
        "lastUpdateTime": "2026-12-15T07:34:10Z",
        "lastTransitionTime": "2026-12-15T07:34:08Z"
      }
    ]
  },
  "replicaSets": [
    {
      "ownerMatchesDeployment": true,
      "original": true,
      "probe": [
        "test",
        "-f",
        "/work/ready"
      ],
      "desired": 1,
      "replicas": 1,
      "ready": 1
    }
  ],
  "pods": [
    {
      "role": "original",
      "ownerMatches": true,
      "phase": "Running",
      "ready": true,
      "terminating": false,
      "restarts": 0
    },
    {
      "role": "client",
      "ownerMatches": true,
      "phase": "Running",
      "ready": true,
      "terminating": false,
      "restarts": 0
    }
  ],
  "endpointSlices": {
    "count": 1,
    "ready": 1,
    "ownerMatchesService": true,
    "endpoints": [
      {
        "podRole": "original",
        "ready": true,
        "targetKnownPod": true,
        "targetMatchesLivePod": true
      }
    ]
  },
  "request": {
    "rc": 0,
    "body": "atlas-rollout-ok"
  }
}
```

generation 与 observedGeneration 均为 1；原 ReplicaSet 有一个 Ready Pod，Service 的一个 Ready 端点返回预期正文。

</details>

## 观察 2

```bash
rollout-lab.py: JSON Patch readiness /work/ready → /work/not-ready; observe candidate_not_ready
```

<details>
<summary>展开实测输出与解释</summary>

```text
{
  "phase": "candidate_not_ready",
  "deployment": {
    "generation": 2,
    "observedGeneration": 2,
    "desired": 1,
    "replicas": 2,
    "updated": 1,
    "ready": 1,
    "available": 1,
    "conditions": [
      {
        "type": "Available",
        "status": "True",
        "reason": "MinimumReplicasAvailable",
        "lastUpdateTime": "2026-12-15T07:34:10Z",
        "lastTransitionTime": "2026-12-15T07:34:10Z"
      },
      {
        "type": "Progressing",
        "status": "True",
        "reason": "ReplicaSetUpdated",
        "lastUpdateTime": "2026-12-15T07:34:14Z",
        "lastTransitionTime": "2026-12-15T07:34:08Z"
      }
    ]
  },
  "replicaSets": [
    {
      "ownerMatchesDeployment": true,
      "original": true,
      "probe": [
        "test",
        "-f",
        "/work/ready"
      ],
      "desired": 1,
      "replicas": 1,
      "ready": 1
    },
    {
      "ownerMatchesDeployment": true,
      "original": false,
      "probe": [
        "test",
        "-f",
        "/work/not-ready"
      ],
      "desired": 1,
      "replicas": 1,
      "ready": 0
    }
  ],
  "pods": [
    {
      "role": "original",
      "ownerMatches": true,
      "phase": "Running",
      "ready": true,
      "terminating": false,
      "restarts": 0
    },
    {
      "role": "candidate",
      "ownerMatches": true,
      "phase": "Running",
      "ready": false,
      "terminating": false,
      "restarts": 0
    },
    {
      "role": "client",
      "ownerMatches": true,
      "phase": "Running",
      "ready": true,
      "terminating": false,
      "restarts": 0
    }
  ],
  "endpointSlices": {
    "count": 1,
    "ready": 1,
    "ownerMatchesService": true,
    "endpoints": [
      {
        "podRole": "original",
        "ready": true,
        "targetKnownPod": true,
        "targetMatchesLivePod": true
      },
      {
        "podRole": "candidate",
        "ready": false,
        "targetKnownPod": true,
        "targetMatchesLivePod": true
      }
    ]
  },
  "request": {
    "rc": 0,
    "body": "atlas-rollout-ok"
  }
}
```

API 更新已经被控制器观测。两个 ReplicaSet 的父对象相同；新版 Running、未 Ready，旧版仍 Ready 并继续提供请求。

</details>

## 观察 3

```bash
rollout-lab.py: wait for Progressing=False, reason=ProgressDeadlineExceeded; observe request
```

<details>
<summary>展开实测输出与解释</summary>

```text
{
  "phase": "progress_deadline_exceeded",
  "deployment": {
    "generation": 2,
    "observedGeneration": 2,
    "desired": 1,
    "replicas": 2,
    "updated": 1,
    "ready": 1,
    "available": 1,
    "conditions": [
      {
        "type": "Available",
        "status": "True",
        "reason": "MinimumReplicasAvailable",
        "lastUpdateTime": "2026-12-15T07:34:10Z",
        "lastTransitionTime": "2026-12-15T07:34:10Z"
      },
      {
        "type": "Progressing",
        "status": "False",
        "reason": "ProgressDeadlineExceeded",
        "lastUpdateTime": "2026-12-15T07:34:45Z",
        "lastTransitionTime": "2026-12-15T07:34:45Z"
      }
    ]
  },
  "replicaSets": [
    {
      "ownerMatchesDeployment": true,
      "original": true,
      "probe": [
        "test",
        "-f",
        "/work/ready"
      ],
      "desired": 1,
      "replicas": 1,
      "ready": 1
    },
    {
      "ownerMatchesDeployment": true,
      "original": false,
      "probe": [
        "test",
        "-f",
        "/work/not-ready"
      ],
      "desired": 1,
      "replicas": 1,
      "ready": 0
    }
  ],
  "pods": [
    {
      "role": "original",
      "ownerMatches": true,
      "phase": "Running",
      "ready": true,
      "terminating": false,
      "restarts": 0
    },
    {
      "role": "candidate",
      "ownerMatches": true,
      "phase": "Running",
      "ready": false,
      "terminating": false,
      "restarts": 0
    },
    {
      "role": "client",
      "ownerMatches": true,
      "phase": "Running",
      "ready": true,
      "terminating": false,
      "restarts": 0
    }
  ],
  "endpointSlices": {
    "count": 1,
    "ready": 1,
    "ownerMatchesService": true,
    "endpoints": [
      {
        "podRole": "original",
        "ready": true,
        "targetKnownPod": true,
        "targetMatchesLivePod": true
      },
      {
        "podRole": "candidate",
        "ready": false,
        "targetKnownPod": true,
        "targetMatchesLivePod": true
      }
    ]
  },
  "request": {
    "rc": 0,
    "body": "atlas-rollout-ok"
  }
}
```

取得 Progressing=False / ProgressDeadlineExceeded，同时 Available=True。generation=2 仍指向故障条件；Service 的 Ready 端点属于原副本，请求正文保持正确。

</details>

## 观察 4

```bash
rollout-lab.py: JSON Patch readiness /work/not-ready → /work/ready; observe recovered
```

<details>
<summary>展开实测输出与解释</summary>

```text
{
  "phase": "recovered",
  "deployment": {
    "generation": 3,
    "observedGeneration": 3,
    "desired": 1,
    "replicas": 1,
    "updated": 1,
    "ready": 1,
    "available": 1,
    "conditions": [
      {
        "type": "Available",
        "status": "True",
        "reason": "MinimumReplicasAvailable",
        "lastUpdateTime": "2026-12-15T07:34:10Z",
        "lastTransitionTime": "2026-12-15T07:34:10Z"
      },
      {
        "type": "Progressing",
        "status": "True",
        "reason": "NewReplicaSetAvailable",
        "lastUpdateTime": "2026-12-15T07:34:48Z",
        "lastTransitionTime": "2026-12-15T07:34:48Z"
      }
    ]
  },
  "replicaSets": [
    {
      "ownerMatchesDeployment": true,
      "original": true,
      "probe": [
        "test",
        "-f",
        "/work/ready"
      ],
      "desired": 1,
      "replicas": 1,
      "ready": 1
    },
    {
      "ownerMatchesDeployment": true,
      "original": false,
      "probe": [
        "test",
        "-f",
        "/work/not-ready"
      ],
      "desired": 0,
      "replicas": 0,
      "ready": 0
    }
  ],
  "pods": [
    {
      "role": "original",
      "ownerMatches": true,
      "phase": "Running",
      "ready": true,
      "terminating": false,
      "restarts": 0
    },
    {
      "role": "client",
      "ownerMatches": true,
      "phase": "Running",
      "ready": true,
      "terminating": false,
      "restarts": 0
    }
  ],
  "endpointSlices": {
    "count": 1,
    "ready": 1,
    "ownerMatchesService": true,
    "endpoints": [
      {
        "podRole": "original",
        "ready": true,
        "targetKnownPod": true,
        "targetMatchesLivePod": true
      }
    ]
  },
  "request": {
    "rc": 0,
    "body": "atlas-rollout-ok"
  }
}
```

显式恢复原探针引用后 generation=observedGeneration=3，原 ReplicaSet 被复用，故障 ReplicaSet 的期望与实际副本均为 0。最终一个 Ready 服务端和一个端点，请求再次成功。

</details>

## 观察 5

```bash
rollout-lab.py: verify ownership → inventory → delete exact Namespace → get --ignore-not-found; separate read-only runtime/health check
```

<details>
<summary>展开实测输出与解释</summary>

```text
{
  "namespaceRemaining": 0,
  "ownedWorkloadsRemaining": 0,
  "inventoryUnknownObjects": 0,
  "independentReadback": {
    "namespaceRemaining": 0,
    "ownedPodsRemaining": 0,
    "sandboxMetadataRemaining": 0,
    "sandboxReadyRemaining": 0,
    "sandboxStates": [],
    "containerMetadataRemaining": 0,
    "runningContainersRemaining": 0,
    "tasksRemaining": 0,
    "podCgroupsRemaining": 0,
    "nodeConditions": [
      {
        "NetworkUnavailable": "False",
        "MemoryPressure": "False",
        "DiskPressure": "False",
        "PIDPressure": "False",
        "Ready": "True"
      }
    ]
  }
}
```

删除前发现并核对 74 类 Namespace 资源，未知对象为 0。同步等待 Namespace 删除并回读不存在；另用独立连接核对运行时与健康。sandbox 元数据和运行对象分别计数。

</details>

## 适用边界

现场实测，单次 Deployment 探针引用对照。output 是实际 JSON 字段投影，省略随机名称、UID、节点与地址；original/candidate 由同一 Deployment 下真实 ownerReferences 相等关系映射。命令为完整脚本阶段的阅读缩写。保留 generation、observedGeneration、条件、数量、就绪、重启、owner 相等校验、EndpointSlice 目标相等校验、请求退出码与正文；未采集独立 HTTP 状态码。恢复原模板时复用了原 ReplicaSet。未验证新镜像发布、跨节点、第三方控制器或生产业务。首个准备 Namespace 在 Deployment server dry-run 拒绝后已回收，没有创建工作负载；正式对照仅一次。

## 清理回读

本次两个独占 Namespace 均已回读不存在；自有 Pod、运行容器、task 和 Pod cgroup 均为 0。回收步骤保留最终 CRI 元数据和运行状态计数。脚本正常与可处理异常会核对所有权后删除精确 Namespace；强制中断时按 rollout.md 的回执入口恢复核对。

[复现包的前提、预检、执行与清理](../../labs/kubernetes/README.md)

## 关联阅读

- [controllers](controllers.md)
- [rollout](rollout.md)
- [rollout-stuck](rollout-stuck.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
