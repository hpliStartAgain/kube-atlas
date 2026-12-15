#!/usr/bin/env python3
"""A fixed bounded container, OverlayFS and private veth/bridge HTTP comparison."""
import argparse
import ctypes
import json
import os
from pathlib import Path
import re
import resource
import secrets
import shutil
import signal
import subprocess
import sys
import time

MIB = 1024 * 1024
PLAN = {
    "id": "linux-container-stack",
    "aggregateLimits": {"cpu.max": "100000 100000", "memory.max": "268435456", "memory.swap.max": "0", "pids.max": "64"},
    "containerLimits": {"cpu.max": "100000 100000", "memory.max": "134217728", "memory.swap.max": "0", "pids.max": "32"},
    "phases": ["verify-private-namespaces", "overlay-copy-up", "runc-create", "private-network", "normal", "port-down", "recovered", "cleanup"],
    "requests": 3, "serverDeadlineSeconds": 20, "deadlineSeconds": 90, "fileBudgetMiB": 256,
    "requires": "disposable Linux root, cgroup v2 cpu/memory/pids already enabled, runc, ip, unshare, nsenter, mount, umount; trusted self-built static container-init",
    "execution": "--run --consent disposable-linux --binary ./container-init",
}


def command(args, timeout=8, check=True, cwd=None, preexec_fn=None, pass_fds=(), env=None):
    p = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                         cwd=cwd, preexec_fn=preexec_fn, pass_fds=pass_fds, env=env, start_new_session=True)
    try:
        out, err = p.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        os.killpg(p.pid, signal.SIGKILL); p.communicate()
        raise RuntimeError("command timeout: " + args[0])
    result = {"rc": p.returncode, "out": out.strip(), "err": err.strip()[:1600]}
    if check and p.returncode:
        raise RuntimeError("command failed: " + args[0] + ": " + err[:1000])
    return result


def run(*args):
    return command(list(args))["out"]


def stat_map(file):
    return {k: int(v) for k, v in (x.split() for x in file.read_text().splitlines())}


def limits(group):
    return {key: (group / key).read_text().strip() for key in PLAN["aggregateLimits"]}


def bounded(group, drop_user=False):
    def setup():
        (group / "cgroup.procs").write_text(str(os.getpid()))
        resource.setrlimit(resource.RLIMIT_FSIZE, (16*MIB, 16*MIB))
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        resource.setrlimit(resource.RLIMIT_NOFILE, (128, 128))
        if drop_user:
            os.chdir("/")
            os.setgroups([]); os.setgid(65534); os.setuid(65534)
            if ctypes.CDLL(None, use_errno=True).prctl(38, 1, 0, 0, 0) != 0:
                raise RuntimeError("no_new_privs setup failed")
    return setup


def remove_group(group):
    if (group / "cgroup.kill").exists():
        (group / "cgroup.kill").write_text("1")
    elif (group / "cgroup.procs").read_text().strip():
        raise RuntimeError("owned cgroup is nonempty without cgroup.kill")
    for child in group.iterdir():
        if child.is_dir():
            remove_group(child)
    for _ in range(100):
        if not (group / "cgroup.procs").read_text().strip():
            group.rmdir(); return
        time.sleep(.02)
    raise RuntimeError("owned cgroup did not empty")


def ns(pid, kind):
    return os.readlink("/proc/%s/ns/%s" % (pid, kind))


def private_links():
    return json.loads(run("ip", "-j", "link", "show"))


def mounted_readonly(target):
    lines = [x.split() for x in Path("/proc/self/mountinfo").read_text().splitlines()]
    return any(x[4] == str(target) and "ro" in x[5].split(",") for x in lines)


