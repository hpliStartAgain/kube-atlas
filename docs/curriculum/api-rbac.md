# 鉴权：给 alice 刚好够用的权限

第八部分 控制面与节点深潜

API Server 已经认出了 alice，却不让她扩容。直接给管理员权限当然最省事，可是那样她也能删掉整个集群。这一课从一句拒绝的报错出发，一项一项地把权限加到刚好能扩容为止。

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/api-rbac) · 约 25 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

上一课结束时，alice 站在第二道门前。API Server 很清楚她是谁，却连看一眼 notes 都不让。

这一道门叫鉴权，它回答的问题是：这个人能不能做这件事。

最省事的办法是给她管理员权限，一劳永逸。很多团队也确实是这么做的，直到有一天谁在错误的窗口里敲了一条删除命令。这一课我们试试另一条路，从零开始，缺什么补什么，看看「给 notes 扩容」这一件事到底需要多少权限。

## 把那句拒绝读完整

先把拒绝的原文拿出来看。kubectl 只打印了一句话，用 curl 直接去问，能看到完整的回答。这里换成删除，用的还是 alice 的证书：

```console
[lab]$ curl -s --cacert /etc/kubernetes/pki/ca.crt --cert alice.crt --key alice.key -X DELETE https://192.0.2.14:6443/apis/apps/v1/namespaces/demo/deployments/notes
{
  "kind": "Status",
  "apiVersion": "v1",
  "metadata": {},
  "status": "Failure",
  "message": "deployments.apps \"notes\" is forbidden: User \"alice\" cannot delete resource \"deployments\" in API group \"apps\" in the namespace \"demo\"",
  "reason": "Forbidden",
  "details": {
    "name": "notes",
    "group": "apps",
    "kind": "deployments"
  },
  "code": 403
}
```

错误码是 403，Forbidden。关键都在 `message` 那一句里，它其实是把几个空填进了一个固定的句子。

谁：User "alice"。做什么动作：delete。对什么资源：deployments。属于哪个组：apps。在哪个命名空间：demo。最前面还有具体的名字，notes。

这几个空就是鉴权要看的全部信息，叫作请求的属性。请求里的其他内容，比如你想把份数改成几、镜像换成什么，鉴权一概不看。这一点请记住，它决定了为什么后面还需要第三道门。

动作一栏的词也要认识一下，它们和 HTTP 方法不是一回事。读一个对象叫 `get`，列出一批叫 `list`，盯着变化叫 `watch`，新建是 `create`，整个替换是 `update`，改其中一部分是 `patch`，删除是 `delete`。

访问的如果不是某种资源，比如 `/metrics` 这样的普通地址，句子就短一些：

```console
[lab]$ kubectl --context=alice get --raw /metrics 2>&1 | head -2
Error from server (Forbidden): forbidden: User "alice" cannot get path "/metrics"
```

只有谁、什么动作、哪个路径。

## 缺什么，补什么

现在开始补。先回想 alice 执行扩容时收到的第一句拒绝：

```console
[lab]$ kubectl --context=alice scale deploy/notes --replicas=4
error: no objects passed to scale deployments.apps "notes" is forbidden: User "alice" cannot get resource "deployments" in API group "apps" in the namespace "demo"
```

缺的是对 deployments 的 `get`。照着报错写一份权限：

```console
[lab]$ cat role.yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata: {name: notes-scaler, namespace: demo}
rules:
- apiGroups: [apps]
  resources: [deployments]
  resourceNames: [notes]
  verbs: [get]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata: {name: dev-scales-notes, namespace: demo}
subjects:
- {apiGroup: rbac.authorization.k8s.io, kind: Group, name: dev}
roleRef: {apiGroup: rbac.authorization.k8s.io, kind: Role, name: notes-scaler}
[lab]$ kubectl apply -f role.yaml
role.rbac.authorization.k8s.io/notes-scaler created
rolebinding.rbac.authorization.k8s.io/dev-scales-notes created
```

