# 准入：请求被改写和拒绝的地方

<a id="api-准入链路"></a>
<a id="步骤-1确认当前身份与权限清单"></a>
<a id="步骤-2用无绑定的-serviceaccount-复现-403"></a>
<a id="步骤-3服务端-dry-run-观察准入与校验"></a>
<a id="步骤-4用审计记录定位拒绝阶段"></a>
<a id="步骤-5授予最小权限并重新验证"></a>
<a id="四道门的顺序错误码与错误文本"></a>
<a id="dry-runimpersonation-与最小权限取证"></a>

第八部分 控制面与节点深潜

alice 有权给 notes 扩容，于是她把份数改成了 100。权限没有问题，请求也没有写错，那该由谁来说一声不行？这一课自己写一个 Webhook 接到 API Server 上，再看看它坏掉的时候，是怎样把整个集群一起拖住的。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/api-admission) · 约 34 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课我们给了 alice 刚好够用的权限，只能改 notes 的份数。结尾也留了一个问题：她要是把份数改成一万呢？

鉴权看得到的，只有谁、什么动作、哪个对象。份数是请求正文里的内容，它看不见。所以在鉴权后面还需要一道门，它能看到完整的内容，然后决定三件事：原样放行，改一改再放行，或者拒绝。

这一道门叫准入，admission。它是请求写进 etcd 之前的最后一关，而且只管写入，不管读。查询类的请求走不到这里。

## 你交上去的，和它收下的

准入其实一直在工作，只是你没有留意。

有一个办法可以看见它。kubectl 有两种演习，都不会真的创建东西：`--dry-run=client` 只在本地把请求拼好给你看；`--dry-run=server` 会真的发给 API Server，走完前面讲过的所有关卡，只在最后要写进 etcd 的时候停下。两者一比，就是 API Server 替你做了什么：

```console
[lab]$ kubectl run probe --image=notes:v2 --dry-run=client -o json | jq -c '.spec'
{"containers":[{"name":"probe","image":"notes:v2","resources":{}}],"restartPolicy":"Always","dnsPolicy":"ClusterFirst"}
```

```console
[lab]$ kubectl run probe --image=notes:v2 --dry-run=server -o json | jq -c '.spec | {serviceAccountName, priority, preemptionPolicy, tolerations, volumes: [.volumes[].name]}'
{"serviceAccountName":"default","priority":0,"preemptionPolicy":"PreemptLowerPriority","tolerations":[{"key":"node.kubernetes.io/not-ready","operator":"Exists","effect":"NoExecute","tolerationSeconds":300},{"key":"node.kubernetes.io/unreachable","operator":"Exists","effect":"NoExecute","tolerationSeconds":300}],"volumes":["kube-api-access-kpzl9"]}
```

第一段是我写的，只有一个容器。第二段是它收下的，我从里面挑了几项，都是原来没有的。

用哪个 ServiceAccount，是它填的 `default`。认证那一课见过的那个凭据卷，是它加的。还有两条容忍，意思是节点失联以后，Pod 先在上面留 300 秒再赶走，第十部分会用到。

这些改动分别来自几个内置的检查，叫准入插件。API Server 启动时会按次序报出它们的名字：

```console
[lab]$ journalctl -u kac-apiserver-1 -o cat | grep "admission controller(s)" | tail -2
I1225 22:30:15.286715   24152 plugins.go:157] Loaded 14 mutating admission controller(s) successfully in the following order: NamespaceLifecycle,LimitRanger,ServiceAccount,NodeRestriction,TaintNodesByCondition,Priority,DefaultTolerationSeconds,DefaultStorageClass,StorageObjectInUseProtection,RuntimeClass,DefaultIngressClass,PodTopologyLabels,MutatingAdmissionPolicy,MutatingAdmissionWebhook.
I1225 22:30:15.286886   24152 plugins.go:160] Loaded 13 validating admission controller(s) successfully in the following order: LimitRanger,ServiceAccount,PodSecurity,Priority,PersistentVolumeClaimResize,RuntimeClass,CertificateApproval,CertificateSigning,ClusterTrustBundleAttest,CertificateSubjectRestriction,ValidatingAdmissionPolicy,ValidatingAdmissionWebhook,ResourceQuota.
```

它们分成两批。第一批是变更，mutating，可以改请求的内容；第二批是校验，validating，只能说行或不行。

<strong>先全部改完，再开始检查。</strong> 这个次序很要紧，要是边改边查，前面查过的内容后面又被改了，检查就白做了。

有些名字你已经认识。ServiceAccount 就是刚才加凭据卷的那个。上一课不让节点改标签的 NodeRestriction 也在里面。

