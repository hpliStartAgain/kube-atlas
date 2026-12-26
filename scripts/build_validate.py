"""Offline validation for public course and experiment inputs (standard library)."""
import datetime
import ipaddress
import json
import re
from urllib.parse import parse_qsl, urlsplit


# The 40 lessons published as revision 1. Saved attempts still replay against them.
EARLIER_LESSONS = {
    "kernel": "ns-handles pid-proc signals mount-propagation cpu-quota memory-oom page-cache pids-limit overlay-copy root-switch capabilities".split(),
    "runtime": "oci-bundle runc-life shim-task image-snapshot cri-sandbox veth-pair bridge-fdb route-nat cni-ipam vxlan-mtu volume-mount".split(),
    "cluster": "pod-journey api-admission etcd-watch controllers scheduler kubelet-sync probes service-path dns-path ingress-tls network-policy pvc-csi rollout node-pressure observe-slo hpa-pdb cluster-ops management-plane".split(),
}
EARLIER_IDS = {item for items in EARLIER_LESSONS.values() for item in items}
INCIDENTS = "api-storm missing-rule dns-delay cpu-latency priority-chain service-selector pending-fit probe-loop oom-restart pull-fail cni-fail pvc-pending disk-pressure rollout-stuck policy-deny mount-fail cri-timeout".split()
IDS = EARLIER_IDS | set(INCIDENTS)
SCENES = set("pid cpu memory overlay network oci runtime control schedule service storage dns flow".split())
NETWORK_IDS = set("veth-pair bridge-fdb route-nat vxlan-mtu service-path dns-path network-policy".split())
SPECIALIZED_IDS = set((
    "pid-proc cpu-quota overlay-copy veth-pair bridge-fdb oci-bundle runc-life "
    "shim-task image-snapshot cri-sandbox pod-journey etcd-watch controllers scheduler "
    "probes service-path rollout service-selector"
).split())
KINDS = {"笔记实测", "现场实测", "公开复盘", "教学推演"}
ID_RE = re.compile(r"[a-z][a-z0-9]*(?:-[a-z0-9]+)*\Z")
PRIVATE = re.compile(r"/Users/|[A-Za-z]:[\\/]Users[\\/]|/home/[A-Za-z0-9_.-]+")
IPV4 = re.compile(r"(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?![\w.])")
SAFE_NETWORKS = [ipaddress.ip_network(n) for n in ("192.0.2.0/24", "198.51.100.0/24", "203.0.113.0/24", "127.0.0.0/8", "169.254.1.1/32", "169.254.20.10/32")]  # 169.254 两个地址是 Calico 假网关与 NodeLocal DNSCache 的公开默认值，不指向任何真实机器
UNSAFE_HTML = re.compile(r"<\s*/?\s*(?:script|iframe|object|embed|style|img|svg|video|audio)\b|(?:javascript|vbscript)\s*:|data:\s*(?:text/html|image/svg|application/)", re.I)
SECRET = re.compile(r"-----BEGIN (?:RSA |OPENSSH |EC )?PRIVATE KEY-----|\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[A-Z0-9]{16})\b")
# Match ECMAScript trim()/\s rather than Python's different Unicode whitespace set.
COMMAND_SPACE = re.compile(r"[\u0009-\u000d\u0020\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+")


def normalized_command(value):
    return COMMAND_SPACE.sub(" ", value).strip(" ")


class Invalid(ValueError):
    pass


def fail(where, message):
    raise Invalid(f"{where}: {message}")


def public_text(text, where):
    if PRIVATE.search(text):
        fail(where, "private path or internal hostname is not public input")
    if SECRET.search(text):
        fail(where, "credential material is not public input")
    if UNSAFE_HTML.search(text):
        fail(where, "active HTML or unsafe URI is not allowed")
    if any(ord(c) < 32 and c not in "\n\r\t" or c in "\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069\x7f" for c in text):
        fail(where, "control or bidirectional override character is not allowed")
    for match in IPV4.finditer(text):
        try:
            address = ipaddress.ip_address(match.group())
        except ValueError:
            continue  # Version strings are not addresses.
        if str(address) not in {"0.0.0.0", "255.255.255.255"} and not any(address in net for net in SAFE_NETWORKS):
            fail(where, "IPv4 example must use a documentation or loopback range")


