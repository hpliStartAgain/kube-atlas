# CRD：给 API 增加一种对象

第九部分 扩展 Kubernetes

内置的控制器都看懂了，想写一个自己的来照看 notes 的备份，第一步得先让 API Server 认识一种新对象。这一课不改 API Server 一行代码，给它交一张说明书，看它怎样在不到半秒里长出新网址、挡住错字段，以及为什么对象建好以后还是什么都不会发生。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/crd) · 约 30 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课结尾留下一个问题：内置的控制器都看懂了，能不能写一个自己的，来照看 notes 的备份？

动手写控制器之前，先要解决对象的问题。内置对象只有 Deployment、StatefulSet 这些，现在我们想要一种新对象，叫 NoteBook，用来写明「准备一本叫 diary 的笔记本，开几份，隔多久备份一次」。

API Server 从来没听说过 NoteBook。不改它的代码，也不重启它，怎么让它认得这种新东西？

## 直接交上去，或者用 ConfigMap 凑合

先试试硬交一份 diary.yaml，再直接访问它对应的网址，并列出集群现在认得的所有 API 组：

```console
[node-1]$ cat diary.yaml; kubectl apply -f diary.yaml; kubectl get --raw /apis/atlas.example.com; kubectl get --raw /apis | jq -r ".groups[].name" | tr "\n" " "; echo
apiVersion: atlas.example.com/v1
kind: NoteBook
metadata: {name: diary, namespace: demo}
spec: {title: diary}
error: resource mapping not found for name: "diary" namespace: "demo" from "diary.yaml": no matches for kind "NoteBook" in version "atlas.example.com/v1"
ensure CRDs are installed first
Error from server (NotFound): the server could not find the requested resource
apiregistration.k8s.io apps events.k8s.io authentication.k8s.io authorization.k8s.io autoscaling batch certificates.k8s.io networking.k8s.io policy rbac.authorization.k8s.io storage.k8s.io admissionregistration.k8s.io apiextensions.k8s.io scheduling.k8s.io coordination.k8s.io node.k8s.io discovery.k8s.io resource.k8s.io flowcontrol.apiserver.k8s.io 
```

第一条报错是 kubectl 自己拦下的。它提交前先向 API Server 要对象清单；清单里没有 NoteBook，它连该往哪个网址发都不知道。

第二条直访 `/apis/atlas.example.com` 收到 404，二十个组里没有它。这里临时起了 `atlas.example.com`，实际应填自己名下的域名。

不就是存标题、份数和备份间隔三个字段吗，为什么不直接用 ConfigMap 凑合？我们来试一次，故意把份数写成英文单词 many，把备份间隔字段拼漏一个 s：

```console
[node-1]$ cat as-configmap.yaml; kubectl apply -f as-configmap.yaml; kubectl get cm diary
apiVersion: v1
kind: ConfigMap
metadata: {name: diary, namespace: demo, labels: {kind: notebook}}
data:
  title: diary
  replicas: "many"
  backupSecond: "60"
configmap/diary created
NAME    DATA   AGE
diary   3      0s
[node-1]$ kubectl delete cm diary
configmap "diary" deleted from demo namespace
```

它照单全收。ConfigMap 的 `data` 只规定键和值都是字符串，至于里面装的是不是数字、字段名拼没拼错，API Server 一概不管，错误只能等到程序读它时才暴露。

凑合用 ConfigMap 还有两处硬伤：不能按对象种类授 RBAC 权限，也没有独立 status，要求和结果混在一起。删掉它，换正式做法。

## 交一张说明书，API Server 当场认账

正式办法叫 CRD，全称 CustomResourceDefinition。它本身是普通 API 对象，像一张交给 API Server 的说明书，写明新对象叫什么、有哪些字段、什么值合法。

把 NoteBook 的说明书交上去，前后各打一次时间，并用 `kubectl wait` 等 `Established` 条件变真，表示新网址已经挂好：

