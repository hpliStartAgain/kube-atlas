# 配置与密钥：把环境差异从镜像里拆出来

第七部分 配置、数据与变更

同一份程序从测试走到生产，标题、地址和密码各不相同。配置该怎样交到容器手里，改了之后为什么有的会变、有的不动，放进 Secret 又真的安全吗？

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/config-secret) · 约 29 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

第六部分走完，集群内外的网络全都通了，进出流量也能靠策略管住。

回看前面几课写过的清单，像标题这样的配置全都硬写在 Deployment 的 YAML 里，甚至有些团队干脆把配置文件打进镜像。

一到多环境发布，麻烦马上出现。测试环境和生产环境的标题、数据库地址、账号密码全不一样。

如果把这些差异打进镜像，就得为每个环境各编一个包；测过的是测试包，上线的是生产包，出了问题连代码是不是同一份都说不清。

合理的做法是把镜像做成纯程序，不含环境差异。因环境而异的配置和密码单独放在集群里，等容器启动时再交进去。

这一课我们围绕同一份 notes 镜像（v2）做九个实验。notes 启动时会先看环境变量 `NOTES_TITLE`，没有的话，每次收到请求都重新读取 `/etc/notes/NOTES_TITLE` 这个文件。

实验集群运行 Kubernetes v1.34.10，节点是 node-1 到 node-3，先看一眼 node-1 上 kubelet 的同步周期配置：

```console
2026-12-26 02:20:21 +0800
Server Version: v1.34.10
[node-1]$ grep -iE "configMapAndSecret|syncFrequency" /var/lib/kubelet/config.yaml
syncFrequency: 0s
```

`syncFrequency: 0s` 表示没有手工改过，沿用 kubelet 默认的 1 分钟同步周期。这个数字后面很快会派上用场。

## 同一个镜像，三种拿配置的办法

在 Kubernetes 里，存放普通配置的对象叫 ConfigMap。它其实就是一份键值对表，存在 API Server 里，和具体的容器镜像没有绑定关系。

把 ConfigMap 里的内容交到程序手里，最常见的有两条路：一条是映射成容器的环境变量，另一条是作为文件挂进容器的某个目录。

在挂文件时，还有一种写法叫 `subPath`，只把某一个键挂成单个文件，不覆盖目标目录里原有的其他文件。

下面我们建一份名为 notes 的 ConfigMap，内容只有一条 `NOTES_TITLE: "第一版标题"`。

再在 node-2 上同时建三个 Pod：by-env 用环境变量，by-file 挂整个 `/etc/notes` 目录，by-subpath 只挂 `/etc/notes/NOTES_TITLE` 这一个文件。

```yaml
# 同一份配置
apiVersion: v1
kind: ConfigMap
metadata: {name: notes, namespace: demo}
data:
  NOTES_TITLE: "第一版标题"
```

接着看三个 Pod 的清单，它们用完全相同的镜像，差别只在拿配置的方式：

```yaml
# 同一个镜像，三种拿配置的办法
apiVersion: v1
kind: Pod
metadata: {name: by-env, namespace: demo}
spec:
  nodeName: node-2
  containers:
  - name: by-env
    image: docker.io/library/notes:v2
    env: [{name: NOTES_TITLE, valueFrom: {configMapKeyRef: {name: notes, key: NOTES_TITLE}}}]   # 变成环境变量
---
apiVersion: v1
kind: Pod
metadata: {name: by-file, namespace: demo}
spec:
  nodeName: node-2
  containers:
  - name: by-file
    image: docker.io/library/notes:v2
    volumeMounts: [{name: conf, mountPath: /etc/notes}]                                          # 变成目录里的文件
  volumes: [{name: conf, configMap: {name: notes}}]
---
apiVersion: v1
kind: Pod
metadata: {name: by-subpath, namespace: demo}
spec:
  nodeName: node-2
  containers:
  - name: by-subpath
    image: docker.io/library/notes:v2
    volumeMounts: [{name: conf, mountPath: /etc/notes/NOTES_TITLE, subPath: NOTES_TITLE}]        # 只挂这一个文件
  volumes: [{name: conf, configMap: {name: notes}}]
```

