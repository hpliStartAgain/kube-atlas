import {serviceTargets,entryAvailable} from './endpoints.js';
import {initRouting,syncRouting,restoreRouting,keepRules,routingState,cniReady} from './routing.js';
import {installBackground,refreshAllocations,sampleSupport} from './accounting.js';
import {dnsAllowed,redisAllowed} from './policy.js';
import {schedule,canSchedule,nodeMatches} from './scheduler.js';
import {syncWorkloads,initRevisions,imageAvailable} from './controllers.js';
import {clone,object,ensure,put,find,keyOf,merge,matches} from './objects.js';
import {parse,tokens,signature} from './shell.js';

export function ageSeconds(s=''){let seconds=0;for(const m of String(s).matchAll(/(\d+)([dhms])/g))seconds+=+m[1]*({d:86400,h:3600,m:60,s:1}[m[2]]);return seconds;}

function referenceEvents(store,data,phase){
 for(const probe of data.probes){if(!/\bget events?\b/.test(probe.command))continue;const rows=[];
 for(const line of probe[phase].split('\n')){const m=line.trim().match(/^(?:(\S+)\s+)?((?:\d+[dhms])+)\s+(Normal|Warning)\s+(\S+)\s+(pod|node)\/(\S+)\s+(.+)$/);if(!m)continue;const [,space,age,type,reason,kind,name,message]=m,ns=space||Object.values(store).find(o=>o.kind==='Pod'&&o.metadata.name===name)?.metadata.namespace||data.config.namespace,e=object('Event',name+'.'+reason.toLowerCase()+'.event',ns);Object.assign(e,{type,reason,message,count:1,_age:age,_reference:true,involvedObject:{kind:kind==='pod'?'Pod':'Node',name,namespace:ns}});rows.push(e);}
 for(const e of rows){for(const [key,old]of Object.entries(store))if(old.kind==='Event'&&old.involvedObject?.name===e.involvedObject.name&&old.reason===e.reason)delete store[key];put(store,e);}
 }
}
function referenceUsage(store,data,phase){
 for(const probe of data.probes){if(!/\btop\s/.test(probe.command))continue;let header;
  for(const line of probe[phase].split('\n')){const cells=line.trim().split(/\s{2,}|\t/);if(cells.includes('NAME')&&cells.includes('CPU(cores)')){header=cells;continue;}if(!header)continue;const name=cells[header.indexOf('NAME')],o=Object.values(store).find(o=>o.metadata.name===name&&['Node','Pod'].includes(o.kind));if(!o)continue;const cpu=cells[header.indexOf('CPU(cores)')],memory=cells[header.indexOf('MEMORY(bytes)')];if(cpu&&memory){o._usage={cpu,memory};if(o.kind==='Node')o._usageMeasured=true;}}
 }
}
function finishInventory(store,data,phase){
  for(const o of Object.values(store)){
    if(o.metadata.namespace)ensure(store,'Namespace',o.metadata.namespace);
    if(o.kind==='Pod'&&o.spec.nodeName){const n=ensure(store,'Node',o.spec.nodeName);n.metadata.labels['kubernetes.io/arch']||='amd64';n.status.conditions||=[{type:'Ready',status:'True'}];n.status.nodeInfo||={architecture:n.metadata.labels['kubernetes.io/arch'],kubeletVersion:'v1.31.4'};n.status.allocatable||={cpu:'4',memory:'15776596Ki',pods:'110'};}
  }
  for(const d of Object.values(store).filter(o=>o.kind==='Deployment')){
    const ns=d.metadata.namespace,app=d.metadata.name;if(data.id==='priority-chain'){if(app==='ingest-gw'){d.spec.template.spec.priorityClassName='critical';d.spec.template.spec.priority=100000000;}const c=d.spec.template.spec.containers[0],memory=app==='ingester'?(ns==='metrics'?'19Gi':'16Gi'):'1Gi';c.resources={requests:{cpu:'250m',memory},limits:{cpu:'2',memory}};}if(data.id==='rollout-stuck'&&app==='web'){d.spec.template.spec.volumes=[{name:'web-config',configMap:{name:'web-config'}}];d.spec.template.spec.containers[0].volumeMounts=[{name:'web-config',mountPath:'/etc/web'}];}let pods=Object.values(store).filter(o=>o.kind==='Pod'&&o.metadata.namespace===ns&&o.metadata.labels.app===app);
    if(!pods.length&&d.spec.replicas>0){for(let i=0;i<d.spec.replicas;i++){const p=object('Pod',`${app}-6f5d8c9b7-s${String(i+1).padStart(4,'0')}`,ns);p.metadata.labels={...d.spec.template?.metadata?.labels,app};p.metadata.ownerReferences=[{kind:'ReplicaSet',name:app+'-6f5d8c9b7'}];p.spec=clone(d.spec.template?.spec||{});p.spec.nodeName=['node-a','node-b','node-c'][i%3];p.status={phase:'Running',display:'Running',podIP:`198.51.100.${140+i}`,conditions:[{type:'Ready',status:'True'}],containerStatuses:[{name:app,ready:true,restartCount:0,state:{running:{}}}]};put(store,p);pods.push(p);ensure(store,'Node',p.spec.nodeName).status.conditions||=[{type:'Ready',status:'True'}];}}
    if(d.spec.strategy?.type==='Recreate')delete d.spec.strategy.rollingUpdate;
    const maxAge=pods.reduce((m,p)=>Math.max(m,ageSeconds(p._age)),0);d._age=ageSeconds(d._age)<maxAge?(pods.find(p=>ageSeconds(p._age)===maxAge)?._age||'9d'):(d._age||'214d');
    for(const p of pods){if(data.id==='rollout-stuck'&&app==='web')p._env=clone(find(store,'ConfigMap','web-config','shop')?.data||{});p.spec=merge(clone(d.spec.template?.spec||{}),p.spec,true);p.spec.containers=merge(clone(d.spec.template?.spec?.containers||p.spec.containers),p.spec.containers,true);const c=p.spec.containers[0];if(data.id==='priority-chain'&&p.spec.priority===undefined){p.spec.priorityClassName||=d.spec.template.spec.priorityClassName||'medium';p.spec.priority=p.spec.priorityClassName==='critical'?100000000:1000;}c.resources=clone(d.spec.template?.spec?.containers?.[0]?.resources||c.resources||{});c.image=data.id==='rollout-stuck'&&p.metadata.name.includes('6d5f8c7b9')?'registry.example/atlas/web:1.7.4':data.id==='mount-fail'&&p.metadata.name.includes('5c8d7f6b9')?'registry.example/atlas/wiki:2.11.3':d.spec.template?.spec?.containers?.[0]?.image||c.image;for(const k of ['startupProbe','livenessProbe','readinessProbe'])if(d.spec.template?.spec?.containers?.[0]?.[k])c[k]=clone(d.spec.template.spec.containers[0][k]);const r=p.metadata.ownerReferences?.[0];if(r){const rs=ensure(store,'ReplicaSet',r.name,ns);rs.metadata.labels={...p.metadata.labels};rs.metadata.ownerReferences=[{kind:'Deployment',name:app}];rs.spec.template=clone(d.spec.template);rs.spec.template.spec.containers[0].image=c.image;rs.spec.selector||={matchLabels:{app}};if(ageSeconds(rs._age)<ageSeconds(p._age))rs._age=p._age;}}
    if(!Object.values(store).some(o=>o.kind==='Service'&&o.metadata.namespace===ns&&o.metadata.name===app)){const v=object('Service',app,ns);v.spec={type:'ClusterIP',clusterIP:`203.0.113.${80+Object.values(store).filter(o=>o.kind==='Service').length}`,selector:{app},ports:[{name:'http',port:80,targetPort:8080,protocol:'TCP'}]};put(store,v);}
  }
  const logId={'oom-restart':'describe','probe-loop':'logs-prev','rollout-stuck':'logs','policy-deny':'app-logs','cpu-latency':'gc'}[data.id];
  for(const p of Object.values(store).filter(o=>o.kind==='Pod')){const o=data.probes.find(o=>o.id===logId);p._logs=p.metadata.labels.app===data.config.workload&&o&&logId!=='describe'?o[phase]:`level=info msg="${p.status.containerStatuses?.[0]?.ready?'ready':'waiting'}" service=${p.metadata.labels.app||p.metadata.name}`;if(p.metadata.labels.app==='coredns')p._logs='[INFO] plugin/ready: All plugins are ready';}
  const job=find(store,'Job','orders-migrate-412','shop');if(job)job._logs='applied 0412_split_order_items (12.4s)\nschema version 412';
  for(const pvc of Object.values(store).filter(o=>o.kind==='PersistentVolumeClaim')){const pv=find(store,'PersistentVolume',pvc.spec.volumeName);if(pv){pv.status.phase='Bound';pv.spec.claimRef={namespace:pvc.metadata.namespace,name:pvc.metadata.name};pv.spec.capacity=clone(pvc.spec.resources.requests);pv.spec.storageClassName=pvc.spec.storageClassName;pv.spec.accessModes=clone(pvc.spec.accessModes);}}
  for(const o of Object.values(store)){
    o.apiVersion=object(o.kind,o.metadata.name,o.metadata.namespace).apiVersion;
    if(o.kind==='Node'){
      const index=Object.values(store).filter(x=>x.kind==='Node').indexOf(o);o._age||='96d';
      if(o.metadata.creationTimestamp&&data.config.clock?.date){const midnight=Date.parse(data.config.clock.date+'T00:00:00Z'),elapsed=Math.max(0,(midnight+data.config.clock.t*1000-Date.parse(o.metadata.creationTimestamp))/1000);o._age=elapsed>=86400?Math.floor(elapsed/86400)+'d':elapsed>=60?Math.floor(elapsed/60)+'m':Math.floor(elapsed)+'s';}
      o.status.nodeInfo={operatingSystem:'linux',osImage:data.id==='cpu-latency'?'Red Hat Enterprise Linux 8.0':'Debian GNU/Linux 12 (bookworm)',kernelVersion:data.id==='cpu-latency'?(phase==='after'?'4.18.0-147.2.1.el8_1.x86_64':'4.18.0-80.el8.x86_64'):'6.1.0-26-amd64',containerRuntimeVersion:'containerd://1.7.24',...o.status.nodeInfo};
      o.status.addresses=[{type:'InternalIP',address:`192.0.${2+Math.floor(index/250)}.${index%250+1}`}];if(data.id==='missing-rule')o.status.addresses[0].address='192.0.2.'+({'node-a':20,'node-b':21,'node-c':22,'node-d':24,'node-e':23,'node-f':25}[o.metadata.name]);if(data.id==='cri-timeout'&&o.metadata.name==='node-d')o.status.addresses[0].address='192.0.2.24';if(data.id==='cni-fail'&&o.metadata.name==='node-b')o.status.addresses[0].address='192.0.2.22';o.status.allocatable||={cpu:'4',memory:'15776596Ki',pods:'110'};if(data.id==='cpu-latency'||o.metadata.name.startsWith('gpu-'))o.status.allocatable.cpu='64';if(data.id==='oom-restart'||data.id==='cni-fail')o.status.allocatable.cpu='8';if(data.id==='priority-chain')o.status.allocatable.memory='62Gi';o._usage||={cpu:`${310+index%7*87}m`,memory:`${5200+index%9*193}Mi`};
    }
    if(o.kind==='Pod'&&o._usage?.cpu==='100m'&&o._usage?.memory==='128Mi'){const number=[...o.metadata.name].reduce((n,c)=>n+c.charCodeAt(0),0);o._usage={cpu:`${60+number%370}m`,memory:`${96+number%290}Mi`};}
    if(o.kind==='Service'){const d=find(store,'Deployment',o.metadata.name,o.metadata.namespace);o._age||=d?d._age:'96d';}
    if(o.kind==='Namespace'||o.kind==='StorageClass')o._age||='214d';
    if(o.kind==='NetworkPolicy')o._age||=data.id==='policy-deny'?(o.metadata.name==='allow-dns-egress'?'2m':phase==='after'?'53m':'47m'):o.metadata.name==='default-deny-egress'?'31d':'2d';
    if(o.kind==='ConfigMap')o._age||=find(store,'Deployment',o.metadata.name.replace(/-config$/,''),o.metadata.namespace)?._age||'96d';
    if(o.kind==='PersistentVolume')o._age||=Object.values(store).find(p=>p.kind==='PersistentVolumeClaim'&&p.spec.volumeName===o.metadata.name)?._age||'96d';
    if(o.kind==='VolumeAttachment')o._age||=find(store,'Deployment',data.config.workload,data.config.namespace)?._age||'31d';
  }
  for(const pod of Object.values(store).filter(o=>o.kind==='Pod'&&['kube-proxy','node-exporter','cni-agent'].includes(o.metadata.labels.app))){pod.spec.hostNetwork=true;pod.status.podIP=find(store,'Node',pod.spec.nodeName)?.status.addresses?.find(a=>a.type==='InternalIP')?.address||pod.status.podIP;}
  const dnsDeployment=find(store,'Deployment','coredns','kube-system');if(dnsDeployment){dnsDeployment.spec.template.metadata.labels['k8s-app']='kube-dns';}
  const dns=find(store,'Service','coredns','kube-system');if(dns){delete store[keyOf(dns)];dns.metadata.name='kube-dns';dns.spec.clusterIP='203.0.113.10';dns.spec.selector={'k8s-app':'kube-dns'};dns.spec.ports=[{name:'dns',port:53,targetPort:53,protocol:'UDP'},{name:'dns-tcp',port:53,targetPort:53,protocol:'TCP'}];put(store,dns);}
  for(const name of ['toolbox','report-worker','imgworker']){const svc=find(store,'Service',name,name==='toolbox'?'tools':data.config.namespace);if(svc)delete store[keyOf(svc)];}
  if(data.id==='pending-fit'){const names=['gpu-1','gpu-2','gpu-3','node-a','node-b','node-c'],cpu=phase==='before'?[410,388,402,1210,1105,1320]:[415,391,400,1580,1490,1702],memory=phase==='before'?[9801,9655,9720,6230,5990,6512]:[9806,9660,9718,6668,6421,6977];for(let i=0;i<names.length;i++){const n=find(store,'Node',names[i]);if(n){n._usage={cpu:cpu[i]+'m',memory:memory[i]+'Mi'};n._usageMeasured=true;}}}
  if(data.id==='pending-fit'){const n=find(store,'Node','node-a');n._allocated=phase==='before'?'11520Mi (74%)  17408Mi (112%)':'12160Mi (77%)  18432Mi (116%)';}
  if(data.id==='priority-chain'){const names=['node-04','node-05','node-06','node-07','node-08','node-09'],sizes=phase==='before'?[58,59,57,59,38,38]:[51,50,51,50,38,38],percent=phase==='before'?[93,95,92,95,61,61]:[82,80,82,80,61,61];for(let i=0;i<names.length;i++){const n=find(store,'Node',names[i]);if(n)n._allocated=`${sizes[i]}Gi (${percent[i]}%)  ${sizes[i]}Gi (${percent[i]}%)`;}}
  referenceEvents(store,data,phase);referenceUsage(store,data,phase);installBackground(store,data,phase);updateNodeUsage(store);
  for(const p of Object.values(store).filter(o=>o.kind==='Pod'))for(const owner of p.metadata.ownerReferences||[]){const parent=find(store,owner.kind,owner.name,p.metadata.namespace);if(parent&&ageSeconds(parent._age)<ageSeconds(p._age))parent._age=p._age;}
}

