# 镜像：把整个根目录变成别人能用的一份文件

<a id="镜像层如何变成可挂载的快照"></a>
<a id="步骤-1选择平台"></a>
<a id="步骤-2读清描述符"></a>
<a id="步骤-3检查下载状态"></a>
<a id="步骤-4检查文件系统阶段"></a>
<a id="步骤-5追到容器写入"></a>
<a id="摘要沿哪种字节计算"></a>
<a id="下载解包与运行的边界"></a>

第三部分 从手工到标准

上一课的容器只有你会用。这一课把根目录、启动命令一起打成一份镜像，再把它一层一层拆开，看它凭什么能一个字节都不差地搬到别的机器，又凭什么改一行代码只传两兆多。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/image-snapshot) · 约 28 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课，我们用一个叫 `box` 的小程序，把 notes 装进了一个像样的容器。可你想把它交给同事时，得让他先下载一份 Alpine，解开，把 notes 放进去，再记住一条很长的启动命令。

最直接的办法，是把整个 `image` 目录打成一个包发给他。我们先试试这个笨办法，看它差在哪里。

```console
$ tar -cf image.tar image; ls -lh --color=never image.tar; sha256sum image.tar
-rw-r--r-- 1 root root 14M Dec 25 23:01 image.tar
cb48dab278fddd072664920637d519321abe87c46d40266ef07cc6c7f5cf177b  image.tar
```

`tar` 把目录里的所有文件依次写进一个文件，14 MB。后面的 `sha256sum` 读完整个文件，算出 64 个字符。内容只要变一个字节，这串字符就会完全不同，所以它可以当作文件的指纹，以后我们叫它摘要。

包有了，同事收到以后也能用摘要核对。但很快会遇到三个麻烦。

第一，notes 改了一行代码，你就得把 14 MB 重发一遍，其中 8 MB 多的 Alpine 一个字也没变。第二，包里只有文件，没有写启动命令、环境变量、工作目录，这些还得靠口头交代。第三，他手里已经有五个服务的包，每个包里都躺着一份同样的 Alpine。

所以我们真正想要的，是一种更聪明的包：分得开，没变的部分不用重传；带说明，拿到就知道怎么启动；认得出，同样的内容只存一份。这样的包，就是镜像。

## 把操作步骤写成一份文件

先解决「怎样造」的问题。上一课准备根目录时，我手工敲了几条命令。手工敲的东西，别人没法重复，过两个月我自己也记不清。

于是大家把这些步骤写进一个文本文件，交给工具去执行。这个文件叫 Dockerfile，下面是 notes 的：

```text
FROM golang:1.25-alpine AS build
WORKDIR /src
COPY go.mod main.go ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /notes .

FROM alpine:3.22
RUN mkdir -p /etc/notes && echo "my notes" > /etc/notes/NOTES_TITLE
COPY --from=build /notes /usr/bin/notes
WORKDIR /data
ENV NOTES_DIR=/data
EXPOSE 8080
CMD ["notes"]
```

先看后半段，从第二个 `FROM` 开始，它描述的就是上一课手工做的事。

`FROM` 指定从哪个现成的根目录起步。`RUN` 在这个根目录里执行一条命令，这里是写一份笔记的标题。`COPY` 把文件放进去。剩下四行不动文件，只留下说明：工作目录是 `/data`，环境变量 `NOTES_DIR` 告诉 notes 把笔记存在哪，程序会监听 8080，启动时运行 `notes`。

前半段是另一个根目录，里面装着整套 Go 编译器，只用来把 `main.go` 编译成可执行文件。编译完，后半段用 `COPY --from=build` 从它那里拿走那一个文件，编译器就留在原地，不会进入成品。这种写法叫多阶段构建。

（编译命令里的几个参数用来去掉调试信息，并且不依赖外部的动态库，得到的文件小一些，放到哪个根目录里都能跑。）

我这台机器上的构建工具是 podman，你用 docker 的话，把命令里的名字换掉就行：