为了持续观察三个 Pod 返回的标题，我们用小脚本 `titles.sh` 每 0.5 秒访问一次三个 Pod 的 8080 端口，只在内容变化时打印时间戳。提交清单并运行一次检查：

```console
[node-1]$ kubectl apply -f config.yaml -f pods.yaml; kubectl wait --for=condition=Ready pod --all --timeout=60s > /dev/null; ./titles.sh 1
configmap/notes created
pod/by-env created
pod/by-file created
pod/by-subpath created
02:20:25  by-env：# 第一版标题   by-file：# 第一版标题   by-subpath：# 第一版标题   
```

三个 Pod 都返回了 `# 第一版标题`。不改代码、不重打镜像，三种办法都能把集群里的配置送到程序手上。

## 目录里真正的样子：两层符号链接

表面上看，挂目录和挂单文件差不多。但到 node-2 上翻开 kubelet 真正准备好的目录，再对照两个容器的挂载记录，就会发现它们底下完全不是一回事。

下面在 node-2 上列出 by-file 对应的 ConfigMap 卷目录，再查 by-file（进程号 113990）和 by-subpath（进程号 114025）各自 `/proc/<pid>/mountinfo` 里关于 `/etc/notes` 的那一行：

```console
[node-2]$ ls -la --time-style=+%T /var/lib/kubelet/pods/b55edd2e-3a5e-4005-bc77-d131872cddf7/volumes/kubernetes.io~configmap/conf
total 0
drwxrwxrwx 3 root root 79 02:20:23 .
drwxr-xr-x 3 root root 18 02:20:23 ..
drwxr-xr-x 2 root root 25 02:20:23 ..2026_12_25_18_20_23.2069599688
lrwxrwxrwx 1 root root 32 02:20:23 ..data -> ..2026_12_25_18_20_23.2069599688
lrwxrwxrwx 1 root root 18 02:20:23 NOTES_TITLE -> ..data/NOTES_TITLE
[node-2]$ grep /etc/notes /proc/113990/mountinfo; grep /etc/notes /proc/114025/mountinfo
1246 1235 252:4 /var/lib/kubelet/pods/b55edd2e-3a5e-4005-bc77-d131872cddf7/volumes/kubernetes.io~configmap/conf /etc/notes ro,relatime - xfs /dev/vda4 rw,attr2,inode64,logbufs=8,logbsize=32k,noquota
1200 1186 252:4 /var/lib/kubelet/pods/89c8b57e-8f0b-41af-8de6-2f04a8253291/volumes/kubernetes.io~configmap/conf/..2026_12_25_18_20_23.1051885476/NOTES_TITLE /etc/notes/NOTES_TITLE ro,relatime - xfs /dev/vda4 rw,attr2,inode64,logbufs=8,logbsize=32k,noquota
```

先看目录结构。`NOTES_TITLE` 并不是一个普通文件，它是一个符号链接，指向 `..data/NOTES_TITLE`。

`..data` 也是符号链接，指向一个名字里带着时间戳的隐藏目录 `..2026_12_25_18_20_23.2069599688`（目录名采用 UTC 时间，加 8 小时才是北京时间）。真正存着文字的文件，藏在那个时间戳目录里面。

再看最后两行挂载记录，差别就藏在这里。第一行是 by-file：它把整个 conf 目录挂进了容器的 `/etc/notes`，所以容器每次打开 `/etc/notes/NOTES_TITLE`，都会现场顺着两层符号链接找到最新的目标。

第二行是 by-subpath：它挂载的来源直接写成了 `conf/..2026_12_25_18_20_23.1051885476/NOTES_TITLE`。在容器启动、建立 bind mount 的那一刻，符号链接就已经被解析到底，直接锁死在了旧的时间戳目录里的那个文件上。

为什么要绕两层链接，而不是直接往文件里覆写内容？答案在下一节改配置时马上揭晓。

## 改了配置，谁会跟着变

