import {find} from './objects.js';
const affected=['node-b','node-c','node-e'];
const parseRule=line=>{const m=line.match(/^(\d+):\s*(.+)$/);return m?{priority:+m[1],body:m[2]}:null;};
export function initRouting(w,s){
 if(s.id!=='missing-rule'||w.host.routing)return;
 const probe=s.observations.find(p=>p.id==='ip-rule');w.host.routing={};
 for(const n of Object.values(w.objects).filter(o=>o.kind==='Node'))w.host.routing[n.metadata.name]={rules:probe[affected.includes(n.metadata.name)?'before':'after'].split('\n').map(parseRule).filter(Boolean),files:{},keepActive:false};
}
export const routingNode=w=>w.contextNode||'node-b';
export function routingState(w,name=routingNode(w)){return w.host.routing?.[name];}
export function keepRules(state){const value={ManageForeignRoutes:'yes',ManageForeignRoutingPolicyRules:'yes'};for(const [path,text]of Object.entries(state?.files||{}).sort(([a],[b])=>a.localeCompare(b))){if(!/^\/etc\/systemd\/networkd\.conf(?:$|\.d\/[^/]+\.conf$)/.test(path))continue;for(const line of text.split('\n')){const match=line.match(/^\s*(ManageForeignRoutes|ManageForeignRoutingPolicyRules)\s*=\s*(yes|no)\s*$/);if(match)value[match[1]]=match[2];}}return value.ManageForeignRoutes==='no'&&value.ManageForeignRoutingPolicyRules==='no';}
export const localReady=state=>!!state?.rules.some(r=>/lookup (local|255)(?:\s|$)/.test(r.body)&&r.priority<32766);
export const cniReady=state=>localReady(state)&&state.rules.some(r=>r.body.includes('fwmark'))&&state.rules.some(r=>r.body.startsWith('from 198.51.100.64/26'))&&state.rules.some(r=>r.body.includes('to 198.51.100.64/26'));
export function syncRouting(w){
 if(!w.host.routing)return;w.host.foreignKept=affected.every(n=>keepRules(routingState(w,n)));w.host.rulesRestored=affected.every(n=>cniReady(routingState(w,n)));
 for(const [name,state]of Object.entries(w.host.routing)){const n=find(w.objects,'Node',name);if(n)n.status.conditions=[{type:'Ready',status:localReady(state)&&!(w.host.nodesTerminated&&affected.includes(name))?'True':'Unknown'}];}
}
export function restoreRouting(w,s,all=false){
 initRouting(w,s);for(const name of all?Object.keys(w.host.routing):[routingNode(w)]){const state=routingState(w,name);if(!state)continue;state.rules=s.observations.find(p=>p.id==='ip-rule').after.split('\n').map(parseRule).filter(Boolean);if(all)state.files['/etc/systemd/networkd.conf.d/10-keep-cni.conf']='[Network]\nManageForeignRoutes=no\nManageForeignRoutingPolicyRules=no\n';}syncRouting(w);
}
export function routingFiles(w){return routingState(w)?.files||{};}
export function writeRoutingFile(w,path,text,name){const state=routingState(w,name);if(state){state.files[path]=text;syncRouting(w);}}
export function routeCommand(w,s,argv){
 if(s.id!=='missing-rule')return null;const [cmd,...args]=argv,state=routingState(w),name=routingNode(w),node=find(w.objects,'Node',name);if(!state)return {out:'node '+name+' not found',code:1};
 const reply=(out='',code=0,extra={})=>({out,code,...extra}),warn=()=>keepRules(state)?'':'规则回来了，下次 networkd 重启还会被清掉。',rebuilt=()=>{if(!keepRules(state))return warn();const left=Object.values(w.objects).filter(n=>n.kind==='Node'&&!n.status.conditions?.some(c=>c.type==='Ready'&&c.status==='True')).length;return left?name+' 的规则回来了，这台已恢复，还有 '+left+' 台没回来。':'';};
 if(cmd==='ip'&&args[0]==='rule'){
  const action=args[1]||'show';if(['show','list','ls'].includes(action))return reply(state.rules.slice().sort((a,b)=>a.priority-b.priority).map(r=>r.priority+':\t'+r.body).join('\n'),0,{facts:['ip-rule']});
  if(!['add','del','delete'].includes(action))return reply('Usage: ip rule show | add|del [pref N] [from PREFIX] [to PREFIX] [fwmark MARK] lookup TABLE',1);
  const a=args.slice(2);let priority,body=[],table,from='all';for(let i=0;i<a.length;i++){const k=a[i];if(['pref','priority','prio'].includes(k))priority=+a[++i];else if(i===0&&/^\d+$/.test(k))priority=+k;else if(k==='from')from=a[++i];else if(['lookup','table'].includes(k))table=a[++i];else if(['to','fwmark','iif','oif'].includes(k))body.push(k,a[++i]);else return reply('Error: invalid rule argument "'+k+'". Use ip rule add pref 100 from all lookup local',2);}
  if(priority!==undefined&&!Number.isInteger(priority))return reply('Error: invalid priority',2);
  if(action==='add'){
   if(!table)return reply('Error: lookup TABLE is required',2);const rule={priority:priority??Math.max(1,Math.min(...state.rules.map(r=>r.priority))-1),body:'from '+(from==='0.0.0.0/0'?'all':from)+(body.length?' '+body.join(' '):'')+' lookup '+table};if(state.rules.some(r=>r.priority===rule.priority&&r.body===rule.body))return reply('RTNETLINK answers: File exists',2);state.rules.push(rule);syncRouting(w);return reply('',0,{say:localReady(state)?warn():''});
  }
  const i=state.rules.findIndex(r=>(priority===undefined||r.priority===priority)&&(!table||r.body.includes('lookup '+table))&&(from==='all'||r.body.includes('from '+from)));if(i<0)return reply('RTNETLINK answers: No such file or directory',2);state.rules.splice(i,1);syncRouting(w);return reply();
 }
 if(cmd==='ip'&&args[0]==='route'){
  if(['show','list','ls'].includes(args[1]||'show'))return reply(s.observations.find(p=>p.id==='ip-route').before.replaceAll('192.0.2.21',node.status.addresses?.[0]?.address||'192.0.2.21'),0,{facts:['ip-route']});
  if(args[1]==='get'){const address=args[2]||node.status.addresses?.[0]?.address||'192.0.2.21',own=node.status.addresses?.[0]?.address||'192.0.2.21',local=address===own&&localReady(state);return reply(local?`local ${address} dev lo table local src ${own} uid 0\n    cache <local>`:`${address} dev ens5 src ${own} uid 0\n    cache`,0,{facts:['route-get']});}
 }
 if(cmd==='systemd-analyze'&&args[0]==='cat-config'){const base=s.observations.find(p=>p.id==='networkd-conf').before,extra=Object.entries(state.files).map(([path,text])=>'# '+path+'\n'+text.trimEnd()).join('\n');return reply(base+(extra?'\n'+extra:''),0,{facts:['networkd-conf']});}
 if(cmd==='systemctl'){
  const action=args[0],unit=(args[1]||'').replace(/\.service$/,'');
  if(['status','is-active'].includes(action)&&['cni-agent','kubelet','systemd-networkd'].includes(unit))return reply(action==='is-active'?'active':`● ${unit}.service\n   Active: active (running) on ${name}`);
  if(action==='restart'&&unit==='cni-agent'){restoreRouting(w,s);return reply('cni-agent restarted; policy rules rebuilt on '+name+'.',0,{say:rebuilt()});}
  if(action==='restart'&&unit==='kubelet')return reply('kubelet restarted on '+name+'. Existing CNI containers and policy rules are unchanged.');
  if(action==='restart'&&unit==='systemd-networkd'){state.networkdRestarts=(state.networkdRestarts||0)+1;state.keepActive=keepRules(state);if(!state.keepActive)state.rules=state.rules.filter(r=>r.priority>=32766);syncRouting(w);return reply('systemd-networkd restarted on '+name+'.',0,{say:state.keepActive?'':'networkd 又清掉了外来规则，节点通信断了。'});}
 }
 if(cmd==='networkctl'){
  if(args[0]==='reload')return reply('Network files reloaded. Global networkd.conf settings are read on service restart.');
  if(args[0]==='reconfigure'){if(!state.keepActive)state.rules=state.rules.filter(r=>r.priority>=32766);syncRouting(w);return reply('Reconfigured '+(args[1]||'ens5')+' on '+name+'.');}
  return reply('networkctl reload | reconfigure INTERFACE',1);
 }
 if(cmd==='crictl'&&args[0]==='stop'){
  if(!args[1])return reply('Usage: crictl stop CONTAINER [CONTAINER...]',1);const out=[];let code=0;for(const id of args.slice(1)){if(id==='cni-agent'||/^[a-f\d]{8,64}$/.test(id)){restoreRouting(w,s);out.push(id);}else{out.push('container '+id+' not found');code=1;}}return reply(out.join('\n'),code,{say:code?'':rebuilt()});
 }
 if(cmd==='crictl'&&args[0]==='ps'){const id='9a7c'+name.replace(/[^a-f\d]/g,'').padEnd(8,'0');return reply(args.includes('-q')?id:`CONTAINER      IMAGE        CREATED   STATE     NAME        ATTEMPT   POD ID\n${id}   cni-agent    41d       Running   cni-agent   0         8e21b9f0`);}
 if(cmd==='ping'){
  const target=args.find(a=>find(w.objects,'Node',a)||Object.values(w.objects).some(n=>n.kind==='Node'&&n.status.addresses?.some(v=>v.address===a))),n=find(w.objects,'Node',target)||Object.values(w.objects).find(n=>n.kind==='Node'&&n.status.addresses?.some(v=>v.address===target));if(!n)return reply('ping: unknown host',2);const up=localReady(routingState(w,n.metadata.name)),ip=n.status.addresses?.[0]?.address;return reply(up?`64 bytes from ${ip}: icmp_seq=1 ttl=64 time=0.2 ms\n1 packets transmitted, 1 received, 0% packet loss`:`From ${ip}: Destination Host Unreachable\n1 packets transmitted, 0 received, 100% packet loss`,up?0:1);
 }
 return null;
}
