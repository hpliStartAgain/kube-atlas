# kubelet：把一行字变成一个进程

<a id="kubelet-调谐"></a>
<a id="步骤-1从-pod-uid-关联到-cri-对象"></a>
<a id="步骤-2从容器-id-关联到-task-与-shim"></a>
<a id="步骤-3读-cgroup-限额对应-requests-与-limits"></a>
<a id="步骤-4状态回报与故障分层"></a>
<a id="步骤-5清理后回读运行残留与元数据分开看"></a>
<a id="syncpod期望与当前的差异计算"></a>
<a id="pleg状态回报与静态-pod-的例外"></a>

第八部分 控制面与节点深潜

etcd 里写着，这个 Pod 应该在 node-2 上。可是写在纸上的东西，要有人去做。这一课站到 node-2 的 kubelet 里面，看它怎样对着清单干活，崩了怎么重来，删掉怎么收拾。最后把它身边的 containerd 卡住，看一台还在按时报平安的机器，到底还能不能干活。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/kubelet-sync) · 约 32 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课停在一行字上。etcd 里写着，有个 Pod 应该在某台机器上，`nodeName` 已经填好了。可是到那台机器上去看，什么进程都没有。

每台机器上都有一个一直开着的程序，叫 kubelet。看到这行字，把它变成进程，就是它的事。

第五部分里，我们从外面看过一个 Pod 的一生，也到 containerd 那一侧看过沙箱和容器。这一课站到 kubelet 里面，看它怎样想、怎样做。

## 从收到一行字，到进程跑起来

我们回到三台真的机器上：node-1 是控制面，node-2 和 node-3 干活。这一课的 Pod 我都固定在 node-2，这样只要盯着一台机器的日志就够了。

有一件事要先交代。kubelet 平时只记很少的日志，看不到每一步在做什么。我把 node-2 上的日志级别临时调到了 4，做完再改回去。你在自己的集群上看不到下面这么多行，是正常的。

现在提交一个 notes。它只有一个容器，挂着一个临时目录，每秒做一次就绪检查：

```console
[node-1]$ date +%T.%3N; kubectl apply -f notes.yaml -f svc.yaml; kubectl wait --for=condition=Ready pod/notes --timeout=60s; date +%T.%3N
04:07:16.019
pod/notes created
service/notes created
pod/notes condition met
04:07:17.558
```

从提交到就绪，一秒半。这一秒半里 kubelet 做了什么？

`klog.sh` 是我写的小脚本，从 kubelet 的日志里挑出某个 Pod 的行，只留三样：时刻、写这行日志的源文件、内容。长编号都截到前 12 位。先看前一半：

```console
[node-2]$ ./klog.sh "$(cat t0)" notes
04:07:16.335 kubelet.go "SyncLoop ADD" source="api" pods=["demo/notes"]
04:07:16.336 kubelet.go "SyncPod enter" 
...
04:07:16.355 status_manager.go "Status for pod updated successfully" statusVersion=1 phase=Pending
04:07:16.533 operation_generator.go "MountVolume.SetUp succeeded for volume \"data\" "
04:07:16.547 operation_generator.go "MountVolume.SetUp succeeded for volume \"kube-api-access-9s7m4\" "
04:07:16.647 volume_manager.go "All volumes are attached and mounted for pod"
04:07:16.647 kuberuntime_manager.go "computePodActions got for pod" podActions="KillPod: true, CreateSandbox: true, Attempt: 0, ContainersToStart: [0],ContainersToUpdate: map[], ContainersToKill: map[]"
...
04:07:16.647 kuberuntime_manager.go "Creating PodSandbox for pod"
```

`SyncLoop ADD` 是它收到了这个 Pod，`source="api"` 说明是从 API Server 那里听来的。离提交才过去 0.3 秒，这里面还包括了调度。1 毫秒以后，`SyncPod enter`，它开始办了。

它先往 API Server 写回一个 `Pending`，让大家知道这件事有人接了。然后准备目录：`data` 是我写的临时目录，`kube-api-access` 开头的那个，是每个 Pod 自带的令牌目录。容器一启动就要用它们，所以得先挂好。

接下来是最要紧的一行，`computePodActions`。它把应该有什么、机器上实际有什么，放在一起比一比，算出还差哪几步。答案是 `CreateSandbox: true`，要建一个沙箱；`ContainersToStart: [0]`，要启动第 0 个容器，也就是 notes。

同一行里的 `KillPod: true` 看着吓人，其实没有杀掉任何东西。沙箱还不存在的时候，它用这个标志表示要从头来。后面几个空的 `map[]` 可以跳过。

算完就动手。看后一半：