如果现在把 ConfigMap 里的 `NOTES_TITLE` 改成「第二版标题」，正在运行的这三个 Pod，哪几个会跟着变，又要等多久？

先猜一下：把 ConfigMap 里的 `NOTES_TITLE` 改成「第二版标题」并等待两分钟，不重启任何容器，三个 Pod 里哪几个会返回「第二版标题」？

1. 三个都会自动变成「第二版标题」
2. 只有 `by-file` 会变，`by-env` 和 `by-subpath` 都保持「第一版标题」
3. `by-file` 和 `by-subpath` 都会变，只有 `by-env` 不变

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

环境变量在进程启动时就写进了进程内存，无法从外部改写；`by-subpath` 在挂载那一刻已经直接绑定到旧时间戳目录里的文件；只有挂载整个目录的 `by-file` 会随 `..data` 符号链接切换看到新内容。

</details>

我们在后台同时记录 `titles.sh` 的输出（存进 `t.txt`）以及 node-2 上 `..data` 链接的指向（存进 `l.txt`），然后在 02:20:33 执行 `kubectl patch` 改写 ConfigMap：

```console
[node-1]$ sleep 2; date +%T; kubectl patch cm notes -p '{"data":{"NOTES_TITLE":"第二版标题"}}'
02:20:33
configmap/notes patched
[node-1]$ cat t.txt
02:20:30  by-env：# 第一版标题   by-file：# 第一版标题   by-subpath：# 第一版标题   
02:21:40  by-env：# 第一版标题   by-file：# 第二版标题   by-subpath：# 第一版标题   
[node-2]$ cat l.txt
02:20:31  ..data 指向 ..2026_12_25_18_20_23.2069599688
02:21:40  ..data 指向 ..2026_12_25_18_21_40.1344244091
[node-2]$ ls -la --time-style=+%T /var/lib/kubelet/pods/b55edd2e-3a5e-4005-bc77-d131872cddf7/volumes/kubernetes.io~configmap/conf
total 0
drwxrwxrwx 3 root root 79 02:21:40 .
drwxr-xr-x 3 root root 18 02:20:23 ..
drwxr-xr-x 2 root root 25 02:21:40 ..2026_12_25_18_21_40.1344244091
lrwxrwxrwx 1 root root 32 02:21:40 ..data -> ..2026_12_25_18_21_40.1344244091
lrwxrwxrwx 1 root root 18 02:20:23 NOTES_TITLE -> ..data/NOTES_TITLE
```

结果和刚才看到的挂载结构对得上。

02:20:33 提交修改，到 02:21:40 过了 67 秒，by-file 返回的标题变成了「第二版标题」。同一秒，node-2 上的 `..data` 链接也从旧目录换成了新目录 `..2026_12_25_18_21_40.1344244091`。

为什么要等一分钟左右？因为 kubelet 不是每改一次就立刻全量推送，而是按自身的同步周期（默认 1 分钟）加上缓存延迟来定期检查并刷新挂载卷。具体等多久不固定，通常在一分钟左右。

另外别忘了一个前提：文件更新后，by-file 立刻返回新标题，是因为 notes 程序每次收到请求都会重新打开文件读一遍。

很多程序只在启动时读一次配置文件，这类程序哪怕挂载了整个目录，也需要自己监听文件变化或收到重新加载信号，Kubernetes 不会替它重载内存里的配置。

再看 kubelet 切换目录的做法。源码 `pkg/volume/util/atomic_writer.go` 的注释按步骤写明了原子切换的核心过程：

`pkg/volume/util/atomic_writer.go:95-115`（Kubernetes v1.34.10）

```go
//  1. The payload is validated; if the payload is invalid, the function returns
//
//  2. The current timestamped directory is detected by reading the data directory
//     symlink
//
//  3. The old version of the volume is walked to determine whether any
//     portion of the payload was deleted and is still present on disk.
//
//  4. The data in the current timestamped directory is compared to the projected
//     data to determine if an update to data directory is required.
//
//  5. A new timestamped dir is created if an update is required.
//
//  6. The payload is written to the new timestamped directory.
//
//  7. Permissions are set (if setPerms is not nil) on the new timestamped directory and files.
//
//  8. A symlink to the new timestamped directory ..data_tmp is created that will
//     become the new data directory.
//
//  9. The new data directory symlink is renamed to the data directory; rename is atomic.
```