Priority 负责优先级。优先级是给调度器看的，资源不够的时候，决定谁先谁让位，后面讲调度策略的那一课会细讲。Pod 可以写一个优先级的名字，这个插件去查这个名字对应多少分，查不到就拒绝：

```console
[lab]$ kubectl run probe --image=notes:v2 --dry-run=server --overrides='{"spec":{"priorityClassName":"gold"}}'
Error from server (Forbidden): pods "probe" is forbidden: no PriorityClass with name gold was found
```

再看两批的末尾，都有带 Webhook 字样的插件。它们自己不做检查，专门负责去问别人，这就是留给我们扩展的地方。

## 自己写一道检查

假设公司有一条规矩：每个 Pod 都要带上 `team` 标签，好知道该找谁。大家总是忘，不如让 API Server 自动补上。

要做到这一点，得写一个小小的 HTTPS 服务。API Server 每次要新建 Pod，就来问它一句，它回答该怎么改。这种「事情发生时，由对方来调用你」的服务，叫 Webhook。

下面是全部代码，去掉类型定义，真正干活的只有 `mutate` 一个函数：

```go
// label-injector：API Server 每要新建一个 Pod，就来问它一次；它给没有 team 标签的 Pod 补上一个
package main

import (
	"encoding/json"
	"log"
	"net/http"
)

type review struct {
	APIVersion string    `json:"apiVersion"`
	Kind       string    `json:"kind"`
	Request    *request  `json:"request,omitempty"`
	Response   *response `json:"response,omitempty"`
}
type request struct {
	UID       string `json:"uid"`
	Operation string `json:"operation"`
	Namespace string `json:"namespace"`
	Object    struct {
		Metadata struct {
			GenerateName string            `json:"generateName"`
			Labels       map[string]string `json:"labels"`
		} `json:"metadata"`
	} `json:"object"`
}
type response struct {
	UID       string `json:"uid"`
	Allowed   bool   `json:"allowed"`
	PatchType string `json:"patchType,omitempty"`
	Patch     []byte `json:"patch,omitempty"` // 编码时自动转成 base64
}

func mutate(w http.ResponseWriter, r *http.Request) {
	var in review
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil || in.Request == nil {
		http.Error(w, "need an AdmissionReview", 400)
		return
	}
	req, meta := in.Request, in.Request.Object.Metadata
	out := &response{UID: req.UID, Allowed: true}
	if meta.Labels["team"] == "" { // 已经有了就不动，重复调用也不会改坏
		patch := `[{"op":"add","path":"/metadata/labels/team","value":"notes"}]`
		if meta.Labels == nil {
			patch = `[{"op":"add","path":"/metadata/labels","value":{"team":"notes"}}]`
		}
		out.PatchType, out.Patch = "JSONPatch", []byte(patch)
	}
	log.Printf("%s %s/%s patch=%s", req.Operation, req.Namespace, meta.GenerateName, out.Patch)
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(review{APIVersion: in.APIVersion, Kind: in.Kind, Response: out})
}

func main() {
	http.HandleFunc("/mutate", mutate)
	log.Fatal(http.ListenAndServeTLS(":8443", "/tls/tls.crt", "/tls/tls.key", nil))
}
```

一问一答用的是同一种格式，叫 AdmissionReview，提问时填 `request`，回答时填 `response`。

回答里有四样东西。`uid` 照抄问题里的，好让对方知道答的是哪一个。`allowed` 是准不准。后两样说明要怎么改，用的格式叫 JSON Patch，一条「在这个位置加上这个值」的指令。注意它没有把改好的整个对象交回去，只交改动，这样不会误伤它不认识的字段。

代码里有一处判断，已经有 `team` 标签就什么都不做。为什么要有它，后面会说。

把它做成一个 Deployment，前面放一个 Service，运行在单独的命名空间 `webhook-system` 里。Service 是第六部分讲过的，给一群 Pod 一个不变的名字：

```console
[lab]$ cat cert.sh; bash cert.sh
# 给 label-injector.webhook-system.svc 这个名字签一张服务端证书，存成 Secret
openssl req -newkey rsa:2048 -nodes -keyout tls/tls.key -subj /CN=label-injector -out tls/tls.csr 2>/dev/null
openssl x509 -req -in tls/tls.csr -CA /etc/kubernetes/pki/ca.crt -CAkey /etc/kubernetes/pki/ca.key -CAcreateserial \
  -days 30 -extfile <(echo "subjectAltName=DNS:label-injector.webhook-system.svc") -out tls/tls.crt 2>/dev/null
kubectl -n webhook-system create secret tls label-injector --cert=tls/tls.crt --key=tls/tls.key
secret/label-injector created
[lab]$ kubectl apply -f injector.yaml
deployment.apps/label-injector created
service/label-injector created
[lab]$ kubectl -n webhook-system get pods -o wide
NAME                              READY   STATUS    RESTARTS   AGE   IP               NODE   NOMINATED NODE   READINESS GATES
label-injector-5fbc557898-bxvn9   1/1     Running   0          3s    198.51.100.130   lab    <none>           <none>
```