def text(value, where, limit=32768):
    if not isinstance(value, str) or not value.strip():
        fail(where, "expected nonempty string")
    if len(value) > limit:
        fail(where, f"string length exceeds {limit}")
    try:
        value.encode("utf-8")
    except UnicodeEncodeError:
        fail(where, "invalid Unicode scalar")
    public_text(value, where)
    return value


def obj(value, where, required, optional=()):
    if type(value) is not dict:
        fail(where, "expected object")
    missing, extra = set(required) - value.keys(), value.keys() - set(required) - set(optional)
    if missing:
        fail(where, "missing fields: " + ", ".join(sorted(missing)))
    if extra:
        fail(where, "unknown fields: " + ", ".join(sorted(extra)))
    return value


def array(value, where, minimum=1, maximum=512):
    if type(value) is not list or not minimum <= len(value) <= maximum:
        fail(where, f"expected array of {minimum}..{maximum} entries")
    return value


def integer(value, where, minimum=0, maximum=1000000):
    if type(value) is not int or not minimum <= value <= maximum:
        fail(where, f"expected integer in {minimum}..{maximum}")
    return value


def strings(value, where, minimum=1, maximum=128, limit=8192, unique=True):
    for n, entry in enumerate(array(value, where, minimum, maximum)):
        text(entry, f"{where}[{n}]", limit)
    if unique and len(value) != len(set(value)):
        fail(where, "duplicate entries")
    return value


def identifier(value, where):
    text(value, where, 96)
    if not ID_RE.fullmatch(value):
        fail(where, "expected lowercase hyphen-separated ID")
    return value


def date(value, where):
    text(value, where, 10)
    try:
        if datetime.date.fromisoformat(value).isoformat() != value:
            raise ValueError()
    except ValueError:
        fail(where, "expected calendar date YYYY-MM-DD")


def question(value, where):
    obj(value, where, ("prompt", "choices", "answer", "reason"))
    for k in ("prompt", "reason"):
        text(value[k], where + "." + k)
    strings(value["choices"], where + ".choices", 2, 8, 1024)
    integer(value["answer"], where + ".answer", 0, len(value["choices"]) - 1)


def public_url(url, where):
    text(url, where, 2048)
    try:
        parts = urlsplit(url)
        host = parts.hostname
        port = parts.port
    except ValueError:
        fail(where, "malformed URL")
    reserved = (".local", ".internal", ".localhost", ".corp", ".example", ".invalid", ".test")
    if parts.scheme != "https" or not host or "." not in host or host in ("example.com", "example.org", "example.net") or host.endswith(reserved) or parts.username or parts.password or port not in (None, 443) or re.search(r'[\s<>"{}\\]', url):
        fail(where, "expected public HTTPS URL without credentials")
    if any(k.lower() in {"token", "access_token", "api_key", "apikey", "password", "signature"} for k, _ in parse_qsl(parts.query)):
        fail(where, "credential query parameter is not a source link")
    try:
        ipaddress.ip_address(host)
    except ValueError:
        return url
    fail(where, "source URL must name a public documentation host")


def source(value, where):
    obj(value, where, ("kind", "note", "links"), ("factDate", "testedEnvironment"))
    if not isinstance(value["kind"], str) or value["kind"] not in KINDS:
        fail(where + ".kind", "unknown source kind")
    text(value["note"], where + ".note")
    urls = []
    for n, link in enumerate(array(value["links"], where + ".links", 1, 32)):
        w = f"{where}.links[{n}]"
        obj(link, w, ("title", "url"))
        text(link["title"], w + ".title", 300)
        url = public_url(link["url"], w + ".url")
        urls.append(url)
    if len(urls) != len(set(urls)):
        fail(where + ".links", "duplicate source URL")
    if value["kind"] != "教学推演":
        for k in ("factDate", "testedEnvironment"):
            text(value.get(k), where + "." + k)
    if "factDate" in value:
        text(value["factDate"], where + ".factDate", 300)


def lab(value, where):
    obj(value, where, ("requires", "commands", "expect", "cleanup"))
    for k in ("requires", "expect", "cleanup"):
        text(value[k], where + "." + k)
    strings(value["commands"], where + ".commands", 1, 128, unique=False)


