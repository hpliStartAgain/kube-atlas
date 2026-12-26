"""Course Markdown grammar: what parses, and that every typo is an error with its line.

Run: python3 -m unittest discover -s tests -p 'build*.py'
"""
import sys

sys.dont_write_bytecode = True

import copy
import json
from pathlib import Path
import re
import unittest

PROJECT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT / "scripts"))
sys.path.insert(0, str(PROJECT / "tests"))
import build_course as course
from build_render import encoded
from build_test import ARTICLE
from build_validate import EARLIER_IDS, INCIDENTS, Invalid

PATH = "content/course/pid-proc.md"
TEXT = ARTICLE.format(id="pid-proc")


def parse(text=TEXT, path=PATH, figures=("pid-proc",)):
    return course.parse(text.encode(), path, INCIDENTS, set(figures))


class Grammar(unittest.TestCase):
    def changed(self, old, new, message, count=1):
        self.assertIn(old, TEXT)
        with self.subTest(new=new), self.assertRaisesRegex(Invalid, message):
            parse(TEXT.replace(old, new, count))

    def test_blocks_and_inline(self):
        lesson = parse()
        self.assertEqual(lesson["revision"], 2)
        self.assertEqual([b["type"] for b in lesson["intro"]], ["text", "figure"])
        first, last = lesson["sections"]
        self.assertEqual([b["type"] for b in first["blocks"]], ["text", "code", "predict"])
        self.assertEqual(first["blocks"][0]["text"], ["先看 ", {"code": "ps"}, " 的输出，", {"strong": ["结论是编号变了"]}, "。"])
        self.assertEqual(first["blocks"][1], {"type": "code", "language": "console", "text": "$ printf article\narticle output"})
        self.assertEqual(lesson["predictions"][0]["answer"], 1)
        self.assertEqual(last["blocks"][0]["rows"], [[[{"code": "a"}], ["甲"]]])
        self.assertEqual(lesson["sources"], [{"title": "官方文档", "url": "https://kubernetes.io/docs/", "note": "核对定义"}])
        self.assertIn("article output", course.search_text(lesson))
        self.assertEqual(parse(TEXT.replace("id: pid-proc", "id: syscall"), "content/course/syscall.md")["revision"], 1)

    def test_code_keeps_markup_and_blank_lines(self):
        body = "<b> ** ` ::predict\n\n## x"
        lesson = parse(TEXT.replace("article output", body))
        self.assertEqual(lesson["sections"][0]["blocks"][1]["text"], "$ printf article\n" + body)

    def test_notes_and_lists(self):
        lesson = parse(TEXT.replace("开场一段。", "开场一段：\n\n- 甲\n- `乙`\n\n::> 第一段\n::>\n::> 第二段"))
        self.assertEqual(lesson["intro"][1]["items"], [["甲"], [{"code": "乙"}]])
        self.assertEqual(lesson["intro"][2], {"type": "note", "items": [["第一段"], ["第二段"]]})

    def test_front_matter_errors(self):
        self.changed("tags: 进程, 编号, 示例, 测试\n", "", "missing front matter: tags")
        self.changed("terms: 进程", "term: 进程", r"pid-proc.md:6: unknown field term")
        self.changed("id: pid-proc", "id: signals", "ID does not match filename")
        self.changed("tags: 进程, 编号, 示例, 测试", "tags: 进程", "expected 4 to 8 entries")
        self.changed("tags: 进程, 编号, 示例, 测试", "tags: 进程, 编号, 进程, 测试", "duplicate entries")
        self.changed("cases: service-selector", "cases: servce-selector", "unknown case ID servce-selector")
        self.changed("cases: service-selector", "cases:", "expected 'field: value'")
        self.assertEqual(parse(TEXT.replace("cases: service-selector", "cases: none"))["cases"], [])

    def test_directive_errors_name_the_line(self):
        self.changed("::figure pid-proc", "::figre pid-proc", r"pid-proc.md:12: unknown directive")
        self.changed("::figure pid-proc", "::figure pid-pro", r"missing figure web/figures/pid-pro.js")
        self.changed("::figure pid-proc", "一段话。", "at least one ::figure")
        self.changed("R: 预测的理由\n::", "R: 预测的理由", r"::predict is not closed")
        self.changed("A: 1", "A: 2", "outside the 2 choices")
        self.changed("A: 1", "A: 乙", "counted from 0")
        self.changed("- 甲\n- 乙", "- 甲\n- 甲", "distinct choices")
        self.changed("R: 预测的理由\n", "", "needs Q:, A: and R:")
        self.changed("`a` | 甲", "`a` | 甲 | 乙", "same number of cells")
        self.changed("```console", "```", "name the code language")
        self.changed("article output\n```", "article output", "not closed")

    def test_structure_errors(self):
        predict = TEXT[TEXT.index("::predict"):TEXT.index("## 总结")]
        self.changed(predict, "", "at least one ::predict")
        self.changed("::quiz", "::predict", "::quiz comes before ::sources")
        self.changed("- 官方文档 | https://kubernetes.io/docs/ | 核对定义\n", "", "at least one source")
        self.changed("https://kubernetes.io/docs/", "http://kubernetes.io/docs/", "HTTPS")
        self.changed("## 第一次尝试\n\n", "", "at least two ## sections")
        self.changed("开场一段。\n\n::figure pid-proc\n\n", "", "open with a paragraph")
        with self.assertRaisesRegex(Invalid, "nothing may follow"):
            parse(TEXT + "\n还有一段。\n")

    def test_unsupported_markdown_never_leaks_into_text(self):
        for bad, message in (
            ("### 三级标题", "unsupported Markdown"), ("1. 编号", "unsupported Markdown"), ("> 引用", "unsupported Markdown"),
            ("| a | b |", "unsupported Markdown"), ("半个 ` 代码", "unpaired `"), ("半个 ** 加粗", r"unpaired \*\*"),
            ("一段 <b>HTML</b>", "HTML"), ("[链接](https://example.com)", "links belong in ::sources"), ("第一行\n第二行", "one line"),
        ):
            self.changed("开场一段。", bad, message)

    def test_public_content_rules(self):
        for bad, message in (("文件在 /Users/someone/a", "private path"), ("地址 10.20.30.40", "IPv4"), ("<script>x</script>", "HTML")):
            self.changed("开场一段。", bad, message)
            self.changed("article output", bad, message)

    def test_replay_view_keeps_scene_and_choices_only(self):
        item = json.loads((PROJECT / "content/revision-1/veth-pair.json").read_text())
        view = course.replay_view(item)
        self.assertEqual(view["topology"], item["topology"])
        self.assertEqual([s["output"] for s in view["steps"]], [s["output"] for s in item["steps"]])
        self.assertEqual(set(view), {"id", "revision", "nodes", "scene", "steps", "quiz", "topology"} | ({"contrast"} if "contrast" in item else set()))


