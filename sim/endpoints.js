export function serviceTargets(w,service){
 if(!service)return [];const ns=service.metadata.namespace,seen=new Set(),out=[];
 for(const slice of Object.values(w.objects).filter(o=>o.kind==='EndpointSlice'&&o.metadata.namespace===ns&&o.metadata.labels?.['kubernetes.io/service-name']===service.metadata.name))for(const endpoint of slice.endpoints||[]){if(!endpoint.conditions?.ready)continue;for(const ip of endpoint.addresses||[]){const pod=Object.values(w.objects).find(p=>p.kind==='Pod'&&p.metadata.namespace===ns&&p.status.podIP===ip&&(!endpoint.targetRef?.name||p.metadata.name===endpoint.targetRef.name));if(!pod?.status.containerStatuses?.some(c=>c.ready)||seen.has(ip))continue;const port=slice.ports?.[0]?.port;if(port!==8080||service.spec.ports?.[0]?.targetPort!==port)continue;seen.add(ip);out.push({pod,ip,port});}}
 return out;
}
export function entryAvailable(w,s){
 const name=s.id==='service-selector'?'atlas-web':s.id==='priority-chain'?'ingest-gw':s.config.workload,ns=s.config.namespace,key='Service/'+ns+'/'+name;
 if(!s.objects[key])return true;const service=w.objects[key];if(!service||service.spec.ports?.[0]?.targetPort!==8080)return false;
 const ep=w.objects['Endpoints/'+ns+'/'+name];return !!ep?.subsets?.some(subset=>subset.addresses?.some(a=>{const pod=w.objects['Pod/'+ns+'/'+a.targetRef?.name];return pod?.status.podIP===a.ip&&pod.status.containerStatuses?.some(c=>c.ready);}));
}