def topology(value, where, nodes):
    obj(value, where, ("zones", "edges"))
    used = []
    for n, zone in enumerate(array(value["zones"], where + ".zones", 1, 12)):
        w = f"{where}.zones[{n}]"
        obj(zone, w, ("label", "nodes"))
        text(zone["label"], w + ".label", 100)
        for j, index in enumerate(array(zone["nodes"], w + ".nodes", 1, nodes)):
            integer(index, f"{w}.nodes[{j}]", 0, nodes - 1)
            used.append(index)
    if len(used) != len(set(used)) or set(used) != set(range(nodes)):
        fail(where + ".zones", "each node must belong to exactly one zone")
    edges = []
    for n, edge in enumerate(array(value["edges"], where + ".edges", 1, 48)):
        w = f"{where}.edges[{n}]"
        obj(edge, w, ("from", "to", "kind", "label"))
        for k in ("from", "to"):
            integer(edge[k], w + "." + k, 0, nodes - 1)
        if edge["from"] == edge["to"] or edge["kind"] not in ("control", "forward", "return"):
            fail(w, "invalid edge direction or kind")
        text(edge["label"], w + ".label", 200)
        edges.append((edge["from"], edge["to"], edge["kind"]))
    if len(edges) != len(set(edges)):
        fail(where + ".edges", "duplicate directed edge")


COMMON = "id order revision group title summary minutes tags scene nodes source related".split()
LESSON = "question steps deep quiz lab".split()
INCIDENT = "symptom impact level probes hypotheses fixes required verify debrief lab".split()


def contrast(value, where, nodes):
    """Cells are row-major, so each axis can be changed independently."""
    def label(part, path, limit):
        text(part, path, limit)
        if any(c in part for c in "\r\n\t|\x60") or part.strip() != part or re.search(r"</?[A-Za-z][^>]*>", part):
            fail(path, "expected one line of plain text")

    obj(value, where, ("question", "fixed", "axes", "cells", "cues"), ("plot",))
    if "plot" in value:
        chart = value["plot"]
        path = where + ".plot"
        obj(chart, path, ("unit", "scale", "series"))
        label(chart["unit"], path + ".unit", 6)
        integer(chart["scale"], path + ".scale", 1)
        for i, series in enumerate(array(chart["series"], path + ".series", 2, 3)):
            p = f"{path}.series[{i}]"
            obj(series, p, ("label", "values"))
            label(series["label"], p + ".label", 14)
            for j, number in enumerate(array(series["values"], p + ".values", 4, 4)):
                integer(number, f"{p}.values[{j}]", 0, chart["scale"])
    label(value["question"], where + ".question", 42)
    label(value["fixed"], where + ".fixed", 96)
    for n, hint in enumerate(array(value["cues"], where + ".cues", nodes, nodes)):
        label(hint, f"{where}.cues[{n}]", 16)
    for n, axis in enumerate(array(value["axes"], where + ".axes", 2, 2)):
        p = f"{where}.axes[{n}]"
        obj(axis, p, ("label", "choices"))
        label(axis["label"], p + ".label", 14)
        for m, choice in enumerate(strings(axis["choices"], p + ".choices", 2, 2, 14)):
            label(choice, f"{p}.choices[{m}]", 14)
    if value["axes"][0]["label"] == value["axes"][1]["label"]:
        fail(where + ".axes", "use distinct conditions")
    limits = {"signal": 24, "why": 116, "check": 80}
    for n, result in enumerate(array(value["cells"], where + ".cells", 4, 4)):
        p = f"{where}.cells[{n}]"
        obj(result, p, limits)
        for key, limit in limits.items():
            label(result[key], p + "." + key, limit)
    if len({r["signal"] for r in value["cells"]}) < 2:
        fail(where + ".cells", "expected at least two different signals")
    if len({tuple(r[k] for k in limits) for r in value["cells"]}) != 4:
        fail(where + ".cells", "provide a distinct explanation or check for every pair")