```console
[node-1]$ cat crd.yaml; date +%T.%3N; kubectl apply -f crd.yaml; kubectl wait --for=condition=Established crd/notebooks.atlas.example.com; date +%T.%3N
apiVersion: apiextensions.k8s.io/v1
kind: CustomResourceDefinition
metadata: {name: notebooks.atlas.example.com}          # 必须是 <复数名>.<组名>
spec:
  group: atlas.example.com
  scope: Namespaced
  names: {plural: notebooks, singular: notebook, kind: NoteBook, shortNames: [nb]}
  versions:
  - name: v1
    served: true                                       # 对外提供这个版本
    storage: true                                      # 写进 etcd 用这个版本，只能有一个
    schema:
      openAPIV3Schema:
        type: object
        required: [spec]
        properties:
          spec:
            type: object
            required: [title]
            x-kubernetes-validations:
            - rule: "self.replicas >= oldSelf.replicas - 1"
              message: "一次最多缩一份，等它搬完再缩下一份"
            properties:
              title: {type: string, minLength: 1, maxLength: 40}
              replicas: {type: integer, minimum: 1, maximum: 5, default: 1}
              backupSeconds: {type: integer, minimum: 10}
          status:
            type: object
            properties:
              replicas: {type: integer}
              readyReplicas: {type: integer}
              observedGeneration: {type: integer}
              selector: {type: string}
              lastBackup: {type: string, format: date-time}
              conditions:
                type: array
                items:
                  type: object
                  required: [type, status, reason, message, lastTransitionTime]
                  properties:
                    type: {type: string}
                    status: {type: string}
                    reason: {type: string}
                    message: {type: string}
                    observedGeneration: {type: integer}
                    lastTransitionTime: {type: string, format: date-time}
    subresources:
      status: {}                                       # 结果单独一个写入口
      scale: {specReplicasPath: .spec.replicas, statusReplicasPath: .status.replicas, labelSelectorPath: .status.selector}
    additionalPrinterColumns:
    - {name: Title, type: string, jsonPath: .spec.title}
    - {name: Want, type: integer, jsonPath: .spec.replicas}
    - {name: Ready, type: integer, jsonPath: .status.readyReplicas}
    - {name: Age, type: date, jsonPath: .metadata.creationTimestamp}
07:15:51.168
customresourcedefinition.apiextensions.k8s.io/notebooks.atlas.example.com created
customresourcedefinition.apiextensions.k8s.io/notebooks.atlas.example.com condition met
07:15:51.489
```

这份 YAML 从上到下分五块。名字块规定 `metadata.name` 必须拼成「复数名.组名」，以及简写 nb 和命名空间作用域。

版本块先开 v1。schema 块写清 spec 和 status 的类型范围，外加一条 CEL 规则。

最后两块打开 `/status`、`/scale` 入口，并决定 `kubectl get nb` 印哪几列。

从 51.168 到 51.489，提交加生效只用了约 0.3 秒。马上查新网址、查 kubectl 认不认它，再看一眼 API Server 有没有重启：

```console
[node-1]$ kubectl get --raw /apis/atlas.example.com/v1 | jq -c '.resources[] | {name, kind, verbs}'; kubectl api-resources --api-group=atlas.example.com; kubectl explain nb.spec
{"name":"notebooks","kind":"NoteBook","verbs":["delete","deletecollection","get","list","patch","create","update","watch"]}
{"name":"notebooks/status","kind":"NoteBook","verbs":["get","patch","update"]}
{"name":"notebooks/scale","kind":"Scale","verbs":["get","patch","update"]}
NAME        SHORTNAMES   APIVERSION             NAMESPACED   KIND
notebooks   nb           atlas.example.com/v1   true         NoteBook
GROUP:      atlas.example.com
KIND:       NoteBook
VERSION:    v1
...
FIELDS:
  backupSeconds	<integer>
    <no description>

  replicas	<integer>
    <no description>

  title	<string> -required-
    <no description>

[node-1]$ kubectl get pods -n kube-system -l component=kube-apiserver -o custom-columns=名字:.metadata.name,重启:.status.containerStatuses[0].restartCount,启动于:.status.startTime
名字                      重启    启动于
kube-apiserver-node-1   0     2026-12-25T18:25:49Z
```

同一张说明书换来三个网址：`notebooks`、`notebooks/status` 和 `notebooks/scale`，支持全套读写和 watch。

`kubectl api-resources` 和 `kubectl explain` 立刻认得出 nb，因为工具不写死清单，而是向 API Server 要。

前面装 Gateway API 时，先交上去的那几份 CRD 干的也是这件事。至于谁能看 nb，用鉴权那一课的聚合就行：写一个带 `aggregate-to-view` 标签的小角色，原来能看的人就能看到它。

最后一行重启次数是 0，启动时间仍是前一晚。它是在运行中现长出新接口的，原因看源码：

