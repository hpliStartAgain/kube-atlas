"""Parse and validate the course: content/course/syllabus.json and one Markdown file per lesson.

Standard library only. The grammar is deliberately small; anything outside it is an
error with a line number, so a typo never reaches readers as literal text.
"""
import re

from build_validate import (
    EARLIER_IDS, Invalid, array, fail, identifier, load_json, obj, public_text, public_url, text,
)

COURSE = "content/course/"
SYLLABUS_PATH = COURSE + "syllabus.json"
EARLIER = "content/revision-1/"
FIELDS = ("id", "title", "lead", "tags", "terms", "cases", "evidence")
LANGUAGE = re.compile(r"[a-z][a-z0-9+-]*\Z")
INLINE_HTML = re.compile(r"</?(?:a|b|br|code|details|div|em|i|p|span|strong|sub|summary|sup|table|td|tr|u)\b[^>]*>", re.I)
MARKDOWN_LINK = re.compile(r"!?\[[^\]\n]+\]\([^)\n]+\)")


def syllabus(data, incidents):
    """Return the ten-part outline; its order is the reading order."""
    where = SYLLABUS_PATH
    outline = obj(load_json(data, where), where, ("parts",))
    lessons, assigned = {}, {}
    for p, part in enumerate(array(outline["parts"], where + ".parts", 1, 10)):
        w = f"{where}.parts[{p}]"
        obj(part, w, ("title", "question", "lessons", "cases"))
        text(part["title"], w + ".title", 40)
        text(part["question"], w + ".question", 120)
        for n, lesson in enumerate(array(part["lessons"], w + ".lessons", 1, 64)):
            at = f"{w}.lessons[{n}]"
            obj(lesson, at, ("id", "title"))
            identifier(lesson["id"], at + ".id")
            text(lesson["title"], at + ".title", 60)
            if lesson["id"] in lessons or lesson["id"] in incidents:
                fail(at + ".id", "duplicate ID " + lesson["id"])
            lessons[lesson["id"]] = p + 1
        for n, case in enumerate(array(part["cases"], w + ".cases", 0, 64)):
            at = f"{w}.cases[{n}]"
            if case not in incidents:
                fail(at, f"unknown case ID {case}")
            if case in assigned:
                fail(at, f"case {case} already belongs to part {assigned[case]}")
            assigned[case] = p + 1
    lost = sorted(EARLIER_IDS - lessons.keys())
    if lost:
        fail(where, "published lesson IDs must stay in the outline: " + ", ".join(lost))
    unplaced = sorted(set(incidents) - assigned.keys())
    if unplaced:
        fail(where, "every case needs a part: " + ", ".join(unplaced))
    return outline


def inline(value, where):
    """Split a line into plain strings, {"code": text} and {"strong": [...]}."""
    parts = value.split("`")
    if len(parts) % 2 == 0:
        fail(where, "unpaired ` in text")
    result, strong = [], None
    for n, part in enumerate(parts):
        target = result if strong is None else strong
        if n % 2:
            if not part.strip():
                fail(where, "empty inline code")
            target.append({"code": part})
            continue
        if INLINE_HTML.search(part):
            fail(where, "HTML tags are shown as text; use the supported Markdown instead")
        if MARKDOWN_LINK.search(part):
            fail(where, "links belong in ::sources")
        for k, piece in enumerate(part.split("**")):
            if k:
                if strong is None:
                    strong = []
                else:
                    if not strong:
                        fail(where, "empty ** emphasis")
                    result.append({"strong": strong})
                    strong = None
            if piece:
                (result if strong is None else strong).append(piece)
    if strong is not None:
        fail(where, "unpaired ** in text")
    return result


def plain(nodes):
    return "".join(n if isinstance(n, str) else n["code"] if "code" in n else plain(n["strong"]) for n in nodes)


def comma_list(value, where, minimum, maximum):
    entries = [x.strip() for x in re.split(r"[,，]", value)]
    if not all(entries):
        fail(where, "empty entry in comma separated list")
    if len(entries) != len(set(entries)):
        fail(where, "duplicate entries")
    if not minimum <= len(entries) <= maximum:
        fail(where, f"expected {minimum} to {maximum} entries")
    return entries


