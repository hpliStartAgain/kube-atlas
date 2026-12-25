import {collectShapeRecoveries} from './helpers/shape-recoveries.mjs';
import {artifacts} from './helpers/artifacts.mjs';
import assert from 'node:assert/strict';import {createWorld,exec,health} from '../web/sim/index.js';
let checks=0;const neg=async(id,lines)=>{const s=(await import('../web/sim/cases/'+id+'.js')).default,w=createWorld(id,s);for(const line of lines)exec(w,s,line);assert.equal(health(w,s).ok,false,id+': '+lines.join(';'));checks++;};
for(const cpu of [5,8,32,64,128])await neg('pending-fit',[`kubectl set resources deploy/report-worker -n batch --requests=cpu=${cpu},memory=640Mi --limits=cpu=${cpu},memory=1Gi`]);
for(const memory of ['20Gi','32Gi','64Gi','128Gi','1Ti'])await neg('pending-fit',[`kubectl set resources deploy/report-worker -n batch --requests=memory=${memory} --limits=memory=${memory}`]);
for(const n of [30,40,50,60,100])await neg('pending-fit',['kubectl set resources deploy/report-worker -n batch --requests=cpu=1,memory=640Mi --limits=cpu=2,memory=1Gi',`kubectl scale deploy/report-worker -n batch --replicas=${n}`]);
for(const command of ['kubectl delete netpol/default-deny-egress -n shop','kubectl delete netpol/allow-cart-to-redis -n shop','kubectl rollout restart deploy/cart -n shop'])await neg('policy-deny',[command]);
for(const [selector,ports,to]of [[{matchLabels:{app:'not-cart'}},[{protocol:'UDP',port:53},{protocol:'TCP',port:53}],undefined],[{},[{protocol:'TCP',port:53}],undefined],[{},[{protocol:'UDP',port:53}],undefined],[{},[{protocol:'SCTP',port:53}],undefined],[{},[{protocol:'TCP',port:54},{protocol:'UDP',port:54}],undefined],[{},[{protocol:'TCP',port:53},{protocol:'UDP',port:53}],[{podSelector:{matchLabels:{app:'wrong'}}}]]])await neg('policy-deny',[`kubectl apply -f - <<EOF\n${JSON.stringify({kind:'NetworkPolicy',metadata:{name:'test',namespace:'shop'},spec:{podSelector:selector,policyTypes:['Egress'],egress:[{ports,...to?{to}:{}}]}})}\nEOF`]);
for(const [id,line]of [['rollout-stuck','kubectl rollout restart deploy/web -n shop'],['probe-loop','kubectl set resources deploy/orders-api -n shop --limits=memory=2Gi'],['pull-fail','kubectl rollout restart deploy/report-api -n report'],['mount-fail','kubectl scale deploy/wiki -n wiki --replicas=2'],['disk-pressure','crictl rmi --prune'],['dns-delay','kubectl scale deploy/coredns -n kube-system --replicas=6'],['service-selector',`kubectl patch svc/atlas-web -n atlas-lab -p '{"spec":{"ports":[{"port":80,"targetPort":80}]}}'`]])await neg(id,[line]);
assert.ok(checks>=30);console.log(JSON.stringify({negativeAssertions:checks}));
const {default:fs}=await import('node:fs');const {copyWorld}=await import('../web/sim/validation.js');const {object,put}=await import('../web/sim/objects.js');
const directory=new URL('../web/sim/cases/',import.meta.url);const {shapeRecoveries,shapePatches,shapeFailures}=await collectShapeRecoveries();
{
 const s=(await import('../web/sim/cases/priority-chain.js')).default,w=createWorld(s.id,s),before=JSON.stringify(w),real=s.reconcile;s.reconcile=world=>{real(world);throw new TypeError('internal details');};const result=exec(w,s,'kubectl scale deploy/ingester -n tenant-b --replicas=0');s.reconcile=real;assert.equal(result.code,1);assert.equal(JSON.stringify(w),before,'final convergence failure restores all world fields');assert.ok(!result.out.includes('internal details'));assert.equal(exec(w,s,'kubectl get pods -A').code,0);
}
console.log(JSON.stringify({negativeAssertions:checks,shapePatches,shapeFailures,shapeCases:fs.readdirSync(directory).length}));
{
 const s=(await import('../web/sim/cases/api-storm.js')).default;
 for(const command of ['kubectl --context=breakglass -n observability delete daemonset node-telemetry --wait=false','kubectl label node/node-0001 rollback=yes --overwrite']){const w=createWorld(s.id,s),before=JSON.stringify(w),real=s.reconcile;s.reconcile=world=>{real(world);throw new TypeError('private controller exception');};const result=exec(w,s,command);s.reconcile=real;assert.equal(result.code,1);assert.equal(JSON.stringify(w),before,'API storm rollback preserves the complete world');assert.equal(exec(w,s,'kubectl get pods -A').code,0);}
}

{
 const s=(await import('../web/sim/cases/priority-chain.js')).default,w=createWorld(s.id,s),before=copyWorld(w),real=s.reconcile;s.reconcile=()=>{throw new TypeError('final convergence failure');};const r=exec(w,s,`kubectl patch node/node-04 -p '{}'`);s.reconcile=real;assert.equal(r.code,1);assert.deepEqual(w,before);assert.equal(exec(w,s,'kubectl get pods -A').code,0);
 const {preemptToFit}=await import('../web/sim/preemption.js');assert.equal(preemptToFit(w,Object.values(w.objects).find(o=>o.kind==='Pod'),[{metadata:{name:'missing'},status:{}}],new Map(),[],()=>0),null);
}

{
 const s=(await import('../web/sim/cases/priority-chain.js')).default,w=createWorld(s.id,s);Object.defineProperty(w,'queryCopyGuard',{enumerable:true,get(){throw new Error('query copied unrelated world state');}});assert.equal(exec(w,s,'kubectl get pods -A').code,0);assert.equal(exec(w,s,'kubectl get pods -n metrics -l note=patch').code,0);
}

fs.writeFileSync(artifacts+'/engine-shape-recoveries.json',JSON.stringify(shapeRecoveries,null,2)+'\n');
