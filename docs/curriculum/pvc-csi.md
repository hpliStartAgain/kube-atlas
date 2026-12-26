# 持久卷与 CSI：让存储脱离单台机器

<a id="pvc-与-csi"></a>
<a id="步骤-1读-storageclass-与-pvc-状态"></a>
<a id="步骤-2创建消费者-pod观察供应与绑定"></a>
<a id="步骤-3区分-attach-与-mount"></a>
<a id="步骤-4读写验证与保护-finalizer"></a>
<a id="步骤-5认清回收策略的数据边界"></a>
<a id="pvc-生命周期四个阶段与各自的控制器"></a>
<a id="存储排障分层与常见反例"></a>

第七部分 配置、数据与变更

归 Pod 和归节点的目录都撑不住跨机重建。三层存储对象为什么拆开，从写申请到容器里出现 /data 要经过哪四步，手滑删掉 PVC 又会发生什么？

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/pvc-csi) · 约 29 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课我们亲眼看到，容器可写层熬不过重启，emptyDir 熬不过 Pod 重建，hostPath 换台机器就看不见旧数据。

真正要长期保存的业务数据，必须放在独立于 Pod 和单台节点之外的存储系统里，比如云盘、分布式块存储或网络文件系统。

但这立刻带来一个分工问题。写业务应用的工程师通常只关心「我要一块 1Gi、能读写的盘」，他不应该在应用 YAML 里写死某家云厂商的磁盘型号、可用区和接口密钥。

如果写死了，同一份清单换到测试集群或者另一朵云上就跑不起来。

Kubernetes 把这件事拆成三层对象：

- 持久卷申请（PersistentVolumeClaim，简称 PVC）：应用开发者写的「需求单」，只提容量、读写模式和想要的磁盘档次；
- 存储类（StorageClass）：集群管理员写的「供货目录」，规定某一档次找哪个存储驱动、按什么规则造盘、删掉申请后怎么处理盘；
- 持久卷（PersistentVolume，简称 PV）：真正造出来的那块盘在集群里的「登记卡」，记录它归哪张申请、由哪个驱动管、在后端存储里的编号是什么。

本课我们用一个官方教学驱动 `csi-driver-host-path`（v1.18.0）跑完十一个实验。

先说清边界：这个教学驱动的底层「盘」其实是 node-2 上的目录 `/var/lib/csi-hostpath-data`，生产环境不要这样存数据；但它在集群里走的是一套完整的标准 CSI 接口流程，每一步和真实云盘一样。

另外，集群事件里的时间是 UTC，加 8 小时才是北京时间（例如 18:36:57 对应 02:36:57）。下面前十个实验操作的是同一张 PVC 和同一块盘。

## 只交申请没有人供货，以及装上 CSI 驱动

先看没有 StorageClass 和驱动时，直接提交一张 1Gi、读写模式为 ReadWriteOnce、点名要 `lab-disk` 的 PVC 会怎样：

```console
[node-1]$ cat pvc.yaml; kubectl apply -f pvc.yaml; sleep 2; kubectl get pvc; kubectl get events -o custom-columns=内容:.message | tail -1; kubectl get sc
apiVersion: v1
kind: PersistentVolumeClaim
metadata: {name: notes, namespace: demo}
spec:
  storageClassName: lab-disk
  accessModes: [ReadWriteOnce]
  resources: {requests: {storage: 1Gi}}
persistentvolumeclaim/notes created
NAME    STATUS    VOLUME   CAPACITY   ACCESS MODES   STORAGECLASS   VOLUMEATTRIBUTESCLASS   AGE
notes   Pending                                      lab-disk       <unset>                 2s
storageclass.storage.k8s.io "lab-disk" not found
No resources found
```

PVC 停在 Pending，事件里直白写着找不到名为 lab-disk 的 StorageClass。这是值班演练 pvc-pending 的第一种常见原因：申请交上去了，但集群里没有对应的供货目录。

那真正负责造盘和接盘的驱动长什么样？早年各家存储厂商的代码全硬编在 Kubernetes 源码树里，修一行存储 bug 要等整个 Kubernetes 发版。

后来社区制定了容器存储接口标准（Container Storage Interface，简称 CSI），约定了一组固定的 gRPC 调用，厂商只需把自己的驱动做成独立容器跑进集群。

下面我们部署这套教学 CSI 驱动，再创建 lab-disk StorageClass。观察这个 CSI Pod 里有几个容器、node-2 上登记出了什么驱动，以及建好 StorageClass 后那张 PVC 的状态：

