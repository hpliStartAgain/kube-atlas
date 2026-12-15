#!/usr/bin/env python3
"""Bounded cgroup v2 observations: three waiting threads and two 8 MiB memory sources."""
import argparse
import json
import mmap
import os
from pathlib import Path
import re
import resource
import secrets
import select
import shutil
import signal
import subprocess
import sys
import threading
import time

MIB = 1024 * 1024
SIZE = 8 * MIB
THREADS = 3
PLAN = {
    "topics": ["linux-pids-count", "linux-memory-kinds"],
    "threads": THREADS,
    "anonymousBytes": SIZE,
    "fileBytes": SIZE,
    "aggregateLimits": {"cpu.max": "100000 100000", "memory.max": "134217728", "memory.swap.max": "0", "pids.max": "16"},
    "deadlineSeconds": 60,
    "requires": "disposable Linux; root; Python 3; existing cgroup v2 cpu/memory/pids delegation; regular /opt filesystem",
    "execution": "--run --consent disposable-linux",
}
STAT_KEYS = ["anon", "file", "shmem", "file_dirty", "file_writeback", "kernel", "kernel_stack", "pagetables", "slab"]


def values(file):
    return {k: int(v) for k, v in (line.split() for line in file.read_text().splitlines())}


def members(group):
    return {
        "pidsCurrent": int((group / "pids.current").read_text()),
        "processIds": sorted(int(x) for x in (group / "cgroup.procs").read_text().split()),
        "threadIds": sorted(int(x) for x in (group / "cgroup.threads").read_text().split()),
    }


def memory(group):
    stat = values(group / "memory.stat")
    return {"currentBytes": int((group / "memory.current").read_text()),
            "stat": {key: stat.get(key, 0) for key in STAT_KEYS}}


def diff(before, after):
    return {key: after["stat"][key] - before["stat"][key] for key in STAT_KEYS}


def settle(read, predicate):
    start = time.monotonic()
    count = 0
    while True:
        sample = read()
        count += 1
        if predicate(sample) or time.monotonic() - start >= 1:
            return {"sample": sample, "samples": count, "elapsedSeconds": round(time.monotonic() - start, 6), "matched": bool(predicate(sample))}
        time.sleep(.02)


def emit(phase):
    print(json.dumps({"phase": phase}), flush=True)


def receive(expected):
    if sys.stdin.readline().strip() != expected:
        raise RuntimeError("unexpected worker handshake")