```console
04:07:16.846 kuberuntime_manager.go "Created PodSandbox for pod" podSandboxID="889bb1251551"
04:07:16.847 kuberuntime_manager.go "Creating container in pod" containerType="container" container="notes"
04:07:16.934 kubelet.go "SyncPod exit" isTerminal=false
...
04:07:17.532 kubelet.go "SyncLoop (PLEG): event for pod" event={"Type":"ContainerStarted","Data":"07bebc01cdfc"}
...
04:07:17.532 kubelet.go "SyncPod enter" 
...
04:07:17.532 kuberuntime_manager.go "computePodActions got for pod" podActions="KillPod: false, CreateSandbox: false, Attempt: 0, ContainersToStart: [],ContainersToUpdate: map[], ContainersToKill: map[]"
04:07:17.532 kubelet.go "SyncPod exit" isTerminal=false
04:07:17.542 status_manager.go "Status for pod updated successfully" statusVersion=2 phase=Running
...
04:07:17.551 status_manager.go "Status for pod updated successfully" statusVersion=3 phase=Running
```

沙箱建好了，编号 `889bb1251551`，接着建容器。`16.934`，`SyncPod exit`，这一轮办完了，前后 0.6 秒。

`17.532`，它知道容器起来了，于是又对了一遍。这一次 `CreateSandbox: false`，`ContainersToStart: []`，什么都不差。它把 `Running` 写回 API Server，9 毫秒以后就绪了，再写一次。你用 kubectl 看到的状态，就是它这样写上去的。

不过，中间动手的那几步，kubelet 是请 containerd 做的，它自己不起进程。换到 containerd 的日志，看同一段时间里它收到了什么：

```console
[node-2]$ journalctl -u containerd --since "$(cat t0)" -o short-precise --no-hostname | grep -E 'RunPodSandbox|CreateContainer|StartContainer' | ...
04:07:16.650 "RunPodSandbox for name:\"notes\" uid:\"b7070357-f404-4252-8580-d1ebd94cb0cd\" namespace:\"demo\""
04:07:16.846 "RunPodSandbox for name:\"notes\" uid:\"b7070357-f404-4252-8580-d1ebd94cb0cd\" namespace:\"demo\" returns sandbox id \"889bb1251551\""
04:07:16.851 "CreateContainer within sandbox \"889bb1251551\" for container name:\"notes\""
04:07:16.857 "CreateContainer within sandbox \"889bb1251551\" for name:\"notes\" returns container id \"07bebc01cdfc\""
04:07:16.858 "StartContainer for \"07bebc01cdfc\""
04:07:16.933 "StartContainer for \"07bebc01cdfc\" returns successfully"
```

这就是第五部分见过的三句话：建沙箱，建容器，启动容器。每一句都有两行，前一行是收到，后一行是办完。到 `16.933`，notes 已经在跑了。

现在退后一步，看整件事。应该有什么，实际有什么，差什么补什么，做完再对一遍。这正是控制器那一课的循环。<strong>kubelet 也是一个控制器，只不过它管的是一台机器上的进程。</strong>

源码把补的次序写成了一段注释：

`pkg/kubelet/kuberuntime/kuberuntime_manager.go:1205-1214`

```go
// SyncPod syncs the running pod into the desired pod by executing following steps:
//
//  1. Compute sandbox and container changes.
//  2. Kill pod sandbox if necessary.
//  3. Kill any containers that should not be running.
//  4. Create sandbox if necessary.
//  5. Create ephemeral containers.
//  6. Create init containers.
//  7. Resize running containers (if InPlacePodVerticalScaling==true)
//  8. Create normal containers.
```

第 1 步是算差什么，后面七步才是动手，用不着的就跳过。第 5 步是临时加进去调试用的容器，第 6 步是 init 容器，第 7 步是不重建 Pod 就改它的资源，下一课会用到。

kubelet 给每个 Pod 单独派了一个工人来走这几步，所以一个 Pod 卡在拉镜像上，不会让别的 Pod 跟着等。

你可能注意到，中间空着一段。容器 `16.933` 就启动好了，kubelet 到 `17.532` 才有动静。这 0.6 秒它在等什么？先放一放，下下节就讲。

## 拿着 UID，找到那个进程

先学一个值班时常用的本事。别人给你一个 Pod 的名字，你怎样在机器上找到它的进程？

从 API Server 问起，要它的 UID、容器编号和地址：

```console
[node-1]$ kubectl get pod notes -o jsonpath='{.metadata.uid}{"\n"}{.status.containerStatuses[0].containerID}{"\n"}{.status.podIP}{"\n"}'
b7070357-f404-4252-8580-d1ebd94cb0cd
containerd://07bebc01cdfc01736fa2a745afc8fbad020fc413db7da56ddf8df5b94f2e1204
198.51.100.101
```

名字删掉以后可以再用，UID 每个 Pod 都不一样，所以机器上的东西都按 UID 放。`containerd://` 说的是这个容器归谁管。

到 node-2 上，`levels.sh` 拿着名字，用 crictl 查出沙箱和容器的编号，再问出进程号，然后去 `/proc` 里读出其余几项：

