"""Explicit scene inventories. No shell command is parsed to construct cluster objects."""
import copy

def resource(kind,name,ns=None,spec=None,status=None,labels=None,**extra):
    return {'apiVersion':'apps/v1' if kind in ['Deployment','ReplicaSet','DaemonSet','StatefulSet'] else 'v1','kind':kind,'metadata':{'name':name,'labels':labels or {},'annotations':{},**({'namespace':ns} if ns else {})},'spec':spec or {},'status':status or {},**extra}
def node(name,arch='amd64',zone=None,pool='general',ready='True',version='v1.31.4',age='96d'):
    return resource('Node',name,labels={'kubernetes.io/arch':arch,'pool':pool,**({'topology.kubernetes.io/zone':zone} if zone else {})},status={'conditions':[{'type':'Ready','status':ready}],'nodeInfo':{'architecture':arch,'kubeletVersion':version},'allocatable':{'cpu':'4','memory':'15776596Ki','pods':'110'}},_age=age,_usage={'cpu':'400m','memory':'6000Mi'})
def pod(name,ns,app,ip=None,nodeName=None,state='Running',ready=True,restarts=0,age='16m',owner=True,cpu='100m',memory='128Mi'):
    o=resource('Pod',name,ns,labels={'app':app} if app else {'run':name},spec={'containers':[{'name':app or name,'image':f'registry.example/atlas/{app or name}:1.0.0'}],**({'nodeName':nodeName} if nodeName else {})},status={'phase':'Running' if state in ['Running','CrashLoopBackOff'] else 'Pending','display':state,'conditions':[{'type':'Ready','status':'True' if ready else 'False'}],'containerStatuses':[{'name':app or name,'ready':ready,'restartCount':restarts,'state':{'running':{}} if state=='Running' else {'waiting':{'reason':state}}}],**({'podIP':ip} if ip else {})},_age=age,_usage={'cpu':cpu,'memory':memory})
    if owner:o['metadata']['ownerReferences']=[{'kind':'ReplicaSet','name':name.rsplit('-',1)[0]}]
    return o

def deploy(name,ns,replicas=3,version='1.0.0'):
    return resource('Deployment',name,ns,_age='214d',labels={'app':name},spec={'replicas':replicas,'selector':{'matchLabels':{'app':name}},'strategy':{'type':'RollingUpdate','rollingUpdate':{'maxSurge':'25%','maxUnavailable':'25%'}},'template':{'metadata':{'labels':{'app':name}},'spec':{'containers':[{'name':name,'image':f'registry.example/atlas/{name}:{version}','resources':{'requests':{'cpu':'250m','memory':'512Mi'},'limits':{'cpu':'2','memory':'1Gi'}},'env':[]}]}}})
def svc(name,ns,ip,port,target=None,app=None):
    return resource('Service',name,ns,spec={'type':'ClusterIP','clusterIP':ip,'selector':{'app':app or name},'ports':[{'name':'http','port':port,'targetPort':target or port,'protocol':'TCP'}]})
def event(ns,name,reason,message,kind='Pod',typ='Warning'):
    return resource('Event',name+'.'+reason.lower()+'.event',ns,type=typ,reason=reason,message=message,involvedObject={'kind':kind,'name':name,'namespace':ns},lastTimestamp='2026-12-15T10:00:00Z',count=1,_age='1m')
def group(ns,app,hash,suffixes,ips=None,nodes=None,**kw):
    return [pod(app+'-'+hash+'-'+suffix,ns,app,(ips or [None]*len(suffixes))[i],(nodes or [None]*len(suffixes))[i],**kw) for i,suffix in enumerate(suffixes)]