关键在第 5、6、8、9 步：kubelet 先新建一个带时间戳的目录，把这一版所有配置键全部写完、设好权限，再造一个临时链接 `..data_tmp` 指过去，最后用一次 `rename` 把它覆盖成 `..data`。

在 Linux 文件系统里，rename 是原子的。如果一份 ConfigMap 里同时改了五个文件，程序在任意时刻去读，看到的要么全是旧版，要么全是新版，不会出现半新半旧的状态。

再看另外两个 Pod。by-env 的环境变量在进程启动那一刻就已经写进了进程地址空间，外部无法修改正在运行的进程的环境变量。

by-subpath 绑定的是旧时间戳目录里的具体文件，哪怕 `..data` 换了指向，甚至旧目录被清理掉，它手里的挂点依旧停在老版本上。

那没跟着变的 by-env 和 by-subpath，怎样才能拿到第二版？我们在 node-2 上杀掉这两个容器里的主进程，让 kubelet 原地重启容器：

```console
[node-1]$ kubectl get pod; ./titles.sh 1
NAME         READY   STATUS    RESTARTS     AGE
by-env       1/1     Running   1 (5s ago)   2m26s
by-file      1/1     Running   0            2m26s
by-subpath   1/1     Running   1 (5s ago)   2m26s
02:22:49  by-env：# 第二版标题   by-file：# 第二版标题   by-subpath：# 第二版标题   
```

Pod 还是原来的 Pod，只是容器重启了 1 次，两个老标题都变成了「第二版标题」。

这个现象藏着一个很常见的线上隐患：<strong>直接修改正在使用的 ConfigMap，用环境变量或 subPath 的容器当下不会报错，却会在几天后某次意外重启时突然加载坏配置。</strong> 所以生产里改配置，不能靠顺手改一份同名对象，而要走受控的发布流程。

下面这张互动图画出了三种注入方式在修改 ConfigMap 和重启容器时的变化，先点击「下一步」观察 `..data` 链接怎样一次性切向新目录，再对比 by-env 和 by-subpath 为什么留在旧版。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/config-secret)

## Secret：只是换了一种写法，保护来自三处

标题这种普通配置放 ConfigMap 就行，那数据库密码、TLS 私钥这类敏感信息呢？Kubernetes 专门提供了另一种对象叫 Secret。

很多人把密码塞进 Secret 就放心了，以为集群已经替它加了密。我们建一个名为 db 的 Secret（里面放一句实验用的假密码 `not-a-real-password`）和一个挂载它的 Pod by-secret 来验证。

先通过 kubectl 读它，再绕过 API Server，直接用 `etcd.sh` 从 etcd 里读出原始字节。接着用 `encrypt.sh` 给 kube-apiserver 打开落盘加密（使用 secretbox 算法，密钥随机生成存在 node-1 上，实验结束即关闭清理），再看 etcd 里的内容：

```console
[node-1]$ cat secret.yaml; kubectl apply -f secret.yaml; kubectl get secret db -o jsonpath="{.data.password}{\"\n\"}"; kubectl get secret db -o jsonpath="{.data.password}" | base64 -d; echo
apiVersion: v1
kind: Secret
metadata: {name: db, namespace: demo}
stringData: {password: "not-a-real-password"}      # 实验用的假密码
---
apiVersion: v1
kind: Pod
metadata: {name: by-secret, namespace: demo}
spec:
  nodeName: node-2
  containers: [{name: by-secret, image: "docker.io/library/notes:v2", volumeMounts: [{name: db, mountPath: /etc/db}, {name: conf, mountPath: /etc/notes}]}]
  volumes: [{name: db, secret: {secretName: db}}, {name: conf, configMap: {name: notes}}]
secret/db created
pod/by-secret created
bm90LWEtcmVhbC1wYXNzd29yZA==
not-a-real-password
[node-1]$ ./etcd.sh /registry/secrets/demo/db | tail -c 80 | hexdump -C
00000000  63 6f 6e 66 69 67 75 72  61 74 69 6f 6e 22 3a 7b  |configuration":{|
00000010  7d 7d 7d 2c 22 66 3a 74  79 70 65 22 3a 7b 7d 7d  |}}},"f:type":{}}|
00000020  42 00 12 1f 0a 08 70 61  73 73 77 6f 72 64 12 13  |B.....password..|
00000030  6e 6f 74 2d 61 2d 72 65  61 6c 2d 70 61 73 73 77  |not-a-real-passw|
00000040  6f 72 64 1a 06 4f 70 61  71 75 65 1a 00 22 00 0a  |ord..Opaque.."..|
00000050
```