```console
[node-1]$ kubectl apply -f driver.yaml; kubectl -n csi rollout status deploy csi --timeout=90s | tail -1; kubectl -n csi get pods; sleep 5; kubectl get csinode -o custom-columns=机器:.metadata.name,已登记的驱动:.spec.drivers[*].name
namespace/csi created
serviceaccount/csi created
clusterrole.rbac.authorization.k8s.io/csi-lab created
clusterrolebinding.rbac.authorization.k8s.io/csi-lab created
csidriver.storage.k8s.io/hostpath.csi.k8s.io created
deployment.apps/csi created
deployment "csi" successfully rolled out
NAME                   READY   STATUS    RESTARTS   AGE
csi-58b96d7f8d-kl872   5/5     Running   0          1s
机器       已登记的驱动
node-1   <none>
node-2   hostpath.csi.k8s.io
node-3   <none>
[node-1]$ cat sc.yaml; kubectl apply -f sc.yaml; sleep 20; kubectl get pvc; kubectl get events --field-selector involvedObject.name=notes --sort-by=.lastTimestamp -o custom-columns=内容:.message | tail -1; kubectl get pv
apiVersion: storage.k8s.io/v1
kind: StorageClass
metadata: {name: lab-disk}
provisioner: hostpath.csi.k8s.io           # 找哪个驱动
volumeBindingMode: WaitForFirstConsumer    # 等有 Pod 要用了再造
reclaimPolicy: Delete                      # PVC 删掉后，盘也删掉
allowVolumeExpansion: true
allowedTopologies:                         # 只在装了驱动的机器上造。本实验只有 node-2 有
- matchLabelExpressions: [{key: topology.hostpath.csi/node, values: [node-2]}]
storageclass.storage.k8s.io/lab-disk created
NAME    STATUS    VOLUME   CAPACITY   ACCESS MODES   STORAGECLASS   VOLUMEATTRIBUTESCLASS   AGE
notes   Pending                                      lab-disk       <unset>                 31s
waiting for first consumer to be created before binding
No resources found
```

输出里有两件事需要看懂。

第一，这个 CSI Pod 里跑着 5 个容器，但真正懂存储的只有厂商写的 hostpath 一个。

其余四个是 Kubernetes 社区写好的通用辅助容器（sidecar）：csi-provisioner 盯着 PVC 负责叫驱动造盘，csi-attacher 盯着附着请求叫驱动插盘，csi-resizer 盯着容量变化叫驱动扩容，node-driver-registrar 把驱动登记给本机 kubelet（于是 csinode 里 node-2 出现了 `hostpath.csi.k8s.io`）。

生产部署时，前三个通常单独跑成控制面 Deployment，驱动本身和 registrar 用 DaemonSet（本部分后面会细讲）铺在每台节点上。

第二，StorageClass 已经建好了，但 PVC notes 依然显示 Pending，也没有任何 PV。原因写在事件里：`waiting for first consumer to be created before binding`。

因为 `volumeBindingMode` 写成了 `WaitForFirstConsumer`。很多云盘只能挂在同一个可用区的机器上（本实验里只有 node-2 装了驱动）。

如果一交 PVC 就急着先造盘，调度器随后又把 Pod 分到够不着盘的节点，就白忙一场。延迟绑定让集群先等第一个使用它的 Pod 出现、由调度器选好节点，再就地造盘。

这就是 pvc-pending 演练里要分清的第二种情形：<strong>看到 PVC 处于 Pending 不一定有故障，先看事件，如果写着等待第一个消费者，它只是在等 Pod 到来。</strong>

控制面里的卷控制器代码直接印证了这个分支判断：

`pkg/controller/volume/persistentvolume/pv_controller.go:365-376`（Kubernetes v1.34.10）

```go
			switch {
			case delayBinding && !storagehelpers.IsDelayBindingProvisioning(claim):
				// Scheduler does not observe any pod using this claim.
				if err = ctrl.emitEventForUnboundDelayBindingClaim(claim); err != nil {
					return err
				}
			case storagehelpers.GetPersistentVolumeClaimClass(claim) != "":
				// The provisionClaim function may start a new asynchronous operation to provision a volume,
				// or the operation is already running. The claim will be updated in the asynchronous operation,
				// so the branch should be returned directly and the bind operation is expected to continue in
				// the next sync loop.
				if err = ctrl.provisionClaim(ctx, claim); err != nil {
```

只要启用了延迟绑定且调度器还没看到使用这张 PVC 的 Pod，控制器就只发出一条等待事件并返回，绝不提前造盘。

## 从申请到 /data 的四步流水线

