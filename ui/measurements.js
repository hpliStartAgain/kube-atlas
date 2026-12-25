// SPDX-License-Identifier: MIT
const text=(key,hint='',keep='')=>({kind:'text',key,hint,keep});
const capture=(key,pattern,hint='')=>({kind:'capture',key,pattern,hint});
const line=pattern=>({kind:'line',key:'',pattern});
const json=(key,path=key.split('.'),hint='',keep='')=>({kind:'json',key,path,hint,keep});
const phase=(step,title,fields)=>({step,title,fields});
const cpu=()=>[text('userSeconds'),text('Δnr_throttled','被节流次数'),text('Δthrottled_usec','节流时长（微秒）')];
const pids=()=>[text('pids.current','组内任务数'),text('cgroup.procs 行数','','附加线程加入和退出时，进程数仍为 1。'),text('cgroup.threads 行数')];
const memory=()=>[text('anon','匿名内存（字节）'),text('file','文件页缓存（字节）')];
const stack=()=>[json('bridgePortUp'),json('client.httpStatus',undefined,'0 表示未收到 HTTP 状态'),json('sameProcess',undefined,'宿主 PID 对照','三次请求前后仍是同一个宿主 PID。')];
const selector=()=>[json('selector.app'),json('available',undefined,'可用端点'),json('request.rc',undefined,'Service 请求退出码')];
const port=()=>[json('targetPort'),json('available',undefined,'可用端点','端口写错时，两个端点仍然 Ready。'),json('request.rc',undefined,'Service 请求退出码')];
const readiness=()=>[json('available',undefined,'可用端点'),json('request.rc',undefined,'Service 请求退出码'),json('direct.web-a.rc',['direct','web-a','rc'],'直连 web-a 退出码','失去就绪状态后，web-a 的直连请求仍成功。')];
const progress=()=>[json('Progressing',['deployment','conditions',{type:'Progressing'},'status']),json('reason',['deployment','conditions',{type:'Progressing'},'reason']),json('request.rc',undefined,'Service 请求退出码','请求一直成功，发布进度却出现超时。')];