```console
[node-2]$ ./levels.sh notes
Pod UID     b7070357-f404-4252-8580-d1ebd94cb0cd
sandbox     889bb12515513204cf2454c94f32fcf662f85b302915c1954f80c2b4d1bf8d61
容器        07bebc01cdfc01736fa2a745afc8fbad020fc413db7da56ddf8df5b94f2e1204
pause 进程  213265    notes 进程  213294
notes 的 cgroup  /kubepods.slice/kubepods-besteffort.slice/kubepods-besteffort-podb7070357_f404_4252_8580_d1ebd94cb0cd.slice/cri-containerd-07bebc01cdfc01736fa2a745afc8fbad020fc413db7da56ddf8df5b94f2e1204.scope
pause 的 cgroup  /kubepods.slice/kubepods-besteffort.slice/kubepods-besteffort-podb7070357_f404_4252_8580_d1ebd94cb0cd.slice/cri-containerd-889bb12515513204cf2454c94f32fcf662f85b302915c1954f80c2b4d1bf8d61.scope
父进程       213240 /usr/bin/containerd-shim-runc-v2 -namespace k8s.io -id 889bb12515513204cf2454c94f32fcf662f85b302915c1954f80c2b4d
```

从上往下是一条链：一个 Pod UID，对着一个沙箱、一个容器；沙箱里跑着 pause，容器里跑着 notes，各有进程号。

再看 cgroup 那一行。中间有一段 `kubepods-besteffort-pod`，后面跟着的就是 UID，只是横线换成了下划线。最后一段 `cri-containerd-` 后面，就是容器编号。

所以反过来也能找。机器上有个进程占了很多 CPU，你读一下 `/proc/<进程号>/cgroup`，就知道它是哪个 Pod、哪个容器的。

最后留意「父进程」。notes 的父亲是 shim，既不是 kubelet，也不是 containerd。第三部分我们就是这样说的：容器活多久，看 shim。这一点请先记着，本课最后一节要用。

## 每秒点一次名，才知道谁死了

现在回到那空着的 0.6 秒。kubelet 在等下一次点名。

它每隔一秒，向 containerd 要一份全部容器的名单，和上一份比一比。做这件事的部件叫 PLEG，是 Pod Lifecycle Event Generator 的缩写，意思是 Pod 生命周期事件的生成器。比较的部分很短：

`pkg/kubelet/pleg/generic.go:194-204`，节选

```go
func generateEvents(logger klog.Logger, podID types.UID, cid string, oldState, newState plegContainerState) []*PodLifecycleEvent {
	if newState == oldState {
		return nil
	}
	// ……
	switch newState {
	case plegContainerRunning:
		return []*PodLifecycleEvent{{ID: podID, Type: ContainerStarted, Data: cid}}
	case plegContainerExited:
		return []*PodLifecycleEvent{{ID: podID, Type: ContainerDied, Data: cid}}
	// ……
```

`oldState` 是上一份名单里的样子，`newState` 是这一份的。两次一样，就没有事。变成在跑了，报一个 `ContainerStarted`；变成退出了，报一个 `ContainerDied`。

所以容器死了，它不会马上知道。会晚多少？我起了 8 个只会睡觉的容器，每隔 1.37 秒杀掉一个，故意和一秒错开，再对照 containerd 和 kubelet 各是几点知道的：

```console
[node-2]$ ./pleg.sh '2026-12-26 04:07:26' '2026-12-26 04:07:41'
57f4f0677f5a  containerd 04:07:29.278  kubelet 04:07:29.695  差 0.42 秒
b9445d586e67  containerd 04:07:30.649  kubelet 04:07:31.707  差 1.06 秒
069ab7f3488d  containerd 04:07:32.022  kubelet 04:07:32.712  差 0.69 秒
29d7d5d5fe0b  containerd 04:07:33.395  kubelet 04:07:33.726  差 0.33 秒
9312ebc282c0  containerd 04:07:34.768  kubelet 04:07:35.737  差 0.97 秒
4d1d26d93a08  containerd 04:07:36.139  kubelet 04:07:36.745  差 0.61 秒
37e8023153e2  containerd 04:07:37.511  kubelet 04:07:37.757  差 0.25 秒
dc7a6c192eca  containerd 04:07:38.883  kubelet 04:07:39.775  差 0.89 秒
```

第一列是容器编号。containerd 一死就知道，因为有 shim 告诉它。kubelet 晚了 0.25 到 1.06 秒，全看死的那一刻落在两次点名中间的什么位置。

单看 kubelet 那一列的小数部分，695、707、712，一直到 775，一个挨着一个。这就是每秒一次的节拍，每次点名自己还要花十几毫秒，所以慢慢往后挪。

为什么不让 containerd 一有事就来说一声？通知可能漏掉，漏了就再也不知道；名单这次没拿到，下次还能对出来。这和控制器断线后重新 List 是同一个道理。由运行时主动通知的办法也有，在 v1.34 里还是默认关闭的试验功能。