先看前两段输出。清单里写成 stringData 是为了方便直接写明文，提交给 API Server 后，它会自动转成 base64 存进 data 字段，所以查 `.data.password` 时拿到的是 `bm90LWEtcmVhbC1wYXNzd29yZA==`。

这串文字只是 base64 编码，没有任何密钥参与，`base64 -d` 一步就能还原。base64 只是为了让 JSON 和 YAML 里能安全装下任意字节，不是加密。

再看 hexdump 出来的 etcd 原始内容：`not-a-real-password` 明明白白躺在里面。在默认安装的集群里，谁拿到 etcd 的数据盘或者备份快照，就能直接翻出全部 Secret。

现在给 kube-apiserver 加上 EncryptionConfiguration 配置：把 secretbox 排在第一位用来加密写入，把 identity 排在第二位用来兼容读取旧的明文数据。重启 API Server 后再查一次 etcd：

```console
[node-1]$ sed -n '/^cat/,/^X/p' encrypt.sh; ./encrypt.sh on
cat > $D/enc.yaml <<X
apiVersion: apiserver.config.k8s.io/v1
kind: EncryptionConfiguration
resources:
- resources: [secrets]
  providers:
  - secretbox: {keys: [{name: key1, secret: $(head -c 32 /dev/urandom | base64)}]}   # 写的时候用第一个
  - identity: {}                                                                      # 读的时候也认没加密的旧数据
X
ok
[node-1]$ ./etcd.sh /registry/secrets/demo/db | grep -ac not-a-real-password
2
[node-1]$ kubectl get secret db -o json | kubectl replace -f -; ./etcd.sh /registry/secrets/demo/db | head -c 80 | hexdump -C; ./etcd.sh /registry/secrets/demo/db | grep -ac not-a-real-password; kubectl get secret db -o jsonpath="{.data.password}" | base64 -d; echo
secret/db replaced
00000000  6b 38 73 3a 65 6e 63 3a  73 65 63 72 65 74 62 6f  |k8s:enc:secretbo|
00000010  78 3a 76 31 3a 6b 65 79  31 3a c5 b4 c1 de 85 23  |x:v1:key1:.....#|
00000020  f0 56 70 5b 04 da 0a 38  8c 3e ac 94 f5 db 76 a4  |.Vp[...8.>....v.|
00000030  d4 a9 a4 67 77 ac aa 4c  68 a0 4b a1 b0 b9 1a a4  |...gw..Lh.K.....|
00000040  3e 47 61 d6 4b a2 a4 ef  0a ec 86 39 2f cf dd d4  |>Ga.K......9/...|
00000050
0
not-a-real-password
```

注意中间那一行 2：打开加密之后，已经存在 etcd 里的旧 Secret 依然搜得到两处明文，因为静态加密只在写入时触发。

必须用 `kubectl replace` 把已有 Secret 原样重写一遍，etcd 里才会变成 `k8s:enc:secretbox:v1:key1:` 开头的密文，明文计数归零，而通过 kubectl 读出来的内容不受影响。

还要看清安全边界：本地配置文件里的密钥就放在控制面机器上，这一步防的是 etcd 磁盘与备份泄露，防不住已经登上 node-1 的人。生产集群通常接入外部密钥管理服务（KMS），让密钥不留在节点磁盘上。

