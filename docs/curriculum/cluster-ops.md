# 升级、证书与备份：给跑着的集群动手术

<a id="集群运维检查"></a>
<a id="步骤-1核对版本偏差"></a>
<a id="步骤-2核对证书有效期"></a>
<a id="步骤-3核对控制面健康"></a>
<a id="步骤-4走节点维护流程dry-run"></a>
<a id="步骤-5明确升级与恢复演练的边界"></a>
<a id="版本偏差策略与升级次序"></a>
<a id="证书维护流程与恢复演练的检查顺序"></a>

第十部分 让集群长期运转

集群要升级，证书会到期，备份总有一天要用上，业务却不能停。这一课把三件事都在活的集群上做一遍，看看升级的时候谁停了、谁没停，证书过期先坏的是谁，还有备份明明装回去了，为什么有的机器从此听不见新消息。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/cluster-ops) · 约 29 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课说，有了可靠的观测，才敢动手术。这一课动三次：给集群升级，给证书续期，用备份把集群恢复到从前。

难处在于，集群里一直有人在用。notes 随时会有请求进来，总不能挂块牌子说今天维修。所以每动一处，我都盯着两件事：已经在跑的有没有受影响，新来的还进不进得来。你会看到，这两个问题的答案常常不一样。

这一课会停掉控制面、换证书、换掉整个数据库，都在可以随时扔掉的虚拟机上做。你要跟着试，也请用这样的练习环境。

## 先升谁，由一条规矩定下来

集群现在是 v1.34.10，要升到 v1.35.12。它由好几个程序组成，还分在三台机器上，不可能在同一刻全部换掉。升级的路上，一定有一段时间新旧并存。

并存会出什么问题？第五部分说过，各个组件都只和 API Server 打交道。旧的 kubelet 去找新的 API Server，用的是老接口，对方还认得。新的 kubelet 去找旧的 API Server，就可能用到一个对方从没听说过的字段。

所以 Kubernetes 定了一条规矩：<strong>集群里的组件，谁都不能比 API Server 新。</strong> 旧一点可以，旧多少也有上限，这叫版本偏差：

| 组件 | 能不能比 API Server 新 | 最多旧几个小版本 |
| --- | --- | --- |
| controller-manager、scheduler | 不能 | 1 |
| kubelet、kube-proxy | 不能 | 3 |
| kubectl，不在集群里，是你手上的工具 | 可以新 1 个 | 1 |

小版本是中间那个数，从 1.34 到 1.35，就是一个小版本。

有了这张表，次序不用背也推得出来：先升 API Server，再升 controller-manager 和 scheduler，最后一台一台地升节点。

API Server 自己每次只能升一个小版本，不能从 1.34 直接跳到 1.36。节点可以慢慢来，但要是有哪台的 kubelet 已经落后 3 个，控制面就不能再往上走了，得先把它升上来。

## 腾空一台机器，它会先拒绝你

节点升级要换 kubelet，换之前，得先把上面的 Pod 请走。请人的办法在自动伸缩与中断预算那一课见过，`kubectl drain` 走驱逐接口，每请一个都要问 PDB。不过那次我加了参数，只请 notes 的 Pod，真要升级，得把整台机器腾空。

趁集群还没升，先拿 node-3 练一遍。集群里跑着三份 notes，一台机器一份，还配了一个 PDB，要求至少留两份可用。

我在 node-3 上又多放了一个 Pod，叫 loner。它没有任何控制器管着，还带着一个 emptyDir 临时目录。然后什么参数也不加，直接 `drain`：

```console
[node-1]$ ...; kubectl drain node-3
...
node/node-3 cordoned
NAME     STATUS                     ROLES    AGE   VERSION
node-3   Ready,SchedulingDisabled   <none>   83s   v1.34.10
...
error: unable to drain node "node-3" due to error: [cannot delete Pods with local storage (use --delete-emptydir-data to override): demo/loner, cannot delete DaemonSet-managed Pods (use --ignore-daemonsets to ignore): kube-flannel/kube-flannel-ds-7hgwx, kube-system/kube-proxy-qm8z8], continuing command...
```

节点先被 `cordon`，标成了 `SchedulingDisabled`，不再接收新的 Pod，已经在上面的不动。到了真要请人的时候，它停下了，因为有两样东西，它不敢替你决定。