```console
$ podman build --network none -t notes:v2 .
...
[2/2] STEP 1/7: FROM alpine:3.22
[2/2] STEP 2/7: RUN mkdir -p /etc/notes && echo "my notes" > /etc/notes/NOTES_TITLE
--> 3a2653619290
[2/2] STEP 3/7: COPY --from=build /notes /usr/bin/notes
--> 68525858a5e8
...
[2/2] STEP 7/7: CMD ["notes"]
[2/2] COMMIT notes:v2
--> 800ca4bd4816
...
$ podman images
REPOSITORY                TAG          IMAGE ID      CREATED                 SIZE
localhost/notes           v2           800ca4bd4816  Less than a second ago  14.2 MB
<none>                    <none>       a65ba405f2b6  5 seconds ago           315 MB
docker.io/library/alpine  3.22         812e99317af7  7 weeks ago             8.6 MB
docker.io/library/golang  1.25-alpine  07d6e65bb14b  4 months ago            228 MB
```

`-t` 给成品起名，`--network none` 是不让构建过程联网，因为 notes 没有外部依赖，用不着。末尾那个点表示 `COPY` 从当前目录取文件。

每执行一步，工具就报出一个编号，表示做到这里存了一个档。成品叫 `notes:v2`，14.2 MB。它下面那个没有名字的 315 MB，是带着编译器的中间产物。如果不分两段，发给同事的就会是 315 MB 的那一个。

> 成品里的 Alpine 是 3.22.8，上一课我下载的是 3.22.2。我写的都是 3.22，拿到的却不一样，这件事后面会专门说。

## 每条改动文件的指令，留下一层

工具执行 `RUN` 时，具体在做什么呢？这里没有新机制。

它起了一个临时容器，用的正是 OverlayFS：前面已经做好的部分放在下层，另给一个空的上层，然后在里面运行那条命令。你应该还记得，容器里的一切改动都会落在上层。命令结束后，上层里剩下的，刚好就是这条指令造成的全部变化。

把这个上层打成一个 tar 包，就得到了一个镜像层。下一条指令再把它当作下层，继续往上叠。

我们来验证这个说法。先把镜像推到一个仓库里去，仓库是专门存放镜像的服务，通过 HTTP 收发，所以待会儿用 `curl` 就能把镜像拆开看。实验里的这个仓库叫 `registry.lab:5000`：

```console
$ podman tag notes:v2 registry.lab:5000/notes:v2; podman push -q registry.lab:5000/notes:v2
$ R=registry.lab:5000/v2/notes; A="Accept: application/vnd.oci.image.manifest.v1+json"
$ curl -s -H "$A" $R/manifests/v2 | jq "del(.annotations)"
{
  "schemaVersion": 2,
  "mediaType": "application/vnd.oci.image.manifest.v1+json",
  "config": {
    "mediaType": "application/vnd.oci.image.config.v1+json",
    "digest": "sha256:800ca4bd4816fa2d51cad5da65710fb50aeebddecbc947ffefdbd537361a4360",
    "size": 1671
  },
  "layers": [
    {
      "mediaType": "application/vnd.oci.image.layer.v1.tar+gzip",
      "digest": "sha256:710f3da1112f360bed5d2908205aeee86b9d04ecd471354cf7049a2f0bdb5c72",
      "size": 3794375
    },
    {
      "mediaType": "application/vnd.oci.image.layer.v1.tar+gzip",
      "digest": "sha256:732e02d64c26f9c9cf15365096ad4ece2e9d14f1ff885dbe2f311510afdd4392",
      "size": 190
    },
    {
      "mediaType": "application/vnd.oci.image.layer.v1.tar+gzip",
      "digest": "sha256:786ade77e52664a88d7a207d56862ab0096ed596d7d8b7c172f54b026b7573f2",
      "size": 2499096
    }
  ]
}
```

第一行给镜像补上仓库的地址再推送，第二行只是存两个变量，省得后面重复写。`curl` 的 `-s` 是不显示下载进度，`-H` 那一段告诉仓库我想要哪种格式，`jq` 负责把结果排版好，顺便去掉一段用不到的注释。

拿回来的这份东西叫清单，它不装任何文件，只写着这个镜像由哪几样组成：一份配置，三个层。每一样都用摘要和大小来指明。

十二行的 Dockerfile，后半段有七条指令，怎么只有三个层？因为只有 `FROM`、`RUN` 和 `COPY` 这三条碰了文件。我们取第二、第三层来看，`tar tvz` 会把包里的文件列出来：