function updateNodeUsage(store){const totals={},values=Object.values(store);for(const p of values){if(p.kind!=='Pod'||p.status.phase!=='Running')continue;const n=p.spec.nodeName;if(n){totals[n]||={cpu:0,memory:0};totals[n].cpu+=quantity(p._usage?.cpu||'0m');totals[n].memory+=quantity(p._usage?.memory||'0Mi');}}for(const n of values){if(n.kind!=='Node'||n._usageMeasured)continue;const sum=totals[n.metadata.name]||{cpu:0,memory:0},extra=[...n.metadata.name].reduce((a,c)=>a+c.charCodeAt(0),0)%211,cpu=Math.ceil(sum.cpu*1000+310+extra)+'m',memory=Math.ceil(sum.memory/1024**2+4096+extra)+'Mi';if(n._usage?.cpu!==cpu||n._usage?.memory!==memory)n._usage={cpu,memory};}}

export function makeScenario(data) {
  const before=Object.fromEntries(data.inventory.map(o=>[keyOf(o),clone(o)])), after=Object.fromEntries(data.recovered.map(o=>[keyOf(o),clone(o)])), cfg=data.config;
  function populate(store,phase){
    const ns=cfg.namespace, name=cfg.workload;
    if(name){const d=ensure(store,'Deployment',name,ns);d.spec=merge({replicas:cfg.replicas||3,selector:{matchLabels:{app:name}},strategy:{type:'RollingUpdate',rollingUpdate:{maxSurge:'25%',maxUnavailable:'25%'}},template:{metadata:{labels:{app:name}},spec:{containers:[{name:cfg.container||name,image:`registry.example/atlas/${name}:${cfg.version||'1.0.0'}`,resources:{requests:{cpu:'250m',memory:'512Mi'},limits:{cpu:'2',memory:'512Mi'}},env:[]}]}}},d.spec,true);Object.assign(d.metadata.labels,{app:name});
      for(const p of Object.values(store).filter(o=>o.kind==='Pod'&&o.metadata.namespace===ns&&o.metadata.name.startsWith(name+'-'))){p.metadata.labels.app=name;p.spec=merge(d.spec.template.spec,p.spec,true);p.status.conditions=[{type:'Ready',status:p.status.containerStatuses?.[0]?.ready?'True':'False'}];}
    }
    for(const patch of [...cfg.before||[],...phase==='after'?cfg.after||[]:[]]){if(phase==='after'&&patch.kind==='Pod'&&!find(store,'Pod',patch.metadata.name,patch.metadata.namespace||ns))continue;const o=ensure(store,patch.kind,patch.metadata.name,patch.metadata.namespace||ns);const next=merge(o,patch,true);const resources=patch.spec?.template?.spec?.containers?.[0]?.resources;if(resources)next.spec.template.spec.containers[0].resources=clone(resources);put(store,next);}
    if(data.id==='service-selector'){
      const svc=ensure(store,'Service','atlas-web','atlas-lab');svc._age=phase==='before'?'16m':'19m';svc.spec={type:'ClusterIP',clusterIP:'203.0.113.40',selector:{app:phase==='before'?'api':'web'},ports:[{name:'http',port:80,targetPort:8080,protocol:'TCP'}]};
      const e=ensure(store,'EndpointSlice','atlas-web-7xk2p','atlas-lab');e.metadata.labels['kubernetes.io/service-name']='atlas-web';e.addressType='IPv4';e._age=phase==='before'?'16m':'19m';e.ports=[];e.endpoints=[];
    }
    if(data.id==='api-storm'&&phase==='after')delete store['DaemonSet/observability/node-telemetry'];
    finishInventory(store,data,phase);
  }
  populate(before,'before');populate(after,'after');
  const descriptors=data.probes.map(p=>{let call;try{const a=tokens(p.command),i=a.findIndex(x=>[';','|','&&','||'].includes(x));call=parse(i<0?a:a.slice(0,i));}catch{call={};}return {...p,call,signature:signature(p.command),afterSignature:signature(p.afterCommand||p.command)};});
  const scenario={...data,objects:before,afterObjects:after,start:{...cfg.clock,namespace:'default',host:clone(cfg.host||{}),rollouts:0},tools:{},layout:[],facts:{},fixes:{},reactions:[],observations:descriptors};
  const available=Object.values(before), ns=cfg.namespace, app=cfg.workload;
  const own=available.filter(o=>o.metadata.namespace===ns&&o.metadata.labels?.app===app);
  const central=own.find(o=>o.kind==='Deployment'), rs=own.find(o=>o.kind==='ReplicaSet');
  const pods=own.filter(o=>o.kind==='Pod').slice(0,3);
  const config=available.find(o=>['ConfigMap','PersistentVolumeClaim','NetworkPolicy'].includes(o.kind)&&o.metadata.namespace===ns);
  const service=available.find(o=>o.kind==='Service'&&o.metadata.namespace===ns&&o.metadata.name===app);
  const host=available.find(o=>o.kind==='Node');
  const ordered=app?[central,rs,...pods,config||service||host].filter(Boolean):available.filter(o=>o.kind==='Node').slice(0,6);
  const choices=[...new Map((ordered.length?ordered:available.filter(o=>['Node','DaemonSet'].includes(o.kind)).slice(0,6)).map(o=>[keyOf(o),o])).values()].slice(0,6);
  const coords=[[120,66],[386,66],[120,174],[386,174],[120,286],[386,286]];
  scenario.layout=choices.map((o,i)=>({key:keyOf(o),kind:o.kind,name:o.metadata.name,x:coords[i][0],y:coords[i][1]}));
  if(data.id==='service-selector')scenario.layout=[['Pod','client',72,172],['Service','atlas-web',250,172],['EndpointSlice','atlas-web-7xk2p',250,282],['Pod','web-a',440,96],['Pod','web-b',440,244]].map(([kind,name,x,y])=>({key:`${kind}/atlas-lab/${name}`,kind,name,x,y}));
  scenario.metric={label:cfg.metric[0],unit:cfg.metric[1],history:cfg.history,derived:cfg.derived,read:w=>reading(w,scenario)};
  scenario.reconcile=w=>reconcile(w,scenario);
  for(const p of descriptors)scenario.facts[p.id]=call=>call.facts?.includes(p.id)||signature(call.line||'')===p.signature||signature(call.line||'')===p.afterSignature;
  for(let i=0;i<data.legacy.length;i++)scenario.fixes[i]=w=>legacyFix(w,scenario,i);
  const known=['curl','promtool','crictl','journalctl','ip','uname','df','du','conntrack','tcpdump','dig','git'];
  const text=data.probes.map(p=>p.command).join('\n'),commands=new Set(['curl','crictl',...known.filter(name=>new RegExp('(?:^|[;\\s])'+name+'(?:[\\s]|$)').test(text)),...data.id==='oom-restart'?['promtool']:[],...data.id==='cpu-latency'?['node','dnf','yum','reboot']:[],...data.id==='cni-fail'?['cni-gc','cnitool']:[],...data.id==='priority-chain'?['clusterctl']:[],...data.id==='missing-rule'?['node','ssh','ping','networkctl','systemctl','systemd-analyze','ip','journalctl']:[]]);
  for(const name of commands)scenario.tools[name]=(w,argv,ctx)=>ctx.observe(argv);
  return scenario;
}
export const workload=(w,s)=>find(w.objects,'Deployment',s.config.workload,s.config.namespace);
export const container=(w,s)=>workload(w,s)?.spec.template.spec.containers?.[0]||{};
const hasFeature=(w,s)=>Object.hasOwn(find(w.objects,'ConfigMap','web-config','shop')?.data||{},'features.yaml');
export {dnsAllowed};
export function condition(w,s) {
  const d=workload(w,s),c=container(w,s),h=w.host,ns=s.config.namespace;if(s.config.workload&&(!d||d.spec.replicas===0||!imageAvailable(s,c.image)))return false;
  switch(s.id){
    case 'service-selector':return serviceTargets(w,find(w.objects,'Service','atlas-web','atlas-lab')).length>0;
    case 'api-storm':{const ds=find(w.objects,'DaemonSet','node-telemetry','observability');if(h.apiDown)return false;if(!ds)return true;const spec=ds.spec.template?.spec||{};if(!spec.nodeName&&!spec.nodeSelector&&!spec.affinity?.nodeAffinity?.requiredDuringSchedulingIgnoredDuringExecution)return false;return !Object.values(w.objects).some(n=>n.kind==='Node'&&nodeMatches(spec,n));}
    case 'cni-fail':return h.orphans===0&&!h.liveLeasesLost;
    case 'cpu-latency':return h.kernelFixed||!c.resources?.limits?.cpu;
    case 'cri-timeout':return h.settled&&!h.runtimeDown&&!h.removedInFlight;
    case 'disk-pressure':return c.image?.endsWith(':3.4.1')&&!!d.spec.template.spec.volumes?.find(v=>v.name==='tmp'&&v.emptyDir)&&!!c.volumeMounts?.find(v=>v.mountPath==='/tmp');
    case 'dns-delay':return !!find(w.objects,'DaemonSet','node-local-dns','kube-system')||d.spec.template.spec.dnsConfig?.options?.some(o=>o.name==='single-request-reopen');
    case 'missing-rule':return h.foreignKept&&h.rulesRestored&&!h.nodesTerminated;
    case 'mount-fail':return (d.spec.strategy?.type==='Recreate'||!find(w.objects,'Pod','wiki-5c8d7f6b9-k4m2x',ns))&&d.spec.replicas>0&&!h.forcedDetach;
    case 'oom-restart':{const concurrency=+(h.loadedConcurrency||8),mem=quantity(c.resources?.limits?.memory||'512Mi');return ((concurrency<=4&&d.spec.replicas>=6&&h.configReloaded)||mem>=1024**3)&&d.spec.replicas>0;}
    case 'pending-fit':return canSchedule(w,d)&&(quantity(c.resources?.requests?.memory||'6Gi')<=4*1024**3||!!d.spec.template.spec.tolerations?.find(t=>t.key==='dedicated'&&t.value==='gpu')||h.capacityAdded)&&d.spec.replicas>0;
    case 'policy-deny':return redisAllowed(w)&&((dnsAllowed(w)&&dnsAllowed(w,'shop','TCP'))||c.env?.some(e=>e.name==='REDIS_ADDR'&&e.value==='198.51.100.84:6379'));
    case 'priority-chain':return find(w.objects,'Deployment','ingester','tenant-b')?.spec.replicas===0&&h.capacityAdded||d?.spec.template.spec.priorityClassName==='high'&&canSchedule(w,d);
    case 'probe-loop':return !h.schemaMismatch&&d.spec.replicas>0&&(!c.livenessProbe||(c.startupProbe?.failureThreshold||0)*(c.startupProbe?.periodSeconds||10)>=44||(c.livenessProbe.initialDelaySeconds||0)+(c.livenessProbe.failureThreshold||3)*(c.livenessProbe.periodSeconds||10)>=50);
    case 'pull-fail':return d.spec.template.spec.nodeSelector?.['kubernetes.io/arch']==='amd64'||h.multiArch||h.armPoolRemoved;
    case 'pvc-pending':return !!find(w.objects,'PersistentVolumeClaim','report-cache-data','cache')&&d.spec.replicas>0&&(find(w.objects,'PersistentVolumeClaim','report-cache-data','cache').spec.storageClassName==='fast-ssd-wffc'||!d.spec.template.spec.nodeSelector?.pool||h.zoneCapacity)&&!h.fakeAffinity;
    case 'rollout-stuck':return hasFeature(w,s)&&h.webConfigLoaded&&c.image?.endsWith(':1.8.0')&&d.spec.replicas>0;
    default:return false;
  }
}
export function quantity(v){const m=String(v).match(/^([\d.]+)([KMGT]i?|m)?$/i);if(!m)return 0;const factors={Ki:1024,Mi:1024**2,Gi:1024**3,Ti:1024**4,K:1e3,M:1e6,G:1e9,m:0.001};return +m[1]*(factors[m[2]]||1);}
function convergeEndpoints(w,s){
  const derived=Object.values(w.objects);
  for(const v of derived.filter(o=>o.kind==='Service')){
    const ns=v.metadata.namespace;if(!Object.keys(v.spec.selector||{}).length)continue;let e=derived.find(o=>o.kind==='EndpointSlice'&&o.metadata.namespace===ns&&o.metadata.labels?.['kubernetes.io/service-name']===v.metadata.name);if(!e){e=object('EndpointSlice',v.metadata.name+'-sim01',ns);e.metadata.labels={'kubernetes.io/service-name':v.metadata.name};e.addressType='IPv4';put(w.objects,e);}
    const selector=Object.entries(v.spec.selector||{}).map(x=>x.join('=')).join(',');const pods=selector?derived.filter(o=>o.kind==='Pod'&&o.metadata.namespace===ns&&matches(o,selector)&&o.status.podIP):[];e.ports=pods.length?v.spec.ports?.map(p=>({name:p.name,port:p.targetPort,protocol:p.protocol||'TCP'})):[];e.endpoints=pods.map(p=>({addresses:[p.status.podIP],conditions:{ready:!!p.status.containerStatuses?.[0]?.ready},targetRef:{kind:'Pod',name:p.metadata.name,namespace:ns}}));
    const ep=ensure(w.objects,'Endpoints',v.metadata.name,ns);ep.subsets=pods.length?[{addresses:pods.filter(p=>p.status.containerStatuses?.[0]?.ready).map(p=>({ip:p.status.podIP,targetRef:{kind:'Pod',name:p.metadata.name}})),notReadyAddresses:pods.filter(p=>!p.status.containerStatuses?.[0]?.ready).map(p=>({ip:p.status.podIP})),ports:e.ports}]:[];
  }
}
export function recoveryGap(w,s){
 if(!entryAvailable(w,s))return {detail:'入口没有可用端点',say:'入口还没有可用端点，业务请求仍不能成功。'};
 const d=workload(w,s),ready=d?.status.readyReplicas||0,desired=d?.spec.replicas??s.config.replicas;
 if(s.id==='missing-rule'){const pending=Object.entries(w.host.routing||{}).filter(([name,state])=>['node-b','node-c','node-e'].includes(name)&&!keepRules(state)).map(([name])=>name);return pending.length?{detail:pending.join('/')+' 未保留 networkd 外来规则',say:'节点通信回来了，'+pending.join('、')+' 还没写保留外来规则的配置，下次 networkd 重启还会被清掉。'}:{detail:'CNI 规则尚未补齐',say:'节点通信回来了，CNI 的转发规则还没补齐，再看 ip rule。'};}
 if(s.id==='service-selector')return {detail:'后端冗余未齐',say:'首页能进了，后端还差一个。两个副本都在才有冗余。'};
 if(s.id==='priority-chain'){
  if(ready<desired){const pending=Object.values(w.objects).filter(o=>o.kind==='Pod'&&o.metadata.namespace==='metrics'&&o.metadata.labels.app==='ingester'&&!o.spec.nodeName).length;return {detail:ready+'/'+desired+' 就绪',say:(w.host.priorityRolloutAt!==undefined?'整组副本重建过，期间写入中断，tenant-b 也被抢占了。':'')+(pending===1?'写入回来了，还有一个副本排不上，节点余量不够。':'写入回来了，还有 '+(desired-ready)+' 个副本未就绪。再看节点余量和 Pending 事件。')};}
  if(find(w.objects,'Deployment','ingester','tenant-b')?.spec.replicas)return {detail:'tenant-b 仍占用资源',say:'写入回来了，tenant-b 还在占用资源，抢占风险仍在。'};
  return {detail:'节点池余量未补齐',say:'写入回来了，节点池还没补足余量。再看 ingester 的请求量和节点分配。'};
 }
 if(s.id==='policy-deny'&&dnsAllowed(w)&&redisAllowed(w)&&!dnsAllowed(w,'shop','TCP'))return {detail:'DNS TCP 53 未放行',say:'普通 DNS 查询和加购通了，TCP 53 还没放行，大应答回退仍会失败。'};
 if(d&&ready<desired){const pending=Object.values(w.objects).filter(o=>o.kind==='Pod'&&o.metadata.namespace===d.metadata.namespace&&o.metadata.labels.app===d.metadata.name&&!o.spec.nodeName).length;return {detail:ready+'/'+desired+' 就绪',say:'这次业务读数回来了，还有 '+(desired-ready)+' 个副本未就绪。'+(pending?'有副本还在排队，看看节点余量。':'再看副本状态和事件。')};}
 if(s.id==='api-storm'&&w.host.apiDown)return {detail:'API Server 仍不可用',say:'LIST 请求降下来了，API Server 还不可用。先恢复控制面入口。'};
 const details={
  'cni-fail':['地址租约仍需核对','队列下来了，地址租约还没核对完。再比对运行时与 API 的占用。'],
  'cpu-latency':['内核修复未全部生效','这次延迟下来了，还有节点的内核修复没生效。'],
  'cri-timeout':['运行时重试尚未完成','这次导出返回了，运行时的创建重试还没完成。'],
  'disk-pressure':['临时存储压力未解除','这次磁盘读数下来了，临时文件清理和存储预算还要配齐。'],
  'dns-delay':['解析路径未全部恢复','这次解析快了，其他查询路径仍要复查。'],
  'missing-rule':['部分节点仍未就绪','可用节点数回来了，还有节点状态需要复查。'],
  'mount-fail':['卷切换尚未完成','这次上传返回了，卷的交接还没完成。'],
  'oom-restart':['并发配置尚未加载','队列下来了，worker 的并发配置还没加载齐。'],
  'pending-fit':['副本容量仍未齐','队列下来了，副本需要的节点余量还没配齐。'],
  'policy-deny':['出口路径尚未齐','这次加购通了，DNS 或 Redis 的出口路径还没配齐。'],
  'probe-loop':['启动保护尚未齐','这次请求通了，启动保护还没配齐，再看重启次数。'],
  'pull-fail':['镜像平台约束尚未齐','这次导出完成了，镜像平台和节点选择还没对齐。'],
  'pvc-pending':['卷与节点拓扑仍需对齐','这次汇总页返回了，卷与 Pod 的区域约束还要对齐。'],
  'rollout-stuck':['新版本发布尚未完成','这次页面返回了，新版本还没发布完成。再看版本与发布状态。'],
  'api-storm':['控制面尚未恢复','LIST 请求降下来了，控制面还没恢复。再看 API 与 DNS。'],
 };const [detail,say]=details[s.id];return {detail,say};
}
export function reading(w,s){
  const good=condition(w,s)&&!!w.fixed&&entryAvailable(w,s), [label,unit,bad,up]=s.config.metric;let value=good?up:bad;
  if(!good&&w.host.worse)value=s.config.worse??(unit==='%'?Math.max(0,bad-20):bad*1.5);
  if(s.id==='policy-deny'&&entryAvailable(w,s)&&redisAllowed(w)&&(dnsAllowed(w)||container(w,s).env?.some(e=>e.name==='REDIS_ADDR'&&e.value==='198.51.100.84:6379')))value=up;
  if(s.id==='priority-chain'){const ready=workload(w,s)?.status.readyReplicas||0,target=workload(w,s)?.spec.replicas||9,majority=Math.floor(target/2)+1;value=!entryAvailable(w,s)?0:ready>=majority?100:ready<=3?Math.round(20*ready/3):Math.round(20+80*(ready-3)/(majority-3));}
  if(s.id==='pending-fit'){const ready=workload(w,s)?.status.readyReplicas||0;value=Math.round(bad+(up-bad)*Math.min(1,ready/(s.config.replicas||4)));}
  if(s.id==='api-storm'){const ds=find(w.objects,'DaemonSet','node-telemetry','observability');value=+(up+(bad-up)*(ds?.status.desiredNumberScheduled||0)/1200).toFixed(6);}
  if(s.id==='missing-rule')value=Object.values(w.objects).filter(o=>o.kind==='Node'&&o.status.conditions?.some(c=>c.type==='Ready'&&c.status==='True')).length;
  if(s.id==='cpu-latency'&&!good){const nodes=Object.values(w.objects).filter(o=>o.kind==='Node'),fixed=nodes.filter(o=>o.status.nodeInfo?.kernelVersion?.includes('147.2.1')).length;value=+(bad+(up-bad)*fixed/Math.max(1,nodes.length)).toFixed(6);}
  if(s.id==='service-selector'){const targets=serviceTargets(w,find(w.objects,'Service','atlas-web','atlas-lab'));value=targets.length?100:0;return {ok:!!good&&targets.length>=2,value,text:`${label} ${value}${unit} · ${targets.length}/2 个后端`};}
  const gap=!good&&value===up?recoveryGap(w,s):null;return {ok:!!good,value,text:`${label} ${value}${unit}${gap?' · '+gap.detail:''}`};
}
function syncEvents(w,s){
 const templates=Object.values(s.objects).filter(o=>o.kind==='Event');
 if(!['pending-fit','probe-loop','cni-fail','pull-fail'].includes(s.id))return;
 const pods=Object.values(w.objects).filter(o=>o.kind==='Pod'&&o.metadata.namespace===s.config.namespace&&o.metadata.labels.app===s.config.workload&&!o.status.containerStatuses?.every(c=>c.ready));
 for(const pod of pods)for(const sample of templates){const missingImage=!imageAvailable(s,pod.spec.containers?.[0]?.image),reason=missingImage?'Failed':sample.reason,name=pod.metadata.name+'.'+reason.toLowerCase()+'.event';if(Object.values(w.objects).some(e=>e.kind==='Event'&&e.involvedObject?.name===pod.metadata.name&&e.reason===reason))continue;const e=clone(sample);delete e.metadata.uid;delete e.metadata.creationTimestamp;e.metadata.name=name;e.involvedObject={kind:'Pod',name:pod.metadata.name,namespace:pod.metadata.namespace};e._createdAt=w.t;e._age='0s';if(missingImage){e.reason=reason;e.message='Failed to pull image "'+pod.spec.containers[0].image+'": image is not available in the training registry';}put(w.objects,e);}
}
export function reconcile(w,s){
  if(s.id==='missing-rule'){initRouting(w,s);syncRouting(w);}
  if(s.id==='policy-deny'){const direct=container(w,s).env?.some(e=>e.name==='REDIS_ADDR'&&e.value==='198.51.100.84:6379'),phase=redisAllowed(w)&&(dnsAllowed(w)||direct)?'after':'before',log=s.observations.find(o=>o.id==='app-logs')?.[phase];if(log)for(const p of Object.values(w.objects).filter(o=>o.kind==='Pod'&&o.metadata.namespace==='shop'&&o.metadata.labels.app==='cart'))p._logs=log;}
  if(s.id==='rollout-stuck'){
    const d=workload(w,s),feature=hasFeature(w,s),h=w.host;
    if(!feature){delete h.webConfigAt;h.webConfigLoaded=false;}
    else if(!h.webConfigLoaded){h.webConfigAt??=w.t;const subPath=d?.spec.template.spec.containers?.some(c=>c.volumeMounts?.some(m=>m.name==='web-config'&&m.subPath));if(!subPath&&w.t-h.webConfigAt>=75){h.webConfigLoaded=true;h.webWaitRecovery=true;for(const pod of Object.values(w.objects).filter(o=>o.kind==='Pod'&&o.metadata.labels.app==='web'))pod._env=clone(find(w.objects,'ConfigMap','web-config','shop').data);}}
  }

  if(s.id==='cpu-latency')w.host.kernelFixed=Object.values(w.objects).filter(o=>o.kind==='Node').every(o=>o.status.nodeInfo?.kernelVersion?.includes('147.2.1'));
  if(s.id==='mount-fail'&&workload(w,s)?.spec.strategy?.type==='Recreate')delete w.objects['Pod/wiki/wiki-5c8d7f6b9-k4m2x'];
  if(s.id==='service-selector')convergeEndpoints(w,s);
  const was=!!w.fixed, good=!!condition(w,s);w.fixed=good;
  if(good&&s.id==='api-storm'){if(!w.recoveredOnce){w.t=Math.max(w.t,s.start.t+(s.config.recoverySeconds||0));w.recoveredOnce=true;}for(const [key,p]of Object.entries(w.objects)){if(p.kind!=='Pod')continue;const owner=p.metadata.ownerReferences?.find(r=>r.kind==='DaemonSet');if(owner&&!w.objects['DaemonSet/'+p.metadata.namespace+'/'+owner.name])delete w.objects[key];else if(p.metadata.labels.app==='coredns')p.status.containerStatuses.forEach(c=>c.ready=true);}}
  if(good&&s.id==='priority-chain'&&!w.host.prioritySnapshot)w.recoveredOnce=true;
  if(good&&!w.recoveredOnce){w.recoveredOnce=true;if(good)w.t=Math.max(w.t,s.start.t+(s.config.recoverySeconds||0));if(good&&s.id==='pvc-pending'){const pvc=find(w.objects,'PersistentVolumeClaim','report-cache-data','cache');if(pvc?._createdAt>=s.start.t)w.t=Math.max(w.t,pvc._createdAt+120);}const births=Object.fromEntries(Object.entries(w.objects).map(([key,o])=>[key,o._createdAt]));const target=s.afterObjects;sampleSupport(w,s);
    // Controller-owned replicas/status converge; user configuration remains the source of truth.
    for(const [key,e]of Object.entries(w.objects))if(e.kind==='Event'&&e._reference&&!target[key])delete w.objects[key];
    const live=Object.fromEntries(Object.entries(w.objects).filter(([,o])=>o.kind==='Pod'||o.kind==='ReplicaSet'));for(const [k,o]of Object.entries(w.objects)){if(o.kind==='Pod'&&o.metadata.ownerReferences&&!o._supportWorkload&&!target[k]&&!(s.id==='rollout-stuck'&&w.host.webWaitRecovery&&o.metadata.name==='web-7f9b6c4d8-qx5lt'))delete w.objects[k];}
    for(const [k,o]of Object.entries(target)){
      if(o._supportWorkload)continue;
      if(o.kind==='Event'&&o._reference){const old=w.objects[k],e=clone(o);if(old)e.metadata=clone(old.metadata);e._createdAt=births[k]??w.t-ageSeconds(o._age);w.objects[k]=e;}
      else if(o.kind==='Pod'&&o.metadata.ownerReferences){const result=clone(o);if(s.id==='rollout-stuck'&&w.host.webWaitRecovery&&o.metadata.name==='web-7f9b6c4d8-m8r2c'&&live['Pod/shop/web-7f9b6c4d8-qx5lt'])result.metadata=clone(live['Pod/shop/web-7f9b6c4d8-qx5lt'].metadata);if(live[k])result.metadata=clone(live[k].metadata);result._createdAt=births[keyOf(result)]??births[k]??w.t-ageSeconds(o._age);const d=find(w.objects,'Deployment',o.metadata.labels.app,o.metadata.namespace);if(s.id==='rollout-stuck')result._env=clone(find(w.objects,'ConfigMap','web-config','shop')?.data||{});if(d){result.spec=merge(result.spec,d.spec.template.spec,true);if(!d.spec.template.spec.nodeSelector)delete result.spec.nodeSelector;for(const c of result.spec.containers||[]){const current=d.spec.template.spec.containers?.find(x=>x.name===c.name);if(current)c.resources=clone(current.resources||{});}}if(s.id==='pending-fit'&&o.metadata.labels.app==='report-worker'&&quantity(container(w,s).resources?.requests?.memory)>4*1024**3){const peers=Object.values(w.objects).filter(p=>p.kind==='Pod'&&p.metadata.namespace==='batch').length;result.spec.nodeName=w.host.capacityAdded?'node-'+['d','e','f'][peers%3]:'gpu-'+(peers%3+1);}if(s.id==='pvc-pending'&&o.metadata.labels.app==='report-cache'&&find(w.objects,'PersistentVolumeClaim','report-cache-data','cache')?.spec.storageClassName!=='fast-ssd-wffc'){result.spec.nodeName=w.host.zoneCapacity?'node-a4':Object.values(w.objects).find(n=>n.kind==='Node'&&n.metadata.labels['topology.kubernetes.io/zone']==='zone-a')?.metadata.name||'node-a1';}if(s.id==='cri-timeout'&&o.metadata.labels.app==='report-api'&&w.host.replacement){result.metadata.name=w.host.replacement.name;result._createdAt=w.host.replacement.createdAt;}w.objects[keyOf(result)]=result;}
      else if(o.kind==='ReplicaSet'){const existed=w.objects[k];w.objects[k]=existed||clone(o);const owner=o.metadata.ownerReferences?.find(r=>r.kind==='Deployment'),d=owner&&find(w.objects,'Deployment',owner.name,o.metadata.namespace);if(d&&Object.values(target).some(p=>p.kind==='Pod'&&p.metadata.namespace===o.metadata.namespace&&p.metadata.ownerReferences?.some(r=>r.kind==='ReplicaSet'&&r.name===o.metadata.name)))w.objects[k].spec.template=clone(d.spec.template);w.objects[k]._createdAt=births[k]??w.t-ageSeconds(o._age);w.objects[k]._everUsed=!!o.spec.replicas;}
      else if(o.kind==='Node'&&o._usageMeasured&&w.objects[k])w.objects[k]._usage=clone(o._usage);
      else if(w.objects[k]&&['Deployment','ReplicaSet','Node','PersistentVolumeClaim','VolumeAttachment'].includes(o.kind)&&!(o.kind==='Node'&&s.id!=='missing-rule'))w.objects[k].status=clone(o.status);
    }
  }
  if(good&&!was)initRevisions(w,s);

  if(good&&s.id==='disk-pressure'){const n=find(w.objects,'Node','node-r2');if(n)n.spec.taints=[];}syncWorkloads(w,s);w.preemptedThisPass=false;schedule(w,s);if(w.preemptedThisPass){syncWorkloads(w,s);w.scheduleSignature=null;w.preemptedThisPass=false;schedule(w,s);}convergeEndpoints(w,s);syncEvents(w,s);const usageCount=Object.values(w.objects).filter(o=>o.kind==='Pod').length;if(s.id!=='api-storm'||w.usagePodCount!==usageCount){updateNodeUsage(w.objects);w.usagePodCount=usageCount;}
  if(s.id==='mount-fail'&&good){delete w.objects['Pod/wiki/wiki-5c8d7f6b9-k4m2x'];for(const o of Object.values(w.objects).filter(o=>o.kind==='VolumeAttachment')){const pod=Object.values(w.objects).find(p=>p.kind==='Pod'&&p.metadata.namespace==='wiki');if(pod)o.spec.nodeName=pod.spec.nodeName;o.status.attached=!!pod;}}
  if(s.id==='disk-pressure'&&good){for(const [key,e]of Object.entries(w.objects))if(e.kind==='Event'&&e.reason==='Evicted')delete w.objects[key];const node=find(w.objects,'Node','node-r2');if(node){node.spec.taints=[];node.status.conditions=[{type:'Ready',status:'True'},{type:'DiskPressure',status:'False'}];}}
  if(s.id==='pvc-pending'&&good){const pvc=find(w.objects,'PersistentVolumeClaim','report-cache-data','cache');const pv=pvc&&find(s.afterObjects,'PersistentVolume',pvc.spec.volumeName);if(pv&&!find(w.objects,'PersistentVolume',pv.metadata.name))put(w.objects,clone(pv));}
  if(s.id==='cni-fail'&&good)for(const o of Object.values(w.objects).filter(o=>o.kind==='Pod'&&o.metadata.namespace==='report')){o.status.display='Running';o.status.phase='Running';o.status.containerStatuses?.forEach(c=>c.ready=true);}
  refreshAllocations(w.objects);
  const current=workload(w,s);if(current){const pods=Object.values(w.objects).filter(o=>o.kind==='Pod'&&o.metadata.namespace===current.metadata.namespace&&o.metadata.labels.app===current.metadata.name);w.fixed=good&&current.spec.replicas>0&&pods.filter(p=>p.status.containerStatuses?.every(c=>c.ready)).length>=current.spec.replicas;}
  if(w.host.runtimeDown){const name=w.contextNode||'node-d',node=find(w.objects,'Node',name);if(node)node.status.conditions=[{type:'Ready',status:'False',reason:'ContainerRuntimeNotReady'}];}else if(w.host.runtimeStoppedAt!==undefined){const node=find(w.objects,'Node',w.contextNode||'node-d');if(node)node.status.conditions=[{type:'Ready',status:'True'}];}
  if(s.id==='missing-rule')syncRouting(w);
}