现在可以把 kubelet 里面的样子说全了。它有一个大循环，叫 syncLoop，几样东西都能把它叫醒：API Server 那边的 Pod 变了，点名点出了变化，探针有了结果，还有隔一阵把没办完的 Pod 再过一遍。不管被谁叫醒，接下来做的都是上一节那一套，对一遍，补差的。

## 崩了又崩，越等越久

容器退出了，就该重新启动。可是，如果它一起来就死呢？

`crash` 这个 Pod 睡 2 秒就退出，退出码是 1。`restarts.sh` 盯着它，每多一次启动就记一行，状态里写着要等多久，也一起抄下来。这里的时刻来自 API，是 UTC，加上 8 小时才对得上前面的日志：

```console
[node-1]$ cat crash.yaml; kubectl apply -f crash.yaml; ./restarts.sh 500
...
  containers: [{name: crash, image: "registry.k8s.io/e2e-test-images/busybox:1.36.1-1", command: [sh, -c, "sleep 2; exit 1"]}]
pod/crash created
第一次启动 20:07:45
第 1 次重启：上次退出 20:07:47，这次启动 20:07:47，中间等了 0 秒
    back-off 10s
第 2 次重启：上次退出 20:07:49，这次启动 20:08:01，中间等了 12 秒
    back-off 20s
第 3 次重启：上次退出 20:08:03，这次启动 20:08:33，中间等了 30 秒
    back-off 40s
第 4 次重启：上次退出 20:08:35，这次启动 20:09:19，中间等了 44 秒
    back-off 1m20s
第 5 次重启：上次退出 20:09:21，这次启动 20:10:54，中间等了 93 秒
    back-off 2m40s
第 6 次重启：上次退出 20:10:56，这次启动 20:13:48，中间等了 172 秒
    back-off 5m0s
```

第一次立刻就重启了。从第二次开始要等，写着的等待是 10 秒、20 秒、40 秒，每次翻倍，到 5 分钟就不再加了。上限是 5 分钟，第七次我没有等到。

实际等的是 12、30、44、93、172 秒，都比写着的长，多的有十来秒。时间到了并没有闹钟去叫它，要等下一次轮到这个 Pod，才会真的启动。

这时候去看这个 Pod：

```console
[node-1]$ kubectl get pod crash; kubectl get events --field-selector involvedObject.name=crash -o custom-columns=次数:.count,原因:.reason,内容:.message
NAME    READY   STATUS             RESTARTS        AGE
crash   0/1     CrashLoopBackOff   6 (2m14s ago)   8m20s
次数       原因          内容
...
7        Started     Started container crash
26       BackOff     Back-off restarting failed container crash in pod crash_demo(6db549e8-068f-452f-be74-ace2606c648c)
```

`CrashLoopBackOff` 听上去像一种错误，它的意思其实是正在等下一次重启。真正的错误在上一次退出里，要看退出码，和 `kubectl logs --previous`。

`BackOff` 有 26 次，也别被它吓到。那是 kubelet 来看过 26 次，发现还没到点。真正启动过的只有 7 次。

知道了这个，有个常见的困惑就解开了。配置改好了，容器却好几分钟没有动静，它多半还在等。不想等，就把 Pod 删掉，让控制器重建一个。等待从 10 秒重新算起也有条件，要连续跑满大约 10 分钟再退出才行。

## 删除时的十秒，花在哪里

停一个容器，先发 `SIGTERM`，等一段宽限，还不走再发 `SIGKILL`，这是信号那一课讲过的。一个 Pod 里有两个容器，还写了 preStop，这段宽限怎么算？

`bye` 的宽限是 10 秒，里面有两个脾气不同的容器：

```yaml
  terminationGracePeriodSeconds: 10
  containers:
  - name: notes                                       # 听得懂 SIGTERM
    image: docker.io/library/notes:v2
    lifecycle: {preStop: {sleep: {seconds: 3}}}
  - name: deaf                                        # 对 SIGTERM 装作没听见
    image: registry.k8s.io/e2e-test-images/busybox:1.36.1-1
    command: [sh, -c, "trap '' TERM; while true; do sleep 1; done"]
```

notes 听得懂 `SIGTERM`，停之前先等 3 秒，滚动发布那一课用的就是这个写法。deaf 对 `SIGTERM` 装作没听见。

删掉它，看 kubelet 的日志：

