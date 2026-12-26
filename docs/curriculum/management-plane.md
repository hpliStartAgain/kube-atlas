# 管理很多个集群：上面再加一层，还是那个循环

<a id="管理面与下游"></a>
<a id="步骤-1区分管理面与下游上下文"></a>
<a id="步骤-2直连下游验证-api-与节点"></a>
<a id="步骤-3用业务请求做最终判据"></a>
<a id="步骤-4核对-helm-release-状态"></a>
<a id="步骤-5定位管理通道agent-与隧道"></a>
<a id="单集群边界与管理面分层"></a>
<a id="helm-release-机制与影响证明顺序"></a>

第十部分 让集群长期运转

集群从一个变成很多个，同一件事就要做很多遍，还越做越不一样。这一课在三个集群上面加一层，由它写下每个集群该是什么样，再看下面的集群怎样自己来取、自己对，然后把上面那一层的电源拔掉。最后，我们回到第一课敲下的那次回车。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/management-plane) · 约 23 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课照看的是一个集群，已经有升级、证书、备份这么多事要记。现在集群多了，每件事都要乘上集群的个数。

你可能会问，把机器都放进一个大集群里，不就省事了吗？可是一次升级、一次恢复，动的都是整个集群，它要是坏了，所有人一起停。分成几个，至少可以先拿一个来试。

另外，机房之间的网络慢，还会断，而 etcd 每写一条都要等多数派点头，不适合拉得太远。有的团队还要各管各的权限，各升各的版本。所以集群会变多，往往有它的道理。

## 三个集群，互不相识

我把三台机器拆开，各装成一个只有一台机器的集群。node-1（192.0.2.11）上的叫 hub，node-2（192.0.2.12）上的叫 east，node-3（192.0.2.13）上的叫 west。先看看它们之间有没有什么关系：

```console
[node-1]$ grep clusterName /root/kubeadm.yaml; kubectl get nodes; kubectl get ns kube-system -o jsonpath="{.metadata.uid} {.metadata.creationTimestamp}{\"\n\"}"; ...
clusterName: hub
NAME     STATUS   ROLES           AGE     VERSION
node-1   Ready    control-plane   5m30s   v1.34.10
841572af-a013-481c-bf11-b7fc489d3432 2026-12-26T03:46:49Z
...
[node-2]$ grep clusterName /root/kubeadm.yaml; kubectl get nodes; kubectl get ns kube-system -o jsonpath="{.metadata.uid} {.metadata.creationTimestamp}{\"\n\"}"; ...
clusterName: east
NAME     STATUS   ROLES           AGE     VERSION
node-2   Ready    control-plane   5m31s   v1.34.10
e37e28f3-4ece-459e-9c7b-1eb403440951 2026-12-26T03:46:49Z
...
```

没有关系。每个集群只看得见自己的那台机器，有自己的 API Server、自己的 etcd、自己的证书。那串长编号是 `kube-system` 这个命名空间的 uid，集群没有天生的身份证，大家习惯拿它来认。

我想让 east 和 west 都跑 notes，又不想一个一个登上去做。于是让 hub 专门记事：哪个集群该跑什么、跑几份，都写在它那里。这样的一层叫管理面，被它管着的 east 和 west，叫下游集群。

要求写下来了，怎样变成下游里真的 Pod？最容易想到的，是管理面拿着每个集群的钥匙，挨个连进去改。也有产品这样做，叫推送式。

它有两个麻烦。一是钥匙都收在一处，这一处被人攻破，所有集群都丢了。二是得连得进去，而很多集群在防火墙或者地址转换的后面，讲 NAT 的那一课我们见过，出门容易，进门难。

那就反过来，让下游自己来取，这叫拉取式。钥匙的方向也跟着反过来：管理面给每个下游开一个户头，这个户头的权限很小。下面是在 east 的机器上，用 east 的户头问管理面，自己能做什么：

```console
[node-2]$ H="kubectl --kubeconfig=hub.conf -n fleet"; for a in ...; do echo "$a：$($H auth can-i $a 2> /dev/null)"; done
get cm/east：yes
patch cm/east-status：yes
get cm/west：no
patch cm/east：no
list cm：no
list nodes：no
```

`cm` 是 ConfigMap 的简写。east 能做的只有两件：读给自己的要求，写自己的状态。它看不到 west 的，也改不了自己的要求。就算 east 被攻破，拿着这个户头也碰不到别人。

## 又是那二十行