export const measurementSpecs={
 'linux-pid-proc':{note:'两组 getpid 都为 1，后两项比较的是 procfs 视角。',phases:[
  phase(0,'沿用原 procfs',[text('getpid','','两组进程编号均为 1，procfs 视角却不同。'),text('proc1SamePidNamespace','/proc/1 与自身的空间相同'),text('procSelfEqualsGetpid')]),
  phase(1,'重新挂载 procfs',[text('getpid','','两组进程编号均为 1，procfs 视角却不同。'),text('proc1SamePidNamespace','/proc/1 与自身的空间相同'),text('procSelfEqualsGetpid')])]},
 'linux-cpu-quota':{phases:[phase(0,'1 核',cpu()),phase(1,'压到 0.2 核',cpu()),phase(2,'放回 1 核',cpu())]},
 'linux-overlay-copy':{layout:'rows',phases:[
  phase(0,'按 A、B 次序挂载',[text('same.txt'),text('upper/base.txt exists')]),
  phase(1,'追加 base，删除 gone',[text('lower/base.txt'),capture('upper/base.txt',/^upper\/base\.txt=merged\/base\.txt=(.+)$/m),capture('merged/base.txt',/^upper\/base\.txt=merged\/base\.txt=(.+)$/m),text('merged/gone.txt absent'),text('lower/gone.txt present')]),
  phase(2,'重建 gone，交换 lower',[text('restoredMergedContent'),text('same.txt')])]},
 'linux-veth-bridge':{layout:'rows',phases:[
  phase(1,'桥端口正常时 ping',[line(/^正常：rc=.+$/m)]),
  phase(2,'关闭 host-b 后 ping',[line(/^故障：rc=.+$/m)]),
  phase(3,'恢复 host-b 后 ping',[line(/^恢复：rc=.+$/m)])]},
 'linux-runc-life':{layout:'rows',phases:[
  phase(0,'create 后读取状态',[text('status')]),
  phase(1,'start 后读取状态',[text('status')]),
  phase(2,'退出后读取并删除',[capture('status',/^退出后 status=(.+)$/m),line(/^delete 后 state rc=.+$/m),line(/^独立 runtime list=.+$/m)])]},
 'linux-runtime-versions':{layout:'rows',phases:[
  phase(0,'分别读取二进制版本',[capture('runc',/^runc=([^；]+)；OCI spec=.+$/m),capture('OCI spec',/^runc=.+；OCI spec=(.+)$/m),text('containerd')]),
  phase(1,'用 ctr 查询两端版本',[capture('Client Version',/^Client Version: (.+)$/m),capture('Server Version',/^Server Version: (.+)$/m)])]},
 'linux-pids-count':{note:'附加线程加入、退出时，cgroup.procs 始终只有一行。',phases:[phase(0,'单进程等待',pids()),phase(1,'加 3 个线程',pids()),phase(2,'等待线程退出',pids())]},
 'linux-memory-kinds':{phases:[phase(0,'先读取基线',memory()),phase(1,'轻触 8 MiB 匿名映射',memory()),phase(2,'关闭匿名映射',memory()),phase(3,'写 8 MiB 文件并 fsync',memory())]},
 'linux-container-stack':{note:'桥端口关闭时请求超时，宿主视角的进程身份没有变化。',phases:[phase(4,'启动后请求',stack()),phase(5,'关闭桥端口',stack()),phase(6,'恢复桥端口',stack())]},
 'k8s-service-selector':{phases:[phase(0,'正常',selector()),phase(1,'selector 写错',selector()),phase(2,'改回来',selector())]},
 'k8s-service-targetport':{note:'available 一直为 2；端点 Ready 并没有保证目标端口正确。',phases:[phase(0,'先读 8080',port()),phase(1,'改成 80',port()),phase(2,'改回 8080',port())]},
 'k8s-readiness':{note:'web-a 失去就绪状态后，直连退出码仍为 0。',phases:[phase(0,'先读就绪状态',readiness()),phase(1,'移除 web-a 标记',readiness()),phase(2,'再移除 web-b 标记',readiness()),phase(4,'恢复后再次读取',readiness())]},
 'k8s-pending-selector':{layout:'rows',phases:[
  phase(0,'先读取 Pod',[json('phase'),json('bound',undefined,'已绑定节点')]),
  phase(1,'加不匹配的选择器重建',[json('phase'),json('bound',undefined,'已绑定节点'),json('condition.reason')]),
  phase(3,'移除选择器后重建',[json('phase'),json('bound',undefined,'已绑定节点')])]},
 'k8s-cri-task-cgroup':{layout:'rows',phases:[
  phase(0,'读取 CRI 容器与沙箱',[json('containerState'),json('sandboxState'),json('containerIDEqualsSandboxID',undefined,'容器与沙箱是否同一 ID')]),
  phase(1,'跟到节点 task 与 shim',[json('taskStatus'),json('taskPIDEqualsContainerPID'),json('shimArgumentMatchesSandboxID',undefined,'shim 参数匹配沙箱 ID')]),
  phase(2,'读取容器 cgroup 限额',[json('cpu.max',['cpu.max']),json('memory.max',['memory.max'],'内存上限（字节）'),json('pids.current',['pids.current'])])]},
 'k8s-rollout-stall':{layout:'rows',note:'三次请求退出码都是 0；发布是否完成要另看 Progressing。',phases:[phase(0,'先读健康发布',progress()),phase(2,'等待进度超时',progress()),phase(3,'改回原探针',progress())]}
};

function readJSON(data,path){
 let value=data,location='$';
 for(const key of path){
  if(typeof key==='object'){
   if(!Array.isArray(value))throw new Error('实测字段不是列表。');
   const indices=value.flatMap((entry,i)=>Object.entries(key).every(([k,v])=>entry[k]===v)?[i]:[]);
   if(indices.length!==1)throw new Error('实测字段未唯一匹配。');
   const i=indices[0];value=value[i];location+=`[${i}]`;
  }else{if(!value||!Object.hasOwn(value,key))throw new Error('实测字段缺失。');value=value[key];location+=`[${JSON.stringify(key)}]`}
 }
 if(!['string','number','boolean'].includes(typeof value))throw new Error('实测读数不是标量。');
 return {value:String(value),source:location};
}
function readField(output,field){
 if(field.kind==='json')return {...field,...readJSON(JSON.parse(output),field.path)};
 if(field.kind==='line'||field.kind==='capture'){
  const match=output.match(field.pattern);if(!match)throw new Error(`实测原文未匹配：${field.key}`);
  return {...field,value:field.kind==='line'?match[0]:match[1],source:match[0]};
 }
 const lines=output.split('\n').filter(line=>line.startsWith(field.key+'=')||line.startsWith(field.key+'≈'));
 if(lines.length!==1)throw new Error(`实测字段未唯一匹配：${field.key}`);
 const source=lines[0],raw=source.slice(field.key.length),value=raw.startsWith('≈')?raw:raw.slice(1);
 if(value.includes('='))throw new Error(`实测复合字段需要明确提取：${field.key}`);
 return {...field,value,source};
}
export function measurementReadings(observation){
 const spec=measurementSpecs[observation.id];if(!spec)throw new Error('实测缺少阶段说明。');
 return {...spec,phases:spec.phases.map(phase=>({...phase,fields:phase.fields.map(field=>readField(observation.steps[phase.step].output,field))}))};
}