export function legacyFix(w,s,index){
  const entry=s.legacy[index];if(!entry)return;const h=w.host;
  if(entry.correct){
    switch(s.id){
      case 'cni-fail':h.orphans=0;h.liveLeasesLost=false;break;
      case 'cpu-latency':h.kernelFixed=true;for(const n of Object.values(w.objects).filter(o=>o.kind==='Node')){n.status.nodeInfo.kernelVersion='4.18.0-147.2.1.el8_1.x86_64';n.spec.unschedulable=false;}break;
      case 'cri-timeout':h.settled=true;h.runtimeDown=false;h.removedInFlight=false;break;
      case 'missing-rule':restoreRouting(w,s,true);h.nodesTerminated=false;break;
      case 'priority-chain':h.prioritySnapshot=true;h.capacityAdded=true;ensure(w.objects,'Deployment','ingester','tenant-b').spec.replicas=0;for(const name of ['node-08','node-09'])if(!find(w.objects,'Node',name)){const n=clone(find(s.afterObjects,'Node',name));delete n.metadata.uid;delete n.metadata.creationTimestamp;n._age='0s';n._createdAt=w.t;put(w.objects,n);}break;
      default:return false;
    }h.worse=false;return true;
  }
  if(s.id==='cni-fail'){if(index===0)h.liveLeasesLost=true;if(index===1)h.runtimeDown=true;h.worse=true;}
  else if(s.id==='missing-rule'){if(index===0){h.nodesTerminated=true;h.replacementAt=w.t+180;h.localDataLost=3;for(const n of Object.values(w.objects).filter(o=>o.kind==='Node'&&['node-b','node-c','node-e'].includes(o.metadata.name)))n.metadata.annotations['instance.replaced']='true';}h.rulesRestored=false;h.worse=true;}
  else if(s.id==='disk-pressure'){h.worse=true;h.imagesPruned=true;}
  else if(s.id==='pull-fail'&&index===3){h.worse=true;h.armPoolRemoved=true;for(const o of Object.values(w.objects).filter(o=>o.kind==='Node'&&o.metadata.labels['kubernetes.io/arch']==='arm64'))delete w.objects[keyOf(o)];}
  else if(s.id==='pending-fit'&&index===1){h.capacityAdded=true;for(const [i,name]of ['node-d','node-e','node-f'].entries()){const n=clone(find(w.objects,'Node','node-a'));n.metadata.name=name;delete n.metadata.uid;delete n.metadata.creationTimestamp;n._age='0s';n._createdAt=w.t;n.status.addresses=[{type:'InternalIP',address:'192.0.2.'+(i+7)}];delete n._usageMeasured;delete n._allocated;put(w.objects,n);}}
  else if(s.id==='pvc-pending'&&index===3){h.zoneCapacity=true;const n=clone(find(w.objects,'Node','node-a1'));n.metadata.name='node-a4';delete n.metadata.uid;delete n.metadata.creationTimestamp;n.metadata.labels.pool='batch';n._age='0s';n._createdAt=w.t;n.status.addresses=[{type:'InternalIP',address:'192.0.2.7'}];put(w.objects,n);}
  else if(s.id==='api-storm'&&index===2){h.extraApiServers=2;}
  else if(s.id==='cri-timeout'){h.worse=true;h.runtimeDown=index===0;h.removedInFlight=index===2;}
  return true;
}

