import {routingFiles} from './routing.js';
import {filterPipe} from './shell.js';
import {find} from './objects.js';
import {hashName} from './controllers.js';
function virtualFiles(w,s,pod){
 const files={},phase=w.fixed?'after':'before',observation=id=>s.observations.find(p=>p.id===id)?.[phase]||'';
 const main=find(w.objects,'Deployment',s.config.workload,s.config.namespace),container=pod?.spec.containers?.[0]||main?.spec.template.spec.containers?.[0]||{},amount=value=>{const n=parseFloat(value);return String(value).endsWith('Gi')?n*1024**3:String(value).endsWith('Mi')?n*1024**2:String(value).endsWith('m')?n/1000:n;};
 const resolver=observation('resolv').split('\n').filter(l=>!l.startsWith('PRETTY_NAME')).join('\n');
 files['/etc/resolv.conf']=resolver||`search ${pod?.metadata.namespace||s.config.namespace||'default'}.svc.cluster.local svc.cluster.local cluster.local\nnameserver 203.0.113.10\noptions ndots:5`;
 files['/etc/os-release']=observation('resolv').split('\n').find(l=>l.startsWith('PRETTY_NAME'))||'PRETTY_NAME="Debian GNU/Linux 12 (bookworm)"';
 if(s.id==='disk-pressure')for(const path of ['/var/lib/containerd/io.containerd.content.v1.content/index.json','/var/lib/containerd/io.containerd.snapshotter.v1.overlayfs/metadata.db','/var/log/pods/.log'])files[path]='';
 if(s.id==='cpu-latency'){
  const node=find(w.objects,'Node',pod?.spec.nodeName||w.contextNode||'node-c'),sample=s.observations.find(p=>p.id==='cpu-stat'),text=sample?.[node?.status.nodeInfo.kernelVersion.includes('147.2.1')?'after':'before']||'',lines=text.split('\n'),start=w.t-s.start.t>=60?5:2,stat=lines.slice(start,start+3).join('\n'),period=lines[1]||'100000',quota=container.resources?.limits?.cpu?String(Math.round(amount(container.resources.limits.cpu)*+period)):'-1';
  for(const base of ['/sys/fs/cgroup/cpu','/sys/fs/cgroup/cpu,cpuacct','/sys/fs/cgroup']){files[base+'/cpu.stat']=stat;files[base+'/cpu.cfs_quota_us']=quota;files[base+'/cpu.cfs_period_us']=period;files[base+'/cpu.max']=(quota==='-1'?'max':quota)+' '+period;}
 }
 if(s.id==='oom-restart'){const rows=observation('memevents').split('\n');files['/sys/fs/cgroup/memory.max']=container.resources?.limits?.memory?String(amount(container.resources.limits.memory)):'max';files['/sys/fs/cgroup/memory.events']=rows.slice(1).join('\n');}
 if(s.id==='missing-rule'){
  files['/etc/systemd/networkd.conf']='[Network]\n#ManageForeignRoutingPolicyRules=yes\n#ManageForeignRoutes=yes';
  Object.assign(files,routingFiles(w));
  files['/var/log/apt/history.log']=observation('journal').split('\n').slice(0,4).join('\n');
 }
 if(s.id==='cni-fail'){
  const live=w.host.orphans===0?Object.values(w.objects).filter(o=>o.kind==='Pod'&&o.spec.nodeName==='node-b'&&!o.spec.hostNetwork&&o.status.podIP).map(o=>+o.status.podIP.split('.').at(-1)):[80,90,97,101,103,104,105,106,110];for(let n=65;n<=125;n++)if((w.host.orphans!==0||live.includes(n))&&!(w.host.removedLeases||[]).includes('198.51.100.'+n)){const name='/var/lib/cni/networks/atlas-net/198.51.100.'+n;files[name]=(n===100?'5e0a9c1d7b3f8e21a4c6d0b9f7e3a25c18d4b6e0f9a7c3d5b2e8f1a4c6d9b0e7':hashName(name).repeat(8))+'\neth0\n';}
  files['/var/lib/cni/networks/atlas-net/lock']='';files['/var/lib/cni/networks/atlas-net/last_reserved_ip.0']='198.51.100.125';
  files['/etc/cni/net.d/10-atlas-net.conflist']=JSON.stringify({cniVersion:'0.4.0',name:'atlas-net',plugins:[{type:'bridge',ipam:{type:'host-local',ranges:[[{subnet:'198.51.100.64/26'}]]}},{type:'portmap'}]},null,2);
 }
 const web=find(w.objects,'ConfigMap','web-config','shop');if(web)for(const [name,value]of Object.entries(s.id==='rollout-stuck'&&pod?pod._env||{}:web.data||{}))files['/etc/web/'+name]=String(value);
 const core=find(w.objects,'ConfigMap','coredns','kube-system');if(core?.data?.Corefile)files['/etc/coredns/Corefile']=core.data.Corefile;
 for(const [path,value]of Object.entries(w.files||{}))if(path.startsWith('/'))files[path]=value;if(s.id==='missing-rule')Object.assign(files,routingFiles(w));
 return files;
}
export function fileCommand(w,s,argv,pod){
 const [cmd,...args]=argv;if(!['cat','ls','grep','jq','tr','awk'].includes(cmd))return null;
 const paths=args.filter(a=>a.startsWith('/'));if(!paths.length)return null;
 const files=virtualFiles(w,s,pod),output=[],errors=[];
 if(cmd==='ls'){
  const long=args.some(a=>/^-[^-]*l/.test(a)),directory=args.includes('-d');
  for(const raw of paths){const path=raw.replace(/\/$/,''),entries=new Set();if(Object.hasOwn(files,path))entries.add(path.split('/').at(-1));else for(const key of Object.keys(files))if(key.startsWith(path+'/'))entries.add(key.slice(path.length+1).split('/')[0]);if(!entries.size){errors.push(`ls: cannot access '${raw}': No such file or directory`);continue;}if(directory){output.push(path);continue;}for(const name of [...entries].sort())output.push(long?`-rw-r--r-- 1 root root ${files[path+'/'+name]?.length||0} 2026-12-02 ${name}`:name);}
 }else{
  for(const path of paths){let value=files[path];if(value===undefined&&/\/cpu(?:\.cfs_(?:quota|period)_us|\.stat|\.max)$/.test(path))value=files['/sys/fs/cgroup/cpu/'+path.split('/').at(-1)];if(value===undefined){errors.push(`${cmd}: ${path}: No such file or directory`);continue;}if(cmd==='jq'){const data=JSON.parse(value),query=args.find(a=>!a.startsWith('-')&&!paths.includes(a))||'.';output.push(query.includes('.plugins')?[JSON.stringify(data.name),...(data.plugins||[]).map(p=>JSON.stringify({type:p.type,ipam:p.ipam||null}))].join('\n'):filterPipe(value,['jq',...args.filter(a=>!paths.includes(a))]));}else if(cmd==='tr')output.push(value.replaceAll('\r','').replace(/\n$/,''));else output.push(['grep','awk'].includes(cmd)?filterPipe(value,[cmd,...args.filter(a=>!paths.includes(a))]):value);}
 }
 return {out:output.join('\n'),err:errors.join('\n'),code:errors.length?1:cmd==='grep'&&!output.some(Boolean)?1:0};
}