def validate_item(item, group, where):
    incident = group == "incidents"
    obj(item, where, COMMON + (INCIDENT if incident else LESSON), ("topology", "evidence", "contrast", "opening", "hints", "wrap"))
    identifier(item["id"], where + ".id")
    if item["group"] != group:
        fail(where + ".group", f"expected {group}")
    for k in ("order", "revision"):
        integer(item[k], where + "." + k, 1)
    for k in ("title", "summary"):
        text(item[k], where + "." + k, 160 if k == "title" else 4000)
    integer(item["minutes"], where + ".minutes", 1, 1440)
    strings(item["tags"], where + ".tags", 1, 32, 120)
    strings(item["nodes"], where + ".nodes", 3, 6, 120)
    if not isinstance(item["scene"], str) or item["scene"] not in SCENES:
        fail(where + ".scene", "unknown scene")
    source(item["source"], where + ".source")
    lab(item["lab"], where + ".lab")
    strings(item["related"], where + ".related", 1, 64, 96)
    for n, related in enumerate(item["related"]):
        identifier(related, f"{where}.related[{n}]")
        if related == item["id"]:
            fail(where + ".related", "self reference")
    if item["id"] in NETWORK_IDS and "topology" not in item:
        fail(where + ".topology", "network topic requires topology")
    if "topology" in item:
        topology(item["topology"], where + ".topology", len(item["nodes"]))
    if item["id"] in SPECIALIZED_IDS:
        if "contrast" in item:
            fail(where + ".contrast", "specialized model already available for this topic")
    elif "contrast" not in item:
        fail(where + ".contrast", "expected a comparison for this topic")
    else:
        contrast(item["contrast"], where + ".contrast", len(item["nodes"]))
    if "evidence" in item:
        text(item["evidence"], where + ".evidence")
    if incident:
        for field in ("opening", "wrap"):
            if field in item:
                text(item[field], where + "." + field, 4000)
        if "hints" in item:
            strings(item["hints"], where + ".hints", 3, 3, 4000)
    if not incident:
        text(item["question"], where + ".question", 4000)
        predictions = 0
        for n, step in enumerate(array(item["steps"], where + ".steps", 3, 64)):
            w = f"{where}.steps[{n}]"
            obj(step, w, ("title", "why", "command", "output", "explain", "focus"), ("predict", "evidence", "note"))
            for k in ("title", "why", "command", "output", "explain"):
                text(step[k], w + "." + k, 8192 if k == "command" else 32768)
            integer(step["focus"], w + ".focus", 0, len(item["nodes"]) - 1)
            if "note" in step:
                text(step["note"], w + ".note")
            if "predict" in step:
                question(step["predict"], w + ".predict")
                predictions += 1
            if "evidence" in step:
                text(step["evidence"], w + ".evidence")
        if not predictions:
            fail(where + ".steps", "at least one prediction required")
        bodies = []
        for n, deep in enumerate(array(item["deep"], where + ".deep", 2, 16)):
            w = f"{where}.deep[{n}]"
            obj(deep, w, ("title", "body"), ("note",))
            if "note" in deep:
                text(deep["note"], w + ".note")
            text(deep["title"], w + ".title", 300)
            bodies.append(text(deep["body"], w + ".body"))
        if len(bodies) != len(set(bodies)):
            fail(where + ".deep", "duplicate deep explanation")
        question(item["quiz"], where + ".quiz")
        return
    for k in ("symptom", "impact"):
        text(item[k], where + "." + k)
    if item["level"] not in ("入门", "进阶", "挑战"):
        fail(where + ".level", "unknown difficulty")
    probes, commands = [], {}
    for n, probe in enumerate(array(item["probes"], where + ".probes", 4, 64)):
        w = f"{where}.probes[{n}]"
        obj(probe, w, ("id", "label", "command", "before", "after", "focus", "interpret"), ("evidence", "afterCommand"))
        probes.append(identifier(probe["id"], w + ".id"))
        for k in ("label", "command", "before", "after", "interpret"):
            text(probe[k], w + "." + k)
        if "afterCommand" in probe:
            text(probe["afterCommand"], w + ".afterCommand")
        for phase in ("command", "afterCommand"):
            if phase not in probe:
                continue
            command = normalized_command(probe[phase])
            if not command:
                fail(w + "." + phase, "expected nonempty command after whitespace normalization")
            if command in commands and commands[command] != probe["id"]:
                fail(where + ".probes", "duplicate probe command across phases for different IDs")
            commands[command] = probe["id"]
        integer(probe["focus"], w + ".focus", 0, len(item["nodes"]) - 1)
        if "evidence" in probe:
            text(probe["evidence"], w + ".evidence")
    if len(set(probes)) != len(probes):
        fail(where + ".probes", "duplicate probe ID or command")
    for k in ("hypotheses", "fixes"):
        labels, correct = [], 0
        for n, choice in enumerate(array(item[k], where + "." + k, 3, 16)):
            w = f"{where}.{k}[{n}]"
            obj(choice, w, ("label", "correct", "reason") + (("command",) if k == "fixes" else ()))
            labels.append(text(choice["label"], w + ".label"))
            text(choice["reason"], w + ".reason")
            if k == "fixes":
                text(choice["command"], w + ".command")
                if normalized_command(choice["command"]) in commands:
                    fail(w + ".command", "fix command conflicts with a probe command")
            if type(choice["correct"]) is not bool:
                fail(w + ".correct", "expected boolean")
            correct += choice["correct"]
        if len(set(labels)) != len(labels) or correct != 1:
            fail(where + "." + k, "distinct choices and exactly one correct=true required")
    for k in ("required", "verify"):
        strings(item[k], where + "." + k, 2 if k == "verify" else 1, len(probes), 96)
        unknown = set(item[k]) - set(probes)
        if unknown:
            fail(where + "." + k, "unknown probe IDs: " + ", ".join(sorted(unknown)))
    obj(item["debrief"], where + ".debrief", ("cause", "mechanism", "prevention", "boundary"), ("note",))
    for k, value in item["debrief"].items():
        text(value, where + ".debrief." + k)
    if item["id"] == "service-selector":
        if set(probes) != {"pods", "svc", "slice", "direct", "request"} or not {"pods", "svc", "slice"} <= set(item["required"]) or item["verify"] != ["slice", "request"]:
            fail(where, "service-selector requires five canonical probes, pods/svc/slice evidence and slice/request verification")