同时注意，打开加密需要重启 kube-apiserver，实验脚本只为演示并在结束时还原，不要直接照抄到自己的生产或测试集群。

除了 etcd 静态加密，Secret 另外两处真正的保护在节点内存和访问权限上。

先看节点这一端。刚才建好的 by-secret 同时挂了 Secret db 和 ConfigMap notes，我们在 node-2 上对比它们各自所在的文件系统类型：

```console
[node-2]$ findmnt -o TARGET,FSTYPE,SIZE -R / | grep 258006e0-4efb-4937-b525-617cfdf08c8c; df --output=fstype,target /var/lib/kubelet/pods/258006e0-4efb-4937-b525-617cfdf08c8c/volumes/kubernetes.io~configmap/conf
├─/var/lib/kubelet/pods/258006e0-4efb-4937-b525-617cfdf08c8c/volumes/kubernetes.io~secret/db                                     tmpfs         2.3G
└─/var/lib/kubelet/pods/258006e0-4efb-4937-b525-617cfdf08c8c/volumes/kubernetes.io~projected/kube-api-access-9bqws               tmpfs         2.3G
Type Mounted on
xfs  /
```

Secret 挂在 tmpfs（内存文件系统）里，内容只待在内存，不落普通磁盘（如果节点开了 swap，内存仍可能被换出到磁盘）；而 ConfigMap 的目录直接躺在底层的 xfs 磁盘上。

输出里下面那行 `kube-api-access-9bqws` 是每个 Pod 自动挂载的 API 访问凭证，同样放在内存盘里，第八部分认证一课细讲。

另外密码也不建议写成环境变量，因为环境变量会被子进程继承，排查问题打印环境或崩溃转储时很容易顺带泄出去。

再看权限控制。同一个命名空间里，默认身份的 Pod 能不能直接调 API Server 读别人建好的 Secret？

```console
[node-1]$ kubectl auth can-i get secrets --as=system:serviceaccount:demo:default; kubectl get secret db --as=system:serviceaccount:demo:default
no
Error from server (Forbidden): secrets "db" is forbidden: User "system:serviceaccount:demo:default" cannot get resource "secrets" in API group "" in the namespace "demo"
```

ServiceAccount 是集群给 Pod 分配的默认身份账号，第八部分认证一课会细讲。默认 ServiceAccount 没有 `get secrets` 权限，直接收到 Forbidden。

但这里藏着另一条绕行路线：只要一个账号拥有在这个命名空间里创建 Pod 的权限，就能自己起一个 Pod 把命名空间里任意 Secret 挂进去读出来，并不需要直接读 Secret 的权限。完整的权限模型留到第八部分鉴权一课细拆。

## 改了配置怎么触发发布，以及名字写错会怎样

回到前面留下的问题：既然直接改 ConfigMap 不会触发容器重建，那在 Deployment 里，怎样让改配置也像发新代码一样走受控的滚动发布？

我们先建一个 2 副本的 Deployment notes，用 `envFrom`（把整份 ConfigMap 里的所有键一次性导成环境变量）读取刚才那份 ConfigMap（此时里面是「第二版标题」）。接着直接 patch ConfigMap 改成「第三版标题」，看 ReplicaSet 和页面动不动。

```yaml
apiVersion: apps/v1
kind: Deployment
metadata: {name: notes, namespace: demo}
spec:
  replicas: 2
  selector: {matchLabels: {app: notes}}
  template:
    metadata: {labels: {app: notes}}
    spec: {containers: [{name: notes, image: "docker.io/library/notes:v2", envFrom: [{configMapRef: {name: notes}}]}]}
```

然后准备一份新名字的 ConfigMap `notes-v4`，加上 `immutable: true` 把内容锁死，再把 Deployment 里引用的名字从 `notes` 改成 `notes-v4`：

```yaml
# 名字里带上版本，内容从此不能改
apiVersion: v1
kind: ConfigMap
metadata: {name: notes-v4, namespace: demo}
immutable: true
data: {NOTES_TITLE: "第四版标题"}
```