```console
[node-2]$ ./klog.sh "$(cat t1)" bye ...
04:16:15.642 kubelet.go "SyncLoop DELETE" source="api" pods=["demo/bye"]
...
04:16:15.642 kuberuntime_container.go "Running preStop hook" containerName="notes" containerID="containerd://63d94559dc9d"
...
04:16:15.643 kuberuntime_container.go "Killing container with a grace period" containerName="deaf" containerID="containerd://f3b9856dc27c" gracePeriod=10
...
04:16:18.643 kuberuntime_container.go "PreStop hook completed" containerName="notes" containerID="containerd://63d94559dc9d"
04:16:18.643 kuberuntime_container.go "Killing container with a grace period" containerName="notes" containerID="containerd://63d94559dc9d" gracePeriod=7
04:16:18.716 kuberuntime_container.go "Container exited normally" containerName="notes" containerID="containerd://63d94559dc9d"
...
04:16:25.708 kuberuntime_container.go "Container exited normally" containerName="deaf" containerID="containerd://f3b9856dc27c"
...
04:16:26.206 kubelet.go "Pod termination unmounted volumes" 
...
04:16:26.214 kubelet.go "Pod termination removed cgroups" 
...
04:16:26.229 status_manager.go "Pod fully terminated and removed from etcd"
```

答案在两个 `gracePeriod` 里。deaf 是 10，notes 是 7，少掉的 3 秒就是 preStop 花掉的。倒计时在收到删除的那一刻就开始了，preStop 也算在里面。

notes 还剩 7 秒，用了不到 0.1 秒就退出了。deaf 等满了 10 秒。它那一行也写着 `exited normally`，别当真，containerd 的日志里记着，`25.657` 它是被强行杀掉的，退出码 137。

两个都停了，还没有完。沙箱要拆，卷要卸，cgroup 要删，都收拾干净了，最后一行才说，对象从 etcd 里去掉了。我那条 `kubectl delete` 一共等了 10.7 秒，几乎全是在等 deaf。

<strong>一个不理 `SIGTERM` 的容器，会拖住整个 Pod。</strong> 你的发布总是慢，不妨先去看看有没有这样的容器。

## 不问 API Server，也能跑一个 Pod

到这里为止，kubelet 的清单都是从 API Server 听来的。那 API Server 自己由谁来启动？它要是也做成 Pod，在它起来之前，又没有地方可以提交。

所以 kubelet 还会看另一个地方，就是本机的一个目录，`/etc/kubernetes/manifests`。里面放着什么 Pod，它就运行什么。这样的叫静态 Pod。我在 node-2 上放一份进去，再看日志：

```console
[node-2]$ cat static.yaml; date +%T.%3N; cp static.yaml /etc/kubernetes/manifests/notes-static.yaml
apiVersion: v1
kind: Pod
metadata: {name: notes-static, namespace: demo, labels: {app: notes-static}}
spec:
  containers: [{name: notes, image: "docker.io/library/notes:v2"}]
04:16:29.171
[node-2]$ ./klog.sh "-15s" notes-static ...
04:16:29.230 kubelet.go "SyncLoop ADD" source="file" pods=["demo/notes-static-node-2"]
04:16:29.240 kubelet.go "Creating a mirror pod for static pod"
...
04:16:30.218 kubelet.go "SyncLoop (PLEG): event for pod" event={"Type":"ContainerStarted","Data":"aeac2f95b1cb"}
```

文件放进去 59 毫秒，它就看到了，这次写的是 `source="file"`。后面的事和刚才一样，对一遍，补上。除了这两个来源，还可以让它从一个网址上取，道理相同。

第二行是新东西，`Creating a mirror pod`。它去 API Server 那里登记了一个影子，好让你用 kubectl 也看得到。官方叫镜像 Pod，这里的「镜像」是镜子里的像，和容器镜像没有关系。

影子长这样，我去掉了几条注解：

```console
[node-1]$ kubectl get pod notes-static-node-2 -o json | jq ...
{"name":"notes-static-node-2","uid":"3cdf8c93-5db0-4941-a8eb-cc25c9438f55","annotations":{...,"kubernetes.io/config.source":"file"},"owner":"Node"}
```

名字后面加上了机器名，注解里写着它来自文件，主人是 Node，没有哪个控制器管着它。

先猜一下：我在 node-1 上用 `kubectl delete` 删掉 `notes-static-node-2`，node-2 上那个 notes 进程会怎么样？

1. 收到 SIGTERM 退出，kubelet 再起一个新的
2. 退出，不再回来
3. 什么也不会发生，还是原来那个进程

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

删掉的只是 API Server 里的影子。kubelet 认的是机器上那份文件，文件还在，「应该有什么」就没有变，进程不用动。它只会发现影子没了，再去补一个。

</details>

删一次看看：

```console
[node-1]$ kubectl delete pod notes-static-node-2; sleep 3; kubectl get pod notes-static-node-2 -o custom-columns='名字:.metadata.name,UID:.metadata.uid,建于:.metadata.creationTimestamp,容器启动于:.status.containerStatuses[0].state.running.startedAt'
pod "notes-static-node-2" deleted from demo namespace
名字                    UID                                    建于                     容器启动于
notes-static-node-2   07366abe-b79f-42f3-8746-6b58bbee909e   2026-12-25T20:16:36Z   2026-12-25T20:16:29Z
[node-2]$ crictl ps --name notes -o json | ...; date +%T; rm /etc/kubernetes/manifests/notes-static.yaml; sleep 25; crictl pods --name notes-static | wc -l
notes-static-node-2 aeac2f95b1cb
notes 07bebc01cdfc
04:16:39
1
[node-1]$ kubectl get pod notes-static-node-2
Error from server (NotFound): pods "notes-static-node-2" not found
```