现在创建一个使用 PVC `notes` 的 notes Pod，再用 `calls.sh` 把驱动日志（精确到毫秒）和集群事件（精确到秒，同一秒内的事件先后不代表真实次序）按时间合在一起，看一块盘究竟怎么一路落进容器的 `/data`：

```console
[node-1]$ cat pod.yaml; kubectl apply -f pod.yaml; kubectl wait --for=condition=Ready pod notes --timeout=60s; kubectl get pvc,pv,volumeattachment
apiVersion: v1
kind: Pod
metadata: {name: notes, namespace: demo}
spec:
  terminationGracePeriodSeconds: 2
  containers: [{name: notes, image: "docker.io/library/notes:v2", env: [{name: NOTES_DIR, value: /data}], volumeMounts: [{name: data, mountPath: /data}]}]
  volumes: [{name: data, persistentVolumeClaim: {claimName: notes}}]
pod/notes created
pod/notes condition met
NAME                          STATUS   VOLUME                                     CAPACITY   ACCESS MODES   STORAGECLASS   VOLUMEATTRIBUTESCLASS   AGE
persistentvolumeclaim/notes   Bound    pvc-107aa6d0-6c8b-4991-85bf-e4065797d951   1Gi        RWO            lab-disk       <unset>                 40s

NAME                                                        CAPACITY   ACCESS MODES   RECLAIM POLICY   STATUS   CLAIM        STORAGECLASS   VOLUMEATTRIBUTESCLASS   REASON   AGE
persistentvolume/pvc-107aa6d0-6c8b-4991-85bf-e4065797d951   1Gi        RWO            Delete           Bound    demo/notes   lab-disk       <unset>                          7s

NAME                                                                                                   ATTACHER              PV                                         NODE     ATTACHED   AGE
volumeattachment.storage.k8s.io/csi-eb602a1472ed3e7ea653acf8f02bc9e7375f23da2e0536c9373d74694217ba32   hostpath.csi.k8s.io   pvc-107aa6d0-6c8b-4991-85bf-e4065797d951   node-2   true       6s
[node-1]$ ./calls.sh 2026-12-25T18:36:56Z
18:36:57      事件（csi-provisioner）  PersistentVolumeClaim Provisioning: External provisioner is provisioning volume for claim "demo/notes"
18:36:57      事件（csi-provisioner）  PersistentVolumeClaim ProvisioningSucceeded: Successfully provisioned volume pvc-107aa6d0-6c8b-4991-85bf-e4065797d951
18:36:57      事件（persistentvolume-controller）  PersistentVolumeClaim ExternalProvisioning: Waiting for a volume to be created either by the external provisioner 'hostpath.csi.k8s.io' or manually by th
18:36:57.864  驱动被调用    /csi.v1.Controller/CreateVolume
18:36:58      事件（default-scheduler）  Pod Scheduled: Successfully assigned demo/notes to node-2
18:36:58.931  驱动被调用    /csi.v1.Controller/ControllerPublishVolume
18:36:59      事件（attachdetach-controller）  Pod SuccessfulAttachVolume: AttachVolume.Attach succeeded for volume "pvc-107aa6d0-6c8b-4991-85bf-e4065797d951" 
18:37:03      事件（kubelet）  Pod Created: Created container: notes
18:37:03      事件（kubelet）  Pod Pulled: Container image "docker.io/library/notes:v2" already present on machine
18:37:03      事件（kubelet）  Pod Started: Started container notes
18:37:03.440  驱动被调用    /csi.v1.Node/NodeStageVolume
18:37:03.456  驱动被调用    /csi.v1.Node/NodePublishVolume
```

按精确到毫秒的驱动调用顺序，整条流水线分成四步。

第一步是供给（造盘）：调度器选定 node-2 后通知需求，csi-provisioner 在 18:36:57.864 调用驱动的 `CreateVolume` 造盘，并登记出 PV 对象 `pvc-107aa6d0-...`。

第二步是绑定：控制面的卷控制器把 PVC notes 和这张 PV 一一绑定，状态变为 Bound，随后 18:36:58 调度器正式把 Pod 分配给 node-2。

第三步是附着（插盘）：控制面的 attachdetach-controller 建出一条 VolumeAttachment 对象，写明要把这张 PV 接到 node-2。

csi-attacher 看到后在 18:36:58.931 调用 `ControllerPublishVolume`，对云盘来说相当于把虚拟硬盘插到那台云主机上（NFS 这类网络共享目录不需要附着）。