文件里是两个对象。上面一个叫 Role，角色，它只是一张清单，写着能对什么做什么：apps 组的 deployments，只限名字叫 notes 的那一个，动作只有 get。清单本身不提任何人。

下面一个叫 RoleBinding，把角色和人连起来。`subjects` 是主体，也就是发给谁，这里写的是 dev 组，alice 证书上的 `O=dev` 就派上用场了。以后组里来了新人，不用再改这里。

这套办法叫 RBAC，基于角色的访问控制。再试一次：

```console
[lab]$ kubectl --context=alice scale deploy/notes --replicas=4
Error from server (Forbidden): deployments.apps "notes" is forbidden: User "alice" cannot patch resource "deployments/scale" in API group "apps" in the namespace "demo"
```

往前走了一步，换了一句拒绝。上一课用 `-v=6` 看过，扩容会发出两个请求，第一个 GET 已经通过，第二个是对 `deployments/scale` 的 PATCH。那就把它也加上：

```console
[lab]$ diff role.yaml role2.yaml
8a9,12
> - apiGroups: [apps]
>   resources: [deployments/scale]
>   resourceNames: [notes]
>   verbs: [patch]
[lab]$ kubectl apply -f role2.yaml
role.rbac.authorization.k8s.io/notes-scaler configured
rolebinding.rbac.authorization.k8s.io/dev-scales-notes unchanged
[lab]$ kubectl --context=alice scale deploy/notes --replicas=4
deployment.apps/notes scaled
[lab]$ kubectl get deploy notes
NAME    READY   UP-TO-DATE   AVAILABLE   AGE
notes   0/4     4            0           3m6s
```

成功了。两条规则，这就是「给 notes 扩容」需要的全部。READY 是 0 和权限无关，上一课改认证配置时我重启过 API Server，节点有一阵没能上报，上面的 Pod 就都被记成了未就绪。

请注意 `deployments` 和 `deployments/scale` 是两种不同的资源。后一个地址只能改份数，所以把它单独放出来，alice 就只能动份数。从这里你也能看出，把扩容做成子资源有多方便。

她能做的到此为止，换别的都不行：

```console
[lab]$ kubectl --context=alice delete deploy notes
Error from server (Forbidden): deployments.apps "notes" is forbidden: User "alice" cannot delete resource "deployments" in API group "apps" in the namespace "demo"
[lab]$ kubectl --context=alice set image deploy/notes notes=notes:v3
error: failed to patch image update to pod template: deployments.apps "notes" is forbidden: User "alice" cannot patch resource "deployments" in API group "apps" in the namespace "demo"
[lab]$ kubectl --context=alice get deploy
Error from server (Forbidden): deployments.apps is forbidden: User "alice" cannot list resource "deployments" in API group "apps" in the namespace "demo"
[lab]$ kubectl --context=alice -n default scale deploy/notes --replicas=4
error: no objects passed to scale deployments.apps "notes" is forbidden: User "alice" cannot get resource "deployments" in API group "apps" in the namespace "default"
```

删除、换镜像、去别的命名空间，都被拒绝。第三条更值得留意，她能读 notes，却不能列出 deployments，因为 `list` 是另一个动作，而且列一批东西的时候，请求里没有名字，`resourceNames` 限定的名字就对不上。

顺着报错去补，是写最小权限最可靠的办法，比凭记忆去猜要准得多。

## 几张清单叠在一起，只会越来越多

角色和绑定各有两种，一种属于某个命名空间，一种属于整个集群。组合起来有三种常见的用法：

| 清单 | 绑定 | 效果 |
| --- | --- | --- |
| Role | RoleBinding | 在这一个命名空间里，能做清单上的事 |
| ClusterRole | RoleBinding | 清单写在集群这一级，大家共用，权力仍只限于绑定所在的命名空间 |
| ClusterRole | ClusterRoleBinding | 在所有命名空间里都能做，也能操作节点这类不属于任何命名空间的对象 |

