export const clone = value => structuredClone(value);
export const keyOf = o => `${o.kind}/${o.metadata.namespace || '_'}/${o.metadata.name}`;
export const clusterKinds = new Set(['Node','PersistentVolume','StorageClass','VolumeAttachment','PriorityClass','Namespace','FlowSchema','PriorityLevelConfiguration']);
export function object(kind, name, ns='default') {
  const versions={Deployment:'apps/v1',ReplicaSet:'apps/v1',DaemonSet:'apps/v1',StatefulSet:'apps/v1',NetworkPolicy:'networking.k8s.io/v1',EndpointSlice:'discovery.k8s.io/v1',StorageClass:'storage.k8s.io/v1',VolumeAttachment:'storage.k8s.io/v1',PriorityClass:'scheduling.k8s.io/v1',Job:'batch/v1',PodDisruptionBudget:'policy/v1',CronJob:'batch/v1',Ingress:'networking.k8s.io/v1',HorizontalPodAutoscaler:'autoscaling/v2',FlowSchema:'flowcontrol.apiserver.k8s.io/v1',PriorityLevelConfiguration:'flowcontrol.apiserver.k8s.io/v1'};
  return {apiVersion:versions[kind]||'v1',kind,metadata:{name,...clusterKinds.has(kind)?{}:{namespace:ns},labels:{},annotations:{}},spec:{},status:{}};
}
export function put(store,o) { store[keyOf(o)] = o; return o; }
export function ensure(store,kind,name,ns='default') { const o=object(kind,name,ns); return store[keyOf(o)] ||= o; }
export function find(store,kind,name,ns='default') { return store[`${kind}/${clusterKinds.has(kind)?'_':ns}/${name}`]; }
export function labels(s='') { return Object.fromEntries(s.split(',').filter(x=>x.includes('=')).map(x=>{const j=x.indexOf('=');return [x.slice(0,j),x.slice(j+1)];})); }
export function matches(o,selector='') {
  const terms=selector.match(/[^,]+\([^)]*\)|[^,]+/g)||[];
  return terms.every(raw=>{const s=raw.trim(),m=s.match(/^([^\s!=]+)\s+(notin|in)\s*\((.*)\)$/);if(m){const yes=m[3].split(',').map(x=>x.trim()).includes(o.metadata.labels?.[m[1]]);return m[2]==='in'?yes:!yes;}
    const n=s.match(/^(.+?)(!=|==|=)(.*)$/);if(n)return n[2]==='!='?o.metadata.labels?.[n[1]]!==n[3]:o.metadata.labels?.[n[1]]===n[3];return s[0]==='!'?!Object.hasOwn(o.metadata.labels||{},s.slice(1)):Object.hasOwn(o.metadata.labels||{},s);});
}
export function pathValues(value,path) {
  const steps=[];String(path).replace(/^\.?/,'').replace(/\\\./g,'\u0000').replace(/([^.[\]]+)|\[([^\]]+)\]/g,(_,p,index)=>{steps.push(p?p.replaceAll('\u0000','.'):index);return '';});
  let values=[value];for(const step of steps){
    if(step==='*')values=values.flatMap(v=>Array.isArray(v)?v:Object.values(v||{}));
    else if(step.startsWith('?(')){const m=step.match(/@\.([\w.]+)\s*==\s*["']([^"']*)["']/);values=values.flatMap(v=>(Array.isArray(v)?v:[]).filter(x=>m&&String(pathValues(x,m[1])[0])===m[2]));}
    else values=values.map(v=>v?.[step]).filter(v=>v!==undefined);
  }return values;
}
const valText = v => v===undefined?'':typeof v==='object'?JSON.stringify(v):String(v);
export function jsonpath(value,template) {
  function render(v,t){let result='',at=0;const re=/\{range\s+([^}]+)\}([\s\S]*?)\{end\}|\{([^}]+)\}/g;let m;
    while((m=re.exec(t))){result+=t.slice(at,m.index);if(m[1])result+=pathValues(v,m[1]).map(x=>render(x,m[2])).join('');else{const e=m[3];if(e.startsWith('"')||e.startsWith("'")){try{result+=JSON.parse(e);}catch{result+=e.slice(1,-1);}}else result+=pathValues(v,e).map(valText).join(' ');}at=re.lastIndex;}return result+t.slice(at);}
  return render(value,template);
}
export function table(rows){if(!rows.length)return '';const widths=rows[0].map((_,i)=>Math.max(...rows.map(r=>String(r[i]??'').length)));return rows.map(r=>r.map((v,i)=>i<r.length-1?String(v??'').padEnd(widths[i]+3):String(v??'')).join('')).join('\n');}
export function yaml(o,indent=0){const pad=' '.repeat(indent);if(o===null)return 'null';if(typeof o!=='object')return JSON.stringify(o);if(Array.isArray(o))return o.length?o.map(v=>pad+'- '+(typeof v==='object'?'\n'+yaml(v,indent+2):yaml(v))).join('\n'):'[]';return Object.entries(o).filter(([k])=>!k.startsWith('_')&&k!=='display').map(([k,v])=>pad+k+':'+(v&&typeof v==='object'&&Object.keys(v).length?'\n'+yaml(v,indent+2):' '+(v&&typeof v==='object'?Array.isArray(v)?'[]':'{}':yaml(v)))).join('\n');}
export function parseManifest(raw){
  try{return JSON.parse(raw);}catch{}
  const root={}, stack=[{indent:-1,value:root}];const lines=raw.split('\n').filter(x=>x.trim()&&!x.trim().startsWith('#')&&!/^---/.test(x));
  const scalar=s=>{s=s.trim();try{return JSON.parse(s);}catch{}if(s.startsWith('[')&&s.endsWith(']'))return s.slice(1,-1).trim()?s.slice(1,-1).split(',').map(item=>scalar(item)):[];if(s.startsWith('{')&&s.endsWith('}'))return Object.fromEntries(s.slice(1,-1).split(',').map(pair=>{const at=pair.indexOf(':');return [pair.slice(0,at).trim(),scalar(pair.slice(at+1))];}));if(s.startsWith("'")&&s.endsWith("'"))return s.slice(1,-1);if(s==='null'||s==='~')return null;if(s==='true')return true;if(s==='false')return false;if(/^\d+(\.\d+)?$/.test(s))return +s;return s;};
  for(let i=0;i<lines.length;i++){const line=lines[i],indent=line.search(/\S/),text=line.trim();while(stack.length>1&&(indent<stack.at(-1).indent||(indent===stack.at(-1).indent&&!(Array.isArray(stack.at(-1).value)&&text.startsWith('- ')))))stack.pop();let parent=stack.at(-1).value;
    if(text.startsWith('- ')){if(!Array.isArray(parent))throw new Error('YAML list indentation');const rest=text.slice(2);if(rest.startsWith('{')){parent.push(scalar(rest));continue;}const m=rest.match(/^([^:]+):\s*(.*)$/);if(m){const entry={};parent.push(entry);stack.push({indent,value:entry});if(m[2])entry[m[1]]=scalar(m[2]);else{const next=lines[i+1]||'',list=next.trim().startsWith('- ');entry[m[1]]=list?[]:{};stack.push({indent:list?next.search(/\S/):indent+2,value:entry[m[1]]});}}else parent.push(scalar(rest));continue;}
    const m=text.match(/^([^:]+):\s*(.*)$/);if(!m)throw new Error('invalid YAML');const key=m[1].replace(/^["']|["']$/g,'');if(m[2])parent[key]=scalar(m[2]);else{const next=lines[i+1]||'',list=next.trim().startsWith('- ')&&next.search(/\S/)>=indent;parent[key]=list?[]:{};stack.push({indent:list?next.search(/\S/):indent,value:parent[key]});}
  }return root;
}
export function merge(target,patch,strategic=false) {
  if(patch===null)return null;if(Array.isArray(patch)){if(strategic&&patch.every(x=>x&&typeof x==='object'&&x.name)){const a=Array.isArray(target)?clone(target):[];for(const item of patch){const i=a.findIndex(x=>x.name===item.name);if(i<0)a.push(clone(item));else a[i]=merge(a[i],item,true);}return a;}return clone(patch);}
  if(typeof patch!=='object')return patch;const result=target&&typeof target==='object'&&!Array.isArray(target)?clone(target):{};
  for(const [k,v]of Object.entries(patch)){if(['__proto__','constructor','prototype'].includes(k))throw new Error('invalid property');if(v===null)delete result[k];else result[k]=merge(result[k],v,strategic);}return result;
}
export function jsonPatch(target,operations){const result=clone(target);for(const op of operations){const path=op.path.split('/').slice(1).map(x=>x.replaceAll('~1','/').replaceAll('~0','~'));if(path.some(k=>['__proto__','prototype','constructor'].includes(k)))throw new Error('invalid patch path');let p=result;for(const k of path.slice(0,-1)){if(!p||!(k in p))throw new Error('patch path does not exist');p=p[k];}const k=path.at(-1);if(op.op==='remove'){if(!Object.hasOwn(p,k))throw new Error('patch path does not exist');if(Array.isArray(p))p.splice(+k,1);else delete p[k];}else if(['add','replace','test'].includes(op.op)){if(op.op==='test'){if(JSON.stringify(p[k])!==JSON.stringify(op.value))throw new Error('patch test failed');}else if(Array.isArray(p)&&op.op==='add'){p.splice(k==='-'?p.length:+k,0,clone(op.value));}else{if(op.op==='replace'&&!Object.hasOwn(p,k))throw new Error('patch path does not exist');p[k]=clone(op.value);}}else throw new Error('unsupported JSON patch operation');}return result;}