第一段是给它办证书。API Server 只肯用 HTTPS 去问，因为问题里带着完整的对象，可能是 Secret；回答又能修改对象，不能让人冒名顶替。证书上写的名字，必须是这个 Service 在集群里的名字。

`injector.yaml` 里就是前面学过的一个 Deployment 和一个 Service，Service 开着 443，转到程序监听的 8443，就不全文列出了。Pod 落在 lab 上，因为模拟节点不会真的启动进程，我临时让 lab 自己也当了一台节点，专门运行它。

最后一步，告诉 API Server 什么时候该来问：

```yaml
apiVersion: admissionregistration.k8s.io/v1
kind: MutatingWebhookConfiguration
metadata: {name: label-injector}
webhooks:
- name: team.label-injector.example.com
  rules:
  - {apiGroups: [""], apiVersions: [v1], operations: [CREATE], resources: [pods]}
  namespaceSelector:
    matchLabels: {kubernetes.io/metadata.name: demo}
  clientConfig:
    service: {namespace: webhook-system, name: label-injector, path: /mutate, port: 443}
    caBundle: ...
  failurePolicy: Fail
  timeoutSeconds: 3
  sideEffects: None
  admissionReviewVersions: [v1]
```

逐段看。`rules` 是问什么，只问新建 Pod。`namespaceSelector` 是问哪里，只问 `demo` 这个命名空间里的，`kubernetes.io/metadata.name` 是每个命名空间自带的标签，值就是它的名字。`clientConfig` 是找谁问，`caBundle` 是用来核对对方证书的 CA，太长，略去了。

剩下几个字段先认个脸：`failurePolicy` 是问不到怎么办，`timeoutSeconds` 是最多等几秒，这一课的后半段全是它们的故事。`sideEffects: None` 是一个承诺，说我除了回答问题，不会在别处留下痕迹。有了这个承诺，前面说的演习才敢来问它，否则演习请求会被直接拒绝。

## 扩容一次，被问两回

配置生效了，来扩容。用的是 alice：

```console
[lab]$ kubectl get pods -L team
NAME                     READY   STATUS    RESTARTS   AGE   TEAM
notes-6d66f5b587-dfvxn   1/1     Running   0          11s   
notes-6d66f5b587-fhtmw   1/1     Running   0          11s   
notes-6d66f5b587-hf2gs   1/1     Running   0          11s   
[lab]$ kubectl --context=alice scale deploy/notes --replicas=5
deployment.apps/notes scaled
[lab]$ kubectl get pods -L team
NAME                     READY   STATUS    RESTARTS   AGE   TEAM
notes-6d66f5b587-dfvxn   1/1     Running   0          15s   
notes-6d66f5b587-fhtmw   1/1     Running   0          15s   
notes-6d66f5b587-hf2gs   1/1     Running   0          15s   
notes-6d66f5b587-thgwz   1/1     Running   0          3s    notes
notes-6d66f5b587-vrgpg   1/1     Running   0          3s    notes
[lab]$ kubectl -n webhook-system logs deploy/label-injector
2026/12/25 14:31:17 CREATE demo/notes-6d66f5b587- patch=[{"op":"add","path":"/metadata/labels/team","value":"notes"}]
2026/12/25 14:31:17 CREATE demo/notes-6d66f5b587- patch=[{"op":"add","path":"/metadata/labels/team","value":"notes"}]
```

新来的两个 Pod 带上了标签，原来的三个没有。准入只在写入的那一刻起作用，已经存好的对象，它不会回头去改。

最后是 Webhook 自己的日志，两次提问，正好对应两个新 Pod。名字只有前半截，因为控制器建 Pod 时只给一个前缀，叫 `generateName`，后面的随机字符要等 API Server 补上。容器里的时钟用的是世界标准时间，比 lab 上晚 8 小时，14:31 就是 lab 上的 22:31。

可是请想一想，alice 从头到尾没有创建过 Pod，她只改了一个数字。那么是谁创建的？

是 ReplicaSet 控制器。alice 的请求先过了三道门，写进 etcd；控制器看到份数变了，再以它自己的身份向 API Server 发出两个新建 Pod 的请求，它们也要各自过三道门，这才碰上我们的 Webhook。

演习的时候，它也会被问到。用管理员的身份新建一个 `probe`，本地和服务器各演习一次，最后查一下有没有留下什么：