`staging/src/k8s.io/apiextensions-apiserver/pkg/apiserver/customresource_handler.go:256-262`（Kubernetes v1.34.10）

```go
	crdName := requestInfo.Resource + "." + requestInfo.APIGroup
	crd, err := r.crdLister.Get(crdName)
	if apierrors.IsNotFound(err) {
		r.delegate.ServeHTTP(w, req)
		return
	}
	if err != nil {
```

API Server 嵌着专门处理 CRD 的模块。请求进来，它把复数名和组名拼成 CRD 名字，去缓存 `crdLister` 里查；查不到转下一站成 404，查到了就按说明书处理。

所以 CRD 名字不能随便起，它就是查表的键。

## 存进同一份 etcd，填错了当场被拒

现在重新提交开头那份只写了标题的 diary.yaml，顺便进 etcd 看看它存在哪里、长什么样，再和内置的 Service 对照：

```console
[node-1]$ kubectl apply -f diary.yaml; kubectl get nb; kubectl get nb diary -o json | jq -c "{metadata: (.metadata | {name, uid, generation, resourceVersion}), spec, status}"; kubectl get --raw /apis/atlas.example.com/v1/namespaces/demo/notebooks/diary | cut -c1-200
notebook.atlas.example.com/diary created
NAME    TITLE   WANT   READY   AGE
diary   diary   1              0s
{"metadata":{"name":"diary","uid":"f728cdd3-9bc9-4dd3-b83d-c5104dd8714d","generation":1,"resourceVersion":"83371"},"spec":{"replicas":1,"title":"diary"},"status":null}
{"apiVersion":"atlas.example.com/v1","kind":"NoteBook","metadata":{"annotations":{"kubectl.kubernetes.io/last-applied-configuration":"{\"apiVersion\":\"atlas.example.com/v1\",\"kind\":\"NoteBook\",\"m
[node-1]$ E="kubectl -n kube-system exec etcd-node-1 -- etcdctl --cacert /etc/kubernetes/pki/etcd/ca.crt --cert /etc/kubernetes/pki/etcd/server.crt --key /etc/kubernetes/pki/etcd/server.key"; $E get --prefix --keys-only /registry/atlas; $E get --print-value-only /registry/atlas.example.com/notebooks/demo/diary | cut -c1-330; $E get --print-value-only /registry/services/specs/default/kubernetes | head -c 40 | od -c | head -3
/registry/atlas.example.com/notebooks/demo/diary

{"apiVersion":"atlas.example.com/v1","kind":"NoteBook","metadata":{"annotations":{"kubectl.kubernetes.io/last-applied-configuration":"{\"apiVersion\":\"atlas.example.com/v1\",\"kind\":\"NoteBook\",\"metadata\":{\"annotations\":{},\"name\":\"diary\",\"namespace\":\"demo\"},\"spec\":{\"title\":\"diary\"}}\n"},"creationTimestamp":"

0000000   k   8   s  \0  \n  \r  \n 002   v   1 022  \a   S   e   r   v
0000020   i   c   e 022 350 004  \n 356 003  \n  \n   k   u   b   e   r
0000040   n   e   t   e   s 022  \0 032
```

我们没写份数，对象里却自动补成 `replicas: 1`，这就是默认值。uid、generation、resourceVersion 一样不少，网址也照声明式 API 那一课的规律拼出。

它和内置对象住在同一个 etcd，键名是 `/registry/atlas.example.com/notebooks/demo/diary`。差别只在编码：自定义对象存 JSON 明文，内置 Service 存的是 etcd 那一课见过的紧凑二进制，格式叫 protobuf，最后那段 `od` 打出来的就是，开头是 `k8s\0`。

<strong>自定义对象和内置对象共用同一个 etcd，占同一份配额和磁盘带宽。</strong> 所以绝不能把日志、实时监控这类高频写入的大批量数据放进 CRD。

接着把刚才 ConfigMap 照单全收的错再交一次给 NoteBook。先用默认 apply，再加 `--validate=false` 跳过严格字段检查，再交空标题加 9 份，最后依次把 diary 改到 3、1、2 份：

