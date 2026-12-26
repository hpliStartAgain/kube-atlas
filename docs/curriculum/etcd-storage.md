# etcd 怎样存下每一次修改

第八部分 控制面与节点深潜

给 notes 改了三次份数，etcd 里存着几份？答案是都在，直到有人来清理。这一课打开 etcd 的数据目录，看它为什么从不覆盖旧数据，为什么每次写入都要等磁盘，以及空间写满的那一天该怎么办。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/etcd-storage) · 约 21 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课我们知道了，几台 etcd 靠抄同一本账保持一致。账本上记的是一条条修改，可是 API Server 来问的时候，要的是「notes 现在是什么样」，总不能每次都从第一条开始把账重算一遍。

所以每台 etcd 手里除了账本，还得有一份算好的数据。这一课就来看，这两样东西在磁盘上是什么样子，又是怎样配合的。

## 一个对象，就是一个键

先看 Kubernetes 往 etcd 里放了些什么。etcd 是一个键值数据库，给一个键，还你一个值。列出和 `demo` 有关的几个键：

```console
[lab]$ cp-lab etcdctl get /registry/ --prefix --keys-only | grep /demo/ | grep -E "deploy|replica|pods|serviceaccounts"
/registry/deployments/demo/notes
/registry/pods/demo/notes-6d66f5b587-7hjtp
/registry/pods/demo/notes-6d66f5b587-jq2qp
/registry/pods/demo/notes-6d66f5b587-rjlwv
/registry/replicasets/demo/notes-6d66f5b587
/registry/serviceaccounts/demo/default
/registry/serviceaccounts/demo/notes
```

键的样子和目录很像，前面是固定的 `/registry`，然后是资源、命名空间、名字。每个对象一个键，没有别的表，也没有关联。

值是什么？看看 notes 的前 40 个字节：

```console
[lab]$ cp-lab etcdctl get /registry/deployments/demo/notes --print-value-only | head -c 40 | od -c
0000000   k   8   s  \0  \n 025  \n  \a   a   p   p   s   /   v   1 022
0000020  \n   D   e   p   l   o   y   m   e   n   t 022 355 023  \n 301
0000040 017  \n 005   n   o   t   e   s
0000050
```

开头是 `k8s` 加一个零字节，是个记号，后面是一种紧凑的二进制格式，能隐约认出 apps/v1、Deployment 和 notes。它不是你写的 YAML，YAML 只是给人看的。

Secret 也是这样存的。第七部分讲配置与密钥的时候，我们用 `hexdump` 看过，密码原样躺在里面，默认没有加密。所以谁拿到了 etcd 的数据盘或者备份，谁就拿到了全部密钥。

再看这个键附带的几个数字，和 Kubernetes 对象上的版本号对一对：

```console
[lab]$ cp-lab etcdctl get /registry/deployments/demo/notes -w json | jq -c ".kvs[0] | {create_revision, mod_revision, version}"; kubectl get deploy notes -o jsonpath="{.metadata.resourceVersion}"; echo
{"create_revision":229,"mod_revision":313,"version":6}
313
[lab]$ kubectl scale deploy/notes --replicas=4; sleep 4; cp-lab etcdctl get /registry/deployments/demo/notes -w json | jq -c ".kvs[0] | {create_revision, mod_revision, version}"; kubectl get deploy notes -o jsonpath="{.metadata.resourceVersion}"; echo
deployment.apps/notes scaled
{"create_revision":229,"mod_revision":328,"version":10}
328
```

第五部分讲 `resourceVersion` 时说过，它就是 etcd 的修改序号，这里两边都是 313，扩容以后都是 328。下面就来弄清楚这个序号是什么。

## 改了三次，三次都还在

换到一台单独的 etcd 上，从头开始，免得被 Kubernetes 自己的写入干扰。把同一个键连改三次：