```console
$ curl -s registry.lab:5000/v2/notes/blobs/sha256:732e02d64c26... | tar tvz
drwxr-xr-x 0/0               0 2026-12-25 23:01 etc/
drwxr-xr-x 0/0               0 2026-12-25 23:01 etc/notes/
-rw-r--r-- 0/0               9 2026-12-25 23:01 etc/notes/NOTES_TITLE
drwxr-xr-x 0/0               0 2026-12-25 23:01 run/
$ curl -s registry.lab:5000/v2/notes/blobs/sha256:786ade77e526... | tar tvz
drwxr-xr-x 0/0               0 2026-11-05 17:19 usr/
drwxr-xr-x 0/0               0 2026-12-25 23:01 usr/bin/
-rwxr-xr-x 0/0         5607608 2026-12-25 23:01 usr/bin/notes
```

第二层只有一个 9 字节的标题文件，第三层只有 notes 这一个程序。（那个空的 `run/` 是构建时起临时容器顺手建的，可以不管。）层里装的确实是每一步的变化，和 OverlayFS 的上层一模一样。

其余四条指令没有碰文件，它们写进了那份配置。配置也是一个普通的 JSON 文件，按摘要取回来就能读：

```console
$ curl -s registry.lab:5000/v2/notes/blobs/sha256:800ca4bd4816... | jq 'del(.history)'
{
  "created": "2026-12-25T15:01:59.296331301Z",
  "architecture": "amd64",
  "os": "linux",
  "config": {
    ...
    "Env": [
      "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
      "NOTES_DIR=/data"
    ],
    "Cmd": [
      "notes"
    ],
    "WorkingDir": "/data",
    ...
  },
  "rootfs": {
    "type": "layers",
    "diff_ids": [
      "sha256:fdc5834cb53a4bde074c41b5baf85f9d5cece29df379fecafea8c396ba8c29d9",
      "sha256:b76da9b4868ebe239b8001e99ccdd3108897a5f66583ba64e75c8f50cb6866d7",
      "sha256:50e03ea90fe5f1de01a0f16ff0ff428fc5f224d13194ace2d702eaec9546f607"
    ]
  }
}
```

启动命令、环境变量、工作目录都在里面，还注明了它是给 amd64 这种 CPU 用的。同事再也不用问你命令怎么写了。

到这里，镜像已经被我们拆完了。<strong>一个镜像就是几个压缩过的 tar 包，加一份说明怎样启动的配置，再加一份列出它们的清单。</strong> 没有任何神秘的格式，用 `curl`、`tar` 和 `jq` 就能拆开。

不过，层只能往上叠，下面的改不了，OverlayFS 的这个脾气镜像也继承了，而且很容易因此出事。我们做个小实验：

```console
$ cat Dockerfile.key
FROM alpine:3.22
RUN echo token-8848 > /root/key
RUN rm /root/key
```

先写入一个密钥，用完再删掉，看着很谨慎。

先猜一下：用这份 Dockerfile 构建并推到仓库以后，别人能不能从镜像里拿到这个密钥？

1. 不能，最后一层已经把它删了
2. 能，密钥还完整地躺在中间那一层里
3. 只有在本机上能，推送时会把删掉的文件清理掉

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

每条 RUN 各成一层，写入在前一层，删除在后一层。后面的层没法修改前面的层，只能放一个「此文件已删除」的记号，前一层照样要传、要存。

</details>

把它构建出来，起名 `leak`，推到仓库里。我没写标签，工具会自动补上一个 `latest`，标签是什么后面会讲到。接着只看自己加的那两层，`.layers[1:]` 就是跳过排在第 0 位的 Alpine：

```console
$ podman build --network none -q -f Dockerfile.key -t registry.lab:5000/leak . > /dev/null; podman push -q registry.lab:5000/leak
$ K=registry.lab:5000/v2/leak; for d in $(curl -s -H "$A" $K/manifests/latest | jq -r ".layers[1:][].digest"); do echo "== $d"; curl -s $K/blobs/$d | tar tvz; done
== sha256:9c75581d673aa99e4cb3d2b0431882eb6e9fe086250afd7d81ad206bb9e3e990
drwx------ 0/0               0 2026-12-25 23:02 root/
-rw-r--r-- 0/0              11 2026-12-25 23:02 root/key
...
== sha256:27fc75fd3c120746d9ffcf5cf6ea3c8cea2b3704d6233c4d588bccf972a29259
drwx------ 0/0               0 2026-12-25 23:02 root/
---------- 0/0               0 2026-12-25 23:02 root/.wh.key
...
$ curl -s $K/blobs/$(curl -s -H "$A" $K/manifests/latest | jq -r ".layers[1].digest") | tar xzO root/key
token-8848
```

