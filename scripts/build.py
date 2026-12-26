#!/usr/bin/env python3
"""Build course data, the readable course book and source experiment ZIPs.

Run from a clone: python3 scripts/build.py
Read-only comparison: python3 scripts/build.py --check
Before publishing: add --require-complete, which fails while any lesson is unwritten
Experiment data and downloads only: python3 scripts/build.py --labs-only
"""
import sys

sys.dont_write_bytecode = True

import argparse
import ast
import html
import os
from pathlib import Path
import re
import tempfile
from urllib.parse import unquote, urlsplit

from build_course import EARLIER, SYLLABUS_PATH, course, replay_view, search_text
from build_render import archive, curriculum, digest, encoded
from build_validate import IDS, INCIDENTS, Invalid, catalog, fail, load_json, observations, public_text


REQUIRED_LABS = {
    "linux": {"README.md", "linux-lab.py", "lab-init.go", "measurements.json", "observations.json", "LICENSE", "LICENSE-CONTENT", "ATTRIBUTION.md"},
    "kubernetes": {"README.md", "lab.py", "observations.json", "LICENSE", "LICENSE-CONTENT", "ATTRIBUTION.md"},
}
LAB_SUFFIXES = {".md", ".py", ".go", ".json"}
MANAGED = ("web/data", "web/downloads", "docs/curriculum")
MAX_FILE = 2 * 1024 * 1024
MAX_INPUTS = 32 * 1024 * 1024


def safe_path(root, relative):
    if not relative or Path(relative).is_absolute() or ".." in Path(relative).parts:
        fail(relative, "path must remain relative to project")
    current = root
    if current.is_symlink():
        fail(".", "project root is a symlink")
    parts = Path(relative).parts
    for n, part in enumerate(parts):
        current /= part
        if current.is_symlink():
            fail(relative, "symlinks are not permitted")
        if n < len(parts) - 1 and current.exists() and not current.is_dir():
            fail(relative, "parent path is not a directory")
    return current


def regular_files(root, relative):
    base = safe_path(root, relative)
    if not base.exists():
        return []
    if not base.is_dir():
        fail(relative, "expected directory")
    result = []
    for path in sorted(base.rglob("*")):
        rel = path.relative_to(root).as_posix()
        safe_path(root, rel)
        if path.is_dir():
            continue
        if not path.is_file():
            fail(rel, "only regular files are permitted")
        result.append(rel)
    return result


def snapshot(root, labs_only=False):
    paths = ["LICENSE", "LICENSE-CONTENT"]
    for group, required in REQUIRED_LABS.items():
        directory = f"labs/{group}"
        found = regular_files(root, directory)
        missing = required - {p[len(directory) + 1:] for p in found}
        if missing:
            fail(directory, "missing inputs: " + ", ".join(sorted(missing)))
        for path in found:
            filename = Path(path).name
            if filename not in ("LICENSE", "LICENSE-CONTENT") and Path(path).suffix not in LAB_SUFFIXES:
                fail(path, "experiment packages accept only source, JSON, Markdown and licenses")
            paths.append(path)
    if not labs_only:
        paths.extend(regular_files(root, "content"))
    elif safe_path(root, SYLLABUS_PATH).exists():
        paths.append(SYLLABUS_PATH)
    inputs = {}
    for path in sorted(paths):
        target = safe_path(root, path)
        if not target.is_file():
            fail(path, "missing regular input file")
        if target.stat().st_size > MAX_FILE:
            fail(path, "source file exceeds 2 MiB")
        inputs[path] = target.read_bytes()
    if sum(len(x) for x in inputs.values()) > MAX_INPUTS:
        fail("inputs", "source tree exceeds 32 MiB")
    return inputs