UID 换了，影子是 20:16:36 新建的，容器却还是 20:16:29 启动的那个。编号 `aeac2f95b1cb`，和刚才日志里的一样。（它下面那个 notes 是第一节留下的。）

真要停掉它，得去删文件。04:16:39 删掉，25 秒以后，`crictl pods` 只剩一行表头，node-1 上也查不到了。

用 kubeadm 装的集群，API Server、etcd、调度器和 controller-manager 都是这样起来的。所以 API Server 自己倒了，kubelet 也能把它拉起来，用不着先问谁。

## 报平安，和能干活，是两件事

最后一个问题。控制面离得远，它怎么知道 node-2 还好好的？

办法是让 kubelet 定时报平安。每台机器在 API Server 那里有一个很小的对象，叫租约，内容差不多就是一个时间。

它和 etcd 的租约同名，却是两回事。etcd 的租约到了时间，键会自动消失；这一个只是普通的对象，不会自己消失，过没过期，要看上面的时间有没有按时更新。

我每隔 5 秒读一次，连同节点状态里的时间一起打印：

```console
[node-1]$ kubectl -n kube-node-lease get lease node-2 -o jsonpath='{.spec}{"\n"}'; ...
{"holderIdentity":"node-2","leaseDurationSeconds":40,"renewTime":"2026-12-25T20:17:05.063961Z"}
04:17:06
  租约 2026-12-25T20:17:05.063961Z
  节点状态 2026-12-25T20:13:04Z
...
04:17:16
  租约 2026-12-25T20:17:15.354633Z
  节点状态 2026-12-25T20:13:04Z
...
04:17:27
  租约 2026-12-25T20:17:25.629923Z
  节点状态 2026-12-25T20:13:04Z
```

租约的时间是 17:05、17:15、17:25，每 10 秒续一次。`leaseDurationSeconds` 是 40，从最后一次续约算起，过了 40 秒就算过期。控制面判定一台机器失联，用的是自己的一个参数，StatefulSet 那一课断网，是 50 多秒以后才判的。

节点状态要大得多，写着容量、镜像和各种状况，所以没有变化时，默认 5 分钟才写一次。上一次是 20:13:04，四分钟以前。有变化，会马上写。

请想一想，报平安的是谁？是 kubelet。可是干活要靠它和 containerd 两个。要是 containerd 卡住了，kubelet 自己还好好的，会怎么样？

我用 `SIGSTOP` 把 node-2 的 containerd 冻住。这个信号躲不开，进程还在，只是一步也走不了。然后提交一个新的 Pod，叫 `late`，也放在这台机器上：

```console
[node-2]$ date +%T; kill -STOP $(pidof containerd); ps -o pid,stat,comm -p $(pidof containerd)
04:17:42
    PID STAT COMMAND
    928 Tsl  containerd
[node-1]$ kubectl apply -f late.yaml
pod/late created
```

`STAT` 里的 `T`，就是被停住了。

先猜一下：containerd 冻住一分钟以后，node-2 会是什么样子？

1. 节点变成 NotReady，正在跑的 notes 也访问不到了
2. 节点变成 NotReady，notes 还能访问
3. 节点还是 Ready，notes 还能访问，只有 late 起不来

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

notes 的父亲是 shim，containerd 停住碰不到它。kubelet 也还在，照样报平安。它发给 containerd 的请求没有回音，可是没有回音不等于失败，它只能等着，所以这时候它自己也还不知道出事了。

</details>

过了三分多钟，我到两边各看一眼：

```console
[node-2]$ date +%T; pgrep -a notes; timeout 5 crictl ps; echo 退出码 $?
04:21:04
213294 /notes
退出码 124
[node-1]$ ... kubectl describe node node-2 | grep -E "^  Ready|Taints"
Taints:             node.kubernetes.io/not-ready:NoExecute
  Ready                False   Sat, 26 Dec 2026 04:19:50 +0800   Sat, 26 Dec 2026 04:19:50 +0800   KubeletNotReady              container runtime is down
[node-2]$ date +%T; kill -CONT $(pidof containerd)
04:21:18
```

notes 的进程还在，进程号 213294，和第二节看到的是同一个。`crictl ps` 5 秒没有等到回答，被 `timeout` 掐断了，这种情况退出码是 124。

节点这时候已经是 `NotReady`，原因写着 `container runtime is down`，还加了一个污点。然后我把 containerd 放开。

中间到底是哪一刻变的？冻住之前，我就让 `frozen.sh` 每秒看一次，有变化才打印一行。各列是节点状态、直接访问 notes 的结果、notes 是否就绪和在不在 Service 的名单里、`late` 的状态，最后附上离上次续约过了几秒：