loner 带着临时目录，它一走，里面的东西就没了。DaemonSet 的 Pod 赶走了，控制器马上又会补回来，赶了也白赶。想继续，就得用参数表明你知道后果：

```console
[node-1]$ date +%T; kubectl drain node-3 --ignore-daemonsets --delete-emptydir-data --force; date +%T; kubectl get pods -o wide | cut -c1-75; ...
11:07:35
node/node-3 already cordoned
Warning: deleting Pods that declare no controller: demo/loner; ignoring DaemonSet-managed Pods: kube-flannel/kube-flannel-ds-7hgwx, kube-system/kube-proxy-qm8z8
evicting pod demo/notes-7b4dc44f6c-75zkz
evicting pod demo/loner
pod/loner evicted
pod/notes-7b4dc44f6c-75zkz evicted
node/node-3 drained
11:07:38
NAME                     READY   STATUS    RESTARTS   AGE   IP             
notes-7b4dc44f6c-69nnm   1/1     Running   0          10s   198.51.100.2   
notes-7b4dc44f6c-6hrzw   1/1     Running   0          4s    198.51.100.69  
notes-7b4dc44f6c-6s7dv   1/1     Running   0          10s   198.51.100.68  
...
```

3 秒就清完了。notes 少了一个，马上在别处补了一个 `6hrzw`。loner 却没有人补，它从此就没了，`--force` 要你确认的正是这件事。那两个 DaemonSet 的 Pod 留在原地，所以机器虽然腾空，网络和转发还在。

机器修好以后，用 `uncordon` 让它重新接收 Pod。等 5 秒，再看看 Pod 都在哪里：

```console
[node-1]$ kubectl uncordon node-3; sleep 5; kubectl get pods -o wide | cut -c1-75; ...
node/node-3 uncordoned
NAME                     READY   STATUS    RESTARTS   AGE   IP             
notes-7b4dc44f6c-69nnm   1/1     Running   0          15s   198.51.100.2   
notes-7b4dc44f6c-6hrzw   1/1     Running   0          9s    198.51.100.69  
notes-7b4dc44f6c-6s7dv   1/1     Running   0          15s   198.51.100.68  
...
```

还是刚才那三个，node-3 空着。机器回来了，Pod 不会自己搬回来，Kubernetes 自己不会为了摆得匀称，去动正在跑的 Pod。要等下一次发布，新建的 Pod 重新挑机器，才会用上它。

## 换四个文件，控制面就升完了

控制面的四个组件都在 node-1 上，都是静态 Pod。kubelet 那一课讲过，`/etc/kubernetes/manifests` 里放着什么，kubelet 就跑什么。所以升级控制面，就是换掉这个目录里的四个文件。替我们换的工具是 kubeadm，讲控制面高可用的时候，用它生成过这些文件。

动手之前，我在 node-2 上开了一个探测程序，每 0.2 秒各问一次：notes 的 Service 通不通，API Server 的 `/readyz` 通不通。它的记录留到全部升完再看。

然后在 node-1 上升级。每一行前面的时刻是我加上去的，中间删掉了很多行：

```console
[node-1]$ date +%T; ...kubeadm upgrade apply v1.35.12 -y 2>&1 | ...
11:08:03
...
11:08:08 [upgrade/staticpods] Moving new manifest to "/etc/kubernetes/manifests/etcd.yaml" and backing up old manifest to ...
11:08:08 [upgrade/staticpods] Waiting for the kubelet to restart the component
...
11:09:25 [upgrade/staticpods] Component "etcd" upgraded successfully!
...
11:10:07 [upgrade/staticpods] Component "kube-apiserver" upgraded successfully!
...
11:10:23 [upgrade/staticpods] Component "kube-controller-manager" upgraded successfully!
...
11:10:38 [upgrade/staticpods] Component "kube-scheduler" upgraded successfully!
...
11:10:43 [upgrade] SUCCESS! A control plane node of your cluster was upgraded to "v1.35.12".
...
```

它按 etcd、API Server、controller-manager、scheduler 的次序，一个一个地换。每换一个文件，就等 kubelet 停掉旧的、跑起新的，再换下一个。从头到尾 2 分 40 秒。

