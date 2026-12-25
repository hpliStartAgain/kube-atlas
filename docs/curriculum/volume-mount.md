<a id="容器重启后哪些文件能留下"></a>

# 容器重启以后，/data 里的文件有时还在、有时没了

先看同一个路径实际挂的是什么，再对照容器 ID、Pod UID 和卷归谁，判断一个文件能活多久。

## 本课问题

文件留不留得下，取决于它写在了哪儿，还是取决于这次换掉的是什么？

[动手试这一课](https://hplistartagain.github.io/kube-atlas/#/learn/volume-mount) · 约 27 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

<a id="步骤-1先看路径来源"></a>

## 步骤 1：先看 /data 实际挂的是什么

把 Pod 配置和容器里的 mountinfo 对照，弄清这个路径此刻指向哪个存储对象。

### 先预测

镜像里有 /data/default.txt，给 /data 挂上一个空卷以后，容器里看不到这个文件了。为什么？

1. 可写层已经把镜像里的原文件删了
2. 挂载以后这个路径改为显示卷的内容
3. kubelet 把镜像里的原文件搬到了卷里

### 操作

```bash
kubectl -n "$NS" get pod "$OWN_POD" -o yaml
# 读取同一容器内 /proc/self/mountinfo
```

<details>
<summary>看输出与解释</summary>

```text
教学推演：镜像原含 /data/default.txt；运行配置将 emptyDir 挂到 /data，容器内最初看到空目录。
```

镜像里本来有 /data/default.txt，运行配置把一个 emptyDir 挂到了 /data，容器里一开始看到的是空目录。路径查找一进挂载点，就改看卷里的内容，镜像里的文件用不着先删。

查的时候，先读 volumeMounts 的 name、mountPath、readOnly、subPath，再去 volumes 里找对应的类型。mountinfo 能看到当前的挂载点和文件系统来源，光翻镜像层列表，判断不了 /data 实际落在哪儿。

答案：第 2 项。

挂载改的是路径解析，原文件还好好地待在镜像下层。

「被删了」是把它和 OverlayFS 的 whiteout 混了，那才是删除的语义。kubelet 也不会因为挂了卷，就自动把镜像里随便哪个目录拷进 emptyDir。真需要拷，得专门安排一个初始化动作。

</details>

<a id="步骤-2比较两种写入"></a>

## 步骤 2：两次写入，各归谁

根层路径和挂载里的路径各留一个标记，再看它们分别属于哪个对象。

### 操作

```bash
# 仅在自有可丢弃实验中记录两个路径
# /tmp/root-marker：未挂卷的根层路径
# /data/volume-marker：emptyDir 挂载内路径
```

<details>
<summary>看输出与解释</summary>

```text
教学推演：本次写入分别进入容器 active snapshot 与 Pod 卷；两个文件名相近，所有者和生命周期不同。
```

/tmp/root-marker 写进了容器的 active snapshot，/data/volume-marker 写进了 Pod 卷。两个文件名字差不多，归属和寿命完全不一样。

重建容器一般会换一个新的可写层，所以在 Kubernetes 里，别指望写进根层的文件能一直留着。卷把数据和单个容器实例分开了，但能不能跨 Pod 留下来，还要看卷的类型。readOnlyRootFilesystem 只管根文件系统，不会顺手把所有 volumeMounts 都变成只读。

</details>

<details>
<summary>补充说明</summary>

场景是教学推演。

</details>

<a id="步骤-3只替换容器"></a>

## 步骤 3：Pod UID 没变，只换了容器

这一步只比较同一个 Pod 里业务容器实例换掉的情况，先把范围圈清楚。

### 操作

```bash
# 阅读替换前后 Pod UID、容器 ID、restartCount 与文件检查结果
kubectl -n "$NS" get pod "$OWN_POD" -o json
```

<details>
<summary>看输出与解释</summary>

```text
教学推演：Pod UID 相同，容器 ID 改变；根层 marker 不再保证存在；同一 emptyDir 的 volume-marker 仍在。
```

Pod UID 一样，容器 ID 变了。根层的 marker 不再保证还在，同一个 emptyDir 里的 volume-marker 还在。

普通的应用崩溃，kubelet 会重建业务容器，不会连 Pod 卷一起重建。Pod UID 也变了的话，那就是换了一个 Pod，两件事别都叫「重启」。前后对文件时，还要看挂载路径变没变。

</details>

<a id="步骤-4再替换-pod"></a>

## 步骤 4：换成了一个新 Pod UID

把新旧 UID、emptyDir 和 PVC 的引用放在一起读，看这次还是不是用的原来的存储。

### 操作

```bash
# 阅读新旧 Pod 的 UID、volumes 与 PVC claimName
# 不在真实集群中为本课删除 Pod
```

<details>
<summary>看输出与解释</summary>

```text
教学推演：新 Pod UID；新 emptyDir 初始为空。新 Pod 引用仍绑定的同一 PVC 时，数据可继续存在，前提是卷仍在且挂载成功。
```

新 Pod 拿到新的 UID，新的 emptyDir 一开始是空的。新 Pod 引用的如果还是那个一直绑定着的 PVC，数据可以接着在，前提是卷还在、也挂成功了。

emptyDir 跟着 Pod 的生命周期走，新 Pod 就算还在同一个节点，也别指望按旧目录名找回来。PVC 的数据能留多久，还要看声明和后端存储的生命周期、访问模式、拓扑和回收策略。新 Pod Running 了，不代表里面的数据验过了。

</details>

<a id="步骤-5核对退出后的归属"></a>

## 步骤 5：卸载和后端回收，分开查

进程结束了，接着看卷和来源目录归谁管，别把一次卸载当成数据删除。

### 操作

```bash
kubectl -n "$NS" get pvc "$OWN_CLAIM" -o yaml
kubectl get pv "$OWN_PV" -o yaml
# 只读检查 reclaimPolicy、claimRef 与挂载事件
```

<details>
<summary>看输出与解释</summary>

```text
教学推演：Retain 与 Delete 对释放后的回收有不同含义；卸载容器 bind mount 本身不删除其来源目录。
```

存储释放以后怎么回收，Retain 和 Delete 的意思不一样。卸载容器的 bind mount，本身不会删它的来源目录。

bind 是挂载手段，不管数据保存策略。hostPath 用的是节点上的来源，带着节点依赖和权限风险；PVC 由控制面和 CSI 这些组件管。想验保存范围，先查归属、备份、回收策略和读写证据，别拿删声明或删后端目录来做实验。

</details>

## 原理深读

<details>
<summary>沿着观察继续读</summary>

<a id="挂载引用与文件视图"></a>

### 路径查找碰到挂载点时

Linux 进程沿着挂载树解析路径。bind mount 把已有的目录或文件放到另一个挂载点上显示，mount namespace 决定能看到哪些挂载，OverlayFS 给根层一个合并视图，卷还可以盖住其中的子路径。排查时把 source、mountPath、subPath 和实际的 mountinfo 一起看。

unlink 文件、卸载挂载、删容器快照、删远端卷，动的是四个不同的对象。来源目录还在、容器路径里却看不到，可能只是没挂上，或者挂失败了。

<a id="按身份定义生命周期"></a>

### 先用身份说清是哪一种「重启」

本课把「容器重启」限定为同一个 Pod UID 下业务容器实例的替换，把「Pod 替换」限定为出现了新的 UID。Kubernetes v1.34 的卷文档说，emptyDir 在容器崩溃后保留，Pod 生命周期结束后不保证还在。

PVC 表达的是对持久卷的请求，数据还受 PV 回收策略和后端的保留、快照、备份影响。emptyDir.medium=Memory 用的是内存型文件系统，写进去的东西占对应的内存，分析 OOM 时别因为它叫「卷」就把它漏了。

</details>

<details>
<summary>看系统对象与关系</summary>

## 系统对象与关系

| 对象 | 观察线索 |
| --- | --- |
| 镜像 | 这个路径的初始内容在哪 |
| 可写层 | 写入实际改了哪个对象 |
| 挂载点 | 挂载盖住了哪个路径 |
| 卷 | 前后用的后端是不是同一个 |
| Pod | 这次替换换掉了哪种身份 |

</details>

## 迁移练习

换一个场景，再用刚才的机制判断一次。

应用容器 ID 变了，/data 里的文件也没了。先查哪组信息，能分清是容器重建还是 Pod 替换造成的？

1. 镜像 tag、应用版本和启动参数
2. 节点空闲磁盘、inode 和目录权限
3. CPU limit、重启间隔和探针参数
4. Pod UID、卷类型和实际挂载来源

<details>
<summary>看答案与理由</summary>

答案：第 4 项。

先用新旧 Pod UID 判断是哪种替换，再用卷类型和实际挂载确定文件落在哪个对象上。

文件没了，很多人第一反应是磁盘满了或者权限不对，可那查的是写入失败。镜像和启动参数解释的是初始内容为什么变了。这题要先弄清身份和保存范围。

</details>

## 改变一个条件

<details>
<summary>展开四种组合与验证方法（教学推演）</summary>

只换容器，或者换成新 Pod，原来的文件还在哪儿？

标记文件已经写进卷并读回，挂载路径不变，替换后没有初始化复制，应用也没再写。同一个 PVC 一直绑着同一个 PV，后端数据保留，挂载成功。

| 组别 | 卷类型 | 生命周期事件 | 预期现象 | 为什么 | 怎样核对 |
| --- | --- | --- | --- | --- | --- |
| A | emptyDir | 只重建容器 | 还能读到原 Pod 卷里的文件 | 容器实例换了，Pod UID 没变，同一个 emptyDir 不会因为业务容器崩溃重建而被重新初始化。 | 对照 Pod UID、容器 ID、卷名和实际挂载，再把文件内容读回来。 |
| B | emptyDir | 换成新 Pod UID | 新的 emptyDir 里没有原文件 | 新 Pod UID 开启了一个新的临时卷生命周期。就算节点相同、目录名也像，旧的 emptyDir 也不保证数据还在。 | 比较前后的 Pod UID 和 emptyDir 来源，弄清读的是新卷还是原 Pod 的卷。 |
| C | 同一 PVC | 只重建容器 | 还能读到原 PVC 后端的文件 | 容器重建没动那个一直绑着的外部卷。数据还是要实际读回来，光凭容器在跑判断不了文件在不在。 | 对同一个 PVC、PV 和挂载来源，再比较文件内容和容器实例。 |
| D | 同一 PVC | 换成新 Pod UID | 新 Pod 读到同一个后端的文件 | 这里 PVC、PV 和后端数据都没换，重新挂载也成功了。文件能留下，靠的是卷的生命周期，跟前后路径名一样没关系。 | 看新 Pod 的 claimName、PV 身份和实际读写结果，只看 Running 不够。 |

</details>

## 独立复现与预检

本课的文件和生命周期场景都是教学推演，没有真做容器重建、Pod 替换或 PVC 实验。可以离线读自己脱过敏的 Pod YAML，也可以在获准的教学 Pod 里只读 mountinfo。只查自己的对象，缺权限、卷归属或后端保留信息时就停。

先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。

```bash
kubectl -n "$NS" get pod "$OWN_POD" -o yaml
# 已获准的自有容器内：cat /proc/self/mountinfo
kubectl -n "$NS" get pvc "$OWN_CLAIM" -o yaml
```

预期与验证：把要查的路径一个个归到根层或者具体的卷上，再结合 Pod UID、容器 ID 和卷类型说清保存范围。能不能持久留下，还要联系后端条件和实际读写结果。


## 清理

只读查询不用回收，离线阅读也不会建 PVC。另外搭临时存储实验时，先按精确身份结束自己的 Pod，再看卸载和 PV 回收策略。备份和后端归属没弄清之前，别删 PVC、PV 或来源目录。

## 关联实测

本条采用阅读与自行验证，复现条件见上文。

## 来源

<details>
<summary>看来源、版本与改编范围</summary>

教学推演：机制依据 Kubernetes release-1.34 的卷和持久卷文档，以及 OCI、containerd 固定版本解释。文件覆盖、容器重建、Pod 替换、bind 与 PVC 都是教学对照，没有执行持久性实验。

内容修订：1。

- [kubernetes/website release-1.34: content/en/docs/concepts/storage/volumes.md](<https://raw.githubusercontent.com/kubernetes/website/release-1.34/content/en/docs/concepts/storage/volumes.md>)
- [kubernetes/website release-1.34: content/en/docs/concepts/storage/persistent-volumes.md](<https://raw.githubusercontent.com/kubernetes/website/release-1.34/content/en/docs/concepts/storage/persistent-volumes.md>)
- [opencontainers/runtime-spec v1.2.1: config.md](<https://raw.githubusercontent.com/opencontainers/runtime-spec/v1.2.1/config.md>)
- [containerd/containerd v1.7.29: docs/content-flow.md](<https://raw.githubusercontent.com/containerd/containerd/v1.7.29/docs/content-flow.md>)

</details>

## 关联课程与演练

- [镜像都拉完了，容器的根目录在哪？](image-snapshot.md)
- [PVC 一直 Pending，卡在存储的哪一段](pvc-csi.md)
- [挂载表分开了，新挂载还会传过去吗？](mount-propagation.md)
- [wiki 升级了 22 分钟，新 Pod 还没建起来](mount-fail.md)

上一篇：[小包能通，大请求怎么就卡住了？](vxlan-mtu.md) · 下一篇：[apply 成功后，Pod 还在等谁？](pod-journey.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
