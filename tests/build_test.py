"""Build regressions using disposable source trees.

Run: python3 -m unittest discover -s tests -p 'build*.py'
KUBE_ATLAS_TEST_TMP optionally selects the parent of disposable fixtures.
"""
import sys

sys.dont_write_bytecode = True

import copy
import io
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import zipfile

PROJECT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT / "scripts"))
import build
from build_render import encoded
from build_course import SYLLABUS_PATH, replay_view
from build_validate import EARLIER_IDS, EARLIER_LESSONS, INCIDENTS, Invalid, NETWORK_IDS, SPECIALIZED_IDS, load_json, normalized_command, validate_item


def fixture_item(group, identifier, order):
    source = {"kind": "教学推演", "note": "测试用模型，数据只在临时目录中生成。", "links": [{"title": "Kubernetes documentation", "url": "https://kubernetes.io/docs/"}]}
    item = dict(id=identifier, group=group, order=order, revision=1, title="测试对象 " + identifier,
                summary="验证生成工具的输入与输出。", minutes=5, tags=["fixture"], scene="flow",
                nodes=["请求", "控制", "结果"], source=source, related=["service-selector" if identifier != "service-selector" else "pid-proc"],
                lab={"requires": "独立测试环境；未知对象时停止。", "commands": ["printf fixture", "printf fixture"], "expect": "只读测试文本。", "cleanup": "本地临时目录由测试回收。"})
    if identifier in NETWORK_IDS:
        item["topology"] = {"zones": [{"label": "模型", "nodes": [0, 1, 2]}], "edges": [{"from": 0, "to": 1, "kind": "forward", "label": "请求"}, {"from": 1, "to": 2, "kind": "control", "label": "调谐"}]}
    q = {"prompt": "选择结果", "choices": ["观察 A", "观察 B"], "answer": 1, "reason": "B 是测试期望。"}
    if group != "incidents":
        item.update(question="操作前应预测什么？", steps=[dict(title=f"步骤 {n}", why="区分两个输入。", command=f"printf {n}", output=f"观察 {n}", explain="输出属于测试模型。", focus=n) for n in range(3)],
                    deep=[{"title": "机制", "body": "测试模型的输入决定输出。"}, {"title": "反例", "body": "真实环境需要独立证据。"}], quiz=copy.deepcopy(q))
        item["steps"][0]["predict"] = copy.deepcopy(q)
    else:
        probes = ["pods", "svc", "slice", "direct", "request"]
        item.update(symptom="测试请求失败。", impact="测试对象不可用。", level="入门", probes=[dict(id=p, label=p, command="printf " + p, before="故障", after="恢复", focus=n % 3, interpret="检查 " + p) for n, p in enumerate(probes)],
                    hypotheses=[dict(label="判断 " + str(n), correct=n == 1, reason="区分候选原因。") for n in range(3)],
                    fixes=[dict(label="处置 " + str(n), command="printf fix" + str(n), correct=n == 1, reason="验证处置效果。") for n in range(3)],
                    required=["pods", "svc", "slice"], verify=["slice", "request"], debrief={"cause": "模型输入", "mechanism": "改变输入", "prevention": "检查输入", "boundary": "仅测试模型"})
        if order <= 3:
            item["source"].update(kind="公开复盘", factDate="2020-01-01（原始记录日期）", testedEnvironment="测试模型")
    if identifier not in SPECIALIZED_IDS:
        item["contrast"] = {
            "question": "固定一个输入，另一个输入有什么影响？", "fixed": "只观察当前请求。",
            "axes": [{"label": "副本数", "choices": ["1", "2"]}, {"label": "可用区", "choices": ["甲", "乙"]}],
            "cells": [{"signal": f"已就绪 {i // 2 + 1}", "why": f"第 {i + 1} 个组合", "check": "核对实际就绪数"} for i in range(4)],
            "cues": ["哪个请求", "哪次调谐", "怎样复查"],
        }
    return item


ARTICLE = """---
id: {id}
title: 新写的 {id}
lead: 先遇到麻烦，再给机制。
tags: 进程, 编号, 示例, 测试
terms: 进程
cases: service-selector
evidence: 测试数据
---
开场一段。

::figure pid-proc

## 第一次尝试

先看 `ps` 的输出，**结论是编号变了**。

```console
$ printf article
article output
```

::predict
Q: 会看到什么？
- 甲
- 乙
A: 1
R: 预测的理由
::

## 总结

::table
写法 | 含义
`a` | 甲
::

::quiz
Q: 换个场景呢？
- 丙
- 丁
A: 0
R: 课后题的理由
::
::sources
- 官方文档 | https://kubernetes.io/docs/ | 核对定义
::
"""