第二种最容易被忽略，也最好用。一份「开发人员该有的权限」只写一次，每个团队的命名空间里各放一个绑定就行。

那么一个请求来了，它是怎么判断的？看看源码里的顺序，我只留下骨架：

`pkg/registry/rbac/validation/rule.go:186-229`（Kubernetes v1.34.10）

```go
		for _, clusterRoleBinding := range clusterRoleBindings {
			subjectIndex, applies := appliesTo(user, clusterRoleBinding.Subjects, "")
...
			for i := range rules {
				if !visitor(sourceDescriber, &rules[i], nil) {
					return
				}
			}
		}
	}

	if len(namespace) > 0 {
...
			for _, roleBinding := range roleBindings {
				subjectIndex, applies := appliesTo(user, roleBinding.Subjects, namespace)
...
				for i := range rules {
```

两个循环一前一后。先把所有集群级的绑定过一遍，看哪些写了这个人或者他的组；请求要是落在某个命名空间里，再把那里的绑定过一遍。每找到一个，就把对应清单上的规则一条条拿来比，只要有一条对得上，立刻放行。

整个过程里没有「禁止」这个动作。<strong>RBAC 只能写允许，不能写不许，几份权限加在一起，取的是并集。</strong>

这带来一个实际的后果。你没法给某个人写一条「除了这个都可以」。如果有人权限过大，去加一条规则收紧是没有用的，得找到是哪个绑定给多了，把它删掉。

在图里试一试。先换几种动作，看它们都被拒绝；再点下面的规则，把它们一条条加进来，看哪些动作放行了。图里的组都是 `apps`，命名空间都是 `demo`：

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/api-rbac)

## 动手之前，先问一声

权限写好以后，怎么知道对不对？总不能每次都真的去删一下试试。

API Server 可以只判断、不执行，命令是 `kubectl auth can-i`。管理员还可以替别人问：

```console
[lab]$ kubectl auth can-i patch deployments/notes --subresource=scale --as=alice --as-group=dev
yes
[lab]$ kubectl auth can-i patch deployments/notes --as=alice --as-group=dev
no
```

第一条是改份数，可以。第二条是改整个 deployment，不行。

这里的 `--as` 不只能用来提问，它是一个通用的功能，叫冒充。管理员以自己的身份通过认证以后，可以要求 API Server 把接下来的请求当作另一个人发出的。上一课那条处理链里，「冒充」单独占一环，位置在鉴权之前，正是为了让后面的鉴权按被冒充的人来算。

用它排查问题很方便，但有一个坑：

```console
[lab]$ kubectl --as=alice auth whoami
ATTRIBUTE   VALUE
Username    alice
Groups      [system:authenticated]
[lab]$ kubectl --as=alice --as-group=dev auth whoami
ATTRIBUTE   VALUE
Username    alice
Groups      [dev system:authenticated]
```

只写 `--as=alice`，她就不在 dev 组里。因为组是证书上写着的，API Server 并没有一份名单可以查到 alice 属于哪些组，你不说，它就不知道。我们的权限恰好是发给组的，忘了写 `--as-group`，就会得出一个错误的结论。

冒充当然也要有权限，动作叫 `impersonate`，alice 自己试一下就知道了：

```console
[lab]$ kubectl --context=alice get pods --as=system:admin
Error from server (Forbidden): users "system:admin" is forbidden: User "alice" cannot impersonate resource "users" in API group "" at the cluster scope
```

谁拿到了这个权限，就等于拿到了他能冒充的那个人的全部权限，所以它和管理员权限一样要紧。

## 不能给出自己没有的东西

现在设想一个更微妙的场面。团队大了，我不想事事经手，于是让 dev 组自己管理 `demo` 里的角色和绑定：

```console
[lab]$ kubectl create role role-admin --verb=create,update,patch,get --resource=roles.rbac.authorization.k8s.io,rolebindings.rbac.authorization.k8s.io
role.rbac.authorization.k8s.io/role-admin created
[lab]$ kubectl create rolebinding dev-role-admin --role=role-admin --group=dev
rolebinding.rbac.authorization.k8s.io/dev-role-admin created
```

