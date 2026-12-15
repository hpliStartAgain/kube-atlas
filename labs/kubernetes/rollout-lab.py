#!/usr/bin/env python3
"""One bounded rollout experiment. Default: preview, without API requests."""
import argparse
import copy
import datetime
import json
import re
import signal
import subprocess
import time
import uuid

OWNER = 'kube-atlas.example/owner'
MANAGED = 'app.kubernetes.io/managed-by'
MANAGER = 'kube-atlas-rollout-lab'
NAME = 'atlas-rollout'
GOOD = ['test', '-f', '/work/ready']
BAD = ['test', '-f', '/work/not-ready']
BODY = 'atlas-rollout-ok'


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def emit(kind, **fields):
    print(json.dumps(dict(time=datetime.datetime.now(datetime.timezone.utc).isoformat(),
                          kind=kind, **fields), ensure_ascii=False), flush=True)


def manifests(namespace, owner, image):
    labels = {OWNER: owner, MANAGED: MANAGER}
    security = dict(allowPrivilegeEscalation=False, readOnlyRootFilesystem=True,
                    capabilities=dict(drop=['ALL']))
    resources = dict(requests=dict(cpu='10m', memory='16Mi', **{'ephemeral-storage': '2Mi'}),
                     limits=dict(cpu='100m', memory='32Mi', **{'ephemeral-storage': '8Mi'}))
    container = dict(name='app', image=image, imagePullPolicy='Never', securityContext=security,
                     resources=resources, volumeMounts=[dict(name='work', mountPath='/work')],
                     command=['/bin/sh', '-ec',
                              'printf "%s\\n" "atlas-rollout-ok" > /work/index.html; '
                              'touch /work/ready; exec httpd -f -p 8080 -h /work'],
                     ports=[dict(containerPort=8080)],
                     readinessProbe=dict(exec={'command': GOOD}, periodSeconds=2,
                                         timeoutSeconds=1, failureThreshold=1))
    spec = dict(automountServiceAccountToken=False, enableServiceLinks=False,
                restartPolicy='Always', terminationGracePeriodSeconds=2,
                securityContext=dict(runAsNonRoot=True, runAsUser=65534, runAsGroup=65534,
                                     fsGroup=65534, seccompProfile=dict(type='RuntimeDefault')),
                containers=[container], volumes=[dict(name='work', emptyDir=dict(sizeLimit='1Mi'))])
    ns = dict(apiVersion='v1', kind='Namespace', metadata=dict(name=namespace, labels=labels))
    dep = dict(apiVersion='apps/v1', kind='Deployment',
               metadata=dict(name=NAME, namespace=namespace, labels=labels),
               spec=dict(replicas=1, revisionHistoryLimit=1, progressDeadlineSeconds=30,
                         strategy=dict(type='RollingUpdate', rollingUpdate=dict(maxSurge=1, maxUnavailable=0)),
                         selector=dict(matchLabels={OWNER: owner, 'app': NAME}),
                         template=dict(metadata=dict(labels=dict(labels, app=NAME)), spec=spec)))
    client_spec = copy.deepcopy(spec)
    client_spec['activeDeadlineSeconds'] = 600
    client_spec['restartPolicy'] = 'Never'
    c = client_spec['containers'][0]
    c['command'] = ['sleep', '600']
    del c['readinessProbe'], c['ports']
    client = dict(apiVersion='v1', kind='Pod',
                  metadata=dict(name='client', namespace=namespace, labels=labels), spec=client_spec)
    svc = dict(apiVersion='v1', kind='Service',
               metadata=dict(name=NAME, namespace=namespace, labels=labels),
               spec=dict(type='ClusterIP', selector={OWNER: owner, 'app': NAME},
                         ports=[dict(port=80, targetPort=8080)]))
    return [ns, dep, svc, client]