现在写下要求。管理面上的 `want.sh` 只有两行，第一行把份数和标题填进 notes 的 YAML，第二行把填好的 YAML 存进一个和集群同名的 ConfigMap：

```bash
sed "s/__COPIES__/$2/; s/__TITLE__/$3/" notes.yaml > /tmp/want.yaml
kubectl -n fleet create cm $1 --from-file=want.yaml=/tmp/want.yaml --dry-run=client -o yaml | kubectl apply -f - ...
```

到这里为止，它只是一段存着的文字，管理面没有去碰任何人。

动手的在下游。east 和 west 的机器上，各跑着一个小代理 `agent.sh`。正式的多集群产品有不少，我一个也没有装，而是用二十来行 shell 写了个缩小版，好让每一步都看得见。

下面删去了打印日志和处理意外的几处，留下的是骨架，先看右边标着的四步：

```bash
while sleep 5; do
  if $hub get cm $me -o jsonpath='{.data.want\.yaml}' > new.yaml 2> err; then              # 一、取
    ...
    cmp -s new.yaml want.yaml || { say "取到新的要求"; cp new.yaml want.yaml; }
  ...
  if ! kubectl diff --server-side --force-conflicts --field-manager=fleet -f want.yaml > diff.txt 2>&1; then     # 二、比
    ...
    kubectl apply --server-side --force-conflicts --field-manager=fleet -f want.yaml ...      # 三、改
  fi
  ...
  ... $hub patch cm $me-status --type=merge -p ...       # 四、报
done
```

每 5 秒醒来一次。取，是拿着那个小户头，去管理面读给自己的要求，和上次的不一样，就存成本地的 `want.yaml`。比，是用 `kubectl diff` 拿它和本集群的实际情况对照，这一步只看不改。

有差别才走第三步，用 `apply` 把差的补上。最后把结果写回管理面：几点几分，一致还是改过，几份就绪。

你应该认出它来了。讲为什么需要编排的时候，我们写过一个 `reconcile.sh`，二十来行，每三秒醒来一次，读目标、查现状、算差值、走一步。这里连行数都差不多，只是那时数的是容器，现在对的是一个集群。

给两个下游各写一份要求，都是 2 份，再把代理启动起来。过十几秒，看 east 的代理日志，再访问一下 east 的 notes：

```console
[node-1]$ ...; ./want.sh east 2 east; ./want.sh west 2 west
...
11:52:28 写下 east：2 份，east
...
11:52:28 写下 west：2 份，west
[node-2]$ cat agent.log; kubectl get deploy; curl -s http://203.0.113.50/ | head -1
11:52:34 取到新的要求
11:52:34 本地和要求不一样：
+  name: notes
+  namespace: demo
...
+  replicas: 2
...
11:52:34 改好了
NAME    READY   UP-TO-DATE   AVAILABLE   AGE
notes   2/2     2            2           18s
# east
```

加号开头的，是要求里有、本地没有的。这时 east 上什么都没有，于是整个补上，最后一行是 notes 返回的标题。west 也是一样，过一秒做完了自己的。

再回到管理面。它有一个小脚本 `fleet.sh`，把两个下游报上来的状态列在一起。看完状态，我又抓了 12 秒的包，只要每条新连接的第一个包，看看究竟是谁在连谁：

```console
[node-1]$ ...; ./fleet.sh; kubectl get deploy -A
...
east-status  报于 11:52:51  一致  就绪 2/2
west-status  报于 11:52:51  一致  就绪 2/2
现在是 11:52:54
NAMESPACE     NAME      READY   UP-TO-DATE   AVAILABLE   AGE
kube-system   coredns   2/2     2            2           6m3s
[node-1]$ timeout 12 tcpdump -nn -i any "tcp[13] = 2 and (host 192.0.2.12 or host 192.0.2.13)" ...
      4 IP 192.0.2.12 > 192.0.2.11.6443
      4 IP 192.0.2.13 > 192.0.2.11.6443
```

管理面自己的集群里没有 notes，它只存着两段文字。连接全部从下游发起，连到管理面的 6443 端口，管理面一次也没有主动连过谁。

<strong>要求写在上面，动手的在下面：下游自己来取，自己比，自己改，再报上去。</strong>

## 改一处，先一个，再一个

有了这一层，改很多个集群，就是在一个地方改几段文字。省事的同时也危险：写错一处，会一起错到所有集群去。