```console
[lab]$ etcdctl put notes blue; etcdctl put notes red; etcdctl put notes green
OK
OK
OK
[lab]$ cat show.sh; bash show.sh notes
# show.sh 键 [参数]：值和三个修改序号
etcdctl get "$@" -w json | jq -c '{revision: .header.revision, kvs: [.kvs[]? | {key: (.key|@base64d), value: (.value|@base64d), create: .create_revision, mod: .mod_revision, version}]}'
{"revision":4,"kvs":[{"key":"notes","value":"green","create":2,"mod":4,"version":3}]}
```

`show.sh` 是我写的小脚本，把有用的几个数字挑出来。值是最后写的 `green`，没有意外。

`revision` 是 4，它是整个数据库的序号，每成功写一次就加一，不分是哪个键。它从 1 开始，三次写入以后就是 4。`mod` 是这个键最后一次被改时的序号，`create` 是它被创建时的序号，`version` 是它被改过几次。

别把它和上一课账本里的记录编号弄混，那是两套数。账本里，新领导者写的空记录、增减成员，都各占一条；`revision` 只数对数据的修改，Kubernetes 的 `resourceVersion` 用的就是它。

现在问一个奇怪的问题：序号是 3 的时候，它是什么？

```console
[lab]$ bash show.sh notes --rev=3; bash show.sh notes --rev=2
{"revision":4,"kvs":[{"key":"notes","value":"red","create":2,"mod":3,"version":2}]}
{"revision":4,"kvs":[{"key":"notes","value":"blue","create":2,"mod":2,"version":1}]}
```

`red` 和 `blue` 都还在。再狠一点，把它删掉：

```console
[lab]$ etcdctl del notes; bash show.sh notes; bash show.sh notes --rev=4
1
{"revision":5,"kvs":[]}
{"revision":5,"kvs":[{"key":"notes","value":"green","create":2,"mod":4,"version":3}]}
[lab]$ etcdctl put notes white; bash show.sh notes
OK
{"revision":6,"kvs":[{"key":"notes","value":"white","create":6,"mod":6,"version":1}]}
```

现在查，没有了；查删除之前的序号 4，还在。再写一个新的，`version` 从 1 重新数起，`create` 也变了，它是一个新的键，只是恰好同名。

所以 etcd 从不覆盖，也从不真的删除，每一次修改都是在末尾添一份新的，带上序号。这种做法叫 MVCC，多版本并发控制。

为什么要留着旧的？有两个好处。一个是读和写互不妨碍，有人在按序号 3 慢慢地读一大批数据，别人尽管往后写，他看到的始终是同一个时刻的样子。另一个更重要，它让 etcd 可以回答「从序号 3 以后都发生了什么」，这正是下一课的主角。

一次写多个键的时候，它们共用一个序号：

```console
[lab]$ etcdctl txn < txn.txt >/dev/null       # txn.txt 里是两条：put a 1，put b 2
[lab]$ bash show.sh a; bash show.sh b
{"revision":7,"kvs":[{"key":"a","value":"1","create":7,"mod":7,"version":1}]}
{"revision":7,"kvs":[{"key":"b","value":"2","create":7,"mod":7,"version":1}]}
```

两个键的 `mod` 都是 7。这叫事务，要么都成功，要么都不成功，外面的人不会看到只改了一半的样子。

第五部分的 409 冲突，API Server 也是用它做到的：在一个事务里写明，如果这个键的 `mod` 还是我读到的那个数，就写入，否则什么都不做。

## 磁盘上，序号才是键

那么这些旧版本在磁盘上是怎么摆放的？停掉 etcd，打开它的数据文件：

