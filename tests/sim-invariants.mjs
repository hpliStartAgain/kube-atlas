import {artifacts} from './helpers/artifacts.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createWorld,exec,health,applyLegacy,mapState} from '../web/sim/index.js';
import {ageSeconds,quantity} from '../web/sim/scenario.js';
import {allocationTotals} from '../web/sim/accounting.js';
import {parse,tokens} from '../web/sim/shell.js';
const directory=new URL('../web/sim/cases/',import.meta.url);
const scenarios=await Promise.all(fs.readdirSync(directory).map(async file=>(await import(new URL(file,directory))).default));
export const terminalRepairs={
 'missing-rule':["node use node-b", "printf '[Network]\\nManageForeignRoutes=no\\nManageForeignRoutingPolicyRules=no\\n' > /etc/systemd/networkd.conf.d/10-keep-cni.conf", "crictl stop cni-agent", "node use node-c", "printf '[Network]\\nManageForeignRoutes=no\\nManageForeignRoutingPolicyRules=no\\n' > /etc/systemd/networkd.conf.d/10-keep-cni.conf", "crictl stop cni-agent", "node use node-e", "printf '[Network]\\nManageForeignRoutes=no\\nManageForeignRoutingPolicyRules=no\\n' > /etc/systemd/networkd.conf.d/10-keep-cni.conf", "crictl stop cni-agent"],
 'cni-fail':['cni-gc --check','sleep 300','cni-gc --check','cni-gc --release-orphans atlas-net'],
 'cpu-latency':['node use node-a','dnf update kernel','reboot','node use node-b','dnf update kernel','reboot','node use node-c','dnf update kernel','reboot','kubectl uncordon node-a','kubectl uncordon node-b','kubectl uncordon node-c'],
 'priority-chain':['kubectl scale deploy/ingester -n tenant-b --replicas=0','clusterctl scale metrics --nodes=2'],
};
export function repairs(s){return terminalRepairs[s.id]||s.legacy.find(f=>f.correct).command.split('\n').filter(l=>!l.startsWith('#'));}
const snap=w=>JSON.stringify([w.objects,w.host,w.rollouts]);
let assertions=0;const check=(value,message)=>{assertions++;assert.ok(value,message);};
function run(w,s,line){const before=snap(w),r=exec(w,s,line),after=snap(w);check(r.changed===(before!==after),s.id+' changed matches state: '+line);return r;}
function ledgerInvariant(w,s){
 const totals=allocationTotals(w.objects);
 for(const node of Object.values(w.objects).filter(o=>o.kind==='Node')){
  const a=totals.get(node.metadata.name)||{cpu:0,memory:0,limitCpu:0,limitMemory:0};
  for(const resource of ['cpu','memory'])check(a[resource]<=quantity(node.status.allocatable[resource])+1e-7,s.id+' '+node.metadata.name+' allocated '+resource+' within allocatable: '+a[resource]);
  const r=exec(w,s,'kubectl describe node '+node.metadata.name),text=r.out.split('Allocated resources:')[1];check(text,s.id+' ordinary describe has allocation '+node.metadata.name);
  for(const resource of ['cpu','memory']){const match=text.match(new RegExp('\\b'+resource+'\\s+(\\S+)\\s+\\([^)]*\\)\\s+(\\S+)'));check(match&&Math.abs(quantity(match[1])-a[resource])<1e-5&&Math.abs(quantity(match[2])-a[resource==='cpu'?'limitCpu':'limitMemory'])<1e-5,s.id+' describe '+resource+' equals Pod ledger '+node.metadata.name+': '+text);}
 }
 const pods=JSON.parse(exec(w,s,'kubectl get po -A -o json').out).items;check(pods.length===Object.values(w.objects).filter(o=>o.kind==='Pod').length,s.id+' ordinary get exposes complete Pod inventory');
 const deploy=JSON.parse(exec(w,s,'kubectl get deploy -A -o json').out).items;
 for(const d of deploy){const owned=pods.filter(p=>p.metadata.namespace===d.metadata.namespace&&p.metadata.labels?.app===d.metadata.name),ready=owned.filter(p=>p.status.containerStatuses?.every(c=>c.ready)).length;check((d.status.readyReplicas||0)===ready,s.id+' ordinary Deployment readiness equals Pods '+d.metadata.name);}
 const nodes=JSON.parse(exec(w,s,'kubectl get no -o json').out).items;check(nodes.length===Object.values(w.objects).filter(o=>o.kind==='Node').length,s.id+' ordinary Node inventory');
 const events=JSON.parse(exec(w,s,'kubectl get events -A -o json').out).items;check(events.length===Object.values(w.objects).filter(o=>o.kind==='Event').length,s.id+' ordinary Event inventory');
 const top=exec(w,s,'kubectl top nodes --no-headers').out;for(const node of nodes){const source=w.objects['Node/_/'+node.metadata.name],line=top.split('\n').find(l=>l.split(/\s+/)[0]===node.metadata.name);check(line&&line.includes(source._usage.cpu)&&line.includes(source._usage.memory),s.id+' top Node equals measured usage '+node.metadata.name);}
}
function objectInvariant(w,s){
 ledgerInvariant(w,s);
 for(const o of Object.values(w.objects)){
  if(o.kind==='Node'){check(Number(o._usage?.cpu?.replace('m',''))/1000<=Number(o.status.allocatable?.cpu||4),s.id+' node CPU within capacity');check(quantity(o._usage?.memory||'0Mi')<=quantity(o.status.allocatable?.memory||'16Gi'),s.id+' node memory within capacity');}if(o.kind==='Node')check(ageSeconds(o._age)>=3600||o.metadata.creationTimestamp||o._createdAt>=s.start.t,s.id+' node established age');
  if(o.kind==='Service'){const d=Object.values(w.objects).find(x=>x.kind==='Deployment'&&x.metadata.namespace===o.metadata.namespace&&x.metadata.name===o.metadata.name);if(d)check(ageSeconds(o._age)>=ageSeconds(d._age),s.id+' Service age');}
 }
 const ips=Object.values(w.objects).filter(o=>o.kind==='Pod'&&!o.spec.hostNetwork&&o.status.podIP).map(o=>o.status.podIP);check(ips.length===new Set(ips).size,s.id+' unique workload IPs');
 for(const p of Object.values(w.objects).filter(o=>o.kind==='Pod'&&o.status.phase==='Pending'&&o.spec.nodeName))check(p.status.containerStatuses?.some(c=>['ImagePullBackOff','ErrImagePull','ContainerCreating','CreateContainerError','PodInitializing','FailedMount'].includes(c.state?.waiting?.reason)),s.id+' assigned Pending Pod has a visible container or volume wait reason');
 for(const p of Object.values(w.objects).filter(o=>o.kind==='Pod'&&o.status.display==='Pending'))check(!p.spec.nodeName&&!p.status.podIP,s.id+' unscheduled Pod has no assigned node or address');
 if(health(w,s).ok){check(Object.values(w.objects).filter(o=>o.kind==='Node').every(o=>o.status.conditions?.find(c=>c.type==='Ready')?.status==='True'),s.id+' healthy nodes');const pods=Object.values(w.objects).filter(o=>o.kind==='Pod'&&o.metadata.namespace===s.config.namespace&&o.metadata.labels?.app===s.config.workload);check(pods.every(p=>p.status.containerStatuses?.every(c=>c.ready)),s.id+' healthy workload replicas');}
}
const rescue={
 'service-selector':['kubectl apply -f pods.yaml',`kubectl patch svc/atlas-web -n atlas-lab -p '{"spec":{"ports":[{"name":"http","port":80,"targetPort":8080}],"selector":{"app":"web"}}}'`],
 'mount-fail':['kubectl scale deploy/wiki -n wiki --replicas=1'],
 'cri-timeout':['systemctl start containerd','sleep 120'],
 'probe-loop':['kubectl set image deploy/orders-api -n shop orders-api=registry.example/atlas/orders-api:3.8.0'],
 'cpu-latency':['kubectl scale deploy/search-api -n search --replicas=3'],
 'missing-rule':['sleep 180'],
};
for(const s of scenarios){
 let w=createWorld(s.id,s);objectInvariant(w,s);check(s.reactions.length===2&&s.reactions.every(r=>typeof r.say==='string'&&!r.say.includes('状态变了，业务还没回来')),s.id+' case-specific reaction contract');
 const aging=createWorld(s.id,s),births=Object.fromEntries(Object.entries(aging.objects).map(([k,o])=>[k,o._createdAt??aging.t-ageSeconds(o._age)])),beforeTime=aging.t;run(aging,s,'sleep 65');for(const [k,o] of Object.entries(aging.objects))if(k in births)check(aging.t-(o._createdAt??aging.t-ageSeconds(o._age))>=beforeTime-births[k],s.id+' object age never moves backwards: '+k);
 for(const cmd of ['kubectl version','kubectl cluster-info','kubectl api-resources','kubectl get all -A','kubectl get deploy,rs -A','kubectl get svc,ep -A','kubectl get pvc,pv -A']){const r=run(w,s,cmd);check(r.code===0,s.id+' familiar command: '+cmd);}
 for(const tool of Object.keys(s.tools)){for(const suffix of ['', ' --help'])check(run(w,s,tool+suffix).code===0,s.id+' advertised usage: '+tool+suffix);}
 const wide=run(w,s,'kubectl get nodes -o wide').out;for(const column of ['INTERNAL-IP','OS-IMAGE','KERNEL-VERSION','CONTAINER-RUNTIME'])check(wide.includes(column),s.id+' wide node '+column);
 const top=run(w,s,'kubectl top pods -A').out;for(const pod of Object.values(w.objects).filter(o=>o.kind==='Pod'&&o.status.phase!=='Running'))check(!top.includes(pod.metadata.name),s.id+' pending excluded from metrics');
 const dns=Object.values(w.objects).filter(o=>o.kind==='Service'&&o.metadata.namespace==='kube-system'&&o.metadata.name==='kube-dns');if(Object.values(w.objects).some(o=>o.kind==='Deployment'&&o.metadata.name==='coredns'))check(dns.length===1&&dns[0].spec.ports.every(p=>p.port===53),s.id+' DNS service');
 check(!Object.values(w.objects).some(o=>o.kind==='Service'&&o.metadata.name==='toolbox'),s.id+' toolbox is a client');
 for(const [i,f] of s.legacy.entries())if(!f.correct){const q=createWorld(s.id,s);run(q,s,f.command);ledgerInvariant(q,s);for(const cmd of rescue[s.id]||[])run(q,s,cmd);for(const cmd of repairs(s))run(q,s,cmd);check(health(q,s).ok,s.id+' wrong '+i+' is recoverable');objectInvariant(q,s);}
 for(const cmd of repairs(s))run(w,s,cmd);check(health(w,s).ok,s.id+' terminal repair');objectInvariant(w,s);
 const badTime=run(w,s,'rm -rf /');check(badTime.say.includes('跳板机'),s.id+' unsupported host wording');
 console.log('PASS invariants',s.id);
}
const cpu=scenarios.find(s=>s.id==='cpu-latency'),cw=createWorld(cpu.id,cpu),first=health(cw,cpu).value;
run(cw,cpu,'node use node-a');run(cw,cpu,'dnf update kernel');check(!health(cw,cpu).ok&&health(cw,cpu).value===first,'install waits for reboot');run(cw,cpu,'reboot');check(health(cw,cpu).value<first&&!health(cw,cpu).ok,'one node improves a subset');
const mount=scenarios.find(s=>s.id==='mount-fail'),mw=createWorld(mount.id,mount);run(mw,mount,'kubectl scale deploy/wiki -n wiki --replicas=2');run(mw,mount,`kubectl patch deploy/wiki -n wiki --type=merge -p '{"spec":{"strategy":{"type":"Recreate","rollingUpdate":null}}}'`);check(!mw.objects['Pod/wiki/wiki-5c8d7f6b9-k4m2x'],'Recreate removes old writer');check(new Set(Object.values(mw.objects).filter(p=>p.kind==='Pod'&&p.metadata.namespace==='wiki').map(p=>p.spec.nodeName)).size===1,'RWO writers share one node');
const cri=scenarios.find(s=>s.id==='cri-timeout'),rw=createWorld(cri.id,cri);run(rw,cri,'kubectl delete pod report-api-6f7d9c8b5-x4k2m -n report');check(Object.values(rw.objects).find(o=>o.kind==='Pod'&&o.metadata.namespace==='report')._createdAt===cri.start.t,'replacement starts at zero age');run(rw,cri,'sleep 120');check(health(rw,cri).ok,'runtime retry converges after deletion');
const policy=scenarios.find(s=>s.id==='policy-deny'),pw=createWorld(policy.id,policy);const bypass=run(pw,policy,'kubectl set env deploy/cart -n shop REDIS_ADDR=198.51.100.84:6379');check(health(pw,policy).ok&&bypass.say.includes('DNS 仍'),'Redis bypass recovers business without claiming DNS repair');check(run(pw,policy,'kubectl exec deploy/cart -n shop -- nslookup redis.shop.svc.cluster.local').code===1,'DNS still blocked after Redis bypass');
const pvc=scenarios.find(s=>s.id==='pvc-pending'),vw=createWorld(pvc.id,pvc),zone=run(vw,pvc,`kubectl patch deploy/report-cache -n cache --type=merge -p '{"spec":{"template":{"spec":{"nodeSelector":null}}}}'`);check(health(vw,pvc).ok&&zone.say.includes('zone-a')&&!zone.say.includes('zone-b'),'volume recovery names actual zone');
const pvCapacity=createWorld(pvc.id,pvc);run(pvCapacity,pvc,pvc.legacy[3].command);check(health(pvCapacity,pvc).ok&&pvCapacity.objects['Node/_/node-a4'].metadata.labels['topology.kubernetes.io/zone']==='zone-a'&&Object.values(pvCapacity.objects).find(o=>o.kind==='Pod'&&o.metadata.namespace==='cache').spec.nodeName==='node-a4','new zone-a capacity is materialized and used');
const fit=scenarios.find(s=>s.id==='pending-fit'),fitCapacity=createWorld(fit.id,fit),oldNodes=Object.values(fitCapacity.objects).filter(o=>o.kind==='Node').length;run(fitCapacity,fit,fit.legacy[1].command);check(health(fitCapacity,fit).ok&&Object.values(fitCapacity.objects).filter(o=>o.kind==='Node').length===oldNodes+3,'new general capacity is materialized');check(Object.values(fitCapacity.objects).filter(o=>o.kind==='Pod'&&o.metadata.namespace==='batch').every(p=>['node-d','node-e','node-f'].includes(p.spec.nodeName)),'large requests use new general nodes');


