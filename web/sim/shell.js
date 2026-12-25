// A bounded shell grammar; input is data and never reaches eval or a host shell.
export function tokens(source) {
  const out = []; let word = '', active = false, quote = '', depth = 0;
  const push = () => { if (active) out.push(word); word = ''; active = false; };
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (quote) {
      if (c === quote) quote = '';
      else if (c === '\\' && quote === '"' && /["\\$]/.test(source[i + 1] || '')) word += source[++i];
      else word += c;
      continue;
    }
    if (c === '\\') { active = true; word += source[++i] || ''; continue; }
    if (c === '"' || c === "'") { quote = c; active = true; continue; }
    if (c === '$' && source[i + 1] === '(') { depth++; word += '$('; i++; active = true; continue; }
    if (depth) { word += c; if (c === '(') depth++; if (c === ')') depth--; continue; }
    if (c === '#' && !active) { while (i < source.length && source[i] !== '\n') i++; push(); out.push(';'); continue; }
    if ('|;&\n'.includes(c)) {
      push(); let op = c === '\n' ? ';' : c;
      if (source[i + 1] === c && (c === '&' || c === '|')) { op += c; i++; }
      out.push(op); continue;
    }
    if (/\s/.test(c)) { push(); continue; }
    word += c; active = true;
  }
  if (quote || depth) throw new Error('syntax error: unterminated quote or substitution');
  push(); return out;
}

export const aliases = {quota:'ResourceQuota',resourcequota:'ResourceQuota',resourcequotas:'ResourceQuota',limitrange:'LimitRange',limitranges:'LimitRange',
  po:'Pod',pod:'Pod',pods:'Pod',svc:'Service',service:'Service',services:'Service',ep:'Endpoints',endpoints:'Endpoints',
  endpointslice:'EndpointSlice',endpointslices:'EndpointSlice',deploy:'Deployment',deployment:'Deployment',deployments:'Deployment',
  rs:'ReplicaSet',replicaset:'ReplicaSet',replicasets:'ReplicaSet',ds:'DaemonSet',daemonset:'DaemonSet',daemonsets:'DaemonSet',
  no:'Node',node:'Node',nodes:'Node',cm:'ConfigMap',configmap:'ConfigMap',configmaps:'ConfigMap',
  netpol:'NetworkPolicy',networkpolicy:'NetworkPolicy',networkpolicies:'NetworkPolicy',pvc:'PersistentVolumeClaim',persistentvolumeclaim:'PersistentVolumeClaim',persistentvolumeclaims:'PersistentVolumeClaim',
  pv:'PersistentVolume',persistentvolume:'PersistentVolume',persistentvolumes:'PersistentVolume',sc:'StorageClass',storageclass:'StorageClass',storageclasses:'StorageClass',
  va:'VolumeAttachment',volumeattachment:'VolumeAttachment',volumeattachments:'VolumeAttachment',pc:'PriorityClass',priorityclass:'PriorityClass',priorityclasses:'PriorityClass',
  events:'Event',event:'Event',ev:'Event',ns:'Namespace',namespace:'Namespace',namespaces:'Namespace',job:'Job',jobs:'Job',pdb:'PodDisruptionBudget',poddisruptionbudget:'PodDisruptionBudget'
  ,hpa:'HorizontalPodAutoscaler',horizontalpodautoscaler:'HorizontalPodAutoscaler',horizontalpodautoscalers:'HorizontalPodAutoscaler',flowschema:'FlowSchema',flowschemas:'FlowSchema',prioritylevelconfiguration:'PriorityLevelConfiguration',prioritylevelconfigurations:'PriorityLevelConfiguration',cj:'CronJob',cronjob:'CronJob',cronjobs:'CronJob',ing:'Ingress',ingress:'Ingress',ingresses:'Ingress',poddisruptionbudgets:'PodDisruptionBudget'
  ,sts:'StatefulSet',statefulset:'StatefulSet',statefulsets:'StatefulSet',endpoint:'Endpoints'
};
export const kindOf = value => aliases[String(value || '').toLowerCase().split('.')[0]] || value;
const need = new Set(['-n','--namespace','-o','--output','-l','--selector','-L','--label-columns','--field-selector','--sort-by','-p','--patch','--type','-f','--filename','--replicas','--limits','--requests','--context','--request-timeout','--timeout','--since','--since-time','--tail','-c','--container','--raw','--patch-file','--resource-version','--field-manager','--min-available','--dry-run','--to-revision','--from-literal']);
const names = {'--namespace':'-n','--output':'-o','--selector':'-l','--patch':'-p','--filename':'-f','--all-namespaces':'-A','--watch':'-w','--label-columns':'-L'};
export function parse(argv) {
  const flags = {}, pos = []; let inner = [];
  for (let i = 1; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--') { inner = argv.slice(i + 1); break; }
    if (token.startsWith('-')) {
      let [k, ...rest] = token.split('='); let v = rest.length ? rest.join('=') : undefined;
      if (/^-[nolpL].+/.test(k) && !k.startsWith('--')) { v = k.slice(2); k = k.slice(0, 2); }
      if (v === undefined && need.has(k)) v = argv[++i] ?? '';
      const value=v===undefined?true:v;if(k==='--from-literal')flags[k]=[...(flags[k]||[]),value];else flags[names[k] || k]=value;
    } else pos.push(token);
  }
  const verb = pos.shift() || ''; let resource = pos[0] || '', objectNames = pos.slice(1);
  if (resource.includes('/')) { const j = resource.indexOf('/'); objectNames = [resource.slice(j + 1), ...objectNames]; resource = resource.slice(0,j); }
  return {argv,verb,resource,kind:kindOf(resource),names:objectNames,flags,ns:flags['-n'] || 'default',inner,pos};
}
export function signature(line) {
  try {
    const a = tokens(line).filter((x,i,all) => x !== ';' || (i && all[i-1] !== ';'));
    if(!a.some(x=>x!==';'))return line.trim();
    if (a[0] === 'kubectl' && !a.some(x => [';','|','&&','||'].includes(x))) {
      const p = parse(a); return JSON.stringify([p.verb,p.kind,p.names,Object.entries(p.flags).filter(([k]) => !['-w','--request-timeout','--timeout'].includes(k)).sort(),p.inner]);
    }
    return JSON.stringify(a.filter(x => x !== ';' || x !== a.at(-1)));
  } catch { return line.trim(); }
}

export function safeRegex(pattern,input='',flags=''){
 const raw=String(pattern),clean=raw.replace(/\\./g,'x').replace(/\[[^\]]*\]/g,'x'),unbounded=(clean.match(/[+*]|\{\d+,\}/g)||[]).length,longest=Math.max(0,...String(input).split('\n').map(l=>l.length));
 if(raw.length>250||/\\[1-9]/.test(raw)||/\([^)]*[+*{][^)]*\)[+*{]/.test(clean)||unbounded>5||unbounded>2&&Math.pow(Math.max(2,longest),unbounded)>2000000)throw new Error('这个表达式太复杂，演练里不跑');
 return new RegExp(raw,flags);
}
export function filterPipe(input, argv) {
  const [cmd,...args] = argv, lines = input.replace(/\n$/,'').split('\n');
  if (cmd === 'cat') return input;
  if (cmd === 'head' || cmd === 'tail') { const n = +(args.find(x => /^\d+$/.test(x)) || args.find(x => /^-\d+$/.test(x))?.slice(1) || 10); return (cmd === 'head' ? lines.slice(0,n) : lines.slice(-n)).join('\n'); }
  if (cmd === 'wc') return args.includes('-c') ? String(input.length) : args.includes('-w') ? String(input.trim().split(/\s+/).length) : String(input ? lines.length : 0);
  if (cmd === 'grep') {
    const opts = args.filter(x => x.startsWith('-')).join(''); const pattern = args.find((x,i) => !x.startsWith('-')&&!['-A','-B','-C'].includes(args[i-1])) || '';
    const re=opts.includes('F')?null:safeRegex(pattern,input,opts.includes('i')?'i':'');
    const match=s=>opts.includes('F')?s.includes(pattern):re.test(s);
    const indexes=lines.map((s,i)=>opts.includes('v')?!match(s)?i:-1:match(s)?i:-1).filter(i=>i>=0);const after=+(args.join(' ').match(/-A\s*(\d+)/)?.[1]||0),before=+(args.join(' ').match(/-B\s*(\d+)/)?.[1]||0),context=+(args.join(' ').match(/-C\s*(\d+)/)?.[1]||0);const picked=new Set();for(const i of indexes)for(let j=Math.max(0,i-Math.max(before,context));j<=Math.min(lines.length-1,i+Math.max(after,context));j++)picked.add(j);const found=[...picked].sort((a,b)=>a-b).map(i=>lines[i]);
    if (opts.includes('c')) return String(found.length);
    if (opts.includes('q')) return '';
    if (opts.includes('o') && re) return found.flatMap(s => s.match(safeRegex(re.source,input,re.flags+'g')) || []).join('\n');
    return found.join('\n');
  }
  if (cmd === 'sort') { const n = args.join('').includes('n'), reverse = args.join('').includes('r'), k = +(args.join(' ').match(/-[a-zA-Z]*k\s*(\d+)/)?.[1] || 1)-1; return lines.slice().sort((a,b) => {const x=a.trim().split(/\s+/)[k]||'', y=b.trim().split(/\s+/)[k]||'';return (n ? (parseFloat(x)||0)-(parseFloat(y)||0) : x.localeCompare(y,'en'))*(reverse?-1:1);}).join('\n'); }
  if (cmd === 'uniq') { const counts = []; for (const s of lines) {if (counts.at(-1)?.[1]===s) counts.at(-1)[0]++; else counts.push([1,s]);} return counts.map(([n,s])=>args.includes('-c')?`${n} ${s}`:s).join('\n'); }
  if (cmd === 'awk') {
    const program = args.find(x=>x.includes('{')) || '', delimiter = args.includes('-F') ? args[args.indexOf('-F')+1] : args.find(x=>x.startsWith('-F'))?.slice(2);
    const fields = [...program.matchAll(/\$(\d+|NF)/g)].map(x=>x[1]);
    const pattern=program.match(/^\/([^/]+)\//)?.[1],condition=pattern?safeRegex(pattern,input):null;const rows=lines.filter(s=>!condition||condition.test(s)).filter((s,i)=>!program.includes('NR>1')||i>0).filter((s,i)=>!program.includes('NR==1')||i===0).filter(s=>{const m=program.match(/\$(\d+)\s*==\s*["']([^"']+)["']/);return !m||s.trim().split(/\s+/)[+m[1]-1]===m[2];});
    const sum=program.match(/\w+\s*\+=\s*\$(\d+)/);if(sum)return String(rows.reduce((n,s)=>n+(parseFloat(s.trim().split(/\s+/)[+sum[1]-1])||0),0));
    const print=program.match(/print\s+([^}]+)/)?.[1]||'',printed=[...print.matchAll(/\$(\d+|NF)/g)].map(x=>x[1]);
    return rows.map(s=>{const f=s.trim().split(delimiter?safeRegex(delimiter,input):/\s+/);return printed.length?printed.map(n=>n==='0'?s:f[n==='NF'?f.length-1:+n-1]||'').join(' '):s;}).join('\n');
  }
  if (cmd === 'sed') {
    const expr = args.find(x=>!x.startsWith('-'))||'';
    if (/^\d+(,\d+)?p$/.test(expr)) {const [a,b]=expr.replace('p','').split(',').map(Number);return lines.slice(a-1,b||a).join('\n');}
    const single=expr.match(/^\/([^/]+)\/p$/);if(single){const re=safeRegex(single[1],input);return lines.filter(l=>re.test(l)).join('\n');}
    const clauses = expr.split(';'), found = new Set();
    for(const clause of clauses){const m=clause.match(/^\/([^/]+)\/,(?:\/([^/]+)\/|\$)p$/);if(m){let on=false;for(let i=0;i<lines.length;i++){if(safeRegex(m[1],input).test(lines[i]))on=true;if(on)found.add(i);if(on&&m[2]&&safeRegex(m[2],input).test(lines[i]))on=false;}}}
    if(found.size)return lines.filter((_,i)=>found.has(i)).join('\n');
    if(expr==='1p;$p')return [lines[0],lines.at(-1)].join('\n');
    return input;
  }
  if (cmd === 'jq') {
    const obj = JSON.parse(input), q = args.find(x=>!x.startsWith('-')) || '.';
    const test=q.match(/test\(("(?:[^"\\]|\\.)*")\)/);if(test){const pattern=JSON.parse(test[1]),re=safeRegex(pattern,input);return String(re.test(typeof obj==='string'?obj:JSON.stringify(obj)));}
    if(q.includes('keys'))return JSON.stringify(Object.keys(obj.data||obj).sort(),null,2);
    if(q==='.')return JSON.stringify(obj,null,2);
    if(/^\{[\w, ]+\}$/.test(q))return JSON.stringify(Object.fromEntries(q.slice(1,-1).split(',').map(k=>[k.trim(),obj[k.trim()]])),null,2);
    const steps=[];q.replace(/([a-zA-Z_][\w-]*)|\[(\d*)\]/g,(_,name,index)=>{steps.push(name||index||'*');return '';});let values=[obj];for(const step of steps)values=step==='*'?values.flatMap(v=>Array.isArray(v)?v:[]):values.map(v=>v?.[step]).filter(v=>v!==undefined);
    if(!values.length)return 'null';return values.map(val=>args.includes('-r')&&typeof val==='string'?val:JSON.stringify(val,null,2)).join('\n');
  }
  throw new Error(`unsupported pipe: ${cmd}`);
}