```console
[lab]$ etcd-dump-db iterate-bucket --decode /var/lib/solo/member/snap/db key
rev={Revision:{Main:7 Sub:1} tombstone:false}, value=[key "b" | val "2" | created 7 | mod 7 | ver 1]
rev={Revision:{Main:7 Sub:0} tombstone:false}, value=[key "a" | val "1" | created 7 | mod 7 | ver 1]
rev={Revision:{Main:6 Sub:0} tombstone:false}, value=[key "notes" | val "white" | created 6 | mod 6 | ver 1]
rev={Revision:{Main:5 Sub:0} tombstone:true}, value=[key "notes" | val "" | created 0 | mod 0 | ver 0]
rev={Revision:{Main:4 Sub:0} tombstone:false}, value=[key "notes" | val "green" | created 2 | mod 4 | ver 3]
rev={Revision:{Main:3 Sub:0} tombstone:false}, value=[key "notes" | val "red" | created 2 | mod 3 | ver 2]
rev={Revision:{Main:2 Sub:0} tombstone:false}, value=[key "notes" | val "blue" | created 2 | mod 2 | ver 1]
```

看出和前面有什么不同了吗？在 etcd 外面，键是 `notes`。而在磁盘上，键是序号，`notes` 只是值的一部分。

第一个数是主序号，第二个数是子序号，同一个事务里的两次修改，用 7.0 和 7.1 区分。序号 5 那一行标着 `tombstone:true`，墓碑，它的意思是「到这里，notes 被删了」。删除也是添上一条。

以序号为键，新数据永远添在最末尾，写起来很省事。可是要找 `notes` 怎么办，难道从头翻一遍？

etcd 在内存里另外放了一份索引，记着每个名字对应哪些序号。读 `notes` 的时候，先在内存里查到它最新的序号是 6，再拿 6 去磁盘上取值。读序号 3 时的样子，就在那一串里找不超过 3 的最大的那个。

这份索引只在内存里，重启的时候，把数据文件从头扫一遍重新建起来。所以 etcd 的数据越多，占的内存越多，启动也越慢。

磁盘上的这个文件用的是一个叫 BoltDB 的库。它把文件分成大小相同的页，按键的次序排成一棵树，想找哪个键，从树根往下走几步就到。它还有一个特点，下一节就要用到：改动的时候从不在原来的页上改，而是写到新的页，最后换一下树根，这样即使写到一半断电，旧的那棵树仍然是完整的。

## 先记账，再改数据

现在可以回答上一课末尾的问题了：为什么要等磁盘？

重新启动 etcd，看看它的数据目录。里面有两样东西，一个是刚才看的数据文件，另一个是账本：

```console
[lab]$ ls -l /var/lib/solo/member/wal /var/lib/solo/member/snap
/var/lib/solo/member/snap:
total 20
-rw------- 1 root root 16801792 Dec 26 02:06 db

/var/lib/solo/member/wal:
total 125000
-rw------- 1 root root 64000000 Dec 26 02:06 0.tmp
-rw------- 1 root root 64000000 Dec 26 02:06 0000000000000000-0000000000000000.wal
```

账本叫 WAL，预写日志，每个文件一开始就占好 64 MB。上一课用工具打开的就是它。里面是一条条修改，按收到的次序往后写。

我用第一部分学过的 strace 盯着 etcd，`-p` 后面的 52672 是它的进程号，然后写入一次，看它对磁盘做了什么：

```console
[lab]$ strace -f -y -tt -e trace=write,pwrite64,fdatasync -s 12 -o st.txt -p 52672 2>/dev/null & sleep 1; etcdctl put notes black; sleep 1; kill %1
OK
```

`st.txt` 里和这次写入有关的几行是这样的，我把很长的文件名缩短了，最前面一列是 etcd 里各个线程的编号：

```console
52686 02:06:09.014184 write(8<wal/....wal>, "\31\0\0\0\0\0\0\207\10\3\20\356"..., 96) = 96
52686 02:06:09.014298 fdatasync(8<wal/....wal>) = 0
52676 02:06:09.015122 write(12<socket:[274923]>, "\0\0\16\1\4\0\0\0\1\210_\213"..., 98) = 98
52677 02:06:09.045532 pwrite64(7<snap/db>, "\4\0\0\0\0\0\0\0\2\0\n\0"..., 4096, 16384) = 4096
52677 02:06:09.045730 fdatasync(7<snap/db>) = 0
52677 02:06:09.046043 pwrite64(7<snap/db>, "\0\0\0\0\0\0\0\0\4\0\0\0"..., 4096, 0) = 4096
52677 02:06:09.046119 fdatasync(7<snap/db>) = 0
```

