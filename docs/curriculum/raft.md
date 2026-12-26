# Raft：几台机器怎样对一件事达成一致

第八部分 控制面与节点深潜

整个集群的记忆都在 etcd 里，所以它不能只有一份。可是几台机器各存一份，谁说了算？断网的时候会不会各记各的？这一课从一台机器坏掉讲起，一步一步推出 Raft 的每一条规则，再把领导者杀掉、把网线拔掉，看它是不是真的这样做。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/raft) · 约 26 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课的最后，alice 的请求过完了三道门，要存进 etcd。整个集群里有哪些对象、每个对象是什么样子，全都在那里，别处没有第二份。

所以放 etcd 的那台机器要是坏了，集群就失忆了。节点上的程序也许还在跑，但没有人知道它们为什么在跑、应该跑几个。

谁都会想到，那就多放几台，每台存一份。这个念头很自然，可是真的动手去做，每往前走一步都会撞上一个新麻烦。这一课我们就顺着麻烦往前走，走到最后，得到的就是 Raft。

## 先定两件事：几台同意才算数，同意的是什么

先试最简单的，两台机器，甲和乙，每次写入都写两份。

平时没有问题。现在甲发现联系不上乙了。甲该怎么办，是继续接受写入，还是停下来？

如果停下来，那么任何一台坏了，整个系统就停了，两台反而比一台更容易出事。

如果继续，麻烦更大。因为甲没有办法分辨，乙是真的坏了，还是好好的，只是两台之间的网线断了。要是后一种，乙那边也在想同样的问题，它也决定继续。于是两边各自接受写入，alice 在这边把份数改成 4，bob 在那边改成 2，等网络恢复，出现了两份互相矛盾的记忆，谁也说不清哪一份算数。这种情形叫脑裂。

问题的根子在于，两边都能自己做主。要避免它，就得有一条规矩，保证任何时候最多只有一边能做主。

这条规矩就是多数派：<strong>一件事要有超过半数的机器同意，才算数。</strong> 三台里要有两台，五台里要有三台。网络不管怎样断开，最多只有一边能凑够半数，另一边凑不够，就老老实实停下来。

再看两台的情形，超过一半就是两台都要在，坏一台就停，果然不行。三台能坏一台，五台能坏两台。

多数派还有一个更深的好处，后面会反复用到：任意两个多数派，至少有一台机器是重合的。五台里随便挑三台，再随便挑三台，总有一台两次都被挑中。它亲眼见过上一次的决定，所以决定不会被悄悄忘掉。

几台同意定下来了，接下来是同意什么。

直接同步最终的数据不好办，数据可能有几个 GB。Raft 的办法是记账：把每一次修改写成一条记录，按先后排好，编上号。第 1 条，把 a 改成 1；第 2 条，把 b 改成 2；第 3 条，把 a 改成 5。这本账叫日志。

只要每台机器上的账一模一样，都从空白开始，按同样的次序执行一遍，得到的数据必然一模一样。这个思路叫复制状态机，它把「让几份数据保持一致」变成了一个更清楚的问题，「让几本账保持一致」。

那么谁来写这本账？要是每台都能往里加，两台同时加了第 4 条，内容还不一样，又要吵起来。

Raft 的选择很干脆：只让一台来写，它叫领导者，其余的都是跟随者。所有修改都交给领导者，由它定下先后次序，编好号，再发给大家抄。

看看 lab 上的三台 etcd。我写了一个小脚本，每台报一行。里面的 `cp-lab` 是操作这套实验环境的工具，替 `etcdctl` 带好地址和证书，后面停掉、启动某一台也用它：

```console
[lab]$ cat st.sh; bash st.sh
# 每台报一行：身份、任期、提交到第几条、执行到第几条
cp-lab etcdctl endpoint status -w json 2>/dev/null | jq -r '.[] | [
  ({"2379": "etcd-1", "2479": "etcd-2", "2579": "etcd-3"}[.Endpoint[-4:]]),
  (if .Status.leader == .Status.header.member_id then "leader  " else "follower" end),
  "term=\(.Status.raftTerm)", "commit=\(.Status.raftIndex)", "applied=\(.Status.raftAppliedIndex)"] | join("  ")'
etcd-1  follower  term=2  commit=11  applied=11
etcd-2  leader    term=2  commit=11  applied=11
etcd-3  follower  term=2  commit=11  applied=11
```