第四步是挂载：node-2 上的 kubelet 等到下一次检查（18:37:03，间隔约 4 秒），依次调用本机驱动的 `NodeStageVolume`（在节点上做全局准备，如格式化并挂到公共目录）和 `NodePublishVolume`（再 bind mount 进这个 Pod 的专属挂载点），全部完成后才启动容器。

我们立刻往 notes 写一条「周三开会」，然后顺着 PV 字段、容器进程（132517）的 `mountinfo` 和宿主机 `findmnt` 追踪到底：

```console
[node-1]$ curl -s -d 周三开会 http://198.51.100.120:8080/; kubectl get pv pvc-107aa6d0-6c8b-4991-85bf-e4065797d951 -o json | jq '.spec | {claimRef: .claimRef.name, storageClassName, persistentVolumeReclaimPolicy, csi: {driver: .csi.driver, volumeHandle: .csi.volumeHandle}, nodeAffinity}' 
{
  "claimRef": "notes",
  "storageClassName": "lab-disk",
  "persistentVolumeReclaimPolicy": "Delete",
  "csi": {
    "driver": "hostpath.csi.k8s.io",
    "volumeHandle": "2a68e055-0092-11f2-83f7-e2fb9e70a797"
  },
  "nodeAffinity": {
    "required": {
      "nodeSelectorTerms": [
        {
          "matchExpressions": [
            {
              "key": "topology.hostpath.csi/node",
              "operator": "In",
              "values": [
                "node-2"
              ]
            }
          ]
        }
      ]
    }
  }
}
[node-2]$ awk '$5=="/data"{print $5, "←", $4}' /proc/132517/mountinfo
/data ← /var/lib/csi-hostpath-data/2a68e055-0092-11f2-83f7-e2fb9e70a797
[node-2]$ findmnt -o TARGET,SOURCE | grep -E 'pvc-107aa6d0-6c8b-4991-85bf-e4065797d951|csi/hostpath'
└─/var/lib/kubelet/pods/f002ebcc-bdd6-41fe-982d-411ab4cf7b76/volumes/kubernetes.io~csi/pvc-107aa6d0-6c8b-4991-85bf-e4065797d951/mount /dev/vda4[/var/lib/csi-hostpath-data/2a68e055-0092-11f2-83f7-e2fb9e70a797]
[node-2]$ cat /var/lib/csi-hostpath-data/2a68e055-0092-11f2-83f7-e2fb9e70a797/notes.txt
周三开会
```

整条链路串起来就是：PVC `notes` 指向 PV `pvc-107aa6d0-...`，PV 里的 `volumeHandle` 记着后端驱动里的卷编号 `2a68e055-...`，它被挂到 Pod 目录的 `mount`，再接进容器的 `/data`。

现在把 Pod `notes` 删掉，看拆卸顺序，再建一个新 Pod 读数据：

```console
[node-1]$ kubectl delete pod notes; sleep 10; kubectl get volumeattachment
pod "notes" deleted from demo namespace
No resources found
[node-1]$ ./calls.sh 2026-12-25T18:37:12Z
18:37:14      事件（kubelet）  Pod Killing: Stopping container notes
18:37:14.498  驱动被调用    /csi.v1.Node/NodeUnpublishVolume
18:37:14.598  驱动被调用    /csi.v1.Node/NodeUnstageVolume
18:37:23.704  驱动被调用    /csi.v1.Controller/ControllerUnpublishVolume
[node-1]$ kubectl apply -f pod.yaml; kubectl wait --for=condition=Ready pod notes --timeout=60s; curl -s http://$(kubectl get pod notes -o jsonpath="{.status.podIP}"):8080/
pod/notes created
pod/notes condition met
# notes
周三开会
```

删掉 Pod 时，驱动按严格相反的次序卸载：先 `NodeUnpublishVolume` 从 Pod 目录拆下，再 `NodeUnstageVolume` 从节点卸下，约 9 秒后 `ControllerUnpublishVolume` 把盘从 node-2 上拔走，VolumeAttachment 随之消失。

但 PVC 和 PV 纹丝不动，新 Pod 起来重新接上，「周三开会」原封不动还在。

顺手接上上一课留下的伏笔：非 root 用户写 CSI 盘。我们把 Pod 临时删掉，用 1000 号用户建 notes-1000 挂载同一块盘测试写入，再仅加一行 `fsGroup: 2000` 重测，测完恢复原 notes Pod：

