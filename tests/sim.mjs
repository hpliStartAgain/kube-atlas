import {artifacts} from './helpers/artifacts.mjs';
import assert from 'node:assert/strict';
import {readdirSync,readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {gzipSync} from 'node:zlib';
import {performance} from 'node:perf_hooks';
import {fileURLToPath} from 'node:url';
import {createWorld,exec,health,complete,mapState,applyLegacy} from '../web/sim/index.js';
import {keyOf,clone} from '../web/sim/objects.js';
import {ageSeconds} from '../web/sim/scenario.js';
const root=fileURLToPath(new URL('../',import.meta.url));

const scenes=[];for(const f of readdirSync(root+'web/sim/cases').filter(f=>f.endsWith('.js')))scenes.push((await import('../web/sim/cases/'+f)).default);
let checks=0,times=[],captures={},slow=[];
function check(condition,message){checks++;assert.ok(condition,message);}
function run(w,s,line){const start=performance.now(),r=exec(w,s,line);const duration=performance.now()-start;times.push(duration);if(duration>5)slow.push({id:s.id,line:line.slice(0,180),ms:duration});check(typeof r.out==='string'&&typeof r.changed==='boolean',s.id+' result contract');return r;}
const quoted=value=>"'"+JSON.stringify(value)+"'";
const patch=(ns,kind,name,data,type='merge')=>`kubectl -n ${ns} patch ${kind}/${name} --type=${type} -p ${quoted(data)}`;
const apply=(o)=>`kubectl apply -f - <<'EOF'\n${JSON.stringify(o)}\nEOF`;
function correct(s){return s.legacy.find(f=>f.correct).command;}
const alternative={
 'service-selector':['kubectl -n atlas-lab set selector service/atlas-web app=web'],
 'api-storm':['kubectl delete ds/node-telemetry --context=breakglass --namespace=observability','git -C ~/deploy-config revert --no-edit a1c9e2f'],
 'cni-fail':['cni-gc --check','sleep 300','cni-gc --check','cni-gc --release-orphans atlas-net'],
 'cpu-latency':['node use node-a','dnf upgrade kernel-4.18.0-147.2.1.el8_1','reboot','node use node-b','dnf update kernel','reboot','node use node-c','dnf update kernel','reboot'],
 'cri-timeout':['sleep 95'],
 'disk-pressure':[patch('render','deploy','pdf-render',{spec:{template:{spec:{volumes:[{name:'tmp',emptyDir:{sizeLimit:'2Gi'}}],containers:[{name:'pdf-render',volumeMounts:[{name:'tmp',mountPath:'/tmp'}]}]}}}},'strategic'),'kubectl -n render set image deploy/pdf-render pdf-render=registry.example/atlas/pdf-render:3.4.1'],
 'dns-delay':[apply({apiVersion:'apps/v1',kind:'DaemonSet',metadata:{name:'node-local-dns',namespace:'kube-system'},spec:{template:{metadata:{labels:{'k8s-app':'node-local-dns'}},spec:{hostNetwork:true,containers:[{name:'node-cache',image:'node-cache:1.23.1'}]}}}})],
 'missing-rule':["node use node-b", "printf '[Network]\\nManageForeignRoutes=no\\nManageForeignRoutingPolicyRules=no\\n' > /etc/systemd/networkd.conf.d/10-keep-cni.conf", "crictl stop cni-agent", "node use node-c", "printf '[Network]\\nManageForeignRoutes=no\\nManageForeignRoutingPolicyRules=no\\n' > /etc/systemd/networkd.conf.d/10-keep-cni.conf", "crictl stop cni-agent", "node use node-e", "printf '[Network]\\nManageForeignRoutes=no\\nManageForeignRoutingPolicyRules=no\\n' > /etc/systemd/networkd.conf.d/10-keep-cni.conf", "crictl stop cni-agent"],
 'mount-fail':[patch('wiki','deploy','wiki',[{op:'replace',path:'/spec/strategy',value:{type:'Recreate'}}],'json')],
 'oom-restart':[patch('media','cm','imgworker-config',[{op:'replace',path:'/data/WORKER_CONCURRENCY',value:'4'}],'json'),'kubectl scale deploy/imgworker -n media --replicas=6','kubectl rollout restart deploy/imgworker -n media'],
 'pending-fit':['kubectl set resources deploy/report-worker -n batch --requests=cpu=250m,memory=640Mi --limits=memory=1Gi'],
 'policy-deny':['kubectl apply -f allow-dns-egress.yaml'],
 'priority-chain':['kubectl -n tenant-b scale deploy/ingester --replicas=0','clusterctl scale metrics --nodes=2'],
 'probe-loop':[patch('shop','deploy','orders-api',[{op:'add',path:'/spec/template/spec/containers/0/startupProbe',value:{httpGet:{path:'/healthz',port:8080},periodSeconds:5,failureThreshold:24}}],'json')],
 'pull-fail':[patch('report','deploy','report-api',[{op:'add',path:'/spec/template/spec/nodeSelector',value:{'kubernetes.io/arch':'amd64'}}],'json')],
 'pvc-pending':['kubectl scale deploy/report-cache -n cache --replicas=0','kubectl delete pvc/report-cache-data -n cache','kubectl apply -n cache -f report-cache-data.yaml','kubectl scale deploy/report-cache -n cache --replicas=1'],
 'rollout-stuck':[patch('shop','cm','web-config',{data:{'features.yaml':'winterPromo: true'}}),'kubectl rollout restart deploy/web -n shop'],
};
const wrong={
 'service-selector':['kubectl delete po/web-a -n atlas-lab'],
 'api-storm':['kubectl rollout restart deploy/coredns -n kube-system'],
 'cni-fail':['rm /var/lib/cni/networks/atlas-net/198.51.100.100'],
 'cpu-latency':['kubectl scale deploy/search-api -n search --replicas=6'],
 'cri-timeout':['systemctl restart containerd'],
 'disk-pressure':['crictl rmi --prune'],
 'dns-delay':['kubectl scale deploy/coredns -n kube-system --replicas=6'],
 'missing-rule':['systemctl restart systemd-networkd'],
 'mount-fail':['kubectl scale deploy/wiki -n wiki --replicas=2'],
 'oom-restart':['kubectl set resources deploy/imgworker -n media --requests=memory=512Mi'],
 'pending-fit':['kubectl set resources deploy/report-worker -n batch --requests=memory=8Gi --limits=memory=8Gi'],
 'policy-deny':['kubectl delete netpol/default-deny-egress -n shop'],
 'priority-chain':['kubectl delete pod/ingester-5d8f6c7b9-b3k7p -n metrics'],
 'probe-loop':['kubectl set resources deploy/orders-api -n shop --limits=memory=2Gi'],
 'pull-fail':[patch('report','deploy','report-api',[{op:'replace',path:'/spec/template/spec/containers/0/imagePullPolicy',value:'Always'}],'json')],
 'pvc-pending':[patch('cache','deploy','report-cache',[{op:'remove',path:'/spec/template/spec/nodeSelector'}],'json')],
 'rollout-stuck':[patch('shop','deploy','web',{spec:{strategy:{rollingUpdate:{maxUnavailable:'100%'}}}})],
};
const compensate={
 'service-selector':['kubectl apply -f web-a.yaml'],
 'cpu-latency':['kubectl scale deploy/search-api -n search --replicas=3'],
 'cri-timeout':['systemctl start containerd'],
 'dns-delay':['kubectl scale deploy/coredns -n kube-system --replicas=2'],
 'mount-fail':['kubectl scale deploy/wiki -n wiki --replicas=1'],
 'policy-deny':[apply({apiVersion:'networking.k8s.io/v1',kind:'NetworkPolicy',metadata:{name:'default-deny-egress',namespace:'shop'},spec:{podSelector:{},policyTypes:['Egress'],egress:[]}})],
 'pvc-pending':[patch('cache','deploy','report-cache',{spec:{template:{spec:{nodeSelector:{pool:'batch'}}}}})],
};
const critical={
 'service-selector':['kubectl get svc/atlas-web -n atlas-lab -o json',"kubectl -n atlas-lab get service atlas-web -o jsonpath='{.spec.selector.app}'",'kubectl describe svc/atlas-web --namespace=atlas-lab'],
 'api-storm':['kubectl get ds -A -o wide','kubectl get daemonset/node-telemetry -n observability -o yaml','kubectl describe daemonset/node-telemetry -n observability'],
 'cni-fail':['kubectl get pods -n report -o wide','kubectl get pods -A -o json',"kubectl get pods -n report -o jsonpath='{.items[*].status.phase}'"],
 'cpu-latency':['kubectl get deploy/search-api -n search -o json',"kubectl get deploy/search-api -n search -o jsonpath='{.spec.template.spec.containers[0].resources.limits.cpu}'",'kubectl describe deploy/search-api -n search'],
 'cri-timeout':['kubectl get po -n report -o wide','kubectl get pod/report-api-6f7d9c8b5-x4k2m -n report -o json','kubectl describe po/report-api-6f7d9c8b5-x4k2m -n report'],
 'disk-pressure':['kubectl get node/node-r2 -o yaml',"kubectl get node/node-r2 -o jsonpath='{.status.conditions[*].type}'",'kubectl describe node/node-r2'],
 'dns-delay':['kubectl exec deploy/cart -n shop -- cat /etc/resolv.conf','kubectl exec -n shop deploy/cart -- sh -c "cat /etc/resolv.conf"','kubectl exec -n shop deploy/cart -- bash -c "cat /etc/resolv.conf"'],
 'missing-rule':['ip rule list','ip rule show','ip rule'],
 'mount-fail':['kubectl get pvc/wiki-data -n wiki -o yaml',"kubectl get pvc/wiki-data -n wiki -o jsonpath='{.spec.accessModes[*]}'",'kubectl describe pvc/wiki-data -n wiki'],
 'oom-restart':['kubectl get cm/imgworker-config -n media -o json',"kubectl get cm/imgworker-config -n media -o jsonpath='{.data.WORKER_CONCURRENCY}'",'kubectl describe cm/imgworker-config -n media'],
 'pending-fit':['kubectl get deploy/report-worker -n batch -o yaml',"kubectl get deploy/report-worker -n batch -o jsonpath='{.spec.template.spec.containers[0].resources}'",'kubectl describe deploy/report-worker -n batch'],
 'policy-deny':['kubectl get netpol -n shop -o yaml','kubectl describe netpol/default-deny-egress -n shop','kubectl get netpol/default-deny-egress -n shop -o json'],
 'priority-chain':['kubectl get pc/medium -o yaml',"kubectl get pc/medium -o jsonpath='{.value}'",'kubectl describe pc/medium'],
 'probe-loop':['kubectl get deploy/orders-api -n shop -o yaml',"kubectl get deploy/orders-api -n shop -o jsonpath='{.spec.template.spec.containers[0].livenessProbe}'",'kubectl describe deploy/orders-api -n shop'],
 'pull-fail':['kubectl get nodes -L kubernetes.io/arch','kubectl get nodes -o json',"kubectl get nodes -o jsonpath='{.items[*].status.nodeInfo.architecture}'"],
 'pvc-pending':['kubectl get pv -o yaml',"kubectl get pv -o jsonpath='{.items[*].spec.nodeAffinity}'",'kubectl describe pv'],
 'rollout-stuck':['kubectl get cm/web-config -n shop -o json','kubectl get cm/web-config -n shop -o yaml','kubectl describe cm/web-config -n shop'],
};
for(const s of scenes){
 const source=JSON.parse(readFileSync(new URL('./fixtures/legacy-incidents.json',import.meta.url)))[s.id];
 if(s.id==='disk-pressure')for(const p of source.probes)if(p.id==='stats')p.before=p.before.replace(/^(5d1f8a3c7e92b\s+pdf-render\s+\S+\s+\S+\s+)\S+/m,(_,prefix)=>prefix+'140.9GB');
 const initial=createWorld(s.id,s);check(!health(initial,s).ok,s.id+' starts broken');check(typeof health(initial,s).ok==='boolean',s.id+' boolean health');check(s.start.t>=s.metric.history.at(-1)[0],s.id+' takeover clock');check(s.metric.history.at(-1)[1]===health(initial,s).value,s.id+' initial metric');check(s.metric.history.every((p,i,a)=>!i||p[0]>a[i-1][0]),s.id+' history chronology');
 check(mapState(initial,s).nodes.every(n=>!n.shown&&!n.reading&&!n.name),s.id+' discovery fog');
 check(s.metric.history.every(p=>p.length===3&&typeof p[2]==='boolean'),s.id+' history includes health');
 for(const entry of complete(initial,s,''))check(!entry.insert.includes('$(')&&!entry.insert.includes(';')&&entry.insert.length<30,s.id+' completion is a starter');
 for(const o of Object.values(initial.objects).filter(o=>o.kind==='Pod'))for(const owner of o.metadata.ownerReferences||[]){const parent=Object.values(initial.objects).find(p=>p.kind===owner.kind&&p.metadata.name===owner.name&&p.metadata.namespace===o.metadata.namespace);if(parent)check(ageSeconds(parent._age)>=ageSeconds(o._age),s.id+' owner predates pod');}
 for(const phase of ['before','after']){
  const w=createWorld(s.id,s);if(phase==='after')applyLegacy(w,s,{type:'fix',data:{index:source.fixes.findIndex(f=>f.correct)}});
  check(health(w,s).ok===(phase==='after'),s.id+' phase '+phase);
  for(const p of source.probes){const cmd=phase==='after'?p.afterCommand||p.command:p.command;let r=run(w,s,cmd);assert.equal(r.out,p[phase],s.id+' '+p.id+' '+phase);check(r.facts.includes(p.id),s.id+' exact fact '+p.id);check(!r.changed,s.id+' probe readonly');
   for(const extra of [' | cat',' | head -n 1000']){const variant=run(w,s,cmd+extra);assert.equal(variant.out,p[phase],s.id+' output alternate '+p.id);check(variant.facts.includes(p.id),s.id+' alternate fact '+p.id);}
  }
 }
 for(const method of [[correct(s)],alternative[s.id]]){const w=createWorld(s.id,s);for(const cmd of method){const r=run(w,s,cmd);check(r.code===0&&!r.unsupported,s.id+' repair supported '+cmd);}check(health(w,s).ok,s.id+' alternative repair');}
 const stepped=createWorld(s.id,s);for(const line of (s.id==='cpu-latency'?alternative[s.id]:correct(s).split('\n'))){if(!line.trim())continue;const r=run(stepped,s,line);check(r.code===0&&!r.unsupported,s.id+' linewise repair '+line);}check(health(stepped,s).ok,s.id+' linewise correct repair');
 for(const p of source.probes){const r=run(stepped,s,p.afterCommand||p.command);check(!r.unsupported&&!r.out.includes('command not found'),s.id+' probes after linewise repair '+p.id);}
 for(const o of Object.values(stepped.objects).filter(o=>o.kind==='Pod'))for(const owner of o.metadata.ownerReferences||[]){const parent=Object.values(stepped.objects).find(p=>p.kind===owner.kind&&p.metadata.name===owner.name&&p.metadata.namespace===o.metadata.namespace);if(parent)check((parent._createdAt??stepped.t-ageSeconds(parent._age))<=(o._createdAt??stepped.t-ageSeconds(o._age)),s.id+' recovered owner age');}
 for(const o of Object.values(stepped.objects).filter(o=>o.kind==='ReplicaSet'&&!o.spec.replicas))check(o._everUsed||s.objects[keyOf(o)],s.id+' no unused replica set');
 const broken=createWorld(s.id,s),old=JSON.stringify([broken.objects,broken.host]);for(const cmd of wrong[s.id])run(broken,s,cmd);check(JSON.stringify([broken.objects,broken.host])!==old,s.id+' wrong action has consequences');for(const cmd of compensate[s.id]||[]){const r=run(broken,s,cmd);check(r.code===0&&!r.unsupported,s.id+' compensation supported '+cmd);}const rescueResult=run(broken,s,correct(s));check(rescueResult.code===0&&!rescueResult.unsupported,s.id+' final rescue supported');check(health(broken,s).ok,s.id+' repair after wrong action');
 for(const cmd of critical[s.id]){const r=run(createWorld(s.id,s),s,cmd);check(r.code===0&&r.out.trim(),s.id+' critical alternate '+cmd);}
 // Inventory and renderer matrix, independently of the editorial probe commands.
 const w=createWorld(s.id,s);for(const kind of ['pods','deploy','rs','ds','sts','svc','ep','endpointslices','nodes','events','pv','pvc','sc','ns','cm'])for(const format of ['',' -o wide',' -o yaml']){const r=run(w,s,`kubectl get ${kind} -A${format}`);check(r.code===0,s.id+' matrix '+kind+format);check(!/\bundefined\b|\bNaN\b/.test(r.out),s.id+' valid renderer');}
 for(const o of Object.values(w.objects)){check(/^[a-z0-9][a-z0-9.-]*$/.test(o.metadata.name),s.id+' legal object name');check(!o.metadata.namespace||/^[a-z0-9][a-z0-9-]*$/.test(o.metadata.namespace),s.id+' legal namespace');if(o.kind==='Deployment'){const pods=Object.values(w.objects).filter(p=>p.kind==='Pod'&&p.metadata.namespace===o.metadata.namespace&&p.metadata.labels.app===o.metadata.name);assert.equal(o.status.readyReplicas,pods.filter(p=>p.status.containerStatuses?.[0]?.ready).length,s.id+' controller ready agrees');}}
 for(const kind of ['pods','nodes']){const r=run(w,s,`kubectl top ${kind} -A`);check(r.code===0,s.id+' top matrix');}
 const ns=s.config.namespace;const app=s.config.workload;if(app){check(run(w,s,`kubectl logs deploy/${app} -n ${ns}`).out.trim(),s.id+' application logs');check(run(w,s,`kubectl describe deploy/${app} -n ${ns}`).code===0,s.id+' describe controller');}
 const namedTarget=Object.values(w.objects).find(o=>o.kind==='Node')||Object.values(w.objects).find(o=>o.kind==='Pod');if(namedTarget){run(w,s,`kubectl describe ${namedTarget.kind.toLowerCase()}/${namedTarget.metadata.name}${namedTarget.metadata.namespace?' -n '+namedTarget.metadata.namespace:''}`);check(mapState(w,s).nodes.some(n=>n.key===keyOf(namedTarget)&&n.shown),s.id+' named object appears on map');}
 // Empty or header-only output cannot supply a required fact.
 for(const p of source.probes){const r=run(createWorld(s.id,s),s,p.command+' | grep THIS_FIELD_DOES_NOT_EXIST');check(!r.facts.includes(p.id),s.id+' filtered-away fact '+p.id);}
 // Replay from two fresh worlds must produce identical outputs and stores.
 const replay=[...critical[s.id],...wrong[s.id],...(compensate[s.id]||[]),...alternative[s.id],...source.verify.map(id=>{const p=source.probes.find(p=>p.id===id);return p.afterCommand||p.command;})];const a=createWorld(s.id,s),b=createWorld(s.id,s);for(const cmd of replay)assert.deepEqual(run(a,s,cmd),run(b,s,cmd),s.id+' deterministic replay');assert.deepEqual(a,b,s.id+' deterministic store');
 const legacy=createWorld(s.id,s);for(const p of source.probes)check(applyLegacy(legacy,s,{type:'probe',data:{id:p.id}}).facts.includes(p.id),s.id+' legacy probe');applyLegacy(legacy,s,{type:'fix',data:{index:source.fixes.findIndex(f=>f.correct)}});check(health(legacy,s).ok,s.id+' legacy repair');
 check(complete(initial,s,'kubectl g').some(x=>x.label==='get'),s.id+' verb completion');check(complete(initial,s,'kubectl get pods -n ').length,s.id+' namespace completion');
 // 500 deterministic malformed/random strings per scene; never execute host commands.
 let seed=1234567;const chars="kubectl get po -n A'\"|;{}[]$\\\n";for(let i=0;i<500;i++){seed=(seed*1664525+1013904223)>>>0;let input='';for(let j=0;j<seed%100;j++){seed=(seed*1664525+1013904223)>>>0;input+=chars[seed%chars.length];}check(typeof run(initial,s,input).out==='string',s.id+' fuzz');}
 // A complete alternative investigation session, saved for review.
 const play=createWorld(s.id,s);const commands=['kubectl get ns','kubectl get pods -A -o wide','kubectl get deploy -A','kubectl get rs -A','kubectl get ds -A','kubectl get svc -A','kubectl get ep -A','kubectl get nodes -o wide','kubectl get events -A',...critical[s.id],...alternative[s.id],...source.verify.map(id=>source.probes.find(p=>p.id===id)).map(p=>(p.afterCommand||p.command)+' | cat')];const transcript=[];for(const cmd of commands){const r=run(play,s,cmd);transcript.push('$ '+cmd+'\n'+r.out+(r.say?'\n同事：'+r.say:'')+'\n');}check(health(play,s).ok,s.id+' free session recovered');captures[s.id]=transcript.join('\n');
 check(play.history.every(p=>p.length===3&&typeof p[2]==='boolean'),s.id+' execution history includes health');
 const map=mapState(play,s);for(const link of map.links){const a=play.objects[link.from],b=play.objects[link.to];check(!(a?.kind==='Pod'&&b?.kind==='Pod'),s.id+' map does not connect peers');}
 check(map.nodes.filter(n=>n.shown).every(n=>n.reading&&n.reading.length<=16),s.id+' observed readings fit labels');
 console.log(`PASS ${s.id}: ${source.probes.length*2} baseline observations, alternate repairs, consequences, inventory, replay, 500 inputs`);
}
// Targeted regressions on unsupported syntax, no-op mutation, and cross-object discovery.
const s=scenes.find(s=>s.id==='service-selector'),w=createWorld(s.id,s);
check(!run(w,s,'kubectl get pods -A').facts.includes('pods'),'plain pod table hides labels');
check(!run(w,s,patch('atlas-lab','svc','atlas-web',{spec:{selector:{app:'api'}}})).changed,'no-op patch');
check(run(w,s,'kubectl get svc atlas-web -n atlas-lab -o yaml | grep -A2 selector').out.includes('api'),'grep context');
run(w,s,alternative[s.id][0]);run(w,s,'kubectl delete po/web-a -n atlas-lab');check(health(w,s).value===100,'one ready endpoint receives all requests');check(!health(w,s).ok,'missing redundancy remains visible at resolution');
check(mapState(w,s).nodes.find(n=>n.kind==='Service').reading==='有变化，再查一次','mutated selector invalidates the last reading');run(w,s,'kubectl get svc atlas-web -n atlas-lab -o yaml');check(mapState(w,s).nodes.find(n=>n.kind==='Service').reading==='app=web','reread selector refreshes map');
check(!run(w,s,'kubectl get pods -n atlas-lab -o yaml | head -1').facts.includes('pods'),'truncated evidence');
check(run(w,s,'kubectl edit svc/atlas-web -n atlas-lab').out.includes('patch'),'single-line edit guidance');
const oom=scenes.find(s=>s.id==='oom-restart');for(const order of [[0,1,2],[1,0,2]]){const world=createWorld(oom.id,oom),lines=correct(oom).split('\n');const before=Object.values(world.objects).filter(o=>o.kind==='Pod').map(o=>o.metadata.name);for(const i of order)run(world,oom,lines[i]);check(health(world,oom).ok,'concurrency scale restart order');const after=Object.values(world.objects).filter(o=>o.kind==='Pod');check(after.every(o=>!before.includes(o.metadata.name)),'restart replaces every replica');}
const scaleWorld=createWorld(oom.id,oom);run(scaleWorld,oom,'kubectl scale deploy/imgworker -n media --replicas=6');const scalePods=Object.values(scaleWorld.objects).filter(o=>o.kind==='Pod');check(new Set(scalePods.map(p=>p.metadata.ownerReferences[0].name)).size===1,'scale reuses current ReplicaSet');check(scalePods.filter(p=>p._createdAt===oom.start.t).length===3,'new replicas start at zero age');
run(scaleWorld,oom,'sleep 65');check(run(scaleWorld,oom,'kubectl get po -n media -o wide').out.includes('1m'),'new replica age advances');
const budgetWorld=createWorld(oom.id,oom);run(budgetWorld,oom,'kubectl set resources deploy/imgworker -n media --limits=memory=4Gi');const memoryProbe=oom.probes.find(p=>p.id==='memevents');check(run(budgetWorld,oom,memoryProbe.command).out.startsWith(String(4*1024**3)),'cgroup max follows raised memory budget');
const files=readdirSync(root+'web/sim/cases').map(f=>readFileSync(root+'web/sim/cases/'+f));const compressed=files.reduce((n,b)=>n+gzipSync(b).length,0);check(compressed<200*1024,'independent scene gzip budget');
times.sort((a,b)=>a-b);if(times.at(-1)>20||times[Math.floor(times.length*.99)]>5)console.log(JSON.stringify({performanceBudgetExceeded:true,p99ms:times[Math.floor(times.length*.99)],maxMs:times.at(-1),slow:slow.sort((a,b)=>b.ms-a.ms).slice(0,10)}));check(times.at(-1)<=60,'exec maximum stays within 60 ms');check(times[Math.floor(times.length*.99)]<=5,'exec P99 stays within 5 ms');const stats={assertions:checks,execCalls:times.length,p99ms:times[Math.floor(times.length*.99)],maxMs:times.at(-1),sceneGzipBytes:compressed,slow:slow.sort((a,b)=>b.ms-a.ms).slice(0,10)};
mkdirSync(artifacts+'/engine-play',{recursive:true});for(const [id,text] of Object.entries(captures))writeFileSync(artifacts+'/engine-play/'+id+'.txt',text);writeFileSync(artifacts+'/engine-tests.json',JSON.stringify(stats,null,2)+'\n');console.log(JSON.stringify(stats));