def inner(args):
    root = Path("/opt/kube-atlas-capstone-" + args.run_id)
    work = root / "work"
    group = Path("/sys/fs/cgroup/kube-atlas-capstone-" + args.run_id)
    if Path("/proc/self/cgroup").read_text().strip() != "0::/" + group.name + "/control":
        raise SystemExit("internal stage requires the owned bounded control cgroup")
    if root.is_symlink() or (root / ".owner").read_text().strip() != args.run_id:
        raise SystemExit("workspace identity mismatch")
    state_root = work / "runtime"
    bundle = work / "bundle"
    lower, upper, scratch, merged = [work / x for x in ["lower", "upper", "scratch", "merged"]]
    cid = "atlas-" + args.run_id
    prefix = ["runc", "--root", str(state_root)]
    result = {"steps": [], "checks": {}, "cleanup": {}}
    overlay_mounted = lower_mounted = isolated = False
    started = time.monotonic()
    def interrupt(signum, frame):
        raise RuntimeError("private stage interrupted or expired")
    for signum in [signal.SIGALRM, signal.SIGTERM, signal.SIGHUP, signal.SIGINT]:
        signal.signal(signum, interrupt)
    signal.alarm(60)
    def rc(*argv, check=True):
        return command(prefix + list(argv), timeout=8, check=check, cwd=str(bundle))
    def current_state(check=True):
        value = rc("state", cid, check=check)
        return json.loads(value["out"]) if value["rc"] == 0 else None
    def record(phase, value):
        result["steps"].append({"phase": phase, **value})
    try:
        own_net, own_mnt = ns("self", "net"), ns("self", "mnt")
        first_links = [x["ifname"] for x in private_links()]
        identity_checks = {"outerNetDifferentFromHost": own_net != args.host_net,
                           "outerMountDifferentFromHost": own_mnt != args.host_mnt,
                           "initialOnlyLoopback": first_links == ["lo"]}
        if not all(identity_checks.values()):
            raise RuntimeError("outer namespace isolation gate failed")
        isolated = True
        # This propagation change occurs only after verifying a distinct mount namespace.
        run("mount", "--make-rprivate", "/")
        no_propagation = all(not any(x.startswith(("shared:", "master:")) for x in line.split()[6:line.split().index("-")])
                             for line in Path("/proc/self/mountinfo").read_text().splitlines())
        if not no_propagation:
            raise RuntimeError("private mount propagation gate failed")
        record("isolation", {**identity_checks, "mountPropagationPrivate": no_propagation, "initialLinkNames": first_links,
                              "aggregateLimits": limits(group)})
        for directory in [state_root, bundle, lower, upper, scratch, merged]:
            directory.mkdir()
        for sub in ["state", "proc", "dev", "tmp", "sys", "sys/fs", "sys/fs/cgroup"]:
            (lower / sub).mkdir(exist_ok=True)
        shutil.copyfile(root / "container-init", lower / "container-init")
        (lower / "container-init").chmod(0o555)
        (lower / "state/marker.txt").write_text("base-marker\n")
        (lower / "state/marker.txt").chmod(0o444)
        for path in lower.rglob("*"):
            if path.is_dir(): path.chmod(0o555)
        lower.chmod(0o555)
        run("mount", "--bind", str(lower), str(lower)); lower_mounted = True
        run("mount", "-o", "remount,bind,ro", str(lower))
        if not mounted_readonly(lower):
            raise RuntimeError("lower layer is not readonly")
        run("mount", "-t", "overlay", "overlay", "-o", "lowerdir=%s,upperdir=%s,workdir=%s" % (lower, upper, scratch), str(merged))
        overlay_mounted = True
        (merged / "state/marker.txt").write_text("copy-up-marker\n")
        rootfs = {"lowerMarker": (lower/"state/marker.txt").read_text().strip(),
                  "upperMarker": (upper/"state/marker.txt").read_text().strip(),
                  "mergedMarker": (merged/"state/marker.txt").read_text().strip(), "lowerReadOnly": mounted_readonly(lower)}
        if rootfs != {"lowerMarker":"base-marker", "upperMarker":"copy-up-marker", "mergedMarker":"copy-up-marker", "lowerReadOnly":True}:
            raise RuntimeError("copy-up comparison failed")
        record("rootfs", rootfs)
        container_group = group / "container"
        config = {"ociVersion": "1.2.0", "root": {"path": str(merged), "readonly": True}, "hostname": "lab-container",
                  "process": {"terminal": False, "user": {"uid":65534, "gid":65534}, "args":["/container-init", "serve"],
                              "env":["GOMAXPROCS=2", "PATH=/"], "cwd":"/", "noNewPrivileges":True,
                              "capabilities":{key:[] for key in ["bounding","effective","inheritable","permitted","ambient"]},
                              "rlimits":[{"type":"RLIMIT_NOFILE","soft":64,"hard":64}]},
                  "mounts":[{"destination":"/proc","source":"proc","type":"proc","options":["nosuid","nodev","noexec"]},
                            {"destination":"/dev","source":"tmpfs","type":"tmpfs","options":["nosuid","noexec","size=1m","mode=755"]},
                            {"destination":"/sys/fs/cgroup","source":str(container_group),"type":"bind","options":["bind","ro","nosuid","nodev","noexec"]}],
                  "linux":{"cgroupsPath":"/"+group.name+"/container", "rootfsPropagation":"private",
                           "namespaces":[{"type":x} for x in ["pid","mount","uts","ipc","network","cgroup"]],
                           "resources":{"cpu":{"quota":100000,"period":100000},"memory":{"limit":134217728},
                                        "pids":{"limit":32},"unified":{"memory.swap.max":"0"}}}}
        (bundle/"config.json").write_text(json.dumps(config,indent=2))
        out, err = work / "server.stdout", work / "server.stderr"
        with out.open("w") as stdout, err.open("w") as stderr:
            create = subprocess.Popen(prefix+["create","--bundle",str(bundle),cid], stdout=stdout, stderr=stderr, start_new_session=True)
            try: create.wait(timeout=8)
            except subprocess.TimeoutExpired:
                os.killpg(create.pid,signal.SIGKILL); create.wait(timeout=2)
                raise RuntimeError("runc create timed out")
        if create.returncode:
            raise RuntimeError("runc create failed: " + err.read_text()[:1400])
        created = current_state(); pid = created["pid"]
        container_ns = {kind: ns(pid,kind) for kind in ["net","mnt","pid","cgroup"]}
        checks = {"containerNetDifferentFromOuter": container_ns["net"] != own_net,
                  "containerNetDifferentFromHost": container_ns["net"] != args.host_net,
                  "containerMountDifferentFromOuter": container_ns["mnt"] != own_mnt,
                  "containerPidNamespaceDifferent": container_ns["pid"] != ns("self","pid"),
                  "containerCgroupNamespaceDifferent": container_ns["cgroup"] != ns("self","cgroup")}
        if not all(checks.values()):
            raise RuntimeError("container namespace isolation gate failed")
        host_limits = limits(container_group)
        if host_limits != PLAN["containerLimits"]:
            raise RuntimeError("container cgroup limits differ")
        record("created", {"runtimeStatus": created["status"], **checks, "containerLimits":host_limits})
        run("ip","link","set","lo","up")
        run("ip","link","add","br-lab","type","bridge")
        run("ip","address","add","192.0.2.1/24","dev","br-lab")
        run("ip","link","set","br-lab","up")
        run("ip","link","add","bridge-port","type","veth","peer","name","container-port")
        run("ip","link","set","container-port","netns",str(pid))
        run("ip","link","set","bridge-port","master","br-lab")
        run("ip","link","set","bridge-port","up")
        def in_container(*argv):
            return run("nsenter","--target",str(pid),"--net","--",*argv)
        in_container("ip","link","set","lo","up")
        in_container("ip","address","add","192.0.2.2/24","dev","container-port")
        in_container("ip","link","set","container-port","up")
        outer_routes=json.loads(run("ip","-j","route","show"))
        container_routes=json.loads(in_container("ip","-j","route","show"))
        if any(x.get("dst")=="default" for x in outer_routes+container_routes):
            raise RuntimeError("unexpected default route in private domain")
        members=json.loads(run("ip","-j","link","show","master","br-lab"))
        record("network", {"path":["client","br-lab","bridge-port","container-port","server"],
                           "bridgePorts":[x["ifname"] for x in members], "outerHasDefaultRoute":False,
                           "containerHasDefaultRoute":False,"clientNetworkDifferentFromHost":True})
        rc("start",cid)
        ready = False
        for _ in range(100):
            if any(json.loads(line).get("phase")=="server-ready" for line in out.read_text().splitlines() if line.strip()):
                ready=True; break
            if current_state()["status"] != "running": break
            time.sleep(.02)
        if not ready:
            raise RuntimeError("fixed server was not ready: "+err.read_text()[:1000])
        def client():
            # An already-open trusted executable fd avoids opening the private workspace to uid 65534.
            fd=os.open(str(root/"container-init"),os.O_RDONLY)
            try:
                call=command(["/proc/self/fd/%d"%fd,"client"],timeout=4,check=False,
                             preexec_fn=bounded(group/"client",True),pass_fds=(fd,),env={"GOMAXPROCS":"2","PATH":"/usr/bin:/bin"})
            finally:
                os.close(fd)
            if not call["out"]:
                raise RuntimeError("fixed client had no JSON output: "+call["err"])
            return {"exitCode":call["rc"], **json.loads(call["out"])}
        def phase(name,expected_up):
            before=current_state()
            port=json.loads(run("ip","-j","link","show","bridge-port"))[0]
            reply=client()
            after=current_state()
            value={"runtimeStatus":after["status"],"sameProcess":before["pid"]==after["pid"]==pid,
                   "bridgePortUp":"UP" in port["flags"],"client":reply}
            record(name,value)
            if value["runtimeStatus"]!="running" or not value["sameProcess"] or value["bridgePortUp"]!=expected_up:
                raise RuntimeError("runtime or link phase identity failed: "+name)
            if reply["clientUid"]!=65534 or reply["clientNoNewPrivs"]!="1" or reply["clientCapEff"]!="0000000000000000":
                raise RuntimeError("client identity verification failed")
            if name=="fault":
                if reply["exitCode"]!=2 or reply["connected"] or reply["httpStatus"]!=0:
                    raise RuntimeError("port-down did not fail the fixed request")
            else:
                body=reply.get("response",{})
                if reply["exitCode"]!=0 or reply["httpStatus"]!=200 or body.get("marker")!="copy-up-marker" or body.get("pid")!=1 or body.get("uid")!=65534 or body.get("gid")!=65534 or body.get("noNewPrivs")!="1" or body.get("capEff")!="0000000000000000" or not body.get("rootReadOnly") or not body.get("cgroupReadOnly") or body.get("cgroupLimits")!=host_limits:
                    raise RuntimeError("fixed successful response verification failed: "+name)
        phase("normal",True)
        run("ip","link","set","bridge-port","down")
        phase("fault",False)
        run("ip","link","set","bridge-port","up")
        phase("recovered",True)
        result["checks"]={"isolationVerified":True,"copyUpVerified":True,"containerIdentityAndLimitsVerified":True,
                          "normalFaultRecovery":True,"sameContainerThroughout":True,"clientNonRoot":True}
    except Exception as e:
        result["error"]=str(e)
    finally:
        signal.alarm(0)
        cleanup=result["cleanup"]
        errors=[]
        def clean(label, action):
            try: action()
            except Exception as e: errors.append(label+": "+str(e))
        if isolated:
            def restore_port():
                if "bridge-port" in [x["ifname"] for x in private_links()]:
                    run("ip","link","set","bridge-port","up")
            clean("restore-own-port",restore_port)
        if bundle.exists() and state_root.exists():
            def runtime_cleanup():
                status=current_state(check=False)
                cleanup["runtimeStatusBeforeStop"]=status["status"] if status else "absent"
                if status and status["status"]=="running":
                    rc("kill",cid,"TERM",check=False)
                    for _ in range(30):
                        status=current_state(check=False)
                        if not status or status["status"]=="stopped":break
                        time.sleep(.1)
                if status and status["status"]!="stopped":rc("kill",cid,"KILL",check=False)
                status=current_state(check=False)
                cleanup["stoppedBeforeDelete"]=bool(status and status["status"]=="stopped")
                deleted=rc("delete","--force",cid,check=False)
                cleanup["deleteExitCode"]=deleted["rc"]
                cleanup["stateAbsent"]=current_state(check=False) is None
                listing=json.loads(rc("list","--format","json")["out"] or "null") or []
                cleanup["runtimeListEmpty"]=listing==[]
                if not cleanup["stateAbsent"] or not cleanup["runtimeListEmpty"]:
                    raise RuntimeError("owned runtime state remains")
                container_group=group/"container"
                if container_group.exists():remove_group(container_group)
                cleanup["containerCgroupAbsent"]=not container_group.exists()
                for name in ["server.stdout","server.stderr"]:
                    if (work/name).exists():cleanup[name]=(work/name).read_text()[:3000]
            clean("runc",runtime_cleanup)
        if isolated:
            def network_cleanup():
                names=[x["ifname"] for x in private_links()]
                for name in ["bridge-port","br-lab"]:
                    if name in names:run("ip","link","delete",name)
                cleanup["privateLinksOnlyLoopback"]=[x["ifname"] for x in private_links()]==["lo"]
            clean("private-network",network_cleanup)
        if overlay_mounted:
            def unmount_overlay():
                run("umount",str(merged));cleanup["overlayUnmounted"]=True
            clean("overlay",unmount_overlay)
        if lower_mounted:
            def unmount_lower():
                run("umount",str(lower));cleanup["lowerUnmounted"]=True
            clean("lower",unmount_lower)
        cleanup["errors"]=errors
        result["elapsedSeconds"]=round(time.monotonic()-started,6)
        print(json.dumps(result,indent=2))
    if result.get("error") or errors or not all(result["checks"].values()) or len(result["checks"])!=6:
        raise SystemExit(1)