看一眼结果，顺便在 API Server 的清单里数一数带 audit 的行：

```console
[node-1]$ kubectl get nodes; kubectl version | tail -1; ...; grep -c audit /etc/kubernetes/manifests/kube-apiserver.yaml; ...
NAME     STATUS   ROLES           AGE     VERSION
node-1   Ready    control-plane   5m50s   v1.34.10
node-2   Ready    <none>          4m36s   v1.34.10
node-3   Ready    <none>          4m33s   v1.34.10
Server Version: v1.35.12
...
0
...
```

API Server 已经是 v1.35.12，三台机器却还写着 v1.34.10。这没有错，那一列是各台 kubelet 的版本，还没有轮到它们。

最后那个 0 就不太妙了。升级以前，我在这份清单里直接加过审计日志的配置，一共 8 行，现在一行也不剩。因为 kubeadm 没有在旧文件上修改，它拿自己记着的一份配置重新生成了一遍。那份配置存在集群里，叫 `kubeadm-config`。直接改在清单文件里的东西，升级一次就丢一次。要改，就改到那份配置里。

## 节点一台一台来

控制面升完，轮到节点。每台做三件事：把 Pod 请走；换掉 kubelet，重新启动；放回来。先升 node-2：

```console
[node-1]$ kubectl drain node-2 --ignore-daemonsets --delete-emptydir-data --force 2>&1 | tail -2
pod/coredns-66bc5c9577-586sk evicted
node/node-2 drained
[node-2]$ ...kubeadm upgrade node 2>&1 | ...; systemctl stop kubelet; install -m 755 .../kubelet /usr/bin/kubelet; systemctl start kubelet; kubelet --version
...
Kubernetes v1.35.12
[node-1]$ sleep 8; kubectl uncordon node-2; kubectl get nodes; ...
node/node-2 uncordoned
NAME     STATUS   ROLES           AGE     VERSION
node-1   Ready    control-plane   6m5s    v1.34.10
node-2   Ready    <none>          4m51s   v1.35.12
node-3   Ready    <none>          4m48s   v1.34.10
...
```

升到一半，node-2 已经是 v1.35，另外两台还是 v1.34，集群照常工作。允许 kubelet 旧几个版本，就是为了让你能停在这里：先升一台，看上一阵子，再升下一台。

剩下两台照做。这一路上，控制面停过，每台机器上的 kubelet 都重启过，notes 的 Pod 也被请来请去。该看探测程序的记录了。

先猜一下：从升级控制面开始，到三台节点全部升完，探测程序每 0.2 秒访问一次 notes，再问一次 API Server。它会记下什么？

1. 两边一起断，API 停多久，业务就停多久
2. API 断过几次，业务一次也没有断
3. API 一直是通的，业务在每次清空节点的时候断一下

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

这里只有一台控制面，换 etcd 和 API Server 的时候，API 一定会断。业务不经过它：转发规则已经写在每台机器的内核里，Pod 由各自的 kubelet 看着。清空节点时又有 PDB 守着，至少留两份可用的。

</details>

```console
[node-2]$ ./probe.sh stop
11:08:08 API  不通：The read operation timed out
11:09:24 API  恢复，中断了 75.5 秒
11:09:26 API  不通：Internal Server Error
11:10:05 API  恢复，中断了 39.5 秒
11:11:09 API  不通：Internal Server Error
11:11:28 API  恢复，中断了 18.6 秒
API  共 824 次，不通 292 次
业务 共 1202 次，不通 0 次
```

API 断了三次，加起来两分多钟。前两次是换 etcd 和 API Server；最后一次是升 node-1 自己的 kubelet，API Server 也跟着换了一回。业务访问了 1202 次，全部成功。

<strong>控制面停下的时候，集群只是暂时改不了，已经在跑的照常跑。</strong> 代价也在这里：这段时间不能扩容，机器坏了也没有人补 Pod。生产上通常有三台控制面，前面放着负载均衡，一台一台升，用户感觉不到 API 断过。我这里只有一台，没有试。

升级最怕的，是已经不对了还接着往下做。所以动手之前，就要定好在哪里停：