看出问题了吗？alice 现在可以创建角色了。那她能不能写一个「可以读所有密码」的角色，再把它绑给自己？

```console
[lab]$ kubectl --context=alice create role all-secrets --verb=get --resource=secrets
Error from server (Forbidden): roles.rbac.authorization.k8s.io "all-secrets" is forbidden: user "alice" (groups=["dev" "system:authenticated"]) is attempting to grant RBAC permissions not currently held:
{APIGroups:[""], Resources:["secrets"], Verbs:["get"]}
[lab]$ kubectl --context=alice create rolebinding me-admin --clusterrole=cluster-admin --user=alice 2>&1 | cut -c1-420
error: failed to create rolebinding: rolebindings.rbac.authorization.k8s.io "me-admin" is forbidden: user "alice" (groups=["dev" "system:authenticated"]) is attempting to grant RBAC permissions not currently held:
{APIGroups:["*"], Resources:["*"], Verbs:["*"]}
{NonResourceURLs:["*"], Verbs:["*"]}
[lab]$ kubectl --context=alice create role scale-again --verb=patch --resource=deployments/scale --resource-name=notes
role.rbac.authorization.k8s.io/scale-again created
```

前两次都失败了，理由写得很明白：你在试图授予自己并不拥有的权限。第三次，她把自己已经有的「扩容 notes」写成一个新角色，就没有问题。

这一步检查不在鉴权那道门里，在保存角色的代码里。API Server 把新清单上的每一条，拿去和她自己的权限比，多出来的就拒绝。

真要允许某个人越过这条规矩，得专门给他两个动作：对角色的 `escalate`，允许写出超过自己的清单；对角色的 `bind`，允许把超过自己的角色绑给别人。看到有人申请这两个动作，要当成申请管理员来对待。

可是还有一些权限，看上去平平无奇，实际上也能拐着弯变大，这条检查拦不住。最典型的是创建 Pod。一个人就算不能读 Secret，只要能在这个命名空间里建 Pod，就可以写一个把那个 Secret 挂进去的 Pod，再从里面读出来；也可以让 Pod 使用这个命名空间里任何一个 ServiceAccount，得到它的权限。

所以命名空间是很重要的一条界线。不该互相看见的东西，要放进不同的命名空间，指望在同一个命名空间里靠权限分清楚，很难做到。

## 每台节点也只该看见自己的东西

除了人和 Pod，还有一类客户端也在不停地访问 API Server，就是每台节点上的 kubelet。

它需要读 Secret，否则没法给 Pod 准备密码。可是如果让所有 kubelet 都能读所有 Secret，那么攻破任何一台节点，就等于拿到了全集群的密码。它只需要自己那台机器上的 Pod 用到的那几个。

这个要求用 RBAC 写不出来，因为「自己机器上的 Pod 用到了哪些」随时在变。所以 API Server 里有一个专门为节点准备的鉴权器。我用管理员手里的 CA 签了一张 fake-1 的证书，放进 kubeconfig，带上 `--context=fake-1` 就是以那台节点上 kubelet 的身份在说话。再以管理员身份建两个 Secret 来试它：

```console
[lab]$ kubectl --context=fake-1 auth whoami | cut -c1-90
ATTRIBUTE                                           VALUE
Username                                            system:node:fake-1
Groups                                              [system:nodes system:authenticated]
Extra: authentication.kubernetes.io/credential-id   [X509SHA256=621a30388b600595fdec37dc2e
[lab]$ kubectl create secret generic db-pass --from-literal=value=placeholder; kubectl create secret generic other --from-literal=value=placeholder
secret/db-pass created
secret/other created
[lab]$ kubectl --context=fake-1 get secret db-pass
Error from server (Forbidden): secrets "db-pass" is forbidden: User "system:node:fake-1" cannot get resource "secrets" in API group "" in the namespace "demo": no relationship found between node 'fake-1' and this object
```

