# 认证：API Server 怎么知道你是谁

第八部分 控制面与节点深潜

给 notes 扩容的那条命令，发出去的只是一个 HTTPS 请求。API Server 没有登录页面，也不存用户名单，它凭什么认定来的人是管理员，而不是随便一个能连上端口的人？

[在网页里读这一课](https://hplistartagain.github.io/kube-atlas/#/learn/api-authn) · 约 37 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)

第五部分结束时，我们画过一张十站的地图。第二站是 API Server，那一行写着「认证、鉴权、补默认值、校验」，几个字就带过去了。

从这一课开始，我们逐站停下来，把每一站的门打开看看。第八部分的前三课都在 API Server 里，而且只跟着一个请求走：给 notes 扩容。它要依次过三道门，第一道问你是谁，第二道问你能不能做，第三道问这件事本身合不合规矩。

先交代一下环境。这几课要反复停掉、改坏控制面，所以我另外搭了一套，只有控制面的几个组件，都运行在一台叫 lab 的机器上，地址是 192.0.2.14。节点是用工具模拟出来的，名字叫 fake-1 到 fake-3，它们会认领 Pod、上报状态，只是不会真的启动进程。对这几课要讲的事来说，这没有区别。

notes 已经部署好了，三份，在 `demo` 命名空间里。

## 一条命令，两个请求

用管理员的身份扩容，加上 `-v=6` 让 kubectl 把它发出的请求也打印出来：

```console
[lab]$ kubectl scale deploy/notes --replicas=4 -v=6 2>&1 | grep -E "verb|scaled"
I1226 01:52:49.097212   45117 round_trippers.go:632] "Response" verb="GET" url="https://192.0.2.14:6443/apis/apps/v1/namespaces/demo/deployments/notes" status="200 OK" milliseconds=9
I1226 01:52:49.103392   45117 round_trippers.go:632] "Response" verb="PATCH" url="https://192.0.2.14:6443/apis/apps/v1/namespaces/demo/deployments/notes/scale" status="200 OK" milliseconds=5
deployment.apps/notes scaled
```

两个请求都成功了。先 GET 一次，看看 notes 在不在，再向 `deployments/notes/scale` 发一个 PATCH，把份数改成 4。`scale` 是一个子资源，第五部分讲过，它单独有自己的地址。

在 API Server 那一头，每个请求都要穿过一串处理函数，一层套着一层。代码在 `DefaultBuildHandlerChain` 里，我挑出和这几课有关的五行：

`staging/src/k8s.io/apiserver/pkg/server/config.go:1018-1050`（Kubernetes v1.34.10）

```go
	handler = genericapifilters.WithAuthorization(handler, c.Authorization.Authorizer, c.Serializer)
...
		handler = genericfilters.WithPriorityAndFairness(handler, c.LongRunningFunc, c.FlowControl, requestWorkEstimator, c.RequestTimeout/4)
...
	handler = genericapifilters.WithImpersonation(handler, c.Authorization.Authorizer, c.Serializer)
...
	handler = genericapifilters.WithAudit(handler, c.AuditBackend, c.AuditPolicyRuleEvaluator, c.LongRunningFunc)
...
	handler = genericapifilters.WithAuthentication(handler, c.Authentication.Authenticator, failedHandler, c.Authentication.APIAudiences, c.Authentication.RequestHeaderConfig)
```

读的时候要倒过来。它是从里往外包的，每一行都把前面的结果当作自己的内层，所以最后一行包在最外面，请求最先碰到的是它。

于是真正的次序是这样的：先认证，弄清你是谁；然后记审计日志；再看你是不是要冒充别人，下一课会讲；接着是一道限流，叫 APF，它按照你是谁把请求分进不同的队列，免得一个写坏了的程序把别人都挤掉；最后才是鉴权。全部通过以后，请求才交到真正处理 Deployment 的代码手里，准入、校验、写进 etcd 都在那里面。

认证排在最前面不是偶然。后面每一步都要用到「你是谁」：日志要记名字，限流要按人分队，鉴权要查这个人的权限。所以这一步必须先给出一个答案。

## kubeconfig 里装着一张证书

那么 API Server 刚才认定我是谁？可以直接问它：

```console
[lab]$ kubectl auth whoami
ATTRIBUTE                                           VALUE
Username                                            kubernetes-admin
Groups                                              [kubeadm:cluster-admins system:authenticated]
Extra: authentication.kubernetes.io/credential-id   [X509SHA256=391a6ff7ff5b3a2747c2f0861a49ae5e6277c995b3155911040439e36c4ef4c6]
```

用户名是 `kubernetes-admin`，属于两个组。可我从来没有输入过用户名，也没有输入过密码。

答案在 kubectl 读的那份配置文件里，它叫 kubeconfig，写着集群的地址和你的凭据。把里面的凭据取出来，它是一张证书，用 openssl 读一读上面写了什么：

```console
[lab]$ kubectl config view --raw -o jsonpath='{.users[0].user.client-certificate-data}' | base64 -d > me.crt
[lab]$ openssl x509 -in me.crt -noout -subject -issuer -startdate -enddate -ext extendedKeyUsage
subject=O=kubeadm:cluster-admins, CN=kubernetes-admin
issuer=CN=kubernetes
notBefore=Dec 25 13:10:38 2026 GMT
notAfter=Dec 25 13:15:39 2027 GMT
X509v3 Extended Key Usage: 
    TLS Web Client Authentication
[lab]$ openssl verify -CAfile /etc/kubernetes/pki/ca.crt me.crt
me.crt: OK
```

`subject` 是证书的主人。`CN` 是通用名，`O` 是组织名。对照一下 `whoami` 的结果，用户名就是 `CN`，组就是 `O`。至于多出来的 `system:authenticated`，是 API Server 给每个通过认证的人都加上的。最后那行 `credential-id` 是这张证书的指纹，记在审计日志里，出了事可以查到用的是哪一张。

这个对应关系写在代码里，一眼就能看完：

`staging/src/k8s.io/apiserver/pkg/authentication/request/x509/x509.go:292-297`（Kubernetes v1.34.10）

```go
	return &authenticator.Response{
		User: &user.DefaultInfo{
			Name:   chain[0].Subject.CommonName,
			UID:    uid,
			Groups: chain[0].Subject.Organization,
			Extra: map[string][]string{
```

证书的用途一栏写着 `TLS Web Client Authentication`，意思是它给客户端用。那它是怎么交过去的？你平时上网，浏览器会检查网站的证书，确认自己没有连错地方。建立连接的时候，其实服务器也可以反过来要求客户端出示证书，两边互相检查。API Server 用的就是这种方式。

它要检查两件事。第一，证书是不是我信任的机构签发的。上面最后一条命令做的就是这个检查，用集群自己的 CA，也就是 `ca.crt`，去核对签名，结果是 OK。CA 是证书签发机构的缩写，集群在搭建的时候给自己造了一个，后面跟着的 `issuer=CN=kubernetes` 就是它。

第二，你是不是证书的主人。证书是公开的，谁都可以拿到一份，但配套的私钥只有主人有。建立连接时，客户端要用私钥签一段双方刚刚商量出来的数据，签不出来，证书就没有用。

所以 API Server 不需要一份用户名单。<strong>它信任的是那个签发机构：凡是由集群 CA 签过字的，证书上写着谁，来的就是谁。</strong>

集群里也没有「用户」这种对象，你用 `kubectl get users` 是查不到的。

## 给同事办一张

现在同事 alice 也要来管 notes。我不能把自己的证书给她，那样谁做了什么就分不清了。得给她办一张新的。

第一步由 alice 自己来做。她在自己的机器上生成一对密钥，然后写一份申请，上面写着「我叫 alice，属于 dev 组」。这份申请叫 CSR，证书签名请求。私钥从头到尾留在她手里：

```console
[lab]$ openssl req -new -newkey rsa:2048 -nodes -keyout alice.key -subj "/O=dev/CN=alice" -out alice.csr 2>/dev/null; openssl req -in alice.csr -noout -subject
subject=O=dev, CN=alice
```

第二步，把申请交给集群。Kubernetes 把这件事也做成了一种对象，叫 CertificateSigningRequest，提交它、批准它，和操作别的对象没有两样：

```console
[lab]$ cat csr.sh
# 把 alice.csr 作为一个对象交给 API Server，请它用集群的 CA 签发
kubectl apply -f - <<Y
apiVersion: certificates.k8s.io/v1
kind: CertificateSigningRequest
metadata: {name: alice}
spec:
  signerName: kubernetes.io/kube-apiserver-client
  usages: [client auth]
  expirationSeconds: 86400
  request: $(base64 -w0 alice.csr)
Y
[lab]$ bash csr.sh
certificatesigningrequest.certificates.k8s.io/alice created
[lab]$ kubectl get csr alice
NAME    AGE   SIGNERNAME                            REQUESTOR          REQUESTEDDURATION   CONDITION
alice   0s    kubernetes.io/kube-apiserver-client   kubernetes-admin   24h                 Pending
[lab]$ kubectl certificate approve alice
certificatesigningrequest.certificates.k8s.io/alice approved
```

刚交上去时是 Pending。我以管理员的身份批准以后，控制器用集群的 CA 签好，把证书写回这个对象里：

```console
[lab]$ kubectl get csr alice
NAME    AGE   SIGNERNAME                            REQUESTOR          REQUESTEDDURATION   CONDITION
alice   2s    kubernetes.io/kube-apiserver-client   kubernetes-admin   24h                 Approved,Issued
[lab]$ kubectl get csr alice -o jsonpath='{.status.certificate}' | base64 -d > alice.crt
[lab]$ openssl x509 -in alice.crt -noout -subject -issuer -enddate
subject=O=dev, CN=alice
issuer=CN=kubernetes
notAfter=Dec 26 17:47:49 2026 GMT
```

我只给了一天的有效期。为什么这么短，后面会说。

你可能会想，申请上的组是 alice 自己填的，她要是填一个权力更大的组呢？批准的人应该先看清楚内容再点头，这正是要有人批准的原因。对最危险的那个组，API Server 还会直接拒收这样的申请。

把证书和私钥放进 kubeconfig，起一个叫 alice 的上下文，以后命令里带上 `--context=alice`，就是以她的身份在说话：

```console
[lab]$ kubectl --context=alice auth whoami
ATTRIBUTE                                           VALUE
Username                                            alice
Groups                                              [dev system:authenticated]
Extra: authentication.kubernetes.io/credential-id   [X509SHA256=a145016eb9760c9bb1a07a77cb3ffa09d09dee6288412a50d17bb0f9950d2f7f]
[lab]$ kubectl --context=alice scale deploy/notes --replicas=5
error: no objects passed to scale deployments.apps "notes" is forbidden: User "alice" cannot get resource "deployments" in API group "apps" in the namespace "demo"
```

API Server 认出了她，alice，属于 dev 组。可是扩容被拒绝了。

请注意拒绝的理由。它说得很清楚，用户 alice 不能读取 deployments。它知道她是谁，只是不允许。认证这道门她已经过了，拦住她的是下一道门，我们下一课再处理。

## 没带证件，和带了假证件

如果有人自己做一张证书，会怎样？写什么名字是随便填的，我给自己填一个最威风的组：

```console
[lab]$ openssl req -x509 -newkey rsa:2048 -nodes -keyout fake.key -subj "/O=system:masters/CN=alice" -days 1 -out fake.crt 2>/dev/null; openssl x509 -in fake.crt -noout -subject -issuer
subject=O=system:masters, CN=alice
issuer=O=system:masters, CN=alice
```

`system:masters` 是一个特殊的组，下一课会看到它有多大权力。不过这张证书的 `issuer` 就是它自己，自己给自己签的字。

拿着它去访问，再试试什么都不带，以及带一个瞎编的令牌。令牌是另一种证件，下一节细讲，这里先当作一串字符。`Bearer` 是持有者的意思，谁拿着它，就当谁是它的主人：

```console
[lab]$ curl -s --cacert /etc/kubernetes/pki/ca.crt --cert fake.crt --key fake.key https://192.0.2.14:6443/apis/apps/v1/namespaces/demo/deployments/notes
{
  "kind": "Status",
  "apiVersion": "v1",
  "metadata": {},
  "status": "Failure",
  "message": "Unauthorized",
  "reason": "Unauthorized",
  "code": 401
}
[lab]$ curl -s --cacert /etc/kubernetes/pki/ca.crt https://192.0.2.14:6443/apis/apps/v1/namespaces/demo/deployments/notes
{
  "kind": "Status",
  "apiVersion": "v1",
  "metadata": {},
  "status": "Failure",
  "message": "deployments.apps \"notes\" is forbidden: User \"system:anonymous\" cannot get resource \"deployments\" in API group \"apps\" in the namespace \"demo\"",
  "reason": "Forbidden",
  "details": {
    "name": "notes",
    "group": "apps",
    "kind": "deployments"
  },
  "code": 403
}
[lab]$ curl -s --cacert /etc/kubernetes/pki/ca.crt -H 'Authorization: Bearer not-a-real-token' https://192.0.2.14:6443/apis/apps/v1/namespaces/demo/deployments/notes
{
  "kind": "Status",
  "apiVersion": "v1",
  "metadata": {},
  "status": "Failure",
  "message": "Unauthorized",
  "reason": "Unauthorized",
  "code": 401
}
```

三次都失败了，失败的方式却不一样。

假证书和假令牌得到的是 401，Unauthorized。这个英文单词字面上像是「没有授权」，其实它的意思是「没有通过认证」，我不知道你是谁。

而什么都不带的那一次，得到的是 403，还给安上了一个名字，`system:anonymous`，匿名用户，归在 `system:unauthenticated` 这个组里。

这个差别是有意设计的。API Server 手里有好几种认证的办法，它们排成一串，依次来看这个请求。每一种只有三种回答：认识，不归我管，或者这份证件有问题。把它们串起来的代码不长：

`staging/src/k8s.io/apiserver/pkg/authentication/request/union/union.go:55-70`（Kubernetes v1.34.10）

```go
	for _, currAuthRequestHandler := range authHandler.Handlers {
		resp, ok, err := currAuthRequestHandler.AuthenticateRequest(req)
		if err != nil {
			if authHandler.FailOnError {
				return resp, ok, err
			}
			errlist = append(errlist, err)
			continue
		}

		if ok {
			return resp, ok, err
		}
	}

	return nil, false, utilerrors.NewAggregate(errlist)
```

这段代码用了两次，一层套着一层。

里面一层把证书、令牌这些办法串起来，`FailOnError` 是假。有一种报了错，先记进 `errlist`，接着问下一种，说不定请求里还带着另一份好的证件。有一种说认识，就立刻返回，后面的不再问。全都问完也没有人认识，才把记下的错误一起交出去。

外面一层只有两环，前一环就是刚才那一整串，后一环是匿名，`FailOnError` 是真。前一环只要交出了错误，就地返回，轮不到匿名。

所以你什么都没带，大家都说不归我管，没有谁报错，那就当你是匿名的；你带了证件而证件是假的，就不会再给你匿名的待遇，直接 401。

所以看到 401，去查证件本身：过期了没有，是不是这个集群的 CA 签的。看到 403，证件没有问题，去查权限。

客户端收到的 401 没有说原因，说得太细，等于帮着攻击者调试。原因写在 API Server 自己的日志里，`kac-apiserver-1` 是它在这台机器上的服务名：

```console
[lab]$ journalctl -u kac-apiserver-1 -o cat --since "1 min ago" | grep "Unable to authenticate"
E1226 01:52:52.349067   44853 authentication.go:75] "Unable to authenticate the request" err="[x509: certificate signed by unknown authority, verifying certificate SN=423581384022313179053756803144591195158587475934, SKID=01:AF:12:A0:EA:7A:79:82:16:52:66:50:AB:0C:D4:A4:D0:8F:85:DD, AKID=01:AF:12:A0:EA:7A:79:82:16:52:66:50:AB:0C:D4:A4:D0:8F:85:DD failed: x509: certificate signed by unknown authority]"
E1226 01:52:52.389006   44853 authentication.go:75] "Unable to authenticate the request" err="invalid bearer token"
```

先猜一下：有人从一个旧集群拷来了一份 kubeconfig，只把里面的地址改成了新集群的，然后执行 kubectl get pods。假设他跳过了对服务器证书的检查，会得到什么？

1. 能正常使用，证书上写着他是管理员
2. 403，新集群里没有给这个用户授权
3. 401，新集群不信任旧集群的 CA

<details>
<summary>看答案与理由</summary>

答案：第 3 项。

每个集群都有自己的 CA。旧集群签的证书，在新集群眼里和自己给自己签的没有区别，校验签名这一步就失败了，根本走不到看名字的时候。403 的前提是已经认出了你是谁。

</details>

## 程序也要有身份

人可以用证书，程序呢？

集群里有很多程序要访问 API Server，比如第五部分那些盯着黑板的控制器。要是给每个 Pod 都办一张证书，再想办法送进去，到期还要换，太麻烦了。

Kubernetes 给程序准备的身份叫 ServiceAccount，它是一种真正的对象，属于某个命名空间。给 notes 建一个，再让它的 Pod 都用这个身份。在这之前我把份数恢复成了三份：

```console
[lab]$ kubectl create serviceaccount notes; kubectl set serviceaccount deploy/notes notes
serviceaccount/notes created
deployment.apps/notes serviceaccount updated
[lab]$ kubectl get pods -o custom-columns=NAME:.metadata.name,UID:.metadata.uid,NODE:.spec.nodeName
NAME                     UID                                    NODE
notes-6d66f5b587-8zrxc   dc7de38a-6f1a-4407-98e6-a6b8ad0638ec   fake-1
notes-6d66f5b587-nsjpr   5db60aab-a450-4e02-a156-8162b0721735   fake-3
notes-6d66f5b587-xppzk   bfe57988-7184-4a68-a402-961659e721ed   fake-2
```

证件的形式也换了，是一张令牌。我们以其中一个 Pod 的名义，请 API Server 签一张十分钟有效的：

```console
[lab]$ kubectl create token notes --duration=10m --bound-object-kind=Pod --bound-object-name=notes-6d66f5b587-8zrxc --bound-object-uid=dc7de38a-6f1a-4407-98e6-a6b8ad0638ec > pod.jwt
```

`pod.jwt` 里是一长串看不懂的字符，中间有两个点，把它分成三段。这种格式叫 JWT，前两段只是换了一种编码的 JSON，谁都能解开，第三段是签名。我只取前两段来看：

```console
[lab]$ cat jwt.sh
# 只取前两段：头和声明。第三段是签名，不打印
IFS=. read -r head claims sign < "$1"
d(){ tr '_-' '/+' <<< "$1===" | base64 -d 2>/dev/null; }
d "$head" | jq -c .; d "$claims" | jq .
[lab]$ bash jwt.sh pod.jwt
{"alg":"RS256","kid":"06kmP_jMujbbN2BHR1a-3PP5eYcjuls8zKVCw6MHav4"}
{
  "aud": [
    "https://kubernetes.default.svc.cluster.local"
  ],
  "exp": 1798221792,
  "iat": 1798221192,
  "iss": "https://kubernetes.default.svc.cluster.local",
  "jti": "81c96744-7c91-480c-a2c7-f809bff004b7",
  "kubernetes.io": {
    "namespace": "demo",
    "node": {
      "name": "fake-1",
      "uid": "69aa9174-39e9-49c9-b12e-f71845d8ec7d"
    },
    "pod": {
      "name": "notes-6d66f5b587-8zrxc",
      "uid": "dc7de38a-6f1a-4407-98e6-a6b8ad0638ec"
    },
    "serviceaccount": {
      "name": "notes",
      "uid": "e0abef64-f41c-477c-9e75-54720a0f5f7f"
    }
  },
  "nbf": 1798221192,
  "sub": "system:serviceaccount:demo:notes"
}
```

逐项读一读，它们叫作声明。

`iss` 是谁签发的，这里是集群自己。`sub` 是这张令牌代表谁，`demo` 命名空间里的 `notes` 这个 ServiceAccount。`exp` 是过期时间，`iat` 是签发时间，都是从 1970 年算起的秒数，两者正好相差 600。`jti` 是这张令牌自己的编号。

`aud` 是受众，意思是这张令牌是给谁看的，待会儿会专门试它。

中间 `kubernetes.io` 那一块最有意思，它写明了这张令牌发给哪一个 Pod，在哪一台节点上，连对象的 `uid` 都记着。

用它去访问之前，有一个小陷阱。我平时用的那份 kubeconfig 里装着管理员的证书，这时再用 `--token` 递上令牌，等于一次出示两样证件：

```console
[lab]$ kubectl --token="$(cat pod.jwt)" auth whoami | head -2
ATTRIBUTE                                           VALUE
Username                                            kubernetes-admin
```

API Server 先看证书，认出了管理员，令牌根本没有轮到。所以我另写了一份什么证件都不带的 `sa.kc`，后面试令牌都用它：

```console
[lab]$ cat sa.kc
# 只有集群地址和 CA，用户 u 名下什么证件也没有
apiVersion: v1
kind: Config
clusters: [{name: c, cluster: {server: "https://192.0.2.14:6443", certificate-authority: /etc/kubernetes/pki/ca.crt}}]
contexts: [{name: c, context: {cluster: c, user: u, namespace: demo}}]
current-context: c
users: [{name: u, user: {}}]
```

这一次，身份是令牌上写的那个：

```console
[lab]$ kubectl --kubeconfig=sa.kc --token="$(cat pod.jwt)" auth whoami
ATTRIBUTE                                           VALUE
Username                                            system:serviceaccount:demo:notes
UID                                                 e0abef64-f41c-477c-9e75-54720a0f5f7f
Groups                                              [system:serviceaccounts system:serviceaccounts:demo system:authenticated]
Extra: authentication.kubernetes.io/credential-id   [JTI=81c96744-7c91-480c-a2c7-f809bff004b7]
Extra: authentication.kubernetes.io/node-name       [fake-1]
Extra: authentication.kubernetes.io/node-uid        [69aa9174-39e9-49c9-b12e-f71845d8ec7d]
Extra: authentication.kubernetes.io/pod-name        [notes-6d66f5b587-8zrxc]
Extra: authentication.kubernetes.io/pod-uid         [dc7de38a-6f1a-4407-98e6-a6b8ad0638ec]
```

不管是证书还是令牌，走到最后得到的都是同样的几样东西：一个名字，几个组，一些附加信息。后面的鉴权、审计只看这个结果，不关心你是拿什么证件进来的。

平时不需要你去签令牌。看看任意一个 notes 的 Pod，我们交上去的 YAML 里根本没有写卷，可是它有一个：

```console
[lab]$ kubectl get pod/notes-6d66f5b587-xppzk -o json | jq '.spec.volumes, .spec.containers[0].volumeMounts'
[
  {
    "name": "kube-api-access-hgcgk",
    "projected": {
      "defaultMode": 420,
      "sources": [
        {
          "serviceAccountToken": {
            "expirationSeconds": 3607,
            "path": "token"
          }
        },
        {
          "configMap": {
            "items": [
              {
                "key": "ca.crt",
                "path": "ca.crt"
              }
            ],
            "name": "kube-root-ca.crt"
          }
        },
        {
          "downwardAPI": {
            "items": [
              {
                "fieldRef": {
                  "apiVersion": "v1",
                  "fieldPath": "metadata.namespace"
                },
                "path": "namespace"
              }
            ]
          }
        }
      ]
    }
  }
]
[
  {
    "mountPath": "/var/run/secrets/kubernetes.io/serviceaccount",
    "name": "kube-api-access-hgcgk",
    "readOnly": true
  }
]
```

第五部分那条时间线上，kubelet 做的第一件事是「准备存储卷 kube-api-access」，就是它。kubelet 替这个 Pod 去签一张令牌，写成文件放在 `/var/run/secrets/kubernetes.io/serviceaccount/token`，快到期的时候再换一张新的。Pod 里的程序只要读这个文件，就有了身份。旁边的 `ca.crt` 用来核对 API Server 的证书，`namespace` 写着自己在哪个命名空间。这种由节点放进去、会自动更换的令牌，叫投影令牌。

这里写的有效期是 3607 秒，一个小时多一点，用掉八成 kubelet 就会去换。不过你要是把它解开，会看到 `exp` 在一年以后。这是为了照顾一些老程序，它们只在启动时读一次文件，不会重新读，所以 API Server 默认把这类令牌的死线放宽了。放宽的只是时间，等一下会看到，Pod 一删，令牌照样作废。你自己写的程序，仍然应该隔一阵子就重新读一次。

## 令牌什么时候会失效

一张签好的令牌，谁拿着都能用。那么万一它泄露了呢？有几道限制在保护它，我们逐个试一试。

第一道是签名。把声明里的 `notes` 改成 `admin`，签名原样留着：

```console
[lab]$ cat forge.py
# 把声明里的 notes 改成 admin，签名原样留着
import base64,json
h,c,s=open('pod.jwt').read().strip().split('.')
d=json.loads(base64.urlsafe_b64decode(c+'==='));d['sub']=d['sub'].replace(':notes',':admin')
c=base64.urlsafe_b64encode(json.dumps(d).encode()).rstrip(b'=').decode();open('bad.jwt','w').write('.'.join((h,c,s)))
[lab]$ python3 forge.py
[lab]$ bash jwt.sh bad.jwt | grep sub
  "sub": "system:serviceaccount:demo:admin"
[lab]$ kubectl --kubeconfig=sa.kc --token="$(cat bad.jwt)" auth whoami
error: You must be logged in to the server (Unauthorized)
```

被拒绝了。签名是对前两段内容算出来的，内容改了一个字，签名就对不上了，而能重新签名的私钥只有控制面有。

第二道是受众。签一张给别人看的令牌，受众写成 `vault`，假设它是另一个保管密码的系统：

```console
[lab]$ kubectl create token notes --audience=vault > vault.jwt; bash jwt.sh vault.jwt | jq -c .aud | tail -1
["vault"]
[lab]$ kubectl --kubeconfig=sa.kc --token="$(cat vault.jwt)" auth whoami
error: You must be logged in to the server (Unauthorized)
```

签名是真的，也没有过期，API Server 仍然不认，因为上面写的不是给它看的。

那么 `vault` 收到这张令牌，怎么知道真假？它可以把令牌交回给 API Server 去验。验的时候要说明自己是谁：

```console
[lab]$ cat review.sh
# 把令牌交给 API Server 验一验：$1 令牌文件，$2 我是谁（受众）
kubectl create -o json -f - <<Y | jq -c '.status | {authenticated, user: .user.username, audiences, error}'
{"apiVersion":"authentication.k8s.io/v1","kind":"TokenReview","spec":{"token":"$(cat $1)","audiences":["$2"]}}
Y
[lab]$ bash review.sh vault.jwt vault
{"authenticated":true,"user":"system:serviceaccount:demo:notes","audiences":["vault"],"error":null}
[lab]$ bash review.sh pod.jwt vault
{"authenticated":null,"user":null,"audiences":null,"error":"[invalid bearer token, token audiences [\"https://kubernetes.default.svc.cluster.local\"] is invalid for the target audiences [\"vault\"]]"}
```

写给 `vault` 的，`vault` 来验，通过。写给 API Server 的那一张，`vault` 来验，不通过。这样一来，就算 `vault` 被人攻破，攻击者从里面拿到的令牌，也不能反过来冒充 notes 去操作集群。

第三道是绑定。记得那张令牌里写着 Pod 的名字和 `uid` 吗？我们把那个 Pod 删掉，看看令牌还能用多久：

```console
[lab]$ date +%T
01:53:14
[lab]$ kubectl delete pod notes-6d66f5b587-8zrxc
pod "notes-6d66f5b587-8zrxc" deleted from demo namespace
[lab]$ while kubectl --kubeconfig=sa.kc --token="$(cat pod.jwt)" auth whoami >/dev/null; do sleep 0.5; done; date +%T
error: You must be logged in to the server (Unauthorized)
01:53:22
```

最后那条命令每隔半秒问一次，直到第一次失败，再报出时间。从 14 秒到 22 秒，8 秒。令牌本来还有将近十分钟才到期，但是 Pod 一删，十秒之内就作废了。API Server 每次验令牌，都会去查一眼那个 Pod 还在不在，`uid` 对不对。

至于为什么没有立刻失效，因为验过的结果会在内存里记住十秒，免得同一张令牌每次请求都重新算一遍。

早年的 ServiceAccount 令牌没有这些限制，它存在一个 Secret 里，永不过期。现在新建一个 ServiceAccount，已经不会再自动生成这样的 Secret 了，如果你在老集群里看到它们，应该尽早换掉。

回头再看证书，它就没有这么方便了。证书签出去以后，API Server 不会去查任何名单，只要没过期、签名对，它就一直有效。alice 明天离职，你删掉那个 CSR 对象也没有用，除非把整个 CA 换掉。这就是我只给她一天有效期的原因，也是大一点的团队一般不用证书来管人的原因。

## 让公司的账号系统来担保

那么几百个人的公司怎么办？公司通常已经有一套账号系统，员工在那里登录，离职了就停用。最好的办法是让 API Server 信任它。

做法和 ServiceAccount 令牌几乎一样，也是一张带签名的 JWT，只是换成由公司的账号系统来签。这套约定叫 OIDC，签发令牌的一方叫身份提供方。

我写了一个很小的身份提供方，运行在 9444 端口，它只做两件事：公布自己的公钥，给人签令牌。然后告诉 API Server 去信任它，并且说明怎样从令牌里取出名字和组。

下面这段也有 `apiVersion` 和 `kind`，却不是集群里的对象，用 `kubectl apply` 交不进去。它是一个配置文件，放在 API Server 所在的机器上，启动时用参数 `--authentication-config` 指给它：

```yaml
apiVersion: apiserver.config.k8s.io/v1
kind: AuthenticationConfiguration
jwt:
- issuer:
    url: https://192.0.2.14:9444
    audiences: [kube-atlas]
    certificateAuthority: |
  claimMappings:
    username: {claim: email, prefix: "oidc:"}
    groups: {claim: groups, prefix: "oidc:"}
anonymous:
  enabled: true
  conditions:
  - path: /livez
  - path: /readyz
```

`certificateAuthority` 下面还有一段证书，这里略去了。最下面几行是另一件事，顺便收紧匿名访问，只允许它看健康检查的地址。

让提供方给 bob 签一张令牌，解开看看，再用它去问 API Server：

```console
[lab]$ python3 idp.py sign bob@example.com dev,oncall > bob.jwt; bash jwt.sh bob.jwt
{"alg":"RS256","kid":"k1"}
{
  "iss": "https://192.0.2.14:9444",
  "aud": "kube-atlas",
  "sub": "u-1001",
  "email": "bob@example.com",
  "email_verified": true,
  "groups": [
    "dev",
    "oncall"
  ],
  "iat": 1798221837,
  "exp": 1798225437
}
[lab]$ kubectl --kubeconfig=sa.kc --token="$(cat bob.jwt)" auth whoami
ATTRIBUTE   VALUE
Username    oidc:bob@example.com
Groups      [oidc:dev oidc:oncall system:authenticated]
[lab]$ journalctl -u part8-idp -o cat --since "40 sec ago" | grep /
192.0.2.14 /.well-known/openid-configuration
192.0.2.14 /keys
```

API Server 从来没有听说过 bob，集群里也没有任何关于他的记录，但它认出了他。名字和组前面都带着 `oidc:`，这是配置里写的前缀，免得外面的人起一个叫 `system:masters` 的组混进来。

最后两行是身份提供方收到的请求。API Server 只在一开始来取了一次公钥，之后验证令牌都在自己内存里完成。所以你每次敲 kubectl，并不会惊动公司的账号系统；反过来，停用了账号，已经签出去的令牌也要等到过期才失效，因此这种令牌的有效期通常只有几分钟到一小时。

再看看匿名收紧以后的效果：

```console
[lab]$ curl -s --cacert /etc/kubernetes/pki/ca.crt https://192.0.2.14:6443/readyz; echo
ok
[lab]$ curl -s --cacert /etc/kubernetes/pki/ca.crt https://192.0.2.14:6443/apis/apps/v1/namespaces/demo/deployments/notes | jq -c '{code, message}'
{"code":401,"message":"Unauthorized"}
```

健康检查照常，而刚才不带证件访问 notes 得到的是 403，现在变成了 401。

如果公司的系统连 JWT 都不支持，还有最后一招，把收到的令牌原样转给一个外部服务，由它回答是谁。这叫 Webhook 认证。它最灵活，代价是每次都要出去问一趟，所以排在那一串的最后。

几种办法都见过了，在图里合起来走一遍。请求还是 alice 那条扩容，匿名访问照默认的样子放开，没有像刚才那样收紧。先点「管理员」和「alice」，看请求各走到哪一道门；再换成「假证书」和「假令牌」，看是谁报了错：

[在网页里操作这张机制图](https://hplistartagain.github.io/kube-atlas/#/learn/api-authn)

## 总结

API Server 不存用户，它只会核对证件：证书看是不是集群的 CA 签的，令牌看签名、受众、有效期，以及绑定的 Pod 还在不在。几种办法排成一串，谁先认出来就用谁的结果，最后都归结为一个名字和几个组。

证件是假的，得到 401；没带证件，算作匿名；证件是真的却做不了事，得到 403，那已经是下一道门的事了。

alice 现在就卡在那里。API Server 很清楚她是谁，可是她连看一眼 notes 都不行。应该给她多大的权限，才能让她刚好可以扩容，又做不了别的？

## 换个地方想一想

一个跑在 Pod 里的程序，启动时把令牌文件读进内存，之后一直用它访问 API Server。运维把这个 Pod 所用的 ServiceAccount 删掉，又用同样的名字重新建了一个。程序会怎样？

1. 不受影响，名字没有变
2. 很快开始收到 401，因为令牌里记着旧 ServiceAccount 的 uid，和新建的对不上
3. 收到 403，新的 ServiceAccount 还没有授权

<details>
<summary>看答案与理由</summary>

答案：第 2 项。

令牌的声明里除了名字，还写着对象的 uid。同名重建的是另一个对象，uid 不同，API Server 核对时就会拒绝，这属于认证失败，所以是 401。等 kubelet 用新的 ServiceAccount 换过令牌文件、程序也重新读了文件，才会恢复。

</details>

## 来源

2026-12-26 实测，令牌一节与 OIDC 一节各为一段会话。Kubernetes v1.34.10，在一套独立的控制面上完成，节点由 kwok 模拟，Pod 只有对象，没有真实进程。令牌只展示解码后的声明，签名已截去。源码引自 Kubernetes v1.34.10。

- [Authenticating](<https://v1-34.docs.kubernetes.io/docs/reference/access-authn-authz/authentication/>)：各种认证方式、认证器串联、匿名请求与 OIDC 配置
- [Certificates and Certificate Signing Requests](<https://v1-34.docs.kubernetes.io/docs/reference/access-authn-authz/certificate-signing-requests/>)：CSR 对象的字段、签发者与批准流程
- [Managing Service Accounts](<https://v1-34.docs.kubernetes.io/docs/reference/access-authn-authz/service-accounts-admin/>)：令牌的绑定、失效条件与投影卷
- [API Priority and Fairness](<https://v1-34.docs.kubernetes.io/docs/concepts/cluster-administration/flow-control/>)：按请求者分队的限流
- [Kubernetes v1.34.10 server/config.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/staging/src/k8s.io/apiserver/pkg/server/config.go#L1014-L1091>)：请求处理链的次序
- [Kubernetes v1.34.10 authenticator/config.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/kubeapiserver/authenticator/config.go#L103-L239>)：认证器的排列，以及匿名放在最后、前面报错就不再匿名
- [Kubernetes v1.34.10 serviceaccount/claims.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/serviceaccount/claims.go#L144>)：验令牌时核对 ServiceAccount 与 Pod 的 uid
- [Kubernetes v1.34.10 serviceaccount/storage/token.go](<https://github.com/kubernetes/kubernetes/blob/v1.34.10/pkg/registry/core/serviceaccount/storage/token.go#L234-L237>)：投影令牌的有效期放宽

上一篇：[自动伸缩与中断预算：跟上流量，守住底线](hpa-pdb.md) · 下一篇：[鉴权：给 alice 刚好够用的权限](api-rbac.md)

---

原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。