```console
[node-1]$ T(){ kubectl wait --for=condition=Ready pod notes-1000 --timeout=60s > /dev/null; curl -s -d 你好 -w "[%{http_code}]\n" http://$(kubectl get pod notes-1000 -o jsonpath="{.status.podIP}"):8080/; kubectl delete pod notes-1000 > /dev/null; }; kubectl apply -f user.yaml; T; sed "s/runAsGroup: 1000/runAsGroup: 1000, fsGroup: 2000/" user.yaml > g.yaml; diff user.yaml g.yaml; kubectl apply -f g.yaml; T
pod/notes-1000 created
open /data/notes.txt: permission denied
[500]
7c7
<   securityContext: {runAsUser: 1000, runAsGroup: 1000}
---
>   securityContext: {runAsUser: 1000, runAsGroup: 1000, fsGroup: 2000}
pod/notes-1000 created
[200]
[node-2]$ ls -lan /var/lib/csi-hostpath-data/2a68e055-0092-11f2-83f7-e2fb9e70a797
total 4
drwxrwsr-x 2 0 2000 23 Dec 26 02:37 .
drwxr-xr-x 3 0    0 68 Dec 26 02:36 ..
-rw-rw-r-- 1 0 2000 20 Dec 26 02:37 notes.txt
```

同一块盘、同一个 1000 号用户，不写 fsGroup 返回 500 `permission denied`，加上 `fsGroup: 2000` 后立刻 200。

kubelet 把卷目录改成 `drwxrwsr-x 0:2000` 并把进程放进 2000 组。如果盘里原本就有几十万个旧文件，每次启动逐个改属组会很慢，可以加上 `fsGroupChangePolicy: OnRootMismatch`，只在根目录属组不对时才遍历。

## 访问模式的真实含义：机器数，不是 Pod 数

前面写 PVC 时我们填了 `accessModes: [ReadWriteOnce]`（简称 RWO）。很多人望文生义，以为「Once」意思是这块盘同一时刻只能给一个 Pod 用。

先猜一下：现有 Pod `notes` 正在 node-2 上挂载着 `ReadWriteOnce` 模式的 PVC `notes`。如果我们在 node-2 上再建第二个 Pod `second` 挂同一张 PVC，结果会怎样？

1. `second` 会停在 Pending 或 ContainerCreating，被拦截下来
2. `second` 照常进入 Running，两个 Pod 在 node-2 上同时挂着同一块盘
3. `notes` 会被驱逐，盘移交给 `second`

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

`ReadWriteOnce` 限制的是「只能被一台节点读写挂载」，不是限制只能被一个 Pod 使用。同一台节点上的多个 Pod 可以同时挂它，而跨节点挂载才会被拦住。

</details>

我们同时做两组对照：第一组让 `second` 也挂 `notes` 这张 RWO 的 PVC；第二组另建一张 `ReadWriteOncePod`（简称 RWOP）模式的 PVC `only`，先后起 `one` 和 `two` 两个 Pod：

```console
[node-1]$ sed "s/name: notes, name/name: second, name/" pod.yaml | kubectl apply -f -; sleep 4; kubectl get pods -o wide | cut -c1-90
pod/second created
NAME     READY   STATUS    RESTARTS   AGE   IP               NODE     NOMINATED NODE   REA
notes    1/1     Running   0          11s   198.51.100.124   node-2   <none>           <no
second   1/1     Running   0          4s    198.51.100.125   node-2   <none>           <no
[node-1]$ sed "s/name: notes, name/name: only, name/; s/ReadWriteOnce/ReadWriteOncePod/" pvc.yaml | kubectl apply -f -; for n in one two; do sed "s/name: notes, name/name: $n, name/; s/claimName: notes/claimName: only/" pod.yaml | kubectl apply -f -; sleep 5; done; kubectl get pods one two; kubectl get events --field-selector involvedObject.name=two -o custom-columns=内容:.message | tail -1
persistentvolumeclaim/only created
pod/one created
pod/two created
NAME   READY   STATUS    RESTARTS   AGE
one    1/1     Running   0          10s
two    0/1     Pending   0          5s
0/3 nodes are available: 3 node(s) unavailable due to PersistentVolumeClaim with ReadWriteOncePod access mode already in-use by another pod. no new claims to deallocate, preemption: 0/3 nodes are available: 3 No preemption victims found for incoming pod.
```

second 和 notes 同时在 node-2 上跑成了 Running。<strong>ReadWriteOnce 里的 Once 指的是一台节点，不是一个 Pod。</strong>

如果两个程序同时写同一份数据库文件，它们会互相把数据写坏，Kubernetes 不会帮你拦。真要限定全集群只能有一个 Pod 使用，必须把访问模式写成 `ReadWriteOncePod`，这时 two 会被调度器直接拦在 Pending。

