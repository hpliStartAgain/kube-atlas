"""Render the course book and downloadable source packages."""
import hashlib
import html
import io
import json
import re
import stat
import zipfile

from build_validate import GROUPS

SITE = "https://hplistartagain.github.io/kube-atlas/"
LABELS = {"kernel": "从进程到文件系统", "runtime": "从手工容器到容器网络", "cluster": "从 API 对象到请求成功", "incidents": "值班演练"}


def encoded(value):
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, indent=2, allow_nan=False) + "\n").encode("utf-8")


def digest(inputs):
    h = hashlib.blake2b(digest_size=32)
    for path, data in sorted(inputs.items()):
        name = path.encode("utf-8")
        h.update(len(name).to_bytes(8, "big"))
        h.update(name)
        h.update(len(data).to_bytes(8, "big"))
        h.update(data)
    return h.hexdigest()


def prose(value):
    value = html.escape(value, quote=False)
    return re.sub(r"([\\`*_\[\]])", r"\\\1", value)


def cell(value):
    return prose(value).replace("|", "&#124;").replace("\n", "<br>")


def code(value, language="text"):
    longest = max([len(x) for x in re.findall(r"`+", value)] or [0])
    fence = "`" * max(3, longest + 1)
    return f"{fence}{language}\n{value}\n{fence}\n"


def details(title, body):
    return f"<details>\n<summary>{html.escape(title)}</summary>\n\n{body.strip()}\n\n</details>\n"


def question_prompt(q):
    return prose(q["prompt"]) + "\n\n" + "\n".join(f"{i + 1}. {prose(x)}" for i, x in enumerate(q["choices"])) + "\n"


def question_answer(q):
    return f"答案：第 {q['answer'] + 1} 项。\n\n{prose(q['reason'])}\n"


def license_footer():
    return "---\n\n原创课文与观察叙述：hpliStartAgain and contributors，[CC BY 4.0](../../LICENSE-CONTENT)。代码示例：[MIT](../../LICENSE)。外部参考资料归原作者，保留各自许可。\n"


def observation_markdown(item):
    out = f"# {prose(item['title'])}\n\n{prose(item['question'])}\n\n"
    out += f"实测日期：{item['date']}。环境：{prose(item['environment'])}\n\n"
    for n, step in enumerate(item["steps"], 1):
        out += f"## 观察 {n}\n\n" + code(step["command"], "bash") + "\n"
        out += details("展开实测输出与解释", code(step["output"]) + "\n" + prose(step["explain"])) + "\n"
    out += "## 适用边界\n\n" + prose(item["boundary"]) + "\n\n"
    out += "## 清理回读\n\n" + prose(item["cleanup"]) + "\n\n"
    out += f"[复现包的前提、预检、执行与清理](../../labs/{item['group']}/README.md)\n\n"
    out += "## 关联阅读\n\n" + "\n".join(f"- [{x}]({x}.md)" for x in item["related"]) + "\n\n"
    return out + license_footer()