class Lab:
    def __init__(self, args):
        self.a = args
        self.base = ['kubectl', '--kubeconfig', args.kubeconfig, '--context', args.context,
                     '--request-timeout=6s']
        self.ids = {}
        self.nsuid = None
        self.original_rs = None
        self.bad_rs = None
        self.pod_uids = set()
        self.template = None

    def k(self, args, obj=None, check=True, timeout=12):
        p = subprocess.run(self.base + args, input=json.dumps(obj) if obj is not None else None,
                           text=True, capture_output=True, timeout=timeout)
        if check and p.returncode:
            emit('kubectl_error', action=' '.join(args[:3]), rc=p.returncode, detail=p.stderr[:700])
        require(not check or p.returncode == 0, 'kubectl failed: ' + ' '.join(args[:2]))
        return p

    def get(self, resource, name=None):
        a = ['get', resource] + ([name] if name else []) + ['-o', 'json']
        if resource not in ('nodes', 'namespace'):
            a += ['-n', self.a.namespace]
        return json.loads(self.k(a).stdout)

    def node(self):
        nodes = self.get('nodes')['items']
        require(len(nodes) == 1 and nodes[0]['metadata']['uid'] == self.a.confirm_node_uid,
                'Target node identity changed')
        cond = {x['type']: x['status'] for x in nodes[0]['status']['conditions']}
        require(cond.get('Ready') == 'True' and all(cond.get(k) == 'False' for k in
                ('MemoryPressure', 'DiskPressure', 'PIDPressure')), 'Node health gate failed')
        return cond

    def ns(self):
        x = self.get('namespace', self.a.namespace)
        require(x['metadata']['uid'] == self.nsuid, 'Namespace UID changed')
        self.labels(x)
        return x

    def labels(self, x):
        labels = x['metadata'].get('labels', {})
        require(labels.get(OWNER) == self.a.owner and labels.get(MANAGED) == MANAGER,
                'Ownership labels changed')

    def bind(self, resource, x):
        self.labels(x)
        key = (resource, x['metadata']['name'])
        uid = x['metadata']['uid']
        require(self.ids.get(key, uid) == uid, 'Object UID changed')
        if key not in self.ids:
            self.ids[key] = uid
            emit('identified', resource=resource, name=key[1], uid=uid)
        return x

    def own(self, resource, name):
        self.ns()
        x = self.get(resource, name)
        require(self.ids.get((resource, name)) == x['metadata']['uid'], 'Unknown or changed object UID')
        self.labels(x)
        return x

    @staticmethod
    def owner(x, uid, kind):
        refs = x['metadata'].get('ownerReferences') or []
        return len(refs) == 1 and refs[0].get('controller') is True and refs[0].get('uid') == uid and refs[0].get('kind') == kind

    def pod_guards(self, p):
        s = p['spec']
        require(s.get('automountServiceAccountToken') is False, 'Token automount drift')
        require(not any(s.get(k) for k in ('hostNetwork', 'hostPID', 'hostIPC', 'initContainers', 'ephemeralContainers')), 'Execution mode drift')
        require(len(s['containers']) == 1 and len(s.get('volumes', [])) == 1 and
                s['volumes'][0].get('emptyDir', {}).get('sizeLimit') == '1Mi', 'Container or volume drift')
        require(s['securityContext'].get('runAsNonRoot') is True and s['securityContext'].get('runAsUser') == 65534
                and s['securityContext'].get('seccompProfile') == {'type': 'RuntimeDefault'}, 'Pod security drift')
        require(s.get('activeDeadlineSeconds') == (600 if p['metadata']['name'] == 'client' else None), 'Pod lifetime drift')
        c = s['containers'][0]
        require(c['image'] == self.a.image and c['imagePullPolicy'] == 'Never', 'Image drift')
        require(c['resources'] == manifests(self.a.namespace, self.a.owner, self.a.image)[1]['spec']['template']['spec']['containers'][0]['resources'], 'Resource drift')
        sec = c['securityContext']
        require(sec.get('allowPrivilegeEscalation') is False and sec.get('readOnlyRootFilesystem') is True
                and sec.get('capabilities') == {'drop': ['ALL']} and not sec.get('privileged'), 'Container security drift')
        expected = manifests(self.a.namespace, self.a.owner, self.a.image)
        client = p['metadata']['name'] == 'client'
        original = expected[3]['spec']['containers'][0] if client else expected[1]['spec']['template']['spec']['containers'][0]
        require(c['command'] == original['command'] and c['volumeMounts'] == original['volumeMounts'], 'Pod command drift')
        if not client:
            require(c['readinessProbe']['exec']['command'] in (GOOD, BAD), 'Readiness condition drift')

    def create(self, obj):
        resource, name = obj['kind'].lower(), obj['metadata']['name']
        if resource != 'namespace':
            self.ns()
        self.node()
        self.k(['create', '--dry-run=server', '-f', '-', '-o', 'json'], obj)
        # A timeout is reconciled only for this exact unique name and reviewed payload.
        try:
            x = json.loads(self.k(['create', '-f', '-', '-o', 'json'], obj).stdout)
        except (RuntimeError, subprocess.TimeoutExpired):
            x = self.get(resource, name)
            self.labels(x)
            require(not x['metadata'].get('ownerReferences'), 'Unexpected create owner')
            emit('create_reconciled', resource=resource, name=name)
        self.bind(resource, x)
        if resource == 'namespace':
            self.nsuid = x['metadata']['uid']
            emit('namespace_created', namespace=self.a.namespace, uid=self.nsuid, owner=self.a.owner)
        if resource == 'pod':
            self.pod_guards(x)
        if resource == 'deployment':
            self.template = copy.deepcopy(x['spec']['template'])

    def snapshot(self):
        self.ns()
        d = self.own('deployment', NAME)
        ds = self.get('deployments')['items']
        require(len(ds) == 1 and ds[0]['metadata']['uid'] == d['metadata']['uid'], 'Unexpected Deployment')
        require(d['spec']['replicas'] == 1 and d['spec']['strategy']['rollingUpdate'] == {'maxSurge': 1, 'maxUnavailable': 0}, 'Deployment strategy drift')
        if self.template:
            normalized = copy.deepcopy(d['spec']['template'])
            normalized['spec']['containers'][0]['readinessProbe']['exec']['command'] = GOOD
            require(normalized == self.template, 'Unexpected Pod template drift')
        rs = self.get('replicasets')['items']
        require(len(rs) <= 2, 'Unexpected ReplicaSet count')
        by_uid = {}
        for r in rs:
            require(self.owner(r, d['metadata']['uid'], 'Deployment'), 'ReplicaSet owner mismatch')
            self.bind('replicaset', r)
            require(r['spec']['replicas'] <= 1, 'ReplicaSet budget exceeded')
            probe = r['spec']['template']['spec']['containers'][0]['readinessProbe']['exec']['command']
            require(probe in (GOOD, BAD), 'Unexpected ReplicaSet template')
            by_uid[r['metadata']['uid']] = r
        pods = self.get('pods')['items']
        require(len(pods) <= 3, 'Pod budget exceeded')
        projected = []
        for p in pods:
            self.pod_guards(p)
            self.pod_uids.add(p['metadata']['uid'])
            if p['metadata']['name'] == 'client':
                require(self.ids.get(('pod', 'client')) == p['metadata']['uid'] and not p['metadata'].get('ownerReferences'), 'Client identity drift')
                relation = 'client'
            else:
                matches = [r for r in rs if self.owner(p, r['metadata']['uid'], 'ReplicaSet')]
                require(len(matches) == 1, 'Pod ReplicaSet owner mismatch')
                r = matches[0]
                self.bind('pod', p)
                relation = 'original' if r['metadata']['uid'] == self.original_rs else 'candidate'
            ready = any(c['type'] == 'Ready' and c['status'] == 'True' for c in p['status'].get('conditions', []))
            projected.append(dict(name=p['metadata']['name'], uid=p['metadata']['uid'], role=relation,
                                  replicaSetUID=(p['metadata'].get('ownerReferences') or [{}])[0].get('uid'),
                                  ownerMatches=True, phase=p['status']['phase'], ready=ready,
                                  terminating=bool(p['metadata'].get('deletionTimestamp')),
                                  restarts=sum(c['restartCount'] for c in p['status'].get('containerStatuses', []))))
        svc = self.own('service', NAME)
        require(svc['spec']['type'] == 'ClusterIP' and svc['spec']['selector'] == {OWNER: self.a.owner, 'app': NAME}
                and svc['spec']['ports'][0]['targetPort'] == 8080 and not svc['spec'].get('externalIPs'), 'Service drift')
        slices = self.get('endpointslices')['items']
        points = []
        for s in slices:
            require(self.owner(s, svc['metadata']['uid'], 'Service') and
                    s['metadata']['labels'].get('kubernetes.io/service-name') == NAME, 'EndpointSlice owner mismatch')
            # EndpointSlice labels belong to its controller; bind UID separately.
            key = ('endpointslice', s['metadata']['name'])
            require(self.ids.get(key, s['metadata']['uid']) == s['metadata']['uid'], 'EndpointSlice UID drift')
            self.ids[key] = s['metadata']['uid']
            for e in s.get('endpoints') or []:
                target = e.get('targetRef', {})
                live_match = any(p['uid'] == target.get('uid') and p['role'] != 'client' for p in projected)
                require(live_match or target.get('uid') in self.pod_uids, 'Endpoint target mismatch')
                points.append(dict(podUID=target['uid'], ready=e.get('conditions', {}).get('ready') is True,
                                   targetKnownPod=True, targetMatchesLivePod=live_match))
        if ('pod', 'client') in self.ids:
            self.own('pod', 'client')
        q = self.k(['exec', '-n', self.a.namespace, 'client', '--', 'wget', '-T', '2', '-q', '-O', '-',
                    'http://' + svc['spec']['clusterIP'] + ':80/'], check=False)
        result = dict(deployment=dict(generation=d['metadata']['generation'],
                      observedGeneration=d['status'].get('observedGeneration', 0), desired=d['spec']['replicas'],
                      replicas=d['status'].get('replicas', 0), updated=d['status'].get('updatedReplicas', 0),
                      ready=d['status'].get('readyReplicas', 0), available=d['status'].get('availableReplicas', 0),
                      conditions=[{k: c.get(k) for k in ('type', 'status', 'reason', 'lastUpdateTime', 'lastTransitionTime')}
                                  for c in d['status'].get('conditions', [])]),
                      replicaSets=[dict(uid=r['metadata']['uid'], ownerUID=r['metadata']['ownerReferences'][0]['uid'],
                                        ownerMatchesDeployment=True, original=r['metadata']['uid'] == self.original_rs,
                                        probe=r['spec']['template']['spec']['containers'][0]['readinessProbe']['exec']['command'],
                                        desired=r['spec']['replicas'], replicas=r['status'].get('replicas', 0),
                                        ready=r['status'].get('readyReplicas', 0)) for r in rs],
                      pods=projected, endpointSlices=dict(count=len(slices), endpoints=points,
                                                         ready=sum(p['ready'] for p in points), ownerMatchesService=True),
                      request=dict(rc=q.returncode, body=q.stdout.strip()))
        return result

    def observe(self, phase, predicate, seconds, optional=False):
        end = time.monotonic() + seconds
        while True:
            self.node()
            s = self.snapshot()
            if predicate(s):
                emit('observation', phase=phase, **s)
                return s
            if time.monotonic() >= end:
                emit('observation_timeout', phase=phase, **s)
                if optional:
                    return s
                raise RuntimeError('Observation timeout: ' + phase)
            time.sleep(2)

    def patch_probe(self, before, after):
        self.node()
        d = self.own('deployment', NAME)
        path = '/spec/template/spec/containers/0/readinessProbe/exec/command'
        patch = [dict(op='test', path='/metadata/uid', value=d['metadata']['uid']),
                 dict(op='test', path='/metadata/resourceVersion', value=d['metadata']['resourceVersion']),
                 dict(op='test', path=path, value=before), dict(op='replace', path=path, value=after)]
        self.k(['patch', 'deployment', NAME, '-n', self.a.namespace, '--type=json', '-p', json.dumps(patch),
                '--dry-run=server', '-o', 'name'])
        x = json.loads(self.k(['patch', 'deployment', NAME, '-n', self.a.namespace, '--type=json',
                              '-p', json.dumps(patch), '-o', 'json']).stdout)
        emit('probe_patch', generation=x['metadata']['generation'], before=before, after=after,
             targetUIDMatches=x['metadata']['uid'] == d['metadata']['uid'])
        return x['metadata']['generation']

    @staticmethod
    def serving(s):
        return s['request'] == dict(rc=0, body=BODY) and s['endpointSlices']['ready'] == 1

    def inventory(self):
        self.ns()
        # Check every discoverable namespaced resource by names only, including Secrets.
        resources = self.k(['api-resources', '--verbs=list', '--namespaced=true', '-o', 'name'], timeout=15).stdout.split()
        allowed = {
            'deployments.apps': {NAME}, 'replicasets.apps': {n for (r, n) in self.ids if r == 'replicaset'},
            'pods': {n for (r, n) in self.ids if r == 'pod'}, 'services': {NAME},
            'endpointslices.discovery.k8s.io': {n for (r, n) in self.ids if r == 'endpointslice'},
            'endpoints': {NAME}, 'serviceaccounts': {'default'}, 'configmaps': {'kube-root-ca.crt'}}
        event_count = 0
        for resource in resources:
            if resource in ('events', 'events.events.k8s.io'):
                ev = self.get(resource)['items']
                known = set(self.ids.values()) | self.pod_uids
                require(all((e.get('involvedObject') or e.get('regarding') or {}).get('uid') in known for e in ev), 'Unknown Event owner')
                event_count += len(ev)
                continue
            names = self.k(['get', resource, '-n', self.a.namespace, '-o', 'name']).stdout.split()
            names = {n.rsplit('/', 1)[-1] for n in names}
            require(names <= allowed.get(resource, set()), 'Unknown Namespace object: stop cleanup (' + resource + ')')
        emit('inventory', discoverableTypes=len(resources), unknownObjects=0, events=event_count)

    def cleanup(self):
        if not self.nsuid:
            return
        self.ns()
        deployments = self.get('deployments')['items']
        for d in deployments:
            require(self.ids.get(('deployment', d['metadata']['name'])) == d['metadata']['uid'], 'Unknown Deployment: stop cleanup')
            self.labels(d)
        rs = self.get('replicasets')['items']
        require(len(rs) <= 2, 'Unexpected ReplicaSet count: stop cleanup')
        for r in rs:
            require(len(deployments) == 1 and self.owner(r, deployments[0]['metadata']['uid'], 'Deployment'), 'Unknown ReplicaSet owner: stop cleanup')
            self.bind('replicaset', r)
            require(r['spec']['replicas'] <= 1, 'ReplicaSet budget exceeded: stop cleanup')
            require(r['spec']['template']['spec']['containers'][0]['readinessProbe']['exec']['command'] in (GOOD, BAD), 'Unknown ReplicaSet condition')
        pods = self.get('pods')['items']
        require(len(pods) <= 3, 'Pod budget exceeded: stop cleanup')
        for pod in pods:
            if pod['metadata']['name'] == 'client':
                require(self.ids.get(('pod', 'client')) == pod['metadata']['uid'] and not pod['metadata'].get('ownerReferences'), 'Unknown client: stop cleanup')
            else:
                require(any(self.owner(pod, r['metadata']['uid'], 'ReplicaSet') for r in rs), 'Unknown Pod owner: stop cleanup')
            self.bind('pod', pod)
            self.pod_guards(pod)
            self.pod_uids.add(pod['metadata']['uid'])
        services = self.get('services')['items']
        for svc in services:
            require(self.ids.get(('service', svc['metadata']['name'])) == svc['metadata']['uid'], 'Unknown Service: stop cleanup')
            self.labels(svc)
        for s in self.get('endpointslices')['items']:
            require(len(services) == 1 and self.owner(s, services[0]['metadata']['uid'], 'Service'), 'Unknown EndpointSlice: stop cleanup')
            key = ('endpointslice', s['metadata']['name'])
            require(self.ids.get(key, s['metadata']['uid']) == s['metadata']['uid'], 'EndpointSlice UID drift')
            self.ids[key] = s['metadata']['uid']
        self.inventory()
        self.ns()
        self.k(['delete', 'namespace', self.a.namespace, '--wait=true', '--timeout=65s'], timeout=75)
        require(not self.k(['get', 'namespace', self.a.namespace, '--ignore-not-found', '-o', 'name']).stdout.strip(),
                'Namespace remains')
        emit('cleanup', namespace=self.a.namespace, namespaceUID=self.nsuid, namespaceRemaining=0,
             knownPodUIDs=sorted(self.pod_uids), ownedWorkloadsRemaining=0)

    def run(self):
        require(self.a.confirm_target == self.a.context, 'Context confirmation mismatch')
        conditions = self.node()
        require(not self.k(['get', 'namespace', self.a.namespace, '--ignore-not-found', '-o', 'name']).stdout.strip(),
                'Namespace already exists')
        emit('preflight', nodeConditions=conditions,
             version=json.loads(self.k(['version', '-o', 'json']).stdout)['serverVersion']['gitVersion'])
        def interrupted(signum, frame):
            signal.alarm(0)
            raise RuntimeError('Experiment interrupted or overall deadline reached')
        signal.signal(signal.SIGTERM, interrupted)
        signal.signal(signal.SIGALRM, interrupted)
        signal.alarm(300)
        try:
            for obj in manifests(self.a.namespace, self.a.owner, self.a.image):
                self.create(obj)
            # Bind the original RS before assigning public original/candidate roles.
            end = time.monotonic() + 25
            while True:
                rs = self.get('replicasets')['items']
                if len(rs) == 1:
                    require(self.owner(rs[0], self.ids[('deployment', NAME)], 'Deployment'), 'Original RS owner mismatch')
                    self.original_rs = rs[0]['metadata']['uid']
                    break
                require(not rs and time.monotonic() < end, 'Original ReplicaSet did not appear')
                time.sleep(1)
            healthy = self.observe('healthy', lambda s: self.serving(s) and
                                   s['deployment']['observedGeneration'] == s['deployment']['generation'] and
                                   all(s['deployment'][k] == 1 for k in ('replicas', 'updated', 'ready', 'available')), 55)
            emit('baseline_identity', originalReplicaSetUID=self.original_rs,
                 deploymentUID=self.ids[('deployment', NAME)], initialGeneration=healthy['deployment']['generation'])
            generation = self.patch_probe(GOOD, BAD)
            stalled = self.observe('candidate_not_ready', lambda s: self.serving(s) and
                                  s['deployment']['observedGeneration'] == generation and len(s['replicaSets']) == 2 and
                                  any(p['role'] == 'original' and p['ready'] for p in s['pods']) and
                                  any(p['role'] == 'candidate' and p['phase'] == 'Running' and not p['ready'] for p in s['pods']), 40)
            self.bad_rs = next(r['uid'] for r in stalled['replicaSets'] if not r['original'])
            deadline = self.observe('progress_deadline_exceeded', lambda s: self.serving(s) and
                                    s['deployment']['observedGeneration'] == generation and
                                    any(c['type'] == 'Progressing' and c['status'] == 'False' and
                                        c['reason'] == 'ProgressDeadlineExceeded' for c in s['deployment']['conditions']), 70, optional=True)
            require(any(c['type'] == 'Available' and c['status'] == 'True' for c in deadline['deployment']['conditions']),
                    'Available condition missing')
            restored_generation = self.patch_probe(BAD, GOOD)
            recovered = self.observe('recovered', lambda s: self.serving(s) and
                                     s['deployment']['generation'] == restored_generation and
                                     s['deployment']['observedGeneration'] == restored_generation and
                                     all(s['deployment'][k] == 1 for k in ('replicas', 'updated', 'ready', 'available')) and
                                     len(s['endpointSlices']['endpoints']) == 1 and
                                     len([p for p in s['pods'] if p['role'] != 'client']) == 1 and
                                     any(r['uid'] == self.bad_rs and r['desired'] == r['replicas'] == 0 for r in s['replicaSets']) and
                                     any(r['uid'] == self.original_rs and r['desired'] == r['ready'] == 1 for r in s['replicaSets']) and
                                     any(c['type'] == 'Progressing' and c['status'] == 'True' for c in s['deployment']['conditions']), 55)
            emit('verified', originalReplicaSetReused=True, badReplicaSetScaledToZero=True,
                 generationObserved=recovered['deployment']['generation'] == recovered['deployment']['observedGeneration'])
        except BaseException as e:
            emit('failure', type=type(e).__name__, message=str(e)[:240])
            raise
        finally:
            signal.alarm(0)
            signal.alarm(150)
            try:
                self.cleanup()
            finally:
                signal.alarm(0)
        emit('complete', nodeConditions=self.node())


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--execute', action='store_true')
    p.add_argument('--context', default='REVIEW_CONTEXT')
    p.add_argument('--kubeconfig', default='REVIEW_KUBECONFIG')
    p.add_argument('--namespace', default='atlas-rollout-' + uuid.uuid4().hex[:10])
    p.add_argument('--owner', default=uuid.uuid4().hex)
    p.add_argument('--image', default='docker.io/library/busybox:1.36.1')
    p.add_argument('--confirm-target')
    p.add_argument('--confirm-node-uid')
    p.add_argument('--accept-temporary-namespace', action='store_true')
    p.add_argument('--cleanup-receipt')
    p.add_argument('--confirm-namespace-uid')
    a = p.parse_args()
    receipt = None
    if a.cleanup_receipt:
        with open(a.cleanup_receipt) as f:
            receipt = [json.loads(line) for line in f if line.strip()]
        created = [e for e in receipt if e.get('kind') == 'namespace_created']
        require(len(created) == 1, 'Receipt must identify one Namespace')
        a.namespace, a.owner = created[0]['namespace'], created[0]['owner']
    require(re.fullmatch(r'atlas-rollout-[a-z0-9]{6,32}', a.namespace), 'Invalid Namespace')
    require(re.fullmatch(r'[a-z0-9]{8,40}', a.owner), 'Invalid owner')
    require(re.fullmatch(r'(docker.io/)?library/busybox:[a-zA-Z0-9_.-]+', a.image), 'Use a reviewed cached BusyBox image')
    if not a.execute:
        print(json.dumps(dict(cleanupNamespace=a.namespace, uid=created[0]['uid']) if receipt else
                         dict(apiVersion='v1', kind='List', items=manifests(a.namespace, a.owner, a.image)),
                         ensure_ascii=False, indent=2))
        return
    require(a.accept_temporary_namespace and a.confirm_node_uid and a.confirm_target,
            'Explicit target and temporary Namespace confirmation required')
    require(a.confirm_target == a.context, 'Context confirmation mismatch')
    lab = Lab(a)
    if receipt:
        lab.node()
        lab.nsuid = created[0]['uid']
        require(a.confirm_namespace_uid == lab.nsuid, 'Namespace UID confirmation mismatch')
        for e in receipt:
            if e.get('kind') == 'identified':
                lab.ids[(e['resource'], e['name'])] = e['uid']
        if not lab.k(['get', 'namespace', a.namespace, '--ignore-not-found', '-o', 'name']).stdout.strip():
            emit('cleanup', namespaceRemaining=0, alreadyAbsent=True)
        else:
            lab.cleanup()
    else:
        lab.run()


if __name__ == '__main__':
    main()