反过来，如果第二个 Pod 落到了另一台节点 node-3 上，会怎样？我们删掉干扰对象后，用 `nodeName: node-3` 硬建一个 Pod wrong-node 挂这张还接在 node-2 上的 PVC：

```console
[node-1]$ sed "s/name: notes, name/name: wrong-node, name/; s/^spec:/spec:\n  nodeName: node-3/" pod.yaml | kubectl apply -f -; sleep 15; kubectl get pod wrong-node; kubectl get events --field-selector involvedObject.name=wrong-node -o custom-columns=内容:.message
pod/wrong-node created
NAME         READY   STATUS              RESTARTS   AGE
wrong-node   0/1     ContainerCreating   0          15s
内容
Multi-Attach error for volume "pvc-107aa6d0-6c8b-4991-85bf-e4065797d951" Volume is already used by pod(s) notes
```

wrong-node 卡在 `ContainerCreating`，事件报出值班演练 mount-fail 里最典型的磁盘错误：`Multi-Attach error`。

线上碰到 Multi-Attach error，最常见有两个起因。

一是带 RWO 盘的单副本 Deployment 用默认的滚动更新，新 Pod 先被调去另一台节点抢盘，老 Pod 还没停下来释放，两边互相等，对策是把这类单副本发布策略改成 `Recreate`（先停掉老 Pod 释放磁盘，再建新 Pod）。

二是老 Pod 所在的节点突然失联，控制面不确定它死没死而不敢强拔磁盘，这正是下一课要实验的场景。

## 扩容、误删保护与回收策略

业务跑久了，1Gi 的盘快满了，需要删掉重建吗？只要 StorageClass 打开了 `allowVolumeExpansion: true` 且驱动支持，直接把 PVC 里的容量改成 2Gi 即可。我们每 5 秒检查一次 PVC 的实际容量状态：

```console
[node-1]$ kubectl patch pvc notes -p '{"spec":{"resources":{"requests":{"storage":"2Gi"}}}}'; for i in $(seq 20); do kubectl get pvc notes -o jsonpath='{.status.capacity.storage}{"\n"}'; kubectl get pvc notes -o jsonpath='{.status.capacity.storage}' | grep -q 2Gi && break; sleep 5; done | uniq -c; kubectl get pvc notes; kubectl get pv
persistentvolumeclaim/notes patched
     10 1Gi
      1 2Gi
NAME    STATUS   VOLUME                                     CAPACITY   ACCESS MODES   STORAGECLASS   VOLUMEATTRIBUTESCLASS   AGE
notes   Bound    pvc-107aa6d0-6c8b-4991-85bf-e4065797d951   2Gi        RWO            lab-disk       <unset>                 3m9s
NAME                                       CAPACITY   ACCESS MODES   RECLAIM POLICY   STATUS   CLAIM        STORAGECLASS   VOLUMEATTRIBUTESCLASS   REASON   AGE
pvc-107aa6d0-6c8b-4991-85bf-e4065797d951   2Gi        RWO            Delete           Bound    demo/notes   lab-disk       <unset>                          2m36s
```

大约 50 秒后，PVC 和 PV 都显示为 2Gi，整个过程不需要重启 Pod。注意扩容只能变大不能缩小。

如果要给盘拍备份快照，需要额外安装 VolumeSnapshot 控制器与 CRD（自定义资源定义，第九部分细讲），标准集群默认不自带。

再来看最让人提心吊胆的操作：如果手滑执行了 `kubectl delete pvc notes`，数据会立刻没了吗？

我们在 notes Pod 还运行着时发起异步删除，看 PVC 状态、它的 finalizers 以及 node-2 上的数据目录，然后再删掉 Pod 看后续变化：