被拒绝了，最后半句是新的：这台节点和这个对象之间没有关系。

那就让它们产生关系。建一个 Pod，直接指定放在 fake-1 上，并且用到 `db-pass`：

```console
[lab]$ cat reader.yaml; kubectl apply -f reader.yaml
apiVersion: v1
kind: Pod
metadata: {name: reader}
spec:
  nodeName: fake-1
  containers:
  - name: notes
    image: notes:v2
    env:
    - name: PASS
      valueFrom: {secretKeyRef: {name: db-pass, key: value}}
pod/reader created
[lab]$ kubectl --context=fake-1 get secret db-pass
NAME      TYPE     DATA   AGE
db-pass   Opaque   1      1s
[lab]$ kubectl --context=fake-1 get secret other
Error from server (Forbidden): secrets "other" is forbidden: User "system:node:fake-1" cannot get resource "secrets" in API group "" in the namespace "demo": no relationship found between node 'fake-1' and this object
```

同一张证书，一秒钟以后，`db-pass` 读得到了，`other` 仍然读不到。没有人改过任何权限，只是多了一个 Pod。

这个鉴权器在内存里维护着一张关系图，从节点到它上面的 Pod，再到 Pod 引用的 Secret、ConfigMap 和存储卷，有路可走才放行。

现在就能看到两个鉴权器是怎样一起工作的了。它们也排成一串，和上一课的认证很像：

`staging/src/k8s.io/apiserver/pkg/authorization/union/union.go:51-68`（Kubernetes v1.34.10）

```go
	for _, currAuthzHandler := range authzHandler {
		decision, reason, err := currAuthzHandler.Authorize(ctx, a)

		if err != nil {
			errlist = append(errlist, err)
		}
		if len(reason) != 0 {
			reasonlist = append(reasonlist, reason)
		}
		switch decision {
		case authorizer.DecisionAllow, authorizer.DecisionDeny:
			return decision, reason, err
		case authorizer.DecisionNoOpinion:
			// continue to the next authorizer
		}
	}

	return authorizer.DecisionNoOpinion, strings.Join(reasonlist, "\n"), utilerrors.NewAggregate(errlist)
```

每一个有三种回答：允许，拒绝，没有意见。允许和拒绝都立刻算数，没有意见就问下一个。都没有意见，最后按拒绝处理。

节点鉴权器看到来的人不是节点，就说没有意见，交给 RBAC。来的是节点，可是和这个对象没有关系，它说的也是没有意见，只是附上一句理由，记进 `reasonlist`。刚才报错的最后半句就是这样来的。

RBAC 找不到匹配的规则，回答的同样是没有意见，而不是拒绝。这样以后再接上别的鉴权器，才有机会说话。

这也意味着，节点鉴权器拦不住别人放行。要是有人用 RBAC 给 `system:nodes` 组开了读所有 Secret 的权限，每台节点就真的都能读了。

读的问题解决了，写呢？节点要不断更新自己的状态，那它能不能去改别的节点？

```console
[lab]$ kubectl --context=fake-1 label node fake-1 team=a
node/fake-1 labeled
[lab]$ kubectl --context=fake-1 label node fake-2 team=a
Error from server (Forbidden): nodes "fake-2" is forbidden: User "system:node:fake-1" cannot get resource "nodes" in API group "" at the cluster scope: node 'fake-1' cannot read 'fake-2', only its own Node object
[lab]$ kubectl --context=fake-1 label node fake-1 node-restriction.kubernetes.io/tier=gold
Error from server (Forbidden): nodes "fake-1" is forbidden: is not allowed to modify labels: node-restriction.kubernetes.io/tier
```

改自己可以，改别人的不行。最后一条更细：它连自己身上某些标签也不能改。以 `node-restriction.kubernetes.io/` 开头的标签是留给管理员用的，比如标明「这台机器专门放敏感业务」。要是节点自己就能贴上，一台被攻破的机器就能把敏感的 Pod 骗过来。