```console
[lab]$ kubectl run probe --image=notes:v2 --dry-run=client -o yaml | grep -A3 labels
  labels:
    run: probe
  name: probe
spec:
[lab]$ kubectl run probe --image=notes:v2 --dry-run=server -o yaml | grep -A3 labels
  labels:
    run: probe
    team: notes
  name: probe
[lab]$ kubectl get pod probe
Error from server (NotFound): pods "probe" not found
```

只在本地拼出来的，标签只有 `run` 一个；发给服务器走了一趟，就多出了 `team`。而演习结束以后去查，集群里没有 `probe`，什么也没有留下。

我另外接了一个旁听的 Webhook，它只把 API Server 发来的问题存成 `review.json`，一律放行。先把份数恢复成 3，再看 alice 扩容时，API Server 会怎样描述这件事：

```console
[lab]$ kubectl --context=alice scale deploy/notes --replicas=4 --dry-run=server
deployment.apps/notes scaled (server dry run)
[lab]$ jq '{apiVersion, kind, request: (.request | {uid, resource, subResource, operation, name, namespace, userInfo: {username: .userInfo.username, groups: .userInfo.groups}, object: {spec: .object.spec}, oldObject: {spec: .oldObject.spec}, dryRun})}' review.json
{
  "apiVersion": "admission.k8s.io/v1",
  "kind": "AdmissionReview",
  "request": {
    "uid": "692c8b1f-f25b-4d86-8a3d-9cf0fe0cb418",
    "resource": {
      "group": "apps",
      "version": "v1",
      "resource": "deployments"
    },
    "subResource": "scale",
    "operation": "UPDATE",
    "name": "notes",
    "namespace": "demo",
    "userInfo": {
      "username": "alice",
      "groups": [
        "dev",
        "system:authenticated"
      ]
    },
    "object": {
      "spec": {
        "replicas": 4
      }
    },
    "oldObject": {
      "spec": {
        "replicas": 3
      }
    },
    "dryRun": true
  }
}
```

这就是一份真实的问题，我只留了主要的字段。谁，alice，属于 dev 组。对什么，`deployments` 的 `scale`。改之前是 3，改之后是 4，新旧两份都在。

`operation` 写的是 `UPDATE`，可前两课明明看到，kubectl 发出的是 PATCH。准入不照搬 HTTP 方法，它只分四种：`CREATE`、`UPDATE`、`DELETE`，还有 `kubectl exec` 这类连接用的 `CONNECT`。改一个已有的对象，整个替换也好，只改一部分也好，到这里都算 `UPDATE`，交过来的也都是改好以后的样子。

和上一课那几个空比一比，准入多看到的就是 `object` 和 `oldObject`。有了它们，才谈得上判断数字合不合理。

再看新建一个 Pod 的时候，旁听到的是什么。这次是我用管理员的身份演习新建 `probe`：

```console
[lab]$ kubectl run probe --image=notes:v2 --dry-run=server >/dev/null
[lab]$ jq -c '.request | {operation, resource: .resource.resource, user: .userInfo.username, labels: .object.metadata.labels, oldObject}' review.json
{"operation":"CREATE","resource":"pods","user":"kubernetes-admin","labels":{"run":"probe","team":"notes"},"oldObject":null}
```

标签里已经有 `team` 了。旁听的那个注册的是校验类，排在变更后面，所以看到的是改过之后的样子。

如果有好几个变更类的 Webhook，它们会一个接一个地问，后面的看得到前面改过的结果。万一后面的又改了点什么，前面的还可以要求再被问一遍。所以同一个对象可能被你的服务处理两次，写的时候要保证处理两次和处理一次结果相同。代码里那个「已经有了就不动」，就是干这个的。

校验类的则是同时去问，互不影响，有一个说不行就不行。

## 它停了，会怎样

现在到了最要紧的部分。写 Webhook 不难，难的是想清楚它坏掉的时候会发生什么。

把它缩成 0 份，然后删掉一个 notes 的 Pod，看看补不补得回来：

```console
[lab]$ kubectl -n webhook-system scale deploy/label-injector --replicas=0
deployment.apps/label-injector scaled
[lab]$ kubectl get pods -L team
NAME                     READY   STATUS    RESTARTS   AGE   TEAM
notes-6d66f5b587-dfvxn   1/1     Running   0          49s   
notes-6d66f5b587-fhtmw   1/1     Running   0          49s   
notes-6d66f5b587-hf2gs   1/1     Running   0          49s   
[lab]$ kubectl delete pod/notes-6d66f5b587-dfvxn
pod "notes-6d66f5b587-dfvxn" deleted from demo namespace
[lab]$ kubectl get deploy notes; kubectl get pods
NAME    READY   UP-TO-DATE   AVAILABLE   AGE
notes   2/3     2            2           54s
NAME                     READY   STATUS    RESTARTS   AGE
notes-6d66f5b587-fhtmw   1/1     Running   0          54s
notes-6d66f5b587-hf2gs   1/1     Running   0          54s
[lab]$ kubectl get events --field-selector reason=FailedCreate -o custom-columns=COUNT:.count,OBJECT:.involvedObject.name,MESSAGE:.message
COUNT   OBJECT             MESSAGE
11      notes-6d66f5b587   Error creating: Internal error occurred: failed calling webhook "team.label-injector.example.com": failed to call webhook: Post "https://label-injector.webhook-system.svc:443/mutate?timeout=3s": no endpoints available for service "label-injector"
```

