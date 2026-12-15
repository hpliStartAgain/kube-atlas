#!/usr/bin/env python3
"""Fixed, bounded Linux teaching experiments. Default mode only prints the plan."""
import argparse
import json
import os
import pathlib
import re
import resource
import secrets
import shutil
import signal
import stat
import subprocess
import sys
import time

P = pathlib.Path
PLAN = {
    "topics": ["pid-procfs", "cgroup-v2", "overlayfs", "veth-bridge", "runc", "containerd-readonly"],
    "budget": {"cpu": 1, "memoryMiB": 256, "tasks": 64, "fileMiB": 256, "deadlineSeconds": 180},
    "requires": "root on a disposable Linux with cgroup v2 cpu/memory/pids enabled; trusted prebuilt ./lab-init",
    "execution": "--run --consent disposable-linux",
}


def command(args, timeout=12, check=True, cwd=None, preexec_fn=None):
    p = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                         cwd=cwd, preexec_fn=preexec_fn, start_new_session=True)
    try:
        out, err = p.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        os.killpg(p.pid, signal.SIGKILL)
        out, err = p.communicate()
        raise RuntimeError("command timeout: " + args[0])
    if check and p.returncode:
        raise RuntimeError("command failed: " + args[0] + ": " + err[:800])
    return {"rc": p.returncode, "out": out.strip(), "err": err.strip()[:2000]}


def run(*args):
    return command(list(args))["out"]


def pid_sample(remount):
    # unshare's private mount propagation protects the host procfs.
    before = os.readlink("/proc/1/ns/pid")
    own = os.readlink("/proc/self/ns/pid")
    nspid = next(x.split(":", 1)[1].strip().split() for x in P("/proc/self/status").read_text().splitlines() if x.startswith("NSpid:"))
    if remount:
        run("mount", "-t", "proc", "proc", "/proc", "-o", "nosuid,nodev,noexec")
    try:
        result = {"pid": os.getpid(), "remountedProc": remount,
                  "proc1SamePidNamespace": os.readlink("/proc/1/ns/pid") == os.readlink("/proc/self/ns/pid"),
                  "inheritedProc1WasSameNamespace": before == own,
                  "nspidBeforeRemountDepth": len(nspid),
                  "procSelfPid": int(os.readlink("/proc/self"))}
        print(json.dumps(result))
    finally:
        if remount:
            run("umount", "/proc")


def overlay_sample(work):
    base = P(work) / "overlay"
    base.mkdir()
    for name in ["lower-a", "lower-b", "upper", "work", "merged"]:
        (base / name).mkdir()
    a, b, upper, scratch, merged = [base / x for x in ["lower-a", "lower-b", "upper", "work", "merged"]]
    (a / "same.txt").write_text("A\n")
    (b / "same.txt").write_text("B\n")
    (b / "base.txt").write_text("base\n")
    (b / "gone.txt").write_text("keep lower\n")
    mounted = False
    result = {"upperWorkSameFilesystem": upper.stat().st_dev == scratch.stat().st_dev}
    def mount(lowers):
        run("mount", "-t", "overlay", "overlay", "-o",
            "lowerdir=" + ":".join(str(x) for x in lowers) + ",upperdir=" + str(upper) + ",workdir=" + str(scratch), str(merged))
    try:
        mount([a, b]); mounted = True
        result["firstOrder"] = (merged / "same.txt").read_text().strip()
        result["beforeUpperBaseExists"] = (upper / "base.txt").exists()
        with (merged / "base.txt").open("a") as f:
            f.write("changed\n")
        result["lowerAfterWrite"] = (b / "base.txt").read_text()
        result["upperAfterWrite"] = (upper / "base.txt").read_text()
        result["mergedAfterWrite"] = (merged / "base.txt").read_text()
        (merged / "gone.txt").unlink()
        white = os.lstat(upper / "gone.txt")
        result["deletedMergedAbsent"] = not (merged / "gone.txt").exists()
        result["deletedLowerPresent"] = (b / "gone.txt").exists()
        result["whiteoutCharacterDevice"] = stat.S_ISCHR(white.st_mode)
        result["whiteoutDevice"] = [os.major(white.st_rdev), os.minor(white.st_rdev)]
        # A narrow restoration creates a new upper entry and leaves lower untouched.
        (merged / "gone.txt").write_text((b / "gone.txt").read_text())
        result["restoredMergedContent"] = (merged / "gone.txt").read_text()
        run("umount", str(merged)); mounted = False
        mount([b, a]); mounted = True
        result["reversedOrder"] = (merged / "same.txt").read_text().strip()
    finally:
        if mounted:
            run("umount", str(merged))
    result["mountRemovedInsideNamespace"] = not any(str(merged) in x for x in P("/proc/self/mountinfo").read_text().splitlines())
    print(json.dumps(result))


