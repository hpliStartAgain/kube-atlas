"""Render the course book and downloadable source packages."""
import hashlib
import html
import io
import json
import re
import stat
import zipfile

from build_course import plain

SITE = "https://hplistartagain.github.io/kube-atlas/"
NUMERALS = "一二三四五六七八九十"


# Published heading aliases keep existing course-book bookmarks usable.
LEGACY_ANCHORS = {'api-admission': {'title': 'api-准入链路',
                   'step:0': '步骤-1确认当前身份与权限清单',
                   'step:1': '步骤-2用无绑定的-serviceaccount-复现-403',
                   'step:2': '步骤-3服务端-dry-run-观察准入与校验',
                   'step:3': '步骤-4用审计记录定位拒绝阶段',
                   'step:4': '步骤-5授予最小权限并重新验证',
                   'deep:0': '四道门的顺序错误码与错误文本',
                   'deep:1': 'dry-runimpersonation-与最小权限取证'},
 'cluster-ops': {'title': '集群运维检查',
                 'step:0': '步骤-1核对版本偏差',
                 'step:1': '步骤-2核对证书有效期',
                 'step:2': '步骤-3核对控制面健康',
                 'step:3': '步骤-4走节点维护流程dry-run',
                 'step:4': '步骤-5明确升级与恢复演练的边界',
                 'deep:0': '版本偏差策略与升级次序',
                 'deep:1': '证书维护流程与恢复演练的检查顺序'},
 'controllers': {'title': '控制器调谐',
                 'step:0': '步骤-1建立期望与实际的基线',
                 'step:1': '步骤-2删除一个-pod观察事件驱动补位',
                 'step:2': '步骤-3扩容观察慢启动批量创建',
                 'step:3': '步骤-4读失败事件与重试退避',
                 'step:4': '步骤-5核对状态字段与已观测代次',
                 'deep:0': 'syncreplicaset工作队列慢启动与-expectations',
                 'deep:1': '期望当前已观测代次与常见反例'},
 'dns-path': {'title': 'dns-请求路径',
              'step:0': '步骤-1读-pod-的-resolvconf',
              'step:1': '步骤-2对照短名与绝对名的查询',
              'step:2': '步骤-3读-coredns-配置与缓存参数',
              'step:3': '步骤-4确认是否有-nodelocal-dns',
              'step:4': '步骤-5区分解析延迟与连接延迟',
              'deep:0': 'resolvconf-的生成与-ndots-的时序代价',
              'deep:1': 'coredns-的控制循环与请求跟踪'},
 'etcd-watch': {'title': 'etcd-与-watch',
                'step:0': '步骤-1读对象的-resourceversion',
                'step:1': '步骤-2用过旧的-resourceversion-发起-watch',
                'step:2': '步骤-3从当前版本-watch-并观察事件',
                'step:3': '步骤-4只读核对压缩与配额状态',
                'step:4': '步骤-5分清法定多数与备份恢复的边界',
                'deep:0': 'listwatchwatch-缓存与-410-的完整时序',
                'deep:1': 'etcd-压缩配额法定多数与恢复边界'},
 'hpa-pdb': {'title': 'hpa-与-pdb',
             'step:0': '步骤-1确认指标-api-可用',
             'step:1': '步骤-2用公式算期望副本',
             'step:2': '步骤-3核对利用率分母与指标缺失',
             'step:3': '步骤-4读稳定窗口与行为策略',
             'step:4': '步骤-5读-pdb-与驱逐边界',
             'deep:0': 'hpa-控制循环分母公式容差与窗口',
             'deep:1': 'pdb-的保护边界与-drain-决策'},
 'ingress-tls': {'title': 'ingress-与-tls',
                 'step:0': '步骤-1确认-ingressclass-与控制器存在',
                 'step:1': '步骤-2读路由规则与-tls-声明',
                 'step:2': '步骤-3核对证书-secret-的存在与类型',
                 'step:3': '步骤-4分段请求定位故障层',
                 'step:4': '步骤-5对照-gateway-api-的资源分工',
                 'deep:0': 'ingress-控制器的控制循环与路由语义',
                 'deep:1': 'gateway-api-分工与分段排障方法'},
 'kubelet-sync': {'title': 'kubelet-调谐',
                  'step:0': '步骤-1从-pod-uid-关联到-cri-对象',
                  'step:1': '步骤-2从容器-id-关联到-task-与-shim',
                  'step:2': '步骤-3读-cgroup-限额对应-requests-与-limits',
                  'step:3': '步骤-4状态回报与故障分层',
                  'step:4': '步骤-5清理后回读运行残留与元数据分开看',
                  'deep:0': 'syncpod期望与当前的差异计算',
                  'deep:1': 'pleg状态回报与静态-pod-的例外'},
 'management-plane': {'title': '管理面与下游',
                      'step:0': '步骤-1区分管理面与下游上下文',
                      'step:1': '步骤-2直连下游验证-api-与节点',
                      'step:2': '步骤-3用业务请求做最终判据',
                      'step:3': '步骤-4核对-helm-release-状态',
                      'step:4': '步骤-5定位管理通道agent-与隧道',
                      'deep:0': '单集群边界与管理面分层',
                      'deep:1': 'helm-release-机制与影响证明顺序'},
 'network-policy': {'title': '网络策略',
                    'step:0': '步骤-1基线无策略时全部放行',
                    'step:1': '步骤-2对客户端应用空-egress-默认拒绝',
                    'step:2': '步骤-3单独放行-dns-出站',
                    'step:3': '步骤-4双向放行客户端到后端',
                    'step:4': '步骤-5确认-cni-是否执行策略',
                    'deep:0': '双向允许模型隔离并集与选择器组合',
                    'deep:1': 'cni-执行边界与-dns-出站依赖'},
 'node-pressure': {'title': '节点压力与驱逐',
                   'step:0': '步骤-1读节点条件与可分配资源',
                   'step:1': '步骤-2读心跳与租约',
                   'step:2': '步骤-3读驱逐信号与历史驱逐事件',
                   'step:3': '步骤-4对照驱逐排序规则',
                   'step:4': '步骤-5分清失联驱逐与压力驱逐的时间窗口',
                   'deep:0': '心跳grace-period-与污点的时间线',
                   'deep:1': '驱逐信号排序与-qos-的真实边界'},
 'observe-slo': {'title': '可观测性与-slo',
                 'step:0': '步骤-1从样本算可用性-sli',
                 'step:1': '步骤-2算错误预算与消耗',
                 'step:2': '步骤-3用最近秩法算分位数',
                 'step:3': '步骤-4读懂直方图分位数的插值',
                 'step:4': '步骤-5用-reduse-与燃烧率组织调查',
                 'deep:0': 'slislo错误预算与燃烧率的算术',
                 'deep:1': '分位数直方图与-reduse-的适用边界'},
 'pod-journey': {'title': 'pod-创建之旅',
                 'step:0': '步骤-1提交-deployment-并立即读回',
                 'step:1': '步骤-2核对归属关系与期望副本',
                 'step:2': '步骤-3跟踪调度绑定事件',
                 'step:3': '步骤-4观察节点侧接管与状态回报',
                 'step:4': '步骤-5删除一个-pod看控制器补位',
                 'deep:0': 'syncdeployment一个-key-触发的完整调谐',
                 'deep:1': '从-api-对象到节点进程时序权限与静态-pod-例外'},
 'probes': {'title': '三种探针',
            'step:0': '步骤-1健康基线两个后端都-ready',
            'step:1': '步骤-2只移除第一个后端的就绪标记',
            'step:2': '步骤-3再移除第二个后端的就绪标记',
            'step:3': '步骤-4恢复就绪标记并重新验证业务',
            'step:4': '步骤-5对照-liveness失败才会重启且有退避',
            'deep:0': '三种探针的字段默认值与作用面',
            'deep:1': '重启退避restartcount-与故障分层'},
 'pvc-csi': {'title': 'pvc-与-csi',
             'step:0': '步骤-1读-storageclass-与-pvc-状态',
             'step:1': '步骤-2创建消费者-pod观察供应与绑定',
             'step:2': '步骤-3区分-attach-与-mount',
             'step:3': '步骤-4读写验证与保护-finalizer',
             'step:4': '步骤-5认清回收策略的数据边界',
             'deep:0': 'pvc-生命周期四个阶段与各自的控制器',
             'deep:1': '存储排障分层与常见反例'},
 'rollout': {'title': '滚动发布',
             'step:0': '步骤-1建立带就绪探针的基线',
             'step:1': '步骤-2触发更新观察新旧-replicaset',
             'step:2': '步骤-3核对可用下限与端点切换',
             'step:3': '步骤-4制造就绪失败观察发布停滞',
             'step:4': '步骤-5按证据回滚并验证业务',
             'deep:0': '滚动更新的算术与时序',
             'deep:1': '停滞判断回滚决策与验证',
             'deep:2': '真实反例服务仍回包但发布停滞k8s-rollout-stall'},
 'scheduler': {'title': '调度与绑定',
               'step:0': '步骤-1健康样本基线',
               'step:1': '步骤-2重建并加入一个不存在的节点标签值',
               'step:2': '步骤-3确认故障范围只限于该-pod',
               'step:3': '步骤-4去掉调度条件并重建验证恢复',
               'step:4': '步骤-5读懂-failedscheduling-事件与节点资源视图',
               'deep:0': 'scheduleone调度周期与绑定周期为什么分开',
               'deep:1': 'requests可分配资源污点与亲和性的判定边界'},
 'service-path': {'title': 'service-请求路径',
                  'step:0': '步骤-1采集健康基线',
                  'step:1': '步骤-2只改-selector观察控制信息先变',
                  'step:2': '步骤-3修回-selector-并重新采证',
                  'step:3': '步骤-4只改-targetport端点仍-ready-但请求失败',
                  'step:4': '步骤-5修回-targetport-并端到端验证',
                  'step:5': '步骤-6区分控制信息与数据转发',
                  'deep:0': 'endpointslice-控制器从-selector-到端点的控制循环',
                  'deep:1': 'kube-proxy-与替代数据面控制信息如何变成转发',
                  'deep:2': '三层独立条件与排障顺序'},
 'api-storm': {'title': '多个服务同时报错kubectl-也超时',
               'probe:0': '在调试容器里连续请求业务',
               'probe:1': '用-kubectl-读取节点列表',
               'probe:2': '在集群外的监控中查询-api-请求与存储延迟',
               'probe:3': '按客户端统计审计日志中的-pod-list',
               'probe:4': '对集群-dns-连续查询同一个服务名',
               'probe:5': '在-coredns-所在节点查看容器与近期日志',
               'probe:6': '查看配置仓库中当天的变更',
               'verify:0': '在集群外的监控中查询-api-请求与存储延迟-1',
               'verify:1': '对集群-dns-连续查询同一个服务名-1',
               'verify:2': '在调试容器里连续请求业务-1',
               'other:1': '用-kubectl-读取节点列表-1',
               'other:3': '按客户端统计审计日志中的-pod-list-1',
               'other:5': '在-coredns-所在节点查看容器与近期日志-1',
               'other:6': '查看配置仓库中当天的变更-1'},
 'cni-fail': {'title': '新-pod-在一个节点上卡在创建',
              'probe:0': '查看-node-b-上未运行的-pod',
              'probe:1': '查看一个卡住副本的事件',
              'probe:2': '在-node-b-上核对网络配置与地址记录',
              'probe:3': '在-node-b-上确认运行时可用并列出全部沙箱',
              'probe:4': '在-node-b-上逐条核对地址记录的归属',
              'probe:5': '查询报表任务队列积压',
              'verify:0': '查看-node-b-上未运行的-pod-1',
              'verify:1': '在-node-b-上逐条核对地址记录的归属-1',
              'verify:2': '查询报表任务队列积压-1',
              'other:1': '查看一个卡住副本的事件-1',
              'other:2': '在-node-b-上核对网络配置与地址记录-1',
              'other:3': '在-node-b-上确认运行时可用并列出全部沙箱-1'},
 'cpu-latency': {'title': 'cpu-用量不高尾延迟却很高',
                 'probe:0': '查询-search-api-的延迟分位数',
                 'probe:1': '查看-pod-的-cpu-使用量',
                 'probe:2': '在节点上读取容器的配额与-60-秒内的限流计数',
                 'probe:3': '查看节点内核与-cpu-数',
                 'probe:4': '查看应用进程的线程数',
                 'probe:5': '查看最近的-gc-停顿',
                 'verify:0': '在节点上读取容器的配额与-60-秒内的限流计数-1',
                 'verify:1': '查询-search-api-的延迟分位数-1',
                 'other:1': '查看-pod-的-cpu-使用量-1',
                 'other:3': '查看节点内核与-cpu-数-1',
                 'other:4': '查看应用进程的线程数-1',
                 'other:5': '查看最近的-gc-停顿-1'},
 'cri-timeout': {'title': '超时之后名字已被占用',
                 'probe:0': '查看新副本的状态',
                 'probe:1': '查看新副本的事件',
                 'probe:2': '在-node-d-上查看-containerd-对这几次请求的记录',
                 'probe:3': '在-node-d-上列出这个容器的所有实例',
                 'probe:4': '查看-node-d-上-createcontainer-的耗时分布与错误数',
                 'probe:5': '查看-node-d-上其他-pod',
                 'probe:6': '在-node-d-上查看当前磁盘状态',
                 'probe:7': '查询导出接口的-p95-延迟',
                 'verify:0': '查看新副本的状态-1',
                 'verify:1': '查看-node-d-上-createcontainer-的耗时分布与错误数-1',
                 'verify:2': '查询导出接口的-p95-延迟-1',
                 'other:1': '查看新副本的事件-1',
                 'other:2': '在-node-d-上查看-containerd-对这几次请求的记录-1',
                 'other:3': '在-node-d-上列出这个容器的所有实例-1',
                 'other:5': '查看-node-d-上其他-pod-1',
                 'other:6': '在-node-d-上查看当前磁盘状态-1'},
 'disk-pressure': {'title': '渲染节点轮流亮起磁盘告警',
                   'probe:0': '查看-node-r2-的磁盘压力与污点',
                   'probe:1': '查看-render-命名空间的驱逐事件',
                   'probe:2': '在-node-r2-上查看-var-所在文件系统',
                   'probe:3': '在-node-r2-上分项统计镜像快照与日志',
                   'probe:4': '在-node-r2-上查看各容器的可写层用量',
                   'probe:5': '查看渲染容器的-tmp',
                   'probe:6': '查询-pdf-渲染失败率',
                   'verify:0': '查看-node-r2-的磁盘压力与污点-1',
                   'verify:1': '在-node-r2-上查看各容器的可写层用量-1',
                   'verify:2': '查询-pdf-渲染失败率-1',
                   'other:1': '查看-render-命名空间的驱逐事件-1',
                   'other:2': '在-node-r2-上查看-var-所在文件系统-1',
                   'other:3': '在-node-r2-上分项统计镜像快照与日志-1',
                   'other:5': '查看渲染容器的-tmp-1'},
 'dns-delay': {'title': '偶发请求正好慢-5-秒',
               'probe:0': '记录-cart-的-200-次解析比较最慢的-4-次',
               'probe:1': '查看-coredns-的服务端延迟与错误应答',
               'probe:2': '查看-pod-的解析配置与基础镜像',
               'probe:3': '在-cart-所在节点比较-60-秒内的-conntrack-插入失败计数',
               'probe:4': '在节点上抓取-cart-的-dns-报文',
               'probe:5': '查看节点内核版本',
               'verify:0': '在-cart-所在节点比较-60-秒内的-conntrack-插入失败计数-1',
               'verify:1': '在节点上抓取-cart-的-dns-报文-1',
               'verify:2': '记录-cart-的-200-次解析比较最慢的-4-次-1',
               'other:1': '查看-coredns-的服务端延迟与错误应答-1',
               'other:2': '查看-pod-的解析配置与基础镜像-1',
               'other:5': '查看节点内核版本-1'},
 'missing-rule': {'title': '清晨一批节点陆续失联',
                  'probe:0': '查看节点就绪状态与创建时间',
                  'probe:1': '在-node-b-带外控制台查看-main-路由表',
                  'probe:2': '查看策略路由规则',
                  'probe:3': '询问内核如何处理发往本机地址的报文',
                  'probe:4': '查看软件包升级记录与网络服务日志',
                  'probe:5': '查看-networkd-对外来规则的处理配置',
                  'probe:6': '从集群外请求-node-b-上的-nodeport-服务',
                  'verify:0': '查看节点就绪状态与创建时间-1',
                  'verify:1': '询问内核如何处理发往本机地址的报文-1',
                  'verify:2': '从集群外请求-node-b-上的-nodeport-服务-1',
                  'other:1': '在-node-b-带外控制台查看-main-路由表-1',
                  'other:2': '查看策略路由规则-1',
                  'other:4': '查看软件包升级记录与网络服务日志-1',
                  'other:5': '查看-networkd-对外来规则的处理配置-1'},
 'mount-fail': {'title': '知识库升级卡在挂载',
                'probe:0': '查看-wiki-的-pod-与所在节点',
                'probe:1': '查看新-pod-的事件',
                'probe:2': '查看卷的访问模式',
                'probe:3': '查看卷当前附加在哪个节点',
                'probe:4': '查看副本数与发布策略',
                'probe:5': '上传一个测试附件并查看版本',
                'verify:0': '查看-wiki-的-pod-与所在节点-1',
                'verify:1': '查看卷当前附加在哪个节点-1',
                'verify:2': '上传一个测试附件并查看版本-1',
                'other:1': '查看新-pod-的事件-1',
                'other:2': '查看卷的访问模式-1',
                'other:4': '查看副本数与发布策略-1'},
 'oom-restart': {'title': '图片任务每隔几十分钟中断一次',
                 'probe:0': '查看-imgworker-的-pod',
                 'probe:1': '查看上一次终止原因',
                 'probe:2': '查看-pod-的内存使用',
                 'probe:3': '在节点上读取-pod-cgroup-的上限与内存事件',
                 'probe:4': '查看内核的-cgroup-oom-记录',
                 'probe:5': '查看并发配置的变更与单任务内存峰值',
                 'probe:6': '查看-worker-的任务统计',
                 'verify:0': '在节点上读取-pod-cgroup-的上限与内存事件-1',
                 'verify:1': '查看-imgworker-的-pod-1',
                 'verify:2': '查看-worker-的任务统计-1',
                 'other:1': '查看上一次终止原因-1',
                 'other:2': '查看-pod-的内存使用-1',
                 'other:4': '查看内核的-cgroup-oom-记录-1',
                 'other:5': '查看并发配置的变更与单任务内存峰值-1'},
 'pending-fit': {'title': '监控显示内存充足新副本却排不上',
                 'probe:0': '查看-report-worker-的-pod',
                 'probe:1': '查看调度失败事件',
                 'probe:2': '查看节点实际资源使用',
                 'probe:3': '查看-node-a-的可分配内存与已请求量',
                 'probe:4': '查看-pod-模板中的资源设置与修订记录',
                 'probe:5': '查询-report-worker-过去-7-天的内存峰值',
                 'probe:6': '查看报表队列',
                 'verify:0': '查看-report-worker-的-pod-1',
                 'verify:1': '查看报表队列-1',
                 'other:1': '查看调度失败事件-1',
                 'other:2': '查看节点实际资源使用-1',
                 'other:3': '查看-node-a-的可分配内存与已请求量-1',
                 'other:4': '查看-pod-模板中的资源设置与修订记录-1',
                 'other:5': '查询-report-worker-过去-7-天的内存峰值-1'},
 'policy-deny': {'title': '加购物车开始报错redis-却在线',
                 'probe:0': '查看-cart-最近的错误日志',
                 'probe:1': '列出-shop-命名空间的网络策略',
                 'probe:2': '查看-cart-的放行策略内容',
                 'probe:3': '分别从-cart-和其他命名空间解析-redis',
                 'probe:4': '从-cart-直接连接-redis-pod-的-6379',
                 'probe:5': '调用一次加购物车接口',
                 'verify:0': '分别从-cart-和其他命名空间解析-redis-1',
                 'verify:1': '列出-shop-命名空间的网络策略-1',
                 'verify:2': '调用一次加购物车接口-1',
                 'other:0': '查看-cart-最近的错误日志-1',
                 'other:2': '查看-cart-的放行策略内容-1',
                 'other:4': '从-cart-直接连接-redis-pod-的-6379-1'},
 'priority-chain': {'title': '新租户上线后写入链路成片失败',
                    'probe:0': '向写入网关连续推送-10-次样本',
                    'probe:1': '查看生产-ingester-的就绪数与-pending-数',
                    'probe:2': '查看最近的抢占事件',
                    'probe:3': '列出-ingester-的-uid优先级与状态',
                    'probe:4': '查看集群中的-priorityclass',
                    'probe:5': '查看-metrics-节点池的内存请求占比',
                    'verify:0': '查看生产-ingester-的就绪数与-pending-数-1',
                    'verify:1': '查看最近的抢占事件-1',
                    'verify:2': '向写入网关连续推送-10-次样本-1',
                    'other:3': '列出-ingester-的-uid优先级与状态-1',
                    'other:4': '查看集群中的-priorityclass-1',
                    'other:5': '查看-metrics-节点池的内存请求占比-1'},
 'probe-loop': {'title': '发布后新版本反复重启',
                'probe:0': '查看-orders-api-的-pod',
                'probe:1': '查看上一次终止原因与事件',
                'probe:2': '查看上一次运行的日志',
                'probe:3': '查看探针配置',
                'probe:4': '查看内存使用',
                'probe:5': '查看发布前的数据库迁移任务',
                'probe:6': '请求订单接口',
                'verify:0': '查看-orders-api-的-pod-1',
                'verify:1': '请求订单接口-1',
                'other:1': '查看上一次终止原因与事件-1',
                'other:2': '查看上一次运行的日志-1',
                'other:3': '查看探针配置-1',
                'other:4': '查看内存使用-1',
                'other:5': '查看发布前的数据库迁移任务-1'},
 'pull-fail': {'title': '扩容后一半副本起不来',
               'probe:0': '查看-report-api-的-pod-与所在节点',
               'probe:1': '查看失败副本的事件',
               'probe:2': '查看节点的-cpu-架构标签',
               'probe:3': '查看镜像标签包含哪些平台',
               'probe:4': '在-node-arm-1-上手动拉取两个镜像对比',
               'probe:5': '请求一次报表导出',
               'verify:0': '查看-report-api-的-pod-与所在节点-1',
               'verify:1': '请求一次报表导出-1',
               'other:1': '查看失败副本的事件-1',
               'other:2': '查看节点的-cpu-架构标签-1',
               'other:3': '查看镜像标签包含哪些平台-1',
               'other:4': '在-node-arm-1-上手动拉取两个镜像对比-1'},
 'pvc-pending': {'title': '卷已绑定pod-却无处可去',
                 'probe:0': '查看-report-cache-的-pod',
                 'probe:1': '查看调度失败的原因',
                 'probe:2': '查看-pvc-的绑定状态',
                 'probe:3': '查看卷的节点亲和',
                 'probe:4': '查看存储类的绑定模式',
                 'probe:5': '查看节点的可用区与节点池',
                 'probe:6': '请求一次报表汇总页',
                 'verify:0': '查看-report-cache-的-pod-1',
                 'verify:1': '查看卷的节点亲和-1',
                 'verify:2': '请求一次报表汇总页-1',
                 'other:1': '查看调度失败的原因-1',
                 'other:2': '查看-pvc-的绑定状态-1',
                 'other:4': '查看存储类的绑定模式-1',
                 'other:5': '查看节点的可用区与节点池-1'},
 'rollout-stuck': {'title': '发布卡在第一个新副本',
                   'probe:0': '查看发布进度',
                   'probe:1': '对比新旧-replicaset',
                   'probe:2': '查看-deployment-的状态条件',
                   'probe:3': '查看新副本的事件',
                   'probe:4': '查看新副本的日志',
                   'probe:5': '查看-configmap-中有哪些键',
                   'probe:6': '检查促销页与线上版本',
                   'verify:0': '查看发布进度-1',
                   'verify:1': '对比新旧-replicaset-1',
                   'verify:2': '检查促销页与线上版本-1',
                   'other:2': '查看-deployment-的状态条件-1',
                   'other:3': '查看新副本的事件-1',
                   'other:4': '查看新副本的日志-1',
                   'other:5': '查看-configmap-中有哪些键-1'},
 'service-selector': {'title': '两个副本都-running首页却连不上',
                      'probe:0': '查看-pod-标签与就绪',
                      'probe:1': '查看-service-配置',
                      'probe:2': '查看-endpointslice',
                      'probe:3': '绕过-service-直连-pod',
                      'probe:4': '经-service-发起真实请求',
                      'verify:0': '查看-endpointslice-1',
                      'verify:1': '经-service-发起真实请求-1',
                      'other:0': '查看-pod-标签与就绪-1',
                      'other:1': '查看-service-配置-1',
                      'other:3': '绕过-service-直连-pod-1'},
 'capabilities': {'title': 'uid-0能力集和-seccomp-各管什么',
                  'step:0': '步骤-1同时读取身份与安全字段',
                  'step:1': '步骤-2回看历史能力位图',
                  'step:2': '步骤-3对照新实测的最小程序',
                  'step:3': '步骤-4在短进程内设置-no_new_privs',
                  'step:4': '步骤-5读懂最小权限配置中的独立承诺',
                  'deep:0': '能力的集合与-user-namespace-作用域',
                  'deep:1': 'no_new_privs-和-seccomp-是互补机制'},
 'cpu-quota': {'title': '空闲机器为什么也会-cpu-节流',
               'step:0': '步骤-1先判定-cgroup-版本和路径',
               'step:1': '步骤-2把配额转成核当量',
               'step:2': '步骤-3记录-1-核基线',
               'step:3': '步骤-4只把配额降为-02-核',
               'step:4': '步骤-5恢复配额再采样',
               'deep:0': '带宽和权重是两种调度条件',
               'deep:1': '多线程共享预算但等待时间不是固定公式'},
 'memory-oom': {'title': '137-能证明内存-oom-吗',
                'step:0': '步骤-1读限制而非猜测可用容量',
                'step:1': '步骤-2先看小规模匿名页如何记账',
                'step:2': '步骤-3关闭匿名映射后再采样',
                'step:3': '步骤-4观察有界匿名分配的历史结果',
                'step:4': '步骤-5把日志和目标组对应起来',
                'step:5': '步骤-6对照事件和瞬时字段',
                'step:6': '步骤-7与-enomem-生命周期反例配对',
                'deep:0': 'charge-失败后还有回收与-oom-的分支',
                'deep:1': 'oom-条件杀进程和业务失败要分开'},
 'mount-propagation': {'title': '新挂载会在哪些空间出现',
                       'step:0': '步骤-1先定位-mountinfo-分隔符',
                       'step:1': '步骤-2比较私有子空间挂载',
                       'step:2': '步骤-3在自有临时目录做-bind-对照',
                       'step:3': '步骤-4按方向解释-sharedslaveprivate',
                       'step:4': '步骤-5卸载后再核对目录',
                       'deep:0': '复制挂载表并不取消-peer-关系',
                       'deep:1': '隔离实验的停止点是挂载归属不明'},
 'ns-handles': {'title': '两个进程究竟共享什么',
                'step:0': '步骤-1枚举自身句柄',
                'step:1': '步骤-2按类型比较两个进程',
                'step:2': '步骤-3对照身份与父进程',
                'step:3': '步骤-4只改变-uts-做单变量对照',
                'step:4': '步骤-5读取映射和资源路径',
                'deep:0': '句柄对应对象打开句柄也是引用',
                'deep:1': '八种边界各自回答一个问题'},
 'overlay-copy': {'title': '改写与删除最终落在哪一层',
                  'step:0': '步骤-1拆开现有挂载参数',
                  'step:1': '步骤-2固定两层顺序读取同名文件',
                  'step:2': '步骤-3追加一行比较三个视图',
                  'step:3': '步骤-4删除合并视图文件',
                  'step:4': '步骤-5恢复内容并交换-lower-次序',
                  'step:5': '步骤-6先卸载再回读残留',
                  'deep:0': 'copy-up-的触发和数据复制范围',
                  'deep:1': 'whiteout-隐藏名字不抹去旧层字节'},
 'page-cache': {'title': '50-mib-上限为什么能写完-80-mib',
                'step:0': '步骤-1先确认文件字节数与上限',
                'step:1': '步骤-2在写入完成后读页类型',
                'step:2': '步骤-3算一次-working-set-估计',
                'step:3': '步骤-4检查回收压力计数的反例',
                'step:4': '步骤-5用映射释放状态固定文件基线',
                'step:5': '步骤-6写入并-fsync-后检查-file',
                'step:6': '步骤-7删除独占文件观察文件页下降',
                'step:7': '步骤-8任务归零后检查残余内核记账',
                'step:8': '步骤-9换一个不可直接类比的存储条件',
                'deep:0': '页缓存的寿命短于累计文件长度',
                'deep:1': 'working-set-不是可回收性的精确证明'},
 'pid-proc': {'title': '已经是-pid-1ps-为什么还能看见别人',
              'step:0': '步骤-1先固定版本和观察对象',
              'step:1': '步骤-2保留旧-procfs只隔离-pid',
              'step:2': '步骤-3由新空间内进程挂载-procfs',
              'step:3': '步骤-4回看漏掉-fork-的历史反例',
              'step:4': '步骤-5按-syscall-还原视角形成顺序',
              'step:5': '步骤-6确认退出和卸载',
              'deep:0': '编号对象和后续子进程空间',
              'deep:1': 'procfs-的视角有挂载时点'},
 'pids-limit': {'title': '只有一个进程为什么还创建不了线程',
                'step:0': '步骤-1定位任务组与限额',
                'step:1': '步骤-2观察历史创建失败',
                'step:2': '步骤-3在组外取得单进程基线',
                'step:3': '步骤-4只创建三个等待线程',
                'step:4': '步骤-5释放线程保留主进程',
                'step:5': '步骤-6让主进程退出再检查组为空',
                'step:6': '步骤-7给-eagain-建立其他候选',
                'deep:0': 'pids_can_fork-检查的是层级任务预算',
                'deep:1': '采样命令属于被测系统的一部分'},
 'root-switch': {'title': '换了根目录内核也会变吗',
                 'step:0': '步骤-1分开读取用户态与内核身份',
                 'step:1': '步骤-2先辨认-new_root-是否独立挂载',
                 'step:2': '步骤-3读切根和旧根解除的动作关系',
                 'step:3': '步骤-4对照最小可信-rootfs-的新实测',
                 'step:4': '步骤-5检查根cwd-与打开引用',
                 'deep:0': 'pivot_root-的条件与实现入口',
                 'deep:1': '根文件系统只决定一部分运行环境'},
 'signals': {'title': '谁收到停止信号谁回收子进程',
             'step:0': '步骤-1比较启动脚本和-exec-后的身份',
             'step:1': '步骤-2进入既有空间后检查-ppid',
             'step:2': '步骤-3先看-sigterm再解释强制退出',
             'step:3': '步骤-4把僵尸状态和仍在运行业务分开',
             'step:4': '步骤-5映射到-pod-的停止时间线',
             'deep:0': '信号语义需要目标和发送者两个坐标',
             'deep:1': 'wait-与停止业务是两个完成条件'},
 'bridge-fdb': {'title': '网桥还没有-fdb-表项第一帧怎么走',
                'step:0': '步骤-1确认桥端口',
                'step:1': '步骤-2看尚未学习的时刻',
                'step:2': '步骤-3推进地址解析',
                'step:3': '步骤-4推进后继帧',
                'step:4': '步骤-5用状态对照验证',
                'deep:0': '学习与查表发生在哪里',
                'deep:1': '二层通不代表三层可用'},
 'cni-ipam': {'title': 'cni-创建失败ip-地址会归还吗',
              'step:0': '步骤-1读取调用材料',
              'step:1': '步骤-2展开网络配置',
              'step:2': '步骤-3读-add-结果',
              'step:3': '步骤-4检查附件',
              'step:4': '步骤-5清理同一附件',
              'deep:0': '插件链是有顺序的协议',
              'deep:1': '部分失败需要分别核对'},
 'cri-sandbox': {'title': 'cri-如何为-pod-建立-sandbox',
                 'step:0': '步骤-1确认查询入口',
                 'step:1': '步骤-2核对三种身份',
                 'step:2': '步骤-3找运行进程',
                 'step:3': '步骤-4沿请求读源码',
                 'step:4': '步骤-5对照失败阶段',
                 'deep:0': 'cri-把哪些职责分开',
                 'deep:1': '共享网络不等于所有东西共享'},
 'image-snapshot': {'title': '镜像层如何变成可挂载的快照',
                    'step:0': '步骤-1选择平台',
                    'step:1': '步骤-2读清描述符',
                    'step:2': '步骤-3检查下载状态',
                    'step:3': '步骤-4检查文件系统阶段',
                    'step:4': '步骤-5追到容器写入',
                    'deep:0': '摘要沿哪种字节计算',
                    'deep:1': '下载解包与运行的边界'},
 'oci-bundle': {'title': '怎样组装一个-oci-bundle',
                'step:0': '步骤-1准备程序',
                'step:1': '步骤-2写入配置',
                'step:2': '步骤-3拆开隔离项',
                'step:3': '步骤-4核对输入',
                'step:4': '步骤-5创建并读回',
                'step:5': '步骤-6启动并收尾',
                'deep:0': '配置怎样落到内核',
                'deep:1': 'rootfs-的最小依赖',
                'deep:2': '同一个文件为什么先能改后来只能读'},
 'route-nat': {'title': 'dnat-之后回包去了哪里',
               'step:0': '步骤-1做一次路由查询',
               'step:1': '步骤-2检查策略规则',
               'step:2': '步骤-3列出请求的四元组',
               'step:3': '步骤-4解释-conntrack-两个方向',
               'step:4': '步骤-5检查返回路径',
               'deep:0': '查表顺序是输入的一部分',
               'deep:1': 'nat-不是请求代理'},
 'runc-life': {'title': 'runc-create-和-start-各做了什么',
               'step:0': '步骤-1建立起点',
               'step:1': '步骤-2只创建',
               'step:2': '步骤-3启动入口',
               'step:3': '步骤-4等待退出',
               'step:4': '步骤-5核对清理',
               'deep:0': 'run-组合了哪些阶段',
               'deep:1': '状态与退出证据',
               'deep:2': '服务连不上先重启哪一个进程'},
 'shim-task': {'title': 'containerd-的-shim-在等谁退出',
               'step:0': '步骤-1先认接口',
               'step:1': '步骤-2关联自有-task',
               'step:2': '步骤-3找到父进程',
               'step:3': '步骤-4对照配置与执行',
               'step:4': '步骤-5回读资源与回收',
               'deep:0': 'runtime-v2-的接口边界',
               'deep:1': '元数据不是一份进程表'},
 'veth-pair': {'title': 'veth-发出去的帧谁会收到',
               'step:0': '步骤-1建立接口归属',
               'step:1': '步骤-2核对出接口',
               'step:2': '步骤-3观察双向计数',
               'step:3': '步骤-4改变一个条件',
               'step:4': '步骤-5恢复并复测',
               'deep:0': 'veth-交付的是以太帧',
               'deep:1': '计数与故障方向'},
 'volume-mount': {'title': '容器重启后哪些文件能留下',
                  'step:0': '步骤-1先看路径来源',
                  'step:1': '步骤-2比较两种写入',
                  'step:2': '步骤-3只替换容器',
                  'step:3': '步骤-4再替换-pod',
                  'step:4': '步骤-5核对退出后的归属',
                  'deep:0': '挂载引用与文件视图',
                  'deep:1': '按身份定义生命周期'},
 'vxlan-mtu': {'title': 'vxlan-小包能通大包为何卡住',
               'step:0': '步骤-1列出两层路径',
               'step:1': '步骤-2计算封装预算',
               'step:2': '步骤-3限定故障条件',
               'step:3': '步骤-4找尺寸边界',
               'step:4': '步骤-5再验证业务',
               'deep:0': '转发与控制映射',
               'deep:1': 'mtu-与-pmtu-的证据差别'},
 'observation-k8s-service-selector': {'title': 'service-选择条件改变时端点和请求如何变化'},
 'observation-k8s-service-targetport': {'title': '两个-ready-端点为何仍无法提供请求'},
 'observation-k8s-readiness': {'title': '就绪数变化会重启容器吗'},
 'observation-k8s-pending-selector': {'title': '没有节点能匹配的-pod-如何恢复'},
 'observation-k8s-cri-task-cgroup': {'title': 'podsandboxtask-与-cgroup-怎样对应'},
 'observation-k8s-rollout-stall': {'title': '服务仍回包滚动发布却停住了'},
 'observation-linux-pid-proc': {'title': 'pid-1-与-procfs-的两个视图'},
 'observation-linux-cpu-quota': {'title': '2-秒计算中的-cpu-配额与节流'},
 'observation-linux-overlay-copy': {'title': 'overlayfs-层序复制写与删除'},
 'observation-linux-veth-bridge': {'title': '沿-veth-与网桥定位一次通信中断'},
 'observation-linux-runc-life': {'title': '独立-oci-bundle-的-runc-生命周期'},
 'observation-linux-runtime-versions': {'title': '运行时的-clientserver-版本对照'},
 'observation-linux-pids-count': {'title': '一个进程的线程数怎样进入-pids-计数'},
 'observation-linux-memory-kinds': {'title': '区分匿名映射和小文件的内存记账'},
 'observation-linux-container-stack': {'title': '从-linux-机制组装一个可访问的-runc-容器'}}