```console
[node-1]$ cat f.txt; ...
04:17:38 Ready=True KubeletReady | 直接访问 notes 200 | notes Ready=True 名单=true | late  | 心跳 3 秒前
04:17:44 Ready=True KubeletReady | 直接访问 notes 200 | notes Ready=True 名单=true | late Pending/ContainerCreating | 心跳 9 秒前
04:19:52 Ready=False KubeletNotReady | 直接访问 notes 200 | notes Ready=True 名单=true | late Pending/ContainerCreating | 心跳 2 秒前
04:21:21 Ready=False KubeletNotReady | 直接访问 notes 200 | notes Ready=True 名单=true | late Running/ | 心跳 0 秒前
04:21:29 Ready=True KubeletReady | 直接访问 notes 200 | notes Ready=True 名单=true | late Running/ | 心跳 8 秒前
```

04:17:42 冻住，04:19:52 才看到节点变成 `NotReady`。`late` 后面斜杠前是阶段，斜杠后是等待的原因，跑起来以后原因就空了。中间那两分钟，一行都没有打印，说明这几样一样都没有变：节点一直说自己 Ready，`late` 一直停在 `ContainerCreating`。

每一行里，直接访问 notes 都是 200。业务没有受影响。

再看最后一列。它只在打印时才记，所以我只有五次读数：3、9、2、0、8 秒前，都在 10 秒以内。最要紧的是第三次：containerd 已经冻了两分多钟，节点也变成了 `NotReady`，可是租约 2 秒前刚刚续过。

那两分钟里，kubelet 在做什么？看它的日志，我挑出四行：

```console
[node-2]$ journalctl -u kubelet --since "$(cat t2)" -o cat | grep -E ...
04:19:43.383 log.go:32] "ListPodSandbox with filter from runtime service failed" err="rpc error: code = DeadlineExceeded desc = context deadline exceeded" filter="<nil>"
...
04:19:44.436 kubelet.go:2457] "Skipping pod synchronization" err="container runtime is down"
...
04:19:50.847 kubelet_node_status.go:645] "Recording event message for node" node="node-2" event="NodeNotReady"
...
04:20:45.747 kubelet.go:2457] "Skipping pod synchronization" err="[container runtime is down, PLEG is not healthy: pleg was last seen active 3m3.366651018s ago; threshold is 3m0s]"
```

它在等。发给 containerd 的请求，默认要等满 2 分钟才算失败，所以到 04:19:43 才第一次报 `DeadlineExceeded`，等超时了。要是 containerd 整个退出了，连接马上断掉，按理说很快就会出错；卡住的，反而要等这么久。

1 秒以后，`Skipping pod synchronization`，它不再处理任何 Pod。这是大循环开头的一道门：

`pkg/kubelet/kubelet.go:2455-2461`，节选

```go
	for {
		if err := kl.runtimeState.runtimeErrors(); err != nil {
			klog.ErrorS(err, "Skipping pod synchronization")
			// ……
			continue
		}
```

每转一圈，先问 `runtimeErrors` 有没有毛病。它查的是 containerd 最近答过话没有，点名是不是还点得成。有一样不行，这一圈就不做了，睡一会儿再来。

写节点的 `Ready` 之前，kubelet 也会问它一遍，所以节点上写的原因和日志里的一模一样。再过一分钟，点名超过 3 分钟没有成功，日志里又多了一句 `PLEG is not healthy`。以后你在机器上看到这句话，就知道该去看容器运行时了。

那个卡在半路的 `late` 呢？

```console
[node-2]$ ./klog.sh "$(cat t2)" late | head -20
04:17:43.271 kubelet.go "SyncLoop ADD" source="api" pods=["demo/late"]
...
04:17:43.582 kuberuntime_manager.go "Creating PodSandbox for pod"
04:21:18.523 kuberuntime_manager.go "Created PodSandbox for pod" podSandboxID="1622e42af344"
...
04:21:18.607 kubelet.go "SyncPod exit" isTerminal=false
```

04:17:43 说要建沙箱，04:21:18 沙箱建好，中间隔了三分半。containerd 一放开，它就接着做完了，没有人去重启 kubelet。节点又过了大约 11 秒才恢复 `Ready`。

下面把这三分多钟画成四条线。点「往前走」，时间往右推，先看 containerd 冻住的时候哪条线变了，哪条线一直没有变。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/kubelet-sync)

<strong>心跳只说明 kubelet 还活着，还连得上 API Server，不说明这台机器还能起新的 Pod。</strong>

所以看到 `NotReady`，先分清是哪一种。一种像今天这样，kubelet 自己说我不行了，租约还在续，`message` 里写着原因，那就到这台机器上去查 containerd。另一种是它不说话了，控制面等够了时间，替它写上去的，那是 StatefulSet 那一课断网时的样子，要先查机器和网络。

