# 卷：让数据活得比容器久

<a id="容器重启后哪些文件能留下"></a>
<a id="步骤-1先看路径来源"></a>
<a id="步骤-2比较两种写入"></a>
<a id="步骤-3只替换容器"></a>
<a id="步骤-4再替换-pod"></a>
<a id="步骤-5核对退出后的归属"></a>
<a id="挂载引用与文件视图"></a>
<a id="按身份定义生命周期"></a>

第七部分 配置、数据与变更

容器里的文件重启一次就消失，把外面的目录挂进容器就能保住数据吗？目录归 Pod 还是归节点，寿命差多远，为什么目录挂上了却写不进去？

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/volume-mount) · 约 28 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课我们把配置和密钥从镜像里拆了出来。它们都是「外部写好、程序只读」的东西。但只要应用一上线，就会产生另一类文件：用户发来的笔记、上传的附件、数据库写入的记录。

在第二部分讲 OverlayFS 时我们见过，容器运行期写出来的文件落在最顶上的可写层里，容器一旦换掉，那一层随之消失。

在 Kubernetes 里，一个容器随时可能崩溃重启，一个 Pod 也随时可能因为发布、驱逐或节点故障被删掉重建。

要想让数据活得比容器久，办法是把容器外面的目录接进容器，这个接进来的目录在 Kubernetes 里叫做卷（Volume）。但同样叫卷，不同种类的卷寿命完全不同。

为了把差别看清楚，我们在 node-2 上同时建三个 Pod，跑同一份 notes 镜像（v2），区别只在 notes.txt 写到哪里：

- in-layer：不挂卷，直接写进容器自己的可写层；
- in-empty：挂一个 emptyDir 卷到 `/data`，由 kubelet 在节点上随 Pod 新建一个空目录；
- in-host：挂一个 hostPath 卷，直接把 node-2 上的 `/var/tmp/notes-lab` 目录接进 `/data`。

```yaml
# 三份 notes，都在 node-2，区别只在 notes.txt 写到哪
apiVersion: v1
kind: Pod
metadata: {name: in-layer, namespace: demo}
spec:
  nodeName: node-2
  containers: [{name: in-layer, image: "docker.io/library/notes:v2"}]                 # 写进容器自己的可写层
---
apiVersion: v1
kind: Pod
metadata: {name: in-empty, namespace: demo}
spec:
  nodeName: node-2
  containers:
  - name: in-empty
    image: docker.io/library/notes:v2
    env: [{name: NOTES_DIR, value: /data}]
    volumeMounts: [{name: data, mountPath: /data}]
  volumes: [{name: data, emptyDir: {}}]                                               # 跟着 Pod 走
---
apiVersion: v1
kind: Pod
metadata: {name: in-host, namespace: demo}
spec:
  nodeName: node-2
  containers:
  - name: in-host
    image: docker.io/library/notes:v2
    env: [{name: NOTES_DIR, value: /data}]
    volumeMounts: [{name: data, mountPath: /data}]
  volumes: [{name: data, hostPath: {path: /var/tmp/notes-lab, type: DirectoryOrCreate}}]   # 机器上的目录，跟着机器走
```

这里用 `nodeName` 固定节点纯粹是为了做对照实验，生产环境不要用它绕过调度器。

我们还准备了一个辅助脚本 ask.sh，用来给三个 Pod 各写一条内容，或者同时读出三个 Pod 的重启次数和保存的笔记。

## 三次打击：容器重启、同机重建、换机重建

先看第一次打击：程序进程崩溃，容器原地重启。

我们往三个 Pod 里各写入一条「周三开会」，确认都读得出来，然后到 node-2 上直接用 `kill -KILL` 杀掉三个 notes 进程（进程号 122201、122264、122219），等 kubelet 原地拉起新容器再读一次：