| 什么时候 | 看什么 | 不对怎么办 |
| --- | --- | --- |
| 动手之前 | 快照真的恢复过一次；手工改的配置写回了 `kubeadm-config`；没有用到新版本要去掉的 API；没有一个也不许走的 PDB | 先不升 |
| 控制面升完 | 列出节点，新建一个 Pod，解析一个名字 | 不动节点 |
| 每台节点升完 | 回到 Ready，Pod 能在上面跑起来 | 不升下一台 |
| 清空节点卡住 | 是哪个 PDB 不放行 | 先弄清楚，不要绕过去 |
| 从头到尾 | 上一课讲的错误率 | 停 |

停在半路不可怕，版本偏差允许你停着。往回退才麻烦，新版本的 API Server 写过的数据，旧版本不保证能读。真要回到从前，靠的是升级前留下的快照。恢复快照也有代价，后面专门讲。

## 证书过了期，先坏的是谁

升级还顺手做了一件事，把控制面的证书都续了一年。集群里的证书比你想的多，挑几行看：

```console
[node-1]$ ...kubeadm certs check-expiration 2>/dev/null | ...
...
CERTIFICATE                EXPIRES                  RESIDUAL TIME   CERTIFICATE AUTHORITY   EXTERNALLY MANAGED
admin.conf                 Dec 26, 2027 03:08 UTC   364d            ca                      no      
apiserver                  Dec 26, 2027 03:08 UTC   364d            ca                      no      
...
etcd-server                Dec 26, 2027 03:08 UTC   364d            etcd-ca                 no      
...
CERTIFICATE AUTHORITY   EXPIRES                  RESIDUAL TIME   EXTERNALLY MANAGED
ca                      Dec 23, 2036 03:04 UTC   9y              no      
...
```

上半张表一共 11 张，有效期一年。下半张是签发它们的 CA，十年。这 11 张按用途分两种：`apiserver` 这种证明「我是服务端」，`admin.conf` 这种证明「我是谁」，就是认证那一课讲的证件。

kubelet 的那张不在表里。它的配置里写着 `rotateCertificates: true`，快到期的时候，会自己向 API Server 换一张新的，这叫证书轮换。

所以每年至少升一次级的集群，不太会碰上证书过期。碰上的，往往是装好以后就没再动过的那些。

等不了一年，我换到一套刚装好的 v1.34.10 集群上来演，做坏了可以整个扔掉。我用它自己的 CA 签了一张昨天就到期的证书，顶替 API Server 的那张：

```console
[node-1]$ ...; date "+%T 换上过期的证书，不重启任何东西"; for i in $(seq 120); do kubectl get nodes > /tmp/o 2>&1 || break; sleep 1; done; date +%T; cat /tmp/o
subject=CN=kube-apiserver
notAfter=Dec 25 03:32:51 2026 GMT
11:32:51 换上过期的证书，不重启任何东西
11:32:51
Unable to connect to the server: tls: failed to verify certificate: x509: certificate has expired or is not yet valid: current time 2026-12-26T11:32:51+08:00 is after 2026-12-25T03:32:51Z
```

API Server 一直盯着证书文件，文件一变就自己换上，没有重启。kubectl 当场就连不上了，报错把原因写得很清楚。

三台机器上的 kubelet 也要连 API Server。从集群外进来那一课讲过，客户端核对证书，是在握手的时候。

先猜一下：过期的证书换上去了，机器和 kubelet 都没有重启。接下来几分钟，三台节点会怎样？

1. 三台都变成 NotReady，因为 kubelet 也不再信任 API Server
2. 三台都还是 Ready，哪台的 kubelet 要重新建立连接，哪台才会掉线
3. 永远不受影响，kubelet 不核对 API Server 的证书

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

核对只发生在握手的时候。三个 kubelet 的连接早就建好了，续约和汇报都走这条旧连接，不会再核对一次。要等到重启，或者连接断了，得重新握手，才会被过期的证书拦住。

</details>

我让 kubectl 跳过证书检查去看节点，然后只重启 node-2 的 kubelet，等 70 秒再看一次：