def encoded(value):
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, indent=2, allow_nan=False) + "\n").encode("utf-8")


def digest(inputs):
    h = hashlib.blake2b(digest_size=32)
    for path, data in sorted(inputs.items()):
        name = path.encode("utf-8")
        h.update(len(name).to_bytes(8, "big"))
        h.update(name)
        h.update(len(data).to_bytes(8, "big"))
        h.update(data)
    return h.hexdigest()


def prose(value):
    value = html.escape(value, quote=False)
    return re.sub(r"([\\`*_\[\]])", r"\\\1", value)


def cell(value):
    return prose(value).replace("|", "&#124;").replace("\n", "<br>")


def code(value, language="text"):
    longest = max([len(x) for x in re.findall(r"`+", value)] or [0])
    fence = "`" * max(3, longest + 1)
    return f"{fence}{language}\n{value}\n{fence}\n"


def details(title, body):
    return f"<details>\n<summary>{html.escape(title)}</summary>\n\n{body.strip()}\n\n</details>\n"


def heading(level, title, key):
    return f"<!-- book-anchor:{key} -->\n{'#' * level} {prose(title)}\n\n"


def heading_slugs(body):
    body = re.sub(r"(?ms)^(`{3,})[^\n]*\n.*?^\1\s*$", "", body)
    counts = {}
    for title in re.findall(r"(?m)^#{1,6}\s+(.+?)\s*#*\s*$", body):
        slug = html.unescape(title).lower().replace("\\", "").replace("`", "")
        slug = re.sub(r"<[^>]*>", "", slug)
        slug = re.sub(r"[^\w\- ]", "", slug).replace(" ", "-")
        count = counts.get(slug, 0)
        counts[slug] = count + 1
        yield slug if not count else slug + "-" + str(count)