```console
[node-1]$ cat wrong.yaml; kubectl apply -f wrong.yaml; kubectl apply --validate=false -f wrong.yaml; cat wrong2.yaml; kubectl apply -f wrong2.yaml
apiVersion: atlas.example.com/v1
kind: NoteBook
metadata: {name: wrong, namespace: demo}
spec: {title: "", replicas: many, backupSecond: 60}
Error from server (BadRequest): error when creating "wrong.yaml": NoteBook in version "v1" cannot be handled as a NoteBook: strict decoding error: unknown field "spec.backupSecond"
The NoteBook "wrong" is invalid: 
* spec.replicas: Invalid value: "string": spec.replicas in body must be of type integer: "string"
* spec.title: Invalid value: "": spec.title in body should be at least 1 chars long
* .spec.replicas: Invalid value: 0: .spec.replicas accessor error: many is of the type string, expected int64
* <nil>: Invalid value: null: some validation rules were not checked because the object was invalid; correct the existing errors to complete validation
apiVersion: atlas.example.com/v1
kind: NoteBook
metadata: {name: wrong, namespace: demo}
spec: {title: "", replicas: 9}
The NoteBook "wrong" is invalid: 
* spec.replicas: Invalid value: 9: spec.replicas in body should be less than or equal to 5
* spec.title: Invalid value: "": spec.title in body should be at least 1 chars long
[node-1]$ kubectl patch nb diary --type=merge -p '{"spec":{"replicas":3}}'; kubectl patch nb diary --type=merge -p '{"spec":{"replicas":1}}'; kubectl patch nb diary --type=merge -p '{"spec":{"replicas":2}}'; kubectl get nb
notebook.atlas.example.com/diary patched
The NoteBook "diary" is invalid: spec: Invalid value: "object": 一次最多缩一份，等它搬完再缩下一份
notebook.atlas.example.com/diary patched
NAME    TITLE   WANT   READY   AGE
diary   diary   2              3s
```

命令里的 `--type=merge` 不能省。声明式 API 那一课提过，`kubectl patch` 默认的 Strategic Merge 不认自定义资源，所以要写明用 JSON Merge。

五种填错，按被挡下的先后看得一清二楚。

第一关挡住拼错的 `spec.backupSecond`。apply 默认请 API Server 做严格检查，不认识的字段直接拒掉。

加上 `--validate=false` 绕过第一关，第二关拦下字符串 many 和空标题。紧跟的两行报错都是前一条类型错误带出来的。

第三份 wrong2.yaml 类型对了，但 9 超过上限 5，标题长度仍为 0，照样被拒。

最后一关比新旧值。diary 扩到 3 份后，想直接缩到 1 份被当场拦住，改成缩到 2 份才放行。

规则 `self.replicas >= oldSelf.replicas - 1` 里的 self 是新值、oldSelf 是旧值。为什么一次只许缩一份，下一课搬笔记时会用到。

这种写在 CRD 里的 CEL 规则在 v1.29 稳定；v1.33 起，旧对象里原本就不合格、这次又没改动的字段不再被误拦。

如果不走 apply 的严格检查，用 `kubectl patch` 多塞一个说明书里没有的 `color: red`，会存下来吗？

```console
[node-1]$ kubectl patch nb diary --type=merge -p '{"spec":{"color":"red"}}'; kubectl get nb diary -o json | jq -c .spec
notebook.atlas.example.com/diary patched (no change)
Warning: unknown field "spec.color"
{"replicas":2,"title":"diary"}
```

命令没报错，只印了警告，存下来的 spec 里没有 color。落盘前 API Server 会把不在说明书里的键记警告并删掉，这叫裁剪。

## 要求和结果，为什么分成两个入口

到现在，diary 的 generation 已经涨到 3，status 还是空的。创建时是 1，扩到 3 份和缩到 2 份各加了一，被拒绝的和没有产生变化的都不算。我们来看看打开 `subresources.status` 后发生了什么。

先从普通入口往 status 里硬塞 99，再换 `--subresource=status` 入口同时改 status 和 spec.title，最后用 `kubectl scale` 改一次份数：