def worker(kind, filename):
    # Internal execution requires membership in a uniquely named bounded child group.
    membership = Path("/proc/self/cgroup").read_text()
    if not re.fullmatch(r"0::/kube-atlas-lab-resources-[a-f0-9]{8}/(?:pids|memory)\n?", membership):
        raise SystemExit("worker requires an owned bounded cgroup")
    if kind == "pids":
        stop = threading.Event()
        ready = [threading.Event() for _ in range(THREADS)]
        tasks = []
        def idle(event):
            event.set()
            stop.wait(10)
        emit("baseline")
        receive("start-threads")
        try:
            for event in ready:
                task = threading.Thread(target=idle, args=(event,))
                task.start(); tasks.append(task)
            if not all(event.wait(2) for event in ready):
                raise RuntimeError("threads did not become ready")
            emit("threads-ready")
            receive("stop-threads")
        finally:
            stop.set()
            for task in tasks:
                task.join(timeout=2)
            if any(task.is_alive() for task in tasks):
                raise RuntimeError("thread did not exit")
        emit("threads-joined")
        receive("exit")
        return
    file = Path(filename)
    if not re.fullmatch(r"/opt/kube-atlas-lab-resources-[a-f0-9]{8}/work/cache.bin", str(file)):
        raise RuntimeError("unexpected worker file")
    allocation = None
    fd = None
    try:
        emit("baseline")
        receive("allocate-anon")
        allocation = mmap.mmap(-1, SIZE, flags=mmap.MAP_PRIVATE | mmap.MAP_ANONYMOUS,
                               prot=mmap.PROT_READ | mmap.PROT_WRITE)
        for offset in range(0, SIZE, mmap.PAGESIZE):
            allocation[offset] = 1
        emit("anon-touched")
        receive("release-anon")
        allocation.close(); allocation = None
        emit("anon-released")
        receive("write-file")
        fd = os.open(str(file), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        block = b"x" * (64 * 1024)
        for _ in range(SIZE // len(block)):
            view = memoryview(block)
            while view:
                length = os.write(fd, view)
                if length <= 0:
                    raise RuntimeError("short write")
                view = view[length:]
        os.fsync(fd); os.close(fd); fd = None
        emit("file-written")
        receive("unlink-file")
        file.unlink()
        emit("file-unlinked")
        receive("exit")
    finally:
        if allocation is not None:
            allocation.close()
        if fd is not None:
            os.close(fd)
        if file.exists():
            file.unlink()


class Sample:
    def __init__(self, kind, group, work):
        self.group = group
        self.kind = kind
        self.work = work
        self.proc = None
        self.start = None

    def __enter__(self):
        self.group.mkdir()
        def limit():
            (self.group / "cgroup.procs").write_text(str(os.getpid()))
            resource.setrlimit(resource.RLIMIT_FSIZE, (16 * MIB, 16 * MIB))
            resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
            resource.setrlimit(resource.RLIMIT_NOFILE, (64, 64))
            resource.setrlimit(resource.RLIMIT_CPU, (3, 4))
        self.start = time.monotonic()
        self.proc = subprocess.Popen([sys.executable, str(Path(__file__).resolve()), "--worker", self.kind,
                                      "--file", str(self.work / "cache.bin")],
                                     stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                     text=True, bufsize=1, preexec_fn=limit, start_new_session=True)
        self.expect("baseline")
        return self

    def expect(self, expected):
        if time.monotonic() - self.start > 15:
            raise RuntimeError("worker deadline exceeded")
        if not select.select([self.proc.stdout], [], [], 5)[0]:
            raise RuntimeError("worker handshake timeout: " + expected)
        line = self.proc.stdout.readline()
        if not line or json.loads(line).get("phase") != expected:
            raise RuntimeError("worker handshake failed: " + expected)

    def action(self, word, phase):
        self.proc.stdin.write(word + "\n"); self.proc.stdin.flush()
        self.expect(phase)

    def finish(self):
        self.proc.stdin.write("exit\n"); self.proc.stdin.flush()
        self.proc.wait(timeout=3)
        err = self.proc.stderr.read()
        if self.proc.returncode != 0:
            raise RuntimeError("worker exit rc=%s: %s" % (self.proc.returncode, err[:1000]))
        return self.proc.returncode

    def __exit__(self, etype, error, traceback):
        if self.proc is not None and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=2)
            except subprocess.TimeoutExpired:
                self.proc.kill(); self.proc.wait(timeout=2)
        if self.proc is not None:
            for handle in [self.proc.stdin, self.proc.stdout, self.proc.stderr]:
                handle.close()


def remove_group(group):
    if (group / "cgroup.kill").exists():
        (group / "cgroup.kill").write_text("1")
    elif (group / "cgroup.procs").read_text().strip():
        raise RuntimeError("owned group is nonempty and cgroup.kill is unavailable")
    for child in group.iterdir():
        if child.is_dir():
            remove_group(child)
    for _ in range(100):
        if not (group / "cgroup.procs").read_text().strip():
            group.rmdir(); return
        time.sleep(.01)
    raise RuntimeError("owned group did not empty")


def run(args):
    if not args.run:
        print(json.dumps(PLAN, indent=2)); return
    if args.consent != "disposable-linux":
        raise SystemExit("consent required: --consent disposable-linux")
    if sys.platform != "linux" or os.geteuid() != 0:
        raise SystemExit("requires root on a disposable Linux")
    identity = args.run_id or secrets.token_hex(4)
    if not re.fullmatch("[a-f0-9]{8}", identity):
        raise SystemExit("run-id must be 8 lowercase hex characters")
    root = Path("/opt/kube-atlas-lab-resources-" + identity)
    group = Path("/sys/fs/cgroup/kube-atlas-lab-resources-" + identity)
    enabled = set(Path("/sys/fs/cgroup/cgroup.subtree_control").read_text().split())
    if not {"cpu", "memory", "pids"} <= enabled:
        raise SystemExit("existing cpu/memory/pids delegation required")
    available = int(next(x.split()[1] for x in Path("/proc/meminfo").read_text().splitlines() if x.startswith("MemAvailable:")))
    if available < 1024 * 1024 or shutil.disk_usage("/opt").free < 512 * MIB:
        raise SystemExit("preflight capacity insufficient")
    if group.exists():
        raise SystemExit("cgroup conflict")
    created_root = not root.exists()
    if not created_root:
        if root.is_symlink() or root.stat().st_uid != 0 or (root / ".owner").is_symlink() or (root / ".owner").read_text().strip() != identity:
            raise SystemExit("workspace conflict")
    work = root / "work"
    if work.exists():
        raise SystemExit("work directory conflict")
    result = {"schemaVersion": 1, "evidenceMode": "live-experiment", "date": time.strftime("%Y-%m-%d"),
              "environment": {"kernel": os.uname().release, "architecture": os.uname().machine,
                              "python": sys.version.split()[0], "cgroup": "v2", "mmapPageSize": mmap.PAGESIZE},
              "budget": PLAN, "topics": {}, "cleanup": {}}
    started = time.monotonic()
    owned = False
    def interrupted(signum, frame):
        raise RuntimeError("experiment interrupted or deadline exceeded")
    for signum in [signal.SIGALRM, signal.SIGTERM, signal.SIGINT, signal.SIGHUP]:
        signal.signal(signum, interrupted)
    signal.alarm(60)
    try:
        if created_root:
            root.mkdir(mode=0o700); (root / ".owner").write_text(identity)
        work.mkdir(mode=0o700)
        group.mkdir(); owned = True
        for name, value in PLAN["aggregateLimits"].items():
            (group / name).write_text(value)
        (group / "memory.oom.group").write_text("1")
        (group / "cgroup.subtree_control").write_text("+cpu +memory +pids")
        result["limitsReadback"] = {name: (group / name).read_text().strip() for name in PLAN["aggregateLimits"]}
        events_before = {"memory": values(group / "memory.events"), "pids": values(group / "pids.events")}
        result["preflight"] = {"memAvailableAtLeast1GiB": available >= 1024 * 1024,
                               "diskFreeAtLeast512MiB": True, "controllersEnabled": True,
                               "fileFilesystemType": subprocess.run(["stat", "-fc", "%T", str(work)], capture_output=True, text=True, timeout=3, check=True).stdout.strip()}
        # tmpfs memory.stat.file includes shmem; this fixed comparison uses a regular disk filesystem.
        if result["preflight"]["fileFilesystemType"] in ["tmpfs", "ramfs"]:
            raise RuntimeError("regular disk-backed workspace required for this file comparison")
        def topic(name, action):
            try:
                data, checks = action()
                result["topics"][name] = {"status": "passed" if all(checks.values()) else "failed", "checks": checks, "observations": data}
            except Exception as e:
                result["topics"][name] = {"status": "failed", "error": str(e)[:1200]}
            # Do not start the next sample while any previous owned process remains.
            if any(x.read_text().strip() for x in group.glob("*/cgroup.procs")):
                raise RuntimeError("previous sample still has processes")
        def pids_case():
            leaf = group / "pids"
            with Sample("pids", leaf, work) as sample:
                before = members(leaf)
                sample.action("start-threads", "threads-ready")
                during = settle(lambda: members(leaf), lambda x: x["pidsCurrent"] == THREADS + 1 and len(x["threadIds"]) == THREADS + 1)
                sample.action("stop-threads", "threads-joined")
                joined = settle(lambda: members(leaf), lambda x: x["pidsCurrent"] == 1 and len(x["threadIds"]) == 1)
                rc = sample.finish()
                exited = settle(lambda: members(leaf), lambda x: x["pidsCurrent"] == 0 and not x["processIds"] and not x["threadIds"])
                active = during["sample"]; restored = joined["sample"]
                checks = {"initialOneTask": before["pidsCurrent"] == len(before["threadIds"]) == 1,
                          "threeAdditionalThreads": during["matched"], "oneProcessThroughout": before["processIds"] == active["processIds"] == restored["processIds"] == [sample.proc.pid],
                          "joinedToOneTask": joined["matched"], "exitedToZero": exited["matched"], "workerExitZero": rc == 0}
                data = {"additionalThreads": THREADS, "baseline": before, "threadsReady": during,
                        "threadsJoined": joined, "processExited": exited, "workerExitCode": rc}
            leaf.rmdir()
            return data, checks
        topic("linux-pids-count", pids_case)
        def memory_case():
            leaf = group / "memory"
            with Sample("memory", leaf, work) as sample:
                baseline = memory(leaf)
                sample.action("allocate-anon", "anon-touched")
                touched = settle(lambda: memory(leaf), lambda x: x["stat"]["anon"] - baseline["stat"]["anon"] >= SIZE - MIB)
                sample.action("release-anon", "anon-released")
                released = settle(lambda: memory(leaf), lambda x: abs(x["stat"]["anon"] - baseline["stat"]["anon"]) < MIB)
                sample.action("write-file", "file-written")
                written = settle(lambda: memory(leaf), lambda x: x["stat"]["file"] - released["sample"]["stat"]["file"] >= SIZE - MIB)
                file_size = (work / "cache.bin").stat().st_size
                sample.action("unlink-file", "file-unlinked")
                unlinked = settle(lambda: memory(leaf), lambda x: x["stat"]["file"] - released["sample"]["stat"]["file"] < MIB)
                rc = sample.finish()
                after_exit = memory(leaf)
                empty = members(leaf)
                anon_delta = diff(baseline, touched["sample"])
                file_delta = diff(released["sample"], written["sample"])
                checks = {"anonymousAnonIncrease": touched["matched"], "anonymousFileSmall": abs(anon_delta["file"]) < MIB,
                          "anonymousReleased": released["matched"], "fileCacheIncrease": written["matched"],
                          "fileAnonSmall": abs(file_delta["anon"]) < MIB, "fileShmemSmall": abs(file_delta["shmem"]) < MIB,
                          "fixedFileSize": file_size == SIZE, "fileCacheDecreasedAfterUnlink": unlinked["matched"],
                          "workerExitZero": rc == 0, "noTasksAfter": empty["pidsCurrent"] == 0 and not empty["processIds"] and not empty["threadIds"]}
                data = {"anonymousBytes": SIZE, "fileBytes": SIZE, "baseline": baseline, "anonymousTouched": touched,
                        "anonymousReleased": released, "fileWritten": written, "fileUnlinked": unlinked,
                        "anonymousDeltaFromBaseline": anon_delta, "fileDeltaFromReleased": file_delta,
                        "afterExit": after_exit, "workerExitCode": rc, "noTasksAfter": checks["noTasksAfter"]}
            leaf.rmdir()
            return data, checks
        topic("linux-memory-kinds", memory_case)
        events_after = {"memory": values(group / "memory.events"), "pids": values(group / "pids.events")}
        result["eventDeltas"] = {kind: {key: events_after[kind][key] - value for key, value in before.items()} for kind, before in events_before.items()}
        result["noLimitEvents"] = all(value == 0 for kind in result["eventDeltas"].values() for value in kind.values())
    finally:
        signal.alarm(0)
        result["cleanup"]["ownedHostMounts"] = sum(str(root) in line for line in Path("/proc/self/mountinfo").read_text().splitlines())
        if owned:
            result["cleanup"]["memoryPeakBytes"] = int((group / "memory.peak").read_text()) if (group / "memory.peak").exists() else None
            try:
                remove_group(group)
            except Exception as e:
                result["cleanup"]["cgroupError"] = str(e)
        result["cleanup"]["cgroupAbsent"] = not group.exists()
        result["cleanup"]["cacheFileAbsent"] = not (work / "cache.bin").exists()
        if not group.exists() and result["cleanup"]["ownedHostMounts"] == 0 and work.exists():
            shutil.rmtree(work)
            if created_root:
                (root / ".owner").unlink(); root.rmdir()
        result["cleanup"]["workAbsent"] = not work.exists()
        result["cleanup"]["directoryAbsent"] = not root.exists()
        result["elapsedSeconds"] = round(time.monotonic() - started, 6)
        print(json.dumps(result, indent=2))
    if len(result["topics"]) != 2 or any(x["status"] != "passed" for x in result["topics"].values()) or not result.get("noLimitEvents") or not result["cleanup"]["cgroupAbsent"] or not result["cleanup"]["workAbsent"]:
        raise SystemExit(1)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run", action="store_true")
    parser.add_argument("--consent")
    parser.add_argument("--run-id")
    parser.add_argument("--worker", choices=["pids", "memory"], help=argparse.SUPPRESS)
    parser.add_argument("--file", help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.worker:
        worker(args.worker, args.file)
    else:
        run(args)