```console
[node-1]$ kubectl apply -f pods.yaml; kubectl wait --for=condition=Ready pod --all --timeout=60s >/dev/null; ./ask.sh write "周三开会"; ./ask.sh read
pod/in-layer created
pod/in-empty created
pod/in-host created
in-layer  重启 0 次：周三开会 
in-empty  重启 0 次：周三开会 
in-host  重启 0 次：周三开会 
[node-2]$ kill -KILL 122201 122264 122219
[node-1]$ kubectl get pods; ./ask.sh read
NAME       READY   STATUS    RESTARTS     AGE
in-empty   1/1     Running   1 (6s ago)   10s
in-host    1/1     Running   1 (6s ago)   10s
in-layer   1/1     Running   1 (6s ago)   10s
in-layer  重启 1 次：
in-empty  重启 1 次：周三开会 
in-host  重启 1 次：周三开会 
```

三个 Pod 的 RESTARTS 都变成了 1，但 Pod 本身没换。in-layer 的笔记空了，因为新容器从镜像重新起步，旧容器的可写层被丢弃。

in-empty 和 in-host 的目录在容器外面，新容器起来后重新接上同一个目录，笔记安然无恙。

再看第二次打击：把三个 Pod 删掉，在原来的 node-2 上按同一份清单重建。

先猜一下：把三个 Pod 删掉，立即在原来的 node-2 上用同一份 YAML 重新创建。此时谁还能读出「周三开会」？

1. `in-empty` 和 `in-host` 都能读出来，因为还在同一台机器上、Pod 名字也没变
2. 只有 `in-host` 能读出来，`in-empty` 的目录已经随着旧 Pod 被删掉了
3. 三个全都空了，删 Pod 会清空一切挂载目录

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

名字相同不代表是同一个 Pod，新 Pod 有全新的 UID。`emptyDir` 的寿命绑定在 Pod 上，旧 Pod 删除时 kubelet 会清掉它的卷目录；只有归节点管辖的 `hostPath` 留了下来。

</details>

执行删除再重建，立刻读一次三个 Pod：

```console
[node-1]$ kubectl delete -f pods.yaml; kubectl apply -f pods.yaml; kubectl wait --for=condition=Ready pod --all --timeout=60s >/dev/null; ./ask.sh read
pod "in-layer" deleted from demo namespace
pod "in-empty" deleted from demo namespace
pod "in-host" deleted from demo namespace
pod/in-layer created
pod/in-empty created
pod/in-host created
in-layer  重启 0 次：
in-empty  重启 0 次：
in-host  重启 0 次：周三开会 
```

in-empty 也空了。<strong>容器重启和 Pod 重建是两件完全不同的事</strong>：容器重启时 Pod 还在，emptyDir 跟着活下来，适合放临时缓存或同 Pod 内多个容器共享的中转文件。

而滚动发布、节点排空、控制器补位全都是「换新 Pod」，emptyDir 一定会随之清空。

那是不是改用 hostPath 把数据存在机器目录里就稳妥了？看第三次打击：把三个 Pod 再删一次，这一次调度到 node-3 上重建，再去 node-2 和 node-3 上看目录：

```console
[node-1]$ kubectl delete -f pods.yaml; sed s/node-2/node-3/ pods.yaml | kubectl apply -f -; kubectl wait --for=condition=Ready pod --all --timeout=60s >/dev/null; ./ask.sh read
pod "in-layer" deleted from demo namespace
pod "in-empty" deleted from demo namespace
pod "in-host" deleted from demo namespace
pod/in-layer created
pod/in-empty created
pod/in-host created
in-layer  重启 0 次：
in-empty  重启 0 次：
in-host  重启 0 次：
[node-2]$ ls -l /var/tmp/notes-lab; cat /var/tmp/notes-lab/notes.txt
total 4
-rw-r--r-- 1 root root 13 Dec 26 02:28 notes.txt
周三开会
[node-3]$ ls -l /var/tmp/notes-lab
total 0
```

这一回三个全空。笔记并没有丢，它还好端端躺在 node-2 的 `/var/tmp/notes-lab/notes.txt` 里，只是新 Pod 落到了 node-3。

更棘手的是，DirectoryOrCreate 顺手在 node-3 上自动建了一个空目录，应用照常启动，没有任何报错。如果是数据库换台机器起来看到空目录，可能直接重新初始化一份空库，比报错更危险。

