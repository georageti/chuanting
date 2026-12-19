"""把上传的文档变成纯文本：Word（.docx）、TXT、Markdown。"""
from __future__ import annotations

import io
import re
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET

SUPPORTED = {".docx", ".txt", ".md", ".markdown", ".text"}


class UnsupportedFile(ValueError):
    pass


def decode_text(data: bytes) -> str:
    for enc in ("utf-8-sig", "utf-16", "gb18030", "latin-1"):
        try:
            text = data.decode(enc)
            if enc == "utf-16" and not data.startswith((b"\xff\xfe", b"\xfe\xff")):
                continue
            return text
        except UnicodeDecodeError:
            continue
    return data.decode("utf-8", errors="replace")


def markdown_to_text(md: str) -> str:
    md = re.sub(r"```.*?```", "\n", md, flags=re.S)           # 代码块
    md = re.sub(r"<!--.*?-->", "", md, flags=re.S)             # 注释
    md = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", md)                # 图片
    md = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", md)            # 链接留文字
    md = re.sub(r"<[^>]+>", "", md)                            # HTML 标签
    md = re.sub(r"^\s{0,3}#{1,6}\s*", "", md, flags=re.M)      # 标题
    md = re.sub(r"^\s{0,3}>\s?", "", md, flags=re.M)           # 引用
    md = re.sub(r"^\s*([-*+]|\d+[.)])\s+", "", md, flags=re.M)  # 列表符号
    md = re.sub(r"(\*\*|__|\*|_|`|~~)(?=\S)(.+?)(?<=\S)\1", r"\2", md)  # 粗体斜体
    md = re.sub(r"^\s*([-*_]\s*){3,}$", "", md, flags=re.M)    # 分隔线
    md = re.sub(r"^\|.*\|$", lambda m: " ".join(c.strip() for c in m.group(0).strip("|").split("|")) + ".", md, flags=re.M)
    return md


_W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
_W_STRICT = "{http://purl.oclc.org/ooxml/wordprocessingml/main}"
_SKIP = {"Fallback", "del", "instrText"}   # 文本框的旧格式副本、已经删掉的字、域代码


def _docx_blocks(el) -> list[str]:
    """按文档里的顺序取出每一段；表格一行算一段（格子之间用制表符隔开），文本框里的字接在所在段落后面"""
    blocks: list[str] = []

    def para(p) -> None:
        buf: list[str] = []
        inner: list[str] = []

        def walk(node) -> None:
            for x in node:
                name = x.tag.rsplit("}", 1)[-1]
                if name in _SKIP:
                    continue
                if x.tag in (_W + "p", _W + "tbl"):
                    box = ET.Element("box")
                    box.append(x)
                    inner.extend(_docx_blocks(box))
                elif x.tag == _W + "t":
                    buf.append(x.text or "")
                elif x.tag == _W + "tab":
                    buf.append("\t")
                elif x.tag in (_W + "br", _W + "cr"):
                    buf.append("\n")
                elif x.tag == _W + "noBreakHyphen":
                    buf.append("-")
                elif x.tag == _W + "tabs":
                    continue
                else:
                    walk(x)

        walk(p)
        blocks.append("".join(buf))
        blocks.extend(inner)

    for x in el:
        if x.tag.rsplit("}", 1)[-1] in _SKIP:
            continue
        if x.tag == _W + "p":
            para(x)
        elif x.tag == _W + "tr":
            cells = [[b for b in _docx_blocks(c) if b.strip()] for c in x if c.tag != _W + "trPr"]
            cells = [c for c in cells if c]
            if all(len(c) == 1 and "\n" not in c[0].strip() for c in cells):
                blocks.append("\t".join(c[0].strip() for c in cells))
            else:
                blocks.extend(b for c in cells for b in c)
        else:
            blocks.extend(_docx_blocks(x))
    return blocks


def docx_to_text(data: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        names = set(z.namelist())
        parts: list[str] = []
        # 正文，再加脚注、尾注（课文的生词注释常写在那里）
        for name in ("word/document.xml", "word/footnotes.xml", "word/endnotes.xml"):
            if name in names:
                xml = z.read(name).replace(_W_STRICT[1:-1].encode(), _W[1:-1].encode())
                parts += _docx_blocks(ET.fromstring(xml))
            elif name == "word/document.xml":
                raise ValueError("没有正文")
    return "\n\n".join(p for p in parts if p.strip())


def to_text(filename: str, data: bytes) -> str:
    ext = Path(filename).suffix.lower()
    if ext == ".docx":
        try:
            return docx_to_text(data)
        except Exception as e:  # 损坏或其实是 .doc 改的后缀
            raise UnsupportedFile(f"这个 Word 文件打不开（{e.__class__.__name__}）。如果是老的 .doc，请在 Word 里另存为 .docx") from e
    if ext in (".md", ".markdown"):
        return markdown_to_text(decode_text(data))
    if ext in (".txt", ".text", ""):
        return decode_text(data)
    if ext == ".doc":
        raise UnsupportedFile("老的 .doc 格式不支持，请在 Word 里另存为 .docx")
    raise UnsupportedFile(f"暂不支持 {ext} 文件，目前支持 Word（.docx）、TXT、Markdown")