写入的那层里，`root/key` 好好地躺着。最后一条命令让 `tar` 把这个文件的内容直接打到屏幕上，密钥就这么读了出来。

删除的那层里多了一个 `.wh.key`，wh 就是 whiteout。之前在 OverlayFS 里见过的涂白记号是一个特殊的设备文件，这里换成了普通文件名，因为镜像要能搬到各种机器上。解开镜像的时候，工具再把它换回 OverlayFS 认得的样子。

所以，密钥不要写进任何一层，用不到的大文件要在同一条 `RUN` 里删掉。

## 名字就是内容的指纹

现在回答「怎样保证一个字节都不差」。

你可能已经注意到，刚才取配置和取层的时候，网址的末尾是一串摘要，没有文件名。这串摘要就是对方内容的 sha256，可以自己验一下：

```console
$ curl -s registry.lab:5000/v2/notes/blobs/sha256:800ca4bd4816... | sha256sum
800ca4bd4816fa2d51cad5da65710fb50aeebddecbc947ffefdbd537361a4360  -
```

要的是 `800ca4bd4816`，收到的东西算出来也是 `800ca4bd4816`。用内容的指纹来当名字，这种做法叫内容寻址。

它带来两个好处。你按名字去取，取回来算一遍，对不上就说明路上坏了或者被人换过，直接扔掉。另外，两份内容相同，名字必然相同，存的时候自然只会有一份。

清单自己也有摘要，仓库会在回应里告诉你：

```console
$ curl -sI -H "$A" $R/manifests/v2
HTTP/1.1 200 OK
Content-Length: 1346
Content-Type: application/vnd.oci.image.manifest.v1+json
Docker-Content-Digest: sha256:25f98c96bf9885b54c8210da2084b301a2933c4faf63adbb39466c3a655009b8
...
```

这一串 `25f98c96bf98` 很有分量。清单里写着配置和每一层的摘要，任何一层改一个字节，它的摘要就变，清单的内容跟着变，清单自己的摘要也就变了。所以只要记住这一个值，就等于锁定了整个镜像里的每一个字节。

配置里还有一组 `diff_ids`，和清单里那三个层的摘要对不上。它们指的其实是同样三个层，只是一个在压缩之后算，一个在解压之后算。拿第一层验一下，先解压再算，然后换一种压缩级别压回去再算：

```console
$ curl -s registry.lab:5000/v2/notes/blobs/sha256:710f3da1112f... | gunzip | sha256sum
fdc5834cb53a4bde074c41b5baf85f9d5cece29df379fecafea8c396ba8c29d9  -
$ curl -s registry.lab:5000/v2/notes/blobs/sha256:710f3da1112f... | gunzip | gzip -1 | sha256sum
ba3efdff03aca792ccac390e92404be2710f99ef45282ac1e29e6f88334a4f29  -
```

解压后算出来的 `fdc5`，正是 `diff_ids` 里的第一个。换个压缩级别压回去，摘要从 `710f` 变成了 `ba3e`，可里面的文件一个都没变。传输时关心的是压缩包，用前一种；解开以后关心的是文件，用后一种。待会儿搭根目录时用的是后一种。

## 改一行代码，要重传多少

现在把 notes 退出时的那句 `bye` 改成 `bye bye`，重新构建，还叫 `v2`，再推一次。

先猜一下：只改了 main.go 里的一句话。新镜像和旧镜像相比，三个层里有几个会变？

1. 三个都变，因为整个镜像重做了一遍
2. 后两个变，因为它们都是自己加的，只有 Alpine 那层是现成的
3. 只有最后一个变

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

写标题那条指令排在前面，它的下层没变，命令也没变，工具直接沿用上次的结果。COPY 那条发现要放进去的程序不同了，只能重做，它后面的指令也要跟着重做，不过后面几条都不产生层。