此外，hostPath 把宿主机目录直接交给容器，路径一旦写宽（比如 `/`），容器就拿到了整台机器的文件系统。因此 hostPath 只适合日志采集这类本来就要读宿主机文件的系统组件，不适合存业务数据。

下面这张互动图演示了这三次打击里三份数据的去留，先点「下一步」依次经过容器重启、同机重建和换机重建，重点观察最后一步 node-2 与 node-3 的目录差别。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/volume-mount)

## 卷在宿主机上长什么样：tmpfs、bind mount 与投影卷

刚才我们一直在说「把外面的目录接进容器」，在 Linux 上到底是怎么接的？

我们在 node-2 上建一个名为 kinds 的 Pod，一次放进四种卷用法：普通磁盘 emptyDir（`/disk`）、内存型 emptyDir（`/memory`，`medium: Memory`，上限 16Mi）。

此外还有复用了 disk 卷但只挂其中 sub 子目录的 subPath（`/only-one`），以及一个把 ConfigMap、Pod 标签和 ServiceAccount 令牌拼进同一目录的投影卷 projected（`/mixed`）。

```yaml
# 一个 Pod 里放几种卷，看它们各是怎么挂上来的
apiVersion: v1
kind: ConfigMap
metadata: {name: conf, namespace: demo}
data: {a.txt: "aaa", b.txt: "bbb"}
---
apiVersion: v1
kind: Pod
metadata: {name: kinds, namespace: demo, labels: {app: kinds}}
spec:
  nodeName: node-2
  containers:
  - name: kinds
    image: registry.k8s.io/e2e-test-images/busybox:1.36.1-1
    command: [sleep, "86400"]
    volumeMounts:
    - {name: disk, mountPath: /disk}
    - {name: memory, mountPath: /memory}
    - {name: disk, mountPath: /only-one, subPath: sub}
    - {name: mixed, mountPath: /mixed}
  volumes:
  - {name: disk, emptyDir: {}}
  - {name: memory, emptyDir: {medium: Memory, sizeLimit: 16Mi}}
  - name: mixed                      # 投影卷：把几个来源拼进同一个目录
    projected:
      sources:
      - {configMap: {name: conf, items: [{key: a.txt, path: a.txt}]}}
      - {downwardAPI: {items: [{path: labels, fieldRef: {fieldPath: metadata.labels}}]}}
      - {serviceAccountToken: {path: token, expirationSeconds: 3600}}
```

我们在容器里分别往 `/disk/x` 和 `/only-one/y` 写字，看容器内的目录结果，再到 node-2 上查 kubelet 为这个 Pod（UID `8f58e813-...`，容器进程号 124163）建好的宿主机目录、宿主机挂载表和容器内的 `/proc/124163/mountinfo`：