不过仔细看报错，前面那些拒绝说的都是谁不能对什么做什么，这一条说的是不许修改某个标签。鉴权只看得到动作和对象的名字，看不到你具体改了哪个标签，所以这一条不是鉴权拦下的。拦住它的是一个叫 NodeRestriction 的检查，在第三道门里。

## 管理员的权力从哪里来

最后回头看看我自己。为什么 `kubernetes-admin` 什么都能做？

```console
[lab]$ kubectl get clusterrolebinding kubeadm:cluster-admins -o json | jq -c "{roleRef: .roleRef.name, subjects: [.subjects[].name]}"
{"roleRef":"cluster-admin","subjects":["kubeadm:cluster-admins"]}
[lab]$ kubectl get clusterrole cluster-admin -o json | jq -c .rules
[{"apiGroups":["*"],"resources":["*"],"verbs":["*"]},{"nonResourceURLs":["*"],"verbs":["*"]}]
```

原来也没有什么特殊的，有一个集群级的绑定，把 `cluster-admin` 这个角色发给了我证书上的那个组。角色里全是星号，任何组、任何资源、任何动作。

既然是绑定给的，就可以被删掉。万一有人误删了呢？搭建集群的时候还留下了另一份证书：

```console
[lab]$ openssl x509 -noout -subject -in <(kubectl --kubeconfig=/etc/kubernetes/super-admin.conf config view --raw -o jsonpath="{.users[0].user.client-certificate-data}" | base64 -d)
subject=O=system:masters, CN=kubernetes-super-admin
```

`system:masters`，上一课假证书上写的就是它。这个组写死在代码里，排在所有鉴权器的最前面，看到它就直接放行，根本不查 RBAC：

`pkg/kubeapiserver/authorizer/reload.go:97-99`（Kubernetes v1.34.10）

```go
	// Add SystemPrivilegedGroup as an authorizing group
	superuserAuthorizer := authorizerfactory.NewPrivilegedGroups(user.SystemPrivilegedGroup)
	authorizers = append(authorizers, superuserAuthorizer)
```

所以这张证书没有任何办法收回，只能等它过期或者更换整个 CA。它应该锁在保险柜里，只在救急时用，平时一律用前一种。

还有几个现成的角色值得知道，`view`、`edit`、`admin`，分别是只看、能改、能管整个命名空间。它们的内容不是写死的：

```console
[lab]$ kubectl get clusterrole admin edit view -o custom-columns=NAME:.metadata.name,SELECTOR:.aggregationRule.clusterRoleSelectors[0].matchLabels
NAME    SELECTOR
admin   map[rbac.authorization.k8s.io/aggregate-to-admin:true]
edit    map[rbac.authorization.k8s.io/aggregate-to-edit:true]
view    map[rbac.authorization.k8s.io/aggregate-to-view:true]
[lab]$ cat view-widgets.yaml; kubectl apply -f view-widgets.yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: view-widgets
  labels: {rbac.authorization.k8s.io/aggregate-to-view: "true"}
rules:
- {apiGroups: [example.com], resources: [widgets], verbs: [get, list, watch]}
clusterrole.rbac.authorization.k8s.io/view-widgets created
[lab]$ kubectl get clusterrole view -o json | jq -c '.rules[] | select(.apiGroups == ["example.com"])'
{"apiGroups":["example.com"],"resources":["widgets"],"verbs":["get","list","watch"]}
```

`view` 上写着一个选择条件，所有带着 `aggregate-to-view` 标签的角色，内容都会由 controller-manager 里的一个控制器并进来。我新建了一个带这个标签的小角色，允许看一种叫 widgets 的东西，过一会儿再查 `view`，里面就多了这一条。这叫聚合。

以后你给集群增加新的资源类型，第九部分会讲，只要这样写一个小角色，原来能看的人就自动能看到新东西了。