```console
[node-1]$ kubectl delete pvc notes --wait=false; sleep 2; kubectl get pvc notes; kubectl get pvc notes -o jsonpath="{.metadata.finalizers}{\"\n\"}"
persistentvolumeclaim "notes" deleted from demo namespace
NAME    STATUS        VOLUME                                     CAPACITY   ACCESS MODES   STORAGECLASS   VOLUMEATTRIBUTESCLASS   AGE
notes   Terminating   pvc-107aa6d0-6c8b-4991-85bf-e4065797d951   2Gi        RWO            lab-disk       <unset>                 3m13s
["kubernetes.io/pvc-protection"]
[node-2]$ ls /var/lib/csi-hostpath-data/
2a68e055-0092-11f2-83f7-e2fb9e70a797
state.json
[node-1]$ kubectl delete pod notes; sleep 6; kubectl get pvc,pv
pod "notes" deleted from demo namespace
NAME                                                        CAPACITY   ACCESS MODES   RECLAIM POLICY   STATUS     CLAIM        STORAGECLASS   VOLUMEATTRIBUTESCLASS   REASON   AGE
persistentvolume/pvc-107aa6d0-6c8b-4991-85bf-e4065797d951   2Gi        RWO            Delete           Released   demo/notes   lab-disk       <unset>                          2m49s
[node-1]$ ./calls.sh 2026-12-25T18:39:33Z | grep 驱动
18:39:39.442  驱动被调用    /csi.v1.Node/NodeUnpublishVolume
18:39:39.544  驱动被调用    /csi.v1.Node/NodeUnstageVolume
18:39:45.880  驱动被调用    /csi.v1.Controller/ControllerUnpublishVolume
[node-2]$ ls /var/lib/csi-hostpath-data/ | grep -c 2a68e055-0092-11f2-83f7-e2fb9e70a797
0
```

finalizer 是写在对象上的一个保护标记，标记没拿掉，删除就只是排队（第八部分控制器一课细讲）。只要还有 Pod 在使用这张 PVC，`kubernetes.io/pvc-protection` 这个保护标记就会把它拦在 Terminating，盘和数据都还在。

但删除标记一旦打上就无法直接撤销：等 Pod 一停，finalizer 立刻放行，PVC 消失，因为 StorageClass 的回收策略是 Delete，驱动顺手就把底层的盘连数据一起删成了 0。

按机制推断，误删后唯一的窗口期是趁 Pod 还没停，先把对应 PV 的回收策略改成 Retain（本实验没有单独验证该补救步骤）。

那如果提前把回收策略设为 Retain 会怎样？我们新建一套 PVC 和 Pod，把 PV 的 `persistentVolumeReclaimPolicy` 改成 Retain，再删 Pod 和 PVC，最后重新提交同名 `pvc.yaml` 和 `pod.yaml`：

```console
[node-1]$ kubectl apply -f pvc.yaml -f pod.yaml; kubectl wait --for=condition=Ready pod notes --timeout=60s; PV=$(kubectl get pvc notes -o jsonpath="{.spec.volumeName}"); kubectl patch pv $PV -p "{\"spec\":{\"persistentVolumeReclaimPolicy\":\"Retain\"}}"; kubectl delete pod notes; kubectl delete pvc notes; sleep 3; kubectl get pv; kubectl apply -f pvc.yaml -f pod.yaml; sleep 6; kubectl get pvc,pv
persistentvolumeclaim/notes created
pod/notes created
pod/notes condition met
persistentvolume/pvc-817207f6-1d78-4b4b-a90d-ba566a6d469c patched
pod "notes" deleted from demo namespace
persistentvolumeclaim "notes" deleted from demo namespace
NAME                                       CAPACITY   ACCESS MODES   RECLAIM POLICY   STATUS     CLAIM        STORAGECLASS   VOLUMEATTRIBUTESCLASS   REASON   AGE
pvc-817207f6-1d78-4b4b-a90d-ba566a6d469c   1Gi        RWO            Retain           Released   demo/notes   lab-disk       <unset>                          14s
persistentvolumeclaim/notes created
pod/notes created
NAME                          STATUS   VOLUME                                     CAPACITY   ACCESS MODES   STORAGECLASS   VOLUMEATTRIBUTESCLASS   AGE
persistentvolumeclaim/notes   Bound    pvc-5e399214-0c64-4c4f-b84e-12955fc1315d   1Gi        RWO            lab-disk       <unset>                 6s

NAME                                                        CAPACITY   ACCESS MODES   RECLAIM POLICY   STATUS     CLAIM        STORAGECLASS   VOLUMEATTRIBUTESCLASS   REASON   AGE
persistentvolume/pvc-5e399214-0c64-4c4f-b84e-12955fc1315d   1Gi        RWO            Delete           Bound      demo/notes   lab-disk       <unset>                          6s
persistentvolume/pvc-817207f6-1d78-4b4b-a90d-ba566a6d469c   1Gi        RWO            Retain           Released   demo/notes   lab-disk       <unset>                          20s
```

策略为 Retain 时，删掉 PVC 后旧 PV 停在 Released，底层数据留住了。

但它不会自动重新绑定给同名的新 PVC，新提交的 notes 拿到的是另一块全新的空盘 `pvc-5e399214-...`。想恢复旧盘数据，必须由管理员手工清掉旧 PV 的 `claimRef`（使其变回 Available），再让新 PVC 显式绑定它。