```console
[node-1]$ kubectl --insecure-skip-tls-verify ... get nodes; ssh node-2 systemctl restart kubelet; date '+%T 重启 node-2 的 kubelet'; sleep 70; date +%T; ...
NAME     STATUS   ROLES           AGE     VERSION
node-1   Ready    control-plane   4m20s   v1.34.10
node-2   Ready    <none>          3m6s    v1.34.10
node-3   Ready    <none>          3m3s    v1.34.10
11:32:52 重启 node-2 的 kubelet
11:34:02
NAME     STATUS     ROLES           AGE     VERSION
node-1   Ready      control-plane   5m30s   v1.34.10
node-2   NotReady   <none>          4m16s   v1.34.10
node-3   Ready      <none>          4m13s   v1.34.10
44274fc73df70       d03492aa16a6d       2 minutes ago       Running             notes     
...
```

只有重启过的 node-2 掉了线。最后一行是在 node-2 上查到的容器，notes 还在跑。

放到真实的集群里，这件事会很迷惑人。到期那天一切正常，之后几天，谁重启谁掉线，看上去像机器一台接一台地坏。所以见到「重启以后再也回不来」，先查证书，再看一眼机器的钟，因为过没过期，是拿本机的时间比的。

续期只要一条命令：

```console
[node-1]$ date +%T; kubeadm certs renew apiserver 2>&1 | ...; date "+%T kubectl 又能用了"; ...
11:34:03
...
certificate for serving the Kubernetes API renewed
11:34:04 kubectl 又能用了
11:34:08
NAME     STATUS   ROLES           AGE     VERSION
node-1   Ready    control-plane   5m36s   v1.34.10
node-2   Ready    <none>          4m22s   v1.34.10
node-3   Ready    <none>          4m19s   v1.34.10
...
```

一秒以后 kubectl 就通了，又过了 4 秒，node-2 自己回到了 Ready。这一次 API Server 仍然没有重启。不过我只试了它的这一张，官方文档要求续期以后，把控制面的四个组件都重启一遍，照做更稳妥。

## 备份装回去，两份名单对不上

最后一次动得最深。etcd 那一课，我们离线恢复过一份快照，看到序号从 702 退回了 699，也说过这对 Kubernetes 很危险。可是那台 etcd 是单独的，没有人在听它。这一次在活的集群上做，看看究竟会出什么事。

先存一份快照，这时的序号是 1211。里面有两份 notes，还有一个叫 `old` 的 Deployment，它的 Pod 在 node-2 上。

存完以后，日子照过。我删掉 `old`，新建了 `new`，把 notes 从两份扩到四份，又一口气建了 800 个 ConfigMap，序号走到了 2106。

现在停下控制面，用快照换掉 etcd 的数据，再启动。然后对一对名单：一份是 API 里写着 Running 的 Pod，另一份是登到三台机器上，查出来真的在跑的：

```console
[node-1]$ ...; ./restore.sh /root/snap.db; ./rev.sh; ...
11:35:05 控制面全部停下
restored snapshot
11:35:11 API Server 可用
{"revision":1233,"raftIndex":27,"dbSize":2236416}
...
11:35:13 两边都有：
  notes-7b4dc44f6c-ng72k node-3
  notes-7b4dc44f6c-wx5tf node-1
只有 API 里有（机器上没有）：
  old-85bbcbc46-kpbsl node-2
只有机器上有（API 里没有）：
  new-5ccc9c455c-fzbht node-3
  new-5ccc9c455c-td2r5 node-2
  notes-7b4dc44f6c-hdbfg node-2
  notes-7b4dc44f6c-jjc8q node-2
...
```

API 里的世界回到了从前：notes 是两份，`old` 又有了，`new` 像是从来没有存在过。机器上的世界一点没变，`old` 早就停了，`new` 的两个和 notes 后加的两个都还在跑。

照理说，这只是一时对不上。kubelet 本来就是照着名单干活的，等它看到新的名单，该停的停，该启动的启动，过一会儿就好了。

## 有的机器，从此听不见了

kubelet 靠 Watch 知道名单变了，断线以后，就从手里最后的序号接着听。我让 API Server 把每次有人来听都记进审计日志。下面是恢复以后，三台机器上的 kubelet 和 kube-proxy 第一次连上来时，各自报的序号：