def network_sample():
    # This function runs in a new netns; all link writes stay inside it or its children.
    children = []
    def ns(pid, *args, check=True):
        return command(["nsenter", "--target", str(pid), "--net", "--"] + list(args), check=check)
    try:
        own = os.readlink("/proc/self/ns/net")
        for _ in range(2):
            c = subprocess.Popen(["unshare", "--net", "--", "sleep", "25"])
            children.append(c)
            for attempt in range(100):
                if c.poll() is not None:
                    raise RuntimeError("child netns exited")
                if os.readlink("/proc/%d/ns/net" % c.pid) != own:
                    break
                time.sleep(.01)
            else:
                raise RuntimeError("child netns was not created")
        left, right = [c.pid for c in children]
        run("ip", "link", "add", "br-lab", "type", "bridge")
        run("ip", "link", "set", "br-lab", "up")
        for h, peer, pid, address in [("host-a", "peer-a", left, "192.0.2.1/24"), ("host-b", "peer-b", right, "192.0.2.2/24")]:
            run("ip", "link", "add", h, "type", "veth", "peer", "name", peer)
            run("ip", "link", "set", peer, "netns", str(pid))
            run("ip", "link", "set", h, "master", "br-lab")
            run("ip", "link", "set", h, "up")
            ns(pid, "ip", "link", "set", "lo", "up")
            ns(pid, "ip", "address", "add", address, "dev", peer)
            ns(pid, "ip", "link", "set", peer, "up")
        req = ["ping", "-n", "-c", "1", "-W", "1", "192.0.2.2"]
        def packet_snapshot():
            values = {}
            for label, pid, interface in [("peer-a", left, "peer-a"), ("host-a", None, "host-a"), ("host-b", None, "host-b"), ("peer-b", right, "peer-b")]:
                call = ["ip", "-j", "-s", "link", "show", interface]
                data = json.loads(ns(pid, *call)["out"] if pid else run(*call))[0]["stats64"]
                values[label] = {k: data[k]["packets"] for k in ["rx", "tx"]}
            return values
        hop_before = packet_snapshot()
        normal = ns(left, *req, check=False)
        hop_after = packet_snapshot()
        hop_delta = {name: {k: hop_after[name][k]-hop_before[name][k] for k in ["rx", "tx"]} for name in hop_before}
        before = json.loads(run("ip", "-j", "-s", "link", "show", "host-b"))[0]["stats64"]
        ports = [{"ifname": x["ifname"], "master": x.get("master")} for x in json.loads(run("ip", "-j", "link", "show", "master", "br-lab"))]
        route = json.loads(ns(left, "ip", "-j", "route", "get", "192.0.2.2")["out"])[0]
        run("ip", "link", "set", "host-b", "down")
        failed = ns(left, *req, check=False)
        down = json.loads(run("ip", "-j", "link", "show", "host-b"))[0]
        run("ip", "link", "set", "host-b", "up")
        recovered = ns(left, *req, check=False)
        after = json.loads(run("ip", "-j", "-s", "link", "show", "host-b"))[0]["stats64"]
        print(json.dumps({"normal": normal, "fault": failed, "recovered": recovered,
                          "routeDevice": route["dev"], "routeHasGateway": "gateway" in route,
                          "bridgePorts": ports, "faultPortUp": "UP" in down["flags"],
                          "portPacketDelta": {k: after[k]["packets"] - before[k]["packets"] for k in ["rx", "tx"]},
                          "path": ["peer-a", "host-a", "br-lab", "host-b", "peer-b"],
                          "normalHopPacketDelta": hop_delta}))
    finally:
        for c in children:
            if c.poll() is None:
                c.terminate()
            try:
                c.wait(timeout=2)
            except subprocess.TimeoutExpired:
                c.kill(); c.wait(timeout=2)
        # The outer netns exit removes the bridge and veth objects.