etcd-2 是领导者。`term` 马上就讲，`commit` 和 `applied` 再过一节讲，现在你只要看到三台的数字完全相同。

## 领导者没了，怎么再选一个

只让一台说了算，它坏了怎么办？那就再选一个。这件事拆开来，有好几个小问题。

第一，怎么知道它坏了。领导者每隔 100 毫秒给每个跟随者发一次消息，哪怕没有事情，也要说一声我还在，这叫心跳。跟随者很久没有收到，就当它不在了。

第二，谁来当下一个。谁先等不及，谁就站出来，请大家投票。每台机器只能投一票，拿到多数派的票就当选。

第三，要是几台同时站出来，票分散了，谁都不够半数怎么办？让每台等待的时间不一样。等多久是随机的，在 1 秒到 2 秒之间，源码就一行：

`raft.go:2049-2051`（etcd raft v3.6.0）

```go
func (r *raft) resetRandomizedElectionTimeout() {
	r.randomizedElectionTimeout = r.electionTimeout + globalRand.Intn(r.electionTimeout)
}
```

这样多半会有一台明显比别人先醒，等别人醒来，它已经当选，心跳也已经发出来了。

第四，也是最要紧的一个。旧的领导者可能没有死，只是卡住了一会儿，醒过来还以为自己是领导者。怎么让大家不听它的？

Raft 给每一届领导者编一个号，叫任期，每选一次就加一。所有消息都带着任期，谁看到比自己更大的任期，就知道自己落后了，立刻退回去当跟随者。旧领导者醒过来发的第一条消息，别人一看任期是过去的，直接不理。

一台机器在同一个任期里只投一次票，而当选要过半数，所以一个任期里最多只有一个领导者。

现在来真的杀掉领导者看看。先让一个程序不停地写入，每 20 毫秒写一次，三台轮着试，好量出中间断了多久。然后结束 etcd-2：

```console
[lab]$ date +%T.%3N; cp-lab kill etcd-2
22:47:37.671
[lab]$ cat writes.txt
最长停顿 1717 毫秒：22:47:37.683 到 22:47:39.400，8 秒内写成 287 次
```

有 1.7 秒写不进去，之后就恢复了。这 1.7 秒里发生了什么，看剩下两台的日志。`raftlog.sh` 是我写的小脚本，把几台的日志按时间排在一起，第二列是谁写的日志。我挑出关键的几行：

```console
[lab]$ bash raftlog.sh '2026-12-25 22:47:37'
22:47:39.072 etcd-3  etcd-3 is starting a new election at term 2
22:47:39.072 etcd-3  etcd-3 became pre-candidate at term 2
...
22:47:39.072 etcd-3  etcd-3 has received 2 MsgPreVoteResp votes and 0 vote rejections
22:47:39.072 etcd-1  etcd-1 [logterm: 2, index: 146, vote: etcd-2] cast MsgPreVote for etcd-3 [logterm: 2, index: 146] at term 2
22:47:39.072 etcd-3  etcd-3 became candidate at term 3
...
22:47:39.073 etcd-1  etcd-1 [term: 2] received a MsgVote message with higher term from etcd-3 [term: 3]
22:47:39.073 etcd-1  etcd-1 became follower at term 3
22:47:39.073 etcd-1  etcd-1 [logterm: 2, index: 146, vote: 0] cast MsgVote for etcd-3 [logterm: 2, index: 146] at term 3
...
22:47:39.073 etcd-3  etcd-3 has received 2 MsgVoteResp votes and 0 vote rejections
22:47:39.073 etcd-3  etcd-3 became leader at term 3
22:47:39.073 etcd-3  raft.node: etcd-3 elected leader etcd-3 at term 3
```

etcd-3 先等不及。最后一次写成功是 37.683，它在 39.072 开始选举，中间差不多 1.4 秒，正好落在 1 到 2 秒之间。一旦开始，整个选举只用了一两毫秒，任期从 2 变成 3。日志里的 2 票，一票来自 etcd-1，一票是它投给自己的。

所以切换的时间几乎全花在等待上，选举本身很快。我又连着杀了五次，每次的停顿是这样的：