按顺序执行这两步，最后再试着去偷偷改一下已经锁死的 `notes-v4`：

```console
[node-1]$ kubectl apply -f deploy.yaml; kubectl rollout status deploy notes | tail -1; kubectl get rs
deployment.apps/notes created
deployment "notes" successfully rolled out
NAME               DESIRED   CURRENT   READY   AGE
notes-69d6bd554b   2         2         2       2s
[node-1]$ kubectl patch cm notes -p '{"data":{"NOTES_TITLE":"第三版标题"}}'; sleep 5; kubectl get rs; curl -s http://$(kubectl get pod -l app=notes -o jsonpath='{.items[0].status.podIP}'):8080/
configmap/notes patched
NAME               DESIRED   CURRENT   READY   AGE
notes-69d6bd554b   2         2         2       7s
# 第二版标题
[node-1]$ kubectl apply -f fixed.yaml; kubectl patch deploy notes --type=json -p "[{\"op\":\"replace\",\"path\":\"/spec/template/spec/containers/0/envFrom/0/configMapRef/name\",\"value\":\"notes-v4\"}]"; kubectl rollout status deploy notes | tail -1; kubectl get rs; curl -s http://$(kubectl get pod -l app=notes --sort-by=.metadata.creationTimestamp -o jsonpath="{.items[-1].status.podIP}"):8080/
configmap/notes-v4 created
deployment.apps/notes patched
deployment "notes" successfully rolled out
NAME               DESIRED   CURRENT   READY   AGE
notes-69d6bd554b   0         0         0       11s
notes-84d497dd5f   2         2         2       3s
# 第四版标题
[node-1]$ kubectl patch cm notes-v4 -p '{"data":{"NOTES_TITLE":"偷偷改一下"}}'
The ConfigMap "notes-v4" is invalid: data: Forbidden: field is immutable when `immutable` is set
```

对比非常清楚。直接改 notes 里的文字时，Deployment 的 Pod 模板一个字没变（模板里只写了 `name: notes`），所以不会建新 ReplicaSet，线上页面依然是第二版。

把新配置建成新名字 notes-v4 并改 Deployment 里的引用后，Pod 模板变了，控制器马上新建了 ReplicaSet `notes-84d497dd5f` 完成滚动发布，页面变成第四版。

真要回滚时，老版本对应的旧 ConfigMap 完好无损。实际工程里不用手工编版本号，常用的打包工具 Kustomize 会按内容摘要自动在名字后面拼后缀，Helm 则常把内容的校验值写进 Pod 模板注解里来触发发布。

再看 `immutable: true` 的两重好处：第一，提交后任何人都不能偷偷改动线上配置（直接报 Forbidden）。

第二，kubelet 知道这份对象再也不会变，就不必持续向 API Server 监听它的变化，在大集群里能省掉大量 watch 开销。

最后看一个值班常碰到的故障（对应演练 rollout-stuck）：如果发布时把新配置名字手滑写成了不存在的 notes-v5，线上会怎样？

```console
[node-1]$ kubectl patch deploy notes --type=json -p "[{\"op\":\"replace\",\"path\":\"/spec/template/spec/containers/0/envFrom/0/configMapRef/name\",\"value\":\"notes-v5\"}]"; sleep 5; kubectl get pods -l app=notes; kubectl get events --field-selector reason=Failed -o custom-columns=内容:.message | tail -1
deployment.apps/notes patched
NAME                     READY   STATUS                       RESTARTS   AGE
notes-55f57dcfc4-qqmcc   0/1     CreateContainerConfigError   0          5s
notes-84d497dd5f-94gng   1/1     Running                      0          9s
notes-84d497dd5f-rpm7v   1/1     Running                      0          7s
Error: configmap "notes-v5" not found
```

新起出来的 Pod 停在 `CreateContainerConfigError`，因为要先把 ConfigMap 翻译成环境变量才能创建容器，缺了这份配置连容器都建不起来；事件里直接点明了 `configmap "notes-v5" not found`。