```console
[node-1]$ kubectl apply -f kinds.yaml; kubectl wait --for=condition=Ready pod kinds --timeout=60s; kubectl exec kinds -- sh -c "echo hello > /disk/x; echo hello > /only-one/y; ls -l /disk /disk/sub /only-one; ls /mixed; cat /mixed/labels; echo"
configmap/conf created
pod/kinds created
pod/kinds condition met
/disk:
total 4
drwxrwxrwx    2 root     root            15 Dec 25 18:29 sub
-rw-r--r--    1 root     root             6 Dec 25 18:29 x

/disk/sub:
total 4
-rw-r--r--    1 root     root             6 Dec 25 18:29 y

/only-one:
total 4
-rw-r--r--    1 root     root             6 Dec 25 18:29 y
a.txt
labels
token
app="kinds"
[node-2]$ ls /var/lib/kubelet/pods/8f58e813-441c-4367-8ab4-909a79c4e592/volumes /var/lib/kubelet/pods/8f58e813-441c-4367-8ab4-909a79c4e592/volumes/*
/var/lib/kubelet/pods/8f58e813-441c-4367-8ab4-909a79c4e592/volumes:
kubernetes.io~empty-dir
kubernetes.io~projected

/var/lib/kubelet/pods/8f58e813-441c-4367-8ab4-909a79c4e592/volumes/kubernetes.io~empty-dir:
disk
memory

/var/lib/kubelet/pods/8f58e813-441c-4367-8ab4-909a79c4e592/volumes/kubernetes.io~projected:
kube-api-access-x7ksg
mixed
[node-2]$ findmnt -o TARGET,FSTYPE,SIZE | grep 8f58e813-441c-4367-8ab4-909a79c4e592
├─/var/lib/kubelet/pods/8f58e813-441c-4367-8ab4-909a79c4e592/volumes/kubernetes.io~empty-dir/memory                              tmpfs          16M
├─/var/lib/kubelet/pods/8f58e813-441c-4367-8ab4-909a79c4e592/volumes/kubernetes.io~projected/kube-api-access-x7ksg               tmpfs         2.3G
├─/var/lib/kubelet/pods/8f58e813-441c-4367-8ab4-909a79c4e592/volumes/kubernetes.io~projected/mixed                               tmpfs         2.3G
└─/var/lib/kubelet/pods/8f58e813-441c-4367-8ab4-909a79c4e592/volume-subpaths/disk/kinds/2                                        xfs          18.9G
[node-2]$ awk '$5 ~ "^/(disk|memory|only-one|mixed)" {print $5, "←", $4, "（" $(NF-2) "）"}' /proc/124163/mountinfo
/disk ← /var/lib/kubelet/pods/8f58e813-441c-4367-8ab4-909a79c4e592/volumes/kubernetes.io~empty-dir/disk （xfs）
/memory ← / （tmpfs）
/only-one ← /var/lib/kubelet/pods/8f58e813-441c-4367-8ab4-909a79c4e592/volumes/kubernetes.io~empty-dir/disk/sub （xfs）
/mixed ← / （tmpfs）
```

把这四段输出合在一起读，整条挂载链路就看得清了。

在宿主机上，kubelet 给每个 Pod 按 UID 建了一套私有目录 `/var/lib/kubelet/pods/<UID>/volumes/`，按插件种类把各个卷准备好。

先看四种卷的底座。disk 甚至没有出现在 findmnt 列表里，它只是宿主机 xfs 分区上的一个普通目录（默认 emptyDir 在磁盘上，不是内存里）。

memory 显式写了 `medium: Memory`，kubelet 才专门挂了一块 16M 的 tmpfs 内存盘，注意往里面写的数据会计入容器的内存用量。mountinfo 里 `/memory` 和 `/mixed` 的来源都写着 `/`，因为 tmpfs 本身就是独立的内存文件系统，直接从自己的根目录挂进容器。

再看 `/only-one`：往 `/only-one/y` 写的文件，从 `/disk/sub/y` 一样能看见。mountinfo 显示，`/only-one` 其实就是把 disk 目录里的 sub 子目录通过第一部分讲过的 bind mount 单独接了出来（findmnt 末尾那行 `volume-subpaths/disk/kinds/2` 是 kubelet 为 subPath 准备的中转挂载点）。

这正是 subPath 的常见用途：多份用途共用同一块盘，各占各的子目录，互不干扰。

再看 `/mixed`：投影卷把 ConfigMap 里的 a.txt、Pod 自身的元数据标签 labels（Downward API）以及访问 API Server 用的短期令牌 token 合并进同一个 tmpfs 目录里。

列表里另一个自动冒出来的 kube-api-access-x7ksg 也是投影卷，每个 Pod 默认都会挂上它来和 API Server 通信，具体结构留到第八部分认证一课拆解。

至于这些动作发生的时机，翻开 kubelet 同步 Pod 的源码，在 `pkg/kubelet/kubelet.go` 中紧挨着容器创建之前写得很清楚：

`pkg/kubelet/kubelet.go:2071-2072`（Kubernetes v1.34.10）

```go
	// Wait for volumes to attach/mount
	if err := kl.volumeManager.WaitForAttachAndMount(ctx, pod); err != nil {
```

kubelet 必须先等所有卷在宿主机上准备并挂载妥当，才会接着把路径交给容器运行时去创建容器。这个次序，直接决定了后面卷挂不上时会看到什么。

## 挂上去了，为什么写不进去：非 root 与 fsGroup

在安全规范稍严的集群里，应用容器通常不允许用 root（UID 0）运行，而是指定一个普通用户，比如 1000。这时候经常会遇到「卷明明挂上去了，程序一写就报 permission denied」。