第一行，把这条修改写进账本。第二行，`fdatasync`，和第二部分讲页缓存时的 `fsync` 是一类，只是少写一些无关紧要的文件属性。写文件只是写进内存，要调用它，等数据真的落到磁盘上才返回。

第三行，向网络连接写出 98 个字节，这才是给客户端的答复。

最后四行是在写数据文件，那已经是 30 毫秒以后的事了，客户端早就收到了「写好了」。`pwrite64` 是写到文件里指定的位置，先把新的一页写在 16384 处，再改位置 0 的开头那一页，换掉树根，正是上一节说的做法。

次序就是全部的答案。先把账记牢，再答应客户端，至于真正去改数据文件，不着急，攒一批一起做。默认是每 100 毫秒，或者攒够一万次修改，合并成一次提交：

`server/storage/backend/backend.go:35-36`（etcd v3.6.5）

```go
	defaultBatchLimit    = 10000
	defaultBatchInterval = 100 * time.Millisecond
```

那么在这 30 毫秒里断电了怎么办？数据文件里没有这次修改，可是账本里有。重启的时候，etcd 会从账本里把数据文件还没赶上的那几条重新执行一遍。

反过来，要是不等 `fdatasync` 就答复，断电以后账本里也没有，已经答应过客户端的事就反悔了。上一课说「多数派抄好了才算提交」，这个「抄好」必须是落到磁盘上的，否则机房一停电，几台机器会一起忘记。

<strong>etcd 每一次写入的速度，取决于多数派的机器把账本刷到磁盘有多快。</strong>

这也说明了为什么大家总强调，etcd 要用好的磁盘，而且不能和别的写盘很凶的程序放在一起。账本刷得慢，每次写入就慢；慢到一定程度，领导者连心跳都发不及时，跟随者以为它死了，就会重新选举，选完又慢，又选，整个控制面忽好忽坏。

官方文档给的参考是，刷账本的耗时，100 次里有 99 次应当在 10 毫秒以内，指标叫 `etcd_disk_wal_fsync_duration_seconds`。排查 etcd 变慢，第一个要看的就是它。

## 旧版本总要有人清理

只添不删，文件总有撑满的一天。来做个夸张的实验，同一个键反复写 300 遍，每次 133 KB。下面的 MiB，就是前面一直说的 MB，按 1024 进位：

```console
[lab]$ cat size.sh; bash size.sh
# 文件多大、里面有多少还在用、当前修改序号
etcdctl endpoint status -w json | jq -r '.[0].Status | "文件 \(.dbSize / 1048576 * 10 | round / 10) MiB  在用 \(.dbSizeInUse / 1048576 * 10 | round / 10) MiB  revision \(.header.revision)"'
文件 0 MiB  在用 0 MiB  revision 1
[lab]$ for i in $(seq 300); do etcdctl put big < blob >/dev/null; done; bash size.sh       # 同一个键写 300 遍，每次 133 KB
文件 47.3 MiB  在用 38.7 MiB  revision 301
```

只有一个键，文件却长到了 47.3 MiB，因为 300 个版本都留着。

清理分两步，两步各管一件事，很容易混淆。第一步叫压缩，compact，告诉 etcd，序号 296 以前的历史我不要了：

```console
[lab]$ etcdctl compact 296
compacted revision 296
[lab]$ bash size.sh
文件 47.8 MiB  在用 1.1 MiB  revision 303
[lab]$ etcdctl get big --rev=200 2>&1 | grep -v "^{"
Error: etcdserver: mvcc: required revision has been compacted
```