所以还是用滚动发布的老办法，先换一小部分，看一眼，再接着换，只是这里的一份，是一个集群。我把 east 改成 3 份，等 15 秒看状态，没有问题，再改 west：

```console
[node-1]$ ./want.sh east 3 east-2027; sleep 15; ./fleet.sh; ./want.sh west 3 west-2027; sleep 15; ./fleet.sh
...
11:53:07 写下 east：3 份，east-2027
east-status  报于 11:53:18  一致  就绪 3/3
west-status  报于 11:53:18  一致  就绪 2/2
现在是 11:53:22
...
11:53:23 写下 west：3 份，west-2027
east-status  报于 11:53:34  一致  就绪 3/3
west-status  报于 11:53:35  一致  就绪 3/3
现在是 11:53:38
```

第一次看状态，east 是 3 份，west 还是 2 份。要是这时发现 east 不对劲，west 还没有动过。这里看一眼再继续的是我，正式的产品可以按批次推进，看到不健康就自己停下。

谁改了要求，为什么改，也得有个地方可查。常见的做法是把要求放进 Git 仓库，改动先给别人看过再合进去，每一版都留着。集群里的代理盯着这个仓库，取来，比，改。这套做法叫 GitOps。

它容易被听成「把 YAML 存进 Git」，那只做了一半。另一半是代理一直在比、一直在改，没有这一半，仓库里写的和集群里跑的，过几天就不是一回事了。我这里没有装 Git，用一个 ConfigMap 代替了仓库，循环是一样的。

## 有人在下游动了手

为什么过几天就会不一样？因为下游也有管理员，总会有人登上去，顺手改点什么。真的和写下的慢慢走远，这叫漂移。

先猜一下：有人登到 east 上，把 notes 缩成 1 份，标题改成 hacked。过了一会儿，他又建了一个叫 extra 的 ConfigMap，还给 notes 的 Deployment 加了一条注解。管理面上的要求一个字也没有变。代理会怎样处理？

1. 全部恢复原样，因为要求里没有的都不该有
2. 份数和标题会改回去，extra 和那条注解会留下来
3. 都不会动，要等管理面写下新的要求，代理才会再对一次

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

代理每 5 秒都要比一次，不管要求变没变。比的时候只拿要求里写过的那些字段去对，份数和标题写过，于是改回去。extra 和注解在要求里从没出现过，代理看不见它们。

</details>

先看份数和标题。减号是现在的样子，加号是要求的样子：

```console
[node-2]$ date +%T; kubectl scale deploy notes --replicas=1; kubectl set env deploy notes NOTES_TITLE=hacked; sleep 13; tail -8 agent.log; ...
11:53:40
deployment.apps/notes scaled
deployment.apps/notes env updated
...
11:53:45 本地和要求不一样：
-  replicas: 1
+  replicas: 3
-          value: hacked
+          value: east-2027
11:53:46 改好了
...
```

5 秒以后，代理看出两处不一样，改回去了。后来我又把整个 Deployment 删掉，3 秒以后，它也被重新建了出来。

然后是多出来的两样。我等了 12 秒，再去看它们，同时看代理的日志有没有新的内容：

```console
[node-2]$ ...; kubectl create cm extra --from-literal=x=1; kubectl annotate deploy notes note=mine; sleep 12; date +%T; tail -2 agent.log; kubectl get cm extra; ...
...
configmap/extra created
deployment.apps/notes annotated
11:54:19
+  selector:
11:53:57 改好了
NAME    DATA   AGE
extra   1      13s
mine
```

日志停在 11:53:57，那是上一次重建时写的。extra 还在，注解也还在，最后一行的 `mine` 就是查回来的注解。讲声明式 API 的时候说过，Server-Side Apply 给每个字段记着归谁管，代理只管自己写过的那些，没有写过的，它不去碰。

这里有一个盲区。多出了东西，报上去的状态仍然是「一致」。它的意思只是：写下来的那些，都对上了。

反过来，写下来的也别想在下游改。半夜出了事，你登到 east 上手工扩容，几秒以后就被改回去了。救急也要去改上面写的那一份，或者先让代理停下来。

各家产品在这一点上默认不一样。Argo CD 是一个常用的 GitOps 工具，它默认不会因为有人手工改了集群就自动改回去，要打开 `selfHeal` 才会。仓库里删掉的东西，默认也不会跟着从集群里删掉。用之前要查清楚。

## 拔掉管理面的电