同时，滚动发布就此停住，原来那两个 `notes-84d497dd5f` 老 Pod 依然保持 Running 继续对外服务。如果缺的不是环境变量而是挂载目录，Pod 会停在另一个状态 `ContainerCreating`，下一课马上就会见到。

## 总结

把环境差异从镜像里拆成集群里的 ConfigMap 和 Secret，同一份镜像才能从测试原封不动地发布到生产。

交付给程序时，环境变量和 subPath 单文件挂载不会随配置修改自动更新，必须重建或重启容器；挂整个目录则会由 kubelet 在约一分钟后通过 `..data` 符号链接原子切换，但前提是程序自己重新读取文件。

<strong>Secret 默认并不是加密存储的，它在 API 里只是 base64 编码、在 etcd 里是明文</strong>；真正保护密钥要同时落实三件事：为 etcd 启用静态加密并重写旧数据、利用节点上的 tmpfs 避免落盘、收紧读取 Secret 和创建 Pod 的权限。

想让配置变更可控、可回滚，不要原地修改同名 ConfigMap，而是给新版本起新名字（配合 `immutable: true`）再改 Deployment 引用，触发一次正常的滚动发布。

现在，程序启动需要的配置和密钥已经有了安身之处。但程序跑起来之后，用户在 notes 里写进去的新笔记，只要容器重启或者 Pod 重建就会消失。怎么让应用自己写出来的数据活得比容器久？下一课我们来看卷。

## 换个地方想一想

团队把 ConfigMap 里的数据库连接串改了，但挂载了该 ConfigMap 的 Pod 过了十分钟依然连着旧地址。检查 Pod YAML，下面哪一种写法<strong>不会</strong>随 ConfigMap 更新自动拿到新内容？

1. 整个 ConfigMap 挂载到 `/etc/app`，程序每 5 秒重新读取 `/etc/app/db.conf`
2. 使用 `volumeMounts` 的 `subPath: db.conf` 把单个文件挂到 `/etc/app/db.conf`
3. 整个 ConfigMap 挂载到 `/etc/app`，并用 `items` 只挑选 `db.conf` 放进目录，程序每 5 秒重新读取

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

`subPath` 在容器启动挂载时就已把符号链接解析到底，绑定在旧时间戳目录里的那一个文件上；后续 kubelet 切换 `..data` 链接时它不会跟着变，必须重启容器才能读到新版本。使用 `items` 筛选键时仍挂载整个卷目录，会随 `..data` 原子切换一起更新。

</details>

## 来源

2026-12-26 实测，同一次会话（02:20:21 至 02:26:03）；Kubernetes v1.34.10，三个对照 Pod 固定在 node-2，全部地址与主机名为实验集群真实文档网段值。

- [ConfigMaps (v1.34)](<https://v1-34.docs.kubernetes.io/docs/concepts/configuration/configmap/#mounted-configmaps-are-updated-automatically>)：ConfigMap 自动更新机制、同步延迟与 subPath 例外说明
- [Secrets (v1.34)](<https://v1-34.docs.kubernetes.io/docs/concepts/configuration/secret/>)：Secret 的 base64 编码、tmpfs 挂载与使用边界
- [Encrypting Confidential Data at Rest (v1.34)](<https://v1-34.docs.kubernetes.io/docs/tasks/administer-cluster/encrypt-data/>)：etcd 静态加密配置、secretbox 与存量重写方法
- [Good practices for Kubernetes Secrets (v1.34)](<https://v1-34.docs.kubernetes.io/docs/concepts/security/secrets-good-practices/>)：Secret 权限控制与安全实践
- [atomic\_writer.go (v1.34.10)](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/volume/util/atomic_writer.go#L95-L115>)：kubelet 通过时间戳目录与 ..data 符号链接 rename 原子更新挂载卷的源码注释

## 相关的值班

- [发布等了 18 分钟，线上还是旧版本](rollout-stuck.md)

上一篇：[网络策略：默认全通，怎样收紧](network-policy.md) · 下一篇：[卷：让数据活得比容器久](volume-mount.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