```console
第 1 次，杀的是 etcd-3：最长停顿 1370 毫秒：22:47:53.945 到 22:47:55.315，8 秒内写成 302 次
第 2 次，杀的是 etcd-2：最长停顿 1051 毫秒：22:48:05.098 到 22:48:06.149，8 秒内写成 311 次
第 3 次，杀的是 etcd-1：最长停顿 1051 毫秒：22:48:16.250 到 22:48:17.302，8 秒内写成 318 次
第 4 次，杀的是 etcd-2：最长停顿 1716 毫秒：22:48:27.371 到 22:48:29.086，8 秒内写成 287 次
第 5 次，杀的是 etcd-3：最长停顿 1371 毫秒：22:48:38.539 到 22:48:39.910，8 秒内写成 298 次
```

一秒到一秒七不等，因为等待是随机的。任期也从 3 一路涨到了 8。

你可能注意到，日志里在正式投票之前，还有一轮叫 pre-vote 的，预投票。它解决一个很实际的烦恼。

设想一台机器网线松了，收不到心跳，就反复参加选举，每次把任期加一。等网线插好，它带着一个很大的任期回来，别人一看比自己大，纷纷让位，好好的领导者就这么被赶下台了，而它自己又未必当得上。

所以先预演一次，问问大家，我现在要是参选，你们会投我吗？凑不够半数，就不真的参选，任期也不加。

## 一条记录，什么时候才算数

领导者有了，来看一次写入怎样走完。

领导者收到「把 color 改成 blue」，先写进自己的账本，编上号，再记下自己此刻的任期，比如任期 3 的第 14 条，然后发给所有跟随者。跟随者抄好，存到磁盘上，回答说抄好了。

领导者数一数，加上自己，已经有过半数的机器抄好了第 14 条，这一条就叫已提交。这时才执行它，真正修改数据，并且告诉客户端，写好了。

<strong>在此之前，账本上的记录只是草稿，可以被改掉；提交以后，就永远不会变了。</strong> 前面脚本里的 `commit` 就是提交到了第几条，`applied` 是执行到了第几条。

不必等所有人。五台里有一台很慢，或者坏了，只要另外四台里有两台跟上，就不耽误。慢的那台以后慢慢补。

那么补的时候，怎么保证它补出来的和别人一样？领导者每次发记录，都要附上前面一条的编号和任期。跟随者先对一下自己手里的那一条，对得上才接着抄；对不上就拒绝，领导者便往前退，直到找到两边一致的地方，再从那里开始重发，跟随者手里多出来的、不一样的，全部覆盖掉。

只对一条，凭什么相信前面的都一样？一个任期里最多只有一个领导者，同一个编号它也只写一次，所以编号和任期都相同的两条记录，内容不会不同。

而这一条当初能抄进来，是因为它前面那一条也对得上；前面那一条抄进来的时候，又对过更前面的。这样一条条推回去，前面的也就全都相同。

现在还差一个漏洞要补。跟随者的账可能是旧的，要是一台账本不全的机器当选了，它会用自己不全的账去覆盖别人的，已经提交的记录不就丢了吗？

所以投票的时候要看一眼对方的账本：

`log.go:440-443`（etcd raft v3.6.0）

```go
func (l *raftLog) isUpToDate(their entryID) bool {
	our := l.lastEntryID()
	return their.term > our.term || their.term == our.term && their.index >= our.index
}
```

比最后一条记录，任期大的更新；任期一样，编号大的更新。对方没有我新，我就不投给它。

已提交的记录在多数派手里，当选又要多数派投票，两个多数派必有重合，那台重合的机器见过这条记录，它不会投给一个没见过的。所以当选的人，手里一定有全部已提交的记录。

前面那个「任意两个多数派必有重合」，在这里派上了用场。

任期为什么排在条数前面，道理也在这里。账本末尾记着任期 3 的，和任期 3 的领导者对齐过，在那位领导者上任以前就提交了的记录，它一条不缺。末尾还停在任期 2 的，条数再多，多出来的也是没能提交的草稿。

## 把网线拔掉

该看最怕的那种情形了，网络断成两半。这次用五台，n1 到 n5，n1 是领导者。`on.sh n1` 后面跟命令，意思是在 n1 那台机器上，只跟它自己的 etcd 说话。先写一个蓝色：

```console
[lab]$ bash st5.sh
n1  leader    term=3  commit=13  applied=13
n2  follower  term=3  commit=13  applied=13
n3  follower  term=3  commit=13  applied=13
n4  follower  term=3  commit=13  applied=13
n5  follower  term=3  commit=13  applied=13
[lab]$ bash on.sh n1 put color blue
OK
```