```console
[node-1]$ ...; ./seen.sh $(cat t8)
...
03:35:09  node-1  kube-proxy  endpointslices  从 2109 接着听
03:35:09  node-1  kubelet  pods  从 1204 接着听
03:35:09  node-2  kube-proxy  endpointslices  从 2109 接着听
03:35:09  node-2  kubelet  pods  从 1291 接着听
03:35:09  node-3  kube-proxy  endpointslices  从 2115 接着听
03:35:09  node-3  kubelet  pods  从 2106 接着听
```

数据库的序号退回去了，这些人手里的却没有退。大家手里的号有大有小，因为要有和自己有关的事发生，或者收到书签，这个号才会往前走。node-1 上最近没什么事，就停在 1204。

而 API Server 这边，新的事情正从 1233 往后一件一件地写。

先猜一下：过了一会儿，序号走到 1400 左右，这时有个新建的 Pod 分到了 node-3。node-3 的 kubelet 是从 2106 接着听的，它会怎样？

1. 得到 410，丢掉手里的号，重新要一份清单，然后启动这个 Pod
2. 得到一个报错，说它手里的号太大，然后重新要一份清单
3. 连接正常，也没有报错，只是什么都收不到，这个 Pod 一直停在 Pending

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

410 是说你手里的号太旧，2106 比现在的还大，算不上旧。接着听的规则只有一条，把比 2106 大的事情发给它。1400 不比 2106 大，于是不发，也没有什么可报错的。

</details>

先不等 Pod，我用一个小脚本扮成听的人，带着 2106 去问两次。第一次要清单，说明「不能早于 2106 号」；第二次说「从 2106 接着听」，听的时候再新建一个对象：

```console
[node-1]$ ...; ./ask.sh $(cat old.rv) heard-1
...
倒流之前最后见过的序号 2106
要一份不早于 2106 的清单：
Error from server (Timeout): Timeout: Too large resource version: 2106, current: 1303
从 2106 接着听 10 秒，第 3 秒新建 ConfigMap heard-1：
  新建好了，它的序号是 1312
  听完了
```

要清单的时候会报错，说 2106 太大了，现在才 1303。可是接着听的那 10 秒里，新建了一个 1312 号的对象，它什么也没听到，也没有任何报错。源码里决定发不发，就看这一句：

`staging/src/k8s.io/apiserver/pkg/storage/cacher/cache_watcher.go:535-540`（Kubernetes v1.34.10）

```go
			// only send events newer than resourceVersion
			// or a bookmark event with an RV equal to resourceVersion
			// if we haven't sent one to the client
			if event.ResourceVersion > resourceVersion || (event.Type == watch.Bookmark && event.ResourceVersion == resourceVersion && !c.wasBookmarkAfterRvSent()) {
				c.sendWatchCacheEvent(event)
			}
```

前半句说，事件的序号要大于你手里的，才发给你。后半句是书签的事，这里不用管。

真的 Pod 也是一样。我新建了三个 `probe`，一台机器一个，等 30 秒：

```console
[node-1]$ kubectl create deploy probe --image=docker.io/library/notes:v2 --replicas=3; sleep 30; date +%T; ...
deployment.apps/probe created
11:36:40
...
probe-7d7bf5766f-89hlv   Running   node-2   198.51.100.71
probe-7d7bf5766f-jwsk8   Pending   node-3   <none>
probe-7d7bf5766f-n9qwq   Running   node-1   198.51.100.3
...
```

node-1 和 node-2 手里的号小，听见了。node-3 没有听见，它的 Pod 停在 Pending。又等了五分半，还是这样。

麻烦的是，节点列表上看不出毛病。报平安是往外写，用不着听，所以这台机器会一直显示 Ready。

node-2 也没有好到哪里去。它听得见以后的事，却没有人告诉它以前的事变了，所以 `old` 一直没有启动，多出来的三个也一直没有停。

要让它们清醒过来，就得让它们忘掉手里的号。最直接的办法是重启，重启以后手里什么都没有，只能老老实实地重新要一份清单。我把三台的 kubelet 都重启了，再对一遍名单，然后看看每台机器的转发规则里，notes 后面写着谁：

