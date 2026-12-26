<a id="服务仍回包滚动发布却停住了"></a>

# 请求成功了，最新发布完成了吗

单副本 Deployment 更新探针引用后，哪些字段分别证明控制器看到了更新、候选已就绪和用户请求成功？

[回放这组实测](https://hplistartagain.github.io/kube-atlas/#/labs/k8s-rollout-stall/0) · [实测目录](README.md#实测回放)

实测日期：2026-12-15。环境：单节点 Kubernetes v1.34.10；containerd 1.7.29；Linux 5.14；BusyBox 1.36.1；maxSurge=1，maxUnavailable=0，progressDeadlineSeconds=30

## 观察 1

```bash
rollout-lab.py: create → observe healthy (Deployment / ReplicaSet / Pod / EndpointSlice / client wget)
```

<details>
<summary>看实测输出与解释</summary>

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

先确认 generation 和 observedGeneration 都为 1，再看 desired、replicas、updated、ready、available 均为 1。原 ReplicaSet 拥有一个 Ready Pod，EndpointSlice 的目标也核对到该 Pod。request 的 rc=0 和 atlas-rollout-ok 是单独的请求证据，不是从就绪状态推算出来的。

</details>

## 观察 2

```bash
rollout-lab.py: JSON Patch readiness /work/ready → /work/not-ready; observe candidate_not_ready
```

<details>
<summary>看实测输出与解释</summary>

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

探针引用改变后，generation 与 observedGeneration 均为 2，控制器已经看到了更新。replicas=2 中只有一个 updated，两个 ReplicaSet 的 owner 都匹配本次 Deployment。候选 Running 但未 Ready，原副本仍 Ready，EndpointSlice 的可用目标属于原副本，所以请求仍返回正确正文。控制器观测到更新不表示候选已可用。

</details>

## 观察 3

```bash
rollout-lab.py: wait for Progressing=False, reason=ProgressDeadlineExceeded; observe request
```

<details>
<summary>看实测输出与解释</summary>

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

本次确实采到 Progressing=False、reason=ProgressDeadlineExceeded，同时 Available=True。generation 仍为 2，候选仍未 Ready，原副本继续提供可用端点并返回正文。这几个字段回答发布进度与最低可用性两个问题，单次请求成功不能证明最新发布完成，也不能把进度超限当作自动恢复。

</details>

## 观察 4

```bash
rollout-lab.py: JSON Patch readiness /work/not-ready → /work/ready; observe recovered
```

<details>
<summary>看实测输出与解释</summary>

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

脚本显式恢复原探针引用后，generation=observedGeneration=3，期望、总副本、updated、ready、available 都为 1。原 ReplicaSet 被复用，故障 ReplicaSet 的期望与实际副本均降为 0。最终一个 Ready 服务端对应一个 Ready 端点，请求再次返回预期正文，发布状态和请求结果分别得到验证。

</details>

## 观察 5

```bash
rollout-lab.py: verify ownership → inventory → delete exact Namespace → get --ignore-not-found; separate read-only runtime/health check
```

<details>
<summary>看实测输出与解释</summary>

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

删除前的独立清单共检查了 74 类命名空间级资源。这里节选了检查结果，inventoryUnknownObjects=0 表示没有发现归属不明的对象。脚本随后只删除本次实验创建的 Namespace，并等到查询确认它已不存在。independentReadback 来自另一条独立连接，另查 sandbox 元数据、运行容器、task、Pod cgroup 与节点健康。sandboxMetadataRemaining 和 sandboxReadyRemaining 分开计数，不能把仅无运行对象当作元数据已清空。

</details>

## 适用边界

这是一次 Deployment 探针引用的现场对照。output 保留实际 JSON 的 generation、observedGeneration、条件、数量、就绪、重启、owner 相等校验、EndpointSlice 目标相等校验、请求退出码与正文，省略随机名称、UID、节点和地址。original/candidate 按同一 Deployment 下真实 ownerReferences 的相等关系映射，命令只是完整脚本阶段的阅读缩写。请求未独立采集 HTTP 状态码。恢复原模板时复用了原 ReplicaSet，未验证新镜像发布、跨节点、第三方控制器或生产业务。首个准备 Namespace 在 Deployment server dry-run 被拒绝后已回收，未创建工作负载，正式对照只有一次。

## 清理回读

本次两个独占 Namespace 均已回读不存在，自有 Pod、运行容器、task 和 Pod cgroup 均为 0。最终 CRI 元数据与运行状态分别计数。脚本正常结束或遇可处理异常时，核对所有权后删除精确 Namespace。强制中断后须按 rollout.md 的回执入口恢复核对。

[复现包的前提、预检、执行与清理](../../labs/kubernetes/README.md)

## 关联阅读

- [控制循环：看一眼，补一点，再看一眼](controllers.md)
- [滚动发布：新旧交替，不丢请求，坏版本停在半路](rollout.md)
- [发布等了 18 分钟，线上还是旧版本](rollout-stuck.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