另外 `view` 里是没有 Secret 的，这是有意的。能读密码的人，就能用那些密码去做别的事，早就不只是「看看」了。

先猜一下：小王的账号绑定了 view 这个 ClusterRole，用的是 demo 里的 RoleBinding。他执行 kubectl get nodes，会怎样？

1. 能看到，view 是集群级的角色
2. 403，绑定只在 demo 里有效，而节点不属于任何命名空间
3. 401，他没有通过认证

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

权力的范围由绑定决定，和角色写在哪一级无关。用 RoleBinding 发出去的，只在那个命名空间里算数。查看节点要用 ClusterRoleBinding，而且角色里要真的写了 nodes，view 里并没有。

</details>

## 总结

让 alice 刚好可以扩容，只要两条规则。鉴权看的是谁、什么动作、哪个对象，权限写成清单，再绑给人或者组，全部叠加，只能允许，不能禁止。给别人权限的时候，不能超过自己有的；节点有专门的鉴权器，只读得到自己那台机器上用得着的东西。

现在 alice 终于可以给 notes 扩容了。那我问你，她能不能把份数改成一万？

能。鉴权只知道她在改 notes 的份数，看不到那个数字是多少。一个完全合法的人，发出一个完全有权限的请求，照样能把集群压垮。这个数字合不合理，得由下一道门来看。

## 换个地方想一想

有人报告说，某个 ServiceAccount 只应该能读 ConfigMap，却能读到 Secret。你在 demo 里查了它的 RoleBinding，对应的 Role 确实只有 ConfigMap。接下来最应该查什么？

1. 在这个 Role 里加一条规则，禁止读 Secret
2. 查有没有 ClusterRoleBinding，或者别的 RoleBinding，把权限发给了它所在的组
3. 重启 API Server，让权限重新加载

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

权限是所有绑定的并集，一处没有，不代表别处没有。常见的情况是有人图省事，把权限发给了 system:serviceaccounts 这样的组，所有 ServiceAccount 都在里面。RBAC 没有禁止规则，只能找到多给的那个绑定，把它删掉。改动会立即生效，不需要重启。

</details>

## 来源

2026-12-26 实测。Kubernetes v1.34.10，与上一课同一套独立控制面，节点由 kwok 模拟，鉴权模式为 Node 与 RBAC。Secret 里只放了占位文字。源码引自 Kubernetes v1.34.10。

- [Using RBAC Authorization](<https://v1-34.docs.kubernetes.io/docs/reference/access-authn-authz/rbac/>)：角色、绑定、聚合、escalate 与 bind 的规则
- [Authorization](<https://v1-34.docs.kubernetes.io/docs/reference/access-authn-authz/authorization/>)：请求属性、动作与多个鉴权器的串联
- [Using Node Authorization](<https://v1-34.docs.kubernetes.io/docs/reference/access-authn-authz/node/>)：节点鉴权器的范围与 NodeRestriction
- [User impersonation](<https://v1-34.docs.kubernetes.io/docs/reference/access-authn-authz/authentication/#user-impersonation>)：冒充的请求头与所需权限
- [Role Based Access Control Good Practices](<https://v1-34.docs.kubernetes.io/docs/concepts/security/rbac-good-practices/>)：能建 Pod 就能间接读到 Secret 等提权途径
- [Kubernetes v1.34.10 rbac/validation/rule.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/registry/rbac/validation/rule.go#L179-L237>)：先看集群级绑定，再看命名空间内的绑定
- [Kubernetes v1.34.10 rbac/role/policybased/storage.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/registry/rbac/role/policybased/storage.go#L67-L78>)：保存角色时检查有没有超过自己的权限
- [Kubernetes v1.34.10 node\_authorizer.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/plugin/pkg/auth/authorizer/node/node_authorizer.go#L109>)：节点鉴权器按关系图判断

上一篇：[认证：API Server 怎么知道你是谁](api-authn.md) · 下一篇：[准入：请求被改写和拒绝的地方](api-admission.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