def validate_labs(inputs):
    for path, data in inputs.items():
        if not path.startswith("labs/"):
            continue
        try:
            body = data.decode("utf-8")
        except UnicodeError:
            fail(path, "experiment source must be UTF-8")
        public_text(body, path)
        if path.endswith(".py"):
            try:
                ast.parse(body, filename=path)
            except SyntaxError as exc:
                fail(path, f"invalid Python syntax at line {exc.lineno}: {exc.msg}")
        if path.endswith(".json"):
            load_json(data, path)
        if Path(path).name in ("LICENSE", "LICENSE-CONTENT"):
            if data != inputs[Path(path).name]:
                fail(path, "experiment license differs from project license")
    if b"MIT License" not in inputs["LICENSE"] or b"Attribution 4.0 International" not in inputs["LICENSE-CONTENT"]:
        fail("licenses", "expected MIT and CC BY 4.0 license texts")


def json_search_text(value):
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        return "\n".join(json_search_text(v) for v in value)
    if isinstance(value, dict):
        return "\n".join(json_search_text(v) for v in value.values())
    return ""


def figure_ids(root):
    return {Path(p).stem for p in regular_files(root, "web/figures") if p.endswith(".js") and not Path(p).name.startswith("_")}


def readable_lessons(outline, written, earlier, incidents):
    """Lessons in reading order. A rewritten lesson replaces its revision 1 text."""
    result, order = [], 0
    for number, part in enumerate(outline["parts"], 1):
        for planned in part["lessons"]:
            order += 1
            identifier = planned["id"]
            if identifier in written:
                item = written[identifier]
            elif identifier in earlier:
                item = earlier[identifier]
                if "summary" not in item:
                    fail(f"{EARLIER}{identifier}.json", "only the replay data is left; content/course needs this lesson")
                # Revision 1 texts and cases each named some of the other; keep both directions.
                cases = {x["id"] for x in incidents if x["id"] in item["related"] or identifier in x["related"]}
                item = {**item, "cases": [x for x in INCIDENTS if x in cases]}
            else:
                continue
            result.append({**item, "group": "course", "part": number, "order": order})
    return result


def directory_entry(item):
    if item["group"] == "incidents":
        entry = {k: item[k] for k in ("id", "order", "revision", "group", "title", "summary", "minutes", "tags", "level", "impact")}
        match = re.search(r"(?<![0-9])[0-2]?[0-9]:[0-5][0-9](?![0-9])(?: UTC)?", item["symptom"] + " " + item.get("opening", ""))
        phase = re.match(r"^(.{1,22}?(?:之后|期间|以后|后|起))", item["symptom"])
        entry["alertTime"] = match.group(0) if match else phase.group(0) if phase else ""
        return entry
    entry = {k: item[k] for k in ("id", "order", "part", "revision", "group", "title", "summary", "minutes", "tags", "cases")}
    # Enough to show reading progress from a saved attempt without loading the text.
    entry["sectionCount"] = len(item["sections"] if "sections" in item else item["steps"])
    entry["quizAnswer"] = item["quiz"]["answer"]
    return entry


def check_complete(outline, written, incidents):
    missing = [x["id"] for part in outline["parts"] for x in part["lessons"] if x["id"] not in written]
    covered = {case for lesson in written.values() for case in lesson["cases"]}
    errors = []
    if missing:
        total = sum(len(part["lessons"]) for part in outline["parts"])
        errors.append(f"content/course: {len(missing)} of {total} lessons unwritten: " + ", ".join(missing))
    uncovered = [x["id"] for x in incidents if x["id"] not in covered]
    if uncovered:
        errors.append("content/course: no lesson names these cases: " + ", ".join(uncovered))
    if errors:
        raise Invalid("\n".join(errors))