def main(args):
    if not args.run:
        print(json.dumps(PLAN,indent=2));return
    if args.consent!="disposable-linux":
        raise SystemExit("consent required: --consent disposable-linux")
    if sys.platform!="linux" or os.geteuid()!=0:
        raise SystemExit("requires root on a disposable Linux")
    for name in ["runc","unshare","nsenter","ip","mount","umount"]:
        if not shutil.which(name):raise SystemExit("missing required tool: "+name)
    identity=args.run_id or secrets.token_hex(4)
    if not re.fullmatch("[a-f0-9]{8}",identity):raise SystemExit("run-id must be 8 lowercase hex characters")
    root=Path("/opt/kube-atlas-capstone-"+identity)
    group=Path("/sys/fs/cgroup/kube-atlas-capstone-"+identity)
    enabled=set(Path("/sys/fs/cgroup/cgroup.subtree_control").read_text().split())
    if not {"cpu","memory","pids"}<=enabled:raise SystemExit("existing cpu/memory/pids delegation required")
    available=int(next(x.split()[1] for x in Path("/proc/meminfo").read_text().splitlines() if x.startswith("MemAvailable:")))
    if available<1024*1024 or shutil.disk_usage("/opt").free<512*MIB:raise SystemExit("insufficient preflight capacity")
    binary=Path(args.binary).resolve()
    if not binary.is_file() or binary.is_symlink() or binary.stat().st_size>12*MIB:raise SystemExit("trusted static binary of at most 12 MiB required")
    if group.exists():raise SystemExit("cgroup conflict")
    created_root=not root.exists()
    if not created_root and (root.is_symlink() or root.stat().st_uid!=0 or (root/".owner").is_symlink() or (root/".owner").read_text().strip()!=identity):
        raise SystemExit("workspace conflict")
    work=root/"work"
    if work.exists():raise SystemExit("work directory conflict")
    result={"schemaVersion":1,"date":time.strftime("%Y-%m-%d"),"kernel":os.uname().release,
            "versions":{"runc":run("runc","--version"),"unshare":run("unshare","--version"),"ip":run("ip","-Version"),"python":sys.version.split()[0]},
            "cleanup":{}}
    host_net,host_mnt=ns("self","net"),ns("self","mnt")
    owned=False
    started=time.monotonic()
    def interrupted(signum,frame):raise RuntimeError("experiment interrupted or expired")
    for signum in [signal.SIGALRM,signal.SIGTERM,signal.SIGINT,signal.SIGHUP]:signal.signal(signum,interrupted)
    signal.alarm(90)
    try:
        if created_root:
            root.mkdir(mode=0o700);(root/".owner").write_text(identity)
        if binary!=root/"container-init":shutil.copyfile(binary,root/"container-init")
        (root/"container-init").chmod(0o555)
        work.mkdir(mode=0o700)
        group.mkdir();owned=True
        for key,value in PLAN["aggregateLimits"].items():(group/key).write_text(value)
        (group/"memory.oom.group").write_text("1")
        (group/"cgroup.subtree_control").write_text("+cpu +memory +pids")
        for name,memory,pids in [("control",64*MIB,32),("client",64*MIB,16)]:
            leaf=group/name;leaf.mkdir();(leaf/"memory.max").write_text(str(memory));(leaf/"pids.max").write_text(str(pids))
        result["aggregateLimits"]=limits(group)
        before={name:stat_map(group/(name+".events")) for name in ["memory","pids"]}
        call=command(["unshare","--mount","--net","--propagation","unchanged","--",sys.executable,str(Path(__file__).resolve()),
                      "--internal","--run-id",identity,"--host-net",host_net,"--host-mnt",host_mnt],timeout=75,check=False,preexec_fn=bounded(group/"control"),
                     env={"PATH":os.environ.get("PATH","/usr/sbin:/usr/bin:/bin"),"GOMAXPROCS":"2"})
        result["privateWorkerExitCode"]=call["rc"]
        result["privateWorkerStderr"]=call["err"]
        result["private"]=json.loads(call["out"]) if call["out"] else {}
        after={name:stat_map(group/(name+".events")) for name in ["memory","pids"]}
        result["eventDeltas"]={name:{key:after[name][key]-value for key,value in data.items()} for name,data in before.items()}
        result["noLimitEvents"]=all(value==0 for data in result["eventDeltas"].values() for value in data.values())
    except Exception as e:
        result["error"]=str(e)
    finally:
        signal.alarm(0)
        cleanup=result["cleanup"]
        # Recovery only references this run's isolated state root and cgroup.
        runtime=work/"runtime"
        if runtime.exists() and (runtime/("atlas-"+identity)).exists():
            try:
                command(["runc","--root",str(runtime),"kill","atlas-"+identity,"KILL"],check=False)
                command(["runc","--root",str(runtime),"delete","--force","atlas-"+identity],check=False)
            except Exception as e:cleanup["fallbackRuntimeError"]=str(e)
        if owned:
            cleanup["memoryPeakBytes"]=int((group/"memory.peak").read_text()) if (group/"memory.peak").exists() else None
            try:remove_group(group)
            except Exception as e:cleanup["cgroupError"]=str(e)
        cleanup["cgroupAbsent"]=not group.exists()
        cleanup["hostOwnedMounts"]=sum(str(root) in x for x in Path("/proc/self/mountinfo").read_text().splitlines())
        cleanup["hostNamespacesSame"]=ns("self","net")==host_net and ns("self","mnt")==host_mnt
        if cleanup["cgroupAbsent"] and cleanup["hostOwnedMounts"]==0 and work.exists():
            cleanup["workspaceFileBytes"]=sum(x.stat().st_size for x in work.rglob("*") if x.is_file() and not x.is_symlink())
            shutil.rmtree(work)
            if created_root:
                (root/"container-init").unlink();(root/".owner").unlink();root.rmdir()
        cleanup["workAbsent"]=not work.exists()
        cleanup["directoryAbsent"]=not root.exists()
        result["elapsedSeconds"]=round(time.monotonic()-started,6)
        print(json.dumps(result,indent=2))
    if result.get("error") or result.get("privateWorkerExitCode")!=0 or not result.get("noLimitEvents") or not cleanup["cgroupAbsent"] or not cleanup["workAbsent"]:
        raise SystemExit(1)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run",action="store_true")
    parser.add_argument("--consent")
    parser.add_argument("--binary",default="./container-init")
    parser.add_argument("--run-id")
    parser.add_argument("--internal",action="store_true",help=argparse.SUPPRESS)
    parser.add_argument("--host-net",help=argparse.SUPPRESS)
    parser.add_argument("--host-mnt",help=argparse.SUPPRESS)
    args=parser.parse_args()
    if args.internal:
        if not args.run_id or not re.fullmatch("[a-f0-9]{8}",args.run_id):raise SystemExit("invalid owned identity")
        inner(args)
    else:main(args)