def write_article(root, identifier, **changes):
    text = ARTICLE.format(id=identifier)
    for old, new in changes.values():
        assert old in text, old
        text = text.replace(old, new, 1)
    path = root / "content/course" / (identifier + ".md")
    path.write_text(text)
    return path


def fixture_tree(root):
    for name in ("LICENSE", "LICENSE-CONTENT"):
        (root / name).write_bytes((PROJECT / name).read_bytes())
    for group, ids in {**EARLIER_LESSONS, "incidents": INCIDENTS}.items():
        directory = root / "content" / ("incidents" if group == "incidents" else "revision-1")
        directory.mkdir(parents=True, exist_ok=True)
        for order, identifier in enumerate(ids, 1):
            (directory / (identifier + ".json")).write_bytes(encoded(fixture_item(group, identifier, order)))
    parts = [{"title": f"部分 {n}", "question": f"问题 {n}？", "lessons": [{"id": x, "title": "计划 " + x} for x in ids], "cases": []}
             for n, ids in enumerate(EARLIER_LESSONS.values(), 1)]
    parts[0]["lessons"].insert(0, {"id": "process-birth", "title": "计划中的第一课"})
    parts[1]["cases"] = INCIDENTS[:9]
    parts[2]["cases"] = INCIDENTS[9:]
    (root / "content/course").mkdir()
    (root / SYLLABUS_PATH).write_bytes(encoded({"parts": parts}))
    (root / "web/figures").mkdir(parents=True)
    (root / "web/figures/pid-proc.js").write_text("export default () => {};\n")
    for group, required in build.REQUIRED_LABS.items():
        directory = root / "labs" / group
        directory.mkdir(parents=True)
        observation = dict(id=group + "-fixture", group=group, title="只读测试观察", question="如何生成？", environment="Python standard library fixture", date="2020-01-01", steps=[dict(command="printf fixture", output="fixture", explain="测试数据")], boundary="只在测试临时目录中使用。", cleanup="临时目录回收。", related=["pid-proc"])
        for name in required:
            if name in ("LICENSE", "LICENSE-CONTENT"):
                body = (root / name).read_bytes()
            elif name == "observations.json":
                body = encoded([observation])
            elif name.endswith(".json"):
                body = encoded({"value": 1})
            elif name.endswith(".py"):
                body = b'raise RuntimeError("experiment scripts must never be executed by the build")\n'
            elif name.endswith(".go"):
                body = b'package main\nfunc main() {}\n'
            else:
                body = b'# Fixture\n\n[MIT](LICENSE) and [CC BY](LICENSE-CONTENT).\n'
            (directory / name).write_bytes(body)


def tree_state(root):
    return {x.relative_to(root).as_posix(): (x.read_bytes(), x.stat().st_mtime_ns) for x in root.rglob("*") if x.is_file() and not x.is_symlink()}