def preserve_anchors(body, identifier):
    native = set(heading_slugs(body))
    aliases = LEGACY_ANCHORS.get(identifier, {})
    def alias(match):
        slug = aliases.get(match.group(1))
        return f'<a id="{html.escape(slug, quote=True)}"></a>\n\n' if slug and slug not in native else ""
    return re.sub(r"<!-- book-anchor:([^>]+) -->\n", alias, body)


def related_links(identifiers, titles):
    return "\n".join(f"- [{prose(titles[x])}]({x}.md)" for x in identifiers) + "\n"


def question_prompt(q):
    return prose(q["prompt"]) + "\n\n" + "\n".join(f"{i + 1}. {prose(x)}" for i, x in enumerate(q["choices"])) + "\n"


def question_answer(q):
    return f"答案：第 {q['answer'] + 1} 项。\n\n{prose(q['reason'])}\n"


def license_footer():
    return "---\n\n原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。\n"


def observation_markdown(item, titles=None):
    titles = titles or {x: "阅读关联主题" for x in item['related']}
    out = heading(1, item['title'], 'title') + prose(item['question']) + "\n\n"
    out += f"[回放这组实测]({SITE}#/labs/{item['id']}/0) · [实测目录](README.md#实测回放)\n\n"
    out += f"实测日期：{item['date']}。环境：{prose(item['environment'])}\n\n"
    for n, step in enumerate(item["steps"], 1):
        out += f"## 观察 {n}\n\n" + code(step["command"], "bash") + "\n"
        out += details("看实测输出与解释", code(step["output"]) + "\n" + prose(step["explain"])) + "\n"
    out += "## 适用边界\n\n" + prose(item["boundary"]) + "\n\n"
    out += "## 清理回读\n\n" + prose(item["cleanup"]) + "\n\n"
    out += f"[复现包的前提、预检、执行与清理](../../labs/{item['group']}/README.md)\n\n"
    out += "## 关联阅读\n\n" + related_links(item['related'], titles) + "\n"
    return preserve_anchors(out + license_footer(), 'observation-' + item['id'])