然后把 n1 和 n2 的网线拔到另一台交换机上，立刻在 n1 上写红色：

```console
[lab]$ date +%T.%3N; ip -n sw link set v1 master br-b; ip -n sw link set v2 master br-b     # 把 n1、n2 的网线拔到另一台交换机上
22:49:25.519
[lab]$ bash on.sh n1 put color red      # 立刻在旧领导者上写
Error: context deadline exceeded
[lab]$ bash st5.sh
n1  没有领导者  term=3  commit=14  applied=14
n2  没有领导者  term=3  commit=14  applied=14
n3  leader    term=4  commit=15  applied=15
n4  follower  term=4  commit=15  applied=15
n5  follower  term=4  commit=15  applied=15
```

n1 是旧领导者，它把红色写进了自己的账本，也发给了 n2，可是只有两台，凑不够三台。它等到超时，没有答应客户端。

另一边三台够了多数，选出了 n3，任期 4。而 n1 过了一会儿自己退了下来，日志里写的是「多数派联系不上了」。它要是继续以领导者自居，只会让连着它的客户端白等。

两边分别还能做什么？

```console
[lab]$ bash on.sh n3 put color green
OK
[lab]$ bash on.sh n4 get color
color
green
[lab]$ bash on.sh n1 get color
Error: context deadline exceeded
[lab]$ bash on.sh n1 get color --consistency=s
color
blue
```

三台那边，写进了绿色，读到的也是绿色，一切正常。两台那边，写不进去，默认的读也读不出来。最后一条加了一个参数才读到，是旧的蓝色，它是怎么回事，下一节再说。

没有出现两份互相矛盾的记忆，只有一边在继续，另一边停了。

趁网络还断着，直接打开两边磁盘上的账本看一看，`etcd-dump-logs` 是 etcd 源码里附带的小工具。几列依次是任期、编号、类型和内容：

```console
[lab]$ etcd-dump-logs /var/lib/r5/n1 2>/dev/null | grep -E '^ *[34]\s'
   3	        13	norm	
   3	        14	norm	header:<ID:8925468903342197767 > put:<key:"color" value:"blue" > 
   3	        15	norm	header:<ID:8925468903342197768 > put:<key:"color" value:"red" > 
[lab]$ etcd-dump-logs /var/lib/r5/n3 2>/dev/null | grep -E '^ *[34]\s'
   3	        13	norm	
   3	        14	norm	header:<ID:8925468903342197767 > put:<key:"color" value:"blue" > 
   4	        15	norm	
   4	        16	norm	header:<ID:1156478071151396102 > put:<key:"color" value:"green" > 
```

第 13、14 条两边相同，从第 15 条开始不一样了。n1 手里的第 15 条是红色，任期 3；n3 手里的第 15 条是任期 4，内容是空的，第 16 条才是绿色。那条空记录先记住，下一节就会用到。

把网线插回去，等几秒再看：

```console
[lab]$ date +%T; ip -n sw link set v1 master br-a; ip -n sw link set v2 master br-a
22:49:34
[lab]$ date +%T; bash st5.sh
22:49:39
n1  follower  term=4  commit=16  applied=16
n2  follower  term=4  commit=16  applied=16
n3  leader    term=4  commit=16  applied=16
n4  follower  term=4  commit=16  applied=16
n5  follower  term=4  commit=16  applied=16
[lab]$ for n in n1 n2 n3 n4 n5; do echo "$n: $(bash on.sh $n get color --print-value-only --consistency=s)"; done
n1: green
n2: green
n3: green
n4: green
n5: green
[lab]$ bash r5log.sh '2026-12-25 22:49:25' | grep -E 'n1  ' | tail -4
22:49:39.206 n1  n1 [logterm: 3, index: 15, vote: 0] rejected MsgVote from n3 [logterm: 3, index: 14] at term 4
22:49:39.206 n1  raft.node: n1 elected leader n3 at term 4
22:49:39.206 n1  found conflict at index 15 [existing term: 3, conflicting term: 4]
22:49:39.206 n1  replace the unstable entries from index 15
[lab]$ etcd-dump-logs /var/lib/r5/n1 2>/dev/null | grep -E '^ *[34]\s'
   3	        13	norm	
   3	        14	norm	header:<ID:8925468903342197767 > put:<key:"color" value:"blue" > 
   4	        15	norm	
   4	        16	norm	header:<ID:1156478071151396102 > put:<key:"color" value:"green" > 
```