另外提一句新版细节：从 Kubernetes v1.37 起，PVC 上新增了 Unused 状态用来标记多久没有 Pod 使用它，日常清理闲置盘会方便很多；本课其余绑定、附着、挂载与回收机制保持不变。

下面这张互动图画出了盘从存储后端一路移动进容器 `/data` 的四步过程，以及三种常见卡住和保护情形：先按默认「装盘与拆盘」点「下一步」，配合下方说明看清每步由哪个进程执行，再切换上方三种情形对照。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/pvc-csi)

## 总结

PVC、StorageClass 和 PV 三层解耦，让应用只提容量和模式需求、管理员管存储目录、驱动按标准 CSI 接口落盘。

一块持久盘从申请到进容器经历供给、绑定、附着、挂载四步，前三步由控制面和驱动 sidecar 协同完成，最后一步由目标节点 kubelet 落实；Pod 删掉重建时按相反顺序拆装，盘与数据不受影响。

排障时记住四条边界：PVC 处于 Pending 先分清是缺 StorageClass 还是 `WaitForFirstConsumer` 正常等待；ReadWriteOnce 限制的是节点数不是 Pod 数，跨节点抢盘才会触发 `Multi-Attach error`；非 root 写不了盘用 fsGroup 改属组；重要业务的回收策略务必改成 Retain，避免 PVC 被删后连盘带数据一起清空。

到现在，单份应用换 Pod 也能稳稳接回同一块盘。可换成三节点数据库或分布式存储，每个副本既要有自己专属的盘，又要有别人认得出的固定名字和启停次序，Deployment 可管不了这些。下一课我们来看有身份的应用：StatefulSet。

## 换个地方想一想

单副本 Deployment 挂了一块 `ReadWriteOnce` 云盘，滚动发布升级镜像时，新 Pod 被调度到另一台节点并一直停在 `ContainerCreating`，事件报 `Multi-Attach error`。最直接的原因和改法是什么？

1. 块存储不支持多节点同时附着，滚动更新默认先起新 Pod 再停老 Pod 导致抢盘；将单副本 Deployment 的发布策略改为 `Recreate` 即可
2. `fsGroup` 没有配置，导致新节点挂载权限不足
3. 必须先把云盘的回收策略改成 `Retain`

<details>
<summary>看答案与理由</summary>

答案：第 1 项。

`ReadWriteOnce` 盘一次只能附着在一台节点上。单副本滚动更新在新节点拉起新 Pod 时，老节点上的老 Pod 还没停，盘无法同时附着两台机器，于是报 `Multi-Attach error`；改成 `Recreate` 会先停老 Pod 释放磁盘，再建新 Pod。

</details>

## 来源

2026-12-26 实测，同一次会话（02:36:23 至 02:40:44）；Kubernetes v1.34.10，教学驱动 csi-driver-host-path v1.18.0（搭配 provisioner v6.4.0、attacher v4.13.0、resizer v2.3.0、registrar v2.18.0），日志与事件时间为 UTC。

- [Persistent Volumes (v1.34)](<https://v1-34.docs.kubernetes.io/docs/concepts/storage/persistent-volumes/>)：PV 与 PVC 生命周期、访问模式与回收策略官方文档
- [Storage Classes (v1.34)](<https://v1-34.docs.kubernetes.io/docs/concepts/storage/storage-classes/>)：StorageClass 动态供给、WaitForFirstConsumer 与扩容配置说明
- [CSI Specification (v1.12.0)](<https://github.com/container-storage-interface/spec/blob/v1.12.0/spec.md>)：CreateVolume、ControllerPublishVolume、NodeStageVolume 与 NodePublishVolume 标准定义
- [Kubernetes CSI Sidecar Containers](<https://kubernetes-csi.github.io/docs/sidecar-containers.html>)：csi-provisioner、csi-attacher、csi-resizer 与 node-driver-registrar 职责说明
- [pv\_controller.go (v1.34.10)](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/controller/volume/persistentvolume/pv_controller.go#L365-L376>)：卷控制器处理 WaitForFirstConsumer 延迟绑定与触发供给的源码

## 相关的值班

- [卷已经绑好了，报表缓存还是排不上节点](pvc-pending.md)
- [wiki 升级了 22 分钟，新 Pod 还没建起来](mount-fail.md)

上一篇：[卷：让数据活得比容器久](volume-mount.md) · 下一篇：[有身份的应用：StatefulSet、稳定身份与边界](stateful-identity.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