def validate_replay(item, where):
    """A rewritten lesson keeps only what saved revision 1 attempts need."""
    obj(item, where, ("id", "revision", "nodes", "scene", "steps", "quiz"), ("topology", "contrast"))
    identifier(item["id"], where + ".id")
    if item["revision"] != 1 or type(item["revision"]) is not int:
        fail(where + ".revision", "revision 1 lessons are frozen")
    strings(item["nodes"], where + ".nodes", 3, 6, 120)
    if item["scene"] not in SCENES:
        fail(where + ".scene", "unknown scene")
    if "topology" in item:
        topology(item["topology"], where + ".topology", len(item["nodes"]))
    if item.get("contrast", True) is not True:
        fail(where + ".contrast", "expected true")
    if item["id"] in NETWORK_IDS and "topology" not in item:
        fail(where + ".topology", "network topic requires topology")
    if (item["id"] in SPECIALIZED_IDS) == ("contrast" in item):
        fail(where + ".contrast", "keep the comparison marker exactly where revision 1 had one")
    asked = []
    for n, step in enumerate(array(item["steps"], where + ".steps", 3, 64)):
        w = f"{where}.steps[{n}]"
        obj(step, w, ("title", "command", "output", "focus"), ("predict",))
        for k in ("title", "command", "output"):
            text(step[k], w + "." + k)
        integer(step["focus"], w + ".focus", 0, len(item["nodes"]) - 1)
        if "predict" in step:
            asked.append((step["predict"], w + ".predict"))
    if not asked:
        fail(where + ".steps", "at least one prediction required")
    for value, w in [*asked, (item["quiz"], where + ".quiz")]:
        obj(value, w, ("choices", "answer"))
        strings(value["choices"], w + ".choices", 2, 8, 1024)
        integer(value["answer"], w + ".answer", 0, len(value["choices"]) - 1)