五台都变成了绿色，n1 的账本也改成了和 n3 一样，红色消失了。日志里那句 `found conflict at index 15`，说的就是对账时发现第 15 条对不上，从那里开始换掉。

前面还有一句 n1 拒绝给 n3 投票。那是断网时积压的一条拉票消息，这时才送到，n1 的账本上多一条红色，比 n3 当时的长，所以不投。不过 n3 早就凑够了另外三票，这一票改变不了什么。

红色丢了，可以吗？可以，因为它从来没有提交过，也从来没有人告诉客户端写成功了。客户端得到的是超时，意思是不知道成没成，应该自己再查一次。

把这一遍在图里重走一次。左边的按钮每点一次走一步，从拔掉网线走到插回去，盯住 n1、n2 的第 15 条，看它怎样写上，又怎样被换掉：

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/raft)

先猜一下：五台机器断成两台和三台，旧领导者在两台那边。断开以后，有客户端连着旧领导者反复写入。这些写入会怎样？

1. 先存在旧领导者那里，网络恢复以后合并进来
2. 一条都不会成功，网络恢复以后，旧领导者账本里没有提交的部分会被覆盖
3. 会成功，因为旧领导者在断开之前是合法选出来的

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

成功的条件是超过半数抄好，两台永远凑不够三台，它当初怎样选出来的并不重要。Raft 从不合并，没有提交的就是草稿，对账时以新领导者的为准。客户端收到的是超时或者报错，要自己决定是否重试。

</details>

## 抄够了半数，也可能不算数

前面说，过半数的机器抄好了，就算提交。这句话还差一个条件，它是 Raft 里最不容易想明白的一处，我们慢一点，用五台机器走一遍。

第一幕。五台的第 1 条都一样，早就提交了。甲是任期 2 的领导者，收到一条「蓝」，写在自己的第 2 条，刚发给乙，就断电了。此时只有甲和乙有「蓝」。

第二幕。戊在任期 3 当选，丙、丁和它自己投了票，它们都没见过「蓝」，这没有错。戊收到一条「红」，写在自己的第 2 条，还没有发给任何人，也断电了。

第三幕。甲回来了，重新参选。丙和丁虽然给戊投过票，却没有收到「红」，最后一条还停在任期 1，没有甲的任期 2 新，所以都肯投给甲。甲在任期 4 当选，接着把手里的「蓝」发出去，丙也抄好了。现在甲、乙、丙三台都有「蓝」，过半数。

能不能算提交，告诉客户端写好了？

假设算。第四幕，甲又断电，戊回来参选。它最后一条是任期 3 的「红」，乙和丙最后一条是任期 2 的「蓝」。按刚才的规则，任期大的更新，所以乙、丙、丁都会投给它。戊当选，拿自己的「红」去覆盖所有人的第 2 条。

已经告诉客户端写好了的「蓝」，就这么没了。

错在哪里？「蓝」虽然抄够了三台，可它带着的是任期 2 这个旧的号码，挡不住手里有任期 3 记录的戊。

所以 Raft 规定，领导者只能对自己任期里的记录数人头。以前任期留下来的，抄得再多也不直接算提交，要等自己任期里的某一条提交了，前面的才跟着一起算数。在那之前，它没有答应过客户端，「蓝」就算又被覆盖，也不算反悔。

再走一遍第三幕。甲在任期 4 当选，先写一条自己任期的记录，放在第 3 条，连同「蓝」一起发给乙和丙。第 3 条抄够三台，提交了，前面的「蓝」也跟着提交。这时戊再回来参选，乙和丙最后一条的任期是 4，比它的 3 大，谁也不会投给它。它当不上，也就覆盖不了。

两种规矩可以在图里对照着走。先选「数够半数」，一幕一幕点到最后，看「蓝」怎样丢掉；再换成「只数自己任期」重走一遍，看戊的票差在哪里：

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/raft)

落到源码里，就是提交之前多看一眼任期：

`raft.go:778-782`、`log.go:453-462`（etcd raft v3.6.0）