</details>

```console
$ sed -i 's/notes: bye/notes: bye bye/' main.go; podman build --network none -t registry.lab:5000/notes:v2 .
...
[2/2] STEP 2/7: RUN mkdir -p /etc/notes && echo "my notes" > /etc/notes/NOTES_TITLE
--> Using cache 3a26536192907d62c1e2bc7bea8c487bf4bcb3d4b2750047c554900a25b389b2
--> 3a2653619290
[2/2] STEP 3/7: COPY --from=build /notes /usr/bin/notes
--> f02780c8e2cd
...
$ podman push -q registry.lab:5000/notes:v2
$ curl -s -H "$A" $R/manifests/v2 | jq -c ".layers[] | [.digest, .size]"
["sha256:710f3da1112f360bed5d2908205aeee86b9d04ecd471354cf7049a2f0bdb5c72",3794375]
["sha256:732e02d64c26f9c9cf15365096ad4ece2e9d14f1ff885dbe2f311510afdd4392",190]
["sha256:7539d2e1f6fd4fac0a2295e5acd884ab8b402695f0b0f918478f0ba7b0c1d106",2499789]
```

写标题那一步显示 `Using cache`，直接用了上次存的档。新清单里，前两层的摘要和刚才一样，只有第三层从 `786a` 变成了 `7539`。推送时，工具会先问仓库某一层在不在，在就跳过，所以真正要传的只有最后这 2.5 MB。

这也教给我们一个写 Dockerfile 的次序：很少变的放前面，天天变的放后面。假如把 `COPY` 挪到最前面，每改一次代码，后面所有步骤都得陪着重做。

那如果代码一点没改，但不用存档，从头再构建一次，摘要会一样吗？`--no-cache` 就是不用存档，做出来的镜像另起名叫 `again`，免得和前面的混在一起：

```console
$ podman build --network none --no-cache -q -t registry.lab:5000/again . > /dev/null; podman push -q registry.lab:5000/again
$ curl -s -H "$A" registry.lab:5000/v2/again/manifests/latest | jq -c ".layers[] | [.digest, .size]"
["sha256:710f3da1112f360bed5d2908205aeee86b9d04ecd471354cf7049a2f0bdb5c72",3794375]
["sha256:4e1120b46838fc749ef295df3930a90eaa6a5bf1b82d67cbecc2e4161dbd72da",190]
["sha256:3589e5d3d7fa3110d1cbed4a1644556c7b8674242f969984857c220e3bf1358b",2499790]
```

后两层的摘要都变了。文件的内容相同，可 tar 包里还记着每个文件的修改时间，构建的时刻不同，字节就不同。所以摘要回答的是「是不是同一份字节」，它没法告诉你两份东西是不是出自同一份 Dockerfile。想让别人拿到和你完全一样的镜像，要传镜像，不能只传 Dockerfile。

## 标签会挪，摘要不会

刚才我动了一个手脚。改过的镜像仍然叫 `v2`，仓库没有报错，也没有提醒。现在再问一次：

```console
$ curl -sI -H "$A" $R/manifests/v2 | grep Digest
Docker-Content-Digest: sha256:28133aed563e261d9bddb5e1b1ec56ba72095422933b10cab61d06381df5cc19
$ curl -s -H "$A" $R/manifests/sha256:25f98c96bf98... | jq -c '.layers[] | [.digest, .size]'
["sha256:710f3da1112f360bed5d2908205aeee86b9d04ecd471354cf7049a2f0bdb5c72",3794375]
["sha256:732e02d64c26f9c9cf15365096ad4ece2e9d14f1ff885dbe2f311510afdd4392",190]
["sha256:786ade77e52664a88d7a207d56862ab0096ed596d7d8b7c172f54b026b7573f2",2499096]
```

同样是 `v2`，摘要从 `25f9` 变成了 `2813`。旧的那份并没有跟着消失，只要仓库还没清理它，按摘要去取，拿到的仍是原来的三层。

像 `v2` 这样的名字叫标签，英文是 tag。它在仓库里只是一张便利贴，贴在某一份清单上，随时可以揭下来贴到另一份上。开头那个疑问也有了答案：官方的 `alpine:3.22` 每出一个修正版，标签就挪一次，我两次去取，中间它已经从 3.22.2 挪到了 3.22.8。