def front_matter(lines, path):
    if lines[0] != "---" or "---" not in lines[1:]:
        fail(path + ":1", "file must start with front matter between --- lines")
    end = lines.index("---", 1)
    meta = {}
    for n, line in enumerate(lines[1:end], 2):
        match = re.match(r"([a-z]+): +(\S.*)\Z", line)
        if not match:
            fail(f"{path}:{n}", "expected 'field: value' on one line")
        key, value = match.groups()
        if key not in FIELDS:
            fail(f"{path}:{n}", f"unknown field {key}; expected " + ", ".join(FIELDS))
        if key in meta:
            fail(f"{path}:{n}", "duplicate field " + key)
        meta[key] = value.strip()
    missing = [k for k in FIELDS if k not in meta]
    if missing:
        fail(path, "missing front matter: " + ", ".join(missing))
    return meta, end + 1


def question(rows, where):
    prompt = answer = reason = None
    choices = []
    for n, line in rows:
        at = f"{where}:{n}"
        if not line.strip():
            continue
        if line.startswith("Q: ") and prompt is None and not choices:
            prompt = inline(line[3:].strip(), at)
        elif line.startswith("- ") and prompt is not None and answer is None:
            choices.append(inline(line[2:].strip(), at))
        elif line.startswith("A: ") and answer is None:
            if not re.match(r"\d+\Z", line[3:].strip()):
                fail(at, "A must be the choice number counted from 0")
            answer = int(line[3:])
        elif line.startswith("R: ") and reason is None:
            reason = inline(line[3:].strip(), at)
        else:
            fail(at, "expected Q:, then '- ' choices, then A: and R:, each on one line")
    at = f"{where}:{rows[0][0] - 1}" if rows else where
    if not prompt or answer is None or not reason:
        fail(at, "question needs Q:, A: and R:")
    if not 2 <= len(choices) <= 8 or len({plain(c) for c in choices}) != len(choices):
        fail(at, "expected 2 to 8 distinct choices")
    if answer >= len(choices):
        fail(at, f"A: {answer} is outside the {len(choices)} choices (count from 0)")
    return {"prompt": prompt, "choices": choices, "answer": answer, "reason": reason}


def table(rows, where):
    cells = []
    for n, line in rows:
        if line.strip():
            cells.append([inline(c.strip(), f"{where}:{n}") for c in line.strip().strip("|").split("|")])
    at = f"{where}:{rows[0][0] - 1}" if rows else where
    if len(cells) < 2:
        fail(at, "table needs a header and at least one row")
    if len(cells[0]) < 2 or any(len(r) != len(cells[0]) for r in cells):
        fail(at, "every table row needs the same number of cells (two or more)")
    return {"type": "table", "head": cells[0], "rows": cells[1:]}


def sources(rows, where):
    result = []
    for n, line in rows:
        at = f"{where}:{n}"
        if not line.strip():
            continue
        parts = [x.strip() for x in line[2:].split(" | ")]
        if not line.startswith("- ") or len(parts) != 3 or not all(parts):
            fail(at, "expected '- title | https URL | what it supports'")
        result.append({"title": text(parts[0], at, 300), "url": public_url(parts[1], at), "note": text(parts[2], at, 1000)})
    if not result:
        fail(where, "::sources needs at least one source")
    if len({x["url"] for x in result}) != len(result):
        fail(where, "duplicate source URL")
    return result


def reading_minutes(blocks):
    """Prose at 400 characters a minute, code at 15 lines a minute."""
    prose = code = 0
    for block in blocks:
        if block["type"] == "code":
            code += block["text"].count("\n") + 1
        else:
            prose += len(searchable(block))
    return max(5, round(prose / 400 + code / 15))


def searchable(block):
    kind = block["type"]
    if kind == "code":
        return block["text"]
    if kind == "text":
        return plain(block["text"])
    if kind in ("note", "list"):
        return "\n".join(plain(x) for x in block["items"])
    if kind == "table":
        return "\n".join(" ".join(plain(c) for c in row) for row in [block["head"], *block["rows"]])
    return ""


def question_text(q):
    return "\n".join(plain(x) for x in [q["prompt"], *q["choices"], q["reason"]])