没有补回来，一直停在 2 份。原因写在事件里，而且五秒里已经失败了 11 次：调用 Webhook 失败，那个 Service 后面一个 Pod 都没有。

notes 本身没有任何问题，节点也好好的，仅仅因为一个给人贴标签的小服务不在了，副本就补不上了。这时如果有一台机器坏掉，上面的 Pod 全都没法在别处重建。

这是 `failurePolicy: Fail` 的结果，问不到，就当作不行。它也是不写这个字段时的默认值。改成另一种再看：

```console
[lab]$ kubectl patch mutatingwebhookconfiguration label-injector --type=json -p '[{"op":"replace","path":"/webhooks/0/failurePolicy","value":"Ignore"}]'
mutatingwebhookconfiguration.admissionregistration.k8s.io/label-injector patched
[lab]$ kubectl run probe --image=notes:v2 --dry-run=server -o json | jq -c .metadata.labels
{"run":"probe"}
[lab]$ sleep 20; kubectl get pods -L team
NAME                     READY   STATUS    RESTARTS   AGE   TEAM
notes-6d66f5b587-cpzvl   1/1     Running   0          18s   
notes-6d66f5b587-fhtmw   1/1     Running   0          77s   
notes-6d66f5b587-hf2gs   1/1     Running   0          77s   
```

`Ignore` 是问不到就算了，放行。新的 Pod 补上了，只是没有标签。

怎么选？要看这道检查是用来做什么的。如果是安全方面的，比如禁止特权容器，漏过去一个就可能出事，那就该用 Fail，同时必须把 Webhook 部署成多份，当作关键服务来养。如果只是贴标签、补默认值，漏掉几个事后能补，就用 Ignore。

还有一种坏法比停掉更难受。我把它恢复到一份，然后让进程停住不动，端口还开着，只是永远不回答。25268 是 Webhook 进程在 lab 上的编号：

```console
[lab]$ kill -STOP 25268        # 让 Webhook 进程停住不动，端口还开着
[lab]$ time kubectl run probe --image=notes:v2 --dry-run=server -o json | jq -c .metadata.labels
{"run":"probe"}

real	0m3.090s
user	0m0.089s
sys	0m0.015s
[lab]$ kubectl patch mutatingwebhookconfiguration label-injector --type=json -p '[{"op":"replace","path":"/webhooks/0/failurePolicy","value":"Fail"}]'
mutatingwebhookconfiguration.admissionregistration.k8s.io/label-injector patched
[lab]$ time kubectl run probe --image=notes:v2 --dry-run=server -o json
Error from server (InternalError): Internal error occurred: failed calling webhook "team.label-injector.example.com": failed to call webhook: Post "https://label-injector.webhook-system.svc:443/mutate?timeout=3s": context deadline exceeded

real	0m3.087s
user	0m0.079s
sys	0m0.016s
```

两次都等了 3 秒多，正好是配置里写的 `timeoutSeconds`。用 Ignore 的那次最后放行了，用 Fail 的那次报错，`context deadline exceeded`，超时了。

3 秒看着不长，可是每新建一个 Pod 都要多等 3 秒。不写这个字段，默认是等 10 秒。如果你有三个这样的 Webhook，它们又是一个接一个问的，时间还要加起来。控制器忙着等，别的事也就耽搁了。所以超时要设得短，服务本身要快，不要在里面再去调用别的慢服务。

几种坏法放在一张图里比一比。先把 Webhook 依次点成「停掉」和「卡住」，每种都切换一下 `Fail` 和 `Ignore`，看 Pod 建成了没有，标签在不在，多等了几秒：

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/api-admission)

## 把自己锁在门外

最后是一个真实发生过很多次的事故。我先让停住的进程继续运行，把配置换回最初的 `hook.yaml`，再来重演一遍。

有人觉得只管 `demo` 不够，应该所有命名空间都贴标签，于是删掉了 `namespaceSelector`：