class BuildTests(unittest.TestCase):
    def setUp(self):
        parent = os.environ.get("KUBE_ATLAS_TEST_TMP")
        if parent:
            Path(parent).mkdir(parents=True, exist_ok=True)
        self.temp = tempfile.TemporaryDirectory(prefix="atlas-build-", dir=parent)
        self.root = Path(self.temp.name)
        fixture_tree(self.root)

    def tearDown(self):
        self.temp.cleanup()

    def edit(self, identifier, mutate):
        path = next((self.root / "content").rglob(identifier + ".json"))
        data = json.loads(path.read_text())
        mutate(data)
        path.write_bytes(encoded(data))
        return path

    def test_repeatable_and_read_only_check(self):
        build.build(self.root)
        first = tree_state(self.root)
        build.build(self.root)
        self.assertEqual(first, tree_state(self.root))
        build.build(self.root, check=True)
        self.assertEqual(first, tree_state(self.root))
        version = json.loads((self.root / "web/data/version.json").read_text())
        self.assertEqual(version["counts"], dict(lessons=40, planned=41, incidents=17, observations=2))
        self.assertNotIn(str(self.root), (self.root / "web/data/version.json").read_text())

    def test_check_reports_missing_obsolete_and_changed_without_writing(self):
        build.build(self.root)
        (self.root / "web/data/index.json").unlink()
        (self.root / "docs/curriculum/obsolete.md").write_text("obsolete")
        (self.root / "web/downloads/README.md").write_text("old")
        before = tree_state(self.root)
        with self.assertRaises(Invalid) as caught:
            build.build(self.root, check=True)
        message = str(caught.exception)
        for expected in ("web/data/index.json: missing", "docs/curriculum/obsolete.md: obsolete", "web/downloads/README.md: outdated"):
            self.assertIn(expected, message)
        self.assertEqual(before, tree_state(self.root))
        build.build(self.root)
        build.build(self.root, check=True)

    def test_invalid_input_protects_existing_outputs(self):
        build.build(self.root)
        self.edit("pid-proc", lambda x: x["quiz"].update(answer=True))
        before = tree_state(self.root)
        with self.assertRaisesRegex(Invalid, r"pid-proc.json.quiz.answer"):
            build.build(self.root)
        self.assertEqual(before, tree_state(self.root))

    def test_field_and_semantic_rejections(self):
        mutations = [
            ("revision", lambda x: x.update(revision=0)),
            ("unknown fields", lambda x: x.update(done=True)),
            ("choices", lambda x: x["quiz"].update(choices=["same", "same"])),
            ("answer", lambda x: x["quiz"].update(answer=9)),
            ("focus", lambda x: x["steps"][0].update(focus=9)),
            ("prediction", lambda x: x["steps"][0].pop("predict")),
            ("HTTPS", lambda x: x["source"]["links"][0].update(url="http://example.com")),
            ("HTTPS", lambda x: x["source"]["links"][0].update(url="https://docs.invalid/path")),
            ("credential query", lambda x: x["source"]["links"][0].update(url="https://kubernetes.io/docs/?token=sample")),
            ("kind", lambda x: x["source"].update(kind=[])),
            ("factDate", lambda x: x["source"].update(kind="现场实测")),
            ("private path", lambda x: x.update(summary="/Users/private/example")),
            ("IPv4", lambda x: x.update(summary="10.20.30.40")),
            ("active HTML", lambda x: x.update(summary="<script>alert(1)</script>")),
            ("control", lambda x: x.update(summary="hello\u202etest")),
            ("length", lambda x: x.update(title="x" * 161)),
            ("self reference", lambda x: x.update(related=[x["id"]])),
        ]
        for message, mutate in mutations:
            with self.subTest(message=message):
                item = fixture_item("kernel", "pid-proc", 2)
                mutate(item)
                with self.assertRaisesRegex(Invalid, message):
                    validate_item(item, "kernel", "fixture")

    def test_graph_and_case_rejections(self):
        item = fixture_item("runtime", "veth-pair", 6)
        item["topology"]["edges"][0]["to"] = 99
        with self.assertRaisesRegex(Invalid, r"topology.edges\[0\].to"):
            validate_item(item, "runtime", "fixture")
        for mutate, message in [
            (lambda x: x["required"].append("unknown"), "unknown probe"),
            (lambda x: x.update(verify=["slice"]), "array"),
            (lambda x: x["hypotheses"][0].update(correct=True), "exactly one"),
            (lambda x: x["probes"][1].update(command=x["probes"][0]["command"]), "duplicate probe"),
        ]:
            with self.subTest(message=message):
                case = fixture_item("incidents", "service-selector", 6)
                mutate(case)
                with self.assertRaisesRegex(Invalid, message):
                    validate_item(case, "incidents", "fixture")

    def test_optional_after_command_round_trip_and_default(self):
        self.edit("service-selector", lambda x: x["probes"][2].update(afterCommand="printf slice-after"))
        build.build(self.root)
        case = json.loads((self.root / "web/data/items/service-selector.json").read_text())
        self.assertEqual(case["probes"][2]["afterCommand"], "printf slice-after")
        self.assertNotIn("afterCommand", case["probes"][0])
        body = (self.root / "docs/curriculum/service-selector.md").read_text()
        self.assertLess(body.index("复盘：从影响追到原因"), body.index("printf slice-after"))
        self.assertIn("printf slice", body)
        self.assertIn("printf request", body)
        build.build(self.root, check=True)

    def test_after_command_rejects_empty_types_and_phase_collisions(self):
        bad = ["", " \t\n", "\ufeff", None, False, 1, [], {}, "x" * 32769]
        for value in bad:
            case = fixture_item("incidents", "service-selector", 6)
            case["probes"][0]["afterCommand"] = value
            with self.subTest(value=value), self.assertRaisesRegex(Invalid, "afterCommand"):
                validate_item(case, "incidents", "fixture")
        mutations = [
            lambda x: x["probes"][0].update(afterCommand="  printf\t svc  "),
            lambda x: x["probes"][1].update(command="printf\u00a0pods"),
            lambda x: (x["probes"][0].update(afterCommand="printf new"), x["probes"][1].update(afterCommand="printf\tnew")),
            lambda x: x["probes"][0].update(afterCommand="printf\ufefffix0"),
            lambda x: x["probes"][0].update(command="printf fix1"),
        ]
        for n, mutate in enumerate(mutations):
            case = fixture_item("incidents", "service-selector", 6)
            mutate(case)
            with self.subTest(collision=n), self.assertRaisesRegex(Invalid, "duplicate probe|fix command conflicts"):
                validate_item(case, "incidents", "fixture")
        case = fixture_item("incidents", "service-selector", 6)
        case["probes"][0]["afterCommand"] = "  printf\tpods  "
        validate_item(case, "incidents", "fixture")
        lesson = fixture_item("kernel", "ns-handles", 1)
        lesson["steps"][0]["afterCommand"] = "printf unsupported"
        with self.assertRaisesRegex(Invalid, "unknown fields: afterCommand"):
            validate_item(lesson, "kernel", "fixture")

    def test_command_whitespace_matches_browser_rules(self):
        for whitespace in ("\t", "\n", "\r", " ", "\u00a0", "\u1680", "\u2003", "\u2028", "\u2029", "\u202f", "\u205f", "\u3000", "\ufeff"):
            with self.subTest(whitespace=repr(whitespace)):
                self.assertEqual(normalized_command(whitespace + "printf" + whitespace * 2 + "pods" + whitespace), "printf pods")
        self.assertEqual(normalized_command("printf\u0085pods"), "printf\u0085pods")
        self.assertEqual(normalized_command("printf\u180epods"), "printf\u180epods")

    def test_contrast_semantics_and_book(self):
        for mutate in (
            lambda x: x.pop("contrast"),
            lambda x: x["contrast"]["axes"][0].update(choices=["1", "1"]),
            lambda x: x["contrast"]["axes"][0].update(label="可用区"),
            lambda x: x["contrast"]["cells"].pop(),
            lambda x: x["contrast"]["cells"][2].update(why="多行\n内容"),
            lambda x: x["contrast"]["cells"][2].update(signal="过" * 25),
            lambda x: x["contrast"]["cells"].__setitem__(0, x["contrast"]["cells"][1]),
            lambda x: x["contrast"]["cues"].pop(),
            lambda x: x["contrast"].update(plot={"unit": "个", "scale": 4, "series": [
                {"label": "当前", "values": [1, 2, 3, 5]}, {"label": "目标", "values": [1, 2, 3, 4]}]}),
            lambda x: x["contrast"].update(unknown=True),
        ):
            item = fixture_item("kernel", "ns-handles", 1)
            mutate(item)
            with self.assertRaisesRegex(Invalid, "contrast"):
                validate_item(item, "kernel", "fixture")
        from build_render import item_markdown
        item = fixture_item("kernel", "ns-handles", 1)
        book = item_markdown(item, [])
        for index, (a, b) in enumerate([("1", "甲"), ("1", "乙"), ("2", "甲"), ("2", "乙")]):
            self.assertIn(f"| {a} | {b} | 已就绪 {a} | 第 {index+1} 个组合 | 核对实际就绪数 |", book)

    def test_catalog_missing_reference_order_and_duplicate_id(self):
        self.edit("pid-proc", lambda x: x.update(related=["missing-object"]))
        self.edit("service-selector", lambda x: x.update(order=1))
        (self.root / "content/revision-1/copy.json").write_bytes(encoded(fixture_item("kernel", "pid-proc", 2)))
        (self.root / "content/revision-1/cni-ipam.json").unlink()
        with self.assertRaises(Invalid) as caught:
            build.build(self.root)
        for message in ("ID does not match filename", "missing target missing-object", "expected position 6", "missing required IDs: cni-ipam"):
            self.assertIn(message, str(caught.exception))
        self.assertFalse((self.root / "web/data").exists())

    def test_strict_json(self):
        for value in (b'{"x":1,"x":2}', b'{"x":NaN}', b'\xff', b'[] trailing'):
            with self.subTest(value=value), self.assertRaises(Invalid):
                load_json(value, "fixture.json")

    def test_labs_only_and_growth(self):
        shutil.rmtree(self.root / "content")
        build.build(self.root, labs_only=True)
        first = (self.root / "web/data/observations-version.json").read_bytes()
        path = self.root / "labs/linux/observations.json"
        data = json.loads(path.read_text())
        added = copy.deepcopy(data[0])
        added["id"] = "linux-new-observation"
        data.append(added)
        path.write_bytes(encoded(data))
        (self.root / "labs/linux/supplement.py").write_text('raise RuntimeError("never execute")\n')
        build.build(self.root, labs_only=True)
        build.build(self.root, check=True, labs_only=True)
        self.assertNotEqual(first, (self.root / "web/data/observations-version.json").read_bytes())
        self.assertEqual(len(json.loads((self.root / "web/data/observations.json").read_text())), 3)
        with self.assertRaisesRegex(Invalid, "missing required IDs"):
            build.build(self.root)

    def test_article_replaces_revision_1_text_and_keeps_its_replay_data(self):
        build.build(self.root)
        self.assertFalse((self.root / "web/data/revision-1").exists())
        write_article(self.root, "pid-proc")
        original = json.loads((self.root / "content/revision-1/pid-proc.json").read_text())
        build.build(self.root)
        read = lambda name: json.loads((self.root / "web/data" / name).read_text())
        entry = next(x for x in read("index.json") if x["id"] == "pid-proc")
        self.assertEqual((entry["revision"], entry["part"], entry["sectionCount"], entry["quizAnswer"], entry["cases"]), (2, 1, 2, 0, ["service-selector"]))
        self.assertEqual(read("version.json")["revisions"]["pid-proc"], 2)
        self.assertEqual(read("revision-1/pid-proc.json"), json.loads(encoded(replay_view(original))))
        self.assertNotIn("summary", read("revision-1/pid-proc.json"))
        self.assertEqual([x.name for x in (self.root / "web/data/revision-1").iterdir()], ["pid-proc.json"])
        self.assertIn("article output", next(x["text"] for x in read("search.json") if x["id"] == "pid-proc"))
        body = (self.root / "docs/curriculum/pid-proc.md").read_text()
        visible, _ = reader_sections(body)
        for hidden in ("预测的理由", "课后题的理由"):
            self.assertIn(hidden, body)
            self.assertNotIn(hidden, visible)
        self.assertIn("| `a` | 甲 |", body)
        # The trimmed source file gives byte-identical site data.
        before = (self.root / "web/data/revision-1/pid-proc.json").read_bytes()
        (self.root / "content/revision-1/pid-proc.json").write_bytes(encoded(replay_view(original)))
        build.build(self.root)
        self.assertEqual(before, (self.root / "web/data/revision-1/pid-proc.json").read_bytes())

    def test_trimmed_lesson_needs_its_article(self):
        self.edit("pid-proc", lambda x: None)
        path = self.root / "content/revision-1/pid-proc.json"
        path.write_bytes(encoded(replay_view(json.loads(path.read_text()))))
        with self.assertRaisesRegex(Invalid, "pid-proc.json: only the replay data is left"):
            build.build(self.root)
        broken = json.loads(path.read_text())
        broken["steps"][0]["predict"]["answer"] = 9
        path.write_bytes(encoded(broken))
        with self.assertRaisesRegex(Invalid, r"steps\[0\].predict.answer"):
            build.build(self.root)

    def test_unwritten_lessons_are_outlined_and_block_release(self):
        build.build(self.root)
        self.assertNotIn("process-birth", [x["id"] for x in json.loads((self.root / "web/data/index.json").read_text())])
        first = json.loads((self.root / "web/data/syllabus.json").read_text())[0]["lessons"]
        self.assertEqual(first[:2], [{"id": "process-birth", "title": "计划中的第一课"}, {"id": "ns-handles"}])
        self.assertIn("计划中的第一课（正在写）", (self.root / "docs/curriculum/README.md").read_text())
        with self.assertRaisesRegex(Invalid, "41 of 41 lessons unwritten"):
            build.build(self.root, require_complete=True)
        for identifier in ["process-birth", *EARLIER_IDS]:
            write_article(self.root, identifier)
        with self.assertRaisesRegex(Invalid, "no lesson names these cases: api-storm") as caught:
            build.build(self.root, require_complete=True)
        self.assertNotIn("unwritten", str(caught.exception))
        write_article(self.root, "process-birth", cases=("cases: service-selector", "cases: " + ", ".join(INCIDENTS)))
        build.build(self.root, require_complete=True)
        build.build(self.root, check=True, require_complete=True)
        self.assertEqual(json.loads((self.root / "web/data/version.json").read_text())["counts"]["lessons"], 41)

    def test_zip_regular_portable_and_self_contained(self):
        build.build(self.root)
        data = (self.root / "web/downloads/linux.zip").read_bytes()
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            self.assertEqual(z.namelist(), sorted(z.namelist()))
            for info in z.infolist():
                self.assertTrue(info.filename.startswith("linux/"))
                self.assertNotIn("..", Path(info.filename).parts)
                self.assertEqual(info.date_time, (1980, 1, 1, 0, 0, 0))
                self.assertTrue(stat.S_ISREG(info.external_attr >> 16))
                self.assertEqual(z.read(info), (self.root / "labs" / info.filename).read_bytes())
            self.assertIn("linux/LICENSE", z.namelist())
            self.assertIn("linux/LICENSE-CONTENT", z.namelist())
            self.assertNotIn("linux/lab-init", z.namelist())

    def test_symlinks_binary_and_broken_links_rejected(self):
        for name in ("lab-init", "archive.zip"):
            path = self.root / "labs/linux" / name
            path.write_bytes(b"\x00")
            with self.assertRaisesRegex(Invalid, "only source"):
                build.build(self.root)
            path.unlink()
        link = self.root / "labs/linux/alias.md"
        link.symlink_to("README.md")
        with self.assertRaisesRegex(Invalid, "symlinks"):
            build.build(self.root)
        link.unlink()
        (self.root / "labs/linux/README.md").write_text("[missing](missing.md)")
        with self.assertRaisesRegex(Invalid, "broken or nonportable"):
            build.build(self.root)

    def test_markdown_order_and_safe_code_fence(self):
        self.edit("pid-proc", lambda x: x["steps"][0].update(output="```\n</details>\n```"))
        build.build(self.root)
        body = (self.root / "docs/curriculum/pid-proc.md").read_text()
        self.assertLess(body.index("先预测"), body.index("printf 0"))
        self.assertIn("````text", body)
        self.assertIn("<details>", body)
        self.assertIn("## 独立复现与预检", body)
        self.assertIn("## 清理", body)
        self.assertIn("CC BY 4.0", body)

    def test_case_commands_distinguish_replay_and_independent_lab(self):
        source = self.root / "content/incidents/service-selector.json"
        original = source.read_bytes()
        case = json.loads(original)
        build.build(self.root)
        body = (self.root / "docs/curriculum/service-selector.md").read_text()
        self.assertLess(body.index("回放本案预设证据"), body.index(case["probes"][0]["command"]))
        self.assertLess(body.index("网页模拟选项"), body.index(case["fixes"][0]["command"]))
        lab_section = body[body.index("## 独立复现与预检"):]
        self.assertLess(lab_section.index("自有隔离环境中的独立复现"), lab_section.index(case["lab"]["commands"][0]))
        self.assertEqual(source.read_bytes(), original)
        for probe in case["probes"]:
            self.assertIn(probe["before"], body)
            self.assertIn(probe["after"], body)

    def test_clone_entrypoint_needs_only_public_checkout(self):
        scripts = self.root / "scripts"
        scripts.mkdir()
        for path in (PROJECT / "scripts").glob("build*.py"):
            shutil.copyfile(path, scripts / path.name)
        command = [sys.executable, str(scripts / "build.py")]
        result = subprocess.run(command, cwd=self.root, capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        before = tree_state(self.root)
        result = subprocess.run(command + ["--check"], cwd=self.root, capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(before, tree_state(self.root))

    def test_input_change_stops_before_writes(self):
        original = build.snapshot(self.root)
        changed = dict(original, **{"LICENSE": b"changed"})
        with patch.object(build, "snapshot", side_effect=[original, changed]):
            with self.assertRaisesRegex(Invalid, "inputs changed"):
                build.build(self.root)
        self.assertFalse((self.root / "web/data").exists())

    def test_course_book_links_include_real_headings(self):
        build.build(self.root)
        coverage = (self.root / "docs/curriculum/coverage.md").read_text()
        self.assertEqual(coverage.count("#独立复现与预检"), 57)
        self.assertIn("#清理", coverage)
        write_article(self.root, "pid-proc")
        build.build(self.root)
        coverage = (self.root / "docs/curriculum/coverage.md").read_text()
        self.assertEqual(coverage.count("#独立复现与预检"), 56)
        self.assertIn("(pid-proc.md#来源)", coverage)
        inputs = build.snapshot(self.root)
        outputs = build.expected_outputs(inputs, figures=build.figure_ids(self.root))
        outputs["docs/curriculum/README.md"] += b'\n[bad](pid-proc.md#nonexistent-heading)\n'
        with self.assertRaisesRegex(Invalid, "missing Markdown heading"):
            build.check_links(inputs, outputs)

    def test_bad_observation_and_output_conflict_are_read_only(self):
        path = self.root / "labs/linux/observations.json"
        value = json.loads(path.read_text())
        value[0]["date"] = "2020-99-01"
        path.write_bytes(encoded(value))
        with self.assertRaisesRegex(Invalid, r"observations.json\[0\].date"):
            build.build(self.root, labs_only=True)
        value[0]["date"] = "2020-01-01"
        value[0]["related"] = ["nonexistent-course"]
        path.write_bytes(encoded(value))
        with self.assertRaisesRegex(Invalid, "unknown course"):
            build.build(self.root, labs_only=True)
        value[0]["related"] = ["pid-proc"]
        path.write_bytes(encoded(value))
        (self.root / "web/data/observations.json").mkdir(parents=True)
        before = tree_state(self.root)
        with self.assertRaisesRegex(Invalid, "not a regular file"):
            build.build(self.root, labs_only=True)
        self.assertEqual(before, tree_state(self.root))


def reader_sections(body):
    """Read closed-details visibility, respecting Markdown fences and nesting."""
    depth, fence = 0, None
    visible, blocks = [], []
    block, language, block_depth = [], "", 0
    for line in body.splitlines():
        if fence:
            if line == fence:
                blocks.append((language, "\n".join(block), block_depth))
                fence = None
            else:
                block.append(line)
            continue
        match = re.fullmatch(r"(`{3,})(\w*)", line)
        if match:
            fence, language = match.groups()
            block, block_depth = [], depth
        elif line == "<details>":
            depth += 1
        elif line == "</details>":
            depth -= 1
            if depth < 0:
                raise AssertionError("unbalanced details")
        elif depth == 0 or line.startswith("<summary>"):
            visible.append(line)
    if depth or fence:
        raise AssertionError("unclosed details or fence")
    return "\n".join(visible), blocks


class ReaderProjectionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        inputs = build.snapshot(PROJECT)
        cls.incidents, earlier = build.catalog(inputs)
        cls.earlier = earlier
        outline, written = build.course(inputs, INCIDENTS, build.figure_ids(PROJECT))
        cls.lessons = build.readable_lessons(outline, written, earlier, cls.incidents)
        cls.observations = [
            item for group in build.REQUIRED_LABS
            for item in json.loads((PROJECT / "labs" / group / "observations.json").read_text())
        ]
        from build_render import curriculum
        cls.book = {path: data.decode() for path, data in curriculum(outline, cls.lessons, cls.incidents, cls.observations, "reader-test").items()}

    def test_five_incident_topologies_and_answers_are_closed(self):
        from build_render import cell, prose
        cases = [item for item in self.incidents if "topology" in item]
        self.assertEqual({item["id"] for item in cases}, {"policy-deny", "cri-timeout", "cni-fail", "dns-delay", "missing-rule"})
        for item in cases:
            with self.subTest(item=item["id"]):
                body = self.book[f"docs/curriculum/{item['id']}.md"]
                visible, blocks = reader_sections(body)
                self.assertLess(body.index(prose(item["symptom"])), body.index("## 自由取证"))
                self.assertIn(prose(item["impact"]), visible)
                self.assertNotIn("| 起点 | 终点 |", visible)
                self.assertNotIn(prose(item["debrief"]["cause"]), visible)
                for edge in item["topology"]["edges"]:
                    self.assertIn(cell(edge["label"]), body)
                for option in item["hypotheses"] + item["fixes"]:
                    self.assertNotIn(prose(option["reason"]), visible)
                for probe in item["probes"]:
                    self.assertTrue(any(value == probe["before"] and depth > 0 for _, value, depth in blocks))
                    self.assertTrue(any(value == probe["after"] and depth > 0 for _, value, depth in blocks))
                    self.assertTrue(any(value == probe["command"] and depth == 0 for _, value, depth in blocks))
                for option in item["fixes"]:
                    self.assertTrue(any(value == option["command"] and depth > 0 for _, value, depth in blocks))
                for source in item["source"]["links"]:
                    self.assertNotIn(f"[{prose(source['title'])}]", visible)

    def test_all_lesson_predictions_precede_closed_outputs(self):
        from build_render import prose
        self.assertEqual(sum(len(item["steps"]) for item in self.earlier.values()), 212)
        self.assertLessEqual(EARLIER_IDS, {item["id"] for item in self.lessons})
        for item in self.lessons:
            if "sections" in item:
                continue
            body = self.book[f"docs/curriculum/{item['id']}.md"]
            visible, blocks = reader_sections(body)
            for step in item["steps"]:
                with self.subTest(item=item["id"], step=step["title"]):
                    self.assertTrue(any(value == step["output"] and depth > 0 for _, value, depth in blocks))
                    self.assertIn(prose(step["explain"]), body)
                    self.assertNotIn(prose(step["explain"]), visible)
                    if "predict" in step:
                        self.assertLess(body.index(prose(step["predict"]["prompt"])), body.index(step["output"]))
                        self.assertNotIn(prose(step["predict"]["reason"]), visible)
            self.assertNotIn(prose(item["quiz"]["reason"]), visible)

    def test_article_answers_stay_closed(self):
        from build_render import inline_markdown
        articles = [item for item in self.lessons if "sections" in item]
        self.assertTrue(articles)
        for item in articles:
            body = self.book[f"docs/curriculum/{item['id']}.md"]
            visible, blocks = reader_sections(body)
            for q in [*item["predictions"], item["quiz"]]:
                self.assertIn(inline_markdown(q["prompt"]), visible)
                self.assertIn(inline_markdown(q["reason"]), body)
                self.assertNotIn(inline_markdown(q["reason"]), visible)
            for section in item["sections"]:
                for block in section["blocks"]:
                    if block["type"] == "code":
                        self.assertTrue(any(value == block["text"] and depth == 0 for _, value, depth in blocks))

    def test_all_measured_steps_preserve_whole_readings(self):
        self.assertEqual(len(self.observations), 15)
        self.assertEqual(sum(len(item["steps"]) for item in self.observations), 60)
        for item in self.observations:
            body = self.book[f"docs/curriculum/observation-{item['id']}.md"]
            _, blocks = reader_sections(body)
            for step in item["steps"]:
                self.assertTrue(any(value == step["output"] and depth > 0 for _, value, depth in blocks))
                self.assertTrue(any(value == step["command"] and depth == 0 for _, value, depth in blocks))

    def test_phase_commands_match_outputs_and_remain_after_debrief(self):
        from build_render import prose
        changed = set()
        for item in self.incidents:
            body = self.book[f"docs/curriculum/{item['id']}.md"]
            before, after = body.split("## 修复后验证", 1)
            self.assertIn("复盘：从影响追到原因", before)
            visible, _ = reader_sections(body)
            for probe in item["probes"]:
                section = after.split("### " + prose(probe["label"]) + "\n", 1)[1].split("\n### ", 1)[0]
                self.assertIn(probe.get("afterCommand", probe["command"]), section)
                self.assertIn(probe["after"], section)
                self.assertIn(prose(probe["interpret"]), section)
                if "afterCommand" in probe:
                    changed.add((item["id"], probe["id"]))
                    self.assertIn(probe["command"], section)
                    self.assertNotIn(probe["afterCommand"], before)
                    self.assertNotIn(probe["afterCommand"], visible)
            _, blocks = reader_sections(body)
            for probe in item["probes"]:
                self.assertTrue(any(value == probe.get("afterCommand", probe["command"]) and depth > 0 for _, value, depth in blocks))
        self.assertEqual(changed, {
            ("api-storm", "audit-ua"), ("cpu-latency", "gc"), ("pending-fit", "describe"),
            ("probe-loop", "describe"), ("probe-loop", "logs-prev"), ("oom-restart", "describe"),
            ("pull-fail", "events"), ("rollout-stuck", "newpod"), ("rollout-stuck", "logs"),
        })

    def test_current_logs_and_audit_sample_boundaries(self):
        cases = {item["id"]: item for item in self.incidents}
        logs = next(p for p in cases["probe-loop"]["probes"] if p["id"] == "logs-prev")
        self.assertIn("--previous", logs["command"])
        self.assertNotIn("--previous", logs["afterCommand"])
        self.assertIn("tail -6", logs["command"])
        self.assertIn("tail -6", logs["afterCommand"])
        for words in ("--previous", "上一次运行", "6 行"):
            self.assertIn(words, logs["interpret"])
        self.assertIn("Pod", cases["probe-loop"]["source"]["note"])
        self.assertIn("当前容器运行", cases["probe-loop"]["source"]["note"])
        self.assertIn("--type=strategic", cases["probe-loop"]["fixes"][2]["command"])
        audit = cases["api-storm"]
        for value in ("2026-12-15T07:24:00Z", "2026-12-15T07:41:00Z", "auditID", "集群范围", "样本假设", "命令本身只筛起点"):
            self.assertIn(value, audit["source"]["note"])
        self.assertIn("6,114 除以 300 秒", audit["debrief"]["mechanism"] + audit["debrief"].get("note", ""))

    def test_related_coverage_and_neighbor_links_use_current_titles(self):
        from build_render import prose, cell
        items = [*self.lessons, *self.incidents]
        titles = {item["id"]: item["title"] for item in items}
        for position, item in enumerate(items):
            body = self.book[f"docs/curriculum/{item['id']}.md"]
            for identifier in item["cases"] if "sections" in item else item["related"]:
                self.assertIn(f"[{prose(titles[identifier])}]({identifier}.md)", body)
                self.assertNotIn(f"[{identifier}]({identifier}.md)", body)
            if position:
                prior = items[position - 1]
                self.assertIn(f"上一篇：[{prose(prior['title'])}]({prior['id']}.md)", body)
            if position + 1 < len(items):
                following = items[position + 1]
                self.assertIn(f"下一篇：[{prose(following['title'])}]({following['id']}.md)", body)
            self.assertIn(f"[{cell(item['title'])}]({item['id']}.md)", self.book["docs/curriculum/coverage.md"])
        for observation in self.observations:
            body = self.book[f"docs/curriculum/observation-{observation['id']}.md"]
            for identifier in observation["related"]:
                self.assertIn(f"[{prose(titles[identifier])}]({identifier}.md)", body)

    def test_published_bookmarks_and_details_markdown(self):
        anchors = {
            "pid-proc": "已经是-pid-1ps-为什么还能看见别人",
            "service-selector": "两个副本都-running首页却连不上",
            "observation-linux-container-stack": "从-linux-机制组装一个可访问的-runc-容器",
        }
        for identifier, anchor in anchors.items():
            self.assertIn(f'<a id="{anchor}"></a>', self.book[f"docs/curriculum/{identifier}.md"])
        for body in self.book.values():
            reader_sections(body)
            self.assertNotIn("<!-- book-anchor:", body)
            self.assertNotRegex(body, r"</summary>\n[^\n]")
            self.assertNotRegex(body, r"[^\n]\n</details>")


if __name__ == "__main__":
    unittest.main()