for(const s of scenarios)for(const phase of ['before','after']){const w=createWorld(s.id,s);if(phase==='after')applyLegacy(w,s,{type:'fix',data:{index:s.legacy.findIndex(f=>f.correct)}});for(const line of ['uname -r','df -h','free -m','date']){const result=exec(w,s,line),expected=line.startsWith('uname')?'kernel':line.startsWith('df')?'df':null;check(result.seen.filter(k=>k.startsWith('Observation/')).every(k=>s.observations.some(p=>k==='Observation/_/'+p.id)),s.id+' only case observations enter seen: '+line);if(!expected||!s.observations.some(p=>p.id===expected))check(result.seen.length===0,s.id+' unrelated host read has no seen: '+line);else check(result.seen.includes('Observation/_/'+expected),s.id+' relevant host read is observed: '+line);}}
for(const s of scenarios)for(const phase of ['before','after']){
 const w=createWorld(s.id,s);if(phase==='after')applyLegacy(w,s,{type:'fix',data:{index:s.legacy.findIndex(f=>f.correct)}});
 for(const resource of ['pods','deployments','services','events','all']){const line=`kubectl get ${resource} -n absent --no-headers | wc -l`,r=exec(w,s,line);check(r.code===0&&r.out==='0',s.id+' '+phase+' empty stdout count '+resource);}
 for(const probe of s.observations){

 let header;for(const line of probe[phase].split('\n')){const cells=line.trim().split(/\s{2,}|\t/);if(cells.includes('NAME')&&cells.includes('AGE'))header=cells;else if(header){const name=cells[header.indexOf('NAME')],expected=cells[header.indexOf('AGE')],o=Object.values(w.objects).find(o=>o.metadata.name===name);if(o&&expected&&/^\d+[smhd]/.test(expected)){const scale={s:1,m:60,h:3600,d:86400}[expected.match(/[smhd]$/)?.[0]],actual=w.t-o._createdAt;check(Math.abs(actual-ageSeconds(expected))<scale+10,s.id+' '+phase+' object AGE matches original '+o.kind+'/'+name+': '+expected);}}}
 }
}
for(const id of ['cni-fail','disk-pressure','missing-rule']){
 const s=scenarios.find(s=>s.id===id),w=createWorld(id,s);exec(w,s,'kubectl get pods -A');exec(w,s,'kubectl get nodes');if(id==='disk-pressure')exec(w,s,'crictl stats');
 const before=mapState(w,s);for(const node of before.nodes.filter(n=>n.shown)){check(!['True','False','Unknown'].includes(node.reading),id+' node status uses Ready words');if(node.kind==='Pod'&&node.state==='warning')check(['ContainerCreating','CreateContainerError','ImagePullBackOff','CrashLoopBackOff','Pending','Running'].includes(node.reading),id+' waiting status is not truncated');}
 applyLegacy(w,s,{type:'fix',data:{index:s.legacy.findIndex(f=>f.correct)}});const stale=mapState(w,s).nodes.filter(n=>n.shown&&n.reading==='有变化，再查一次');check(stale.length>0,id+' changed observed object becomes stale');check(stale.every(n=>n.state!=='warning'),id+' stale state is neutral');
 exec(w,s,'kubectl get pods -A');exec(w,s,'kubectl get nodes');if(id==='disk-pressure')exec(w,s,'crictl stats');check(mapState(w,s).nodes.filter(n=>n.shown&&['Pod','Node','Observation'].includes(n.kind)).every(n=>n.reading!=='有变化，再查一次'),id+' reread refreshes actual values');
}
const completeStatuses=new Set();
for(const s of scenarios){const w=createWorld(s.id,s),pod=Object.values(w.objects).find(o=>o.kind==='Pod'&&['ContainerCreating','CreateContainerError','ImagePullBackOff','CrashLoopBackOff'].includes(o.status.display));if(pod){const status=pod.status.display;exec(w,s,`kubectl get pod/${pod.metadata.name} -n ${pod.metadata.namespace} -o jsonpath='{.status.containerStatuses[0].state.waiting.reason}'`);check(mapState(w,s).nodes.some(n=>n.key==='Pod/'+pod.metadata.namespace+'/'+pod.metadata.name&&n.reading===status),s.id+' map preserves full '+status);completeStatuses.add(status);}}
check(completeStatuses.size===4,'all four long container statuses are verified');
const partialScene=scenarios.find(s=>s.id==='pending-fit'),partialWorld=createWorld(partialScene.id,partialScene);
check(run(partialWorld,partialScene,'kubectl set resources deploy/report-worker -n batch --requests=cpu=3,memory=640Mi --limits=cpu=3,memory=1Gi').code===0,'partial capacity command succeeds');
let partialPods=Object.values(partialWorld.objects).filter(o=>o.kind==='Pod'&&o.metadata.namespace==='batch');check(partialPods.filter(p=>p.status.display==='Running'&&p.spec.nodeName&&p.status.containerStatuses.every(c=>c.ready)).length===3,'three fitting replicas start and become ready');check(partialPods.filter(p=>p.status.display==='Pending'&&!p.spec.nodeName).length===1,'only the unplaced replica stays Pending');check(partialWorld.objects['Deployment/batch/report-worker'].status.readyReplicas===3,'Deployment reports three of four replicas ready');check(partialWorld.objects['Deployment/batch/report-worker'].status.conditions.find(c=>c.type==='Progressing').reason!=='NewReplicaSetAvailable','partial rollout does not claim completion');check(!health(partialWorld,partialScene).ok&&health(partialWorld,partialScene).value>12&&health(partialWorld,partialScene).value<1840,'partial readiness improves queue without declaring recovery');objectInvariant(partialWorld,partialScene);
run(partialWorld,partialScene,'kubectl set resources deploy/report-worker -n batch --requests=cpu=250m,memory=640Mi --limits=cpu=1,memory=1Gi');run(partialWorld,partialScene,'kubectl scale deploy/report-worker -n batch --replicas=60');partialPods=Object.values(partialWorld.objects).filter(o=>o.kind==='Pod'&&o.metadata.namespace==='batch');check(partialPods.length===60,'all sixty requested replica objects exist');check(partialWorld.objects['Deployment/batch/report-worker'].status.updatedReplicas===60,'all sixty replicas use the current template');check(partialWorld.objects['Deployment/batch/report-worker'].status.readyReplicas===partialPods.filter(p=>p.status.containerStatuses.every(c=>c.ready)).length,'large scale readiness matches actual Pod state');objectInvariant(partialWorld,partialScene);const replicaState=snap(partialWorld),tooMany=run(partialWorld,partialScene,'kubectl scale deploy/report-worker -n batch --replicas=129');check(tooMany.code!==0&&!tooMany.changed&&snap(partialWorld)===replicaState&&tooMany.out.includes('最多 128'),'replica limit is explicit and preserves world');
const droppedScene=scenarios.find(s=>s.id==='policy-deny'),droppedWorld=createWorld(droppedScene.id,droppedScene);run(droppedWorld,droppedScene,'kubectl delete netpol/allow-cart-to-redis -n shop');for(const command of ['nc -zv -w 2 198.51.100.84 6379','curl -m 2 http://198.51.100.84:6379','nslookup redis']){const result=run(droppedWorld,droppedScene,'kubectl exec deploy/cart -n shop -- '+command);check(result.code!==0&&/timed out/i.test(result.out)&&!/refused/i.test(result.out),'policy drop times out: '+command);}run(droppedWorld,droppedScene,'kubectl delete networkpolicies --all -n shop');for(const command of ['nc -zv -w 2 198.51.100.84 6380','curl -m 2 http://198.51.100.84:6380'])check(/Connection refused/.test(run(droppedWorld,droppedScene,'kubectl exec deploy/cart -n shop -- '+command).out),'allowed connection to closed port is refused: '+command);
const componentAudit=[];let fullProbeCount=0,readComponentCount=0;
for(const s of scenarios)for(const phase of ['before','after'])for(const probe of s.observations){
 const fresh=()=>{const w=createWorld(s.id,s);if(phase==='after')applyLegacy(w,s,{type:'fix',data:{index:s.legacy.findIndex(f=>f.correct)}});return w;};
 const command=phase==='after'?probe.afterCommand||probe.command:probe.command;
 check(exec(fresh(),s,command).facts.includes(probe.id),s.id+' '+phase+' full probe '+probe.id);fullProbeCount++;
 const w=fresh();let hasReading=false;
 for(const line of command.split('\n').filter(l=>l.trim()&&!l.trim().startsWith('#'))){const result=exec(w,s,line),read=result.out.trim()&&result.out.trim()!=='>';
  if(!read){check(result.code===0&&!result.unsupported,s.id+' supported setup/control '+line);check(!result.facts.includes(probe.id),s.id+' setup has no evidence');componentAudit.push({case:s.id,phase,probe:probe.id,line,classification:'setup/control',facts:[]});continue;}
  check(result.facts.includes(probe.id),s.id+' '+phase+' reading component supplies fact '+probe.id+': '+line);hasReading=true;readComponentCount++;
 }
 check(hasReading,s.id+' '+phase+' split probe produces evidence '+probe.id);
}
check(fullProbeCount===222,'all 111 probes audited in both states');
fs.writeFileSync(artifacts+'/engine-probe-components.json',JSON.stringify({fullProbeCount,readComponentCount,readingCommandsWithoutFact:[],commandsWithoutReading:componentAudit},null,2)+'\n');
// Final totals below include ledger and equivalent verification audits.
console.log(JSON.stringify({invariantAssertions:assertions,fullProbeCount,readComponentCount,setupCommands:componentAudit.length}));