```go
func (r *raft) maybeCommit() bool {
	defer traceCommit(r)

	return r.raftLog.maybeCommit(entryID{term: r.Term, index: r.trk.Committed()})
}
...
func (l *raftLog) maybeCommit(at entryID) bool {
	// NB: term should never be 0 on a commit because the leader campaigned at
	// least at term 1. But if it is 0 for some reason, we don't consider this a
	// term match.
	if at.term != 0 && at.index > l.committed && l.matchTerm(at) {
		l.commitTo(at.index)
		return true
	}
	return false
}
```

`r.trk.Committed()` 是数出来的，多数派都抄到了第几条。`r.Term` 是当前任期。`matchTerm` 核对的是那一条的任期是不是当前任期，不是就什么都不做。

可是新领导者刚上任，要是一直没有人来写东西，前任留下的记录岂不是一直悬着？所以它当选以后做的第一件事，就是自己写一条空记录：

`raft.go:961-962`（etcd raft v3.6.0）

```go
	emptyEnt := pb.Entry{Data: nil}
	if !r.appendEntry(emptyEnt) {
```

刚才 n3 账本里那条任期 4、内容为空的第 15 条，就是它。

## 读，也要问过大多数人

写的规矩清楚了。读呢？领导者手里有最新的数据，直接回答就行了吧？

还是那个老问题：它怎么知道自己仍然是领导者？说不定网络已经断开，另一边早就选出了新的，它还蒙在鼓里，回答的就是旧数据。

etcd 默认的做法叫 ReadIndex。收到读请求，领导者先记下此刻提交到了第几条，然后发一轮心跳，得到多数派的回应，证明自己此刻还是领导者，再等本地执行到那一条，才回答。它不用写账本，只多了一次来回。

为什么问一圈就够了？拿刚才断网的 n1 来说，假设它还没有退下来，就有人来读。它记下第 14 条，发出心跳，只有 n2 回应，凑不够三台，于是不回答。要是不问就答，它给出的是蓝色，而另一边早已写成了绿色。

换成 n3，过半数都认它。一条写入要成功，也得过半数的机器抄下，这两拨机器至少有一台重合，所以不会有别人瞒着它写成了什么，它记下的编号就是最新的。

跟随者也能回答读请求，它去问领导者要那个编号，等自己执行到了再答。

这样读到的，一定不早于你发出请求的那一刻。这叫线性一致读，效果就像只有一台机器一样。

也可以不问，直接拿本地的数据回答，快，但可能是旧的。加上 `--consistency=s` 就是这种。刚才在断开的那两台上，默认的读超时了，加了参数读到了旧的蓝色，原因就在这里。

再看极端一点的。回到前面那三台 etcd，先往里面写一条 `color=blue`，再杀掉两台，只剩一台活着。`EP` 是让命令只跟这一台说话：

```console
[lab]$ cp-lab kill etcd-1 etcd-3        # 只留下领导者 etcd-2
[lab]$ export EP=https://192.0.2.14:2479     # 下面只跟剩下的这一台说话
[lab]$ cp-lab etcdctl put color red
...
Error: context deadline exceeded
[lab]$ cp-lab etcdctl get color
...
Error: context deadline exceeded
[lab]$ cp-lab etcdctl get color --consistency=s
color
blue
```

写不进去，默认的读也不行，只有肯接受旧数据的读可以。数据就在它的磁盘上，它也不肯答应写入，因为它没有办法知道，另外两台是坏了，还是在断开的那一边照常工作。

再启动一台，凑够两台，几秒钟后就恢复了：

```console
[lab]$ cp-lab start etcd-1; sleep 4; bash st.sh
etcd-1  follower  term=9  commit=1829  applied=1829
etcd-2  leader    term=9  commit=1829  applied=1829
[lab]$ cp-lab etcdctl put color red; cp-lab etcdctl get color
OK
color
red
```

放到 Kubernetes 上，这就是控制面失去 etcd 多数派时的样子：写入全部失败，要最新数据的读也失败，kubectl 基本不能用，而节点上的业务照常运行，和第五部分停掉 API Server 时一样。

## 几台合适，怎么增减

最后把几条实用的结论收一收。

| 台数 | 多数派 | 能坏几台 |
| --- | --- | --- |
| 1 | 1 | 0 |
| 2 | 2 | 0 |
| 3 | 2 | 1 |
| 4 | 3 | 1 |
| 5 | 3 | 2 |
| 7 | 4 | 3 |

四台和三台一样，只能坏一台，却多了一台要抄账的，还多了一台可能坏的，所以都用奇数。