def blocks_of(lesson):
    return [*lesson["intro"], *(b for s in lesson["sections"] for b in s["blocks"])]


def search_text(lesson):
    parts = [lesson["title"], lesson["summary"], *lesson["tags"], *lesson["terms"]]
    parts += [searchable(b) for b in lesson["intro"]]
    for section in lesson["sections"]:
        parts += [plain(section["title"]), *(searchable(b) for b in section["blocks"])]
    parts += [question_text(q) for q in [*lesson["predictions"], lesson["quiz"]]]
    parts += [x["title"] for x in lesson["sources"]]
    return "\n".join(x for x in parts if x)


def parse(data, path, incidents, figures):
    try:
        body = data.decode("utf-8")
    except UnicodeError:
        fail(path, "lesson must be UTF-8")
    lines = body.replace("\r\n", "\n").split("\n")
    for n, line in enumerate(lines, 1):
        public_text(line, f"{path}:{n}")
    meta, start = front_matter(lines, path)
    expected = path[len(COURSE):-len(".md")]
    if meta["id"] != expected:
        fail(path + ".id", "ID does not match filename")
    if len(meta["title"]) > 60:
        fail(path + ".title", "title exceeds 60 characters")
    if len(meta["lead"]) > 400:
        fail(path + ".lead", "lead exceeds 400 characters")
    cases = [] if meta["cases"] == "none" else comma_list(meta["cases"], path + ".cases", 1, 17)
    for case in cases:
        if case not in incidents:
            fail(path + ".cases", f"unknown case ID {case}")
    lesson = {
        "id": meta["id"], "group": "course", "revision": 2 if meta["id"] in EARLIER_IDS else 1,
        "title": plain(inline(meta["title"], path + ".title")), "lead": inline(meta["lead"], path + ".lead"),
        "summary": plain(inline(meta["lead"], path + ".lead")), "evidence": meta["evidence"],
        "tags": comma_list(meta["tags"], path + ".tags", 4, 8),
        "terms": comma_list(meta["terms"], path + ".terms", 1, 40),
        "cases": cases, "intro": [], "sections": [], "predictions": [], "quiz": None, "sources": None,
    }
    target = lesson["intro"]
    drawn = set()

    def block_rows(i):
        """Rows of a :: block, up to its closing line."""
        rows, j = [], i + 1
        while j < len(lines) and lines[j].strip() != "::":
            if lines[j].startswith("::"):
                fail(f"{path}:{i + 1}", f"{lines[i]} is not closed before {lines[j]}")
            rows.append((j + 1, lines[j]))
            j += 1
        if j == len(lines):
            fail(f"{path}:{i + 1}", f"{lines[i]} is not closed with ::")
        return rows, j + 1

    i = start
    while i < len(lines):
        line, at = lines[i], f"{path}:{i + 1}"
        if not line.strip():
            i += 1
            continue
        if lesson["sources"] is not None or lesson["quiz"] is not None and line != "::sources":
            fail(at, "nothing may follow the closing ::quiz and ::sources blocks")
        if line.startswith("```"):
            language = line[3:].strip()
            if not LANGUAGE.match(language):
                fail(at, "name the code language, for example ```console")
            j = i + 1
            while j < len(lines) and lines[j] != "```":
                j += 1
            if j == len(lines):
                fail(at, "code block is not closed")
            code = "\n".join(lines[i + 1:j])
            if not code.strip():
                fail(at, "empty code block")
            target.append({"type": "code", "language": language, "text": code})
            i = j + 1
        elif line.startswith("## "):
            title = inline(line[3:].strip(), at)
            if len(plain(title)) > 60:
                fail(at, "heading exceeds 60 characters")
            target = []
            lesson["sections"].append({"title": title, "blocks": target})
            i += 1
        elif line.startswith("::>"):
            items = []
            while i < len(lines) and lines[i].startswith("::>"):
                if lines[i][3:].strip():
                    items.append(inline(lines[i][3:].strip(), f"{path}:{i + 1}"))
                i += 1
            if not items:
                fail(at, "empty note")
            target.append({"type": "note", "items": items})
        elif line.startswith("::figure"):
            match = re.match(r"::figure ([a-z][a-z0-9]*(?:-[a-z0-9]+)*)\s*\Z", line)
            if not match:
                fail(at, "expected '::figure <id>'")
            if match[1] not in figures:
                fail(at, f"missing figure web/figures/{match[1]}.js")
            if match[1] in drawn:
                fail(at, f"figure {match[1]} appears twice")
            drawn.add(match[1])
            target.append({"type": "figure", "id": match[1]})
            i += 1
        elif line in ("::predict", "::table", "::quiz", "::sources"):
            rows, i = block_rows(i)
            if line == "::predict":
                target.append({"type": "predict", "index": len(lesson["predictions"])})
                lesson["predictions"].append(question(rows, path))
            elif line == "::table":
                target.append(table(rows, path))
            elif line == "::quiz":
                lesson["quiz"] = question(rows, path)
            else:
                if lesson["quiz"] is None:
                    fail(at, "::quiz comes before ::sources")
                lesson["sources"] = sources(rows, path)
        elif line.startswith("::"):
            fail(at, "unknown directive; use ::figure, ::predict, ::table, ::>, ::quiz or ::sources")
        elif line.startswith("- "):
            items = []
            while i < len(lines) and lines[i].startswith("- "):
                items.append(inline(lines[i][2:].strip(), f"{path}:{i + 1}"))
                i += 1
            target.append({"type": "list", "items": items})
        elif re.match(r"#|>|\||\*\s|\d+\.\s|---|\s", line):
            fail(at, "unsupported Markdown; use ##, '- ' lists, ::table, ::> or a plain paragraph")
        else:
            if i + 1 < len(lines) and lines[i + 1].strip() and not re.match(r"```|::|## |- ", lines[i + 1]):
                fail(f"{path}:{i + 2}", "keep a paragraph on one line and leave a blank line before the next")
            target.append({"type": "text", "text": inline(line.strip(), at)})
            i += 1
    if not lesson["intro"]:
        fail(path, "open with a paragraph before the first heading")
    if len(lesson["sections"]) < 2:
        fail(path, "expected at least two ## sections")
    for section in lesson["sections"]:
        if not section["blocks"]:
            fail(path, f"empty section: {plain(section['title'])}")
    if not lesson["predictions"]:
        fail(path, "at least one ::predict required")
    if not drawn:
        fail(path, "at least one ::figure required")
    if lesson["quiz"] is None:
        fail(path, "::quiz required")
    if lesson["sources"] is None:
        fail(path, "::sources required")
    lesson["minutes"] = reading_minutes(blocks_of(lesson))
    return lesson