def bounded_child(cgroup):
    def setup():
        (cgroup / "cgroup.procs").write_text(str(os.getpid()))
        resource.setrlimit(resource.RLIMIT_FSIZE, (16*1024*1024, 16*1024*1024))
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        resource.setrlimit(resource.RLIMIT_NOFILE, (128, 128))
    return setup


def stat_map(path):
    return {k: int(v) for k, v in (line.split() for line in path.read_text().splitlines())}


def kill_group(group):
    if (group / "cgroup.kill").exists():
        (group / "cgroup.kill").write_text("1")
    elif (group / "cgroup.procs").read_text().strip():
        raise RuntimeError("cgroup.kill unavailable for nonempty owned group")
    for child in group.iterdir():
        if child.is_dir():
            kill_group(child)
    for _ in range(100):
        if not (group / "cgroup.procs").read_text().strip():
            break
        time.sleep(.02)
    group.rmdir()



def validate(name, value):
    if name == "pid-procfs":
        a, b = value["inherited"], value["remounted"]
        return {"pidOneInBoth": a["pid"] == b["pid"] == 1,
                "oldProcIsHostView": not a["proc1SamePidNamespace"] and a["procSelfPid"] != 1,
                "newProcIsChildView": b["proc1SamePidNamespace"] and b["procSelfPid"] == 1,
                "groupsEmpty": a["groupEmptyAfter"] and b["groupEmptyAfter"]}
    if name == "cgroup-v2":
        a, b, c = value
        return {"cpuMaxRestored": a["cpuMax"] == c["cpuMax"] == "100000 100000",
                "throttlingObserved": b["statDelta"]["nr_throttled"] > 0 and b["statDelta"]["throttled_usec"] > 0,
                "quotaUsedLessCpu": b["workload"]["userSeconds"] < a["workload"]["userSeconds"] * .6,
                "restoredCpuIncreased": c["workload"]["userSeconds"] > b["workload"]["userSeconds"] * 1.5,
                "groupsEmpty": all(x["emptyAfter"] for x in value)}
    if name == "overlayfs":
        return {"lowerOrderChangesResult": value["firstOrder"] == "A" and value["reversedOrder"] == "B",
                "copyUp": not value["beforeUpperBaseExists"] and value["lowerAfterWrite"] == "base\n" and value["upperAfterWrite"] == value["mergedAfterWrite"] == "base\nchanged\n",
                "deleteLeavesLower": value["deletedMergedAbsent"] and value["deletedLowerPresent"],
                "restored": value["restoredMergedContent"] == "keep lower\n",
                "unmounted": value["mountRemovedInsideNamespace"]}
    if name == "veth-bridge":
        return {"normalFaultRecovery": value["normal"]["rc"] == 0 and value["fault"]["rc"] == 1 and value["recovered"]["rc"] == 0,
                "faultPortDown": not value["faultPortUp"],
                "twoBridgePorts": len(value["bridgePorts"]) == 2 and all(x["master"] == "br-lab" for x in value["bridgePorts"]),
                "fourHopCounters": all(x["rx"] > 0 and x["tx"] > 0 for x in value["normalHopPacketDelta"].values())}
    if name == "runc":
        first = value["initOutput"][0]
        return {"lifecycle": value["states"] == ["created", "running", "stopped"],
                "pidOne": first["pid"] == 1, "noEffectiveCapabilities": first["CapEff"] == "0000000000000000",
                "noNewPrivileges": first["NoNewPrivs"] == "1", "deleted": value["stateAfterDeleteRc"] != 0 and value["ownRuntimeListAfterDelete"] == []}
    if name == "containerd-readonly":
        return {"versionInterfaceResponded": value["interfaceRc"] == 0 and value["containerd"]["rc"] == 0}
    raise ValueError("unknown topic")