def expected_outputs(inputs, labs_only=False, figures=frozenset(), require_complete=False):
    validate_labs(inputs)
    if labs_only:
        outline = load_json(inputs[SYLLABUS_PATH], SYLLABUS_PATH) if SYLLABUS_PATH in inputs else {"parts": []}
        valid_ids = IDS | {x["id"] for part in outline["parts"] for x in part["lessons"]}
    else:
        incidents, earlier = catalog(inputs)
        outline, written = course(inputs, [x["id"] for x in incidents], figures)
        if require_complete:
            check_complete(outline, written, incidents)
        lessons = readable_lessons(outline, written, earlier, incidents)
        valid_ids = {x["id"] for x in [*lessons, *incidents]}
    replay = observations(inputs, valid_ids)
    lab_inputs = {k: v for k, v in inputs.items() if not k.startswith("content/")}
    replay_version = digest(lab_inputs)
    out = {
        "web/data/observations.json": encoded(replay),
        "web/data/observations-version.json": encoded({"schemaVersion": 1, "version": replay_version, "count": len(replay)}),
        "web/downloads/LICENSE": inputs["LICENSE"],
        "web/downloads/LICENSE-CONTENT": inputs["LICENSE-CONTENT"],
    }
    for group in REQUIRED_LABS:
        out[f"web/downloads/{group}.zip"] = archive(inputs, group)
    out["web/downloads/README.md"] = (
        "# Kube Atlas 实验源码包\n\n"
        "[Linux 实验](linux.zip) · [Kubernetes 实验](kubernetes.zip)\n\n"
        "下载后解压，在对应目录先阅读 README.md。Linux 固定程序按指南从 Go 源码编译。"
        "实验脚本先预览，在有权操作的隔离环境确认前提、预算和清理条件后执行。\n\n"
        "作者：hpliStartAgain and contributors。代码 [MIT](LICENSE)，原创课文 [CC BY 4.0](LICENSE-CONTENT)。"
        "每个包含独立许可、署名、说明和观察记录。\n"
    ).encode()
    if not labs_only:
        version = digest(inputs)
        items = [*lessons, *incidents]
        readable = {x["id"] for x in lessons}
        out["web/data/index.json"] = encoded([directory_entry(item) for item in items])
        # Titles of readable lessons live in the index; the outline names only the rest.
        out["web/data/syllabus.json"] = encoded([{
            **part, "lessons": [{"id": x["id"]} if x["id"] in readable else x for x in part["lessons"]]
        } for part in outline["parts"]])
        out["web/data/search.json"] = encoded([{
            "id": item["id"], "text": search_text(item) if "sections" in item else json_search_text(item)
        } for item in items])
        for item in items:
            out[f"web/data/items/{item['id']}.json"] = encoded(item)
        for identifier in written:
            if identifier in earlier:
                item = earlier[identifier]
                out[f"web/data/revision-1/{identifier}.json"] = encoded(replay_view(item) if "summary" in item else item)
        out["web/data/version.json"] = encoded({
            "schemaVersion": 2, "algorithm": "blake2b-256", "contentVersion": version,
            "observationsVersion": replay_version,
            "counts": {"lessons": len(lessons), "planned": sum(len(p["lessons"]) for p in outline["parts"]), "incidents": len(incidents), "observations": len(replay)},
            "revisions": {x["id"]: x["revision"] for x in items},
        })
        out.update(curriculum(outline, lessons, incidents, replay, version))
    return out