```console
[node-1]$ kubectl get nb diary -o json | jq -c '{generation: .metadata.generation, status}'; kubectl patch nb diary --type=merge -p '{"status":{"readyReplicas":99}}'; kubectl get nb diary -o json | jq -c '{generation: .metadata.generation, status}'
{"generation":3,"status":null}
notebook.atlas.example.com/diary patched (no change)
{"generation":3,"status":null}
[node-1]$ kubectl patch nb diary --subresource=status --type=merge -p '{"status":{"readyReplicas":2,"replicas":2},"spec":{"title":"hacked"}}'; kubectl get nb diary -o json | jq -c '{generation: .metadata.generation, spec, status}'
notebook.atlas.example.com/diary patched
{"generation":3,"spec":{"replicas":2,"title":"diary"},"status":{"readyReplicas":2,"replicas":2}}
[node-1]$ kubectl scale nb diary --replicas=3; kubectl get --raw /apis/atlas.example.com/v1/namespaces/demo/notebooks/diary/scale | jq -c "{kind, apiVersion, spec, status}"; kubectl get nb diary -o json | jq -c "{generation: .metadata.generation, spec}"
notebook.atlas.example.com/diary scaled
{"kind":"Scale","apiVersion":"autoscaling/v1","spec":{"replicas":3},"status":{"replicas":2}}
{"generation":4,"spec":{"replicas":3,"title":"diary"}}
```

两扇门各认各的一半。普通入口写 status 返回 `no change`，99 被丢掉；`/status` 入口写进了 `readyReplicas: 2`，夹带的 `title: hacked` 却被丢掉。

API Server 源码很直白：普通入口更新前把 status 换回旧对象那份，再比元数据以外的内容，变了才给 generation 加一：

`staging/src/k8s.io/apiextensions-apiserver/pkg/registry/customresource/strategy.go:166-186`（Kubernetes v1.34.10）

```go
	// If the /status subresource endpoint is installed, update is not allowed to set status.
	if a.status != nil {
		_, ok1 := newCustomResource["status"]
		_, ok2 := oldCustomResource["status"]
		switch {
		case ok2:
			newCustomResource["status"] = oldCustomResource["status"]
		case ok1:
			delete(newCustomResource, "status")
		}
	}

	// except for the changes to `metadata`, any other changes
	// cause the generation to increment.
	newCopyContent := copyNonMetadata(newCustomResource)
	oldCopyContent := copyNonMetadata(oldCustomResource)
	if !apiequality.Semantic.DeepEqual(newCopyContent, oldCopyContent) {
		oldAccessor, _ := meta.Accessor(oldCustomResourceObject)
		newAccessor, _ := meta.Accessor(newCustomResourceObject)
		newAccessor.SetGeneration(oldAccessor.GetGeneration() + 1)
	}
```

`/status` 入口则相反：先复制旧对象，只换掉 status，其余字段全扔，generation 不动。

这样切开有两个好处：人只领改要求的权限，控制器只领改结果的权限；而且只有要求变了 generation 才加一，配合 `observedGeneration` 就知道结果过没过期。

第三处好处是 `kubectl scale`。kubectl 和 HPA 本不认识 NoteBook，开了 scale 子资源，`/scale` 吐出标准 Scale 对象，它们不用改代码就能扩缩容。

先猜一下：如果把 crd.yaml 里的 `subresources.status` 删掉，再去只更新 `status.readyReplicas`，对象的 `metadata.generation` 会怎样？

1. 不会变，因为 status 不算配置变化
2. 会加一，因为没开 status 子资源时，普通入口不会还原旧 status
3. 更新会报错，API Server 拒绝修改 status

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

看源码里的 `if a.status != nil` 就知道。没开 status 子资源时，普通更新不会把 status 换回旧的，整段内容和旧对象比起来不一样，generation 就会加一，控制器每次写状态还会再触发一轮无意义的同步。

</details>

把关卡和入口合在图里走一遍。先留在「逐关检查」，点「下一步」看六份请求停在哪一关；再切到「三个入口」，看它们怎样分流：

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/crd)

## 改字段名、缓存，以及删掉说明书

用久了，说明书难免要改。如果只是加一个可选字段，留在 v1 就行；要是想把 title 改名叫 name，老用户还在用 v1，只能同时提供 v1 和 v2。

我们在 crd-v2.yaml 里加上 v2，设成 `served: true`、`storage: false`，意思是两个版本都能读写，但落盘仍按 v1。提交后，分别按 v1 和 v2 去读同一个 diary：