class Outline(unittest.TestCase):
    def setUp(self):
        self.data = json.loads((PROJECT / course.SYLLABUS_PATH).read_text())

    def rejected(self, message, mutate):
        data = copy.deepcopy(self.data)
        mutate(data["parts"])
        with self.subTest(message=message), self.assertRaisesRegex(Invalid, message):
            course.syllabus(encoded(data), INCIDENTS)

    def test_published_outline(self):
        parts = course.syllabus(encoded(self.data), INCIDENTS)["parts"]
        self.assertEqual(len(parts), 10)
        ids = [x["id"] for p in parts for x in p["lessons"]]
        self.assertLessEqual(EARLIER_IDS, set(ids))
        self.assertEqual(sorted(c for p in parts for c in p["cases"]), sorted(INCIDENTS))

    def test_rejections(self):
        self.rejected("duplicate ID", lambda p: p[1]["lessons"].append(p[0]["lessons"][0]))
        self.rejected("must stay in the outline: pid-proc", lambda p: p[1].update(lessons=[x for x in p[1]["lessons"] if x["id"] != "pid-proc"]))
        self.rejected("unknown case ID", lambda p: p[0]["cases"].append("nope"))
        self.rejected("already belongs to part", lambda p: p[0]["cases"].append(p[1]["cases"][0]))
        self.rejected("every case needs a part", lambda p: p[1].update(cases=[]))

    def test_stray_files_are_errors(self):
        inputs = {course.SYLLABUS_PATH: encoded(self.data)}
        for name, message in (("unknown-lesson.md", "not in syllabus"), ("notes.txt", "expected content/course")):
            with self.assertRaisesRegex(Invalid, message):
                course.course({**inputs, course.COURSE + name: TEXT.encode()}, INCIDENTS, {"pid-proc"})


if __name__ == "__main__":
    unittest.main()