所有的要求都写在管理面上，它看起来成了最要紧的一台。现在让它突然断电。这种事只能在自己的练习环境里做。断电之前，我在两个下游各放了一个小脚本，每秒访问一次自己集群里的 notes，一共 100 次。

先猜一下：管理面断电以后，我在 east 上做两件事：先删掉一个 notes 的 Pod，再用 `kubectl scale` 把份数手工改成 1。要求里写的是 3 份。接下来会怎样？

1. Pod 没有人补，份数也停在 1，要等管理面回来
2. Pod 会补上，份数停在 1，因为代理取不到要求，没有东西可比
3. Pod 会补上，份数也会改回 3

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

补 Pod 的是 east 自己的 ReplicaSet 控制器，它从来不知道有管理面。改份数的是代理，它上次取来的要求已经存在本地的 want.yaml 里，取不到新的，就拿这一份接着比。

</details>

curl 的退出码 28 是超时，说明管理面真的连不上了。然后删 Pod，等 4 秒；再改份数，等 22 秒：

```console
11:54:21 断电
[node-2]$ curl -sk -m 2 https://192.0.2.11:6443/readyz; echo "管理面，curl 退出码 $?"; ...; date +%T; kubectl delete $(kubectl get pod -l app=notes -o name | head -1); sleep 4; kubectl get pods; date +%T; kubectl scale deploy notes --replicas=1; sleep 22; tail -6 agent.log; kubectl get deploy notes
管理面，curl 退出码 28
...
11:54:39
pod "notes-68bf86cdbc-f5k99" deleted from demo namespace
NAME                     READY   STATUS    RESTARTS   AGE
notes-68bf86cdbc-2qgh5   1/1     Running   0          4s
notes-68bf86cdbc-sq284   1/1     Running   0          46s
notes-68bf86cdbc-sv674   1/1     Running   0          46s
11:54:43
deployment.apps/notes scaled
...
11:54:27 连不上管理面，按手里这份继续对
11:54:52 本地和要求不一样：
-  replicas: 1
+  replicas: 3
11:54:52 改好了
NAME    READY   UP-TO-DATE   AVAILABLE   AGE
notes   3/3     3            3           69s
```

删掉的 Pod，4 秒以内补上了。手工改的份数，9 秒以后也改回来了。代理的日志里多了一句「按手里这份继续对」，这就是我刚才从骨架里删掉的一处：取不到，就跳过第一步，后面照做。

一分钟后我给管理面通了电，等它能用，再写下一份新的要求，然后看 east 的代理，还有那 100 次访问：

```console
11:55:21 通电
11:55:51 管理面能用了
[node-1]$ ./want.sh east 2 east-back; sleep 15; ./fleet.sh
...
11:55:52 写下 east：2 份，east-back
...
[node-2]$ tail -7 agent.log; sleep 20; echo "断电前后每秒一次："; cat probe.txt
11:55:55 取到新的要求
...
11:55:55 改好了
断电前后每秒一次：
    100 200
```

最后一行的 100 是次数，200 是状态码，每一次都通了，west 也是一样。新的要求写下以后 3 秒，就在 east 落了地。

<strong>管理面断了，停下来的只有两件事：下新的要求，看全局的状态。</strong> 已经写下的要求，下游手里都有一份，各自照着做。

用图从头走一遍。先点「下游来取」，看纸条往哪边走；一直点到「管理面断电」以后，留意 east 是照着哪一张纸把份数改回来的：

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/management-plane)

## 想看一眼，线得从里面牵出来

纸条只能带回几个数字。要是 east 报上来说不就绪，你总想看看它的日志，可是管理面没有它的钥匙，也未必连得进去。我在 east 上挡住从管理面来的连接，再从管理面去连它，等满 3 秒，超时了：

```console
[node-1]$ curl -sk -m 3 https://192.0.2.12:6443/version; echo "直接连，curl 退出码 $?"
直接连，curl 退出码 28
```

既然只有里面能连出来，就让 east 先连出来，把这条连接留着。`ssh` 的 `-R` 正好做这件事，它在管理面的机器上开一个 16443 端口，谁连这个端口，数据就顺着已有的连接流回 east，交给 east 的 6443：

```console
[node-2]$ kubectl -n demo create sa fleet-view; kubectl create clusterrolebinding fleet-view --clusterrole=view --serviceaccount=demo:fleet-view; (setsid ssh -N ... -R 127.0.0.1:16443:127.0.0.1:6443 root@192.0.2.11 ...
serviceaccount/fleet-view created
clusterrolebinding.rbac.authorization.k8s.io/fleet-view created
...
```