def comparison_markdown(contrast):
    row, col = contrast["axes"]
    body = prose(contrast["question"]) + "\n\n" + prose(contrast["fixed"]) + "\n\n"
    body += f"| 组别 | {cell(row['label'])} | {cell(col['label'])} | 预期现象 | 为什么 | 怎样核对 |\n"
    body += "| --- | --- | --- | --- | --- | --- |\n"
    for n, result in enumerate(contrast["cells"]):
        values = ["ABCD"[n], row["choices"][n // 2], col["choices"][n % 2],
                  result["signal"], result["why"], result["check"]]
        body += "| " + " | ".join(cell(v) for v in values) + " |\n"
    if "plot" in contrast:
        chart = contrast["plot"]
        body += "\n| 数值对照 | A | B | C | D |\n| --- | --- | --- | --- | --- |\n"
        for series in chart["series"]:
            body += "| " + cell(series["label"]) + "（" + cell(chart["unit"]) + "） | "
            body += " | ".join(str(x) for x in series["values"]) + " |\n"
    return "## 改变一个条件\n\n" + details("展开四种组合与验证方法（教学推演）", body) + "\n"


def item_markdown(item, related_observations):
    incident = item["group"] == "incidents"
    route = "case" if incident else "learn"
    out = f"# {prose(item['title'])}\n\n{prose(item['summary'])}\n\n"
    out += f"{LABELS[item['group']]} · 第 {item['order']} 项 · 预计 {item['minutes']} 分钟 · 内容修订 {item['revision']}\n\n"
    out += f"[在线练习]({SITE}#/{route}/{item['id']}) · [课程目录](README.md) · [覆盖与实测](coverage.md)\n\n"
    out += "## 系统对象与关系\n\n"
    if "contrast" in item:
        out += "| 对象 | 观察线索 |\n| --- | --- |\n"
        for label, cue in zip(item["nodes"], item["contrast"]["cues"]):
            out += f"| {cell(label)} | {cell(cue)} |\n"
        out += "\n"
    else:
        out += "\n".join(f"- {n}：{prose(label)}" for n, label in enumerate(item["nodes"])) + "\n\n"
    if "topology" in item:
        out += "| 区域 | 对象 |\n| --- | --- |\n"
        for zone in item["topology"]["zones"]:
            out += f"| {cell(zone['label'])} | {'、'.join(cell(item['nodes'][n]) for n in zone['nodes'])} |\n"
        out += "\n| 起点 | 终点 | 关系 | 说明 |\n| --- | --- | --- | --- |\n"
        labels = {"control": "控制信息", "forward": "请求转发", "return": "返回"}
        for edge in item["topology"]["edges"]:
            out += f"| {cell(item['nodes'][edge['from']])} | {cell(item['nodes'][edge['to']])} | {labels[edge['kind']]} | {cell(edge['label'])} |\n"
        out += "\n"
    if incident:
        out += "## 现场问题\n\n" + prose(item["symptom"]) + "\n\n影响：" + prose(item["impact"]) + "\n\n"
        out += "## 自由取证\n\n在网页工作台选择或输入以下命令，回放本案预设证据；先判断，再按需要展开解释。\n\n"
        for p in item["probes"]:
            out += f"### {prose(p['label'])}\n\n" + code(p["command"], "bash") + "\n"
            out += details("展开故障时观察", code(p["before"])) + "\n"
        out += "## 提出判断与处置\n\n### 判断候选\n\n"
        out += "\n".join(f"{n}. {prose(x['label'])}" for n, x in enumerate(item["hypotheses"], 1)) + "\n\n### 处置候选\n\n以下命令是网页模拟选项，包含无效处置；独立实验见[复现与预检](#独立复现与预检)。\n\n"
        for n, x in enumerate(item["fixes"], 1):
            out += f"{n}. {prose(x['label'])}\n\n" + code(x["command"], "bash") + "\n"
        answer = "### 判断说明\n\n"
        for x in item["hypotheses"]:
            answer += f"- {prose(x['label'])}（{'成立' if x['correct'] else '不成立'}）：{prose(x['reason'])}\n"
        answer += "\n### 处置说明\n\n"
        for x in item["fixes"]:
            answer += f"- {prose(x['label'])}（{'有效' if x['correct'] else '不采用'}）：{prose(x['reason'])}\n"
        answer += "\n### 证据解释\n\n" + "\n\n".join(f"**{prose(p['label'])}**：{prose(p['interpret'])}" for p in item["probes"])
        out += details("展开判断、处置与证据解释", answer) + "\n"
        out += "## 修复后验证\n\n以下为案例回放的复验命令。关键证据：" + "、".join(item["required"]) + "。处置生效后重新检查：" + "、".join(item["verify"]) + "。\n\n"
        for pid in item["verify"]:
            p = next(x for x in item["probes"] if x["id"] == pid)
            out += f"### {prose(p['label'])}\n\n" + code(p["command"], "bash") + "\n"
            out += details("展开修复后观察", code(p["after"])) + "\n"
        other = ""
        for p in item["probes"]:
            if p["id"] not in item["verify"]:
                other += "### " + prose(p["label"]) + "\n\n" + code(p["after"]) + "\n"
        if other:
            out += details("查看其他检查的修复后观察", other) + "\n"
        sections = (("cause", "原因"), ("mechanism", "机制"), ("prevention", "预防"), ("boundary", "边界与反例"))
        out += details("展开复盘", "\n\n".join(f"**{label}**：{prose(item['debrief'][key])}" for key, label in sections)) + "\n"
    else:
        out += "## 本课问题\n\n" + prose(item["question"]) + "\n\n"
        for n, step in enumerate(item["steps"], 1):
            out += f"## 步骤 {n}：{prose(step['title'])}\n\n" + prose(step["why"]) + "\n\n"
            if "predict" in step:
                out += "### 先预测\n\n" + question_prompt(step["predict"]) + "\n"
            out += "### 操作\n\n" + code(step["command"], "bash") + "\n"
            answer = code(step["output"]) + "\n" + prose(step["explain"]) + "\n"
            if "predict" in step:
                answer += "\n" + question_answer(step["predict"])
            if "evidence" in step:
                answer += "\n证据说明：" + prose(step["evidence"]) + "\n"
            out += details("展开观察、解释与预测答案", answer) + "\n"
        out += "## 原理深读\n\n"
        for deep in item["deep"]:
            out += f"### {prose(deep['title'])}\n\n{prose(deep['body'])}\n\n"
        out += "## 迁移练习\n\n" + question_prompt(item["quiz"]) + "\n" + details("展开迁移题答案", question_answer(item["quiz"])) + "\n"
    if "contrast" in item:
        out += comparison_markdown(item["contrast"])
    out += "## 独立复现与预检\n\n" + prose(item["lab"]["requires"]) + "\n\n"
    out += ("以下命令用于自有隔离环境中的独立复现。" if incident else "") + "先确认环境、权限与停止条件，再执行本课命令；对应完整实验包另有确认与资源检查。\n\n"
    out += code("\n".join(item["lab"]["commands"]), "bash") + "\n"
    out += "预期与验证：" + prose(item["lab"]["expect"]) + "\n\n"
    out += "## 清理\n\n" + prose(item["lab"]["cleanup"]) + "\n\n"
    out += "## 关联实测\n\n"
    if related_observations:
        for observation in related_observations:
            out += f"- [{prose(observation['title'])}](observation-{observation['id']}.md)：{prose(observation['boundary'])}\n"
    else:
        out += "本条采用阅读与自行验证，复现条件见上文。\n"
    out += "\n## 来源\n\n" + prose(item["source"]["kind"]) + "：" + prose(item["source"]["note"]) + "\n\n"
    if "evidence" in item:
        out += "证据说明：" + prose(item["evidence"]) + "\n\n"
    for k, label in (("factDate", "事实日期"), ("testedEnvironment", "适用环境")):
        if k in item["source"]:
            out += label + "：" + prose(item["source"][k]) + "\n\n"
    for link in item["source"]["links"]:
        out += f"- [{prose(link['title'])}](<{link['url']}>)\n"
    out += "\n## 关联课程与演练\n\n" + "\n".join(f"- [{x}]({x}.md)" for x in item["related"]) + "\n\n"
    return out + license_footer()


def curriculum(groups, observations, version):
    result = {}
    index = f"# Kube Atlas 课程书\n\n从 Linux 容器到 Kubernetes 排障的中文实验课程。先预测、操作和观察，再展开解答。\n\n内容版本：`{version}`。\n\n"
    index += "[从 PID 视角开始](pid-proc.md) · [调查 Service 故障](service-selector.md) · [覆盖与实测](coverage.md)\n\n"
    index += "完整脚本包：[Linux](../../labs/linux/README.md)、[Kubernetes](../../labs/kubernetes/README.md)。课文预检、执行与清理按各课说明。\n\n"
    coverage = "# 课程与实测覆盖\n\n各项实测的适用范围见记录自身的日期、版本与边界。\n\n"
    coverage += "| 条目 | 类型与来源 | 可回放记录 | 预检、操作、清理与限制 |\n| --- | --- | --- | --- |\n"
    for group in GROUPS:
        index += "## " + LABELS[group] + "\n\n"
        for item in groups[group]:
            related = [x for x in observations if item["id"] in x["related"]]
            result[f"docs/curriculum/{item['id']}.md"] = item_markdown(item, related).encode()
            index += f"{item['order']}. [{prose(item['title'])}]({item['id']}.md) · {item['minutes']} 分钟 · {item['source']['kind']}\n"
            links = "、".join(f"[{cell(x['title'])}](observation-{x['id']}.md)" for x in related) or "阅读与自行验证"
            scope = {
                "现场实测": "关联限于记录内步骤，其他分支按课文另验",
                "笔记实测": "历史观察，先核对版本与本课改编范围",
                "公开复盘": "原文事实与演练分支分别说明",
                "教学推演": "模型与样例，手动复现须核对环境",
            }[item["source"]["kind"]]
            coverage += f"| [{cell(item['title'])}]({item['id']}.md) | {'演练' if group == 'incidents' else '课程'} · {item['source']['kind']} | {links} | {scope}；[预检与操作]({item['id']}.md#独立复现与预检)、[清理]({item['id']}.md#清理)、[来源与边界]({item['id']}.md#来源) |\n"
        index += "\n"
    index += "## 实测回放\n\n"
    for observation in observations:
        name = f"observation-{observation['id']}.md"
        result["docs/curriculum/" + name] = observation_markdown(observation).encode()
        index += f"- [{prose(observation['title'])}]({name}) · {observation['date']}\n"
    result["docs/curriculum/README.md"] = (index + "\n" + license_footer()).encode()
    result["docs/curriculum/coverage.md"] = (coverage + "\n" + license_footer()).encode()
    return result


def archive(inputs, group):
    buffer = io.BytesIO()
    prefix = f"labs/{group}/"
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_STORED) as z:
        for path, data in sorted(inputs.items()):
            if path.startswith(prefix):
                info = zipfile.ZipInfo(group + "/" + path[len(prefix):], (1980, 1, 1, 0, 0, 0))
                info.create_system = 3
                info.external_attr = (stat.S_IFREG | 0o644) << 16
                info.compress_type = zipfile.ZIP_STORED
                z.writestr(info, data)
    return buffer.getvalue()
