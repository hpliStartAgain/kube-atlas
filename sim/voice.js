import {redisAllowed} from './policy.js';
import {tokens,parse} from './shell.js';
import {imageAvailable} from './controllers.js';
import {dnsAllowed} from './scenario.js';
export const recovered={
 'service-selector':'首页能进了，两个后端都回到名单里。再从 client 请求一次。',
 'api-storm':'十几分钟后，Pod LIST 降到每秒 0.3 次，DNS 和健康检查也稳了。',
 'cni-fail':'新副本拿到地址了，积压只剩 37 个。再看一次任务队列。',
 'cpu-latency':'这几台都换上新内核了，p99 降到 42 ms。再看一分钟的限流增量。',
 'cri-timeout':'下一轮重试启动成功了，导出 p95 回到 0.917 秒。',
 'disk-pressure':'临时文件不再堆积，磁盘使用率降到 25%。看看驱逐还会不会继续。',
 'dns-delay':'五秒的解析尖峰下去了，这次最慢也不到 2 ms。',
 'missing-rule':'规则回来了，六台节点都重新报 Ready。再请求一下原来的入口。',
 'mount-fail':'卷交给新节点了，附件上传返回 201。维护窗口可以结束了。',
 'oom-restart':'两小时十分钟后再看，新副本没有 OOM，队列只剩 40 个任务。',
 'pending-fit':'四个副本都跑起来了，队列从 1840 降到 12。',
 'policy-deny':'DNS 查到了，加购也返回 200。现在一笔请求只要 87 ms。',
 'priority-chain':'生产的九个 ingester 都可写了，十次写入全部成功。',
 'probe-loop':'预热跑完了，三个副本不再被存活检查打断，订单接口回了 200。',
 'pull-fail':'四个副本都跑在兼容的节点上了，导出用时回到 4.8 秒。',
 'pvc-pending':'卷和 Pod 都落在 zone-b，汇总页现在大约 0.4 秒。',
 'rollout-stuck':'四个新副本都就绪了，促销页返回 200，线上版本是 1.8.0。',
};
export function recoveryText(world,scenario){
 if(scenario.id==='priority-chain'&&world.host.priorityRolloutAt!==undefined)return '生产副本都就绪了，high 优先级已生效。这轮整组重建过，tenant-b 也被抢占过，看看它的副本和剩余容量。';
 if(scenario.id==='oom-restart'&&Object.values(world.objects).some(o=>o.kind==='Deployment'&&o.metadata.name==='imgworker'&&o.spec.template.spec.containers[0].resources?.limits?.memory!=='512Mi'))return 'OOM 暂时停了，内存上限也提高了。并发仍是原来的值，节点预算和后续增长还要看。';
 if(scenario.id==='dns-delay'&&!Object.values(world.objects).some(o=>o.kind==='DaemonSet'&&o.metadata.name==='node-local-dns'))return 'cart 的 glibc 查询先绕开了问题，节点上的 conntrack 路径没变，其他应用仍可能受影响。';
 if(scenario.id==='cpu-latency'&&!world.host.kernelFixed)return '去掉配额后，p99 下来了，CPU 预算也没了。旧内核还在，节点负载要继续看住。';
 if(scenario.id==='pvc-pending'&&world.host.zoneCapacity&&Object.values(world.objects).some(o=>o.kind==='PersistentVolumeClaim'&&o.spec.storageClassName!=='fast-ssd-wffc'))return '新加的 zone-a 节点接上了原来的卷，汇总页回到 0.4 秒。恢复用了额外的节点。';
 if(scenario.id==='pvc-pending'&&Object.values(world.objects).some(o=>o.kind==='Deployment'&&o.metadata.name==='report-cache'&&!o.spec.template.spec.nodeSelector?.pool))return '卷和 Pod 在 zone-a 接上了，汇总页回到 0.4 秒。原来的 batch 池约束已被移除。';
 if(scenario.id==='pending-fit'&&world.host.capacityAdded&&Object.values(world.objects).some(o=>o.kind==='Deployment'&&o.spec.template.spec.containers[0].resources?.requests?.memory==='6Gi'))return '新增三台通用节点后，四个副本跑起来了。每个副本仍按 6Gi 预留内存，节点预算涨了。';
 if(scenario.id==='pull-fail'&&world.host.armPoolRemoved)return '四个副本转到 amd64 后，导出回到 4.8 秒。整个 arm64 池也下线了，容量和架构余量都少了。';
 if(scenario.id==='policy-deny'&&!dnsAllowed(world))return '直接连 Redis 后，加购回到 87 ms。DNS 仍被出口策略拦着，Pod IP 变了还得改配置。';
 return recovered[scenario.id];
}
export function consequence(world,scenario,line){
 const id=scenario.id;let a=[],p;try{a=tokens(line);if(['k','kubectl'].includes(a[0]))p=parse(['kubectl',...a.slice(1)]);}catch{return '';}
 if(p&&['label','annotate','taint','cordon','uncordon','drain'].includes(p.verb))return '';
 const has=re=>re.test(line),writes=p&&['patch','set','scale','rollout','delete','apply'].includes(p.verb),app=scenario.config.workload;
 if(id==='service-selector'&&writes&&has(/atlas-web/))return '入口还没接通，selector 和 targetPort 要与 Pod 对上。';
 if(id==='api-storm'&&p?.verb==='rollout'&&p.resource==='restart'&&has(/coredns/))return 'DNS 副本换了一轮，高频 LIST 的遥测进程还在，API 请求量没有降下来。';
 if(id==='cni-fail'&&has(/^(?:systemctl restart containerd|rm .*\/var\/lib\/cni)/))return '孤儿占用还没释放。活跃租约要保留下来。';
 if(id==='cpu-latency'&&writes&&has(/search-api/)){if(p.verb==='scale')return '副本数变了，单个副本仍在旧内核上受限流影响。';if(has(/resources|limits|requests/))return 'CPU 预算变了，内核的配额回归还在。看看每台节点的 KERNEL-VERSION。';}
 if(id==='cri-timeout'&&(has(/^systemctl restart containerd|^crictl (?:rm|rmp|stop)/)||p?.verb==='delete'&&p.kind==='Pod'))return '创建被打断了一次。kubelet 会重试，保留事件和日志再等一轮。';
 if(id==='disk-pressure'){if(has(/^crictl rmi/))return '清掉的是镜像，活跃容器的可写层还占着磁盘。';if(writes&&has(/pdf-render/) &&has(/ephemeral-storage|emptyDir|volumeMounts/))return '临时存储配置变了，清理失败路径的程序还需要一起换掉。';}
 if(id==='dns-delay'&&writes&&has(/coredns|RES_OPTIONS/))return 'DNS 副本或客户端选项变了，节点上那条 UDP conntrack 路径还没绕开。';
 if(id==='missing-rule'&&has(/^systemctl restart systemd-networkd|^apt-get|^printf/))return '配置有变动，丢掉的策略路由还没回来。要让 CNI Agent 重建规则。';
 if(id==='mount-fail'&&p?.verb==='scale'&&has(/wiki/))return '副本数变了，RWO 卷还在旧节点上。新旧副本同时等卷，发布就停在这里。';
 if(id==='oom-restart'&&writes&&has(/imgworker/)&&has(/scale|resources|WORKER_CONCURRENCY/))return '并发和内存预算还没配齐。配置改完还要重建 worker，再看 OOM 和队列。';
 if(id==='pending-fit'&&writes&&has(/report-worker/)&&has(/resources|requests|nodeSelector|tolerations|scale/))return 'scheduler 仍按 requests 找余量，当前请求量还放不进去。';
 if(id==='policy-deny'&&writes){if(dnsAllowed(world)&&redisAllowed(world)&&!dnsAllowed(world,'shop','TCP'))return '普通 DNS 查询和加购通了，TCP 53 还没放行，大应答回退仍会失败。';if(!dnsAllowed(world))return '这条策略还没放行 cart 的 DNS 出口。看清选择器、目的和 UDP 53。';}
 if(id==='priority-chain'&&writes&&has(/ingester/))return '抢占和资源竞争还在。PDB 挡不住 scheduler 抢占。';
 if(id==='probe-loop'&&writes&&has(/orders-api/)){
  const image=Object.values(world.objects).find(o=>o.kind==='Deployment'&&o.metadata.name===app)?.spec.template.spec.containers[0].image;
  if(!imageAvailable(scenario,image))return '这个镜像拉不下来，新副本停在 ImagePullBackOff。先换回可用镜像。';
  if(world.host.schemaMismatch)return '副本退到了 3.7.2，数据库已经迁移到 412。换回 3.8.0，再留足启动时间。';
  if(has(/resources|livenessProbe|startupProbe|rollout/))return '44 秒的预热仍会撞上存活检查。再看启动窗口和重启数。';
 }
 if(id==='pull-fail'&&writes&&has(/report-api/)&&has(/imagePullPolicy|rollout/))return '拉取策略变了，镜像索引仍没有 arm64 清单；重复拉取也拿不到。';
 if(id==='pvc-pending'&&writes&&has(/report-cache|pv-/)&&has(/nodeAffinity|nodeSelector|volumeName|storageClassName/))return '卷和 Pod 的区域还没对上，声明不会把磁盘搬到另一个区域。';
 if(id==='rollout-stuck'&&p?.verb==='rollout'&&p.resource==='undo'){
  const image=Object.values(world.objects).find(o=>o.kind==='Deployment'&&o.metadata.name==='web')?.spec.template.spec.containers[0].image;
  return image?.endsWith(':1.7.4')?'旧版 1.7.4 已恢复服务，促销功能还没上线。补好配置后再发 1.8.0。':'新副本还缺 features.yaml，促销页仍不可用。';
 }
 if(id==='rollout-stuck'&&writes&&has(/web/)&&has(/maxUnavailable|maxSurge/))return '发布参数变了，features.yaml 仍没加载。新副本需要配置才能提供促销功能。';
 return '';
}