序号从 301 走到 303，是我中间等它清理时随手写了两次别的键。在用的部分从 38.7 MiB 降到了 1.1 MiB，旧版本真的没有了，再去读序号 200，得到的是一个错误：需要的版本已经被压缩掉了。请记住这句话，下一课会再次碰到它。

可是文件本身一点没有变小，还是 47.8 MiB。空出来的那些页留在文件里，等着以后写新数据时再用，并没有还给操作系统。

要让文件变小，得做第二步，碎片整理，defrag。它把还在用的数据抄到一个新文件里，再换掉旧的：

```console
[lab]$ etcdctl defrag; bash size.sh
Finished defragmenting etcd member[http://127.0.0.1:12379]. took 15.995764ms
文件 0.8 MiB  在用 0.8 MiB  revision 303
```

整理的时候，这一台 etcd 会停止响应，数据越多停得越久。所以要一台一台地做，领导者留到最后。

在 Kubernetes 里，第一步不用你操心，API Server 每 5 分钟压缩一次，把 5 分钟以前的历史清掉。第二步它不会替你做，需要自己安排。不过平时也不必总惦记着，空出来的页会被重新用上，只有在大量删除之后，文件明显比在用的大很多时，才有必要整理。

用下面的图把账本、索引和数据文件合起来走一遍。先点几次「改一次」，再点「删掉 notes」，又改一次，然后依次点「压缩」和「碎片整理」，留意总页数和在用的页数，分别是在哪一步降下来的：

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/etcd-storage)

先猜一下：一个集群里曾经有人误建了几十万个对象，后来全部删掉了。过了一个小时，etcd 的数据文件还是很大。为什么？

1. 删除只是写下墓碑，对象的数据永远不会消失
2. 历史版本已经被自动压缩掉了，但空出来的页还留在文件里，要做碎片整理才会变小
3. Kubernetes 不允许 etcd 的文件变小

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

删除写下的是墓碑，几分钟后 API Server 的自动压缩会把旧版本和墓碑一起清掉，这时在用的部分已经降下来了。文件大小不变，是因为腾空的页留给以后使用。看指标时要把文件大小和在用大小分开看。

</details>

## 写满的那一天

etcd 给数据文件设了一个上限，默认 2 GB，官方建议最多调到 8 GB。我把它设成 64 MiB，一直写到满：

```console
[lab]$ for i in $(seq 700); do etcdctl put big < blob >/dev/null 2>err.txt || break; done; grep Error err.txt; bash size.sh
Error: etcdserver: mvcc: database space exceeded
文件 64.2 MiB  在用 51.9 MiB  revision 695
[lab]$ etcdctl alarm list
memberID:15985099378392235387 alarm:NOSPACE 
[lab]$ etcdctl put small 1 2>&1 | grep Error; etcdctl get big | wc -c
Error: etcdserver: mvcc: database space exceeded
133341
```

超过上限以后，它竖起一面叫 NOSPACE 的警报，从此拒绝所有写入，哪怕只写一个字节。读还是可以的。

这面警报是整个集群共享的，任何一台满了，所有机器都不能写。放到 Kubernetes 上，就是所有的创建和修改都失败，控制器写不了状态，节点续不了租约。

为什么要这样？因为等到磁盘真的写满再停，账本也写不进去，那时连抢救的余地都没有。提前停下，是为了留出空间来清理。

清理的次序是，压缩，整理，最后别忘了亲手把警报放下来：

```console
[lab]$ etcdctl compact 695; etcdctl defrag; bash size.sh; etcdctl put small 1 2>&1 | grep Error
compacted revision 695
Finished defragmenting etcd member[http://127.0.0.1:12379]. took 30.239078ms
文件 0.1 MiB  在用 0.1 MiB  revision 695
Error: etcdserver: mvcc: database space exceeded
[lab]$ etcdctl alarm disarm; etcdctl put small 1
memberID:15985099378392235387 alarm:NOSPACE 
OK
```