<strong>标签方便人记，摘要才能锁定内容。</strong> 生产环境里每次发布都用一个新标签，或者干脆把摘要写进去，形如 `notes@sha256:25f9...`，这样才能确定测过的和上线的是同一份。至于不写标签时默认的 `latest`，它也只是一张普通的便利贴，没有「最新」的保证。

## 拉下来，再变回根目录

最后看另一头。同事的机器拿到 `notes:v2` 这个名字，怎样把它变回一个可以运行的根目录？

这件事通常由一个常驻后台的程序来做，叫 containerd，它管着机器上的镜像和容器，这一部分的最后一课会专门讲它。`ctr` 是它自带的命令行。我们先按摘要拉旧的那份，再按标签拉新的，每次拉完，都到仓库那台机器上看一眼访问记录，列在命令下面：

```console
$ ctr images pull --plain-http registry.lab:5000/notes@sha256:25f98c96bf98... > /dev/null
...
HEAD /v2/notes/manifests/sha256:25f98c96bf98 200 0
GET /v2/notes/manifests/sha256:25f98c96bf98 200 1346
GET /v2/notes/blobs/sha256:800ca4bd4816 200 1671
GET /v2/notes/blobs/sha256:710f3da1112f 200 3794375
GET /v2/notes/blobs/sha256:732e02d64c26 200 190
GET /v2/notes/blobs/sha256:786ade77e526 200 2499096
$ ctr images pull --plain-http registry.lab:5000/notes:v2 > /dev/null
...
HEAD /v2/notes/manifests/v2 200 0
GET /v2/notes/manifests/sha256:28133aed563e 200 1346
GET /v2/notes/blobs/sha256:cb8770a33612 200 1672
GET /v2/notes/blobs/sha256:7539d2e1f6fd 200 2499789
```

`--plain-http` 表示这个实验仓库没有配证书。每行末尾的两个数，是回应的状态和字节数。

所谓拉镜像，就是这么几次下载：先问标签指着哪个摘要，再取清单，然后照着清单取配置和层。第二次拉的时候，前两层的摘要本地已经有了，直接跳过，只取了新的清单、新的配置和变过的那一层，六次请求变成了四次。（代码变了，第三层的摘要就变，记着它的配置也跟着变，所以那 1672 字节的配置要重取。）

下载来的压缩包原样存着。要当根目录用，还得按次序解开，containerd 把解开后的每一层叫作一个 snapshot，中文是快照。看看它们的关系：

```console
$ ctr snapshots tree
 sha256:fdc5834cb53a4bde074c41b5baf85f9d5cece29df379fecafea8c396ba8c29d9
  \_ sha256:081696b8c03e67a4084a21a5f734ccdabaf0f7ca9a42f36154088dd7ea6d24a9
    \_ sha256:3d3470490fad61852128f3b9e6f8acec80f9f94281e701c80545d5b68d064b1d
    \_ sha256:7298d5e38d9aa7a0f800182b033a0381cefcb1f90392e612ccf369f1225bd242
```

两个镜像、六个层，解开后只有四份。它们共用下面两层，到第三层才分岔。

这里的名字又是一种新的算法。最底下的 `fdc5` 就是第一层解压后的摘要，在配置里见过。可从第二层起就对不上了，因为快照的名字要把下面垫着的层也算进去：

```console
$ printf '%s %s' sha256:fdc5834cb53a... sha256:b76da9b4868e... | sha256sum
081696b8c03e67a4084a21a5f734ccdabaf0f7ca9a42f36154088dd7ea6d24a9  -
```

把下面那份的名字和自己解压后的摘要，中间隔一个空格连起来，再算一次 sha256，就得到 `0816`，和树上第二行一致。这个值叫 chainID。为什么要这样做？因为一层只记录变化，同样的变化垫在不同的底子上，最后看到的根目录是不一样的，当然不能共用一个名字。

现在挑其中一份来准备两个容器的根目录，看 containerd 打算怎样挂载。我选先拉下来的旧版 notes，它最顶上的快照是 `3d34`：