这叫反向隧道，连接是从里往外建的，请求是从外往里走的。前两条命令是 east 在自己这边开的户头，叫 fleet-view，只能看。管理面就用这个户头，访问自己本机的 16443。下面的 `$E` 是一条填好了地址和身份的 kubectl：

```console
[node-1]$ ...; $E get pods -n demo -o wide | cut -c1-75; $E logs -n demo deploy/notes --tail=2; $E delete deploy notes -n demo 2>&1 | cut -c1-200
...
NAME                     READY   STATUS    RESTARTS   AGE   IP             
notes-6d4f56875c-2jwgz   1/1     Running   0          41s   198.51.100.41  
notes-6d4f56875c-tvwsh   1/1     Running   0          43s   198.51.100.40  
...
2026/12/26 03:55:56 notes v2: pid=1 host=notes-6d4f56875c-tvwsh, listening on :8080
Error from server (Forbidden): deployments.apps "notes" is forbidden: User "system:serviceaccount:demo:fleet-view" cannot delete resource "deployments" in API group "apps" in the namespace "demo"
```

看 Pod、看日志都可以，删除被拒绝了。隧道解决的是通不通，能做什么，仍然由 east 自己的 RBAC 说了算。随后我掐断隧道，管理面看不见 east 了，业务照常返回 200，代理也照样在报状态。

> 用 root 登录管理面来开隧道，是我这里图省事。正式环境要用专门的程序，例如 Kubernetes 的 Konnectivity，也是由里面的代理先连出来。

## 多这一层，要付出什么

最先要防的，是能写要求的人。管理面手里没有下游的钥匙，可是代理会把要求原样落到集群里，而我的代理用的是集群管理员的身份。谁能改那几段文字，谁就能让每个下游跑任何东西。审核和分批，省不得。

第二，你看到的总是过去。状态是下游报上来的，正常时晚几秒，下游要是断了线，列表上就一直留着它最后说的那句「一致」。所以 `fleet.sh` 把「报于」几点写在最前面，看状态要先看它。

第三，断得太久也不行。这次只断了一分钟，时间再长，代理手里的令牌会过期，证书会过期，想改的东西也一直改不了。我的令牌有效期是两小时，没有等到它过期去试。

最后，集群多了，不等于更可靠。east 整个坏掉，west 并不会自动接过它的用户，得有人把流量切过去，那是另一套本事，这门课没有讲。

## 回到那一次回车

课讲到这里，可以把整条路走一遍了。就用刚才那条要求，11:55:52，我在管理面上写下：east，2 份，标题改成 east-back。

这几个字先进了管理面的 etcd，换来一个序号。3 秒后，east 的代理来取，发现和手里的不一样，把它写进 east 自己的 API Server，在 east 的 etcd 里又换来一个序号。

Deployment 控制器一直在听，听见图纸变了，建出一个新的 ReplicaSet。ReplicaSet 控制器数一数，少了，建出 Pod。调度器在 Pod 上填好 node-2。node-2 的 kubelet 看见自己名下多了一个，去找 containerd。从控制器到 kubelet，谁也没有指挥谁，每一个都只看自己关心的那一栏。

containerd 叫来 shim，shim 叫来 runc，runc 造出一个孩子。这个孩子没有马上去跑 notes，它停在那个空档里，第一课请你一定要记住的那个，在 fork 之后，exec 之前。编号换了一套，根目录换了一个，账记到了自己的那一组，用不到的权限收走了。

然后，exec。

刚才隔着隧道看到的那行日志，就是它说的第一句话。03:55:56 是世界时，换成北京时间是 11:55:56，离我写下那几个字，过去了 4 秒。日志说 `pid=1`，正在听 8080 端口。第一课里，你敲下 `./notes`，按下回车，它的编号是 3351850，做的也是这件事：监听一个端口，写一个文件，读一个文件。

隔着这么多层，最底下仍然是一个进程。中间每一层，都是因为前一层留下了一个麻烦，才加上去的。

第一课开头有一个问题：怎样让一个程序稳定地跑着，既不打扰别人，也不被别人打扰。课程的前半段回答了后面那半句，办法是让每个进程只看见自己的一份，再给它用掉的东西记账、设上限。