def comparison_markdown(contrast):
    row, col = contrast["axes"]
    body = prose(contrast["question"]) + "\n\n" + prose(contrast["fixed"]) + "\n\n"
    body += f"| 组别 | {cell(row['label'])} | {cell(col['label'])} | 预期现象 | 为什么 | 怎样核对 |\n"
    body += "| --- | --- | --- | --- | --- | --- |\n"
    for n, result in enumerate(contrast["cells"]):
        values = ["ABCD"[n], row["choices"][n // 2], col["choices"][n % 2],
                  result["signal"], result["why"], result["check"]]
        body += "| " + " | ".join(cell(v) for v in values) + " |\n"
    if "plot" in contrast:
        chart = contrast["plot"]
        body += "\n| 数值对照 | A | B | C | D |\n| --- | --- | --- | --- | --- |\n"
        for series in chart["series"]:
            body += "| " + cell(series["label"]) + "（" + cell(chart["unit"]) + "） | "
            body += " | ".join(str(x) for x in series["values"]) + " |\n"
    return "## 改变一个条件\n\n" + details("展开四种组合与验证方法（教学推演）", body) + "\n"


def object_relations(item):
    body = "## 系统对象与关系\n\n"
    if "contrast" in item:
        body += "| 对象 | 观察线索 |\n| --- | --- |\n"
        for label, cue in zip(item["nodes"], item["contrast"]["cues"]):
            body += f"| {cell(label)} | {cell(cue)} |\n"
        body += "\n"
    else:
        body += "\n".join(f"- {prose(label)}" for label in item["nodes"]) + "\n\n"
    if "topology" in item:
        body += "| 区域 | 对象 |\n| --- | --- |\n"
        for zone in item["topology"]["zones"]:
            body += f"| {cell(zone['label'])} | {'、'.join(cell(item['nodes'][n]) for n in zone['nodes'])} |\n"
        body += "\n| 起点 | 终点 | 关系 | 说明 |\n| --- | --- | --- | --- |\n"
        labels = {"control": "控制信息", "forward": "请求转发", "return": "返回"}
        for edge in item["topology"]["edges"]:
            body += f"| {cell(item['nodes'][edge['from']])} | {cell(item['nodes'][edge['to']])} | {labels[edge['kind']]} | {cell(edge['label'])} |\n"
        body += "\n"
    return body


def after_check(probe, key):
    body = heading(3, probe['label'], key)
    if 'afterCommand' in probe:
        body += "故障时查询：\n\n" + code(probe['command'], 'bash') + "\n处置后查询：\n\n"
    body += code(probe.get('afterCommand', probe['command']), 'bash') + "\n"
    body += details("看修复后输出与读法", code(probe['after']) + "\n" + prose(probe['interpret'])) + "\n"
    return body


def item_markdown(item, related_observations, titles=None):
    titles = titles or {x: "阅读关联主题" for x in item['related']}
    incident = item["group"] == "incidents"
    route = "case" if incident else "learn"
    out = heading(1, item['title'], 'title')
    if incident:
        out += "## 现场问题\n\n" + prose(item["symptom"]) + "\n\n影响：" + prose(item["impact"]) + "\n\n"
        out += details("看案情提要", prose(item['summary'])) + "\n"
    else:
        out += prose(item['summary']) + "\n\n## 本课问题\n\n" + prose(item["question"]) + "\n\n"
    out += f"[{'接手这起演练' if incident else '动手试这一课'}]({SITE}#/{route}/{item['id']}) · 约 {item['minutes']} 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)\n\n"
    if incident:
        out += "## 自由取证\n\n先想一想：现在最需要区分哪两种解释，哪项检查能帮忙？在网页工作台选择或输入以下命令，回放本案预设证据。先选检查，再按需要看线索与输出。\n\n"
        for n, p in enumerate(item["probes"]):
            out += heading(3, p['label'], f'probe:{n}') + code(p["command"], "bash") + "\n"
            out += details("看检查线索", prose(p["interpret"])) + "\n"
            out += details("看当时的原始输出", code(p["before"])) + "\n"
        out += "## 提出判断与处置\n\n这些检查能支持什么判断？先选出理由，再考虑要改变哪个条件。\n\n### 判断候选\n\n"
        out += "\n".join(f"{n}. {prose(x['label'])}" for n, x in enumerate(item["hypotheses"], 1)) + "\n\n### 处置候选\n\n以下命令是网页模拟选项，包含无效处置；独立实验见[复现与预检](#独立复现与预检)。\n\n"
        for n, x in enumerate(item["fixes"], 1):
            out += f"{n}. {prose(x['label'])}\n\n"
            out += details(f"看第 {n} 项的模拟命令", code(x["command"], "bash")) + "\n"
        answer = "### 判断说明\n\n"
        for x in item["hypotheses"]:
            answer += f"- {prose(x['label'])}（{'成立' if x['correct'] else '不成立'}）：{prose(x['reason'])}\n"
        answer += "\n### 处置说明\n\n"
        for x in item["fixes"]:
            answer += f"- {prose(x['label'])}（{'有效' if x['correct'] else '不采用'}）：{prose(x['reason'])}\n"
        answer += "\n### 证据解释\n\n" + "\n\n".join(f"**{prose(p['label'])}**：{prose(p['interpret'])}" for p in item["probes"])
        out += details("看判断与处置的理由", answer) + "\n"
        sections = (("cause", "原因"), ("mechanism", "机制"), ("prevention", "预防"), ("boundary", "边界与反例"))
        out += details("复盘：从影响追到原因", "\n\n".join(f"**{label}**：{prose(item['debrief'][key])}" for key, label in sections)) + "\n"
        out += details("看故障时的对象与关系", object_relations(item)) + "\n"
        out += "## 修复后验证\n\n怎样确认刚才的处置真的恢复了服务？分别核对对象状态和请求结果。\n\n"
        probes = {p['id']: p for p in item['probes']}
        verification = "以下为案例回放的复验命令。关键证据：" + "、".join(probes[x]['label'] for x in item["required"]) + "。处置生效后重新检查：" + "、".join(probes[x]['label'] for x in item["verify"]) + "。\n\n"
        for n, pid in enumerate(item["verify"]):
            p = probes[pid]
            verification += after_check(p, f'verify:{n}')
        out += details("看复验检查与命令", verification) + "\n"
        other = ""
        for n, p in enumerate(item["probes"]):
            if p["id"] not in item["verify"]:
                other += after_check(p, f'other:{n}')
        if other:
            out += details("看其他检查的修复后输出", other) + "\n"
    else:
        for n, step in enumerate(item["steps"], 1):
            out += heading(2, f"步骤 {n}：{step['title']}", f'step:{n - 1}') + prose(step["why"]) + "\n\n"
            if "predict" in step:
                out += "### 先预测\n\n" + question_prompt(step["predict"]) + "\n"
            out += "### 操作\n\n" + code(step["command"], "bash") + "\n"
            answer = code(step["output"]) + "\n" + prose(step["explain"]) + "\n"
            if "predict" in step:
                answer += "\n" + question_answer(step["predict"])
            if "evidence" in step:
                answer += "\n证据说明：" + prose(step["evidence"]) + "\n"
            out += details("看输出与解释", answer) + "\n"
            if step.get("note"):
                out += details("补充说明", prose(step["note"])) + "\n"
        out += "## 原理深读\n\n"
        deep = ""
        for n, paragraph in enumerate(item["deep"]):
            deep += heading(3, paragraph['title'], f'deep:{n}') + prose(paragraph['body']) + "\n\n"
        out += details("沿着观察继续读", deep) + "\n"
        out += details("看系统对象与关系", object_relations(item)) + "\n"
        out += "## 迁移练习\n\n换一个场景，再用刚才的机制判断一次。\n\n" + question_prompt(item["quiz"]) + "\n" + details("看答案与理由", question_answer(item["quiz"])) + "\n"
    if incident and item.get("debrief", {}).get("note"):
        out += details("补充说明", prose(item["debrief"]["note"])) + "\n"
    if "contrast" in item:
        out += comparison_markdown(item["contrast"])
    out += "## 独立复现与预检\n\n"
    lab = prose(item["lab"]["requires"]) + "\n\n"
    lab += ("以下命令用于自有隔离环境中的独立复现。" if incident else "") + "先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。\n\n"
    lab += code("\n".join(item["lab"]["commands"]), "bash") + "\n预期与验证：" + prose(item["lab"]["expect"]) + "\n\n"
    out += (details("看隔离环境的前提与复现方法", lab) if incident else lab) + "\n"
    out += "## 清理\n\n"
    out += (details("看实验清理与回读", prose(item["lab"]["cleanup"])) if incident else prose(item["lab"]["cleanup"])) + "\n\n"
    out += "## 关联实测\n\n"
    measured = ""
    if related_observations:
        for observation in related_observations:
            measured += f"- [{prose(observation['title'])}](observation-{observation['id']}.md)：{prose(observation['boundary'])}\n"
    else:
        measured += "本条采用阅读与自行验证，复现条件见上文。\n"
    out += (details("看另做的实测与适用范围", measured) if incident else measured) + "\n"
    source = prose(item["source"]["kind"]) + "：" + prose(item["source"]["note"]) + "\n\n"
    if "evidence" in item:
        source += "证据说明：" + prose(item["evidence"]) + "\n\n"
    source += f"内容修订：{item['revision']}。\n\n"
    for k, label in (("factDate", "事实日期"), ("testedEnvironment", "适用环境")):
        if k in item["source"]:
            source += label + "：" + prose(item["source"][k]) + "\n\n"
    for link in item["source"]["links"]:
        source += f"- [{prose(link['title'])}](<{link['url']}>)\n"
    out += "## 来源\n\n" + details("看来源、版本与改编范围", source) + "\n"
    out += "## 关联课程与演练\n\n"
    linked = related_links(item['related'], titles)
    out += (details("继续读相关主题", linked) if incident else linked) + "\n"
    return preserve_anchors(out + license_footer(), item['id'])


def inline_markdown(nodes, in_table=False):
    out = ""
    for node in nodes:
        if isinstance(node, str):
            out += cell(node) if in_table else prose(node)
        elif "code" in node:
            out += "`" + (node["code"].replace("|", "\\|") if in_table else node["code"]) + "`"
        else:
            out += "<strong>" + inline_markdown(node["strong"], in_table) + "</strong>"
    return out


def course_question(q):
    body = inline_markdown(q["prompt"]) + "\n\n"
    body += "\n".join(f"{n}. {inline_markdown(c)}" for n, c in enumerate(q["choices"], 1)) + "\n\n"
    return body + details("看答案与理由", f"答案：第 {q['answer'] + 1} 项。\n\n{inline_markdown(q['reason'])}") + "\n"


def block_markdown(block, lesson):
    kind = block["type"]
    if kind == "text":
        return inline_markdown(block["text"]) + "\n\n"
    if kind == "code":
        return code(block["text"], block["language"]) + "\n"
    if kind == "note":
        return "\n>\n".join("> " + inline_markdown(x) for x in block["items"]) + "\n\n"
    if kind == "list":
        return "\n".join("- " + inline_markdown(x) for x in block["items"]) + "\n\n"
    if kind == "figure":
        return f"[在网页里操作这张机制图]({SITE}#/learn/{lesson['id']})\n\n"
    if kind == "predict":
        return "先猜一下：" + course_question(lesson["predictions"][block["index"]])
    rows = [block["head"], None, *block["rows"]]
    return "\n".join("| " + " | ".join("---" if r is None else inline_markdown(c, True) for c in (r or block["head"])) + " |" for r in rows) + "\n\n"


def lesson_markdown(lesson, part, related_observations, titles):
    # Bookmarks into the revision 1 text now open the top of the lesson.
    aliases = [x for x in dict.fromkeys(LEGACY_ANCHORS.get(lesson["id"], {}).values()) if x]
    out = f"# {prose(lesson['title'])}\n\n" + "".join(f'<a id="{html.escape(x, quote=True)}"></a>\n' for x in aliases) + ("\n" if aliases else "")
    out += f"第{NUMERALS[lesson['part'] - 1]}部分 {prose(part['title'])}\n\n{inline_markdown(lesson['lead'])}\n\n"
    out += f"[在网页里读这一课]({SITE}#/learn/{lesson['id']}) · 约 {lesson['minutes']} 分钟 · [课程目录](README.md) · [覆盖与实测](coverage.md)\n\n"
    out += "".join(block_markdown(b, lesson) for b in lesson["intro"])
    for section in lesson["sections"]:
        out += f"## {inline_markdown(section['title'])}\n\n" + "".join(block_markdown(b, lesson) for b in section["blocks"])
    out += "## 换个地方想一想\n\n" + course_question(lesson["quiz"])
    if related_observations:
        out += "## 关联实测\n\n" + "\n".join(f"- [{prose(o['title'])}](observation-{o['id']}.md)：{prose(o['boundary'])}" for o in related_observations) + "\n\n"
    out += "## 来源\n\n" + prose(lesson["evidence"]) + "\n\n"
    out += "\n".join(f"- [{prose(x['title'])}](<{x['url']}>)：{prose(x['note'])}" for x in lesson["sources"]) + "\n\n"
    if lesson["cases"]:
        out += "## 相关的值班\n\n" + related_links(lesson["cases"], titles) + "\n"
    return out + license_footer()


def curriculum(outline, lessons, incidents, observations, version):
    result = {}
    items = [*lessons, *incidents]
    readable = {item["id"]: item for item in lessons}
    titles = {item['id']: item['title'] for item in items}
    planned = sum(len(part["lessons"]) for part in outline["parts"])
    index = f"# Kube Atlas 课程书\n\n{len(outline['parts'])} 个部分连成一条线，跟着同一个小程序，从一个进程读到一群集群。共 {planned} 课，现在可以读 {len(lessons)} 课。演练从影响开始，自选检查，再判断和复验。\n\n"
    index += f"[{prose(lessons[0]['title'])}]({lessons[0]['id']}.md) · [{prose(titles['service-selector'])}](service-selector.md) · [覆盖与实测](coverage.md)\n\n"
    index += "完整脚本包：[Linux](../../labs/linux/README.md)、[Kubernetes](../../labs/kubernetes/README.md)。\n\n"
    coverage = "# 课程与实测覆盖\n\n各项实测的适用范围见记录自身的日期、版本与边界。\n\n"
    coverage += "| 条目 | 类型与来源 | 可回放记录 | 预检、操作、清理与限制 |\n| --- | --- | --- | --- |\n"
    for number, part in enumerate(outline["parts"]):
        index += f"## 第{NUMERALS[number]}部分 {prose(part['title'])}\n\n{prose(part['question'])}\n\n"
        for planned_lesson in part["lessons"]:
            item = readable.get(planned_lesson["id"])
            index += f"- [{prose(item['title'])}]({item['id']}.md) · {item['minutes']} 分钟\n" if item else f"- {prose(planned_lesson['title'])}（正在写）\n"
        if part["cases"]:
            index += "\n学到这里可以接的班：" + "、".join(f"[{prose(titles[x])}]({x}.md)" for x in part["cases"]) + "\n"
        index += "\n"
    index += "## 值班演练\n\n"
    for position, item in enumerate(items):
        related = [x for x in observations if item["id"] in x["related"]]
        rewritten = "sections" in item
        body = lesson_markdown(item, outline["parts"][item["part"] - 1], related, titles) if rewritten else item_markdown(item, related, titles)
        neighbors = []
        if position:
            previous = items[position - 1]
            neighbors.append(f"上一篇：[{prose(previous['title'])}]({previous['id']}.md)")
        if position + 1 < len(items):
            following = items[position + 1]
            neighbors.append(f"下一篇：[{prose(following['title'])}]({following['id']}.md)")
        body = body.replace(license_footer(), " · ".join(neighbors) + "\n\n" + license_footer())
        result[f"docs/curriculum/{item['id']}.md"] = body.encode()
        links = "、".join(f"[{cell(x['title'])}](observation-{x['id']}.md)" for x in related) or "阅读与自行验证"
        if rewritten:
            coverage += f"| [{cell(item['title'])}]({item['id']}.md) | 课程 | {links} | {cell(item['evidence'])}；[来源]({item['id']}.md#来源) |\n"
            continue
        incident = item["group"] == "incidents"
        if incident:
            index += f"{item['order']}. [{prose(item['title'])}]({item['id']}.md) · {item['minutes']} 分钟\n"
        scope = {
            "现场实测": "关联限于记录内步骤，其他分支按课文另验",
            "笔记实测": "历史观察，先核对版本与本课改编范围",
            "公开复盘": "原文事实与演练分支分别说明",
            "教学推演": "模型与样例，手动复现须核对环境",
        }[item["source"]["kind"]]
        coverage += f"| [{cell(item['title'])}]({item['id']}.md) | {'演练' if incident else '课程'} · {item['source']['kind']} | {links} | {scope}；[预检与操作]({item['id']}.md#独立复现与预检)、[清理]({item['id']}.md#清理)、[来源与边界]({item['id']}.md#来源) |\n"
    index += "\n## 实测回放\n\n"
    for observation in observations:
        name = f"observation-{observation['id']}.md"
        result["docs/curriculum/" + name] = observation_markdown(observation, titles).encode()
        index += f"- [{prose(observation['title'])}]({name}) · {observation['date']}\n"
    index += "\n" + details("查看内容标识", f"内容版本：`{version}`。") + "\n"
    result["docs/curriculum/README.md"] = (index + license_footer()).encode()
    result["docs/curriculum/coverage.md"] = (coverage + "\n" + license_footer()).encode()
    return result


def archive(inputs, group):
    buffer = io.BytesIO()
    prefix = f"labs/{group}/"
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_STORED) as z:
        for path, data in sorted(inputs.items()):
            if path.startswith(prefix):
                info = zipfile.ZipInfo(group + "/" + path[len(prefix):], (1980, 1, 1, 0, 0, 0))
                info.create_system = 3
                info.external_attr = (stat.S_IFREG | 0o644) << 16
                info.compress_type = zipfile.ZIP_STORED
                z.writestr(info, data)
    return buffer.getvalue()