```console
$ O=/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/snapshots; ls -C $O
1  2  3  4
$ for i in 1 2 3 4; do echo "$i: $(find $O/$i/fs -type f | wc -l) files, $(du -sh $O/$i/fs | cut -f1)"; done
1: 87 files, 8.2M
2: 1 files, 4.0K
3: 1 files, 5.4M
4: 1 files, 5.4M
$ ctr snapshots prepare notes-a sha256:3d3470490fad...
$ ctr snapshots prepare notes-b sha256:3d3470490fad...
$ ctr snapshots mounts merged notes-a | tr ',:' '\n\n' | sed "s#$O/##"
mount -t overlay overlay merged -o index=off
workdir=5/work
upperdir=5/fs
lowerdir=3/fs
2/fs
1/fs
$ ctr snapshots mounts merged notes-b | tr ',:' '\n\n' | sed "s#$O/##"
mount -t overlay overlay merged -o index=off
workdir=6/work
upperdir=6/fs
lowerdir=3/fs
2/fs
1/fs
```

四份快照在磁盘上就是四个目录，1 号是 Alpine，2 号是标题，3 号是旧版 notes，4 号是新版。`prepare` 在 3 号上面开了两个新目录，5 号给 notes-a，6 号给 notes-b。后面的 `tr` 和 `sed` 只是把一长串挂载参数拆成几行。

`lowerdir`、`upperdir`，你应该认出来了，这就是 `box` 里手工写过的那条 mount。只不过那时下层是一个 `image` 目录，现在是三个目录叠起来，两个容器共用它们，各自再垫一个空的上层。

要是把命令里的 `3d34` 换成新版的 `7298`，下层就会变成 4、2、1。

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/image-snapshot)

> containerd 还支持别的挂载方式，负责这件事的部件叫 snapshotter。底层文件系统不同，或者想做到边运行边下载，就换一个 snapshotter，上面的镜像和下面的容器都不用改。

## 同一个名字，给不同的 CPU

还有一个问题没解决。同事的笔记本是 ARM 芯片，我的服务器是 x86，机器指令不通用，可大家写的都是 `alpine:3.22`。它是怎么做到的？

```console
$ P=registry.lab:5000/v2/library/alpine; X="Accept: application/vnd.oci.image.index.v1+json"
$ curl -s -H "$X" $P/manifests/3.22 | jq -c ".manifests[] | select(.platform.os==\"linux\") | [.platform.architecture, .platform.variant, .digest]"
["amd64",null,"sha256:9db2934886712d877c932e07249c75a59e6ca27adfbccc05261987a17bef2d63"]
["arm","v6","sha256:75a73971e1c3898cb1e273c3d1b5c51cd76c900b4ba21c0273f4d32fd7506c96"]
["arm","v7","sha256:1d6c98b14f1e5d3f684835947bbd4b2188cd767e6b7e928e8ab35538be7099cd"]
["arm64","v8","sha256:e233f2058b0628266762f745a2c17e623b418e0090f47d223909d1f9a7d4367e"]
...
```

这次标签指着的东西多了一层，它叫索引，可以理解成清单的清单：给每种 CPU 列出一份清单的摘要。拉取的工具按自己机器的型号挑一份，再往下取配置和层。

如果硬要拿错的，看看会怎样。`uname -m` 打印机器的架构，`ctr run` 用镜像起一个容器，`--rm` 是跑完就删，镜像名后面的 `x` 是我给它起的名字：

```console
$ uname -m
x86_64
$ ctr images pull --plain-http --platform linux/arm64 registry.lab:5000/library/alpine:3.22 > /dev/null; ctr run --rm --platform linux/arm64 registry.lab:5000/library/alpine:3.22 x uname -m
exec /bin/uname: exec format error
```

拉取一路顺利，因为搬运文件不需要认识它。直到真正执行时，内核打开程序，发现里面的指令不是这种 CPU 的，才报 `exec format error`。以后你见到这句话，先去查镜像的架构。

拉取阶段的失败，也可以按刚才那几步来定位。标签或名字写错，第一步就停下：