```console
[node-1]$ date +%T; for n in node-1 node-2 node-3; do ssh $n systemctl restart kubelet; done; sleep 25; ./truth.sh; ...; ./ends.sh; ...
11:42:16
11:42:43 两边都有：
...
只有 API 里有（机器上没有）：
只有机器上有（API 里没有）：
...
名单：198.51.100.132 198.51.100.2
node-1 的规则：198.51.100.132 198.51.100.2 
node-2 的规则：198.51.100.132 198.51.100.2 198.51.100.69 198.51.100.70 
node-3 的规则：198.51.100.132 198.51.100.2 198.51.100.69 198.51.100.70 
...
```

Pod 对上了，转发规则又对不上了。node-2 和 node-3 的规则里，还写着 `.69` 和 `.70`，这两个 notes 刚刚被停掉。写规则的是 kube-proxy，它也在听，手里拿的是 2109 和 2115，也没有听见。node-1 的规则这次倒是对的，可它手里也是旧号，为什么先对上，我没有细查，不能指望它。

这一步最容易伤到业务。重启 kubelet 以前，规则虽然旧，四个 notes 都活着，请求送到哪个都有回应。重启以后，旧规则就会把一部分请求送到没有人的地址。我更早的一次演练里，这时访问 60 次，有 32 次不通。把 kube-proxy 也重启一遍，三台的规则才都改对。

controller-manager 和 scheduler 这次没有出事，因为恢复的时候它们也停过，启动时本来就要重新要清单。要是有别的副本当时没有停，按同样的道理，它也听不见。

## 把序号拨到所有人前面

一个个重启，总怕漏掉谁。能不能让大家自己发现？

问题出在 API Server 觉得 2106 不算旧。那就让它变旧。etcd 那一课用过两个参数，`--bump-revision` 让序号往前跳一大截，`--mark-compacted` 把以前的历史都标成已经清理。

我先把集群改回备份之后的样子：删掉 `old`，新建 `new`，再写 800 个对象，序号走到 3199。然后用同一份快照再恢复一次，带上这两个参数，往前跳十亿：

```console
[node-1]$ ...; ./restore.sh /root/snap.db bump; ./rev.sh; ...; ./ask.sh $(cat old.rv) heard-2; sleep 15; ./truth.sh; ./ends.sh; ...
...
{"revision":1000001221,"raftIndex":14,"dbSize":2588672}
倒流之前最后见过的序号 3199
...
从 3199 接着听 10 秒，第 3 秒新建 ConfigMap heard-2：
  听到 ERROR  too old resource version: 3199 (1000001211)
...
11:44:18 两边都有：
  notes-7b4dc44f6c-ng72k node-3
  notes-7b4dc44f6c-wx5tf node-1
  old-85bbcbc46-kpbsl node-2
只有 API 里有（机器上没有）：
只有机器上有（API 里没有）：
名单：198.51.100.132 198.51.100.2
node-1 的规则：198.51.100.132 198.51.100.2 
node-2 的规则：198.51.100.132 198.51.100.2 
node-3 的规则：198.51.100.132 198.51.100.2 
...
```

这次带着 3199 来听，马上就得到了回答：你手里的太旧了。这个错误我们很熟，听到它，Informer 会丢掉手里的号，重新要一份清单。

恢复后二十秒，没有重启任何东西，名单对上了，三台的转发规则也对了。

这个办法救不回备份以后的修改，丢了的还是丢了。它救的是大家还能不能听见以后的事。代价是所有组件会在同一时刻重新要清单，集群大的话，API Server 要扛一阵高峰。

用图把两种恢复各走一遍。横轴是序号，三台机器上的三角是 kubelet 手里的号，菱形是 kube-proxy 的。先选「直接恢复」，一步步点到最后，留意新的事情落在三角的哪一边；再换成「拨过序号」：

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/cluster-ops)

<strong>恢复快照，退回去的是数据库，退不回去的是每个人手里的序号。</strong> 所以给 Kubernetes 恢复 etcd，`--bump-revision` 和 `--mark-compacted` 每次都要带上。万一已经直接恢复了，就把 kubelet、kube-proxy，还有所有盯着 API 的程序都重启一遍，一个也不能漏。

## 总结

升级的次序，来自「谁都不能比 API Server 新」。证书到期，拦住的是新的握手。快照装回去以后，要让每个人都重新要一份清单。

