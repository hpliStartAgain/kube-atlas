import {serviceTargets,entryAvailable} from './endpoints.js';
import {validateObject,InvalidObject,checkpoint} from './validation.js';
import {routeCommand,routingNode,writeRoutingFile,routingState,cniReady} from './routing.js';
import {allocationText,allocationTotals} from './accounting.js';
import {validateResources,MAX_REPLICAS} from './scheduler.js';
import {egressAllowed,redisAllowed,connection} from './policy.js';
import {fileCommand} from './files.js';
import {hashName,nextSuffix,stamp,identities,recordIdentities,initRevisions,rollback,rolloutHistory} from './controllers.js';
import {recovered,consequence,recoveryText} from './voice.js';
import {tokens,parse,signature,kindOf,filterPipe,aliases} from './shell.js';
import {clone,keyOf,object,put,find,ensure,matches,pathValues,jsonpath,table,yaml,parseManifest,merge,jsonPatch,clusterKinds} from './objects.js';
import {condition,reading,recoveryGap,reconcile,workload,container,afterMutation,legacyFix,quantity,ageSeconds,dnsAllowed,relatedMutation} from './scenario.js';

const verbs=['debug','get','describe','logs','exec','patch','set','label','annotate','taint','scale','rollout','delete','apply','edit','top','events','cordon','uncordon','drain','auth','explain','create','config','version','cluster-info','api-resources'];
const resourceNames=['pods','services','endpoints','endpointslices','deployments','replicasets','daemonsets','statefulsets','nodes','namespaces','configmaps','networkpolicies','pvc','pv','storageclasses','priorityclasses','events','jobs','cronjobs','horizontalpodautoscalers','flowschemas','prioritylevelconfigurations','ingresses','poddisruptionbudgets'];
const usage={
 ssh:'ssh NODE COMMAND',ping:'ping [-c COUNT] NODE|ADDRESS',networkctl:'networkctl reload | reconfigure INTERFACE',systemdAnalyze:'systemd-analyze cat-config systemd/networkd.conf',
 kubectl:'kubectl VERB RESOURCE[/NAME] [-n NAMESPACE] [-o FORMAT]\nkubectl get|describe|logs|exec|patch|set|scale|rollout|apply|delete ...',
 curl:'curl [OPTIONS] URL\n  -I headers; -w FORMAT status/timings; -X METHOD; -d DATA',
 promtool:'promtool query instant SERVER PROMQL',systemctl:'systemctl start|stop|restart|status|is-active UNIT',
 crictl:'crictl images|info|ps|pods|stats|logs ID|pull IMAGE|stop ID|rm ID|rmi --prune',
 journalctl:'journalctl [-u UNIT|-k] [--since TIME] [--no-pager]',ip:'ip rule show|add RULE; ip route show|get ADDRESS',
 uname:'uname -r',df:'df -h PATH',du:'du -sh PATH ...',conntrack:'conntrack -S',tcpdump:'tcpdump -ni INTERFACE -c COUNT FILTER',
 dig:'dig [OPTIONS] NAME [@SERVER]',git:'git [-C DIRECTORY] log [OPTIONS]|revert --no-edit COMMIT',
 'cni-gc':'cni-gc --check [NETWORK]\ncni-gc --release-orphans NETWORK\n--check compares runtime and API ownership. Release requires two checks separated by 5 minutes.',
 cnitool:'cnitool del NETWORK [--container-id ID] [--ifname INTERFACE]\nThe ownership checks from cni-gc must be complete.',
 clusterctl:'clusterctl scale POOL --nodes=COUNT\nclusterctl scale POOL --replicas=+COUNT',
 node:'node use NODE\nnode show\nSelect the node for host commands; list nodes with kubectl get nodes.',
 dnf:'dnf install|update|upgrade kernel[-VERSION] [--node NODE]\nInstalls a kernel on the selected node. reboot activates it.',
 yum:'yum install|update|upgrade kernel[-VERSION] [--node NODE]\nInstalls a kernel on the selected node. reboot activates it.',
 reboot:'reboot [--node NODE]\nReboots the selected node and activates its installed kernel.',
};
export function createWorld(caseId,scenario){
  const world={id:caseId,...clone(scenario.start),objects:clone(scenario.objects),seen:{},readings:{},named:[],facts:[],history:[],marks:[],files:{},evidenceState:{},unsupported:[],fixed:false,seq:0,lastChange:0,modified:[],pendingSay:'',originT:scenario.start.t,readSnapshots:{},stale:{},mapKeys:new Set(scenario.layout.map(o=>o.key))};
  for(const o of Object.values(world.objects))o._createdAt=world.t-ageSeconds(o._age||'0s');initRevisions(world,scenario);scenario.reconcile(world);recordIdentities(world);world.sampleUIDsBefore=Object.fromEntries(Object.entries(world.objects).filter(([,o])=>o.kind==='Pod').map(([k,o])=>[k,o.metadata.uid]));for(const o of Object.values(world.objects).filter(o=>['EndpointSlice','Endpoints'].includes(o.kind))){const service=find(world.objects,'Service',o.metadata.labels?.['kubernetes.io/service-name']||o.metadata.name,o.metadata.namespace);if(service&&!o._age){o._age=service._age;o._createdAt=service._createdAt;}}for(let i=0;i<scenario.legacy.length;i++)scenario.fixes[i]=w=>applyLegacy(w,scenario,{type:'fix',data:{index:i}});scenario.reactions=[{when:(w,call)=>call.changed&&health(w,scenario).ok,say:recovered[caseId]},{when:(w,call)=>call.changed&&!health(w,scenario).ok,say:consequence(world,scenario,'')}];return world;
}
export function health(world,scenario){return scenario.metric.read(world);}
const stateString=w=>JSON.stringify([Object.entries(w.objects).map(([k,o])=>[k,o.metadata.labels,o.metadata.annotations,o.metadata.uid,o.metadata.creationTimestamp,o.kind==='Pod'?[o.spec.containers,o.spec.nodeName,o._explicitNodeName,o._resourcePending,o.status.podIP,o.status.display,o.status.containerStatuses]:o.spec,o.kind==='Node'?o.status.conditions:o.kind==='Pod'?null:o.status,o.data]),w.host,w.rollouts]);
function fingerprint(w,line){if(w.id==='api-storm')return JSON.stringify([Object.keys(w.objects).length,w.serial,Object.values(w.objects).filter(o=>!['Pod','Node'].includes(o.kind)||line.includes(o.metadata.name)||o.kind==='Node'&&/(?:--all|-l\s|--selector|\$\()/.test(line)),w.host,w.rollouts]);return stateString(w);}
function mayWrite(line){try{const argv=tokens(line);if(['kubectl','k'].includes(argv[0])&&!argv.some(t=>[';','&&','||'].includes(t))&&['get','describe','logs','top','events','auth','explain','version','cluster-info','api-resources'].includes(parse(['kubectl',...argv.slice(1)]).verb))return false;}catch{}return /\b(patch|set|label|annotate|taint|scale|rollout|delete|apply|create|cordon|uncordon|drain|upgrade|update|install|stop|start|add|reboot|rm|rmi|revert|printf|systemctl|cnitool|cni-gc|sleep|del|reconfigure|reload)\b/.test(line)&&!/\bkubectl\s+(?:-[^ ]+\s+)*rollout\s+(status|history)\b/.test(line);}
const reply=(out='',code=0,more={})=>({out:String(out??''),code,...more});
const plural=kind=>({Pod:'pods',Service:'services',Node:'nodes',NetworkPolicy:'networkpolicies.networking.k8s.io',Deployment:'deployments.apps',ReplicaSet:'replicasets.apps',DaemonSet:'daemonsets.apps',StatefulSet:'statefulsets.apps',ConfigMap:'configmaps',PersistentVolumeClaim:'persistentvolumeclaims',PersistentVolume:'persistentvolumes',StorageClass:'storageclasses.storage.k8s.io',PriorityClass:'priorityclasses.scheduling.k8s.io',Namespace:'namespaces',Job:'jobs.batch',CronJob:'cronjobs.batch',PodDisruptionBudget:'poddisruptionbudgets.policy',Ingress:'ingresses.networking.k8s.io'}[kind]||kind.toLowerCase()+'s');
const displayResource=kind=>plural(kind).replace(/^deployments/,'deployment').replace(/^replicasets/,'replicaset').replace(/^daemonsets/,'daemonset').replace(/^statefulsets/,'statefulset');
function select(w,p){return Object.values(w.objects).filter(o=>(p.kind==='all'?['Pod','Service','Deployment','ReplicaSet','DaemonSet'].includes(o.kind):o.kind===p.kind)&&(clusterKinds.has(o.kind)||p.flags['-A']||o.metadata.namespace===p.ns)&&(!p.names.length||p.names.includes(o.metadata.name))&&matches(o,p.flags['-l']||'')&&fieldMatch(o,p.flags['--field-selector']));}
function fieldMatch(o,s=''){return String(s).split(',').filter(Boolean).every(t=>{const m=t.match(/^(.*?)(!=|==|=)(.*)$/);if(!m)return true;const actual=pathValues(o,m[1])[0];return m[2]==='!='?String(actual??'')!==m[3]:String(actual??'')===m[3];});}
const readVersion=o=>JSON.stringify([o.metadata.uid,o.metadata.labels,o.metadata.annotations,o.spec,o.status,o.data,o._usage]);
const fullStatus=value=>['ContainerCreating','CreateContainerError','ImagePullBackOff','CrashLoopBackOff'].includes(value);
function mark(w,objects,readingText=''){
  const allFields=readingText==='@object',values=allFields?new Set():new Set(readingText.match(/[a-zA-Z0-9_=./<>-]+/g)||[]);
  for(const o of objects){const k=keyOf(o);w.seen[k]=true;delete w.stale[k];if(w.mapKeys.has(k)||objects.length<=30)w.readSnapshots[k]=readVersion(o);if(!w.observedKeys.has(k)){w.observedKeys.add(k);w.observed.push(k);};let text='';const restart=o.status.containerStatuses?.[0]?.restartCount;
    if(o._usage?.memory&&values.has(o._usage.memory))text=o._usage.memory;
    else if(restart&&(allFields||values.has(String(restart))))text=`重启 ${restart} 次`;
    else if(o.kind==='Pod')text=allFields||values.has(o.status.display||o.status.phase)?o.status.display||o.status.phase:'';
    else if(o.kind==='Service')text=allFields||values.has(labelString(o.spec.selector))?labelString(o.spec.selector):values.has('selector')?labelString(o.spec.selector):o.spec.clusterIP&&values.has(o.spec.clusterIP)?o.spec.clusterIP:'';
    else if(o.kind==='EndpointSlice'||o.kind==='Endpoints'){const n=o.endpoints?.length||o.subsets?.flatMap(s=>s.addresses||[]).length||0;text=`${n} 个后端`;}
    else if(o.kind==='Deployment'||o.kind==='ReplicaSet')text=`${o.status.readyReplicas||0}/${o.spec.replicas||0} Ready`;
    else if(o.kind==='Node'){const status=o.status.conditions?.find(c=>c.type==='Ready')?.status,kernel=o.status.nodeInfo?.kernelVersion;text=allFields||values.has('True')||values.has('False')||values.has('Unknown')||values.has('Ready')||values.has('NotReady')?status==='True'?'Ready':'NotReady':kernel&&values.has(kernel)?kernel:'';}
    else if(o.kind==='ConfigMap')text=`${Object.keys(o.data||{}).length} 个键`;
    else if(o.kind==='PersistentVolumeClaim'||o.kind==='PersistentVolume')text=o.status.phase||'Bound';
    else text=o.kind==='DaemonSet'?`${o.status.numberReady||0} Ready`:'已读取';
    w.readings[k]=fullStatus(text)?text:text.slice(0,16);
  }
}

const labelString=v=>Object.entries(v||{}).map(x=>x.join('=')).join(',')||'<none>';
function summary(o){if(o.kind==='Pod')return `${o.status.display||o.status.phase||'Pending'} ${o.status.podIP||''}`.trim();if(o.kind==='Service')return `${o.spec.clusterIP||''} ${labelString(o.spec.selector)}`;if(o.kind==='Node')return o.status.conditions?.find(c=>c.type==='Ready')?.status||'Unknown';if(o.kind==='EndpointSlice')return (o.endpoints||[]).flatMap(e=>e.addresses).join(',')||'<unset>';return o.status.phase||JSON.stringify(o.data||o.spec||{});}
const policySignature=store=>JSON.stringify(Object.values(store).filter(o=>o.kind==='NetworkPolicy'&&o.metadata.name!=='allow-dns-egress').map(o=>[o.metadata.name,o.spec]).sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0),(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
function canonical(w,s){
  if(s.id==='priority-chain'&&w.recoveredOnce&&!w.host.prioritySnapshot)return false;
  const expected=w.fixed?w.sampleUIDsAfter:w.sampleUIDsBefore,actual=Object.entries(w.objects).filter(([,o])=>o.kind==='Pod');if(!expected||actual.length!==Object.keys(expected).length||actual.some(([k,o])=>expected[k]!==o.metadata.uid))return false;
  if(w.rollouts>0&&!w.fixed)return false;
  if(w.host.worse||w.host.fakeAffinity||w.host.liveLeasesLost||w.host.runtimeDown)return false;
  const baseline=w.fixed?s.afterObjects:s.objects;if(Object.values(baseline).some(o=>o.kind==='Pod'&&!w.objects[keyOf(o)]))return false;
  for(const o of Object.values(w.objects).filter(o=>o.kind==='Deployment')){const ref=baseline[keyOf(o)];if(ref&&o.spec.replicas!==ref.spec.replicas)return false;}
  const c=container(w,s),d=workload(w,s),h=w.host;
  switch(s.id){
    case 'api-storm':return !w.fixed||!find(w.objects,'DaemonSet','node-telemetry','observability');
    case 'service-selector':return JSON.stringify(find(w.objects,'Service','atlas-web','atlas-lab')?.spec.selector)===JSON.stringify({app:w.fixed?'web':'api'})&&['client','web-a','web-b'].every(n=>find(w.objects,'Pod',n,'atlas-lab'))&&find(w.objects,'Pod','web-a','atlas-lab').metadata.labels.app==='web'&&find(w.objects,'Pod','web-b','atlas-lab').metadata.labels.app==='web'&&find(w.objects,'Service','atlas-web','atlas-lab')?.spec.ports?.[0]?.targetPort===8080;
    case 'cni-fail':return !(h.removedLeases||[]).length;
    case 'oom-restart':return c.resources?.limits?.memory==='512Mi'&&(!w.fixed||+(find(w.objects,'ConfigMap','imgworker-config','media')?.data?.WORKER_CONCURRENCY)===4&&d.spec.replicas===6);
    case 'pending-fit':return !w.fixed||c.resources?.requests?.memory==='640Mi'&&c.resources?.limits?.memory==='1Gi';
    case 'probe-loop':return !h.schemaMismatch&&!!c.livenessProbe&&(!w.fixed||!!c.startupProbe);
    case 'policy-deny':if(!w.fixed&&find(w.objects,'NetworkPolicy','allow-dns-egress','shop'))return false;if(policySignature(w.objects)!==policySignature(baseline))return false;return !!find(w.objects,'NetworkPolicy','default-deny-egress','shop')&&(!w.fixed||!!find(w.objects,'NetworkPolicy','allow-dns-egress','shop'));
    case 'pvc-pending':return !!d.spec.template.spec.nodeSelector?.pool&&(!w.fixed||find(w.objects,'PersistentVolumeClaim','report-cache-data','cache')?.spec.storageClassName==='fast-ssd-wffc');
    case 'cpu-latency':return c.resources?.limits?.cpu==='2'&&(!w.fixed||h.kernelFixed);
    default:return true;
  }
}
function lookupObservation(w,s,line){const sig=signature(line);return s.observations.find(p=>sig===(w.fixed?p.afterSignature:p.signature));}
function observationUsable(w,s,observation,line){
  if(!canonical(w,s))return false;
  try{const a=tokens(line),stop=a.findIndex(t=>['|',';','&&','||'].includes(t)),call=parse(stop<0?a:a.slice(0,stop));if(a[0]==='kubectl'&&['get','describe','logs'].includes(call.verb)&&call.names.length&&Object.values(aliases).includes(call.kind)&&!call.names.some(n=>n.includes('$')))return select(w,call).length>0;}catch{return false;}
  return true;
}
function observationResult(w,s,p){
  const reachablePolicy=s.id==='policy-deny'&&redisAllowed(w)&&(dnsAllowed(w)||container(w,s).env?.some(e=>e.name==='REDIS_ADDR'&&e.value==='198.51.100.84:6379'));const phase=(w.fixed&&entryAvailable(w,s)||reachablePolicy&&entryAvailable(w,s)&&['business','app-logs'].includes(p.id))&&!(s.id==='dns-delay'&&p.id==='conntrack'&&!find(w.objects,'DaemonSet','node-local-dns','kube-system'))?'after':'before';let out=p[phase],objs=[];
  if(s.id==='missing-rule'&&['ip-rule','ip-route','route-get','networkd-conf'].includes(p.id)){const argv=tokens(p.command),pipe=argv.indexOf('|');out=routeCommand(w,s,pipe<0?argv:argv.slice(0,pipe))?.out||'';}
  if(s.id==='missing-rule'&&p.id==='business')out=cniReady(routingState(w,'node-b'))?'200':'000';
  if(p.id==='kernel'&&s.id==='cpu-latency')out=find(w.objects,'Node',w.contextNode||'node-c')?.status.nodeInfo.kernelVersion+'\n64';
  if(p.id==='memevents'&&s.id==='oom-restart'){const limit=container(w,s).resources?.limits?.memory;if(limit)out=out.replace(/^\d+/,String(quantity(limit)));}
  if(p.id==='write'&&s.id==='priority-chain'){const value=health(w,s).value;out=value===20?p.before:value===100?p.after:Array.from({length:10},(_,i)=>i<Math.round(value/10)?'200':'503').join(' ');}
  if(p.id==='queue'&&s.id==='pending-fit'){const queue=JSON.parse(out),ready=workload(w,s)?.status.readyReplicas||0;queue.pending_jobs=health(w,s).value;queue.workers_busy=Math.min(ready,queue.pending_jobs);const low=JSON.parse(p.after).oldest_job_age_s,high=JSON.parse(p.before).oldest_job_age_s;queue.oldest_job_age_s=Math.round(high+(low-high)*Math.min(1,ready/(s.config.replicas||4)));out=JSON.stringify(queue);}
  if(p.id==='api-metrics'&&s.id==='api-storm')out=out.replace(/(resource="pods"[^\n]*?=> )[\d.]+/g,'$1'+health(w,s).value);
  if(p.id==='p99'&&s.id==='cpu-latency')out=out.replace(/(?<=\{\} => )[0-9.]+/,String(health(w,s).value));
  if(p.id==='cpu-stat'&&s.id==='cpu-latency'){if(find(w.objects,'Node',w.contextNode||'node-c')?.status.nodeInfo.kernelVersion.includes('147.2.1'))out=p.after;const limit=container(w,s).resources?.limits?.cpu;out=out.replace(/^\d+/,limit?String(quantity(limit)*100000):'-1');}
  if(p.call.argv?.[0]==='kubectl')objs=select(w,{...p.call,ns:p.call.flags?.['-n']||'default'});
  mark(w,objs,out);if(p.call.names?.length&&objs.length)for(const o of objs)if(!w.named.includes(keyOf(o)))w.named.push(keyOf(o));const k=`Observation/_/${p.id}`;delete w.stale[k];w.seen[k]=true;if(!w.observedKeys.has(k)){w.observedKeys.add(k);w.observed.push(k);};w.readings[k]=s.id==='disk-pressure'&&p.id==='stats'?(out.split('\n')[1]?.trim().split(/\s+/)[4]||'')+' 可写层':out.split('\n').filter(Boolean).slice(0,2).join(' · ').slice(0,100);
  if(s.id==='service-selector'){
    if(p.id==='pods')mark(w,Object.values(w.objects).filter(o=>o.kind==='Pod'&&o.metadata.namespace==='atlas-lab'),out);
    if(p.id==='svc')mark(w,select(w,{kind:'Service',ns:'atlas-lab',names:[],flags:{}}),out);
    if(p.id==='slice')mark(w,select(w,{kind:'EndpointSlice',ns:'atlas-lab',names:[],flags:{}}),out);
    if(p.id==='request'||p.id==='direct')mark(w,[find(w.objects,'Pod','client','atlas-lab')].filter(Boolean),out);
  }
  if(/^No resources found/.test(out))return reply('',0,{err:out,facts:[p.id]});
  const code=/command terminated with exit code ([1-9])/.exec(out)?.[1]*1||(/^Error from server|^error:|\nerror:/.test(out)?1:0);return reply(code?'':out,code,{err:code?out:'',facts:[...new Set([p.id,...factsFor(w,s,p.call).filter(id=>factVisible(w,s,id,out,p.call))])]});
}
function factsFor(w,s,p){return s.observations.filter(o=>{
  const q=o.call;if(p.argv?.[0]!=='kubectl'||q.argv?.[0]!=='kubectl')return false;
  if(s.id==='service-selector'&&o.id==='slice'&&p.ns==='atlas-lab'&&(!p.names.length||p.names.includes('atlas-web'))&&(['Endpoints','EndpointSlice'].includes(p.kind)&&p.verb==='get'||p.kind==='Service'&&p.verb==='describe'))return true;
  if(p.verb==='get'||p.verb==='describe'||p.verb==='top'){
    if(p.kind!==q.kind||!(p.flags['-A']||q.ns===p.ns)||p.names.length&&q.names?.length&&!q.names.some(n=>n.includes('$('))&&!p.names.some(n=>q.names.includes(n)))return false;
    if(q.verb==='top')return p.verb==='top';
    if(q.verb==='describe')return p.verb==='describe'||p.verb==='get'&&['json','yaml'].includes(p.flags['-o']);
    if(q.verb!=='get')return false;
    if(q.flags['--show-labels']&&!p.flags['--show-labels']&&!['json','yaml'].includes(p.flags['-o']))return false;
    if(q.flags['-o']==='wide'&&p.flags['-o']!=='wide'&&!['json','yaml'].includes(p.flags['-o']))return false;
    if(String(q.flags['-o']||'').startsWith('jsonpath=')&&p.verb!=='describe'&&!['json','yaml'].includes(p.flags['-o'])&&!String(p.flags['-o']||'').startsWith('jsonpath='))return false;
    if(p.verb==='top')return false;return true;
  }
  if(p.verb==='logs')return q.verb==='logs'&&q.ns===p.ns&&(q.resource===p.resource||q.resource===p.pos?.[0]||w.fixed&&o.afterCommand&&p.argv.some(a=>o.afterCommand.includes(a)));
  if(p.verb==='rollout')return q.verb==='rollout'&&p.resource===q.resource;
  return false;
}).map(o=>o.id);}
function factVisible(w,s,id,out,call){
  if(id==='conntrack'&&/insert_failed=\d+/.test(out))return true;
  if(s.id==='disk-pressure'&&id==='node'&&/DiskPressure/.test(out)&&/True|False/.test(out))return true;
  if(s.id==='priority-chain'&&id==='ingesters'&&/ingester/.test(out)&&/readyReplicas/.test(out))return true;
  if(s.id==='service-selector'&&id==='slice'&&(/198\.51\.100\.\d+/.test(out)||/(?:Endpoints:|subsets|endpoints|ENDPOINTS)[\s\S]*(?:<none>|\[\s*\])/.test(out)))return true;
  if(s.id==='service-selector'&&id==='svc'&&String(call?.flags?.['-o']||'').includes('.spec.selector')&&/api|web/.test(out))return true;
  const p=s.observations.find(p=>p.id===id),baseline=p?.[w.fixed?'after':'before']||'';
  if(baseline.startsWith('No resources found')&&(/No resources found/.test(out)||/items[\s"']*:\s*\[\s*\]/.test(out)))return true;
  if(out.trim()&&!/^(NAME|NAMESPACE|NS|LAST SEEN|Events:)/.test(out)&&baseline.split('\n').some(row=>row.trim()===out.trim())||out.includes('\n')&&out.trim()&&baseline.includes(out.trim()))return true;
  const spec=s.evidence?.[id];if(spec)return spec.every(source=>new RegExp(source,'i').test(out));
  if(!out.trim())return false;if(/^(?:\d{3}\s*)+$/.test(out.trim())&&baseline.trim().split(/\s+/).every(v=>/^\d{3}$/.test(v))&&out.trim().split(/\s+/).every(v=>baseline.split(/\s+/).includes(v)))return true;
  if(out===baseline||baseline.split('\n').some(row=>row.trim()===out.trim()))return true;
  const lines=out.split('\n').filter(Boolean);if(lines.length===1&&/^(NAME|NAMESPACE|NS|LAST SEEN|Events:)/.test(lines[0]))return false;
  const values=baseline.match(/\b(?:[A-Za-z][\w.-]*-[\w.-]+|\d+\.\d+(?:\.\d+){0,2}|OOMKilled|ProgressDeadlineExceeded|WaitForFirstConsumer|SERVFAIL|NOERROR|Running|Pending|Unknown)\b/g)||[];
  return values.some(v=>out.includes(v));
}
const age=(w,o)=>{if(o._createdAt===undefined)return o._age||'0s';const seconds=Math.max(0,Math.floor(w.t-o._createdAt));if(seconds>=86400)return Math.floor(seconds/86400)+'d';if(seconds>=3600)return Math.floor(seconds/3600)+'h'+(Math.floor(seconds%3600/60)?Math.floor(seconds%3600/60)+'m':'');if(seconds>=60)return Math.floor(seconds/60)+'m'+(seconds%60?seconds%60+'s':'');return seconds+'s';};

function printGet(w,p,objects){
  const format=p.flags['-o']||'',single=p.names.length===1,data=single?objects[0]:{apiVersion:'v1',kind:'List',items:objects};
  if(!objects.length&&p.names.length)return reply(`Error from server (NotFound): ${plural(p.kind)} "${p.names[0]}" not found`,1);
  if(format==='json')return reply(JSON.stringify(data,(k,v)=>k.startsWith('_')||k==='display'?undefined:v,2));if(format==='yaml')return reply(!single&&objects.length>100?'apiVersion: v1\nkind: List\nitems:\n'+objects.map(o=>'- '+JSON.stringify(o,(k,v)=>k.startsWith('_')||k==='display'?undefined:v)).join('\n'):yaml(data));if(format==='name')return reply(objects.map(o=>o.kind.toLowerCase()+'/'+o.metadata.name).join('\n'));
  if(format.startsWith('jsonpath='))return reply(jsonpath(data,format.slice(9)));
  if(!objects.length)return reply('',0,{err:p.flags['--no-headers']?'':`No resources found${p.flags['-A']?'':` in ${p.ns} namespace.`}`});
  if(format.startsWith('custom-columns=')){const cols=format.slice(15).split(/,(?![^[]*\])/).map(x=>{const j=x.indexOf(':');return [x.slice(0,j),x.slice(j+1)];});return reply(table([...(p.flags['--no-headers']?[]:[cols.map(c=>c[0])]),...objects.map(o=>cols.map(c=>pathValues(o,c[1]).map(v=>typeof v==='object'?JSON.stringify(v):String(v)).join(',')||'<none>'))]));}
  const wide=format==='wide',labels=p.flags['--show-labels'],all=p.flags['-A']&&!clusterKinds.has(p.kind);let header,rows;
  const ready=o=>o.status.containerStatuses?.filter(c=>c.ready).length||0;
  switch(p.kind){
    case 'Pod':header=['NAME','READY','STATUS','RESTARTS','AGE',...wide?['IP','NODE','NOMINATED NODE','READINESS GATES']:[]];rows=objects.map(o=>[o.metadata.name,`${ready(o)}/${o.spec.containers?.length||1}`,o.status.display||o.status.phase||'Pending',String(o.status.containerStatuses?.[0]?.restartCount||0),age(w,o),...wide?[o.status.podIP||'<none>',o.spec.nodeName||'<none>','<none>','<none>']:[]]);break;
    case 'Service':header=['NAME','TYPE','CLUSTER-IP','EXTERNAL-IP','PORT(S)','AGE',...wide?['SELECTOR']:[]];rows=objects.map(o=>[o.metadata.name,o.spec.type||'ClusterIP',o.spec.clusterIP||'<none>','<none>',o.spec.ports?.map(p=>`${p.port}/${p.protocol||'TCP'}`).join(',')||'<none>',age(w,o),...wide?[labelString(o.spec.selector)]:[]]);break;
    case 'EndpointSlice':header=['NAME','ADDRESSTYPE','PORTS','ENDPOINTS','AGE'];rows=objects.map(o=>[o.metadata.name,o.addressType||'IPv4',o.ports?.map(x=>x.port).join(',')||'<unset>',o.endpoints?.flatMap(e=>e.addresses).join(',')||'<unset>',age(w,o)]);break;
    case 'Endpoints':header=['NAME','ENDPOINTS','AGE'];rows=objects.map(o=>[o.metadata.name,o.subsets?.flatMap(s=>(s.addresses||[]).flatMap(a=>(s.ports||[]).map(p=>a.ip+':'+p.port))).join(',')||'<none>',age(w,o)]);break;
    case 'Deployment':header=['NAME','READY','UP-TO-DATE','AVAILABLE','AGE'];rows=objects.map(o=>[o.metadata.name,`${o.status.readyReplicas||0}/${o.spec.replicas??1}`,String(o.status.updatedReplicas||0),String(o.status.availableReplicas||0),age(w,o)]);break;
    case 'ReplicaSet':header=['NAME','DESIRED','CURRENT','READY','AGE'];rows=objects.map(o=>[o.metadata.name,String(o.spec.replicas||0),String(o.status.replicas||0),String(o.status.readyReplicas||0),age(w,o)]);break;
    case 'DaemonSet':header=['NAME','DESIRED','CURRENT','READY','UP-TO-DATE','AVAILABLE','NODE SELECTOR','AGE'];rows=objects.map(o=>[o.metadata.name,String(o.status.desiredNumberScheduled||0),String(o.status.currentNumberScheduled||0),String(o.status.numberReady||0),String(o.status.updatedNumberScheduled||0),String(o.status.numberAvailable||0),labelString(o.spec.template?.spec.nodeSelector),age(w,o)]);break;
    case 'StatefulSet':header=['NAME','READY','AGE'];rows=objects.map(o=>[o.metadata.name,`${o.status.readyReplicas||0}/${o.spec.replicas||1}`,age(w,o)]);break;
    case 'Node':header=['NAME','STATUS','ROLES','AGE','VERSION',...wide?['INTERNAL-IP','EXTERNAL-IP','OS-IMAGE','KERNEL-VERSION','CONTAINER-RUNTIME']:[]];rows=objects.map(o=>[o.metadata.name,(o.status.conditions?.find(c=>c.type==='Ready')?.status==='True'?'Ready':'NotReady')+(o.spec.unschedulable?',SchedulingDisabled':''),'<none>',age(w,o),o.status.nodeInfo?.kubeletVersion||'v1.31.4',...wide?[o.status.addresses?.find(a=>a.type==='InternalIP')?.address||'<none>','<none>',o.status.nodeInfo?.osImage||'Debian GNU/Linux 12',o.status.nodeInfo?.kernelVersion||'6.1.0-26-amd64',o.status.nodeInfo?.containerRuntimeVersion||'containerd://1.7.24']:[]]);break;
    case 'NetworkPolicy':header=['NAME','POD-SELECTOR','AGE'];rows=objects.map(o=>[o.metadata.name,labelString(o.spec.podSelector?.matchLabels),age(w,o)]);break;
    case 'ConfigMap':header=['NAME','DATA','AGE'];rows=objects.map(o=>[o.metadata.name,String(Object.keys(o.data||{}).length),age(w,o)]);break;
    case 'PersistentVolumeClaim':header=['NAME','STATUS','VOLUME','CAPACITY','ACCESS MODES','STORAGECLASS','VOLUMEATTRIBUTESCLASS','AGE'];rows=objects.map(o=>[o.metadata.name,o.status.phase||'Pending',o.spec.volumeName||'',o.status.capacity?.storage||o.spec.resources?.requests?.storage||'',o.spec.accessModes?.map(v=>v==='ReadWriteOnce'?'RWO':'RWX').join(',')||'',o.spec.storageClassName||'','<unset>',age(w,o)]);break;
    case 'StorageClass':header=['NAME','PROVISIONER','RECLAIMPOLICY','VOLUMEBINDINGMODE','ALLOWVOLUMEEXPANSION','AGE'];rows=objects.map(o=>[o.metadata.name,o.provisioner||'',o.reclaimPolicy||'Delete',o.volumeBindingMode||'Immediate',String(o.allowVolumeExpansion??false),age(w,o)]);break;
    case 'PersistentVolume':header=['NAME','CAPACITY','ACCESS MODES','RECLAIM POLICY','STATUS','CLAIM','STORAGECLASS','VOLUMEATTRIBUTESCLASS','REASON','AGE'];rows=objects.map(o=>[o.metadata.name,o.spec.capacity?.storage||'20Gi',o.spec.accessModes?.map(v=>v==='ReadWriteOnce'?'RWO':'RWX').join(',')||'RWO',o.spec.persistentVolumeReclaimPolicy||'Delete',o.status.phase||'Bound',o.spec.claimRef?o.spec.claimRef.namespace+'/'+o.spec.claimRef.name:'',o.spec.storageClassName||'fast-ssd','<unset>','',age(w,o)]);break;
    case 'Event':header=['LAST SEEN','TYPE','REASON','OBJECT','MESSAGE'];rows=objects.map(o=>[age(w,o),o.type||'Normal',o.reason||'',`${(o.involvedObject?.kind||'Pod').toLowerCase()}/${o.involvedObject?.name||''}`,o.message||'']);break;
    default:header=['NAME','STATUS','AGE'];rows=objects.map(o=>[o.metadata.name,o.status.phase||'Active',age(w,o)]);
  }
  if(p.flags['-L']){const ls=String(p.flags['-L']).split(',');header.push(...ls.map(x=>x.split('/').at(-1).toUpperCase()));rows.forEach((r,i)=>r.push(...ls.map(x=>objects[i].metadata.labels?.[x]||'<none>')));}
  if(labels){header.push('LABELS');rows.forEach((r,i)=>r.push(labelString(objects[i].metadata.labels)));}
  if(all){header.unshift('NAMESPACE');rows.forEach((r,i)=>r.unshift(objects[i].metadata.namespace||''));}
  return reply(table([...(p.flags['--no-headers']?[]:[header]),...rows]));
}
function describe(w,p,objs){const totals=objs.some(o=>o.kind==='Node')?allocationTotals(w.objects):null;return reply(objs.map(o=>{
  let out=`Name:         ${o.metadata.name}\n${o.metadata.namespace?`Namespace:    ${o.metadata.namespace}\n`:''}Labels:       ${labelString(o.metadata.labels)}\n`;
  if(o.metadata.ownerReferences?.length)out+='Controlled By: '+o.metadata.ownerReferences.map(r=>r.kind+'/'+r.name).join(', ')+'\n';
  if(o.kind==='Service'){const e=Object.values(w.objects).filter(x=>x.kind==='EndpointSlice'&&x.metadata.namespace===o.metadata.namespace&&x.metadata.labels?.['kubernetes.io/service-name']===o.metadata.name);out+=`Selector:     ${labelString(o.spec.selector)}\nType:         ${o.spec.type}\nIP:           ${o.spec.clusterIP}\nPort:         http  ${o.spec.ports?.[0]?.port}/TCP\nTargetPort:   ${o.spec.ports?.[0]?.targetPort}/TCP\nEndpoints:    ${e.flatMap(x=>x.endpoints||[]).filter(x=>x.conditions?.ready).flatMap(x=>x.addresses).map(ip=>ip+':'+o.spec.ports[0].targetPort).join(',')||'<none>'}\nEvents:       <none>`;}
  else if(o.kind==='Pod'){const c=o.spec.containers?.[0]||{},st=o.status.containerStatuses?.[0]||{};out+=`Node:         ${o.spec.nodeName||'<none>'}\nStatus:       ${o.status.phase||'Pending'}\nIP:           ${o.status.podIP||'<none>'}\nContainers:\n  ${c.name||o.metadata.name}:\n    Image: ${c.image||'<none>'}\n    Last State: ${st.lastState?.terminated?'Terminated':'<none>'}\n${st.lastState?.terminated?`      Reason: ${st.lastState.terminated.reason}\n      Exit Code: ${st.lastState.terminated.exitCode}\n`:''}    Ready: ${st.ready?'True':'False'}\n    Restart Count: ${st.restartCount||0}\n    Limits:\n${Object.entries(c.resources?.limits||{}).map(([k,v])=>'      '+k+': '+v).join('\n')}\n    Requests:\n${Object.entries(c.resources?.requests||{}).map(([k,v])=>'      '+k+': '+v).join('\n')}\nEvents:\n${Object.values(w.objects).filter(e=>e.kind==='Event'&&e.involvedObject?.name===o.metadata.name&&e.metadata.namespace===o.metadata.namespace).map(e=>'  '+e.type+'  '+e.reason+'  '+e.message).join('\n')||'  <none>'}`;}
  else if(o.kind==='Node'){out+=`Taints: ${o.spec.taints?.map(t=>`${t.key}:${t.effect}`).join(',')||'<none>'}\nConditions:\n${o.status.conditions?.map(c=>`  ${c.type} ${c.status}`).join('\n')||''}\nAllocatable:\n  memory: ${o.status.allocatable?.memory||'15776596Ki'}\nAllocated resources:\n  cpu ${allocationText(w.objects,o,totals.get(o.metadata.name)).cpu}\n  memory ${allocationText(w.objects,o,totals.get(o.metadata.name)).memory}`;}
  else out+=yaml({...o.kind==='PriorityClass'?{Value:o.value,GlobalDefault:o.globalDefault,PreemptionPolicy:o.preemptionPolicy}:{},...o.kind==='StorageClass'?{Provisioner:o.provisioner,VolumeBindingMode:o.volumeBindingMode}:{},spec:o.spec,status:o.status,...o.data?{data:o.data}:{}});
  return out;
}).join('\n\n'));}

function fixture(w,s,name){const ns=s.config.namespace;const base=String(name).split('/').at(-1);
  if(base==='nodelocaldns.yaml'){const o=object('DaemonSet','node-local-dns','kube-system');o.spec={selector:{matchLabels:{'k8s-app':'node-local-dns'}},template:{spec:{hostNetwork:true,containers:[{name:'node-cache',image:'registry.k8s.io/dns/k8s-dns-node-cache:1.23.1'}]}}};return o;}
  if(base==='web-config.yaml'){const o=clone(find(w.objects,'ConfigMap','web-config','shop')||object('ConfigMap','web-config','shop'));o.data={...o.data,'features.yaml':'winterPromo: true'};return o;}
  if(base==='report-cache-data.yaml'){const o=clone(find(s.afterObjects,'PersistentVolumeClaim','report-cache-data','cache'));return o;}
  if(['web-a.yaml','web-b.yaml','pods.yaml','atlas-web.yaml'].includes(base)){const names=base==='web-a.yaml'?['web-a']:base==='web-b.yaml'?['web-b']:['web-a','web-b'];const items=names.map(n=>clone(find(s.objects,'Pod',n,'atlas-lab')));if(base==='atlas-web.yaml'){const service=clone(find(s.objects,'Service','atlas-web','atlas-lab'));service.spec.selector={app:'web'};items.unshift(service);}return {kind:'List',items};}
  if(base==='allow-dns-egress.yaml'){return {apiVersion:'networking.k8s.io/v1',kind:'NetworkPolicy',metadata:{name:'allow-dns-egress',namespace:'shop',labels:{}},spec:{podSelector:{},policyTypes:['Egress'],egress:[{to:[{namespaceSelector:{matchLabels:{'kubernetes.io/metadata.name':'kube-system'}},podSelector:{matchLabels:{'k8s-app':'kube-dns'}}}],ports:[{protocol:'UDP',port:53},{protocol:'TCP',port:53}]}]}};}
  return w.files[name]?parseManifest(w.files[name]):null;
}
function applyObjects(w,p,data){if(p.flags['--dry-run'])w.dryRunSeq=w.seq;const list=Array.isArray(data)?data:data.kind==='List'?data.items:[data];const out=[];
  for(const doc of list){if(!doc?.kind||!doc.metadata?.name)return reply('error: kind and metadata.name are required',1);const kind=kindOf(doc.kind.toLowerCase()),ns=doc.metadata.namespace||p.ns;const o=merge(object(kind,doc.metadata.name,ns),doc,true);o.kind=kind;validateObject(o);validateResources({candidate:o});if(kind==='Pod'&&doc.spec?.nodeName)o._explicitNodeName=doc.spec.nodeName;const old=find(w.objects,kind,o.metadata.name,ns);if(p.verb==='create'&&old&&!p.flags['--dry-run'])return reply(`Error from server (AlreadyExists): ${plural(kind)} \"${o.metadata.name}\" already exists`,1);if(p.flags['--dry-run']){out.push(p.flags['-o']==='json'?JSON.stringify(o,null,2):p.flags['-o']==='yaml'?yaml(o):`${kind.toLowerCase()}/${o.metadata.name} created (dry run)`);continue;}if(old){if(o.metadata.uid&&o.metadata.uid!==old.metadata.uid)return reply('Error from server (Invalid): metadata.uid is immutable',1);o.status=old.status;const merged=merge(old,o,true);validateResources({candidate:merged});put(w.objects,merged);}else{delete o.metadata.uid;delete o.metadata.creationTimestamp;if(w.id==='policy-deny'&&o.kind==='NetworkPolicy'&&/^allow-dns/.test(o.metadata.name)&&!w.recoveredOnce)w.t=Math.max(w.t,w.originT+240);o._createdAt=w.t;o._age='0s';put(w.objects,o);}out.push(`${kind.toLowerCase()}/${o.metadata.name} ${old?'configured':'created'}`);}return reply(out.join('\n'));}

function kubectl(w,s,argv){const initial=parse(argv);
 const flags=Object.entries(initial.flags).flatMap(([k,v])=>v===true?[k]:[k,String(v)]),join=results=>reply(results.map(r=>r.out).filter(Boolean).join('\n'),results.some(r=>r.code)?1:0,{err:results.map(r=>r.err).filter(Boolean).join('\n'),facts:[...new Set(results.flatMap(r=>r.facts||[]))],say:results.map(r=>r.say).filter(Boolean).join(' ')});
 if(['cordon','uncordon','drain'].includes(initial.verb)&&initial.names.length)return join([initial.resource,...initial.names].map(name=>kubectl(w,s,['kubectl',initial.verb,name,...flags])));
 if(['delete','scale','label','annotate','taint'].includes(initial.verb)){const assignments=initial.names.filter(n=>n.includes('=')||n.endsWith('-')),targets=initial.names.filter(n=>!assignments.includes(n));if(targets.length>1)return join(targets.map(name=>kubectl(w,s,['kubectl',initial.verb,initial.resource,name,...assignments,...flags])));}
 if(initial.verb==='set'&&['env','image','resources','selector'].includes(initial.pos[0])){const type=initial.pos[0],target=initial.pos[1]||'',rest=initial.pos.slice(2),values=rest.filter(v=>v.includes('=')||v.endsWith('-')),extra=rest.filter(v=>!values.includes(v)),targets=target.includes('/')?[target,...extra]:extra.map(name=>target+'/'+name);if(targets.length>1)return join(targets.map(t=>kubectl(w,s,['kubectl','set',type,t,...values,...flags])));}
 if(initial.verb==='rollout'){const action=initial.pos[0],target=initial.pos[1]||'',extra=initial.pos.slice(2),targets=target.includes('/')?[target,...extra]:extra.map(name=>target+'/'+name);if(targets.length>1)return join(targets.map(t=>kubectl(w,s,['kubectl','rollout',action,t,...flags])));}
 if(['get','describe'].includes(initial.verb)&&initial.names.length>1){const missing=initial.names.filter(n=>!find(w.objects,initial.kind,n.includes('/')?n.split('/').at(-1):n,initial.flags['-n']||w.namespace));if(missing.length){const result=kubectlMutation(w,s,argv);return {...result,code:1,err:missing.map(n=>'Error from server (NotFound): '+initial.resource+' "'+n+'" not found').join('\n')};}}
if(initial.flags['--dry-run']&&initial.flags['--dry-run']!=='none'){w.dryRunSeq=w.seq;if(!['client','server'].includes(initial.flags['--dry-run']))return reply('error: invalid dry-run value',1);if(['create','apply'].includes(initial.verb))return kubectlMutation(clone(w),s,argv);const copy=clone(w),clean=argv.filter((a,i)=>!a.startsWith('--dry-run=')&&a!=='--dry-run'&&argv[i-1]!=='--dry-run');const result=kubectl(copy,s,clean);return {...result,out:result.out+(result.code===0?' (dry run)':''),say:''};}if(!['patch','set','apply','create','scale','label','annotate','taint','expose'].includes(initial.verb))return kubectlMutation(w,s,argv);let result;try{result=kubectlMutation(w,s,argv);validateResources(w.objects);}catch(e){if(e instanceof TypeError||e instanceof InvalidObject)throw e;return reply('Error from server (Invalid): '+e.message,1);}return result;}
function kubectlMutation(w,s,argv){const p=parse(argv);p.ns=p.flags['-n']||w.namespace;p.names=p.names.map(n=>n.includes('/')&&!n.includes('=')?n.split('/').at(-1):n);let objs=select(w,p);
  if(p.verb==='config'){if(p.resource==='current-context')return reply('atlas-training');if(p.resource==='get-contexts')return reply('CURRENT   NAME             CLUSTER          AUTHINFO   NAMESPACE\n*         atlas-training   atlas-training   oncall     '+w.namespace);return reply('演练里没做这条：kubectl config '+p.resource,1,{unsupported:true});}
  if(p.verb==='version'){const version=Object.values(w.objects).find(o=>o.kind==='Node')?.status.nodeInfo?.kubeletVersion||'v1.31.4';return reply(`Client Version: ${version}${p.flags['--client']?'':'\nServer Version: '+version}`);}
  if(p.verb==='cluster-info')return reply('Kubernetes control plane is running at https://control-plane.atlas.example:6443\nCoreDNS is running at https://control-plane.atlas.example:6443/api/v1/namespaces/kube-system/services/kube-dns:dns/proxy');
  if(p.verb==='api-resources')return reply(table([['NAME','SHORTNAMES','APIVERSION','NAMESPACED','KIND'],...resourceNames.map(name=>{const kind=kindOf(name);return [name,Object.entries(aliases).filter(([short,k])=>k===kind&&short.length<4).map(x=>x[0]).join(','),object(kind,'resource').apiVersion,String(!clusterKinds.has(kind)),kind];})]));
  if(p.verb==='get'&&(p.resource.includes(',')||p.resource==='all')&&p.flags['-o']){const resources=p.resource==='all'?['pods','services','deployments','replicasets','daemonsets','statefulsets']:p.resource.split(',');const selected=resources.flatMap(resource=>select(w,{...p,resource,kind:kindOf(resource)}));if(['json','yaml','name'].includes(p.flags['-o'])||String(p.flags['-o']).startsWith('jsonpath=')){const data={apiVersion:'v1',kind:'List',items:selected};mark(w,selected,'@object');const clean=(k,v)=>k.startsWith('_')||k==='display'?undefined:v;return reply(p.flags['-o']==='json'?JSON.stringify(data,clean,2):p.flags['-o']==='yaml'?yaml(data):p.flags['-o']==='name'?selected.map(o=>o.kind.toLowerCase()+'/'+o.metadata.name).join('\n'):jsonpath(data,p.flags['-o'].slice(9)));}}
  if(p.verb==='get'&&p.resource.includes(',')){const results=p.resource.split(',').map(resource=>kubectl(w,s,['kubectl','get',resource,...p.names,...Object.entries(p.flags).flatMap(([k,v])=>v===true?[k]:[k,String(v)])]));return reply(results.map(r=>r.out).join('\n\n'),results.find(r=>r.code)?.code||0,{err:results.map(r=>r.err||'').filter(Boolean).join('\n'),facts:[...new Set(results.flatMap(r=>r.facts||[]))]});}
  if(p.verb==='get'&&p.resource==='all'){const results=['pods','services','deployments','replicasets','daemonsets','statefulsets'].map(resource=>kubectl(w,s,['kubectl','get',resource,...Object.entries(p.flags).flatMap(([k,v])=>v===true?[k]:[k,String(v)])]));const out=results.map(r=>r.out).filter(Boolean).join('\n\n');return reply(out,0,{err:out||p.flags['--no-headers']?'':`No resources found in ${p.ns} namespace.`,facts:[...new Set(results.flatMap(r=>r.facts||[]))]});}
  if(p.verb==='get'&&p.flags['--raw']){const observation=s.observations.find(o=>o.id==='latency');return observation?reply(observation[w.fixed?'after':'before'],0,{facts:['latency']}):reply('Error from server (NotFound): the requested path was not found',1);}
  if(p.verb==='get'||p.verb==='describe'||p.verb==='top'||p.verb==='events'){
    if(p.flags['-w']&&s.id==='cri-timeout'&&!w.host.runtimeDown&&!w.host.removedInFlight){w.t+=95;w.host.settled=true;s.reconcile(w);objs=select(w,p);}
    if(p.flags['-w']&&s.id==='rollout-stuck'&&!w.host.webConfigLoaded){w.t+=75;s.reconcile(w);objs=select(w,p);}
    if(p.verb==='events'){p.kind='Event';objs=select(w,p);}
    if(!resourceNames.includes(p.resource)&&!Object.values(w.objects).some(o=>o.kind===p.kind)&&p.kind!=='all'&&!Object.values(aliases).includes(p.kind))return reply(`error: the server doesn't have a resource type "${p.resource}"`,1);
    let result;
    if(p.verb==='describe')result=objs.length?describe(w,p,objs):p.names.length?reply(`Error from server (NotFound): ${plural(p.kind)} "${p.names[0]}" not found`,1):reply(p.flags['-A']?'No resources found.':`No resources found in ${p.ns} namespace.`);
    else if(p.verb==='top'){
      objs=objs.filter(o=>p.kind!=='Pod'||o.status.phase==='Running');
      result=reply(table([[...p.flags['-A']&&p.kind!=='Node'?['NAMESPACE']:[],'NAME','CPU(cores)',...p.kind==='Node'?['CPU(%)']:[],'MEMORY(bytes)',...p.kind==='Node'?['MEMORY(%)']:[]],...objs.map(o=>{const usage=o._usage||{cpu:'350m',memory:'5600Mi'};return [...p.flags['-A']&&p.kind!=='Node'?[o.metadata.namespace||'']:[],o.metadata.name,usage.cpu,...p.kind==='Node'?[Math.round(quantity(usage.cpu)/quantity(o.status.allocatable?.cpu||'4')*100)+'%']:[],usage.memory,...p.kind==='Node'?[Math.round(quantity(usage.memory)/quantity(o.status.allocatable?.memory||'16Gi')*100)+'%']:[]];})]));
    }
    else result=printGet(w,p,objs);
    if(p.verb==='top'&&p.flags['--no-headers'])result.out=result.out.split('\n').slice(1).join('\n');
    if(result.code===0){mark(w,objs,['json','yaml'].includes(p.flags['-o'])?'@object':result.out);if(p.names.length)for(const o of objs)if(!w.named.includes(keyOf(o)))w.named.push(keyOf(o));result.facts=factsFor(w,s,p);}if(p.flags['-w'])result.out+='\n[watch: 当前快照；再次执行可取下一次读数]';return result;
  }
  if(p.verb==='auth')return p.pos[0]==='can-i'?reply(p.argv.includes('delete')&&p.argv.some(a=>['ns','namespaces'].includes(a))?'no':'yes'):reply('error: expected can-i',1);
  if(p.verb==='explain')return reply(`KIND: ${kindOf(p.resource.split('.')[0])}\nVERSION: v1\nFIELDS:\n  metadata <Object>\n  spec <Object>\n  status <Object>`);
  if(p.verb==='edit')return reply('这台单行终端没有交互编辑器。用 kubectl patch、set，或 apply -f - <<EOF 贴入清单。',0,{say:'改哪几个字段，就把那几个字段写进 patch。'});
  if(p.verb==='logs'){
    let targets=[];if(p.flags['-l'])targets=Object.values(w.objects).filter(o=>o.kind==='Pod'&&o.metadata.namespace===p.ns&&matches(o,p.flags['-l']));else {const target=find(w.objects,p.names.length?p.kind:'Pod',p.names[0]||p.resource,p.ns);if(target){targets=target.kind==='Pod'||target.kind==='Job'?[target]:Object.values(w.objects).filter(o=>o.kind==='Pod'&&o.metadata.namespace===p.ns&&o.metadata.labels.app===target.metadata.name).slice(0,1);}}
    if(!targets.length&&p.flags['-l'])return reply(`No resources found in ${p.ns} namespace.`);
    if(!targets.length)return reply(`Error from server (NotFound): ${plural(p.names.length?p.kind:'Pod')} \"${p.names[0]||p.resource}\" not found`,1);
    const out=targets.map(o=>o._logs||'level=info msg="ready"').join('\n');mark(w,targets,out);const facts=s.observations.filter(o=>o.call.verb==='logs'&&o.call.ns===p.ns&&(o.id==='migrate'?targets.some(t=>t.kind==='Job'):targets.some(t=>t.metadata.labels.app===s.config.workload))).map(o=>o.id);return reply(p.flags['--tail']?out.split('\n').slice(-Number(p.flags['--tail'])).join('\n'):out,0,{facts});
  }
  if(p.verb==='debug'&&p.kind==='Node'){const previous=w.contextNode,name=p.names[0];if(!find(w.objects,'Node',name))return reply('node '+name+' not found',1);if(!p.inner.length)return reply('Use kubectl debug node/NAME -- COMMAND; interactive sessions are unavailable.',1);w.contextNode=name;try{return hostCommand(w,s,p.inner,p.inner.join(' '));}finally{w.contextNode=previous;}}
  if(p.verb==='exec')return remoteExec(w,s,p);
  if(p.verb==='apply'||p.verb==='create'&&p.flags['-f']){const file=p.flags['-f'];const data=fixture(w,s,file);if(!data)return reply(`error: the path "${file||''}" does not exist; use apply -f - <<EOF with a manifest`,1);return applyObjects(w,p,data);}
  if(p.verb==='create'&&p.kind==='ConfigMap'){const name=p.names[0];if(!name)return reply('error: NAME is required',1);const o=object('ConfigMap',name,p.ns);o.data={};for(const pair of p.flags['--from-literal']||[]){const at=pair.indexOf('=');if(at<1)return reply('error: literal must be key=value',1);o.data[pair.slice(0,at)]=pair.slice(at+1);}return applyObjects(w,p,o);}
  if(p.verb==='create'&&p.kind==='PodDisruptionBudget'){const name=p.names[0];if(!name)return reply('error: NAME is required',1);const o=object('PodDisruptionBudget',name,p.ns);if(find(w.objects,o.kind,name,p.ns))return reply(`Error from server (AlreadyExists): poddisruptionbudgets.policy \"${name}\" already exists`,1);o.spec={selector:{matchLabels:Object.fromEntries(String(p.flags['-l']||'app=ingester').split(',').map(x=>x.split('=')))},minAvailable:+p.flags['--min-available']};put(w.objects,o);return reply(`poddisruptionbudget.policy/${name} created`);}
  if(['cordon','uncordon','drain'].includes(p.verb)){const node=find(w.objects,'Node',p.resource);if(!node)return reply(`Error from server (NotFound): nodes "${p.resource}" not found`,1);node.spec.unschedulable=p.verb!=='uncordon';if(p.verb==='drain')w.host.drained=true;return reply(`node/${node.metadata.name} ${p.verb==='drain'?'drained':p.verb==='cordon'?'cordoned':'uncordoned'}`);}
  if(p.verb==='rollout'){
    const action=p.pos[0],target=p.pos[1]||'', [r,n]=target.includes('/')?target.split('/'):[target,p.pos[2]],kind=kindOf(r),d=find(w.objects,kind,n,p.ns);
    if(['pause','resume'].includes(action))return reply(`演练里没做这条：kubectl rollout ${action}。`,1,{unsupported:true});
    if(!d)return reply(`Error from server (NotFound): ${plural(kind)} "${n||''}" not found`,1);
    if(action==='status'){if(s.id==='rollout-stuck'&&w.host.webConfigAt!==undefined&&!w.host.webConfigLoaded){w.t+=75;s.reconcile(w);}const rs=Object.values(w.objects).find(o=>o.kind==='ReplicaSet'&&o.metadata.namespace===p.ns&&o.metadata.name===d._activeRS),available=kind==='Deployment'?rs?.status.readyReplicas||0:d.status.numberReady||0,desired=kind==='Deployment'?d.spec.replicas??1:d.status.desiredNumberScheduled||0,good=available===desired&&(kind!=='Deployment'||d.status.updatedReplicas===desired);return reply(good?`${kind.toLowerCase()} "${n}" successfully rolled out`:`Waiting for ${kind.toLowerCase()} "${n}" rollout to finish: ${available} of ${desired} updated replicas are available...`,good?0:1,{facts:s.observations.filter(o=>o.call.verb==='rollout'&&o.call.resource==='status').map(o=>o.id)});}
    if(action==='history')return reply(`deployment.apps/${n}\n`+table([['REVISION','CHANGE-CAUSE','REPLICASET'],...rolloutHistory(w,d)]));
    if(action==='restart'){d.metadata.annotations['kubectl.kubernetes.io/restartedAt']=`sim-${w.seq}`;d.spec.template.metadata||={};d.spec.template.metadata.annotations||={};d.spec.template.metadata.annotations['kubectl.kubernetes.io/restartedAt']=`sim-${w.seq}`;return reply(`${kind.toLowerCase()}.apps/${n} restarted`);}
    if(action==='undo'){const rs=rollback(w,d,p.flags['--to-revision']);return rs?reply(`${kind.toLowerCase()}.apps/${n} rolled back`):reply('error: no previous revision found to roll back to',1);}
    return reply(`error: unknown rollout command "${action}"`,1);
  }
  if(p.verb==='set'){
    const type=p.pos[0],target=p.pos[1]||'', [r,n]=target.includes('/')?target.split('/'):[target,p.pos[2]],kind=kindOf(r),o=find(w.objects,kind,n,p.ns);if(!o)return reply(`Error from server (NotFound): ${plural(kind)} "${n||''}" not found`,1);
    if(type==='selector'){const values=p.pos.slice(target.includes('/')?2:3).filter(x=>x.includes('='));o.spec.selector=Object.fromEntries(values.map(x=>x.split('=')));return reply(`${kind.toLowerCase()}/${n} selector updated`);}
    const spec=o.spec.template?.spec||o.spec,containers=spec.containers||[];
    if(type==='image')for(const kv of p.pos.filter(x=>x.includes('='))){const at=kv.indexOf('='),name=kv.slice(0,at),image=kv.slice(at+1);for(const c of containers)if(name==='*'||c.name===name)c.image=image;}
    else if(type==='env')for(const c of containers){c.env||=[];for(const kv of p.pos.filter(x=>x.includes('='))){const at=kv.indexOf('='),name=kv.slice(0,at),value=kv.slice(at+1),old=c.env.find(e=>e.name===name);if(old)old.value=value;else c.env.push({name,value});}}
    else if(type==='resources')for(const c of containers){c.resources||={};for(const field of ['limits','requests'])if(p.flags['--'+field]){c.resources[field]||={};for(const pair of String(p.flags['--'+field]).split(',')){const [k,v]=pair.split('=');c.resources[field][k]=v;}}}
    else return reply(`error: unknown set command "${type}"`,1);
    return reply(`${displayResource(kind)}/${n} ${type} updated`);
  }
  if(p.verb==='delete'){
    if(p.kind==='Namespace'&&p.names.some(n=>['kube-system','kube-public','kube-node-lease'].includes(n)))return reply('Error from server (Forbidden): namespaces is forbidden: oncall cannot delete system namespaces',1);
    if(!objs.length)return reply(`Error from server (NotFound): ${plural(p.kind)} "${p.names[0]||''}" not found`,1);
    for(const o of objs){if(o.kind==='Namespace')for(const [key,child]of Object.entries(w.objects))if(child.metadata.namespace===o.metadata.name)delete w.objects[key];w.seen[keyOf(o)]=true;if(!w.named.includes(keyOf(o)))w.named.push(keyOf(o));delete w.objects[keyOf(o)];if(o.kind==='Pod'&&o.metadata.ownerReferences){const d=Object.values(w.objects).find(d=>d.kind==='Deployment'&&d.metadata.namespace===o.metadata.namespace&&d.metadata.name===o.metadata.labels.app);if(d&&d.spec.replicas>0){const next=clone(o);next.metadata.name=o.metadata.name.replace(/-[^-]+$/,`-${nextSuffix(w,o.metadata.name)}`);delete next.metadata.uid;delete next.metadata.creationTimestamp;next._age='0s';next._createdAt=w.t;next._env=clone(find(w.objects,'ConfigMap',o.metadata.labels.app+'-config',o.metadata.namespace)?.data||{});next.status.containerStatuses?.forEach(c=>c.restartCount=0);put(w.objects,next);if(s.id==='cri-timeout')w.host.replacement={name:next.metadata.name,createdAt:w.t};}}}
    return reply(objs.map(o=>`${o.kind.toLowerCase()} "${o.metadata.name}" deleted`).join('\n'));
  }
  if(p.verb==='patch'){
    if(objs.length!==1)return reply(`Error from server (NotFound): ${plural(p.kind)} "${p.names[0]||''}" not found`,1);
    const o=objs[0];let patch;try{patch=JSON.parse(p.flags['-p']||'null');}catch(error){const raw=String(p.flags['-p']||''),stack=[];let quoted=false,escape=false;for(const c of raw){if(escape){escape=false;continue;}if(c==='\\'&&quoted){escape=true;continue;}if(c==='"'){quoted=!quoted;continue;}if(quoted)continue;if(c==='{'||c==='[')stack.push(c);if(c==='}'||c===']')stack.pop();}const braces=stack.filter(c=>c==='{').length,brackets=stack.filter(c=>c==='[').length;return reply('error: invalid JSON: '+error.message,2,{say:quoted?'JSON 的字符串没收尾，检查双引号。':stack.length?'JSON 没收尾，少了 '+[braces?braces+' 个 }':'',brackets?brackets+' 个 ]':''].filter(Boolean).join('、')+'。':'JSON 的键、逗号或引号不完整，检查报错位置。'});}if(!patch)return reply('error: --patch is required',1);if(o.kind==='PersistentVolume'&&(patch.spec?.nodeAffinity||Array.isArray(patch)&&patch.some(p=>p.path.startsWith('/spec/nodeAffinity'))))return reply('Error from server (Invalid): spec.nodeAffinity is immutable',1);
    if(o.kind==='PersistentVolumeClaim'&&patch.spec?.accessModes&&JSON.stringify(patch.spec.accessModes)!==JSON.stringify(o.spec.accessModes))return reply('Error from server (Forbidden): spec is immutable after creation except resources.requests and volumeAttributesClassName for bound claims',1);
    const next=p.flags['--type']==='json'?jsonPatch(o,patch):merge(o,patch,p.flags['--type']!=='merge');if(next.kind!==o.kind||next.metadata.name!==o.metadata.name||next.metadata.namespace!==o.metadata.namespace||next.metadata.uid!==o.metadata.uid||next.metadata.creationTimestamp!==o.metadata.creationTimestamp)return reply('Error from server (Invalid): resource identity and creationTimestamp are immutable',1);validateObject(next);put(w.objects,next);return reply(`${o.kind.toLowerCase()}/${o.metadata.name} patched${JSON.stringify(o)===JSON.stringify(next)?' (no change)':''}`);
  }
  if(p.verb==='scale'){if(!objs.length)return reply(`Error from server (NotFound): ${plural(p.kind)} \"${p.names[0]||''}\" not found`,1);const n=+p.flags['--replicas'];if(!Number.isInteger(n)||n<0)return reply('error: invalid replicas',1);if(n>MAX_REPLICAS)return reply(`演练里最多 ${MAX_REPLICAS} 个副本`,1);for(const o of objs)o.spec.replicas=n;return reply(objs.map(o=>`${o.kind.toLowerCase()}.apps/${o.metadata.name} scaled`).join('\n'));}
  if(p.verb==='label'||p.verb==='annotate'){
    const field=p.verb==='label'?'labels':'annotations';
    const assignments=p.names.filter(x=>x.includes('=')||x.endsWith('-'));p.names=p.names.filter(x=>!assignments.includes(x));objs=select(w,p);if(!objs.length)return reply(`Error from server (NotFound): ${plural(p.kind)} \"${p.names[0]||''}\" not found`,1);
    for(const o of objs)for(const pair of assignments.filter(x=>x.includes('='))){const at=pair.indexOf('='),k=pair.slice(0,at),v=pair.slice(at+1);if(o.metadata[field][k]&&o.metadata[field][k]!==v&&!p.flags['--overwrite'])return reply(`error: '${k}' already has a value (${o.metadata[field][k]}), and --overwrite is false`,1);}
    for(const o of objs)for(const pair of assignments){if(pair.endsWith('-')&&!pair.includes('='))delete o.metadata[field][pair.slice(0,-1)];else{const at=pair.indexOf('='),k=pair.slice(0,at),v=pair.slice(at+1);o.metadata[field][k]=v;}}
    return reply(objs.map(o=>`${o.kind.toLowerCase()}/${o.metadata.name} ${p.verb==='label'?'labeled':'annotated'}`).join('\n'));
  }
  if(p.verb==='taint'){
    if(p.kind!=='Node')return reply('error: taint only supports nodes',1);const assignments=p.names.filter(x=>x.includes(':')||x.endsWith('-'));p.names=p.names.filter(x=>!assignments.includes(x));objs=select(w,p);if(!objs.length)return reply('Error from server (NotFound): nodes not found',1);
    for(const o of objs)for(const value of assignments){o.spec.taints||=[];if(value.endsWith('-')){const [key,effect]=value.slice(0,-1).split(':');o.spec.taints=o.spec.taints.filter(t=>t.key!==key||effect&&t.effect!==effect);}else{const [pair,effect]=value.split(':'),[key,taintValue]=pair.split('=');if(!['NoSchedule','PreferNoSchedule','NoExecute'].includes(effect))return reply('error: invalid taint effect',1);const old=o.spec.taints.find(t=>t.key===key&&t.effect===effect);if(old&&!p.flags['--overwrite'])return reply('error: taint exists; use --overwrite',1);if(old)old.value=taintValue||'';else o.spec.taints.push({key,value:taintValue||'',effect});}}return reply(objs.map(o=>`node/${o.metadata.name} tainted`).join('\n'));
  }
  return reply(`演练里没做这条：kubectl ${p.verb}。输入 help 查看可用命令。`,1,{unsupported:true});
}

function remoteExec(w,s,p){
  let a=p.inner;if(!a.length)return reply('error: you must specify at least one command for the container',1);
  const target=p.resource,kind=['Pod','Deployment','DaemonSet','ReplicaSet','Job'].includes(p.kind)?p.kind:'Pod',name=p.names[0]||target;
  const o=find(w.objects,kind,name,p.ns);if(!o)return reply(`Error from server (NotFound): pods "${name}" not found`,1);
  mark(w,[o]);const text=a.join(' ');
  if((a[0]==='sh'||a[0]==='bash')&&!a.includes('-c'))return reply('单行终端不提供交互 shell。用 kubectl exec POD -- COMMAND 直接执行命令。',1);
  if(a[0]==='sh'||a[0]==='bash')a=tokens(a.slice(2).join(' '));
  if(a.includes(';')&&!a.includes('for')){const groups=[[]];for(const token of a){if(token===';')groups.push([]);else groups.at(-1).push(token);}const results=groups.filter(g=>g.length).map(g=>remoteExec(w,s,{...p,inner:g}));return reply(results.map(r=>r.out).join('\n'),results.at(-1)?.code||0,{facts:[...new Set(results.flatMap(r=>r.facts||[]))]});}
  if(s.id==='service-selector'&&/curl|wget/.test(text)){
    if(text.includes('for ')){const ips=[...text.matchAll(/198\.51\.100\.\d+/g)].map(m=>m[0]);return reply(ips.map(ip=>serviceRequest(w,s,`http://${ip}:8080/`).out).join('\n'),0,{facts:['direct']});}
    return serviceRequest(w,s,a.find(x=>/^https?:/.test(x))||'http://atlas-web/');
  }
  if(s.id==='missing-rule'&&(o.metadata.labels.app==='cni-agent'||o.metadata.name==='cni-agent')){const pod=o.kind==='Pod'?o:Object.values(w.objects).find(t=>t.kind==='Pod'&&t.metadata.namespace===p.ns&&t.metadata.labels.app==='cni-agent'),previous=w.contextNode;w.contextNode=pod?.spec.nodeName||previous||'node-b';try{return hostCommand(w,s,a,a.join(' '));}finally{w.contextNode=previous;}}
  const targetPod=o.kind==='Pod'?o:Object.values(w.objects).find(t=>t.kind==='Pod'&&t.metadata.namespace===p.ns&&t.metadata.labels.app===o.metadata.name);const file=fileCommand(w,s,a,targetPod);if(file){if(s.id==='cpu-latency'&&a.some(v=>v.includes('cpu.stat')))file.facts=['cpu-stat'];if(s.id==='oom-restart'&&a.some(v=>v.includes('memory.events')))file.facts=['memevents'];return file;}
  const phase=w.fixed?'after':'before',observed=id=>s.observations.find(o=>o.id===id)?.[phase]||'';
  if(text.includes('nslookup')){const good=s.id==='policy-deny'?dnsAllowed(w,p.ns,a.includes('-vc')?'TCP':'UDP',targetPod):w.fixed||p.ns==='tools';const block='Server:\t\t203.0.113.10\nAddress:\t203.0.113.10:53\n\nName:\tredis.shop.svc.cluster.local\nAddress: 203.0.113.57';return reply(good?block:';; connection timed out; no servers could be reached\n\ncommand terminated with exit code 1',good?0:1,{facts:s.id==='policy-deny'&&p.ns==='shop'?['dns']:[]});}
  if(a[0]==='nc'){
    const target=a.find(x=>/^\d+\.\d+\.\d+\.\d+$/.test(x))||a.find((x,i)=>i>0&&!x.startsWith('-')&&!/^\d+$/.test(x))||'redis',port=a.at(-1);
    if(s.id==='policy-deny'){const route=connection(w,targetPod,target,port,a.includes('-u')?'UDP':'TCP');if(route.dropped||!route.known)return reply(`nc: connect to ${target}:${port} timed out`,1);return reply(route.listening?`${target} (${target}:${port}) open`:`nc: can't connect to ${target}:${port}: Connection refused`,route.listening?0:1,{facts:route.listening?['direct']:[]});}
    const open=port==='6379'&&['redis','203.0.113.57','198.51.100.84'].includes(target);return reply(open?`${target} (${target}:${port}) open`:`nc: can't connect to ${target}:${port}: Connection refused`,open?0:1,{facts:open?['direct']:[]});
  }
  if(s.id==='policy-deny'&&['curl','wget'].includes(a[0])){const address=a.find(v=>/^https?:/.test(v));if(address){const url=new URL(address),port=+(url.port||(url.protocol==='https:'?443:80)),route=connection(w,targetPod,url.hostname,port);if(route.dropped||!route.known)return reply(`${a[0]}: (28) ${route.dns?'Resolving':'Connection'} timed out`,a[0]==='curl'?28:4);if(!route.listening)return reply(`${a[0]}: (7) Failed to connect: Connection refused`,a[0]==='curl'?7:4);if(route.destination.metadata.labels.app==='redis')return reply('curl: (52) Empty reply from server',52);return business(w,s,a);}}

  if(text.includes('Pause Young'))return reply(observed('gc'),0,{facts:['gc']});
  if(text.includes('/etc/resolv.conf'))return reply(observed('resolv').split('\n').filter(l=>!l.startsWith('PRETTY_NAME')).join('\n'));
  if(text.includes('/etc/os-release'))return reply(observed('resolv').split('\n').find(l=>l.startsWith('PRETTY_NAME'))||'PRETTY_NAME="Debian GNU/Linux 12 (bookworm)"');
  if(text.includes('time_namelookup'))return reply(observed('latency'),0,{facts:['latency']});
  if(text.includes('/tmp')){const rows=observed('tmp').split('\n');return reply(a[0]==='du'?rows[1]:a[0]==='df'?rows[2]:a[0]==='ls'?Array.from({length:w.fixed?3:Math.min(100,+rows[0]||0)},(_,i)=>`render-${i}`).join('\n'):observed('tmp'),0,{facts:[]});}
  if(a[0]==='curl'||a[0]==='wget')return business(w,s,a);
  if(a[0]==='printenv'||a[0]==='env')return reply((o.spec.template?.spec||o.spec).containers?.flatMap(c=>(c.env||[]).map(e=>`${e.name}=${e.value}`)).join('\n')||'');
  return reply(`sh: ${a[0]}: command not found`,127,{unsupported:true,say:'这个容器里没装这个，换个办法。'});
}
function serviceRequest(w,s,url){
  const ip=url.match(/198\.51\.100\.\d+/)?.[0],port=+(url.match(/:(\d+)\//)?.[1]||80);let ok;
  if(ip){const pod=Object.values(w.objects).find(o=>o.kind==='Pod'&&o.status.podIP===ip);ok=pod&&port===8080;return reply(ok?'atlas-'+pod.metadata.name:`curl: (7) Failed to connect to ${ip} port ${port}: Connection refused`,ok?0:7,{facts:['direct']});}
  ok=serviceTargets(w,find(w.objects,'Service','atlas-web','atlas-lab')).length>0;const host=url.replace(/^https?:\/\//,'').split('/')[0];const backend=serviceTargets(w,find(w.objects,'Service','atlas-web','atlas-lab')).at(-1);return reply(ok?'atlas-'+backend.pod.metadata.name:`curl: (7) Failed to connect to ${host} port 80 after 2 ms: Couldn't connect to server\ncommand terminated with exit code 7`,ok?0:7,{facts:['request']});
}
function business(w,s,argv){
  const address=argv.find(v=>/^https?:/.test(v)),query=argv[argv.indexOf('--data-urlencode')+1],p=s.observations.find(p=>p.command.includes('curl')&&address&&p.command.includes(address)&&(!address.includes('/api/v1/query')||query&&p.command.includes(query.replace(/^query=/,''))))||s.observations.find(p=>['business','request','queue','write','svc-errors'].includes(p.id))||s.observations.find(p=>['stats','latency'].includes(p.id)&&p.command.includes('curl'));
  if(!p)return reply(w.fixed?'200':'503',w.fixed?0:1);
  const result=observationResult(w,s,p);
  if(w.host.worse&&/^[\d.]+$/.test(result.out))result.out=String(s.config.worse??s.config.metric[2]);
  const url=argv.find(x=>/^https?:/.test(x))||'';
  if(url.includes('/api/v1/query'))return reply(JSON.stringify({status:'success',data:{resultType:'vector',result:[{metric:{},value:[w.t,result.out.trim()]}]}}),0,{facts:[p.id]});
  if(argv.includes('-I')||argv.some(x=>/^-[a-zA-Z]*I/.test(x)))return reply(`HTTP/2 200\n${result.out.split('\n').find(x=>x.startsWith('x-'))||''}`,0,{facts:[p.id]});
  if(!argv.includes('-w')&&!argv.some(x=>x.startsWith('--write-out'))&&/^\d{3}( |$)/.test(result.out))return reply(w.fixed?'ok':'upstream unavailable',w.fixed?0:0,{facts:[p.id]});
  const writeAt=argv.indexOf('-w');if(writeAt>=0){const fields=result.out.split(/\s+/),status=fields.find(x=>/^\d{3}$/.test(x))||'200',duration=fields.find(x=>/^\d+\.\d+$/.test(x))||'0.001';return reply(String(argv[writeAt+1]||'').replaceAll('%{http_code}',status).replaceAll('%{time_total}',duration).replaceAll('%{time_namelookup}',s.id==='dns-delay'?String(health(w,s).value):'0.001').replaceAll('\\n','\n').replace(/\n$/,''),0,{facts:[p.id]});}
  return result;
}
function forensic(w,s,argv){
  const line=argv.join(' '),phase=w.fixed?'after':'before',get=id=>s.observations.find(p=>p.id===id)?.[s.id==='dns-delay'&&id==='conntrack'&&!find(w.objects,'DaemonSet','node-local-dns','kube-system')?'before':phase],r=(out,id)=>{if(id&&out&&s.observations.some(p=>p.id===id)){const key='Observation/_/'+id;delete w.stale[key];w.seen[key]=true;w.readings[key]=String(out).slice(0,100);if(!w.observedKeys.has(key)){w.observedKeys.add(key);w.observed.push(key);}}return reply(out,0,{facts:id?[id]:[]});};
  if(argv[0]==='uname')return r(s.id==='cpu-latency'?find(w.objects,'Node',w.contextNode||'node-c')?.status.nodeInfo.kernelVersion:(get('kernel')||'Linux 6.1.0').split('\n')[0],'kernel');
  if(argv[0]==='nproc')return r((get('kernel')||'\n64').split('\n')[1]||'64');
  if(argv[0]==='ps'&&get('threads'))return r(get('threads'),'threads');
  if(argv[0]==='date'){const t=w.t%86400;return r([Math.floor(t/3600),Math.floor(t/60)%60,t%60].map(n=>String(n).padStart(2,'0')).join(':'));}
  if(argv[0]==='conntrack'&&argv.includes('-S')){const rows=(get('conntrack')||'').split('\n').filter(l=>l.startsWith('insert_failed=')),sample=w.t-s.start.t>=60?1:0;return r((rows[sample]||rows[0]||'insert_failed=0').split(' ').map((v,i)=>`cpu=${i} ${v}`).join('\n'),'conntrack');}
  if(argv[0]==='cat'&&line.includes('/etc/resolv.conf'))return r((get('resolv')||'nameserver 203.0.113.10').split('\n').filter(l=>!l.startsWith('PRETTY_NAME')).join('\n'),'resolv');
  if(argv[0]==='grep'&&line.includes('PRETTY_NAME'))return r((get('resolv')||'PRETTY_NAME="Debian GNU/Linux 12 (bookworm)"').split('\n').find(l=>l.startsWith('PRETTY_NAME'))||'');
  if(argv[0]==='cat'&&line.includes('memory.'))return r(get('memevents')||'', 'memevents');
  if(argv[0]==='cat'&&line.includes('cpu.cfs'))return r((get('cpu-stat')||'200000\n100000').split('\n').slice(0,2).join('\n'));
  if(argv[0]==='grep'&&line.includes('cpu.stat'))return r((get('cpu-stat')||'').split('\n').slice(w.t-s.start.t>=60?5:2,w.t-s.start.t>=60?8:5).join('\n'),'cpu-stat');
  if(argv[0]==='promtool'){
    const q=argv.at(-1);const p=s.observations.find(p=>p.command.includes(q));if(p){const rows=p[phase].split('\n').filter(l=>l.includes('=>'));
      if(s.id==='api-storm')return r(q.includes('topk')?rows.slice(0,3).join('\n'):q.includes('429')?rows[3]:rows[4],p.id);
      return r(q.includes('0.50')||q.includes('SERVFAIL')?rows[1]||rows[0]:rows[0],p.id);
    }
  }
  if(argv[0]==='promtool'&&s.tools.promtool){if(argv[1]!=='query'||argv[2]!=='instant'||argv.length<4)return reply(usage.promtool,1);const query=argv.at(-1);if(s.id==='oom-restart'){const pods=Object.values(w.objects).filter(o=>o.kind==='Pod'&&o.metadata.namespace==='media'),values=pods.map(p=>quantity(p._usage?.memory||'0Mi'));return r('{} => '+Math.max(0,...values)+' @['+w.t+']','top');}return reply('No matching metric in this case. Usage: '+usage.promtool,1);}
  if(argv[0]==='df')return r(get('df')||get('tmp')?.split('\n').slice(-1).join('\n')||'','df');
  if(argv[0]==='du'){const rows=(get('du')||'').split('\n'),paths=argv.slice(1).filter(x=>x.startsWith('/'));return r(paths.length?rows.filter(row=>paths.some(path=>path.endsWith('*')?row.split('\t')[1]?.startsWith(path.slice(0,-1)):row.endsWith(path))).join('\n'):rows.join('\n'),'du');}
  if(argv[0]==='dig'&&s.id==='dns-delay'){const name=argv.find((v,i)=>i>0&&!v.startsWith('-')&&!v.startsWith('+')&&!v.startsWith('@'))||'inventory.shop.svc.cluster.local';return r(';; ->>HEADER<<- opcode: QUERY, status: NOERROR, id: 14203\n;; ANSWER SECTION:\n'+name+'. 30 IN A 203.0.113.57\n;; Query time: '+(w.fixed?'2':'5006')+' msec\n;; SERVER: '+(argv.find(v=>v.startsWith('@'))?.slice(1)||'203.0.113.10')+'#53','latency');}
  if(argv[0]==='dig'&&s.id==='api-storm')return r(';; ->>HEADER<<- opcode: QUERY, status: '+(w.fixed?'NOERROR':'SERVFAIL')+', id: 14203','dns');
  if(argv[0]==='tcpdump')return r(get('tcpdump')||'','tcpdump');
  if(argv[0]==='iostat')return r(get('iostat')||'','iostat');
  if(argv[0]==='systemd-analyze')return r(get('networkd-conf')||'','networkd-conf');
  if(argv[0]==='ip'&&argv[1]==='rule')return r(get('ip-rule')||'','ip-rule');
  if(argv[0]==='ip'&&argv[1]==='route')return r(argv[2]==='get'?get('route-get'):get('ip-route'),argv[2]==='get'?'route-get':'ip-route');
  if(argv[0]==='docker'&&line.includes('imagetools inspect'))return r(get('manifest')||'','manifest');
  if(argv[0]==='crictl'){
    if(argv[1]==='images'){const images=[...new Set(Object.values(w.objects).filter(o=>o.kind==='Pod').flatMap(o=>o.spec.containers||[]).map(c=>c.image).filter(Boolean))];if(!w.host.imagesPruned)images.push('registry.example/atlas/pdf-render:3.3.9');return r(table([['IMAGE','TAG','IMAGE ID','SIZE'],...images.map(image=>{const at=image.lastIndexOf(':');return [image.slice(0,at),image.slice(at+1),hashName(image),'2.1GB'];})]));}
    if(argv[1]==='stats')return r(get('stats')||'','stats');
    if(argv[1]==='info')return r('{"status":{"conditions":[{"type":"RuntimeReady","status":true}]}}');
    if(argv[1]==='pods')return r((get('sandboxes')||'POD ID   CREATED   STATE   NAME   NAMESPACE').replace(/^runtime: ok\n/,''),'sandboxes');
    if(argv[1]==='ps')return r(get('crictl')||get('coredns-log')?.split('\n').filter(l=>!l.startsWith('[')).join('\n')||'CONTAINER   IMAGE   CREATED   STATE   NAME   ATTEMPT   POD ID','crictl');
    if(argv[1]==='logs')return r(get('coredns-log')?.split('\n').filter(l=>l.startsWith('[')).join('\n')||'','coredns-log');
    if(argv[1]==='pull'){const text=get('crictl')||'';return r(line.includes('report-web')?text.split('\n').at(-1):text.split('\n').slice(0,2).join('\n'));}
  }
  if(argv[0]==='journalctl'&&w.host.runtimeDown&&argv.includes('containerd'))return r('containerd.service: Deactivated successfully.\nStopped containerd container runtime.');
  if(argv[0]==='journalctl'){const id=s.id==='cri-timeout'?'containerd-log':s.id==='oom-restart'?'dmesg':'journal',text=get(id);if(text)return r(argv.includes('-k')?text.split('\n').filter(l=>!l.startsWith('count=')).join('\n'):text,id);}
  if(argv[0]==='git'&&argv.includes('log')){const id=s.id==='api-storm'?'change-log':'config',text=get(id);if(text)return r(text.split('\n').filter(l=>/^[a-f0-9]{7} /.test(l)).join('\n'),id==='change-log'?id:null);}
  if(['crictl','systemctl','ip','git','df','du','journalctl'].includes(argv[0]))return reply(`演练里没做这条：${argv.join(' ')}。`,1,{unsupported:true});
  return reply(`sh: ${argv[0]}: command not found`,127,{unsupported:true,say:'这条在跳板机上用不了，换个查询办法。'});
}
function hostCommand(w,s,argv,line){
  const [cmd,...args]=argv,h=w.host;
  if(usage[cmd==='systemd-analyze'?'systemdAnalyze':cmd]&&((!args.length&&cmd!=='reboot')||args.includes('--help')||args.includes('-h')&&cmd!=='df'))return reply(usage[cmd==='systemd-analyze'?'systemdAnalyze':cmd]);
  const routed=routeCommand(w,s,argv);if(routed)return routed;
  if(cmd==='clear')return reply('');if(cmd==='pwd')return reply('/home/oncall');if(cmd==='echo')return reply(args.join(' '));
  if(cmd==='help')return reply(['kubectl '+verbs.join(', '),...Object.keys(s.tools).map(name=>`${name}: ${usage[name]?.split('\n')[0]||name+' --help'}`),'输入 COMMAND --help 查看参数。'].join('\n'));
  if(cmd==='sleep'){const n=+args[0];if(Number.isFinite(n)&&n>=0&&n<=3600){w.t+=n;if(s.id==='cri-timeout'&&!h.runtimeDown&&w.t>=(h.retryAt||s.start.t+95)){h.settled=true;h.removedInFlight=false;h.runtimeDown=false;h.worse=false;}if(s.id==='missing-rule'&&h.nodesTerminated&&w.t>=h.replacementAt){h.nodesTerminated=false;return reply('Replacement instances are online. Local-disk data from the terminated instances is unavailable.',0,{say:'新实例补上了，已删除实例的本地盘数据回不来。还要检查路由规则。'});}return reply('');}return reply('sleep: invalid time interval',1);}
  if(cmd==='cd')return reply('');
  if(cmd==='kubectl'||cmd==='k')return kubectl(w,s,['kubectl',...args]);
  if(cmd==='alias'&&args[0]==='k=kubectl')return reply('alias k=kubectl');
  const file=fileCommand(w,s,argv);if(file)return file;
  if(cmd==='curl'||cmd==='wget')return business(w,s,argv);
  if(cmd==='helm'&&args[0]==='upgrade'&&s.id==='pending-fit'){
    const values=line.matchAll(/resources\.(requests|limits)\.memory=([^\s]+)/g),c=container(w,s);for(const m of values){c.resources[m[1]]||={};c.resources[m[1]].memory=m[2];}return reply('Release "report-worker" has been upgraded.');
  }
  if(cmd==='ssh'){const target=(args[0]||'').split('@').at(-1);if(!find(w.objects,'Node',target))return reply('ssh: node '+target+' not found',1);if(args.length<2)return reply('Use ssh NODE COMMAND; interactive sessions are unavailable.',1);const previous=w.contextNode;w.contextNode=target;try{return executeLine(w,s,args.slice(1).join(' '));}finally{w.contextNode=previous;}}
  if(cmd==='printf')return reply(String(args[0]||'').replaceAll('\\n','\n'));
  if(cmd==='node'){if(args[0]==='show')return reply(w.contextNode||'node-c');if(args[0]==='use'&&find(w.objects,'Node',args[1])){w.contextNode=args[1];return reply(`Host context: ${args[1]}`);}return reply(usage.node,1);}
  if((cmd==='dnf'||cmd==='yum')&&s.id==='cpu-latency'&&args.some(a=>a.includes('kernel'))){const name=args.includes('--node')?args[args.indexOf('--node')+1]:w.contextNode||'node-c',node=find(w.objects,'Node',name);if(!node)return reply(`node ${name} not found`,1);node.metadata.annotations['kernel.pending']='4.18.0-147.2.1.el8_1.x86_64';return reply(`Installed on ${name}: kernel-4.18.0-147.2.1.el8_1.x86_64\nRunning kernel is unchanged until reboot.`,0,{say:`${name} 的包装好了，重启后才会用新内核。`});}
  if((cmd==='cnitool'||cmd==='cni-gc')&&s.id==='cni-fail'){
    const live=Object.values(w.objects).filter(o=>o.kind==='Pod'&&o.spec.nodeName==='node-b'&&!o.spec.hostNetwork&&o.status.podIP).length;
    if(args.includes('del')||args.includes('--release-orphans')){if(!w.evidenceState.twoPasses)return reply('还缺第二次比对。先执行 cni-gc --check 两次，只处理两次都 absent、no-api-ip 的记录。',1);const released=h.orphans??52;h.orphans=0;h.liveLeasesLost=false;h.removedLeases=[];h.runtimeDown=false;h.worse=false;return reply(`CNI DEL: ${released} orphan records released; ${live} live sandbox leases preserved.`);}
    if(args.includes('--check')){w.evidenceState.checks=(w.evidenceState.checks||0)+1;w.evidenceState.firstCniCheck??=w.t;w.evidenceState.twoPasses=w.evidenceState.checks>=2&&w.t-w.evidenceState.firstCniCheck>=300;return reply('network: atlas-net\n'+(h.orphans??52)+' absent no-api-ip; '+live+' present api-ip'+(w.evidenceState.checks>1&&!w.evidenceState.twoPasses?'\n两次比对还没隔够五分钟。':''),0,{facts:['leak-diff']});}
  }
  if(cmd==='systemctl'){
    const [action,unitRaw]=args,unit=(unitRaw||'').replace(/\.service$/,'');
    if(['containerd','kubelet'].includes(unit)&&['status','is-active'].includes(action)){const down=unit==='containerd'&&h.runtimeDown;return reply(action==='is-active'?(down?'inactive':'active'):`● ${unit}.service - ${unit}\n   Active: ${down?'inactive (dead)':'active (running)'}`,down?3:0);}
    if(unit==='containerd'&&['start','stop','restart'].includes(action)){
      if(action==='stop'){h.runtimeDown=true;h.runtimeStoppedAt=w.t;h.settled=false;h.worse=true;return reply('');}
      if(action==='start'){if(!h.runtimeDown)return reply('');h.runtimeStoppedAt??=w.t;h.runtimeDown=false;h.removedInFlight=false;h.retryAt=w.t+95;return reply('');}
      if(s.id==='cri-timeout'){h.runtimeDown=false;h.settled=false;h.removedInFlight=false;h.retryAt=w.t+95;h.worse=true;return reply('containerd restarted; in-flight CreateContainer interrupted; kubelet will retry.');}
      if(s.id==='cni-fail'){h.runtimeDown=false;h.worse=true;return reply('containerd restarted; 52 IPAM records still occupied.');}return reply('');
    }

    return reply('演练里没做这条：'+line,1,{unsupported:true});
  }

  if(cmd==='mkdir')return reply('');
  if(cmd==='crictl'&&h.runtimeDown)return reply('FATA connect: endpoint unix:///run/containerd/containerd.sock: connection refused',1);


  if(cmd==='crictl'&&['rm','rmp','stop'].includes(args[0])&&s.id==='cri-timeout'){h.removedInFlight=true;h.settled=false;h.retryAt=w.t+120;h.worse=true;return reply('container removed; kubelet will issue a new create request.');}
  if(cmd==='crictl'&&args[0]==='rmi'){h.imagesPruned=true;return reply('Deleted unused images. Active writable layers remain.');}
  if(cmd==='git'&&args.includes('revert')&&s.id==='api-storm'){h.configReverted=true;return reply('[main c52d9a0] Revert "telemetry: enable node-telemetry DaemonSet in all clusters"');}
  if(cmd==='clusterctl'&&args[0]==='scale'){const amount=+(args.find(a=>/^--(?:nodes|replicas)=/.test(a))?.split('=')[1]||0);if(!args[1]||amount<1||amount>10)return reply(usage.clusterctl,1);const pool=args[1],existing=Object.values(w.objects).filter(o=>o.kind==='Node'&&o.metadata.labels.pool===pool),base=Math.max(0,...existing.map(o=>+(o.metadata.name.match(/\d+$/)?.[0]||0)));for(let i=1;i<=amount;i++){const name='node-'+String(base+i).padStart(2,'0'),node=clone(find(s.afterObjects,'Node',name)||existing[0]);if(!node)return reply('No node template is available for that pool.',1);node.metadata.name=name;delete node.metadata.uid;delete node.metadata.creationTimestamp;node._age='0s';node._createdAt=w.t;node.status.addresses=[{type:'InternalIP',address:'192.0.2.'+(existing.length+i)}];put(w.objects,node);}h.addedCapacity=(h.addedCapacity||0)+amount;h.capacityAdded=h.addedCapacity>=2;return reply(`${amount} nodes added to ${pool} pool.`);} 
  if(cmd==='rm'&&s.id==='cni-fail'&&line.includes('/var/lib/cni')){const addresses=args.filter(a=>a.startsWith('/var/lib/cni/networks/atlas-net/')).map(a=>a.split('/').at(-1));if(!addresses.length||addresses.some(a=>!/^198\.51\.100\.\d+$/.test(a)))return reply('rm: this operation is not available on the jump host',126,{unsupported:true});if(addresses.some(a=>(h.removedLeases||[]).includes(a)))return reply('rm: No such file or directory',1);h.removedLeases=[...new Set([...(h.removedLeases||[]),...addresses])];const lost=addresses.some(a=>[80,90,97,101,103,104,105,106,110].includes(+a.split('.').at(-1)));h.liveLeasesLost=lost||h.liveLeasesLost;if(!lost)h.orphans=Math.max(0,(h.orphans??52)-addresses.length);h.worse=!!h.liveLeasesLost;return reply(lost?'IPAM records removed; live sandbox addresses may be reused.':'Orphan address record removed. Remaining leases still require ownership checks.');}
  if(cmd==='rm')return reply('rm: this operation is not available on the jump host',126,{unsupported:true,say:'这条在跳板机上用不了，换个查询办法。'});
  if(cmd==='apt-get'&&s.id==='missing-rule'&&args.includes('install')){h.systemdVersion='249.11-0ubuntu3.6';find(w.objects,'Node','node-b').metadata.annotations['package.systemd']=h.systemdVersion;return reply('Installed: systemd 249.11-0ubuntu3.6',0,{say:'包降回去了，已经被清掉的路由规则还需要 CNI Agent 重建。'});}
  if(cmd==='reboot'&&s.id==='cpu-latency'){const name=args.includes('--node')?args[args.indexOf('--node')+1]:w.contextNode||'node-c',node=find(w.objects,'Node',name);if(!node)return reply(`node ${name} not found`,1);const installed=node.metadata.annotations['kernel.pending'];if(installed){node.status.nodeInfo.kernelVersion=installed;delete node.metadata.annotations['kernel.pending'];node.metadata.annotations['kernel.rebootCount']=String(+(node.metadata.annotations['kernel.rebootCount']||0)+1);}return reply(`${name} reboot completed; running ${node.status.nodeInfo.kernelVersion}${!args.length?'\n'+usage.reboot:''}`,0,{say:installed?`${name} 已用新内核启动。这台节点上的请求先好转了。`:'这台节点没装新内核，重启还是原来的版本。'});}
  if(s.tools[cmd])return s.tools[cmd](w,argv,{line,observe:args=>forensic(w,s,args)});
  return forensic(w,s,argv);
}

function ipamReport(w,s){const root='/var/lib/cni/networks/atlas-net',names=fileCommand(w,s,['ls',root]).out.split('\n').filter(n=>/^198\.51\.100\.\d+$/.test(n)),live=new Set(Object.values(w.objects).filter(o=>o.kind==='Pod'&&o.spec.nodeName==='node-b').map(o=>o.status.podIP));return names.map(ip=>{const id=fileCommand(w,s,['cat',root+'/'+ip]).out.split('\n')[0],present=live.has(ip);return `${ip} ${id.slice(0,12)} eth0 ${present?'2026-12-09':'2026-12-02'} ${present?'present api-ip':'absent no-api-ip'}`;}).join('\n');}
function executeLine(w,s,line){
  line=line.replace(/^k(?=\s|$)/,'kubectl');
  const assignment=line.match(/^(\w+)=\$\(mktemp -d ([^)]*)\)(?: \|\| exit 1)?$/);if(assignment){w.shell||={};w.shell[assignment[1]]=assignment[2].replace(/X+$/,'sim');return reply('');}
  for(const [name,value]of Object.entries(w.shell||{}))line=line.replaceAll('$'+name,value);
  if(s.id==='cni-fail'&&/^for \w+ in 198\.51\.100\.\*; do[\s\S]*crictl inspectp[\s\S]*done/.test(line)){const destination=line.match(/done\s*>\s*["']?([^"'\s]+)/)?.[1];if(!destination)return reply(ipamReport(w,s),0,{facts:['leak-diff']});w.files[destination]=ipamReport(w,s);return reply('');}

  if(line.startsWith('#')){
    const candidates=s.legacy.map((f,index)=>({f,index,lines:f.command.split('\n').map(x=>x.trim()).filter(Boolean)})).filter(x=>x.f.correct&&x.lines.includes(line.trim()));
    for(const {f,index,lines}of candidates){
      if(s.id==='missing-rule'&&((line.includes('node-c')&&line.includes('node-e'))||(line.includes('kubelet')&&w.legacySteps?.[index]?.some(step=>step.includes('逐台执行')))))legacyFix(w,s,index);w.legacySteps||={};w.legacySteps[index]||=[];if(!w.legacySteps[index].includes(line.trim()))w.legacySteps[index].push(line.trim());
      if(s.id==='cpu-latency'&&line.includes('安装'))w.host.kernelFixed=true;
      if(s.id==='priority-chain'&&line.includes('扩容')&&!w.host.capacityAdded)hostCommand(w,s,['clusterctl','scale','metrics','--nodes=2'],'clusterctl scale metrics --nodes=2');
      if(lines.every(x=>x.startsWith('#'))&&lines.every(x=>w.legacySteps[index].includes(x)))legacyFix(w,s,index);
    }
  }
  const obs=lookupObservation(w,s,line);if(obs&&!(w.host.runtimeDown&&/^(crictl|journalctl)/.test(line))&&(observationUsable(w,s,obs,line)||obs.call.argv?.[0]!=='kubectl')&&!(s.id==='missing-rule'&&['ip-rule','route-get','ip-route','networkd-conf'].includes(obs.id)))return observationResult(w,s,obs);
  for(const probe of s.observations){const command=w.fixed?probe.afterCommand||probe.command:probe.command;if(line.startsWith(command+' | ')&&observationUsable(w,s,probe,command)){const result=observationResult(w,s,probe);const groups=tokens(line.slice(command.length+3));let group=[];for(const token of [...groups,'|']){if(token==='|'){result.out=filterPipe(result.out,group);group=[];}else group.push(token);}result.facts=result.facts.filter(id=>factVisible(w,s,id,result.out||(['cat','head','tail'].includes(groups[0])?result.err||'':'')));return result;}}
  const legacy=s.legacy.findIndex(f=>signature(f.command)===signature(line));
  if(legacy>=0&&(['cni-fail','cpu-latency','cri-timeout','missing-rule','priority-chain'].includes(s.id)&&s.legacy[legacy].correct||s.legacy[legacy].command.trim().split('\n').every(l=>!l.trim()||l.trim().startsWith('#')))){if(legacyFix(w,s,legacy))return reply('演练操作已完成。查看对象和业务读数。');}
  const here=line.match(/^(.*?)<<-?\s*['"]?(\w+)['"]?\s*\n([\s\S]*)\n\2\s*$/);if(here){const argv=tokens(here[1].trim());if(argv[0]==='kubectl'&&['apply','create'].includes(parse(argv).verb)){const p=parse(argv);p.ns=p.flags['-n']||w.namespace;return applyObjects(w,p,parseManifest(here[3]));}return reply('error: heredoc requires kubectl apply/create -f -',1);}
  if(/^for\s/.test(line.trim())){
    const direct=lookupObservation(w,s,line);if(direct)return observationResult(w,s,direct);
    const m=line.match(/for\s+(\w+)\s+in\s+([\s\S]*?);\s*do\s+([\s\S]*?);?\s*done/);if(!m)return reply('sh: syntax error in for loop',2);
    let values=m[2].trim().split(/\s+/);const seq=m[2].match(/\$\(seq\s+(?:(\d+)\s+)?(\d+)\)/);if(seq){const start=+(seq[1]||1),end=Math.min(+seq[2],100);values=Array.from({length:Math.max(0,end-start+1)},(_,i)=>String(i+start));}
    const results=values.slice(0,100).map(v=>executeLine(w,s,m[3].replaceAll('$'+m[1],v).trim().replace(/;$/,'' )));return reply(results.map(r=>r.out).join(/%\{http_code\} /.test(line)?' ':'\n'),results.at(-1)?.code||0,{facts:[...new Set(results.flatMap(r=>r.facts||[]))]});
  }
  line=line.replace(/\$\(((?:kubectl|crictl|ip)[^()]*)\)/g,(_,command)=>executeLine(w,s,command).out.trim());
  const all=tokens(line),parts=[];let part=[];for(const a of all){if([';','&&','||'].includes(a)){if(part.length)parts.push({argv:part,op:a});part=[];}else part.push(a);}if(part.length)parts.push({argv:part});
  let out=[],errors=[],code=0,facts=[],say='',unsupported=false;const potentialFacts=new Set();
  for(let i=0;i<parts.length;i++){
    if(i&&parts[i-1].op==='&&'&&code!==0)continue;if(i&&parts[i-1].op==='||'&&code===0)continue;
    const groups=[[]];for(const a of parts[i].argv){if(a==='|')groups.push([]);else groups.at(-1).push(a);}if(!groups[0].length)continue;
    const redirect=groups[0].indexOf('>');const destination=redirect>=0?groups[0][redirect+1]:null;if(redirect>=0)groups[0]=groups[0].slice(0,redirect);
    const changing=mayWrite(groups[0].join(' ')),before=changing?fingerprint(w,groups[0].join(' ')):null,p=groups[0][0]==='kubectl'?parse(groups[0]):null;
    let result=hostCommand(w,s,groups[0],line);
    if(result.code===0&&changing&&before!==fingerprint(w,groups[0].join(' '))){
      if(p){const message=afterMutation(w,s,p,before);if(message)say=message;w.modified.push(`${p.kind}/${p.ns}`);}
      if(!(s.id==='api-storm'&&groups[0][0]==='git'))s.reconcile(w);
      w.reconciledSeq=w.seq;
    }
    if(result.code!==0&&!result.err&&/^(error:|Error from|sh:|ls:|cat:|grep:|curl:|nc:|rm:|;;|演练里)/.test(result.out)){result.err=result.out;result.out='';}
    if(result.err)errors.push(result.err);
    for(const pipe of groups.slice(1)){if(!pipe.length)return reply('sh: syntax error: incomplete pipe',2);if(['kubectl','k'].includes(pipe[0])){const pp=parse(['kubectl',...pipe.slice(1)]);pp.ns=pp.flags['-n']||w.namespace;if(!['apply','create'].includes(pp.verb)||pp.flags['-f']!=='-')return reply('演练里没做这条：管道后的 kubectl 只支持 apply/create -f -。',1,{unsupported:true});const next=applyObjects(w,pp,parseManifest(result.out));if(next.code===0){const message=afterMutation(w,s,pp);if(message)say=message;s.reconcile(w);w.reconciledSeq=w.seq;}result=next;}else{result.out=filterPipe(result.out,pipe);result.code=0;}}
    const original=String(line).replace(/\/tmp\/atlas-orphans\.sim/g,'$W');const componentFacts=s.observations.filter(o=>o.command.split('\n').some(c=>c.trim()&&!c.trim().startsWith('#')&&signature(c.trim())===signature(original))).map(o=>o.id);
    for(const id of [...result.facts||[],...componentFacts])potentialFacts.add(id);
    result.facts=[...new Set([...(result.facts||[]),...componentFacts])].filter(id=>factVisible(w,s,id,result.out||result.err||'',p));
    if(destination){if(s.id==='missing-rule'&&destination.startsWith('/')){writeRoutingFile(w,destination,result.out,groups[0][0]==='ssh'?groups[0][1]?.split('@').at(-1):undefined);delete w.reconciledSeq;}else w.files[destination]=result.out;result.out='';result.facts=[];w.observed=[];}

    out.push(result.out);code=result.code;facts.push(...result.facts||[]);say=result.say||say;unsupported||=!!result.unsupported;
  }
  const combined=out.filter(x=>x!=='').join('\n');for(const id of potentialFacts)if(factVisible(w,s,id,[...errors,combined].filter(Boolean).join('\n')))facts.push(id);return reply(combined,code,{err:errors.join('\n'),facts:[...new Set(facts)],say,unsupported});
}

export function exec(world,scenario,line){
 const writing=typeof line==='string'&&(mayWrite(line)||!!world.heredoc||!!world.loop||line.trim().startsWith('#')&&scenario.legacy.some(f=>f.command.split('\n').some(l=>l.trim()===line.trim())));
 let restore=()=>{};
 try{if(writing)restore=checkpoint(world);const result=execInside(world,scenario,line);if(writing&&result.code!==0&&/^Error from server \(Invalid\)|^error: invalid JSON/.test(result.out)){restore();return {...result,changed:false,seconds:0,facts:[],seen:[]};}return result;}
 catch(error){restore();return {out:'Error from server (Invalid): '+(error instanceof InvalidObject?error.message:'resource: invalid object structure or controller state'),code:1,seconds:0,facts:[],seen:[],changed:false,say:'对象字段不完整，修改没有生效。检查必填字段和字段类型。',unsupported:false};}
}
function execInside(world,scenario,line){
  let buffered=false,assembled=false;
  if(typeof line==='string'&&world.loop){world.loop.push(line);if(/^\s*done(?:\s|$)/.test(line)){line=world.loop.join('\n');delete world.loop;assembled=true;}else{if(world.loop.join('\n').length>16000)delete world.loop;line='';buffered=true;}}
  else if(typeof line==='string'&&!line.includes('\n')&&/^for\s+.*;\s*do\s*$/.test(line)){world.loop=[line];line='';buffered=true;}

  if(typeof line==='string'&&line.length<=2000){if(world.heredoc){if(line.trim()===world.heredoc.marker){line=world.heredoc.first+'\n'+world.heredoc.lines.join('\n')+'\n'+world.heredoc.marker;delete world.heredoc;assembled=true;}else{world.heredoc.lines.push(line);if(world.heredoc.lines.join('\n').length>16000)delete world.heredoc;line='';buffered=true;}}
    else if(!line.includes('\n')){const m=line.match(/<<-?\s*['"]?(\w+)['"]?\s*$/);if(m){world.heredoc={first:line,marker:m[1],lines:[]};line='';buffered=true;}}}
  world.observed=[];world.observedKeys=new Set();const start=world.t,previousHealth=health(world,scenario),wasOk=previousHealth.ok,changing=typeof line==='string'&&(mayWrite(line)||scenario.id==='cri-timeout'||scenario.id==='rollout-stuck'&&world.host.webConfigAt!==undefined||line.trim().startsWith('#')&&scenario.legacy.some(f=>f.command.split('\n').some(l=>l.trim()===line.trim()))),before=changing?fingerprint(world,line):null,oldIdentities=changing?world.identityCache:null;world.seq++;if(scenario.id==='rollout-stuck'&&world.host.webConfigAt!==undefined&&world.t-world.host.webConfigAt>=75)scenario.reconcile(world);let result;
  try{if(buffered)result=reply('>');else if(typeof line!=='string')result=reply('error: command must be text',2);else if(line.length>(assembled?18000:2000))result=reply('error: command exceeds 2000 characters',2);else result=executeLine(world,scenario,line.trim());}
  catch(e){if(changing)throw e;result=reply(e instanceof TypeError?'Error from server (Invalid): invalid object structure':`error: ${e.message||'invalid command'}`,2);}
  if(scenario.id==='cri-timeout'&&world.t>=(world.host.retryAt||scenario.start.t+95)&&!world.host.runtimeDown){world.host.settled=true;world.host.removedInFlight=false;world.host.worse=false;}
  if(changing&&world.reconciledSeq!==world.seq&&!((world.dryRunSeq===world.seq||result.code!==0)&&before===fingerprint(world,line)))scenario.reconcile(world);if(changing){recordIdentities(world,oldIdentities);if(world.recoveredOnce&&!world.sampleUIDsAfter)world.sampleUIDsAfter=Object.fromEntries(Object.entries(world.objects).filter(([,o])=>o.kind==='Pod').map(([k,o])=>[k,o.metadata.uid]));}world.t+=1;const changed=changing&&before!==fingerprint(world,line);
  if(changed){world.lastChange=world.seq;for(const [key,version]of Object.entries(world.readSnapshots)){const o=world.objects[key];if(o&&readVersion(o)!==version){world.stale[key]=true;world.readings[key]='有变化，再查一次';}}for(const key of Object.keys(world.seen))if(key.startsWith('Observation/')){world.stale[key]=true;world.readings[key]='有变化，再查一次';}}

  const facts=[...new Set(result.facts||[])].filter(id=>scenario.observations.some(p=>p.id===id));for(const id of facts){if(!world.facts.includes(id))world.facts.push(id);const key='Observation/_/'+id;if(!world.observedKeys.has(key)){world.observedKeys.add(key);world.observed.push(key);}world.seen[key]=true;}
  if(result.unsupported&&typeof line==='string'&&!world.unsupported.includes(line))world.unsupported.push(line);
  const seen=result.code===0&&String(result.out).trim()?world.observed:[];const currentHealth=health(world,scenario);if(!wasOk&&currentHealth.ok)result.say=recoveryText(world,scenario)+(result.say?' '+result.say:'');world.history.push([world.t,currentHealth.value,currentHealth.ok]);world.marks.push([world.t,changed]);
  if(world.history.length>2000)world.history.shift();if(world.marks.length>2000)world.marks.shift();
  let related=true;try{const argv=tokens(String(line));if(['kubectl','k'].includes(argv[0])){const p=parse(argv);p.ns=p.flags['-n']||world.namespace;related=relatedMutation(world,scenario,p);}}catch{}
  return {out:[result.err,result.out].filter(Boolean).join('\n'),code:result.code,seconds:world.t-start,facts,seen,changed,say:changed&&!currentHealth.ok&&currentHealth.value===scenario.config.metric[3]&&(related||currentHealth.value!==previousHealth.value)?recoveryGap(world,scenario).say:result.say||(changed&&!currentHealth.ok&&related?consequence(world,scenario,String(line)):''),unsupported:!!result.unsupported};
}
export function tools(world,scenario){
 const featured={
  'service-selector':['kubectl','curl'],'api-storm':['kubectl','promtool','git'],'cni-fail':['cni-gc','crictl','cnitool'],'cpu-latency':['node','dnf','promtool'],'cri-timeout':['crictl','journalctl'],'disk-pressure':['crictl','df','du'],'dns-delay':['dig','conntrack','tcpdump'],'missing-rule':['ip','crictl','systemctl','node'],'mount-fail':['kubectl','curl'],'oom-restart':['kubectl','promtool','crictl'],'pending-fit':['kubectl','curl'],'policy-deny':['kubectl','curl'],'priority-chain':['kubectl','clusterctl'],'probe-loop':['kubectl','curl'],'pull-fail':['kubectl','crictl'],'pvc-pending':['kubectl','curl'],'rollout-stuck':['kubectl','curl']};
 return ['kubectl',...Object.keys(scenario.tools)].map(name=>({name,usage:usage[name==='systemd-analyze'?'systemdAnalyze':name]||name+' --help',featured:featured[scenario.id].includes(name)}));
}
export function complete(world,scenario,line){
  if(typeof line!=='string'||line.length>2000)return [];
  const text=line.trimStart(),m=text.match(/^(.*?)([^\s]*)$/),prefix=m?.[1]||'',part=m?.[2]||'';let options=[];
  try{const a=tokens(text),last=a.at(-1);if(!text||!text.includes(' '))options=['kubectl',...Object.keys(scenario.tools),'curl','help'];
    else if(a[0]==='kubectl'||a[0]==='k'){
      const p=parse(a);if(a.length<=2&&!text.endsWith(' ')||!p.verb)options=verbs;
      else if(p.verb==='config')options=['get-contexts','current-context'];
      else if(['-n','--namespace'].includes(last)||/(-n|--namespace)\s+[^ ]*$/.test(text))options=[...new Set([scenario.config.namespace,...Object.values(world.objects).filter(o=>world.seen[keyOf(o)]).map(o=>o.metadata.namespace)].filter(Boolean))];
      else if(['-o','--output'].includes(last)||/(-o|--output)\s+[^ ]*$/.test(text))options=['wide','yaml','json','jsonpath=','name'];
      else if(p.pos.length<=1&&!text.endsWith(' ')||p.pos.length===0)options=resourceNames;
      else options=[...Object.values(world.objects).filter(o=>world.seen[keyOf(o)]&&o.kind===p.kind&&(clusterKinds.has(o.kind)||o.metadata.namespace===(p.flags['-n']||world.namespace))).map(o=>o.metadata.name),'-n','-A','-o','-l','--show-labels','--field-selector','--watch'];
    }else options=['--help',...Object.keys(scenario.tools)];
  }catch{options=[];}
  return [...new Set(options)].filter(v=>v.startsWith(part)).slice(0,16).map(v=>({insert:prefix+v+' ',label:v}));
}
export function mapState(world,scenario){
  const layout=scenario.layout.map(o=>({...o}));for(const key of world.named||[]){if(!layout.some(o=>o.key===key)){const o=world.objects[key]||world.gone?.[key];if(o)layout.push({key,kind:o.kind,name:o.metadata?.name||o.name});}}
  if(layout.some(l=>l.kind==='Pod'&&!world.objects[l.key]&&world.gone?.[l.key]))for(const o of Object.values(world.objects).filter(o=>o.kind==='Pod'&&o.metadata.namespace===scenario.config.namespace&&o.metadata.labels.app===scenario.config.workload&&world.seen[keyOf(o)]).slice(0,3))if(!layout.some(l=>l.key===keyOf(o)))layout.push({key:keyOf(o),kind:o.kind,name:o.metadata.name});
  if(scenario.id==='disk-pressure'&&world.seen['Observation/_/stats'])layout.push({key:'Observation/_/stats',kind:'Observation',name:'pdf-render 可写层'});
  if(layout.some(o=>o.x===undefined)){const columns=layout.length<=6?2:3,rows=Math.ceil(layout.length/columns);layout.splice(12);layout.forEach((o,i)=>{o.x=columns===2?120+(i%2)*266:82+(i%3)*188;o.y=48+Math.floor(i/columns)*(238/Math.max(1,rows-1));});}
  let podSlot=0;const currentPods=Object.values(world.objects).filter(o=>o.kind==='Pod'&&o.metadata.namespace===scenario.config.namespace&&o.metadata.labels.app===scenario.config.workload);
  const nodes=layout.map(l=>{let o=world.objects[l.key];if(l.kind==='Pod'&&scenario.id!=='service-selector'){const i=podSlot++;if(!o&&!world.gone?.[l.key])o=currentPods[i]||o;}if(l.kind==='ReplicaSet'&&!world.objects[l.key]?.spec.replicas){o=Object.values(world.objects).find(o=>o.kind==='ReplicaSet'&&o.metadata.namespace===scenario.config.namespace&&o.metadata.labels.app===scenario.config.workload&&o.spec.replicas>0)||o;}const key=o?keyOf(o):l.key,shown=!!world.seen[key],name=o?.metadata.name||l.name,limit=layout.length>6?14:22;return {key,kind:l.kind,name:shown?(name.length>limit?name.slice(0,limit-6)+'…'+name.slice(-5):name):'',reading:shown?(!o&&world.gone?.[key]?'已删除':world.readings[key]||'已读取').slice(0,fullStatus(world.readings[key])?30:layout.length>6?12:16):'',state:shown?(o?!world.stale[key]&&o.kind==='Pod'&&o.status.containerStatuses?.[0]?.ready===false?'warning':'known':l.kind==='Observation'?'known':'gone'):'unknown',x:l.x,y:l.y,shown};}).filter((node,index,all)=>all.findIndex(other=>other.key===node.key)===index);
  const links=[];if(scenario.id==='service-selector'){const k=n=>`Pod/atlas-lab/${n}`,svc='Service/atlas-lab/atlas-web',slice=world.objects['EndpointSlice/atlas-lab/atlas-web-7xk2p'];links.push({from:k('client'),to:svc,shown:!!world.seen[k('client')]&&!!world.seen[svc],state:'known'});for(const n of ['web-a','web-b'])links.push({from:svc,to:k(n),shown:!!world.seen[svc]&&!!world.seen[k(n)]&&!!world.seen['EndpointSlice/atlas-lab/atlas-web-7xk2p'],state:slice?.endpoints?.some(e=>e.targetRef.name===n)?'connected':'empty'});}
  else for(const a of nodes)for(const b of nodes){const x=world.objects[a.key],y=world.objects[b.key];if(!x||!y||a.key===b.key)continue;const owner=y.metadata.ownerReferences?.some(r=>r.kind===x.kind&&r.name===x.metadata.name&&x.metadata.namespace===y.metadata.namespace),backend=x.kind==='Service'&&y.kind==='Pod'&&x.metadata.namespace===y.metadata.namespace&&matches(y,labelString(x.spec.selector)),onNode=x.kind==='Pod'&&y.kind==='Node'&&x.spec.nodeName===y.metadata.name,volume=x.kind==='Pod'&&y.kind==='PersistentVolumeClaim'&&x.spec.volumes?.some(v=>v.persistentVolumeClaim?.claimName===y.metadata.name);if(owner||backend||onNode||volume)links.push({from:a.key,to:b.key,shown:a.shown&&b.shown,state:'known'});}
  return {nodes,links,zones:[{key:scenario.config.namespace||'cluster',name:scenario.config.namespace||'cluster',x:16,y:24,width:528,height:312}]};
}
export function applyLegacy(world,scenario,event){
  const d=event?.data||event||{};if(event?.type==='probe'||event?.type==='selectProbe'){const p=scenario.observations.find(p=>p.id===(d.id||d.probeId));return p?exec(world,scenario,world.fixed?p.afterCommand||p.command:p.command):reply('error: unknown legacy probe',1);}
  if(event?.type==='fix'){const i=d.index??d.legacyIndex,entry=scenario.legacy[i];return entry?exec(world,scenario,entry.command):reply('error: unknown legacy fix',1);}
  return {out:'',code:0,seconds:0,facts:[],seen:[],changed:false,say:'',unsupported:false};
}