export function relatedMutation(w,s,p){
  if(['cordon','uncordon','drain','annotate','taint'].includes(p.verb)||p.kind==='Node')return false;
  if(p.verb==='label')return s.id==='service-selector'&&p.kind==='Pod'&&p.names.some(x=>/^app(?:=|-)/.test(x));
  if(p.verb==='apply'||p.verb==='create')return true;
  let name=p.names?.[0]||'',kind=p.kind;
  if(['rollout','set'].includes(p.verb)){const target=p.pos[1]||'';name=target.includes('/')?target.split('/')[1]:p.pos[2];kind=target.split('/')[0];}
  if(s.id==='api-storm'&&((p.ns==='kube-system'&&name==='coredns')||(p.ns==='observability'&&name==='node-telemetry')))return true;
  if(['dns-delay','policy-deny'].includes(s.id)&&p.ns==='kube-system'&&name==='coredns')return true;
  if(p.ns!==s.config.namespace)return false;
  if(s.id==='service-selector')return ['atlas-web','web-a','web-b'].includes(name);
  return name===s.config.workload||['ConfigMap','PersistentVolumeClaim','PersistentVolume','NetworkPolicy','Pod','ReplicaSet','VolumeAttachment'].includes(kind)||['cm','pvc','pv','netpol','pod','po','rs'].includes(kind);
}
export function afterMutation(w,s,p,previous){
  const h=w.host,d=workload(w,s);if(!relatedMutation(w,s,p))return '';h.worse=false;
  if(p.verb==='rollout'&&['restart','undo'].includes(p.resource)){w.rollouts++;if(s.id==='oom-restart'){h.configReloaded=true;h.loadedConcurrency=+(find(w.objects,'ConfigMap','imgworker-config','media')?.data?.WORKER_CONCURRENCY||8);}}
  if(s.id==='rollout-stuck'&&hasFeature(w,s)){
    if(p.verb==='rollout'&&p.resource==='restart'||p.verb==='delete'&&p.kind==='Pod'&&Object.values(w.objects).some(o=>o.kind==='Pod'&&o.metadata.namespace==='shop'&&o.spec.containers?.[0]?.image?.endsWith(':1.8.0')&&Object.hasOwn(o._env||{},'features.yaml')))h.webConfigLoaded=true;
    if(['patch','apply','create'].includes(p.verb)&&!h.webConfigLoaded&&p.kind!=='Deployment')return '键补上了，那个新副本还没读到。重建副本，或等卷同步后再看。';
  }
  if(s.id==='rollout-stuck'&&d?.spec.strategy?.rollingUpdate?.maxUnavailable==='100%'&&!hasFeature(w,s)){h.worse=true;for(const o of Object.values(w.objects).filter(o=>o.kind==='ReplicaSet'))o.status.readyReplicas=0;}
  if(s.id==='probe-loop'&&p.verb==='rollout'&&p.resource==='undo')h.schemaMismatch=true;
  if(s.id==='probe-loop'&&container(w,s).image?.endsWith(':3.8.0'))h.schemaMismatch=false;
  if(s.id==='pvc-pending'&&p.kind==='PersistentVolume'&&p.verb==='patch')h.fakeAffinity=true;
  if(s.id==='pvc-pending'&&p.verb==='apply'&&find(w.objects,'PersistentVolumeClaim','report-cache-data','cache')?.spec.storageClassName==='fast-ssd-wffc')h.fakeAffinity=false;
  if(s.id==='cri-timeout'&&p.verb==='delete'&&p.kind==='Pod'){h.worse=true;h.settled=false;h.removedInFlight=false;h.retryAt=w.t+95;for(const pod of Object.values(w.objects).filter(o=>o.kind==='Pod'&&o.metadata.namespace===s.config.namespace)){pod.status.phase='Pending';pod.status.display='CreateContainerError';pod.status.containerStatuses?.forEach(c=>{c.ready=false;c.state={waiting:{reason:'CreateContainerError'}};});}}
  if(s.id==='api-storm'&&p.verb==='rollout'&&p.resource==='restart'){h.worse=true;h.coldDns=true;}
  if(s.id==='priority-chain'&&p.verb==='delete'){h.worse=true;}
  if(p.verb==='scale'&&d?.spec.replicas===0)return '副本已缩到 0，业务入口没有可用副本。';
  if(s.id==='service-selector'&&p.verb==='delete'&&p.kind==='Service')return 'Service 删掉了，入口和后端名单都没了。用 Service 清单建回来，再查端点。';
  if(s.id==='service-selector'&&p.verb==='delete'&&p.kind==='Pod')return '这两个 Pod 没有控制器，删了就没人补。可以用原清单 apply 回来。';
  if(s.id==='service-selector'&&p.verb==='label')return '请求通了。标签也给改了，依赖 app=web 的其他选择器要重新看。';
  if(s.id==='policy-deny'&&dnsAllowed(w)&&redisAllowed(w)&&!dnsAllowed(w,'shop','TCP'))return '普通 DNS 查询和加购通了，TCP 53 还没放行，大应答的回退仍会失败。';
  if(s.id==='policy-deny'&&p.verb==='delete'&&p.kind==='NetworkPolicy')return dnsAllowed(w)&&redisAllowed(w)?'出口策略删掉了，请求通了，命名空间也失去了出口隔离。':'还有限制 cart 的出口策略，DNS 或 Redis 仍未放行。';
  if(s.id==='probe-loop'&&!w.fixed&&imageAvailable(s,container(w,s).image)&&!container(w,s).livenessProbe&&['patch','apply','set'].includes(p.verb))return '预热终于能做完了。存活检查也没了，运行中卡死就没人发现。';
  if(s.id==='pvc-pending'&&!w.fixed&&!d?.spec.template.spec.nodeSelector?.pool&&['patch','apply'].includes(p.verb))return '它去 zone-a 跑起来了。业务回来了，不过已经离开原来的 batch 池。';
  if(s.id==='mount-fail'&&!w.recoveredOnce&&d?.spec.strategy?.type==='Recreate')return '旧副本先停了，卷交给新节点。这条路会有一小段停服。';
  if(s.id==='oom-restart'&&!w.fixed&&['patch','set','apply'].includes(p.verb)&&quantity(container(w,s).resources?.limits?.memory)>=1024**3)return 'OOM 停了，内存预算也涨了。节点余量和并发还要一起看。';
  if(s.id==='pending-fit'&&!w.fixed&&['patch','apply'].includes(p.verb)&&d?.spec.template.spec.tolerations?.some(t=>t.key==='dedicated'&&t.value==='gpu'))return '任务跑到 GPU 池了。队列会下降，专用节点也被借用了。';
  if(s.id==='probe-loop'&&h.schemaMismatch&&['rollout','set'].includes(p.verb))return '副本已换成 3.7.2，数据库却已经到 412。先用 set image 回到 3.8.0，再保留启动探针。';
  return '';
}
