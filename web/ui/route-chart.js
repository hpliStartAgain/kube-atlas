// SPDX-License-Identifier: MIT
import {el,button,link} from './dom.js';
import {readableRoutes} from './routes.js';
const NS='http://www.w3.org/2000/svg';
const layers=['请求与 Service','控制面对象','kubelet 与 CRI','containerd 与 runc','内核'];
const depth={
 'process-birth':4,'files-mounts':4,'ns-handles':4,'pid-proc':4,'signals':4,'mount-propagation':4,'root-switch':4,'overlay-copy':4,
 'image-snapshot':3,'runc-life':3,'shim-task':3,'cri-sandbox':2,'cni-ipam':2,'kubelet-sync':2,'pull-fail':3,'cri-timeout':2,'cni-fail':2,
 'netfilter-conntrack':4,'route-nat':4,'service-path':0,'dns-path':0,'network-policy':0,'service-selector':0,'dns-delay':0,'policy-deny':0,'missing-rule':4,
 'workload-basics':1,'scheduler':1,'scheduling-policy':1,'probes':2,'rollout':1,'pending-fit':1,'probe-loop':2,'rollout-stuck':1,
 'cgroup-tree':4,'cpu-quota':4,'memory-oom':4,'page-cache':4,'pids-limit':4,'pod-qos':2,'cpu-latency':4,'oom-restart':4,
 'api-admission':1,'etcd-storage':1,'etcd-watch':1,'controllers':1,'control-plane-ha':1,'observe-slo':0,'api-storm':1,'priority-chain':1,
 'volume-mount':4,'pvc-csi':2,'stateful-identity':1,'node-pressure':2,'pvc-pending':1,'mount-fail':2,'disk-pressure':4,
};
const names={
 'process-birth':'进程','files-mounts':'挂载','ns-handles':'Namespace','pid-proc':'PID','signals':'信号','mount-propagation':'挂载传播','root-switch':'切换根目录','overlay-copy':'OverlayFS',
 'image-snapshot':'Snapshot','runc-life':'runc','shim-task':'shim','cri-sandbox':'Sandbox','cni-ipam':'CNI','kubelet-sync':'kubelet','pull-fail':'拉取失败','cri-timeout':'CRI 超时','cni-fail':'CNI 失败',
 'netfilter-conntrack':'conntrack','route-nat':'路由 / NAT','service-path':'Service','dns-path':'DNS','network-policy':'Policy','service-selector':'selector','dns-delay':'DNS 延迟','policy-deny':'策略拦截','missing-rule':'缺规则',
 'workload-basics':'工作负载','scheduler':'Scheduler','scheduling-policy':'调度策略','probes':'Probe','rollout':'Rollout','pending-fit':'Pending','probe-loop':'探针重启','rollout-stuck':'发布停滞',
 'cgroup-tree':'Cgroups','cpu-quota':'CPU 配额','memory-oom':'OOM','page-cache':'Page cache','pids-limit':'pids','pod-qos':'QoS','cpu-latency':'CPU 延迟','oom-restart':'内存重启',
 'api-admission':'Admission','etcd-storage':'etcd','etcd-watch':'Watch','controllers':'Controller','control-plane-ha':'高可用','observe-slo':'SLO','api-storm':'API 过载','priority-chain':'Priority',
 'volume-mount':'Volume','pvc-csi':'PVC / CSI','stateful-identity':'StatefulSet','node-pressure':'节点压力','pvc-pending':'PVC Pending','mount-fail':'卷挂载','disk-pressure':'磁盘压力',
};
const svg=(tag,attrs={},...children)=>{const n=document.createElementNS(NS,tag);for(const[k,v]of Object.entries(attrs))n.setAttribute(k,v);for(const c of children.flat())n.append(c instanceof Node?c:document.createTextNode(String(c)));return n};
export function routeChart(ctx){
 const ROUTES=readableRoutes(ctx);let selected=0;const narrow=matchMedia('(max-width:860px)');
 const root=el('section',{class:'ocean-chart','aria-label':'按故障现象找课'}),tabs=el('div',{class:'route-tabs',role:'tablist','aria-label':'选择故障现象'}),graph=el('div',{class:'depth-chart'}),detail=el('div',{class:'route-detail',id:'route-detail',role:'tabpanel'});
 const picker=el('select',{'aria-label':'选择故障现象',class:'route-picker',onchange:e=>{selected=Number(e.target.value);draw()}});
 ROUTES.forEach((r,i)=>{picker.append(el('option',{value:i},r.title));tabs.append(button(r.title,()=>{selected=i;draw()},'route-tab',{role:'tab','aria-controls':'route-detail',id:`route-tab-${r.id}`,onkeydown:e=>{
 const targets={ArrowRight:(selected+1)%ROUTES.length,ArrowLeft:(selected+ROUTES.length-1)%ROUTES.length,Home:0,End:ROUTES.length-1};if(targets[e.key]!==undefined){e.preventDefault();selected=targets[e.key];draw();tabs.children[selected].focus()}
 }}))});
 root.append(tabs,picker,el('div',{class:'chart-layout'},graph,detail));
 function positions(route,idx){return route.ids.map((id,i)=>({id,d:depth[id]??1,x:narrow.matches?100+(depth[id]??1)*32:174+i*502/Math.max(1,route.ids.length-1),y:narrow.matches?66+i*68:72+(depth[id]??1)*112+(idx-3)*7}));}
 function path(points){return points.map((p,i)=>i?`C${(points[i-1].x+p.x)/2} ${points[i-1].y} ${(points[i-1].x+p.x)/2} ${p.y} ${p.x} ${p.y}`:`M${p.x} ${p.y}`).join(' ')}
 function draw(){
 const route=ROUTES[selected];picker.value=String(selected);[...tabs.children].forEach((b,i)=>{b.setAttribute('aria-selected',String(i===selected));b.tabIndex=i===selected?0:-1});detail.setAttribute('aria-labelledby',`route-tab-${route.id}`);
 detail.replaceChildren(el('h3',{},route.title),el('p',{class:'route-goal'},route.goal),el('ol',{},route.ids.map(id=>{const item=ctx.catalog.get(id);return el('li',{},link(item.title,ctx.routeFor(item)),el('span',{class:'muted'},`${item.minutes} 分钟${item.group==='incidents'?' · 接手排查':''}`))})));
 const h=narrow.matches?Math.max(440,route.ids.length*68+42):590,w=narrow.matches?358:760;
 const drawing=svg('svg',{viewBox:`0 0 ${w} ${h}`,role:'group','aria-label':'从请求到内核的机制剖面'});
 if(!narrow.matches){
 layers.forEach((label,i)=>{const y=i*112+12,b=y+112;drawing.append(svg('path',{d:`M0 ${y}Q190 ${y-18} 380 ${y+4}Q570 ${y+26} 760 ${y}L760 ${b}Q570 ${b+26} 380 ${b+4}Q190 ${b-18} 0 ${b}Z`,fill:i===4?'var(--land)':i%2?'var(--shoal-2)':'var(--shoal)',stroke:'var(--rule)','stroke-width':.6}),svg('text',{x:20,y:y+42,fill:'var(--ink-2)','font-family':'var(--sans)','font-size':13},label))});
 for(const[r,i]of ROUTES.map((r,i)=>[r,i]))if(i!==selected)drawing.append(svg('path',{d:path(positions(r,i)),fill:'none',stroke:'var(--route)','stroke-width':1,opacity:.16}));
 }else{drawing.append(svg('path',{d:`M4 20Q178 0 354 20V${h-16}Q178 ${h+4} 4 ${h-16}Z`,fill:'var(--shoal)',stroke:'var(--rule)'}));}
 const points=positions(route,selected);drawing.append(svg('path',{d:path(points),fill:'none',stroke:'var(--route)','stroke-width':2,'stroke-linecap':'round'}));
 points.forEach((p,i)=>{
 const item=ctx.catalog.get(p.id),a=svg('a',{href:ctx.routeFor(item),'aria-label':item.title,class:'route-point'});
 a.append(svg('circle',{cx:p.x,cy:p.y,r:12,fill:'transparent'}),svg('circle',{cx:p.x,cy:p.y,r:4.5,fill:'var(--sea)',stroke:'var(--route)','stroke-width':2}));
 const label=narrow.matches?`${names[p.id]} · ${layers[p.d]}`:names[p.id];
 a.append(svg('text',{x:narrow.matches?24:p.x,y:narrow.matches?p.y-20:p.y+(i%2?26:-18),'text-anchor':narrow.matches?'start':'middle',fill:'var(--ink)','font-family':'var(--mono)','font-size':narrow.matches?12:13,'paint-order':'stroke',stroke:narrow.matches?'var(--shoal)':p.d===4?'var(--land)':p.d%2?'var(--shoal-2)':'var(--shoal)','stroke-width':5,'stroke-linejoin':'round'},label),svg('title',{},item.title));drawing.append(a);
 });graph.replaceChildren(drawing);
 }
 narrow.addEventListener('change',draw);draw();return {node:root,destroy:()=>narrow.removeEventListener('change',draw)};
}