```console
[node-1]$ diff crd.yaml crd-v2.yaml | head -24; kubectl apply -f crd-v2.yaml; sleep 3; kubectl get notebooks.v1.atlas.example.com diary -o json | jq -c "{apiVersion, spec}"; kubectl get notebooks.v2.atlas.example.com diary -o json | jq -c "{apiVersion, spec}"
0a1
> # 多提供一个 v2，字段 title 改名为 name。没有写 conversion，等于 strategy: None，只换版本号
51a53,98
>     - {name: Want, type: integer, jsonPath: .spec.replicas}
>     - {name: Ready, type: integer, jsonPath: .status.readyReplicas}
>     - {name: Age, type: date, jsonPath: .metadata.creationTimestamp}
>   - name: v2
>     served: true
>     storage: false
>     schema:
>       openAPIV3Schema:
>         type: object
>         required: [spec]
>         properties:
>           spec:
>             type: object
>             required: [name]
>             x-kubernetes-validations:
>             - rule: "self.replicas >= oldSelf.replicas - 1"
>               message: "一次最多缩一份，等它搬完再缩下一份"
>             properties:
>               name: {type: string, minLength: 1, maxLength: 40}
>               replicas: {type: integer, minimum: 1, maximum: 5, default: 1}
>               backupSeconds: {type: integer, minimum: 10}
customresourcedefinition.apiextensions.k8s.io/notebooks.atlas.example.com configured
{"apiVersion":"atlas.example.com/v1","spec":{"replicas":3,"title":"diary"}}
{"apiVersion":"atlas.example.com/v2","spec":{"replicas":3}}
```

同一个对象，v1 读出来完整，v2 读出来标题不见了。

多版本不是存多份，etcd 里永远只按 `storage: true` 的版本存一份，读的时候现转。没配转换规则时，默认策略是 None，源码里唯一干的活就是换掉版本号：

`staging/src/k8s.io/apiextensions-apiserver/pkg/apiserver/conversion/nop_converter.go:31-41`（Kubernetes v1.34.10）

```go
// ConvertToVersion converts in object to the given gv in place and returns the same `in` object.
func (c *nopConverter) Convert(in runtime.Object, targetGV schema.GroupVersion) (runtime.Object, error) {
	// Run the converter on the list items instead of list itself
	if list, ok := in.(*unstructured.UnstructuredList); ok {
		for i := range list.Items {
			list.Items[i].SetGroupVersionKind(targetGV.WithKind(list.Items[i].GroupVersionKind().Kind))
		}
	}
	in.GetObjectKind().SetGroupVersionKind(targetGV.WithKind(in.GetObjectKind().GroupVersionKind().Kind))
	return in, nil
}
```

换完版本号，返回之前同样要按 v2 的说明书裁剪一遍，title 不在上面，就被剪掉了。眼下 etcd 里的数据没有丢。

危险在写回去。我们把 name 设成了必填，拿 v2 读出的内容再提交，会因为缺 name 被拒；要是当初把它设成可选，这一写，原来的标题就真没了（按机制推出，本课未实测）。

改字段名或调结构必须部署转换 Webhook，由 API Server 在读写互转时调用（本课未实测，细节见官方文档）。

那能不能干脆把 v1 从说明书里摘掉，改让 v2 当存储版本？试一下，顺便看换回原版 crd.yaml 时会发生什么：

```console
[node-1]$ kubectl get crd notebooks.atlas.example.com -o json | jq -c '.status.storedVersions, .spec.conversion'; kubectl patch crd notebooks.atlas.example.com --type=json -p '[{"op":"remove","path":"/spec/versions/0"},{"op":"replace","path":"/spec/versions/0/storage","value":true}]'
["v1"]
{"strategy":"None"}
The CustomResourceDefinition "notebooks.atlas.example.com" is invalid: status.storedVersions[0]: Invalid value: "v1": missing from spec.versions; v1 was previously a storage version, and must remain in spec.versions until a storage migration ensures no data remains persisted in v1 and removes v1 from status.storedVersions
[node-1]$ kubectl apply -f crd.yaml; sleep 2; kubectl get nb; rm -rf ~/.kube/cache; kubectl get nb
customresourcedefinition.apiextensions.k8s.io/notebooks.atlas.example.com configured
Error from server (NotFound): Unable to list "atlas.example.com/v2, Resource=notebooks": the server could not find the requested resource (get notebooks.atlas.example.com)
NAME    TITLE   WANT   READY   AGE
diary   diary   3      2       13s
```

直接删 v1 被拒了。CRD 的 `status.storedVersions` 记着历史落盘版本，只要 v1 在名单上就不能摘掉，免得旧数据读不出来。