「稳定地跑着」，花了更长的篇幅。一台机器会坏，一份程序会退出，靠人守着总有漏掉的时候。所以我们写下想要几份，让一个循环一直去看。ReplicaSet 看着几个 Pod，kubelet 看着一台机器，Operator 看着一个应用，今天这个代理看着一个集群。

看着的人自己也会倒下。于是还有另一个想法，一路上也见过好几回：杀掉 containerd，notes 不停，因为守着它的是 shim；停掉 API Server，Pod 照跑；拔掉管理面，集群照跑。做决定的和干活的分开，手里都留着一份要用的东西，上面一时不在，下面还能过日子。

## 总结

管很多个集群，办法是在上面写下每个集群该是什么样，由下面的代理来取、比、改、报。连接从下游发起，管理面不用拿着大家的钥匙。它断了电，下新要求和看全局都要等一等，业务不用等。代价是一处写错会错到很多地方，状态总是晚一步，没写进要求的东西，它也看不见。

<strong>从一个进程到一群集群，我们反复用的是同一个动作：写下想要的，看看实际的，差多少，补多少。</strong> 以后遇到没学过的组件，也可以先这样问它：想要的写在哪里，实际的从哪里看，由谁来补，它要是停了，谁还在干活。

这门课讲了 notes 平时怎样跑起来，也弄坏过它很多次，只是每一次，都是我先知道哪里坏了。真的坏掉的时候，你只会收到一条告警。去「值班」挑一起案子，这一次，命令由你来敲，回车也由你来按。

## 换个地方想一想

用户说 west 的服务已经打不开二十分钟了。你在管理面上看状态，west 那一行写着「一致，就绪 3/3」。第一步该做什么？

1. 状态是一致的，说明 west 没有问题，让用户检查自己的网络
2. 看这一行是几点几分报上来的，如果停在二十多分钟以前，它说的就是那时的事，要另外想办法去看 west 现在的样子
3. 在管理面上把 west 的要求原样再写一遍，催代理重新对一次

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

管理面不会去问下游，它只存着下游最后一次报上来的话。west 要是整个断了线，这句话就一直停在那里。原样再写一遍也没有用，内容没有变，代理要是还活着，本来每 5 秒就在对；要是不在了，写什么它都取不到。

</details>

## 来源

2026-12-26 11:52:19 至 11:56:49 实测，同一段会话。三台虚拟机各装成一个单节点集群，Kubernetes v1.34.10，一个当管理面，两个当下游。下游的代理是一段 shell，要求存在管理面的一个 ConfigMap 里。正式的多集群产品和 Git 仓库都没有安装，有关说法取自官方文档。管理面断电 1 分钟，更长时间的中断、令牌到期以后的表现没有实测。日志里的时刻是世界时，加 8 小时是北京时间。集群本来就用文档网段，未做地址替换。

- [Open Cluster Management: Architecture](<https://open-cluster-management.io/docs/concepts/architecture/>)：管理面只写下要求，由下游的代理来取；管理面中断时代理继续工作；用反向隧道访问下游
- [Karmada: Cluster Registration](<https://karmada.io/docs/userguide/clustermanager/cluster-registration/>)：推送式与拉取式的区别，以及各自适合的网络环境
- [OpenGitOps Principles](<https://github.com/open-gitops/documents/blob/main/PRINCIPLES.md>)：GitOps 的四条原则：声明式、有版本、自动拉取、持续对齐
- [Argo CD: Automated Sync Policy](<https://argo-cd.readthedocs.io/en/stable/user-guide/auto_sync/>)：手工改动默认不会自动改回，仓库里删掉的资源默认不会跟着删除
- [Server-Side Apply](<https://v1-34.docs.kubernetes.io/docs/reference/using-api/server-side-apply/>)：每个字段归谁管，以及强制接管
- [Communication between Nodes and the Control Plane](<https://v1-34.docs.kubernetes.io/docs/concepts/architecture/control-plane-node-communication/>)：Konnectivity 由节点一侧的代理先建立连接
- [KEP-2149: ClusterId for ClusterSet identification](<https://github.com/kubernetes/enhancements/blob/master/keps/sig-multicluster/2149-clusterid/README.md>)：用 kube-system 命名空间的 uid 来认一个集群
- [etcd: Tuning](<https://etcd.io/docs/v3.6/tuning/>)：成员之间的网络往返时间怎样影响心跳与选举

上一篇：[升级、证书与备份：给跑着的集群动手术](cluster-ops.md) · 下一篇：[多个服务同时报错，值班的 kubectl 也开始超时](api-storm.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