```console
$ ctr images pull --plain-http registry.lab:5000/notes:v3
...
ctr: failed to resolve reference "registry.lab:5000/notes:v3": registry.lab:5000/notes:v3: not found
$ ctr images pull --plain-http --platform linux/mips64 registry.lab:5000/library/alpine:3.22 | tail -2
ctr: no match for platform in manifest sha256:49340b346798...: not found
...
```

前一句说仓库里没有这个标签，后一句说索引找到了，但里面没有我要的架构。两句都以 `not found` 结尾，缺的东西却不同，要看它前面写的是什么。至于连不上仓库、没有登录、证书不对，都发生在更早的时候，报错里会直接写出来。

## 总结

镜像把一个目录变成了别人一条命令就能取走的东西。

回头看开头的三个麻烦。重复传输，靠分层和摘要解决，没变的层不用再传。说明缺失，靠配置解决，启动命令、环境变量跟着镜像走。重复存储，靠内容寻址和 OverlayFS 解决，同样的层在机器上只有一份，几十个容器一起用。

你可能还注意到一件事。造镜像的是 podman，存它的是另一个仓库程序，取出来用的是 containerd，三个软件出自不同的团队，却配合得毫无障碍。因为镜像的格式和仓库的接口，都写在公开的标准里，由一个叫 OCI 的组织维护。谁照着标准做，谁就能接上。

不过，标准到这里只管好了一半。现在根目录已经挂好，配置里写着该运行 `notes`、工作目录是 `/data`。可是上一课的 `box` 做的事远不止这些：要哪几类 Namespace，内存上限多少，留下哪些能力，都写死在它的 C 代码里。

这些要求该写在哪里，用什么格式，又由谁来照着执行？下一课，我们来看标准的另一半。

## 换个地方想一想

线上有两台机器都在运行 `notes:v2`，一台退出时打印 bye，另一台打印 bye bye。两台机器上写的镜像名一字不差。接下来最该做什么？

1. 在两台机器上比较这个镜像的摘要，多半是标签被重新推送过，两台机器拉取的时间不同
2. 重启旧的那台，容器重启时会自动去仓库核对标签
3. 检查网络，应该是拉取时有一层传坏了

<details>
<summary>看答案与理由</summary>

答案：第 1 项。

标签可以挪到另一份清单上，先拉的机器留着旧的，后拉的拿到新的，比较摘要就能确认。容器重启用的是本机已有的镜像，不会自己去核对。传坏的层算出来的摘要对不上，根本不会被接受。根治的办法是每次发布都换新标签，或者直接写摘要。

</details>

## 来源

2026-12-25 实测，同一段会话。RHEL 9.6，内核 5.14.0-570.25.1.el9\_6.x86\_64，podman 5.4.0、containerd 1.7.29、distribution 3.0.0。仓库是实验环境里自建的，地址为实验用名；基础镜像取自官方 alpine:3.22 与 golang:1.25-alpine。过长的摘要用省略号截短。

- [OCI Image Format Specification：Image Manifest](<https://github.com/opencontainers/image-spec/blob/v1.1.1/manifest.md>)：清单由配置和层组成，用摘要和大小指明
- [OCI Image Format Specification：Image Configuration](<https://github.com/opencontainers/image-spec/blob/v1.1.1/config.md>)：配置的字段、DiffID 与 ChainID 的算法
- [OCI Image Format Specification：Layer Changeset](<https://github.com/opencontainers/image-spec/blob/v1.1.1/layer.md>)：层是变更集，删除用 .wh. 前缀表示
- [OCI Image Format Specification：Image Index](<https://github.com/opencontainers/image-spec/blob/v1.1.1/image-index.md>)：多架构索引的结构
- [OCI Distribution Specification](<https://github.com/opencontainers/distribution-spec/blob/v1.1.1/spec.md>)：拉取清单与层的 HTTP 接口
- [Dockerfile reference](<https://docs.docker.com/reference/dockerfile/>)：各条指令的含义
- [containerd：Content Flow](<https://github.com/containerd/containerd/blob/v1.7.29/docs/content-flow.md>)：从仓库到内容目录再到快照的过程

## 相关的值班

- [同一个镜像标签，为什么只有一半副本拉得下来？](pull-fail.md)

上一篇：[亲手拼一个容器：一百行的 box](handmade-container.md) · 下一篇：[运行标准：一个目录加一份 config.json，谁来跑都一样](oci-bundle.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