我们在 node-2 上同时建三个以 `runAsUser: 1000, runAsGroup: 1000` 运行的 Pod：

- host-dir：挂刚才那几次打击之后留在 node-2 上的 `/var/tmp/notes-lab`；
- no-group：挂一个普通 emptyDir；
- with-group：同样挂 emptyDir，但在 Pod 的 `securityContext` 里多加一行 `fsGroup: 2000`。

```yaml
# 程序不用 root 身份运行（用户 1000），卷还能写吗
apiVersion: v1
kind: Pod
metadata: {name: host-dir, namespace: demo}
spec:
  nodeName: node-2
  securityContext: {runAsUser: 1000, runAsGroup: 1000}
  containers: [{name: host-dir, image: "docker.io/library/notes:v2", env: [{name: NOTES_DIR, value: /data}], volumeMounts: [{name: data, mountPath: /data}]}]
  volumes: [{name: data, hostPath: {path: /var/tmp/notes-lab}}]
---
apiVersion: v1
kind: Pod
metadata: {name: no-group, namespace: demo}
spec:
  nodeName: node-2
  securityContext: {runAsUser: 1000, runAsGroup: 1000}
  containers: [{name: no-group, image: "docker.io/library/notes:v2", env: [{name: NOTES_DIR, value: /data}], volumeMounts: [{name: data, mountPath: /data}]}]
  volumes: [{name: data, emptyDir: {}}]
---
apiVersion: v1
kind: Pod
metadata: {name: with-group, namespace: demo}
spec:
  nodeName: node-2
  securityContext: {runAsUser: 1000, runAsGroup: 1000, fsGroup: 2000}      # 只多了 fsGroup
  containers: [{name: with-group, image: "docker.io/library/notes:v2", env: [{name: NOTES_DIR, value: /data}], volumeMounts: [{name: data, mountPath: /data}]}]
  volumes: [{name: data, emptyDir: {}}]
```

往三个 Pod 各发一次写入请求，然后到 node-2 上核对三个目录的属主权限（两个 Pod UID 里，`f7edffff-...` 是 no-group，`eebbf9cd-...` 是 with-group），以及 `with-group` 进程（124747）的组列表：

```console
[node-1]$ kubectl apply -f user.yaml; kubectl wait --for=condition=Ready pod host-dir no-group with-group --timeout=60s >/dev/null; for p in host-dir no-group with-group; do echo "$p：$(curl -s -d 你好 -w "[%{http_code}]" http://$(kubectl get pod $p -o jsonpath="{.status.podIP}"):8080/)"; done
pod/host-dir created
pod/no-group created
pod/with-group created
host-dir：open /data/notes.txt: permission denied
[500]
no-group：[200]
with-group：[200]
[node-2]$ ls -ldn /var/tmp/notes-lab; for u in f7edffff-0324-4abc-af8e-afc9d486ae80 eebbf9cd-c03f-48e6-ab66-f48eb2ac995a; do ls -lan /var/lib/kubelet/pods/$u/volumes/kubernetes.io~empty-dir/data | grep -v '\.\.'; done; grep -E '^(Uid|Gid|Groups)' /proc/124747/status
drwxr-xr-x 2 0 0 23 Dec 26 02:28 /var/tmp/notes-lab
total 4
drwxrwxrwx 2    0    0 23 Dec 26 02:29 .
-rw-r--r-- 1 1000 1000  7 Dec 26 02:29 notes.txt
total 4
drwxrwsrwx 2    0 2000 23 Dec 26 02:29 .
-rw-r--r-- 1 1000 2000  7 Dec 26 02:29 notes.txt
Uid:	1000	1000	1000	1000
Gid:	1000	1000	1000	1000
Groups:	1000 2000 
```

逐个拆开看。

host-dir 报了 500 `permission denied`。因为 `/var/tmp/notes-lab` 的属主是 0:0（root），权限是 `drwxr-xr-x`，其他用户只有读和进入权限，不能写。

把目录挂进容器不会改变它原本的属主和权限，而且 fsGroup 对 hostPath 不生效。