def inventory(id,after=False):
    a=[]
    if id=='service-selector':
        a=[pod('client','atlas-lab',None,'198.51.100.12','node-a',owner=False),pod('web-a','atlas-lab','web','198.51.100.21','node-a',owner=False),pod('web-b','atlas-lab','web','198.51.100.37','node-b',owner=False),svc('atlas-web','atlas-lab','203.0.113.40',80,8080,'web' if after else 'api'),resource('EndpointSlice','atlas-web-7xk2p','atlas-lab',labels={'kubernetes.io/service-name':'atlas-web'},addressType='IPv4',ports=[],endpoints=[])]
    elif id=='api-storm':
        a=[deploy('checkout','shop',3,'4.12.0'),deploy('coredns','kube-system',2,'1.11.3'),svc('checkout','shop','203.0.113.40',80,8080),node('node-0001',age='212d'),node('node-0002',age='212d')]
        a+=group('shop','checkout','7d8c9b6f4',['2qj7m','4t6wh','9mk3q'],['198.51.100.11','198.51.100.12','198.51.100.13'],['node-0001','node-0002','node-0001'])
        for suffix,n in [('p2x8k','node-0001'),('n4c9m','node-0002')]:
            p=pod('coredns-7d9c6b5f4-'+suffix,'kube-system','coredns','198.51.100.10' if suffix=='p2x8k' else '198.51.100.20',n,ready=after);p['metadata']['labels']['k8s-app']='kube-dns';a.append(p)
        if not after:a.append(resource('DaemonSet','node-telemetry','observability',labels={'app':'node-telemetry'},spec={'selector':{'matchLabels':{'app':'node-telemetry'}},'template':{'metadata':{'labels':{'app':'node-telemetry'}},'spec':{'containers':[{'name':'node-telemetry','image':'node-telemetry:0.9.0'}]}}}))
        for i in range(3,1201):a.append(node(f'node-{i:04d}',age='212d'))
        if not after:
            for i in range(1,1201):
                p=pod(f'node-telemetry-s{i:04d}','observability','node-telemetry',f'198.18.{i//250}.{i%250+1}',f'node-{i:04d}',owner=False)
                p['metadata']['ownerReferences']=[{'kind':'DaemonSet','name':'node-telemetry'}];a.append(p)
        a.append(event('kube-system','coredns-7d9c6b5f4-p2x8k','Unhealthy','Kubernetes API cache has not synced'))
    elif id=='cni-fail':
        a=[deploy('report-worker','report',10,'4.2.0')]
        suffix=['8lq2v','c6m9x','g4t7k','z5w1r'];a+=group('report','report-worker','58c6d9f7b',suffix,['198.51.100.'+str(84+i) if after else None for i in range(4)],['node-b']*4,state='Running' if after else 'ContainerCreating',ready=after,age='17m' if after else '14m')
        a+=group('report','report-worker','58c6d9f7b',['ntz4q','a2k8w','b5m9x','c2w7t','d4r8y','f7q2n'],['198.51.100.'+str(i) for i in [90,20,21,140,141,22]],['node-b','node-a','node-a','node-c','node-c','node-a'],age='3d')
        a += [deploy('inventory','shop',1),deploy('web','shop',3),deploy('cart','shop',1),deploy('coredns','kube-system',1,'1.11.3')]
        for name,ns,app,ip,age in [('inventory-5d9c7b6f4-wq7tn','shop','inventory','198.51.100.97','2h'),('web-7c5d8f9b6-4kd8s','shop','web','198.51.100.80','9h'),('web-7c5d8f9b6-x2m7p','shop','web','198.51.100.103','9h'),('web-7c5d8f9b6-p9w4z','shop','web','198.51.100.101','6d'),('cart-6f8b9c7d5-h5rjw','shop','cart','198.51.100.110','2d'),('coredns-7db6d8ff4d-v8l2k','kube-system','coredns','198.51.100.104','5d'),('metrics-agent-4wq9h','monitoring','metrics-agent','198.51.100.105','6d'),('log-agent-k7c2n','logging','log-agent','198.51.100.106','6d'),('kube-proxy-r6tjx','kube-system','kube-proxy','192.0.2.22','6d'),('node-exporter-m8d5s','monitoring','node-exporter','192.0.2.22','6d')]:
            p=pod(name,ns,app,ip,'node-b',age=age,owner=app in ['inventory','web','cart','coredns']);
            if app=='coredns':p['metadata']['labels']['k8s-app']='kube-dns'
            a.append(p)
        a.append(event('report','report-worker-58c6d9f7b-8lq2v','FailedCreatePodSandBox','host-local: no IP addresses available in range set: 198.51.100.65-198.51.100.126'))
    elif id=='cpu-latency':
        a=[deploy('search-api','search',3)]
        a+=group('search','search-api','6c8d7f9b5',['8wq4c','m2v9d','t5k1n'] if after else ['2kq7x','h4w9z','x7m2p'],['198.51.100.41','198.51.100.42','198.51.100.43'],['node-a','node-b','node-c'])
        values=[('603m','1466Mi'),('597m','1471Mi'),('621m','1489Mi')] if after else [('612m','1480Mi'),('588m','1452Mi'),('634m','1497Mi')]
        for p,v in zip(a[1:],values):p['_usage']={'cpu':v[0],'memory':v[1]}
    elif id=='cri-timeout':
        a=[deploy('report-api','report',1,'2.3.1'),pod('report-api-6f7d9c8b5-x4k2m','report','report-api','198.51.100.212','node-d',state='Running' if after else 'CreateContainerError',ready=after,restarts=1 if after else 0,age='4m42s' if after else '3m7s')]
        a += [deploy('cart','shop',1),deploy('inventory','shop',1)]
        for name,ns,app,ip in [('kube-proxy-9vq2d','kube-system','kube-proxy','192.0.2.24'),('node-exporter-6kz8w','monitoring','node-exporter','192.0.2.24'),('cart-6f8b9c7d5-2nq7l','shop','cart','198.51.100.220'),('inventory-5d9c7b6f4-7hv3p','shop','inventory','198.51.100.221')]:
            p=pod(name,ns,app,ip,'node-d',age='41d' if ns in ['kube-system','monitoring'] else '5d')
            if app in ['kube-proxy','node-exporter']:
                p['metadata']['ownerReferences']=[{'kind':'DaemonSet','name':app}]
                a.append(resource('DaemonSet',app,ns,labels={'app':app},spec={'selector':{'matchLabels':{'app':app}},'template':{'metadata':{'labels':{'app':app}},'spec':{'hostNetwork':True,'containers':[{'name':app,'image':app+':1.0.0'}]}}}))
            a.append(p)
        a.append(event('report','report-api-6f7d9c8b5-x4k2m','Failed','context deadline exceeded; container name is reserved for 3f7a8e2c91d4b'))
    elif id=='disk-pressure':
        a=[deploy('pdf-render','render',1,'3.4.1' if after else '3.4.0'),pod('pdf-render-7b8c6d9f5-r8p3k','render','pdf-render','198.51.100.84','node-r2',cpu='1987m' if after else '2124m',memory='1833Mi')]
        if not after:
            for suffix,age,used in [('m4x2q','2d',136839168),('t9k7w','19h',137101312),('h2v6n','14m',137363456)]:
                e=event('render','pdf-render-7b8c6d9f5-'+suffix,'Evicted',f'The node was low on resource: ephemeral-storage. Threshold quantity: 21152713932, available: 17825792Ki. Container pdf-render was using {used}Ki, request is 0, has larger consumption of ephemeral storage.')
                e['_age']=age;a.append(e)
    elif id in ['dns-delay','policy-deny']:
        a=[deploy('cart','shop',2),deploy('coredns','kube-system',2,'1.11.3'),deploy('inventory','shop',2),deploy('redis','shop',1),deploy('toolbox','tools',1),svc('inventory','shop','203.0.113.61',80,8080),svc('redis','shop','203.0.113.57',6379)]
        a+=group('shop','cart','6f8b9c7d5',['2nq7l','8j4mt'],['198.51.100.45' if id=='dns-delay' else '198.51.100.37','198.51.100.46'],['node-a','node-b'],age='5d')
        a+=group('shop','inventory','5d9c7b6f4',['7hv3p','wq7tn'],['198.51.100.70','198.51.100.71'],['node-a','node-c'],age='5d')
        a+=[pod('redis-0','shop','redis','198.51.100.84','node-b',age='14d'),pod('toolbox-7d8c6f9b5-t4m2q','tools','toolbox','198.51.100.95','node-c',age='8d')]
        for suffix,ip,n in [('p2x8k','198.51.100.10','node-a'),('n4c9m','198.51.100.20','node-b')]:
            p=pod('coredns-7d9c6b5f4-'+suffix,'kube-system','coredns',ip,n,age='9d');p['metadata']['labels']['k8s-app']='kube-dns';a.append(p)
        a.append(resource('ConfigMap','coredns','kube-system',data={'Corefile':'.:53 {\n    errors\n    health\n    ready\n    kubernetes cluster.local in-addr.arpa ip6.arpa {\n        pods insecure\n        fallthrough in-addr.arpa ip6.arpa\n    }\n    forward . /etc/resolv.conf\n    cache 30\n    loop\n    reload\n}\n'},_age='9d'))
        if id=='dns-delay' and after:a.append(resource('DaemonSet','node-local-dns','kube-system',spec={'template':{'metadata':{'labels':{'k8s-app':'node-local-dns'}},'spec':{'hostNetwork':True,'containers':[{'name':'node-cache','image':'node-cache:1.23.1'}]}}}))
    elif id=='missing-rule':
        for i,n in enumerate(['node-a','node-b','node-c','node-d','node-e','node-f']):
            p=node(n,ready='True' if after or n in ['node-a','node-d','node-f'] else 'Unknown');p['metadata']['creationTimestamp']=['2023-03-08T03:41:09Z','2023-01-26T02:10:44Z','2023-01-26T02:10:47Z','2023-01-26T02:10:51Z','2023-01-26T02:11:02Z','2023-03-08T06:34:20Z'][i];a.append(p)
        a.append(resource('DaemonSet','cni-agent','kube-system',labels={'app':'cni-agent'},spec={'template':{'metadata':{'labels':{'app':'cni-agent'}},'spec':{'hostNetwork':True,'containers':[{'name':'cni-agent','image':'cni-agent:1.0.0'}]}}}))
        for i,n in enumerate(['node-a','node-b','node-c','node-d','node-e','node-f']):
            p=pod(f'cni-agent-{n}','kube-system','cni-agent',f'192.0.2.{21+i}',n,ready=after or n in ['node-a','node-d','node-f'],owner=False,age='41d' if n not in ['node-a','node-f'] else '1m');p['metadata']['ownerReferences']=[{'kind':'DaemonSet','name':'cni-agent'}];a.append(p)
        a.append(event('default','node-b','NodeNotReady','Node status is now: NodeNotReady',kind='Node'))
    elif id=='mount-fail':
        a=[deploy('wiki','wiki',1,'2.12.0')]
        if not after:a.append(pod('wiki-5c8d7f6b9-k4m2x','wiki','wiki','198.51.100.19','node-a',age='31d'))
        a.append(pod('wiki-7d9f4b8c6-p2w9t','wiki','wiki','198.51.100.147' if after else None,'node-c',state='Running' if after else 'ContainerCreating',ready=after,age='27m' if after else '22m'))
        pv='pvc-5e2a9d71-0c4b-4f83-a6e1-7b9d3c2f8e40'
        a+=[resource('PersistentVolumeClaim','wiki-data','wiki',spec={'volumeName':pv,'storageClassName':'block-ssd','accessModes':['ReadWriteOnce'],'resources':{'requests':{'storage':'50Gi'}}},status={'phase':'Bound','capacity':{'storage':'50Gi'}},_age='214d'),resource('PersistentVolume',pv,spec={'storageClassName':'block-ssd','capacity':{'storage':'50Gi'},'accessModes':['ReadWriteOnce'],'claimRef':{'namespace':'wiki','name':'wiki-data'}},status={'phase':'Bound'}),resource('StorageClass','block-ssd',provisioner='csi.atlas.example',volumeBindingMode='Immediate'),event('wiki','wiki-7d9f4b8c6-p2w9t','FailedAttachVolume','Multi-Attach error: volume already used by pod wiki-5c8d7f6b9-k4m2x')]
    elif id=='oom-restart':
        a=[deploy('imgworker','media',6 if after else 3)]
        a+=group('media','imgworker','58d6f9c7b' if after else '7c4b9d8f5',['4kx9p','8mq3z','c7v1n','d2r8w','p5t6j','w9h4s'] if after else ['2vq8k','hn4x7','t6w2c'],['198.51.100.'+str(i+60) for i in range(6 if after else 3)],['node-d']*(6 if after else 3),age='2h10m' if after else '9d')
        values=[('840m','262Mi'),('812m','255Mi'),('866m','270Mi'),('798m','249Mi'),('851m','266Mi'),('829m','258Mi')] if after else [('1630m','384Mi'),('1588m','371Mi'),('1702m','392Mi')]
        for i,(p,v) in enumerate(zip(a[1:],values)):
            p['_usage']={'cpu':v[0],'memory':v[1]};c=p['status']['containerStatuses'][0];c['restartCount']=0 if after else [71,74,69][i]
            if not after:c['lastState']={'terminated':{'reason':'OOMKilled','exitCode':137}}
        a.append(event('media','imgworker-7c4b9d8f5-hn4x7','BackOff','Back-off restarting failed container imgworker'))
    elif id=='pending-fit':
        a=[deploy('report-worker','batch',4,'1.9.1' if after else '1.9.0')]
        a+=group('batch','report-worker','5b7c9d4f6' if after else '6d9f7c5b8',['4hz8q','9wq2n','m7t5c','rk3vd'] if after else ['2nq4x','7kd8w','g5m2t','x2lqk'],['198.51.100.'+str(50+i) if after else None for i in range(4)],['node-b','node-a','node-c','node-b'] if after else None,state='Running' if after else 'Pending',ready=after,age='6m' if after else '14m')
        for n in ['gpu-1','gpu-2','gpu-3']:
            o=node(n,pool='gpu');o['spec']['taints']=[{'key':'dedicated','value':'gpu','effect':'NoSchedule'}];o['status']['allocatable']['memory']='60Gi';a.append(o)
        for n in ['node-a','node-b','node-c']:a.append(node(n))
        a.append(event('batch','report-worker-6d9f7c5b8-x2lqk','FailedScheduling','0/6 nodes are available: 3 Insufficient memory, 3 node(s) had untolerated taint {dedicated: gpu}.'))
    elif id=='priority-chain':
        a=[deploy('ingester','metrics',9),deploy('ingester','tenant-b',0 if after else 2),deploy('ingest-gw','metrics',3)]
        names=['q2w8r','m4x1z','z8n6v','b3k7p','h2n4r','k5w8t','n8y4q','p7m3v','s5c9x'] if after else ['7vq4n','q2w8r','m4x1z','z8n6v','b3k7p','p7m3v','s5c9x','t9c3h','v6k8y']
        for i,n in enumerate(names):
            placed=after or i in [0,1,2,3,5,6];host=(['node-04','node-05','node-06','node-07','node-08','node-08','node-09','node-09','node-04'][i] if after else 'node-0'+str(4+i%4)) if after or i<4 else 'node-04' if i==5 else 'node-05' if i==6 else None;p=pod('ingester-5d8f6c7b9-'+n,'metrics','ingester','198.51.100.'+str(i+50) if placed else None,host,state='Running' if placed else 'Pending',ready=after or 0<i<4);p['spec'].update(priority=0 if not after and i==0 else 1000,priorityClassName='medium');a.append(p)
        if not after:a+=group('tenant-b','ingester','7f4c9d8b6',['a1b2c','d3e4f'],['198.51.100.101','198.51.100.102'],['node-04','node-05'])
        a+=group('metrics','ingest-gw','6c8f9d5b7',['n2q4m','t5r8y','w4c6k'],['198.51.100.120','198.51.100.121','198.51.100.122'],['node-04','node-05','node-06'])
        for n in ['node-04','node-05','node-06','node-07']+(['node-08','node-09'] if after else []):a.append(node(n,pool='metrics'))
        for n,v in [('critical',100000000),('high',1000000),('low',100),('medium',1000),('system-cluster-critical',2000000000),('system-node-critical',2000001000)]:a.append(resource('PriorityClass',n,value=v,globalDefault=n=='medium',preemptionPolicy='PreemptLowerPriority'))
        a.append(event('metrics','ingester-5d8f6c7b9-4hx2m','Preempted','Preempted by pod 8f2c41d0-6b7e-4f19-a3c5-0e9d7b2a1f64 on node node-04',typ='Normal'))
    elif id=='probe-loop':
        a=[deploy('orders-api','shop',3,'3.8.0')]
        a+=group('shop','orders-api','6f8d4c7b9' if after else '7b9c6d5f4',['2mz5k','h7q1w','v9r3d'] if after else ['k8d2q','p4n7s','x2c9m'],['198.51.100.'+str(58+i if after else 52+i) for i in range(3)],['node-a','node-b','node-c'],state='Running' if after else 'CrashLoopBackOff',ready=after,restarts=0 if after else 6,age='3m40s' if after else '9m12s')
        if not after:
            a[2]['status']['display']='Running';a[2]['status']['phase']='Running'
            for p in a[1:]:p['status']['containerStatuses'][0]['lastState']={'terminated':{'reason':'Error','exitCode':143}}
        a+=[resource('Job','orders-migrate-412','shop',status={'succeeded':1}),event('shop','orders-api-7b9c6d5f4-k8d2q','Unhealthy','Liveness probe failed: connection refused'),event('shop','orders-api-7b9c6d5f4-k8d2q','Killing','Container orders-api failed liveness probe, will be restarted',typ='Normal')]
    elif id=='pull-fail':
        a=[deploy('report-api','report',4,'2.3.1')]
        a+=group('report','report-api','7d4c2b8f6' if after else '6b7f8c9d5',['5mx9q','bk2w7','j6t4n','r8v1d'] if after else ['8hn2v','q4w2e','t7k5m','z3c8r'],['198.51.100.'+str(x) for x in ([27,88,152,91] if after else [24,201,150,230])],['node-a','node-b','node-c','node-b'] if after else ['node-a','node-arm-1','node-c','node-arm-2'])
        if not after:
            for p in [a[2],a[4]]:p['status'].update(phase='Pending',display='ImagePullBackOff');p['status']['containerStatuses'][0].update(ready=False,state={'waiting':{'reason':'ImagePullBackOff'}})
        for n in ['node-arm-1','node-arm-2']:a.append(node(n,arch='arm64',age='21h',version='v1.33.5'))
        for n in ['node-a','node-b','node-c']:a.append(node(n,version='v1.33.5'))
        a.append(event('report','report-api-6b7f8c9d5-q4w2e','Failed','no match for platform in manifest: not found'))
    elif id=='pvc-pending':
        a=[deploy('report-cache','cache',1),pod('report-cache-6c9f7d8b5-'+('w7q4m' if after else 'k2v8n'),'cache','report-cache','198.51.100.142' if after else None,'node-b2' if after else None,state='Running' if after else 'Pending',ready=after,age='2m' if after else '25m')]
        for zone,pool in [('a','general'),('b','batch')]:
            for i in range(1,4):a.append(node('node-'+zone+str(i),zone='zone-'+zone,pool=pool,version='v1.34.10',age='88d' if zone=='a' else '41d'))
        pv='pvc-8b7d2f40-1e6c-4a93-b5d7-0c9e3a6f21d8' if after else 'pvc-3c1e7a92-5b4d-4f0e-9a61-d2b8c7e04f15'
        a+=[resource('PersistentVolumeClaim','report-cache-data','cache',spec={'volumeName':pv,'storageClassName':'fast-ssd-wffc' if after else 'fast-ssd','accessModes':['ReadWriteOnce'],'resources':{'requests':{'storage':'20Gi'}}},status={'phase':'Bound','capacity':{'storage':'20Gi'}},_age='2m' if after else '25m')]
        for name,binding in [('fast-ssd','Immediate'),('fast-ssd-wffc','WaitForFirstConsumer')]:a.append(resource('StorageClass',name,provisioner='csi.atlas.example',volumeBindingMode=binding))
        a.append(event('cache','report-cache-6c9f7d8b5-k2v8n','FailedScheduling',"3 node(s) didn't match Pod's node affinity/selector, 3 node(s) had volume node affinity conflict."))
    elif id=='rollout-stuck':
        a=[deploy('web','shop',4,'1.8.0')]
        for h,desired,ready,age in [('6d5f8c7b9',0 if after else 4,0 if after else 4,'12d'),('7f9b6c4d8',4 if after else 1,4 if after else 0,'24m' if after else '18m')]:a.append(resource('ReplicaSet','web-'+h,'shop',labels={'app':'web'},spec={'replicas':desired,'selector':{'matchLabels':{'app':'web','pod-template-hash':h}}},status={'replicas':desired,'readyReplicas':ready},_age=age))
        if not after:a+=group('shop','web','6d5f8c7b9',['a2m7q','c8n4t','f6k2r','h9y5w'],['198.51.100.'+str(20+i) for i in range(4)],['node-a','node-a','node-b','node-b'],age='12d')
        a+=group('shop','web','7f9b6c4d8',['m8r2c','n4k8q','r6t2v','w5y7h'] if after else ['qx5lt'],['198.51.100.'+str(30+i) for i in range(4 if after else 1)],['node-c']*(4 if after else 1),ready=after,age='6m' if after else '18m')
        a.append(event('shop','web-7f9b6c4d8-qx5lt','Unhealthy','Readiness probe failed: HTTP probe failed with statuscode: 503'))
    for o in a:
        if id=='policy-deny' and o['kind']=='NetworkPolicy':o['_age']='2m' if o['metadata']['name']=='allow-dns-egress' else '53m' if after else '47m'
        if id=='priority-chain' and o['kind']=='PriorityClass':o['_age']='214d' if o['metadata']['name'].startswith('system-') else '18h40m'
        if id=='pull-fail' and o['kind']=='Pod':
            suffix=o['metadata']['name'].rsplit('-',1)[-1];o['_age']=('4m' if suffix in ['5mx9q','bk2w7'] else '3m') if after else '6d' if suffix in ['8hn2v','t7k5m'] else '11m'
    return a