def replay_view(item):
    """The part of a revision 1 lesson that saved attempts are checked and shown against."""
    view = {
        "id": item["id"], "revision": 1, "nodes": item["nodes"], "scene": item["scene"],
        "steps": [], "quiz": {k: item["quiz"][k] for k in ("choices", "answer")},
    }
    for step in item["steps"]:
        kept = {k: step[k] for k in ("title", "command", "output", "focus")}
        if "predict" in step:
            kept["predict"] = {k: step["predict"][k] for k in ("choices", "answer")}
        view["steps"].append(kept)
    if "topology" in item:
        view["topology"] = item["topology"]
    if "contrast" in item:
        view["contrast"] = True  # Its presence decides which saved events are legal.
    return view


def course(inputs, incidents, figures):
    """Outline plus every readable lesson, in reading order."""
    if SYLLABUS_PATH not in inputs:
        fail(SYLLABUS_PATH, "missing course outline")
    outline = syllabus(inputs[SYLLABUS_PATH], incidents)
    planned = [x["id"] for part in outline["parts"] for x in part["lessons"]]
    written, errors = {}, []
    for path in sorted(inputs):
        if not path.startswith(COURSE) or path == SYLLABUS_PATH:
            continue
        name = path[len(COURSE):]
        try:
            if not re.match(r"[a-z0-9-]+\.md\Z", name):
                fail(path, "expected content/course/<id>.md")
            if name[:-3] not in planned:
                fail(path, "lesson is not in syllabus.json")
            written[name[:-3]] = parse(inputs[path], path, incidents, figures)
        except Invalid as exc:
            errors.append(str(exc))
    if errors:
        raise Invalid("\n".join(errors))
    return outline, written