def load_json(data, where):
    if len(data) > 1024 * 1024:
        fail(where, "JSON file exceeds 1 MiB")
    def pairs(entries):
        result = {}
        for k, v in entries:
            if k in result:
                fail(where, "duplicate JSON key: " + k)
            result[k] = v
        return result
    try:
        return json.loads(data.decode("utf-8"), object_pairs_hook=pairs,
                          parse_constant=lambda value: fail(where, "nonfinite JSON number: " + value))
    except (UnicodeError, json.JSONDecodeError, RecursionError) as exc:
        fail(where, "invalid UTF-8 JSON: " + str(exc))


def catalog(inputs):
    """Validate the cases and the revision 1 lessons kept for saved attempts."""
    incidents, earlier, errors = {}, {}, []
    for path, data in sorted(inputs.items()):
        if not path.startswith("content/") or path.startswith("content/course/"):
            continue
        parts = path.split("/")
        try:
            if len(parts) != 3 or parts[1] not in ("incidents", "revision-1") or not path.endswith(".json"):
                fail(path, "expected content/course/<id>.md, content/incidents/<id>.json or content/revision-1/<id>.json")
            item = load_json(data, path)
            if parts[1] == "incidents":
                validate_item(item, "incidents", path)
            elif "group" in item:
                group = next((g for g, ids in EARLIER_LESSONS.items() if item.get("id") in ids), None)
                if group is None:
                    fail(path + ".id", "not a revision 1 lesson")
                validate_item(item, group, path)
                if item["revision"] != 1:
                    fail(path + ".revision", "revision 1 lessons are frozen; write content/course/<id>.md instead")
            else:
                validate_replay(item, path)
            if parts[2] != item["id"] + ".json":
                fail(path + ".id", "ID does not match filename")
            (incidents if parts[1] == "incidents" else earlier)[item["id"]] = item
        except Invalid as exc:
            errors.append(str(exc))
    for directory, expected, found in (("incidents", INCIDENTS, incidents), ("revision-1", sorted(EARLIER_IDS), earlier)):
        missing = [x for x in expected if x not in found]
        if missing:
            errors.append(f"content/{directory}: missing required IDs: " + ", ".join(missing))
        unknown = sorted(set(found) - set(expected))
        if unknown:
            errors.append(f"content/{directory}: unknown IDs: " + ", ".join(unknown))
    for item in incidents.values():
        position = INCIDENTS.index(item["id"]) + 1 if item["id"] in INCIDENTS else item["order"]
        if item["order"] != position:
            errors.append(f"content/incidents/{item['id']}.json.order: expected position {position}")
    for directory, items in (("incidents", incidents), ("revision-1", earlier)):
        for item in items.values():
            for related in item.get("related", ()):
                if related not in incidents and related not in EARLIER_IDS:
                    errors.append(f"content/{directory}/{item['id']}.json.related: missing target {related}")
    if sum(item["source"]["kind"] == "公开复盘" for item in incidents.values()) < 3:
        errors.append("content/incidents: at least three public postmortem adaptations required")
    if errors:
        raise Invalid("\n".join(errors))
    return sorted(incidents.values(), key=lambda x: x["order"]), earlier


def observations(inputs, valid_ids):
    result, seen = [], set()
    fields = "id group title question environment date steps boundary cleanup related".split()
    for group in ("linux", "kubernetes"):
        path = f"labs/{group}/observations.json"
        for n, item in enumerate(array(load_json(inputs[path], path), path, 1, 256)):
            w = f"{path}[{n}]"
            obj(item, w, fields)
            identifier(item["id"], w + ".id")
            if item["id"] in seen:
                fail(w + ".id", "duplicate observation ID")
            seen.add(item["id"])
            if item["group"] != group:
                fail(w + ".group", f"expected {group}")
            for k in ("title", "question", "environment", "boundary", "cleanup"):
                text(item[k], w + "." + k)
            date(item["date"], w + ".date")
            strings(item["related"], w + ".related", 1, 64, 96)
            for related in item["related"]:
                if related not in valid_ids:
                    fail(w + ".related", "unknown course/case ID " + related)
            for j, step in enumerate(array(item["steps"], w + ".steps", 1, 64)):
                s = f"{w}.steps[{j}]"
                obj(step, s, ("command", "output", "explain"))
                for k, v in step.items():
                    text(v, s + "." + k)
            result.append(item)
    return result