也不是越多越好。每次写入都要等多数派存盘，台数越多，等的人越多。三台是最常见的选择，更要紧的集群用五台，再多就很少见了。

替换一台坏机器的时候，次序有讲究。要先把坏的移出名单，再加新的。如果反过来，三台坏了一台，再加一台，名单上就有四台，多数派变成了三台，而好的只有两台，新来的那台只要没有立刻跟上，整个集群就停了。这种错误太容易犯，所以 etcd 默认会拒绝在有成员失联的时候加入新成员。

新来的机器要从头抄账，也需要时间。etcd 允许它先以 learner，学习者的身份加入，只抄账，不投票，也不算在人数里，等它跟上了再转正。

账本也不能无限长下去。所以每隔一万条，etcd 会把当前的数据整个存一份，叫快照，太久以前的账就可以扔掉了。要是有一台落后太多，它缺的那几条别人已经扔掉了，领导者就直接把整份数据发给它，让它从那里接着抄。

## 总结

多放几台机器，要靠一组规则才能像一台那样可靠。过半数才算数，所以断网时最多只有一边能继续。只有领导者能记账，它没了就重新选，任期保证旧的领导者不会再有人听。记录抄够半数才提交，投票时要看谁的账更新，以前任期的记录要靠自己任期的记录来带着提交。

其中少了哪一条，都能找到一个让已经答应过的事情反悔的时序。

有一个细节我一直没有展开：跟随者抄好以后，「存到磁盘上」，才回答说抄好了。为什么一定要等磁盘？第二部分讲过，写文件其实只是写进了页缓存。

而且我们说的账本是一条条的修改，可是 API Server 来读 notes 的时候，要的是它现在的样子，有时候还要它以前的样子。etcd 在磁盘上到底是怎么存的？下一课，我们打开它的数据目录看看。

## 换个地方想一想

有人把三台 etcd 分在两个机房，甲机房两台，乙机房一台，说这样坏掉一个机房也不怕。某天甲机房整个断电了，会怎样？

1. 乙机房的那台自动成为领导者，继续提供读写
2. 乙机房的那台写不进去，也不肯回答默认的读，要等甲机房至少恢复一台
3. 乙机房的那台把自己变成单机模式继续工作

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

三台的多数派是两台，剩下一台永远凑不够。它没有办法分辨甲机房是断电了，还是只是和自己断了网，所以只能停下。两个机房无论怎么分，总有一边占着多数，那一边坏了就停。想扛住一个机房的故障，至少要三个机房。

</details>

## 来源

2026-12-25 实测。etcd v3.6.5，心跳间隔与选举超时为默认值 100 毫秒和 1 秒。三台一组的实验用独立控制面里的 etcd，五台一组的实验另外搭建，每台在各自的网络空间里，靠虚拟交换机相连，断网是把虚拟网线换到另一台交换机上。所有进程都在同一台机器上，耗时只反映选举过程，不代表真实部署的性能。五台机器的提交时序图为推演，不是实测。源码引自 etcd 使用的 raft 库 v3.6.0。

- [In Search of an Understandable Consensus Algorithm](<https://raft.github.io/raft.pdf>)：Raft 原始论文，第 5.4.2 节与图 8 讲旧任期记录为什么不能直接提交
- [etcd raft 库 v3.6.0 raft.go](<https://github.com/etcd-io/raft/blob/v3.6.0/raft.go>)：随机超时、提交、当选后写空记录与 ReadIndex
- [etcd raft 库 v3.6.0 log.go](<https://github.com/etcd-io/raft/blob/v3.6.0/log.go#L440-L462>)：谁的账更新的比较、提交时核对任期
- [etcd v3.6.5 bootstrap.go](<https://github.com/etcd-io/etcd/blob/v3.6.5/server/etcdserver/bootstrap.go#L525-L535>)：打开预投票与多数派检查
- [etcd API guarantees](<https://etcd.io/docs/v3.6/learning/api_guarantees/>)：默认的线性一致读与可选的 serializable 读
- [etcd learner design](<https://etcd.io/docs/v3.6/learning/design-learner/>)：先加成员导致失去多数派的例子与 learner 的由来
- [etcd FAQ](<https://etcd.io/docs/v3.6/faq/>)：为什么用奇数台、先移除再添加

上一篇：[准入：请求被改写和拒绝的地方](api-admission.md) · 下一篇：[etcd 怎样存下每一次修改](etcd-storage.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
