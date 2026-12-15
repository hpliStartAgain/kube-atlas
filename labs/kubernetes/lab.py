#!/usr/bin/env python3
"""Bounded Kubernetes experiments. Default: print manifests, perform no requests."""
import argparse
import copy
import datetime
import json
import re
import subprocess
import sys
import time
import uuid

OWNER = 'kube-atlas.example/owner'
MANAGED = 'app.kubernetes.io/managed-by'


def require(condition, message='Verification failed'):
    if not condition:
        raise RuntimeError(message)


def emit(kind, **fields):
    print(json.dumps(dict(time=datetime.datetime.now(datetime.timezone.utc).isoformat(),
                          kind=kind, **fields), ensure_ascii=False), flush=True)


def manifests(ns, owner, image):
    labels = {OWNER: owner, MANAGED: 'kube-atlas-lab'}
    namespace = dict(apiVersion='v1', kind='Namespace', metadata=dict(name=ns, labels=labels))
    objects = []
    for name in ['web-a', 'web-b', 'client', 'schedule-check']:
        web = name.startswith('web-')
        container = dict(name='app', image=image, imagePullPolicy='Never',
                         resources=dict(requests=dict(cpu='10m', memory='16Mi', **{'ephemeral-storage': '2Mi'}),
                                        limits=dict(cpu='100m', memory='32Mi', **{'ephemeral-storage': '8Mi'})),
                         securityContext=dict(allowPrivilegeEscalation=False, readOnlyRootFilesystem=True,
                                              capabilities=dict(drop=['ALL'])),
                         command=['/bin/sh', '-ec',
                                  "printf '%s\\n' 'atlas-%s' > /work/index.html; touch /work/ready; exec httpd -f -p 8080 -h /work" % ('%s', name)
                                  if web else 'exec sleep 1800'],
                         volumeMounts=[dict(name='work', mountPath='/work')])
        if web:
            container.update(ports=[dict(containerPort=8080)],
                             readinessProbe=dict(exec={'command': ['test', '-f', '/work/ready']},
                                                 periodSeconds=1, timeoutSeconds=1, failureThreshold=1))
        spec = dict(automountServiceAccountToken=False, restartPolicy='Never', enableServiceLinks=False,
                    activeDeadlineSeconds=1200, terminationGracePeriodSeconds=2,
                    securityContext=dict(runAsNonRoot=True, runAsUser=65534, runAsGroup=65534, fsGroup=65534,
                                         seccompProfile=dict(type='RuntimeDefault')),
                    containers=[container], volumes=[dict(name='work', emptyDir=dict(sizeLimit='1Mi'))])
        objects.append(dict(apiVersion='v1', kind='Pod',
                            metadata=dict(name=name, namespace=ns, labels=dict(labels, app='web' if web else name)),
                            spec=spec))
    objects.append(dict(apiVersion='v1', kind='Service',
                        metadata=dict(name='atlas-web', namespace=ns, labels=labels),
                        spec=dict(type='ClusterIP', selector=dict(app='web'), ports=[dict(port=80, targetPort=8080)])))
    return namespace, objects