```console
[lab]$ diff hook.yaml wide.yaml
8,9d7
<   namespaceSelector:
<     matchLabels: {kubernetes.io/metadata.name: demo}
[lab]$ kubectl apply -f wide.yaml
mutatingwebhookconfiguration.admissionregistration.k8s.io/label-injector configured
[lab]$ kubectl -n webhook-system get pods
NAME                              READY   STATUS    RESTARTS   AGE
label-injector-5df7d6fc47-8ldr4   1/1     Running   0          37s
```

一切正常，因为这时 Webhook 还在运行。隐患要等到它的 Pod 因为任何原因没了的那一刻，才会显现出来，比如机器重启。我直接删掉它：

```console
[lab]$ kubectl -n webhook-system delete pod/label-injector-5df7d6fc47-8ldr4
pod "label-injector-5df7d6fc47-8ldr4" deleted from webhook-system namespace
[lab]$ kubectl -n webhook-system get deploy,pods
NAME                             READY   UP-TO-DATE   AVAILABLE   AGE
deployment.apps/label-injector   0/1     0            0           3m8s
[lab]$ kubectl -n webhook-system get events --field-selector reason=FailedCreate -o custom-columns=OBJECT:.involvedObject.name,MESSAGE:.message | tail -1
label-injector-5fbc557898   Error creating: Internal error occurred: failed calling webhook "team.label-injector.example.com": failed to call webhook: Post "https://label-injector.webhook-system.svc:443/mutate?timeout=3s": no endpoints available for service "label-injector"
[lab]$ kubectl -n default run anything --image=notes:v2
Error from server (InternalError): Internal error occurred: failed calling webhook "team.label-injector.example.com": failed to call webhook: Post "https://label-injector.webhook-system.svc:443/mutate?timeout=3s": no endpoints available for service "label-injector"
[lab]$ kubectl -n webhook-system rollout restart deploy/label-injector; sleep 5; kubectl -n webhook-system get pods
deployment.apps/label-injector restarted
No resources found in webhook-system namespace.
```

看事件里的那句话，是 `label-injector` 自己创建不出来。

要新建 Webhook 的 Pod，得先问 Webhook 同不同意；而 Webhook 不在，没有人能回答。它需要自己先活着，才能让自己活过来。于是整个集群里，一个新 Pod 都建不出来，重启这个 Deployment 也没有用。

怎么解开？要绕过它，就得动那份配置。那么修改配置的请求，会不会也被它拦住？

不会，这一点 API Server 早就想到了。凡是针对准入配置自身的请求，一律不去问 Webhook，源码里专门有这么一段判断：

`staging/src/k8s.io/apiserver/pkg/admission/plugin/webhook/predicates/rules/rules.go:121-129`（Kubernetes v1.34.10）

```go
func IsExemptAdmissionConfigurationResource(attr admission.Attributes) bool {
	gvk := attr.GetKind()
	if gvk.Group == "admissionregistration.k8s.io" {
		if gvk.Kind == "ValidatingWebhookConfiguration" || gvk.Kind == "MutatingWebhookConfiguration" || gvk.Kind == "ValidatingAdmissionPolicy" || gvk.Kind == "ValidatingAdmissionPolicyBinding" || gvk.Kind == "MutatingAdmissionPolicy" || gvk.Kind == "MutatingAdmissionPolicyBinding" {
			return true
		}
	}
	return false
}
```

所以永远可以删掉它：

```console
[lab]$ date +%T; kubectl delete mutatingwebhookconfiguration label-injector
22:34:24
mutatingwebhookconfiguration.admissionregistration.k8s.io "label-injector" deleted
[lab]$ sleep 25; kubectl -n webhook-system get pods; date +%T
NAME                              READY   STATUS    RESTARTS   AGE
label-injector-5d8bcc9855-c8n7t   1/1     Running   0          20s
22:34:49
```

删掉配置，几秒之后控制器重试成功，Pod 自己就回来了。

接着要把配置改对再装回去。关键是把它自己所在的命名空间排除在外：

```console
[lab]$ diff wide.yaml safe.yaml
7a8,10
>   namespaceSelector:
>     matchExpressions:
>     - {key: kubernetes.io/metadata.name, operator: NotIn, values: [webhook-system, kube-system]}
[lab]$ kubectl apply -f safe.yaml
mutatingwebhookconfiguration.admissionregistration.k8s.io/label-injector created
[lab]$ kubectl -n webhook-system delete pod/label-injector-5d8bcc9855-c8n7t; sleep 4; kubectl -n webhook-system get pods
pod "label-injector-5d8bcc9855-c8n7t" deleted from webhook-system namespace
NAME                              READY   STATUS    RESTARTS   AGE
label-injector-5d8bcc9855-49b4h   1/1     Running   0          5s
```