def check_links(inputs, outputs):
    available = {**inputs, **outputs}
    pattern = re.compile(r"\[[^\]\n]*\]\((?:<([^>]+)>|([^\s)]+))\)")
    def without_code(body):
        return re.sub(r"(?ms)^(`{3,})[^\n]*\n.*?^\1\s*$", "", body)
    def anchors(body):
        result, counts = set(), {}
        for heading in re.findall(r"(?m)^#{1,6}\s+(.+?)\s*#*\s*$", without_code(body)):
            value = html.unescape(heading).lower().replace("\\", "").replace("`", "")
            value = re.sub(r"<[^>]*>", "", value)
            value = re.sub(r"[^\w\- ]", "", value).replace(" ", "-")
            n = counts.get(value, 0)
            counts[value] = n + 1
            result.add(value if not n else value + "-" + str(n))
        return result
    for path, data in available.items():
        if not path.endswith(".md"):
            continue
        body = data.decode("utf-8")
        # Links inside authored code samples describe command output.
        body = without_code(body)
        for match in pattern.finditer(body):
            url = match.group(1) or match.group(2)
            try:
                parsed = urlsplit(url)
            except ValueError:
                fail(path, "invalid Markdown destination")
            if parsed.scheme or parsed.netloc or not parsed.path:
                continue
            target = Path(os.path.normpath(str(Path(path).parent / unquote(parsed.path)))).as_posix()
            if target.startswith("../") or target.startswith("/") or target not in available:
                fail(path, f"broken or nonportable link: {url}")
            if parsed.fragment and target.endswith(".md") and unquote(parsed.fragment) not in anchors(available[target].decode("utf-8")):
                fail(path, f"missing Markdown heading: {url}")


def current_outputs(root, labs_only):
    paths = []
    for directory in MANAGED:
        if labs_only and directory == "docs/curriculum":
            continue
        for path in regular_files(root, directory):
            if not labs_only or path.startswith("web/downloads/") or Path(path).name in ("observations.json", "observations-version.json"):
                paths.append(path)
    return {path: safe_path(root, path).read_bytes() for path in paths}


def build(root, check=False, labs_only=False, require_complete=False):
    inputs = snapshot(root, labs_only)
    outputs = expected_outputs(inputs, labs_only, figure_ids(root), require_complete)
    check_links(inputs, outputs)
    before = current_outputs(root, labs_only)
    missing = sorted(outputs.keys() - before.keys())
    stale = sorted(before.keys() - outputs.keys())
    changed = sorted(k for k in outputs.keys() & before.keys() if before[k] != outputs[k])
    if check and (missing or stale or changed):
        messages = [f"{p}: {label}" for label, paths in (("missing generated file", missing), ("obsolete generated file", stale), ("outdated generated file", changed)) for p in paths]
        raise Invalid("\n".join(messages))
    if snapshot(root, labs_only) != inputs:
        fail("inputs", "inputs changed during build; retry after authors finish")
    if not check:
        # Validate all destination parents before changing any output.
        for path in outputs:
            target = safe_path(root, path)
            if target.exists() and not target.is_file():
                fail(path, "generated destination is not a regular file")
        for path in missing + changed:
            target = safe_path(root, path)
            target.parent.mkdir(parents=True, exist_ok=True)
            handle, temp_name = tempfile.mkstemp(prefix=".build-", dir=target.parent)
            try:
                with os.fdopen(handle, "wb") as stream:
                    stream.write(outputs[path])
                os.chmod(temp_name, 0o644)
                os.replace(temp_name, target)
            finally:
                if os.path.exists(temp_name):
                    os.unlink(temp_name)
        for path in stale:
            safe_path(root, path).unlink()
    return {"mode": "labs" if labs_only else "full", "outputs": len(outputs), "updated": 0 if check else len(missing) + len(changed), "removed": 0 if check else len(stale)}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="compare generated files without writing")
    parser.add_argument("--labs-only", action="store_true", help="build experiment arrays and downloads independently")
    parser.add_argument("--require-complete", action="store_true", help="fail unless every lesson in syllabus.json is written")
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parent.parent, help="project root (defaults to this checkout)")
    args = parser.parse_args(argv)
    if args.labs_only and args.require_complete:
        parser.error("--require-complete checks lessons, which --labs-only skips")
    try:
        result = build(args.root.absolute(), args.check, args.labs_only, args.require_complete)
    except (Invalid, OSError) as exc:
        print(str(exc), file=sys.stderr)
        return 1
    print(" ".join(f"{k}={v}" for k, v in result.items()))
    return 0


if __name__ == "__main__":
    sys.exit(main())