no-group 能写成功，是因为 emptyDir 创建出来权限就是 `drwxrwxrwx`，所有人都能写。所以在这里 no-group 与 with-group 都能成功，还看不出「非 fsGroup 不可」的场景。

真正非它不可的是默认属主为 root 且其他用户不可写的持久云盘，下一课会拿同一块盘，做加与不加 fsGroup 的直接对照。

但这里可以清楚地看到 `fsGroup: 2000` 实际改了什么：目录属组从 0 变成了 2000，权限多了一个 `s` 位（`drwxrwsrwx`），容器进程多了附加组 2000，之后在里面新建的 notes.txt 自动继承了 2000 组。

对照 kubelet 源码 `pkg/volume/volume_linux.go`，它做的正是这两件事：把目录和文件 `Lchown` 改属组，再给目录加上 setgid（`s` 位）与组写权限：

`pkg/volume/volume_linux.go:149-150`（Kubernetes v1.34.10）

```go
func changeFilePermission(filename string, fsGroup *int64, readonly bool, info os.FileInfo) error {
	err := os.Lchown(filename, -1, int(*fsGroup))
```

`pkg/volume/volume_linux.go:166-176`（Kubernetes v1.34.10）

```go
	mask := rwMask
	if readonly {
		mask = roMask
	}

	if info.IsDir() {
		mask |= os.ModeSetgid
		mask |= execMask
	}

	err = os.Chmod(filename, info.Mode()|mask)
```

这样不管目录原本属于哪个用户，只要把卷交给一个公共组、再让容器进程加入这个组，非 root 程序就能顺利读写。

## 卷挂不上时会发生什么

最后来看值班演练 mount-fail 里最常见的一幕：如果 Pod 引用的卷并不存在，会卡在哪里，又该怎么排？

我们在 node-2 上建两个注定挂不上的 Pod：no-config 挂载一个不存在的 ConfigMap not-exist；no-dir 挂载一个不存在的宿主机目录 `/var/tmp/not-exist`，并且明确要求 `type: Directory`（不存在不许自动建）。

```yaml
# 两种挂不上的情况
apiVersion: v1
kind: Pod
metadata: {name: no-config, namespace: demo}
spec:
  nodeName: node-2
  containers: [{name: notes, image: "docker.io/library/notes:v2", volumeMounts: [{name: c, mountPath: /etc/notes}]}]
  volumes: [{name: c, configMap: {name: not-exist}}]
---
apiVersion: v1
kind: Pod
metadata: {name: no-dir, namespace: demo}
spec:
  nodeName: node-2
  containers: [{name: notes, image: "docker.io/library/notes:v2", volumeMounts: [{name: d, mountPath: /data}]}]
  volumes: [{name: d, hostPath: {path: /var/tmp/not-exist, type: Directory}}]
```

提交后等 12 秒看状态和 `FailedMount` 事件，然后再把缺的 `not-exist` ConfigMap 补上，看 `no-config` 要不要重建：

```console
[node-1]$ kubectl apply -f broken.yaml; sleep 12; kubectl get pods no-config no-dir; kubectl get events --field-selector reason=FailedMount -o custom-columns=POD:.involvedObject.name,次数:.count,内容:.message
pod/no-config created
pod/no-dir created
NAME        READY   STATUS              RESTARTS   AGE
no-config   0/1     ContainerCreating   0          13s
no-dir      0/1     ContainerCreating   0          13s
POD         次数    内容
no-config   5     MountVolume.SetUp failed for volume "c" : configmap "not-exist" not found
no-dir      5     MountVolume.SetUp failed for volume "d" : hostPath type check failed: /var/tmp/not-exist is not a directory
[node-1]$ kubectl create cm not-exist --from-literal=NOTES_TITLE=来了; A=$(date +%s); kubectl wait --for=condition=Ready pod no-config --timeout=120s; echo "补上以后等了 $(( $(date +%s)-A )) 秒"
configmap/not-exist created
pod/no-config condition met
补上以后等了 4 秒
```

正好印证了前面那行 kubelet 源码：卷没准备好，容器不会被创建，两个 Pod 都停在 `ContainerCreating`。