三件事有一个共同的样子：已经在跑的，往往撑得住；出问题的，是要重新来过的那些。API 停了两分多钟，业务没有感觉；证书过了期，旧连接照样用；备份恢复以后，Pod 还在原地跑着。这给了你动手的余地，也容易让你以为没事。所以动完以后，要专门去试新的：新建一个 Pod，重启一个 kubelet，再对一对名单。

照看好一个集群，已经有这么多事要记。可是很少有哪家公司只有一个集群，测试要一套，生产要一套，两个机房又各要一套。一个一个登上去做，总有做漏的。能不能从一个地方管住它们？那个地方要是自己坏了，下面的集群又会怎样？下一课，是这门课的最后一课。

## 换个地方想一想

一个集群直接用快照恢复了 etcd，没有带额外的参数。kubelet 和 kube-proxy 都重启过，Pod 和转发都正常。可是团队自己写的 Operator，从恢复以后就再没有处理过新建的对象。它的 Pod 一直是 Running，日志里没有任何报错。最可能的原因是什么？

1. 恢复时丢了它的权限，应该重新建角色和绑定
2. 它还拿着恢复以前的序号在听，新的事情都比这个号小，把它重启一次就会重新要清单
3. 快照里没有它的 CRD，应该重新安装

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

Operator 也是用 Informer 在听，和 node-3 的 kubelet 是同一种处境：连接正常，没有报错，什么也收不到。要是没有权限，或者 CRD 不见了，它去听的时候就会得到错误，日志里不会这么安静。

</details>

## 来源

2026-12-26 实测。三节点集群，内核 5.14.0-570.17.1.el9\_6，一台控制面。升级一段（11:07:28 起）在第一套集群上，从 v1.34.10 升到 v1.35.12；证书与恢复一段（11:32:48 至 11:44:43）在另一套刚装好的 v1.34.10 集群上，两段的 Pod 名和序号互不相通。过期证书由集群自己的 CA 签发，没有改系统时间。正文另提到一次更早的恢复演练，只引用了一个访问失败的次数。版本偏差的上限、升级必须先清空节点、续期后重启控制面取自官方文档；多台控制面的升级与恢复、退回旧版本没有实测。审计日志里的时刻是世界时，加 8 小时才是北京时间。集群本来就用文档网段，未做地址替换。机制图按实测的序号绘制，标「约」的位置除外。源码引自 Kubernetes v1.34.10。

- [Version Skew Policy](<https://v1-34.docs.kubernetes.io/releases/version-skew-policy/>)：各组件最多相差几个小版本，升级的次序，升级 kubelet 前要先清空节点
- [Upgrading kubeadm clusters](<https://v1-34.docs.kubernetes.io/docs/tasks/administer-cluster/kubeadm/kubeadm-upgrade/>)：控制面与节点的升级步骤
- [Certificate Management with kubeadm](<https://v1-34.docs.kubernetes.io/docs/tasks/administer-cluster/kubeadm/kubeadm-certs/>)：证书的有效期、升级时自动续期、续期后要重启的组件、kubelet 证书轮换
- [Safely Drain a Node](<https://v1-34.docs.kubernetes.io/docs/tasks/administer-cluster/safely-drain-node/>)：清空节点与 PDB 的关系
- [Operating etcd clusters for Kubernetes](<https://v1-34.docs.kubernetes.io/docs/tasks/administer-cluster/configure-upgrade-etcd/>)：快照恢复，以及恢复后重启各组件
- [etcd disaster recovery](<https://etcd.io/docs/v3.6/op-guide/recovery/>)：恢复时拨高序号，并把旧的历史标成已压缩
- [Kubernetes v1.34.10 cacher/cache\_watcher.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/staging/src/k8s.io/apiserver/pkg/storage/cacher/cache_watcher.go#L535-L540>)：只发送比手里序号大的事件
- [Kubernetes v1.34.10 cacher/watch\_cache.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/staging/src/k8s.io/apiserver/pkg/storage/cacher/watch_cache.go#L915-L917>)：序号太旧时返回的错误
- [Kubernetes v1.34.10 drain/filters.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/staging/src/k8s.io/kubectl/pkg/drain/filters.go#L31-L38>)：drain 不敢替你决定的三种 Pod

上一篇：[用数字描述好不好：指标、直方图与错误预算](observe-slo.md) · 下一篇：[管理很多个集群：上面再加一层，还是那个循环](management-plane.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