今天这种，已经在跑的业务是好的，别急着重启机器。但也不能一直放着：那个污点的效果是 `NoExecute`，普通 Pod 默认只能忍 300 秒，这次我赶在那之前放开了。

## 总结

kubelet 手里有一份清单，来自 API Server，也来自本机的目录。它不断地拿清单和机器上的实际情况比，缺了就请 containerd 去建，多了就停掉。启动、重启、删除，走的是同一个循环。

它的耳目有限。容器死了，要等每秒一次的点名才知道；containerd 卡住，要等满两分钟才知道。所以你看到的状态，总比真正发生的事晚一点。

还有一个词，我一直没有解释。找进程的时候，cgroup 的路径里写着 `kubepods-besteffort`。kubelet 为每个 Pod 建一层 cgroup，建的时候还要往里面填数。YAML 里的申请和上限，到了这里变成了什么？下一课，我们一个文件一个文件地对。

## 换个地方想一想

值班时一台机器变成 NotReady，message 是 `container runtime is down`。它的租约还在每 10 秒更新一次，上面的业务访问都正常。先做什么？

1. 重启这台机器，让它尽快恢复 Ready
2. 到机器上查 containerd 为什么不答话，先不动正在跑的 Pod
3. 查这台机器到 API Server 的网络

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

租约在更新，说明 kubelet 活着，到 API Server 的网络也是通的，第三项可以放下。原因是 kubelet 自己写的，指着容器运行时，就从那里查起。正在跑的容器由 shim 看着，现在还是好的，重启机器会把它们全停掉。不过也别拖太久，NoExecute 污点默认只容忍 300 秒。

</details>

## 关联实测

- [版本命令分别问到了谁](observation-linux-runtime-versions.md)：本组未创建 containerd 任务或命名空间，也未验证 CRI、kubelet 与应用生命周期。客户端和服务端版本一致，只能用于版本与接口对照。
- [从 Pod UID 追到节点进程与限额](observation-k8s-cri-task-cgroup.md)：这些字段节选自 2026-12-15 的现场实测 JSON，真实 Namespace、地址、Pod UID、容器 ID 和进程身份已省略。命令用 $NS 和教学变量展示，省略了显式 context、kubeconfig 及 resourceVersion 保护。复现须使用完整 lab.py，不能把节选当作执行脚本。浏览器修改参数后生成的输出属于教学模拟。此项只在实验所在节点获得授权后只读执行，普通集群实验不要求宿主权限。containerd metadata 未单独采集，CRI 返回 status.id 的显式比较也未单独归档，只展示已保存的关联关系。

## 来源

2026-12-26 实测，连续一段会话（04:07:13 至 04:23:42）。三节点集群，Kubernetes v1.34.10，containerd v2.4.3，内核 5.14.0-570.17.1.el9\_6，cgroup v2。node-2 的 kubelet 日志级别临时调到 4。日志是北京时间，API 里的时刻是 UTC，差 8 小时。机制图的四条线照实测时刻画，心跳按 10 秒一次示意。源码引自 Kubernetes v1.34.10。

- [Pod Lifecycle](<https://v1-34.docs.kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/>)：重启退避、宽限时间、preStop 与停止的次序
- [Create static Pods](<https://v1-34.docs.kubernetes.io/docs/tasks/configure-pod-container/static-pod/>)：静态 Pod 的目录与网址来源、镜像 Pod
- [Leases](<https://v1-34.docs.kubernetes.io/docs/concepts/architecture/leases/>)：每个节点一个租约，用作心跳
- [Nodes](<https://v1-34.docs.kubernetes.io/docs/concepts/architecture/nodes/>)：节点状态的更新间隔与 Ready 的含义
- [Kubelet Configuration (v1beta1)](<https://v1-34.docs.kubernetes.io/docs/reference/config-api/kubelet-config.v1beta1/>)：staticPodPath、runtimeRequestTimeout、nodeLeaseDurationSeconds 的默认值
- [Kubernetes v1.34.10 kuberuntime\_manager.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/kubelet/kuberuntime/kuberuntime_manager.go#L1205-L1214>)：SyncPod 的八步，以及 L1655-L1670 的重启退避
- [Kubernetes v1.34.10 pleg/generic.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/kubelet/pleg/generic.go#L180-L204>)：两次名单怎样比较，3 分钟没有成功就判为不健康
- [Kubernetes v1.34.10 kubelet.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/kubelet/kubelet.go#L2453-L2470>)：大循环开头的检查，以及 L1005-L1008 退避清零的条件
- [Kubernetes v1.34.10 runtime.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/kubelet/runtime.go#L117-L136>)：runtimeErrors 查哪几件事

## 相关的值班

- [刚报完创建超时，容器名又说被占了](cri-timeout.md)
- [内存没到上限，图片 worker 却隔一阵就重启](oom-restart.md)

上一篇：[让 Pod 去该去的地方](scheduling-policy.md) · 下一篇：[申请与上限：YAML 里的四个数去了哪里](pod-qos.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
