"""Rebuild independently loaded scene fixtures from the pinned public content baseline."""
import json
import pathlib
import subprocess
import runpy
import re
inventory = runpy.run_path(str(pathlib.Path(__file__).with_name('sim-inventory.py')))['inventory']
ROOT = pathlib.Path(__file__).resolve().parents[1]
BASE = '5a26196'
def obj(kind,name,ns=None,**fields):
    return dict(kind=kind,metadata=dict(name=name,**({'namespace':ns} if ns else {})),**fields)
def dep(name,ns,**spec): return obj('Deployment',name,ns,spec=spec)
def container(name,**fields): return dict(template=dict(spec=dict(containers=[dict(name=name,**fields)])))
def config(ns,name,metric,replicas=3,**extra):return dict(namespace=ns,workload=name,metric=metric,replicas=replicas,**extra)
C={}
C['service-selector']=config('atlas-lab',None,['首页请求成功率','%',0,100])
C['api-storm']=config('shop','checkout',['Pod LIST 速率',' 次/s',20.8,0.3],before=[obj('DaemonSet','node-telemetry','observability',spec={'template':{'spec':{'containers':[{'name':'node-telemetry','image':'node-telemetry:0.9.0'}]}}}),dep('coredns','kube-system',replicas=2)],host={'apiDown':False},worse=37.2)
C['cni-fail']=config('report','report-worker',['队列积压',' 个',1840,37],replicas=10,host={'orphans':52,'liveLeasesLost':False},worse=2200)
C['cpu-latency']=config('search','search-api',['请求 p99',' s',1.91,0.042],host={'kernelFixed':False},before=[dep('search-api','search',**container('search-api',resources={'limits':{'cpu':'2','memory':'2Gi'},'requests':{'cpu':'500m','memory':'1536Mi'}}))])
C['cri-timeout']=config('report','report-api',['导出 p95',' s',3.812,0.917],replicas=1,host={'settled':False,'runtimeDown':False,'removedInFlight':False},worse=8)
C['disk-pressure']=config('render','pdf-render',['节点磁盘使用率','%',92,25],replicas=1,version='3.4.0',before=[dep('pdf-render','render',**container('pdf-render',resources={'requests':{},'limits':{}})),obj('Node','node-r2',spec={'taints':[{'key':'node.kubernetes.io/disk-pressure','effect':'NoSchedule'}]},status={'conditions':[{'type':'Ready','status':'True'},{'type':'DiskPressure','status':'True'}]})],worse=98)
C['dns-delay']=config('shop','cart',['名称解析长尾',' s',5.006103,0.001954],before=[dep('coredns','kube-system',replicas=2)])
C['missing-rule']=config('default',None,['可用节点',' 台',3,6],host={'foreignKept':False,'rulesRestored':False,'nodesTerminated':False},worse=0)
C['mount-fail']=config('wiki','wiki',['附件上传 HTTP','',500,201],replicas=1,version='2.12.0',before=[dep('wiki','wiki',strategy={'type':'RollingUpdate','rollingUpdate':{'maxSurge':'25%','maxUnavailable':'25%'}}),obj('VolumeAttachment','csi-wiki',spec={'nodeName':'node-a','source':{'persistentVolumeName':'pvc-5e2a9d71-0c4b-4f83-a6e1-7b9d3c2f8e40'}},status={'attached':True})],after=[dep('wiki','wiki',strategy={'type':'Recreate'}),obj('VolumeAttachment','csi-wiki',spec={'nodeName':'node-c','source':{'persistentVolumeName':'pvc-5e2a9d71-0c4b-4f83-a6e1-7b9d3c2f8e40'}},status={'attached':True})])
C['oom-restart']=config('media','imgworker',['任务队列',' 个',5230,40],before=[obj('ConfigMap','imgworker-config','media',data={'WORKER_CONCURRENCY':'8'}),dep('imgworker','media',**container('imgworker',resources={'limits':{'memory':'512Mi'},'requests':{'memory':'256Mi'}})),obj('Pod','imgworker-7c4b9d8f5-hn4x7','media',status={'containerStatuses':[{'name':'imgworker','ready':True,'restartCount':74,'lastState':{'terminated':{'reason':'OOMKilled','exitCode':137}}}]})],after=[obj('ConfigMap','imgworker-config','media',data={'WORKER_CONCURRENCY':'4'})],host={'configReloaded':False})
C['pending-fit']=config('batch','report-worker',['待处理任务',' 个',1840,12],replicas=4,before=[dep('report-worker','batch',**container('report-worker',resources={'limits':{'memory':'6Gi'},'requests':{'cpu':'250m','memory':'6Gi'}}))],after=[dep('report-worker','batch',**container('report-worker',resources={'limits':{'memory':'1Gi'},'requests':{'cpu':'250m','memory':'640Mi'}}))])
C['policy-deny']=config('shop','cart',['加购请求耗时',' s',10.021,0.087],before=[obj('NetworkPolicy','default-deny-egress','shop',spec={'podSelector':{},'policyTypes':['Egress'],'egress':[]}),obj('NetworkPolicy','allow-cart-to-redis','shop',spec={'podSelector':{'matchLabels':{'app':'cart'}},'policyTypes':['Egress'],'egress':[{'to':[{'podSelector':{'matchLabels':{'app':'redis'}}}],'ports':[{'protocol':'TCP','port':6379}]}]}),dep('toolbox','tools',replicas=1)])
C['priority-chain']=config('metrics','ingester',['写入成功率','%',20,100],replicas=9,before=[dep('ingester','tenant-b',replicas=2),dep('ingest-gw','metrics',replicas=3)],host={'capacityAdded':False},worse=0,after=[dep('ingester','tenant-b',replicas=0)])
probe={'failureThreshold':3,'httpGet':{'path':'/healthz','port':8080,'scheme':'HTTP'},'initialDelaySeconds':10,'periodSeconds':5,'successThreshold':1,'timeoutSeconds':1}
startup={'failureThreshold':24,'httpGet':{'path':'/healthz','port':8080,'scheme':'HTTP'},'periodSeconds':5,'successThreshold':1,'timeoutSeconds':1}
C['probe-loop']=config('shop','orders-api',['订单请求成功率','%',0,100],version='3.8.0',before=[dep('orders-api','shop',strategy={'type':'Recreate'},**container('orders-api',livenessProbe=probe))],after=[dep('orders-api','shop',**container('orders-api',livenessProbe=probe,startupProbe=startup))])
C['pull-fail']=config('report','report-api',['导出请求耗时',' s',30.004,4.812],replicas=4,version='2.3.1',before=[dep('report-api','report',**container('report-api',imagePullPolicy='IfNotPresent'))],after=[dep('report-api','report',template={'spec':{'nodeSelector':{'kubernetes.io/arch':'amd64'}}})])
oldpv='pvc-3c1e7a92-5b4d-4f0e-9a61-d2b8c7e04f15'; newpv='pvc-8b7d2f40-1e6c-4a93-b5d7-0c9e3a6f21d8'
def pv(name,zone):return obj('PersistentVolume',name,spec={'nodeAffinity':{'required':{'nodeSelectorTerms':[{'matchExpressions':[{'key':'topology.kubernetes.io/zone','operator':'In','values':[zone]}]}]}},'capacity':{'storage':'20Gi'}})
C['pvc-pending']=config('cache','report-cache',['汇总页耗时',' s',7.926,0.412],replicas=1,before=[dep('report-cache','cache',template={'spec':{'nodeSelector':{'pool':'batch'}}}),pv(oldpv,'zone-a')],after=[dep('report-cache','cache',template={'spec':{'nodeSelector':{'pool':'batch'}}}),pv(newpv,'zone-b')])
C['rollout-stuck']=config('shop','web',['促销页 HTTP','',404,200],replicas=4,version='1.8.0',before=[dep('web','shop',strategy={'type':'RollingUpdate','rollingUpdate':{'maxSurge':'25%','maxUnavailable':0}},**container('web',readinessProbe={'httpGet':{'path':'/ready','port':8080},'periodSeconds':5,'failureThreshold':3})),obj('ConfigMap','web-config','shop',data={'app.yaml':'port: 8080','log.yaml':'level: info'})],after=[obj('ConfigMap','web-config','shop',data={'app.yaml':'port: 8080','features.yaml':'winterPromo: true','log.yaml':'level: info'})],worse=503)
E={
'service-selector':{'pods':['app(?:=|[\\s\\S]*?:\\s*\"?)web','Running'], 'svc':['(?:selector|Selector)','(?:api|web)'],'slice':['(?:ENDPOINTS|endpoints|198\\.51\\.100)','(?:<unset>|198\\.51\\.100)'],'direct':['atlas-web-a','atlas-web-b'],'request':['(?:atlas-web-b|curl: \\(7\\))']},
'oom-restart':{'describe':['(?:OOMKilled|Last State:[ \\t]*<none>|lastState)','(?:512Mi|536870912)'],'config':['(?:WORKER_CONCURRENCY|^8$|^4$|^8\\n|^4\\n)'],'pods':['imgworker','(?:Running|phase)'],'memevents':['oom','(?:74|0)'],'top':['imgworker','(?:371Mi|255Mi|MEMORY)']},
'probe-loop':{'describe':['(?:Liveness|Startup|lastState)','(?:143|Restart Count|restartCount)'],'logs-prev':['(?:SIGTERM|cache ready)','(?:preloading|listening)'],'probe-spec':['liveness','(?:startup|startupProbe)']},
'rollout-stuck':{'cond':['Available','Progressing'],'cm':['app.yaml','log.yaml'],'newpod':['(?:Readiness|Started)']},
'pending-fit':{'describe':['(?:Insufficient memory|Successfully assigned)'],'spec':['(?:6Gi|640Mi)','(?:limits|requests)']},
'policy-deny':{'dns':['(?:timed out|203.0.113.57)'],'policy':['6379','(?:redis|Redis)']},
}
CLOCK={
 'service-selector':(15*3600+36*60,15*3600+20*60),
 'api-storm':(15*3600+24*60,15*3600+8*60),
 'cni-fail':(14*3600+24*60,14*3600+10*60),
 'cpu-latency':(14*3600+10*60,None),
 'cri-timeout':(10*3600+5*60,10*3600+4*60+11),
 'disk-pressure':(10*3600+36*60,-4*86400),
 'dns-delay':(11*3600+38*60,11*3600),
 'missing-rule':(6*3600+35*60,6*3600+18*60),
 'mount-fail':(20*3600+37*60,20*3600+15*60),
 'oom-restart':(10*3600+5*60,-2*86400+18*3600+20*60),
 'pending-fit':(1*3600+14*60,1*3600),
 'policy-deny':(10*3600+49*60,10*3600+5*60),
 'priority-chain':(10*3600+14*60,10*3600+3*60),
 'probe-loop':(16*3600+41*60+12,16*3600+32*60),
 'pull-fail':(9*3600+41*60,9*3600+30*60),
 'pvc-pending':(14*3600+5*60,13*3600+40*60),
 'rollout-stuck':(15*3600+20*60,15*3600+2*60),
}
RECOVERY={'service-selector':180,'api-storm':1020,'cni-fail':180,'cpu-latency':12600,'cri-timeout':95,'disk-pressure':4560,'dns-delay':2580,'missing-rule':0,'mount-fail':300,'oom-restart':9360,'pending-fit':2280,'policy-deny':360,'priority-chain':1620,'probe-loop':710,'pull-fail':1060,'pvc-pending':0,'rollout-stuck':360}
for id,c in C.items():
 c['recoverySeconds']=RECOVERY[id]
 t,fault=CLOCK[id]; c['clock']={'t':t,'tz':'UTC' if id=='missing-rule' else 'Asia/Shanghai'}
 if id in ['missing-rule','oom-restart','disk-pressure','api-storm','cpu-latency','cri-timeout','probe-loop']:c['clock']['date']='2023-03-08' if id=='missing-rule' else '2026-12-15'
 normal=c['metric'][3];bad=c['metric'][2]
 if fault is None:fault=t-600
 history=[[fault-600,normal],[fault-1,normal],[fault,bad],[t,bad]]
 if id in ['disk-pressure','oom-restart','cpu-latency']:history=[[fault-600,normal],[fault,normal],[int((fault+t)/2),(normal+bad)/2],[t,bad]]
 c['history']=[[point[0],point[1],i<2] for i,point in enumerate(history)];c['derived']='故障前的读数借用修复后的值，中间过程没有采样。'
 if id in ['disk-pressure','oom-restart','cpu-latency']:c['derived']+=' 曲线中间的数值按前后读数推算。'
 if id=='cpu-latency':c['derived']+=' 原稿未给迁移时刻，故障前 10 分钟仅作相对位置示意。'
for id,cfg in C.items():
    raw=subprocess.check_output(['git','show',f'{BASE}:content/incidents/{id}.json'],cwd=ROOT,text=True)
    d=json.loads(raw)
    if id=='disk-pressure':
        for probe in d['probes']:
            if probe['id']=='stats':probe['before']=re.sub(r'^(5d1f8a3c7e92b\s+pdf-render\s+\S+\s+\S+\s+)\S+',lambda match:match[1]+'140.9GB',probe['before'],flags=re.M)
    probes=[{k:p[k] for k in ['id','command','afterCommand','before','after'] if k in p} for p in d['probes']]
    data=dict(id=id,evidence=E.get(id,{}),inventory=inventory(id),recovered=inventory(id,True),config=cfg,probes=probes,legacy=[{k:f[k] for k in ['command','correct']} for f in d['fixes']],verify=d['verify'],required=d['required'])
    output="import {makeScenario} from '../scenario.js';\nexport default makeScenario("+json.dumps(data,ensure_ascii=False,separators=(',',':'))+");\n"
    (ROOT/'web/sim/cases'/f'{id}.js').write_text(output)
print(f'Generated {len(C)} scenarios from {BASE}.')