def main(args):
    if not args.run:
        print(json.dumps(PLAN, indent=2, ensure_ascii=False)); return
    if args.consent != "disposable-linux":
        raise SystemExit("consent required: --consent disposable-linux")
    if sys.platform != "linux" or os.geteuid() != 0:
        raise SystemExit("requires Linux root on a disposable host")
    for tool in ["unshare", "nsenter", "mount", "umount", "ip", "ping", "runc", "timeout"]:
        if not shutil.which(tool):
            raise SystemExit("missing required tool: " + tool)
    identity = args.run_id or secrets.token_hex(4)
    if not re.fullmatch("[a-f0-9]{8}", identity):
        raise SystemExit("run-id must be 8 lowercase hex characters")
    root = P("/opt/kube-atlas-lab-linux-" + identity)
    created_root = not root.exists()
    if not created_root:
        if root.is_symlink() or root.stat().st_uid != 0 or (root / ".owner").is_symlink() or (root / ".owner").read_text().strip() != identity:
            raise SystemExit("workspace conflict")
    work = root / "work"
    if work.exists():
        raise SystemExit("work directory already exists")
    group = P("/sys/fs/cgroup/kube-atlas-lab-linux-" + identity)
    if group.exists():
        raise SystemExit("cgroup conflict")
    enabled = set(P("/sys/fs/cgroup/cgroup.subtree_control").read_text().split())
    if not {"cpu", "memory", "pids"} <= enabled:
        raise SystemExit("cpu/memory/pids must already be enabled; no host reconfiguration is performed")
    binary = P(args.binary).resolve()
    if not binary.is_file() or binary.is_symlink() or binary.stat().st_size > 16*1024*1024:
        raise SystemExit("trusted static binary required (at most 16 MiB)")
    if shutil.disk_usage("/opt").free < 512*1024*1024:
        raise SystemExit("insufficient free space")
    result = {"schemaVersion": 1, "evidenceMode": "live-experiment", "date": time.strftime("%Y-%m-%d"),
              "kernel": run("uname", "-r"), "budget": PLAN["budget"], "topics": {}, "cleanup": {}}
    result["versions"] = {tool: command([tool, flag], check=False) for tool, flag in [("unshare", "--version"), ("ip", "-Version"), ("runc", "--version"), ("containerd", "--version"), ("python3", "--version")]}
    before_links = sorted(x.name for x in P("/sys/class/net").iterdir())
    start = time.monotonic()
    if created_root:
        root.mkdir(mode=0o700); (root / ".owner").write_text(identity)
    work.mkdir(mode=0o700)
    owned_group = False
    def alarm(signum, frame):
        raise RuntimeError("whole experiment deadline exceeded")
    signal.signal(signal.SIGALRM, alarm)
    for signum in [signal.SIGTERM, signal.SIGHUP, signal.SIGINT]:
        signal.signal(signum, alarm)
    signal.alarm(180)
    def topic(name, fn):
        try:
            value = fn()
            checks = validate(name, value)
            result["topics"][name] = {"status": "passed" if all(checks.values()) else "failed", "checks": checks, "observations": value}
        except Exception as e:
            result["topics"][name] = {"status": "failed", "error": str(e)[:1800]}
    def cg(name):
        c = group / name; c.mkdir(); return c
    def isolated(name, options, mode):
        c = cg(name)
        args2 = ["unshare"] + options + ["--", sys.executable, str(P(__file__).resolve()), "--internal", mode, "--work", str(work)]
        r = command(args2, timeout=32, preexec_fn=bounded_child(c))
        value = json.loads(r["out"])
        value["groupEmptyAfter"] = not (c / "cgroup.procs").read_text().strip()
        if not value["groupEmptyAfter"]:
            raise RuntimeError("owned group still has processes")
        c.rmdir()
        return value
    try:
        group.mkdir(); owned_group = True
        for file, value in {"cpu.max": "100000 100000", "memory.max": "268435456", "memory.swap.max": "0", "pids.max": "64", "memory.oom.group": "1"}.items():
            (group / file).write_text(value)
        result["limitsReadback"] = {k: (group/k).read_text().strip() for k in ["cpu.max", "memory.max", "memory.swap.max", "pids.max"]}
        (group / "cgroup.subtree_control").write_text("+cpu +memory +pids")
        topic("pid-procfs", lambda: {
            "inherited": isolated("pid-old", ["--pid", "--fork", "--kill-child=KILL", "--mount", "--propagation", "private"], "pid-old"),
            "remounted": isolated("pid-new", ["--pid", "--fork", "--kill-child=KILL", "--mount", "--propagation", "private"], "pid-new")})
        def cpu():
            samples = []
            for name, quota in [("one-cpu", "100000 100000"), ("fifth-cpu", "20000 100000"), ("restored-one-cpu", "100000 100000")]:
                c = cg(name); (c / "cpu.max").write_text(quota)
                before = stat_map(c / "cpu.stat")
                src = "import time,resource,json; s=time.monotonic(); n=0\nwhile time.monotonic()-s < 2: n+=1\nprint(json.dumps({'wallSeconds':time.monotonic()-s,'userSeconds':resource.getrusage(resource.RUSAGE_SELF).ru_utime,'iterations':n}))"
                r = command([sys.executable, "-c", src], timeout=8, preexec_fn=bounded_child(c))
                after = stat_map(c / "cpu.stat")
                samples.append({"cpuMax": (c/"cpu.max").read_text().strip(), "workload": json.loads(r["out"]),
                                "statDelta": {k: after[k]-before[k] for k in before},
                                "emptyAfter": not (c/"cgroup.procs").read_text().strip()})
                c.rmdir()
            return samples
        topic("cgroup-v2", cpu)
        topic("overlayfs", lambda: isolated("overlay", ["--mount", "--propagation", "private"], "overlay"))
        topic("veth-bridge", lambda: isolated("network", ["--net", "--mount", "--propagation", "private"], "network"))
        def runtime():
            # The control CLI and container are in the same aggregate bounded parent.
            control = cg("runtime-control")
            state = work / "runc-state"; state.mkdir()
            bundle = work / "bundle"; bundle.mkdir()
            fs = bundle / "rootfs"; fs.mkdir()
            for sub in ["proc", "dev", "tmp"]:
                (fs/sub).mkdir()
            shutil.copyfile(binary, fs/"lab-init"); (fs/"lab-init").chmod(0o555)
            config = {"ociVersion": "1.2.0", "root": {"path": "rootfs", "readonly": True}, "hostname": "lab-container",
                      "process": {"terminal": False, "user": {"uid": 65534, "gid": 65534}, "args": ["/lab-init"],
                                  "env": ["PATH=/"], "cwd": "/", "noNewPrivileges": True,
                                  "capabilities": {"bounding": [], "effective": [], "inheritable": [], "permitted": [], "ambient": []},
                                  "rlimits": [{"type":"RLIMIT_NOFILE","hard":64,"soft":64}]},
                      "mounts": [{"destination": "/proc", "type": "proc", "source": "proc", "options": ["nosuid", "nodev", "noexec"]},
                                 {"destination": "/dev", "type": "tmpfs", "source": "tmpfs", "options": ["nosuid", "noexec", "size=1m", "mode=755"]}],
                      "linux": {"cgroupsPath": "/"+group.name+"/container", "resources": {
                          "cpu": {"quota": 100000, "period":100000}, "memory": {"limit":134217728}, "pids": {"limit":32}},
                          "namespaces": [{"type": x} for x in ["pid", "mount", "uts", "ipc", "network", "cgroup"]],
                          "rootfsPropagation": "private"}}
            (bundle/"config.json").write_text(json.dumps(config, indent=2))
            cid = "atlas-" + identity
            prefix = ["runc", "--root", str(state)]
            def rc(*argv, check=True):
                return command(prefix+list(argv), timeout=15, check=check, cwd=str(bundle), preexec_fn=bounded_child(control))
            states = []
            removed = False
            try:
                # File-backed stdio avoids making create wait for the container's exit.
                out = work / "init.stdout"; err = work / "init.stderr"
                with out.open("w") as fout, err.open("w") as ferr:
                    create = subprocess.Popen(prefix+["create", "--bundle", str(bundle), cid], stdout=fout, stderr=ferr,
                                              preexec_fn=bounded_child(control), start_new_session=True)
                    try:
                        create.wait(timeout=15)
                    except subprocess.TimeoutExpired:
                        os.killpg(create.pid, signal.SIGKILL); create.wait(timeout=3)
                        raise RuntimeError("runc create timeout")
                if create.returncode:
                    raise RuntimeError("runc create rc=%d: %s" % (create.returncode, err.read_text()[:1800]))
                created = json.loads(rc("state", cid)["out"]); states.append(created["status"])
                containercg = group / "container"
                limits = {key:(containercg/key).read_text().strip() for key in ["cpu.max","memory.max","pids.max"]}
                rc("start", cid)
                running = json.loads(rc("state", cid)["out"]); states.append(running["status"])
                for _ in range(50):
                    stopped = json.loads(rc("state", cid)["out"])
                    if stopped["status"] == "stopped":
                        states.append("stopped"); break
                    time.sleep(.1)
                else:
                    raise RuntimeError("container did not exit on schedule")
                rc("delete", cid); removed = True
                absent = rc("state", cid, check=False)
                entries = [json.loads(x) for x in out.read_text().splitlines()]
                return {"states": states, "containerLimits": limits, "initOutput": entries,
                        "stateAfterDeleteRc": absent["rc"], "ownRuntimeListAfterDelete": json.loads(rc("list", "--format", "json")["out"] or "[]") or [],
                        "hostKernelShared": True, "rootReadonly": True, "capabilitiesEmpty": True}
            finally:
                if not removed:
                    rc("kill", cid, "KILL", check=False)
                    rc("delete", "--force", cid, check=False)
                if (group/"container").exists():
                    kill_group(group/"container")
                if control.exists():
                    kill_group(control)
        topic("runc", runtime)
        def containerd():
            version = command(["ctr", "version"], timeout=6, check=False)
            # Version only: addresses, IDs and plugin configuration are not included.
            return {"containerd": result["versions"]["containerd"], "clientServerVersionLines": [x.strip() for x in version["out"].splitlines() if x.strip().startswith(("Client:", "Server:", "Version:"))], "interfaceRc": version["rc"]}
        if shutil.which("ctr"):
            topic("containerd-readonly", containerd)
    finally:
        signal.alarm(0)
        result["cleanup"]["hostLinksEqual"] = before_links == sorted(x.name for x in P("/sys/class/net").iterdir())
        mounts = [x for x in P("/proc/self/mountinfo").read_text().splitlines() if str(work) in x]
        result["cleanup"]["hostOwnedMounts"] = len(mounts)
        if owned_group:
            try:
                result["cleanup"]["peakMemoryBytes"] = (group/"memory.peak").read_text().strip() if (group/"memory.peak").exists() else None
                kill_group(group)
                result["cleanup"]["cgroupAbsent"] = not group.exists()
            except Exception as e:
                result["cleanup"]["cgroupError"] = str(e)
        total = sum(x.stat().st_size for x in work.rglob("*") if x.is_file() and not x.is_symlink()) if not mounts else None
        result["cleanup"]["workspaceFileBytes"] = total
        if not mounts and not group.exists():
            shutil.rmtree(work)
            result["cleanup"]["workAbsent"] = not work.exists()
            if created_root:
                (root/".owner").unlink(); root.rmdir()
        else:
            result["cleanup"]["workspacePreserved"] = True
        result["elapsedSeconds"] = round(time.monotonic()-start, 3)
        print(json.dumps(result, indent=2))
    if any(t["status"] != "passed" for t in result["topics"].values()) or result["cleanup"].get("workspacePreserved") or not result["cleanup"]["hostLinksEqual"]:
        raise SystemExit(1)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run", action="store_true")
    parser.add_argument("--consent")
    parser.add_argument("--run-id")
    parser.add_argument("--binary", default="./lab-init")
    parser.add_argument("--internal", choices=["pid-old", "pid-new", "overlay", "network"], help=argparse.SUPPRESS)
    parser.add_argument("--work", help=argparse.SUPPRESS)
    opts = parser.parse_args()
    if opts.internal:
        # Internal actions require the orchestrator's own bounded cgroup identity.
        membership = P("/proc/self/cgroup").read_text()
        if not re.search(r"0::/kube-atlas-lab-linux-[a-f0-9]{8}/", membership):
            raise SystemExit("internal mode requires an owned bounded cgroup")
        if opts.internal.startswith("pid-"):
            pid_sample(opts.internal == "pid-new")
        elif opts.internal == "overlay":
            overlay_sample(opts.work)
        else:
            network_sample()
    else:
        main(opts)