请看中间那一次，空间已经腾出来了，写入仍然失败。警报不会自动解除，要确认处理好了，再执行 `alarm disarm`。

真实集群里把 etcd 写满的，往往不是你部署的应用，而是失控的控制器反复创建对象，或者有人把大文件塞进了 ConfigMap。所以除了清理，还得找出是谁在写。

## 会过期的键，和倒不回去的时间

还有两样东西要讲。第一样是租约，lease。它是一个倒计时，可以把键挂在上面，时间到了，键自动消失。我先用 `etcdctl lease grant 5` 申请了一个 5 秒的，下面 `--lease` 后面那一长串就是它的编号：

```console
[lab]$ etcdctl put beat alive --lease=7d7ba2adaf7041ca; etcdctl get beat --print-value-only; sleep 7; etcdctl get beat --print-value-only | wc -c
OK
alive
0
```

7 秒以后再查，什么都没有。主人要想让它一直在，就得不停地续租。Kubernetes 里的事件就是这样存的，一个小时以后自动清掉，不然它们会比所有对象加起来都多。

第二样是备份。`snapshot save` 会存下某一刻的全部数据，`etcdutl` 是专门查看和处理这种离线文件的工具：

```console
[lab]$ etcdctl put notes before; etcdctl snapshot save snap.db 2>/dev/null; etcdutl snapshot status snap.db -w table
OK
Snapshot saved at snap.db
Server version 3.6.0
+----------+----------+------------+------------+---------+
|   HASH   | REVISION | TOTAL KEYS | TOTAL SIZE | VERSION |
+----------+----------+------------+------------+---------+
| 56451b92 |      699 |          4 |     295 kB |   3.6.0 |
+----------+----------+------------+------------+---------+
[lab]$ for i in 1 2 3; do etcdctl put notes after-$i; done; bash show.sh notes
OK
OK
OK
{"revision":702,"kvs":[{"key":"notes","value":"after-3","create":699,"mod":702,"version":4}]}
```

备份之后又改了三次。现在不加额外的参数，直接用备份恢复出一台新的 etcd，运行在另一个端口上：

```console
[lab]$ ETCDCTL_ENDPOINTS=http://127.0.0.1:13379 bash show.sh notes
{"revision":699,"kvs":[{"key":"notes","value":"before","create":699,"mod":699,"version":1}]}
```

数据回到了 `before`，这在意料之中。可是请留意序号，它从 702 退回到了 699。

这对 Kubernetes 来说很危险。集群里的控制器和 kubelet 都记着「我已经看到了 702」，现在数据库告诉它们现在是 699，然后又重新走到 700、701、702，内容却和它们见过的完全不同。它们会以为自己什么都没有错过，手里拿着的却是一份不存在的历史。

所以恢复的时候，要让序号往前跳一大截，并且声明以前的历史都不要了：

```console
[lab]$ etcdutl snapshot restore snap.db --data-dir=/var/lib/again --bump-revision 1000000 --mark-compacted 2>&1 | grep -c "restored snapshot"
1
[lab]$ ETCDCTL_ENDPOINTS=http://127.0.0.1:13379 bash show.sh notes
{"revision":1000699,"kvs":[{"key":"notes","value":"before","create":699,"mod":699,"version":1}]}
```

序号变成了 1000699，以后发出去的号，不会再和别人见过的重复。

光跳号还不够。拿着 702 回来的人要从那里接着听，etcd 只会当他离开了一阵，这中间什么也没有发生。`--mark-compacted` 把跳过的这一大段连同以前的历史都标成已压缩，他再报 702，得到的就是刚才见过的那个错误，需要的版本已经被压缩掉了，只能把全部数据重新取一遍。这两个参数就是为 Kubernetes 准备的。

备份还有一条边界要想清楚。它恢复的是「集群应该是什么样」的记忆，不是集群本身。备份之后新建的 Pod，进程还在节点上跑着，记忆里却没有它们，恢复以后会被当作多余的清掉；备份之后删掉的，又会被重新建出来。存储卷里的数据完全不在备份里。