class Lab:
    def __init__(self, args):
        self.a = args
        self.base = ['kubectl', '--kubeconfig', args.kubeconfig, '--context', args.context,
                     '--request-timeout=6s']
        self.nsuid = None
        self.ids = {}

    def k(self, args, obj=None, check=True, timeout=15):
        p = subprocess.run(self.base + args, input=json.dumps(obj) if obj is not None else None,
                           capture_output=True, text=True, timeout=timeout)
        if check and p.returncode:
            raise RuntimeError('kubectl %s failed: %s' % (' '.join(args[:3]), p.stderr[:500]))
        return p

    def get(self, kind, name=None):
        a = ['get', kind] + ([name] if name else []) + ['-o', 'json']
        if kind != 'nodes' and kind != 'namespace':
            a += ['-n', self.a.namespace]
        return json.loads(self.k(a).stdout)

    def check_ns(self):
        n = self.get('namespace', self.a.namespace)
        require(n['metadata']['uid'] == self.nsuid, 'Namespace UID changed')
        require(n['metadata']['labels'].get(OWNER) == self.a.owner, 'Namespace owner changed')
        require(n['metadata']['labels'].get(MANAGED) == 'kube-atlas-lab', 'Namespace manager changed')

    def check_obj(self, kind, name):
        self.check_ns()
        x = self.get(kind, name)
        require(x['metadata']['uid'] == self.ids[(kind, name)], 'Object UID changed')
        require(x['metadata']['labels'].get(OWNER) == self.a.owner, 'Object owner changed')
        return x

    def create(self, obj):
        self.check_ns()
        kind, name = obj['kind'].lower(), obj['metadata']['name']
        self.k(['create', '--dry-run=server', '-f', '-', '-o', 'json'], obj)
        p = self.k(['create', '-f', '-', '-o', 'json'], obj)
        x = json.loads(p.stdout)
        self.ids[(kind, name)] = x['metadata']['uid']
        emit('created', resource=kind, name=name, uid=x['metadata']['uid'])
        if kind=='pod':
            spec=x['spec']
            require(spec.get('automountServiceAccountToken') is False,'Unexpected token automount')
            require(not any(spec.get(k) for k in ['hostNetwork','hostPID','hostIPC','initContainers','ephemeralContainers']),'Unexpected Pod execution mode')
            require(len(spec['containers'])==1,'Unexpected additional container')
            require(all('emptyDir' in v for v in spec.get('volumes',[])),'Unexpected volume')
            c=spec['containers'][0]
            require(c['image']==obj['spec']['containers'][0]['image'] and c['imagePullPolicy']=='Never','Image drift')
            require(c['securityContext'].get('allowPrivilegeEscalation') is False and not c['securityContext'].get('privileged'),'Privilege drift')
            emit('pod_guards',name=name,token=False,containers=1,hostNamespaces=False,imagePullPolicy='Never',
                 resources=c['resources'],securityContext=c['securityContext'])

    def mutate(self, kind, name, patch):
        x = self.check_obj(kind, name)
        patch = dict(patch, metadata=dict(resourceVersion=x['metadata']['resourceVersion']))
        self.k(['patch', kind, name, '-n', self.a.namespace, '--type=merge', '-p', json.dumps(patch)])
        emit('mutation', resource=kind, name=name, patch=patch)

    def delete_pod(self, name):
        self.check_obj('pod', name)
        self.k(['delete', 'pod', name, '-n', self.a.namespace, '--wait=true', '--timeout=25s'], timeout=35)
        del self.ids[('pod', name)]

    def ready(self, name):
        self.check_obj('pod', name)
        self.k(['wait', '--for=condition=Ready', 'pod/' + name, '-n', self.a.namespace, '--timeout=65s'], timeout=75)

    def exec(self, name, command, check=True):
        self.check_obj('pod', name)
        return self.k(['exec', '-n', self.a.namespace, name, '--'] + command, check=check, timeout=15)

    def snapshot(self):
        self.check_ns()
        pods = self.get('pods')['items']
        require(all(x['metadata']['labels'].get(OWNER) == self.a.owner for x in pods), 'Unexpected Pod')
        svc = self.check_obj('service', 'atlas-web')
        sl = json.loads(self.k(['get', 'endpointslices', '-n', self.a.namespace,
                                '-l', 'kubernetes.io/service-name=atlas-web', '-o', 'json']).stdout)['items']
        points = [p for s in sl for p in (s.get('endpoints') or [])]
        result = dict(selector=svc['spec']['selector'], targetPort=svc['spec']['ports'][0]['targetPort'],
                      pods=[dict(name=p['metadata']['name'], uid=p['metadata']['uid'], phase=p['status']['phase'],
                                 ip=p['status'].get('podIP'), scheduled=bool(p['spec'].get('nodeName')),
                                 ready=any(c['type']=='Ready' and c['status']=='True' for c in p['status'].get('conditions', [])),
                                 restarts=sum(c['restartCount'] for c in p['status'].get('containerStatuses', []))) for p in pods],
                      slices=[dict(ports=s.get('ports'), endpoints=[dict(ready=p.get('conditions', {}).get('ready'),
                                                                 target=p.get('targetRef', {}).get('name')) for p in (s.get('endpoints') or [])]) for s in sl],
                      selected=len(points), available=sum(p.get('conditions', {}).get('ready') is True for p in points))
        client = self.exec('client', ['wget', '-T', '2', '-q', '-O', '-', 'http://' + svc['spec']['clusterIP'] + ':80/'], check=False)
        result['request'] = dict(rc=client.returncode, body=client.stdout.strip(), error=client.stderr.strip()[:250])
        result['direct'] = {}
        for p in result['pods']:
            if p['name'].startswith('web-') and p['ip']:
                q = self.exec('client', ['wget', '-T', '2', '-q', '-O', '-', 'http://' + p['ip'] + ':8080/'], check=False)
                result['direct'][p['name']] = dict(rc=q.returncode, body=q.stdout.strip())
        return result

    def observe(self, phase, expected_ready, success, selector='web', port=8080):
        end = time.monotonic() + 35
        while True:
            s = self.snapshot()
            ok = s['available'] == expected_ready and s['selector'] == {'app': selector} and s['targetPort'] == port
            ok = ok and ((s['request']['rc'] == 0 and s['request']['body'] in ['atlas-web-a', 'atlas-web-b']) if success else s['request']['rc'] != 0)
            ok = ok and all(x['rc'] == 0 and x['body'] == 'atlas-' + name for name,x in s['direct'].items())
            if ok:
                emit('observation', phase=phase, **s)
                return s
            if time.monotonic() >= end:
                emit('unexpected_observation', phase=phase, **s)
                raise RuntimeError('Observation did not converge: ' + phase)
            time.sleep(1)

    def cleanup(self):
        if self.nsuid is None:
            return
        self.check_ns()
        pods = self.get('pods')['items']
        for p in pods:
            require(p['metadata']['labels'].get(OWNER) == self.a.owner, 'Foreign Pod: stop cleanup')
            key = ('pod', p['metadata']['name'])
            require(self.ids.get(key) == p['metadata']['uid'], 'Unknown Pod UID: stop cleanup')
        svcs = self.get('services')['items']
        for s in svcs:
            require(self.ids.get(('service', s['metadata']['name'])) == s['metadata']['uid'], 'Unknown Service: stop cleanup')
        for resource in ['deployments', 'replicasets', 'statefulsets', 'daemonsets', 'jobs', 'cronjobs', 'persistentvolumeclaims', 'ingresses', 'networkpolicies']:
            require(not self.get(resource)['items'], 'Unexpected resource: stop cleanup')
        for resource,allowed in [('configmaps',{'configmap/kube-root-ca.crt'}),('serviceaccounts',{'serviceaccount/default'}),('secrets',set())]:
            actual=set(self.k(['get',resource,'-n',self.a.namespace,'-o','name']).stdout.splitlines())
            require(actual<=allowed,'Unexpected auxiliary object: stop cleanup')
        self.check_ns()
        self.k(['delete', 'namespace', self.a.namespace, '--wait=true', '--timeout=65s'], timeout=75)
        p = self.k(['get', 'namespace', self.a.namespace, '--ignore-not-found', '-o', 'name'])
        require(not p.stdout.strip(), 'Namespace remains')
        emit('cleanup', namespace=self.a.namespace, uid=self.nsuid, namespaceRemaining=0,
             podsRemaining=0, servicesRemaining=0)

    def runtime(self):
        if not self.a.runtime_readback:
            return
        p=self.check_obj('pod','web-a')
        cid=p['status']['containerStatuses'][0]['containerID'].split('://',1)[1]
        def command(a):
            q=subprocess.run(a,capture_output=True,text=True,timeout=10)
            if q.returncode: raise RuntimeError('Runtime readback failed: '+a[0])
            return q.stdout
        c=json.loads(command(['crictl','--timeout','5s','inspect',cid]))
        require(c['status']['labels']['io.kubernetes.pod.uid']==p['metadata']['uid'], 'Verification failed')
        sid=c['info']['sandboxID']
        s=json.loads(command(['crictl','--timeout','5s','inspectp',sid]))
        require(s['status']['metadata']['uid']==p['metadata']['uid'], 'Verification failed')
        pid=int(c['info']['pid'])
        status=open('/proc/%d/status'%pid).read().splitlines()
        ppid=int(next(x.split()[1] for x in status if x.startswith('PPid:')))
        shim=open('/proc/%d/cmdline'%ppid,'rb').read().split(b'\0')
        cgroup=open('/proc/%d/cgroup'%pid).read().strip()
        path=cgroup.split('::',1)[1]
        require(path.startswith('/') and '..' not in path.split('/'), 'Verification failed')
        values={}
        for f in ['cpu.max','memory.max','memory.current','pids.max','pids.current','cpu.stat']:
            try: values[f]=open('/sys/fs/cgroup'+path+'/'+f).read().strip()
            except FileNotFoundError: values[f]='unavailable'
        tasks=command(['ctr','-n','k8s.io','tasks','ls']).splitlines()
        matched=[x.split() for x in tasks if x.split() and x.split()[0]==cid]
        require(len(matched)==1 and int(matched[0][1])==pid, 'Verification failed')
        self.runtime_ids=(cid,sid,path)
        emit('runtime',podUID=p['metadata']['uid'],containerID=cid,sandboxID=sid,
             sandboxState=s['status']['state'],containerState=c['status']['state'],
             containerPID=pid,sandboxPID=s['info'].get('pid'),shimPID=ppid,
             shimBinary=shim[0].decode().split('/')[-1],shimOwnID=cid.encode() in shim,shimSandboxID=sid.encode() in shim,
             task=dict(pid=pid,status=matched[0][2]),cgroup=cgroup,cgroupValues=values,
             runtimeCgroupPath=c['info'].get('runtimeSpec',{}).get('linux',{}).get('cgroupsPath'))

    def run(self, namespace, objects):
        nodes = self.get('nodes')['items']
        require(len(nodes) == 1 and nodes[0]['metadata']['uid'] == self.a.confirm_node_uid, 'Target node mismatch')
        conditions = {c['type']:c['status'] for c in nodes[0]['status']['conditions']}
        require(conditions.get('Ready') == 'True' and all(conditions.get(c) == 'False' for c in ['MemoryPressure','DiskPressure','PIDPressure']), 'Node unhealthy')
        require(self.a.confirm_target == self.a.context, 'Target context confirmation mismatch')
        p = self.k(['get','namespace',self.a.namespace,'--ignore-not-found','-o','name'])
        require(not p.stdout.strip(), 'Namespace already exists; refusing reuse')
        emit('preflight', namespace=self.a.namespace, owner=self.a.owner, nodeConditions=conditions,
             version=json.loads(self.k(['version','-o','json']).stdout)['serverVersion']['gitVersion'])
        self.k(['create','--dry-run=server','-f','-','-o','json'],namespace)
        n = json.loads(self.k(['create','-f','-','-o','json'],namespace).stdout)
        self.nsuid = n['metadata']['uid']
        emit('namespace_created', namespace=self.a.namespace, uid=self.nsuid, owner=self.a.owner)
        try:
            for obj in objects:
                self.create(obj)
            for name in ['web-a','web-b','client','schedule-check']:
                self.ready(name)
            self.observe('healthy',2,True)
            self.runtime()
            self.mutate('service','atlas-web',dict(spec=dict(selector=dict(app='api'))))
            self.observe('selector_fault',0,False,selector='api')
            self.mutate('service','atlas-web',dict(spec=dict(selector=dict(app='web'))))
            self.observe('selector_fixed',2,True)
            self.mutate('service','atlas-web',dict(spec=dict(ports=[dict(port=80,targetPort=80)])))
            self.observe('targetport_fault',2,False,port=80)
            self.mutate('service','atlas-web',dict(spec=dict(ports=[dict(port=80,targetPort=8080)])))
            self.observe('targetport_fixed',2,True)
            self.exec('web-a',['rm','/work/ready'])
            self.observe('readiness_one',1,True)
            self.exec('web-b',['rm','/work/ready'])
            self.observe('readiness_zero',0,False)
            for name in ['web-a','web-b']:
                self.exec(name,['touch','/work/ready'])
            self.observe('readiness_fixed',2,True)
            healthy = self.check_obj('pod','schedule-check')
            emit('schedule', phase='healthy', podUID=healthy['metadata']['uid'], state=healthy['status']['phase'], bound=bool(healthy['spec'].get('nodeName')))
            candidate = copy.deepcopy(next(x for x in objects if x['metadata']['name']=='schedule-check'))
            impossible = self.a.owner
            require(not any(n['metadata'].get('labels',{}).get('kube-atlas.example/schedule') == impossible for n in nodes), 'Verification failed')
            self.delete_pod('schedule-check')
            candidate['spec']['nodeSelector'] = {'kube-atlas.example/schedule':impossible}
            self.create(candidate)
            end = time.monotonic()+35
            while True:
                p = self.check_obj('pod','schedule-check')
                cond = next((c for c in p['status'].get('conditions',[]) if c['type']=='PodScheduled'),{})
                if cond.get('reason')=='Unschedulable':
                    break
                if time.monotonic()>end: raise RuntimeError('Unschedulable condition missing')
                time.sleep(1)
            emit('schedule',phase='fault',podUID=p['metadata']['uid'],state=p['status']['phase'],bound=bool(p['spec'].get('nodeName')),condition=cond)
            self.observe('pending_unrelated_service',2,True)
            self.delete_pod('schedule-check')
            del candidate['spec']['nodeSelector']
            self.create(candidate)
            self.ready('schedule-check')
            p = self.check_obj('pod','schedule-check')
            emit('schedule',phase='fixed',podUID=p['metadata']['uid'],state=p['status']['phase'],bound=bool(p['spec'].get('nodeName')))
            q=self.exec('schedule-check',['wget','-T','2','-q','-O','-','http://'+self.get('service','atlas-web')['spec']['clusterIP']+':80/'])
            require(q.stdout.strip() in ['atlas-web-a','atlas-web-b'], 'Verification failed')
            emit('schedule_business',body=q.stdout.strip(),rc=q.returncode)
            self.observe('final_healthy',2,True)
        finally:
            self.cleanup()
        after=self.get('nodes')['items'][0]
        emit('node_after',conditions={c['type']:c['status'] for c in after['status']['conditions']})
        if hasattr(self,'runtime_ids'):
            cid,sid,path=self.runtime_ids
            q=subprocess.run(['ctr','-n','k8s.io','tasks','ls'],capture_output=True,text=True,timeout=10)
            require(q.returncode==0, 'Verification failed')
            import os
            emit('runtime_cleanup',ownTaskRemaining=sum(x.split()[0]==cid for x in q.stdout.splitlines() if x.split()),
                 ownCgroupRemaining=os.path.exists('/sys/fs/cgroup'+path))


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--execute',action='store_true')
    p.add_argument('--context',default='REVIEW_CONTEXT')
    p.add_argument('--kubeconfig',default='REVIEW_KUBECONFIG')
    p.add_argument('--image',default='docker.io/library/busybox:1.36.1')
    p.add_argument('--namespace',default='atlas-lab-'+uuid.uuid4().hex[:10])
    p.add_argument('--owner',default=uuid.uuid4().hex)
    p.add_argument('--confirm-target')
    p.add_argument('--confirm-node-uid')
    p.add_argument('--accept-temporary-namespace',action='store_true')
    p.add_argument('--runtime-readback',action='store_true',help='Read own CRI/task/cgroup on the hosting Linux node; requires authorized local access')
    p.add_argument('--cleanup-receipt',help='Recover cleanup using the JSONL receipt of this run')
    p.add_argument('--confirm-namespace-uid')
    a=p.parse_args()
    receipt=None
    if a.cleanup_receipt:
        with open(a.cleanup_receipt) as f:
            receipt=[json.loads(line) for line in f if line.strip()]
        created=[x for x in receipt if x.get('kind')=='namespace_created']
        require(len(created)==1,'Receipt must identify exactly one Namespace')
        a.namespace=created[0]['namespace']
        a.owner=created[0]['owner']
    require(re.fullmatch(r'atlas-lab-[a-z0-9]{6,32}',a.namespace), 'Use a unique atlas-lab- suffix')
    require(re.fullmatch(r'[a-z0-9]{8,40}',a.owner), 'Invalid owner ID')
    n,objects=manifests(a.namespace,a.owner,a.image)
    if not a.execute:
        print(json.dumps(dict(cleanupNamespace=a.namespace,uid=created[0]['uid']) if receipt else
                         dict(apiVersion='v1',kind='List',items=[n]+objects),ensure_ascii=False,indent=2))
        return
    require(a.accept_temporary_namespace and a.confirm_target and a.confirm_node_uid, 'Explicit target and namespace confirmation required')
    import signal
    def interrupt(signum, frame):
        raise KeyboardInterrupt('Signal received; checking cleanup')
    signal.signal(signal.SIGTERM,interrupt)
    if receipt:
        require(a.confirm_target==a.context,'Target context confirmation mismatch')
        lab=Lab(a)
        nodes=lab.get('nodes')['items']
        require(len(nodes)==1 and nodes[0]['metadata']['uid']==a.confirm_node_uid,'Target node mismatch')
        lab.nsuid=created[0]['uid']
        require(a.confirm_namespace_uid==lab.nsuid,'Namespace UID confirmation mismatch')
        for event in receipt:
            if event.get('kind')=='created':
                lab.ids[(event['resource'],event['name'])]=event['uid']
        exists=lab.k(['get','namespace',a.namespace,'--ignore-not-found','-o','name'])
        if not exists.stdout.strip():
            emit('cleanup',namespace=a.namespace,namespaceRemaining=0,alreadyAbsent=True)
        else:
            lab.cleanup()
        return
    Lab(a).run(n,objects)


if __name__=='__main__':
    main()