再删一次它的 Pod，4 秒就补回来了。`kube-system` 也要一起排除，集群自己的网络插件、DNS 都住在那里，它们要是起不来，Webhook 也不可能起得来。

<strong>写任何一个 Webhook 之前，先问一句：它停掉的时候，能不能靠自己重新起来？</strong>

## 不用另起一个服务

回到开头的问题，alice 要是把份数改成一万呢？为了检查一个数字，要写程序、办证书、部署、保证它不停，未免太重了。

有一种更轻的办法，把规则直接写给 API Server，由它在自己的进程里计算，不用去问任何人。规则用一种叫 CEL 的小语言来写，它只能算表达式，写不出死循环，计算量也有上限。这种对象叫 ValidatingAdmissionPolicy，从 1.30 版起正式可用：

```yaml
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicy
metadata: {name: replica-limit}
spec:
  failurePolicy: Fail
  matchConstraints:
    resourceRules:
    - {apiGroups: [apps], apiVersions: [v1], operations: [CREATE, UPDATE], resources: [deployments]}
  validations:
  - expression: object.spec.replicas <= 10
    messageExpression: "'最多 10 份，你要的是 ' + string(object.spec.replicas)"
---
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicyBinding
metadata: {name: replica-limit-demo}
spec:
  policyName: replica-limit
  validationActions: [Deny]
  matchResources:
    namespaceSelector:
      matchLabels: {kubernetes.io/metadata.name: demo}
```

它也分成两半，和角色与绑定很像。上半是规矩：部署的份数不能超过 10，超过就说一句话。下半是在哪里执行：`demo` 命名空间，违反了就拒绝。

我用管理员的身份先试，再让 alice 试：

```console
[lab]$ kubectl patch deploy notes -p '{"spec":{"replicas":100}}'
The deployments "notes" is invalid: : ValidatingAdmissionPolicy 'replica-limit' with binding 'replica-limit-demo' denied request: 最多 10 份，你要的是 100
[lab]$ kubectl --context=alice scale deploy/notes --replicas=100
deployment.apps/notes scaled
[lab]$ kubectl get deploy notes
NAME    READY   UP-TO-DATE   AVAILABLE   AGE
notes   3/100   3            3           2m41s
```

管理员被拦住了，这很好，准入对谁都一样。可是 alice 居然成功了，100 份。

问题出在哪里？看看她用的命令。管理员那条是改 `deployments`，alice 的 `scale` 改的是 `deployments/scale`。上一课刚说过，它们是两种资源。规矩里只写了前一种，后一种就从旁边溜过去了。

把子资源也写上，先恢复成 3 份，再试：

```console
[lab]$ sed -i 's#resources: \[deployments\]#resources: [deployments, deployments/scale]#' limit.yaml; grep resources: limit.yaml; kubectl apply -f limit.yaml
    - {apiGroups: [apps], apiVersions: [v1], operations: [CREATE, UPDATE], resources: [deployments, deployments/scale]}
validatingadmissionpolicy.admissionregistration.k8s.io/replica-limit configured
validatingadmissionpolicybinding.admissionregistration.k8s.io/replica-limit-demo unchanged
[lab]$ kubectl --context=alice scale deploy/notes --replicas=100
The deployments "notes" is invalid: : ValidatingAdmissionPolicy 'replica-limit' with binding 'replica-limit-demo' denied request: 最多 10 份，你要的是 100
[lab]$ kubectl --context=alice scale deploy/notes --replicas=4
deployment.apps/notes scaled
```

这回 100 份被拒绝，4 份通过。

所以写准入规则，一定要想一想，同一件事有几条路可以走。拿真实的命令挨个去试，比盯着 YAML 看可靠。

新规矩也不必一上来就动真格。把执行方式从拒绝改成提醒，只警告、记进审计日志，先看几天会碰到谁：

```console
[lab]$ kubectl patch validatingadmissionpolicybinding replica-limit-demo --type=merge -p '{"spec":{"validationActions":["Warn","Audit"]}}'
validatingadmissionpolicybinding.admissionregistration.k8s.io/replica-limit-demo patched
[lab]$ kubectl --context=alice scale deploy/notes --replicas=11
Warning: Validation failed for ValidatingAdmissionPolicy 'replica-limit' with binding 'replica-limit-demo': 最多 10 份，你要的是 11
deployment.apps/notes scaled
```

那么 Webhook 是不是就用不着了？要查外部系统、要做复杂计算的时候，还得靠它。能用一条表达式说清楚的，都应该优先用这种办法，它少了一个会坏的东西。

先猜一下：集群里有一个校验类的 Webhook，failurePolicy 是 Fail，管所有命名空间的 Pod 新建。现在它挂了。哪些事还能正常做？