批量改写旧数据的内置工具（Storage Version Migration）在 v1.34 是默认关闭的 Alpha，v1.35 起是 Beta，v1.38 仍默认关闭，本课未实测。

最后一行还藏着一个值班常见坑。换回单版本说明书后，`kubectl get nb` 仍去查 v2 并报 404，这是缓存闹的。两个版本都在的时候，不写版本号，kubectl 就按较新的 v2 去取，还把这份版本清单存进了本地的 `~/.kube/cache`，默认 6 小时才更新。说明书已经只剩 v1，它手里的清单却没变，删掉缓存即恢复。

现在回头看建好的 diary，顺便查 demo 命名空间里的 Pod、StatefulSet、Service 和事件：

```console
[node-1]$ kubectl get nb; kubectl get pods,sts,svc; kubectl get events --field-selector involvedObject.kind=NoteBook
NAME    TITLE   WANT   READY   AGE
diary   diary   3      2       14s
No resources found in demo namespace.
No resources found in demo namespace.
```

对象好好地躺在那里，WANT 是 3，READY 是 2，底下却一个 Pod、一个 StatefulSet、一条事件都没有。

<strong>CRD 只负责让 API Server 收下并存好对象，不会启动任何容器。</strong> 表里那个 READY 的 2 是我们手写进去的假数，不是真有两个 Pod。

最后把说明书删掉，再查对象和 etcd 里的键数：

```console
[node-1]$ kubectl delete crd notebooks.atlas.example.com; kubectl get nb; kubectl -n kube-system exec etcd-node-1 -- etcdctl --cacert /etc/kubernetes/pki/etcd/ca.crt --cert /etc/kubernetes/pki/etcd/server.crt --key /etc/kubernetes/pki/etcd/server.key get --prefix --keys-only /registry/atlas | wc -l
customresourcedefinition.apiextensions.k8s.io "notebooks.atlas.example.com" deleted
Error from server (NotFound): Unable to list "atlas.example.com/v1, Resource=notebooks": the server could not find the requested resource (get notebooks.atlas.example.com)
0
```

一条命令，说明书连同全集群的 NoteBook 一起清零，etcd 键数归 0。删 CRD 前务必先查下面还有没有活对象。

## 什么时候用 CRD，什么时候换一条路

到这里，你手里有三种存自定义数据的办法。先和开头试过的 ConfigMap 对照一次：

| 对比项 | ConfigMap | CRD |
| --- | --- | --- |
| 适合什么 | 给 Pod 里的程序读的配置 | 一个「我想要什么」的声明，等控制器去实现 |
| 填错字段 | 照单全收，运行时才暴露 | 写入当场按 schema 和规则拒绝 |
| 独立结果 | 没有，和配置混在一起 | 有 status 子资源，可独立授权 |
| 按种类授权 | 只能按名字授权 | 可以按对象种类和子资源授权 |
| 代价 | 几乎没有 | 安装需要集群级权限，版本要长期维护 |

判断很直接：给容器读配置文件就用 ConfigMap；希望用 kubectl 管理、有校验、且后面有自动化盯着对齐现状，才上 CRD。

除了 CRD，还有第二条扩展路，叫聚合 API：自己写一个 API Server 注册给主 API Server，把某个组的请求转过去。本节未实测，取自 Kubernetes v1.34 官方文档：

| 对比项 | CRD | 聚合 API |
| --- | --- | --- |
| 要准备什么 | 一份 YAML 说明书 | 自己写并运维一个 API Server 服务 |
| 数据存在哪 | 主 API Server 的 etcd | 自己决定，可以根本不存 |
| 典型例子 | NoteBook、后面的服务网格规则 | 自动伸缩那一课里的 metrics.k8s.io |

自动伸缩那一课的 `kubectl top` 走的就是聚合 API。实时用量每秒在跳，不适合塞进主 etcd，由 metrics-server 现算现答才合理。多数扩展首选 CRD，数据不适合进 etcd 时再考虑聚合 API。

先猜一下：下面哪种场景最不适合用 CRD 存进主 etcd？

1. 定义数据库申请单，每天建几十条，由控制器自动建库和备份
2. 每 5 秒把 5000 个 Pod 的实时 CPU 用量各写一条自定义对象，方便用 kubectl 查看
3. 定义服务网格的分流规则，变更时推送给代理

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