function verificationForms(w,s,p){
 const raw=p.afterCommand||p.command,lines=raw.split('\n').filter(l=>l.trim()&&!l.startsWith('#'));
 if(p.id==='business'||p.id==='request'||p.id==='stats'&&raw.startsWith('curl')||p.id==='queue'||p.id==='svc-errors'||p.id==='write')return [raw.replace(/\bcurl (?:-sS|-s) /g,'curl --silent '),raw.replace(/\bcurl (?:-sS|-s) /g,'curl --silent --show-error ')];
 if(s.id==='api-storm'&&p.id==='dns')return ['dig +noall +comments checkout.shop.svc.cluster.local @203.0.113.10','dig @203.0.113.10 checkout.shop.svc.cluster.local +comments +noall'];
 if(p.id==='api-metrics'||s.id==='cpu-latency'&&p.id==='p99')return lines.slice(0,2);
 if(p.id==='leak-diff')return ['cni-gc --check atlas-net','cni-gc --check'];
 if(p.id==='cpu-stat')return ['kubectl exec -n search deploy/search-api -- cat /sys/fs/cgroup/cpu/cpu.stat',"kubectl exec deploy/search-api -n search -- grep -E 'nr_|throttled' /sys/fs/cgroup/cpu/cpu.stat"];
 if(p.id==='memevents')return ['kubectl exec deploy/imgworker -n media -- cat /sys/fs/cgroup/memory.events',"kubectl exec -n media deploy/imgworker -- grep -E 'oom|max' /sys/fs/cgroup/memory.events"];
 if(s.id==='dns-delay'&&p.id==='conntrack')return ['conntrack -S','conntrack -S | grep insert_failed'];
 if(p.id==='tcpdump')return [raw,raw.replace('tcpdump -ni any -c 6','tcpdump -c 6 -n -i any')];
 if(s.id==='dns-delay'&&p.id==='latency')return ["kubectl exec -n shop deploy/cart -- curl -s -o /dev/null -w '%{time_namelookup}' http://inventory.shop.svc.cluster.local./ping","kubectl exec deploy/cart -n shop -- curl -o /dev/null -s -w '%{time_namelookup}' http://inventory.shop.svc.cluster.local./ping"];
 if(p.id==='route-get')return ['ip route get 192.0.2.21','ip route get 192.0.2.21 from 192.0.2.20'];
 if(raw.startsWith('crictl stats'))return ['crictl stats --no-stream','crictl stats -a'];
 if(s.id==='policy-deny'&&p.id==='dns')return ['kubectl exec -n shop deploy/cart -- nslookup redis.shop.svc.cluster.local','kubectl exec deploy/cart -n shop -- nslookup -timeout=2 redis.shop.svc.cluster.local'];
 if(p.id==='status')return ['kubectl rollout status deploy/web -n shop','kubectl -n shop rollout status deployment web --watch=false'];
 if(s.id==='service-selector'&&p.id==='slice')return ['kubectl get endpoints -n atlas-lab','kubectl describe svc atlas-web -n atlas-lab'];
 const a=tokens(raw),cut=a.findIndex(t=>['|',';'].includes(t)),q=parse(cut<0?a:a.slice(0,cut));
 if(q.flags['--raw'])return ['kubectl get --raw /api/v1/nodes/node-d/proxy/metrics','kubectl --request-timeout=10s get --raw=/api/v1/nodes/node-d/proxy/metrics'];
 if(['get','describe'].includes(q.verb)){
  let names=q.names.filter(n=>!n.includes('$('));if(q.kind==='PersistentVolume')names=[w.objects['PersistentVolumeClaim/cache/report-cache-data'].spec.volumeName];
  const flags=Object.entries(q.flags).filter(([k])=>!['-o','-w','--timeout'].includes(k)).flatMap(([k,v])=>v===true?[k]:[k,String(v)]),head=['kubectl','get',q.resource,...names,...flags];
  return ['json','yaml'].map(format=>[...head,'-o',format].map(v=>/[\s'"{}]/.test(v)?"'"+v.replaceAll("'","'\\''")+"'":v).join(' '));
 }
 return [raw,raw.replace(' -s ', ' --silent ')];
}
let ordinaryBaselineChecks=0;
for(const s of scenarios)for(const phase of ['before','after']){
 const w=createWorld(s.id,s);if(phase==='after')applyLegacy(w,s,{type:'fix',data:{index:s.legacy.findIndex(f=>f.correct)}});
 for(const probe of s.observations){
 if(/\bget events?\b/.test(probe.command))for(const line of probe[phase].split('\n')){const row=line.trim().match(/^(?:(\S+)\s+)?((?:\d+[dhms])+)\s+(Normal|Warning)\s+(\S+)\s+(pod|node)\/(\S+)\s+(.+)$/);if(!row)continue;const [,space,age,type,reason,kind,name,message]=row;check(Object.values(w.objects).some(o=>o.kind==='Event'&&o.reason===reason&&o.type===type&&o.involvedObject.name===name&&o.message===message),s.id+' '+phase+' ordinary Event includes original '+reason+'/'+name);ordinaryBaselineChecks++;}
 let header;for(const line of probe[phase].split('\n')){
  const cells=line.trim().split(/\s{2,}|\t/);if(cells.includes('NAME')){header=cells;continue;}if(!header||cells.length<header.length||cells.includes('NAME'))continue;
  const name=cells[header.indexOf('NAME')],o=Object.values(w.objects).find(o=>o.metadata.name===name);if(!o)continue;const field=k=>cells[header.indexOf(k)],verify=(got,expected,kind)=>{check(String(got)===String(expected),s.id+' '+phase+' ordinary '+o.kind+'/'+name+' '+kind+': '+got+' vs '+expected);ordinaryBaselineChecks++;};
  if(header.includes('READY')){
   if(o.kind==='Pod'){const list=o.status.containerStatuses||[];verify(list.filter(c=>c.ready).length+'/'+list.length,field('READY'),'Ready');if(header.includes('RESTARTS'))verify(list.reduce((n,c)=>n+(c.restartCount||0),0),parseInt(field('RESTARTS')),'restarts');}
   if(o.kind==='Deployment'){verify((o.status.readyReplicas||0)+'/'+o.spec.replicas,field('READY'),'Ready');for(const [column,key]of [['UP-TO-DATE','updatedReplicas'],['AVAILABLE','availableReplicas']])if(header.includes(column))verify(o.status[key]||0,field(column),key);}
   if(o.kind==='ReplicaSet')for(const [column,value]of [['DESIRED',o.spec.replicas],['CURRENT',o.status.replicas],['READY',o.status.readyReplicas]])if(header.includes(column))verify(value||0,field(column),column);
  }
  if(header.includes('CPU(cores)')&&o._usage){verify(o._usage.cpu,field('CPU(cores)'),'CPU usage');verify(o._usage.memory,field('MEMORY(bytes)'),'memory usage');}
  if(o.kind==='Node'&&header.includes('STATUS'))verify(o.status.conditions.find(c=>c.type==='Ready')?.status==='True'?'Ready':'NotReady',field('STATUS'),'status');
 }}
}
const verificationRows=[];
for(const s of scenarios){const w=createWorld(s.id,s);applyLegacy(w,s,{type:'fix',data:{index:s.legacy.findIndex(f=>f.correct)}});for(const id of s.verify){const p=s.observations.find(p=>p.id===id),forms=verificationForms(w,s,p);check(new Set(forms).size>=2,s.id+' '+id+' has two distinct verification forms');for(const command of forms){const r=exec(w,s,command);check(!r.unsupported&&r.facts.includes(id),s.id+' equivalent verification '+id+': '+command);verificationRows.push({case:s.id,id,command,facts:r.facts});}}}
check(verificationRows.length===92,'all 46 verify probes have two common equivalent reads');
fs.writeFileSync(artifacts+'/engine-verification-forms.json',JSON.stringify(verificationRows,null,2)+'\n');
const serviceScene=scenarios.find(s=>s.id==='service-selector'),endpointWorld=createWorld(serviceScene.id,serviceScene);applyLegacy(endpointWorld,serviceScene,{type:'fix',data:{index:serviceScene.legacy.findIndex(f=>f.correct)}});
for(const resource of ['endpoints','ep','endpointslices'])for(const format of ['',' -o json',' -o yaml'])check(exec(endpointWorld,serviceScene,'kubectl get '+resource+' -n atlas-lab'+format).facts.includes('slice'),'service equivalent endpoint fact '+resource+format);
check(exec(endpointWorld,serviceScene,'kubectl describe svc/atlas-web -n atlas-lab').facts.includes('slice'),'service describe with Endpoints supplies slice fact');
let originalFixCommands=0;for(const s of scenarios){const item=JSON.parse(fs.readFileSync(new URL('../content/incidents/'+s.id+'.json',import.meta.url)));for(const f of item.fixes){const command=f.command;if(!command||!command.split('\n').some(l=>l.trim()&&!l.trim().startsWith('#')))continue;const w=createWorld(s.id,s),r=exec(w,s,command);check(!r.unsupported,s.id+' current fix original is supported: '+command);originalFixCommands++;}}
const priorityScene=scenarios.find(s=>s.id==='priority-chain'),priorityWorld=createWorld(priorityScene.id,priorityScene),ingesters=()=>Object.values(priorityWorld.objects).filter(p=>p.kind==='Pod'&&p.metadata.namespace==='metrics'&&p.metadata.labels.app==='ingester'),countPriority=()=>({ready:ingesters().filter(p=>p.status.containerStatuses.every(c=>c.ready)).length,pending:ingesters().filter(p=>!p.spec.nodeName).length,unready:ingesters().filter(p=>p.spec.nodeName&&!p.status.containerStatuses.every(c=>c.ready)).length});
check(JSON.stringify(countPriority())===JSON.stringify({ready:3,pending:3,unready:3}),'priority initial three ready, three Pending, three bound unready');
const pdb=run(priorityWorld,priorityScene,'kubectl create pdb ingester -n metrics --selector=app=ingester --min-available=6');check(pdb.code===0&&!pdb.unsupported,'original PDB creation works');check(run(priorityWorld,priorityScene,'kubectl get pdb ingester -n metrics -o json').out.includes('minAvailable')&&!health(priorityWorld,priorityScene).ok,'PDB is visible and does not recover capacity');
run(priorityWorld,priorityScene,'kubectl scale deploy ingester -n tenant-b --replicas=0');check(JSON.stringify(countPriority())===JSON.stringify({ready:8,pending:1,unready:0}),'tenant release admits two Pending and starts bound unready replicas');check(!health(priorityWorld,priorityScene).ok&&health(priorityWorld,priorityScene).value===100,'write quorum restores success before all replicas recover');ledgerInvariant(priorityWorld,priorityScene);
run(priorityWorld,priorityScene,'clusterctl scale metrics --nodes=2');check(countPriority().ready===9&&health(priorityWorld,priorityScene).ok,'two nodes restore nine replicas');ledgerInvariant(priorityWorld,priorityScene);
console.log(JSON.stringify({invariantAssertions:assertions,verificationForms:verificationRows.length,ordinaryBaselineChecks,originalFixCommands,priorityInitial:'3 ready / 3 Pending / 3 bound unready',priorityTenantReleased:'8 ready / 1 Pending; writes 100%',priorityRestored:'9/9'}));
let teamAssertions=0,healthPresentationStates=0,normalUnresolvedStates=0;
const supportAudit=[];
for(const id of ['pending-fit','priority-chain']){
 const s=scenarios.find(s=>s.id===id),w=createWorld(id,s),pods=Object.values(w.objects).filter(o=>o.kind==='Pod'&&o._supportWorkload),expected=id==='pending-fit'?3:4;
 check(pods.length===expected,id+' only resource-ledger team workloads are present');
 const initial=new Map(pods.map(p=>[p.metadata.name,{uid:p.metadata.uid,birth:p._createdAt,node:p.spec.nodeName}])),nodesBefore=new Set(Object.values(w.objects).filter(o=>o.kind==='Node').map(o=>o.metadata.name));
 const list=exec(w,s,'kubectl get pods -A -o wide');check(!/background-workloads|background-load/.test(list.out),id+' Pod inventory uses team workload names');
 for(const p of pods){check(p.status.podIP&&!p.spec.hostNetwork,id+' team Pod has a workload IP');const owner=p.metadata.ownerReferences[0],rs=w.objects['ReplicaSet/'+p.metadata.namespace+'/'+owner.name],d=rs&&w.objects['Deployment/'+p.metadata.namespace+'/'+rs.metadata.ownerReferences[0].name];check(rs&&d,id+' team ownership reaches Deployment');check(w.objects['Namespace/_/'+p.metadata.namespace]._createdAt<=p._createdAt,id+' team namespace predates its workload');for(const [resource,name]of [['pod',p.metadata.name],['rs',rs.metadata.name],['deploy',d.metadata.name]])check(exec(w,s,'kubectl get '+resource+'/'+name+' -n '+p.metadata.namespace+' -o json').code===0,id+' team resource can be read '+resource);check(exec(w,s,'kubectl describe pod/'+p.metadata.name+' -n '+p.metadata.namespace).out.includes('Controlled By: ReplicaSet/'+rs.metadata.name),id+' describe Pod names its controller');check(exec(w,s,'kubectl describe rs/'+rs.metadata.name+' -n '+p.metadata.namespace).out.includes('Controlled By: Deployment/'+d.metadata.name),id+' describe ReplicaSet names Deployment');teamAssertions+=8;}
 applyLegacy(w,s,{type:'fix',data:{index:s.legacy.findIndex(f=>f.correct)}});check(health(w,s).ok,id+' support accounting preserves repair');
 const after=Object.values(w.objects).filter(o=>o.kind==='Pod'&&o._supportWorkload);check(after.length===expected,id+' expansion adds no team Pods');
 for(const p of after){const old=initial.get(p.metadata.name);check(old&&old.uid===p.metadata.uid&&old.birth===p._createdAt,id+' team age and identity survive recovery');check(w.t-p._createdAt>=31*86400,id+' team age stays at least 31d');check(nodesBefore.has(p.spec.nodeName),id+' new nodes host no team accounting Pods');teamAssertions+=3;}
 supportAudit.push({case:id,pods:after.map(p=>({namespace:p.metadata.namespace,name:p.metadata.name,node:p.spec.nodeName,ip:p.status.podIP,ageSeconds:w.t-p._createdAt,uidPreserved:p.metadata.uid===initial.get(p.metadata.name).uid}))});
}
function checkHealthPresentation(w,s,result){
 healthPresentationStates++;const h=health(w,s);if(h.ok||h.value!==s.config.metric[3])return;
 normalUnresolvedStates++;check(h.text.includes(' · '),s.id+' normal metric with unresolved health names remaining work');if(result?.changed)check(result.say?.length>8,s.id+' normal metric with unresolved health gives a useful colleague response');
}
for(const s of scenarios){
 checkHealthPresentation(createWorld(s.id,s),s);
 for(const f of s.legacy){const w=createWorld(s.id,s),r=exec(w,s,f.command);checkHealthPresentation(w,s,r);}
 const w=createWorld(s.id,s);for(const command of repairs(s)){const r=exec(w,s,command);checkHealthPresentation(w,s,r);}
 if(s.config.workload){const r=exec(w,s,'kubectl scale deploy/'+s.config.workload+' -n '+s.config.namespace+' --replicas=128');checkHealthPresentation(w,s,r);}
 for(const command of ['kubectl describe quota -A','kubectl describe resourcequotas -n unused']){const empty=exec(w,s,command);check(empty.code===0&&empty.out.startsWith('No resources found')&&!empty.unsupported,s.id+' empty describe list '+command);}
 const named=exec(w,s,'kubectl describe quota/absent -n unused');check(named.code!==0&&named.out.includes('NotFound'),s.id+' named missing quota remains NotFound');
}
const quorumWorld=createWorld(priorityScene.id,priorityScene),quorum=exec(quorumWorld,priorityScene,'kubectl scale deployment ingester -n tenant-b --replicas=0');check(health(quorumWorld,priorityScene).text==='写入成功率 100% · 8/9 就绪'&&quorum.say.includes('还有一个副本排不上'),'quorum recovery names the remaining Pending replica');
const oneBackendWorld=createWorld(serviceScene.id,serviceScene);applyLegacy(oneBackendWorld,serviceScene,{type:'fix',data:{index:serviceScene.legacy.findIndex(f=>f.correct)}});const oneBackend=exec(oneBackendWorld,serviceScene,'kubectl delete po/web-a -n atlas-lab');checkHealthPresentation(oneBackendWorld,serviceScene,oneBackend);check(oneBackend.say.includes('后端还差一个'),'single endpoint response names missing redundancy');
const udpWorld=createWorld(policy.id,policy),udpManifest={apiVersion:'networking.k8s.io/v1',kind:'NetworkPolicy',metadata:{name:'dns-udp',namespace:'shop'},spec:{podSelector:{matchLabels:{app:'cart'}},policyTypes:['Egress'],egress:[{to:[{namespaceSelector:{}}],ports:[{protocol:'UDP',port:53}]}]}},udpResult=exec(udpWorld,policy,"kubectl apply -f - <<'EOF'\n"+JSON.stringify(udpManifest)+'\nEOF');checkHealthPresentation(udpWorld,policy,udpResult);check(!health(udpWorld,policy).ok&&health(udpWorld,policy).text.includes('TCP 53')&&udpResult.say.includes('TCP 53'),'UDP-only DNS distinguishes ordinary requests and missing TCP fallback');
fs.writeFileSync(artifacts+'/engine-team-workloads.json',JSON.stringify(supportAudit,null,2)+'\n');
console.log(JSON.stringify({invariantAssertions:assertions,teamAssertions,healthPresentationCases:scenarios.length,healthPresentationStates,normalUnresolvedStates,verificationForms:verificationRows.length,ordinaryBaselineChecks,originalFixCommands}));

const casePaths=JSON.parse(fs.readFileSync(new URL('./case_paths.json',import.meta.url))),placementRows=[];
const podPlacements=w=>new Map(Object.entries(w.objects).filter(([,o])=>o.kind==='Pod').map(([key,o])=>[key,{uid:o.metadata.uid,node:o.spec.nodeName,ip:o.status.podIP,birth:o._createdAt}]));
let placementChecks=0;
for(const [id,path]of Object.entries(casePaths))for(const [mode,commands]of [['repair',path.repair],['wrong-and-repair',[...(path.wrong||[]),...(path.compensate||[]),...path.repair]]]){
 const s=scenarios.find(s=>s.id===id),w=createWorld(id,s);let step=0;
 for(const command of commands){const before=podPlacements(w);exec(w,s,command);for(const [key,now]of podPlacements(w)){const old=before.get(key);if(!old||old.uid!==now.uid)continue;if(old.node){check(now.node===old.node,id+' '+mode+' same Pod retains node '+key+' after '+command);placementChecks++;}if(old.ip){check(now.ip===old.ip,id+' '+mode+' same Pod retains allocated IP '+key+' after '+command);placementChecks++;}}step++;}
 placementRows.push({case:id,mode,steps:step});
}
const incrementalScene=scenarios.find(s=>s.id==='priority-chain'),incrementalWorld=createWorld(incrementalScene.id,incrementalScene);exec(incrementalWorld,incrementalScene,'kubectl -n tenant-b scale deploy/ingester --replicas=0');
const beforeExpansion=podPlacements(incrementalWorld),expansionTime=incrementalWorld.t,waiting=Object.values(incrementalWorld.objects).filter(o=>o.kind==='Pod'&&o.metadata.namespace==='metrics'&&o.metadata.labels.app==='ingester'&&!o.spec.nodeName);
const expanded=exec(incrementalWorld,incrementalScene,'clusterctl scale metrics --nodes=2');check(expanded.seconds===1&&incrementalWorld.t===expansionTime+1,'incremental capacity uses actual command seconds');check(health(incrementalWorld,incrementalScene).ok,'incremental capacity restores all replicas');
for(const [key,old]of beforeExpansion){const p=incrementalWorld.objects[key];check(p&&p.metadata.uid===old.uid&&p._createdAt===old.birth,'incremental capacity preserves Pod name, identity and birth '+key);if(old.node)check(p.spec.nodeName===old.node,'incremental capacity keeps running Pod node '+key);if(old.ip)check(p.status.podIP===old.ip,'incremental capacity keeps running Pod IP '+key);}
check(waiting.length===1&&waiting.every(p=>{const now=incrementalWorld.objects['Pod/'+p.metadata.namespace+'/'+p.metadata.name];return ['node-08','node-09'].includes(now.spec.nodeName)&&!!now.status.podIP;}),'only waiting ingester is admitted on new capacity');
fs.writeFileSync(artifacts+'/engine-placement-invariants.json',JSON.stringify({cases:Object.keys(casePaths).length,paths:placementRows.length,placementChecks,rows:placementRows},null,2)+'\n');console.log(JSON.stringify({invariantAssertions:assertions,placementCases:Object.keys(casePaths).length,placementPaths:placementRows.length,placementChecks}));