1. 什么都做不了，API Server 已经不可用
2. 已经在运行的 Pod 照常服务，查询、删除、修改 Service 也都正常，只是建不出新的 Pod
3. 只有管理员能建 Pod，其他人不行

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

准入只拦规则里写明的那种写入，这里是新建 Pod。读请求不经过准入，别的写入不在它的规则里。已经运行的进程和 API Server 没有关系，第五部分停掉 API Server 时验证过。准入不认人，管理员也一样会被拦住。危险在于，它挂着的时候坏掉的 Pod 都补不回来。

</details>

## 总结

三道门里，只有准入看得到请求的全部内容。它先改后查，内置的插件之外，可以用 Webhook 接上自己的程序，也可以写一条表达式让 API Server 自己算。

Webhook 是接在写入路径上的，它停了，被它管着的写入就跟着停。选 Fail 还是 Ignore，等多久，管哪些命名空间，都要先想好它坏掉的那一天。真的锁住了，记得那份配置总是可以删的。

三道门都过了，alice 的请求终于可以存下来了。第五部分说过，整个集群的状态都放在 etcd 里，而且只有 API Server 能碰它。

那么 etcd 自己呢？它也只是跑在机器上的程序。放它的那台机器要是坏了，整个集群的记忆是不是就没了？多放几台，每台存一份，听起来很简单，可是它们之间怎样保证存的是同一份？这个问题看着不起眼，却是分布式系统里最有名的难题之一。下一课我们慢慢来讲。

## 换个地方想一想

团队装了一个第三方的安全 Webhook，升级集群时节点逐台重启，重启到一半，发现所有新 Pod 都建不出来，报错是调用 Webhook 失败，没有可用的后端。应该先怎么恢复？

1. 重启 API Server，让它重新加载准入插件
2. 先删掉或者临时改成 Ignore 那份 Webhook 配置，让 Pod 能建出来，等 Webhook 恢复后再装回去，并检查它有没有排除自己的命名空间
3. 给建 Pod 的人加上管理员权限

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

这是典型的自锁，Webhook 的 Pod 自己也被拦在门外。准入配置不受 Webhook 管辖，总是可以修改或删除。先解开，再补救，最后把它自己的命名空间和 kube-system 排除掉，并部署多份分散在不同节点上。重启 API Server 只会重新读到同一份配置。

</details>

## 来源

2026-12-25 实测。Kubernetes v1.34.10，与前两课同一套独立控制面。notes 的 Pod 放在 kwok 模拟的节点上，Webhook 以真实的 Pod 运行在 lab 这台机器上，由 API Server 直接连到 Pod 地址。开头的演习、插件名单和优先级三个小实验在 Webhook 实验之后采集，与它互不影响，按讲解次序排在前面；其中服务器演习那一条，原命令前面还连着一次查询，文中只留了演习这一半。源码引自 Kubernetes v1.34.10。

- [Admission Control in Kubernetes](<https://v1-34.docs.kubernetes.io/docs/reference/access-authn-authz/admission-controllers/>)：两个阶段与内置插件的作用
- [Dynamic Admission Control](<https://v1-34.docs.kubernetes.io/docs/reference/access-authn-authz/extensible-admission-controllers/>)：AdmissionReview 的格式、failurePolicy、超时、重复调用与副作用
- [Admission Webhook Good Practices](<https://v1-34.docs.kubernetes.io/docs/concepts/cluster-administration/admission-webhooks-good-practices/>)：避免自锁、排除系统命名空间、超时要短
- [Validating Admission Policy](<https://v1-34.docs.kubernetes.io/docs/reference/access-authn-authz/validating-admission-policy/>)：策略与绑定的写法、执行方式
- [Common Expression Language in Kubernetes](<https://v1-34.docs.kubernetes.io/docs/reference/using-api/cel/>)：CEL 能做什么、计算量限制
- [Kubernetes v1.34.10 webhook/mutating/dispatcher.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/staging/src/k8s.io/apiserver/pkg/admission/plugin/webhook/mutating/dispatcher.go#L105-L232>)：变更类逐个调用，问不到时按策略放行或拒绝
- [Kubernetes v1.34.10 webhook/validating/dispatcher.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/staging/src/k8s.io/apiserver/pkg/admission/plugin/webhook/validating/dispatcher.go#L126-L136>)：校验类同时调用
- [Kubernetes v1.34.10 admissionregistration/v1/types.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/staging/src/k8s.io/api/admissionregistration/v1/types.go#L1045-L1051>)：超时默认 10 秒

## 相关的值班

- [新租户刚上线，生产写入就开始大面积 503](priority-chain.md)

上一篇：[鉴权：给 alice 刚好够用的权限](api-rbac.md) · 下一篇：[Raft：几台机器怎样对一件事达成一致](raft.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