所以它是最后一道保险。三台里坏一台，换一台新的，让它从别人那里抄账就好，不要动备份。

## 总结

etcd 从不覆盖，每次修改添一份新的，带上一个全局的序号；磁盘上以序号为键，名字到序号的对应放在内存里。写入时先把账本刷到磁盘，再答应客户端，数据文件可以稍后再改。旧历史靠压缩清除，文件变小靠碎片整理，写满了会竖起警报拒绝写入。

有一件事我提了两次，都没有展开：保留历史，是为了能回答「从某个序号以后都发生了什么」。

第五部分说过，每一站都盯着 API Server 上自己关心的变化。盯着，具体是怎么个盯法？几千个 kubelet 要是每秒都来问一遍「有我的 Pod 吗」，再好的数据库也受不了。要是改成有变化就通知，那么网络断了一下，漏掉了几个通知，又怎么补上？下一课，我们就来看 Watch。

## 换个地方想一想

etcd 报 NOSPACE，kubectl 的写操作全部失败。值班的人执行了 defrag，文件大小几乎没有变化，写入依然失败。他漏了什么？

1. 应该重启 API Server，让它重新连接
2. 应该先压缩，把旧版本清掉，再整理；最后还要解除警报
3. 应该直接删掉 WAL 文件腾出空间

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

碎片整理只能去掉已经空出来的页，旧版本没有压缩，就都算在用，整理不出空间。正确的次序是压缩、整理、解除警报，然后去找是什么在大量写入。WAL 是账本，删掉它这台 etcd 就再也起不来了。

</details>

## 来源

2026-12-25 至 26 日实测。etcd v3.6.5。Kubernetes 对象取自前几课的独立控制面，其余实验用一台单独的 etcd 完成，历史版本与系统调用为一段会话，空间与备份为另一段。实验机的磁盘是虚拟盘，文中不讨论耗时的绝对值，磁盘延迟的参考值引自 etcd 官方文档。源码引自 etcd v3.6.5 与 Kubernetes v1.34.10。

- [etcd data model](<https://etcd.io/docs/v3.6/learning/data_model/>)：多版本、主序号与子序号、墓碑、内存索引
- [etcd maintenance](<https://etcd.io/docs/v3.6/op-guide/maintenance/>)：压缩、碎片整理、空间配额与 NOSPACE 的处理
- [etcd FAQ](<https://etcd.io/docs/v3.6/faq/>)：磁盘延迟的参考值与慢磁盘的后果
- [etcd disaster recovery](<https://etcd.io/docs/v3.6/op-guide/recovery/>)：快照恢复与 bump-revision、mark-compacted
- [Operating etcd clusters for Kubernetes](<https://v1-34.docs.kubernetes.io/docs/tasks/administer-cluster/configure-upgrade-etcd/>)：Kubernetes 下的备份、恢复与碎片整理
- [Encrypting Confidential Data at Rest](<https://v1-34.docs.kubernetes.io/docs/tasks/administer-cluster/encrypt-data/>)：Secret 默认不加密，以及怎样配置
- [etcd v3.6.5 storage/backend/backend.go](<https://github.com/etcd-io/etcd/blob/v3.6.5/server/storage/backend/backend.go#L35-L36>)：合并提交的间隔与数量
- [etcd v3.6.5 storage/mvcc/key\_index.go](<https://github.com/etcd-io/etcd/blob/v3.6.5/server/storage/mvcc/key_index.go#L28-L77>)：名字到序号的索引与压缩后的变化
- [Kubernetes v1.34.10 storagebackend/config.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/staging/src/k8s.io/apiserver/pkg/storage/storagebackend/config.go#L38>)：API Server 每 5 分钟压缩一次

上一篇：[Raft：几台机器怎样对一件事达成一致](raft.md) · 下一篇：[Watch：怎样不漏掉任何一次变化](etcd-watch.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