这时 `kubectl logs` 看不到任何应用日志，必须看 Pod 事件里的 `FailedMount`，里面直接点明了缺哪一个卷、为什么失败。

还可以和上一课对比一下：同样是缺少 ConfigMap，以环境变量方式引用时报 `CreateContainerConfigError`，以卷目录方式挂载时则停在 `ContainerCreating`。

同时，kubelet 会按逐步拉长的间隔持续重试（最长退避约两分钟）。所以我们把 not-exist 补上之后，不用删 Pod，4 秒后 no-config 自己就进入 Ready。

## 总结

卷本质上是 kubelet 在创建容器之前，把宿主机上准备好的目录通过 bind mount 或 tmpfs 接进容器文件系统；数据能活多久，取决于这个目录归谁管。

容器自己的可写层随容器重启消失；emptyDir 归 Pod 管，能熬过容器重启，熬不过 Pod 删除重建；hostPath 归单台节点管，能熬过同机重建，但 Pod 换到另一台节点就看不见旧文件，还带来宿主机安全风险。

权限方面，挂载不会改变目录原本的属主，非 root 进程遇到写不进卷目录时，靠 fsGroup 统一改卷的属组并让进程加入该组；卷挂不上时 Pod 会停在 `ContainerCreating`，查 `FailedMount` 事件补齐即可自动恢复。

走到这里，一个关键的缺口已经摆在面前：凡是要长期留住的业务数据，既不能绑死在某一个 Pod 上，也不能绑死在某一台节点上。数据必须独立于 Pod 和节点之外，谁需要就接到哪台机器上。下一课我们来看持久卷与 CSI。

## 换个地方想一想

应用把上传的文件写进了挂载为 `emptyDir` 的 `/data` 目录。下面哪种操作之后，`/data` 里已写好的文件<strong>不会</strong>丢失？

1. 业务进程内存溢出被内核 OOM Kill，kubelet 在同一个 Pod 内把容器重启了一次
2. 执行了一次 Deployment 滚动更新，新 Pod 恰好被调度到了同一台节点上
3. 使用 `kubectl delete pod` 删掉该 Pod，由 ReplicaSet 在同一台节点上重建一个新 Pod

<details>
<summary>看答案与理由</summary>

答案：第 1 项。

`emptyDir` 的生命周期绑定在 Pod 上，而不是容器上。容器崩溃原地重启时 Pod 没有换，目录和文件都在；而滚动更新或删 Pod 重建都会创建拥有全新 UID 的新 Pod，旧的 `emptyDir` 随之清除。

</details>

## 来源

2026-12-26 实测，同一次会话（02:28:47 至 02:30:24）；Kubernetes v1.34.10，除一处换到 node-3 外均固定在 node-2，全部路径与进程输出为实测原值。

- [Volumes (v1.34)](<https://v1-34.docs.kubernetes.io/docs/concepts/storage/volumes/>)：emptyDir、hostPath 等各类卷的生命周期与用法说明
- [Projected Volumes (v1.34)](<https://v1-34.docs.kubernetes.io/docs/concepts/storage/projected-volumes/>)：投影卷如何将 ConfigMap、Downward API 与令牌合并挂载
- [Configure a Security Context for a Pod or Container (v1.34)](<https://v1-34.docs.kubernetes.io/docs/tasks/configure-pod-container/security-context/#set-the-security-context-for-a-pod>)：runAsUser、runAsGroup 与 fsGroup 的配置及作用说明
- [kubelet.go (v1.34.10)](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/kubelet/kubelet.go#L2071-L2072>)：kubelet 在创建容器前先等待卷附着与挂载的源码位置
- [volume\_linux.go (v1.34.10)](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/volume/volume_linux.go#L149-L176>)：kubelet 应用 fsGroup 修改目录属组与 setgid 权限位的源码

## 相关的值班

- [wiki 升级了 22 分钟，新 Pod 还没建起来](mount-fail.md)

上一篇：[配置与密钥：把环境差异从镜像里拆出来](config-secret.md) · 下一篇：[持久卷与 CSI：让存储脱离单台机器](pvc-csi.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