CRD 对象都存在主 API Server 的 etcd 里，每 5 秒写 5000 条会迅速拖垮 etcd 的写入带宽和存储配额。高频实时指标适合用聚合 API 在内存里现算，不该放进 CRD。

</details>

## 总结

交上一张 CRD 说明书，API Server 不改代码不重启，不到半秒长出新网址，把自定义对象接进认证、鉴权、校验和 etcd 同一套流水线。

打开 `/status` 和 `/scale` 后，要求和结果互不覆盖，扩缩工具也能直接配合。代价同样清楚：共用主 etcd，改名需转换，删说明书会清掉所有同名对象。

现在 diary 造出来了，但只是 etcd 里的一段 JSON，没人干活，status 里的 2 份还是手写的假数。下一课，我们写控制器让三份笔记本跑起来。

## 换个地方想一想

团队把一个 CRD 从只支持 v1 升级成同时支持 v1 和 v2，没有配转换规则，只把字段 title 改成了 name，落盘仍按 v1。升级当天，有人用 v2 读 diary，发现标题没了，以为数据丢了。实际情况是？

1. 升级时 API Server 已经把 etcd 里的 title 删掉了，只能从备份恢复
2. 数据还在，按 v1 读就能看到；按 v2 返回时，title 不在 v2 的说明书里，被剪掉了
3. API Server 正在后台把 title 搬到 name，等一会儿就会出现

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

etcd 里只按 v1 存着一份，升级没有动它。默认的转换只换版本号，不搬字段，所以 v2 读出来既没有 title，也没有 name。确认数据还在以后，先别用 v2 写回，把转换规则补上再说。

</details>

## 来源

2026-12-26 实测，Kubernetes v1.34.10（三节点集群，本课仅涉及 API Server 与 etcd）。全部命令取自同一次会话，次序与课文一致；聚合 API、转换 Webhook 与存储版本迁移只有文档依据，未实测，正文已标明。实验集群已使用文档网段，未做地址替换。源码引自 Kubernetes v1.34.10，省略处用「// ……」标出。

- [Custom Resources](<https://v1-34.docs.kubernetes.io/docs/concepts/extend-kubernetes/api-extension/custom-resources/>)：ConfigMap 与 CRD 的取舍判断
- [Extend the Kubernetes API with CustomResourceDefinitions](<https://v1-34.docs.kubernetes.io/docs/tasks/extend-kubernetes/custom-resources/custom-resource-definitions/>)：CRD 结构、schema、裁剪、CEL 校验规则与版本演进
- [Versions in CustomResourceDefinitions](<https://v1-34.docs.kubernetes.io/docs/tasks/extend-kubernetes/custom-resources/custom-resource-definition-versioning/>)：多版本、存储版本、storedVersions 与转换策略
- [Kubernetes API Aggregation Layer](<https://v1-34.docs.kubernetes.io/docs/concepts/extend-kubernetes/api-extension/apiserver-aggregation/>)：聚合 API 的定位与分工
- [Storage Version Migration](<https://v1-34.docs.kubernetes.io/docs/tasks/manage-kubernetes-objects/storage-version-migration/>)：批量迁移旧存储版本的工具状态
- [Kubernetes v1.34.10 customresource\_handler.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/staging/src/k8s.io/apiextensions-apiserver/pkg/apiserver/customresource_handler.go#L256-L300>)：请求进来时现查 crdLister，不重启即可生效
- [Kubernetes v1.34.10 algorithm.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/staging/src/k8s.io/apiextensions-apiserver/pkg/apiserver/schema/pruning/algorithm.go#L76-L94>)：未知字段的告警与裁剪实现
- [Kubernetes v1.34.10 strategy.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/staging/src/k8s.io/apiextensions-apiserver/pkg/registry/customresource/strategy.go#L166-L186>)：普通入口还原旧 status 并计算 generation
- [Kubernetes v1.34.10 status\_strategy.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/staging/src/k8s.io/apiextensions-apiserver/pkg/registry/customresource/status_strategy.go#L76-L89>)：/status 入口只更新 status、保留其余字段
- [Kubernetes v1.34.10 nop\_converter.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/staging/src/k8s.io/apiextensions-apiserver/pkg/apiserver/conversion/nop_converter.go#L31-L41>)：默认空转换只改版本号不改字段

上一篇：[控制面也会坏，坏了以后还剩什么](control-plane-ha.md) · 下一篇：[Operator：把运维经验写成控制器](operator.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
