"""从英文文本里认出值得学的单词和词组，并记下它们出现在哪一句。

流程：清理文字 → 分句（词表逐行）→ 分词 → 词组匹配（允许变形、拆开写、sb/sth 占位）→ 单词识别（去停用词、专有名词）
是否“简单”不在这里判断：这里返回全部候选，带上考试标签和词频，由 filter_candidates 按设置筛。
"""
from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass, field

from . import lexicon as lx

STOPWORDS = set("""
a about above after again against all also am an and any are aren't as at be because been before being below
between both but by can can't cannot could couldn't did didn't do does doesn't doing don't down during each few
for from further had hadn't has hasn't have haven't having he he'd he'll he's her here here's hers herself him
himself his how how's i i'd i'll i'm i've if in into is isn't it it's its itself let's me more most mustn't my
myself no nor not of off on once only or other ought our ours ourselves out over own same shan't she she'd
she'll she's should shouldn't so some such than that that's the their theirs them themselves then there there's
these they they'd they'll they're they've this those through to too under until up very was wasn't we we'd
we'll we're we've were weren't what what's when when's where where's which while who who's whom why why's will
with won't would wouldn't you you'd you'll you're you've your yours yourself yourselves
mr mrs ms dr st yes oh ok okay
""".split())

PARTICLES = {"up", "down", "off", "out", "in", "on", "away", "back", "over", "through", "around",
             "along", "about", "apart", "aside", "forward", "together", "across", "by"}
POSSESSIVES = {"my", "your", "his", "her", "its", "our", "their", "one's"}
REFLEXIVES = {"myself", "yourself", "himself", "herself", "itself", "ourselves", "yourselves", "themselves", "oneself"}
OBJ_PLACEHOLDERS = {"sb", "sth", "someone", "something", "somebody"}
POSS_PLACEHOLDERS = {"sb's", "sth's", "one's", "someone's", "somebody's"}
SLOTS = OBJ_PLACEHOLDERS | POSS_PLACEHOLDERS | {"oneself"}
DETERMINERS = {"the", "a", "an", "this", "that", "these", "those", "my", "your", "his", "her", "its", "our",
               "their", "some", "any", "every", "each", "no", "another", "such", "what", "which", "whose"}
OBJ_PRONOUNS = {"it", "him", "her", "them", "me", "us", "you", "this", "that", "these", "those", "everything",
                "something", "anything", "nothing", "everyone", "someone", "anyone", "everybody", "somebody",
                "anybody", "nobody", "one", "people", "things"}
ADVERBS = {"already", "just", "still", "also", "never", "ever", "even", "always", "often", "really", "quite",
           "almost", "soon", "now", "then", "again", "too", "very", "rather", "yet", "not"}
# 动词 + 这些小品词，往往是意思变了的短语动词（give up / turn down），不算“基础搭配”
IDIOM_PARTICLES = {"up", "down", "off", "out", "away", "back", "over", "apart", "aside", "through", "around", "along"}
ABBREV = {"mr", "mrs", "ms", "dr", "prof", "st", "vs", "etc", "e.g", "i.e", "inc", "ltd", "co", "jr", "sr", "no", "u.s", "u.k",
          "n", "v", "vt", "vi", "adj", "adv", "prep", "conj", "pron", "abbr", "aux", "interj", "cf"}
# 词表里标词性的写法（abandon v. 放弃）：不是单词
POS = {"n", "v", "vt", "vi", "adj", "adv", "a", "ad", "prep", "conj", "pron", "num", "int", "interj", "art", "aux",
       "abbr", "pl", "det", "modal", "phr", "link-v"}
# “He left 他走了”是句子，不是词条
SUBJECTS = {"i", "you", "he", "she", "it", "we", "they", "this", "that", "these", "those", "there", "the", "a", "an",
            "my", "your", "his", "her", "its", "our", "their", "what", "who", "how", "why", "when", "where"}

TOKEN_RE = re.compile(r"[A-Za-z]+(?:['’-][A-Za-z]+)*|[0-9]+(?:[.,][0-9]+)*|\S")


@dataclass
class Token:
    text: str
    start: int
    end: int

    @property
    def is_word(self) -> bool:
        return self.text[0].isascii() and self.text[0].isalpha()  # 汉字、音标不是英文单词

    @property
    def low(self) -> str:
        return self.text.lower().replace("’", "'")


@dataclass
class Candidate:
    key: str
    kind: str  # word | phrase
    translation: str = ""
    phonetic: str = ""
    tags: list = field(default_factory=list)
    level: str | None = None
    rank: int = 0
    basic: bool = False  # 词组：两个常见词组成的普通搭配（need to / live in）
    count: int = 0
    examples: list = field(default_factory=list)  # [{sentence, surface, pieces?}]
    source: str = "dict"  # 词组从哪来：dict 词典匹配 / ai
    ptype: str = ""       # AI 给的词组类型：phrasal verb / collocation / idiom / expression
    ai_pick: bool = False  # 单词：AI 分析时认为本文里值得学（难词，或常见词的少见用法）
    ctx: str = ""          # 单词：AI 给的本文里的意思

    def to_dict(self) -> dict:
        return {"key": self.key, "kind": self.kind, "translation": self.translation, "phonetic": self.phonetic,
                "tags": self.tags, "level": self.level, "levelName": lx.LEVEL_NAMES.get(self.level or "", ""),
                "rank": self.rank, "basic": self.basic, "count": self.count, "examples": self.examples,
                "source": self.source, "ptype": self.ptype, "aiPick": self.ai_pick, "ctx": self.ctx}


# ---------- 正则 ----------
# 手机版用的是同一份：scripts/build_mobile_dict.py 把 RE 导出到 mobile/lib/shared.js。
# 所以只用两种语言写法、含义都一样的语法（不用 \w \d \s \b，这几个在 Python 里还管汉字）。

_CJK = "\u3400-\u4dbf\u4e00-\u9fff\u3005\u3007"
_IPA = "ˈˌːəɪʊʌɑɒɔɜɛʃʒŋɡɚɝɹɾʔɐɨʉɵɘɤʧʤ"   # 只在音标里出现的符号
_IPA2 = _IPA + "æθð"                          # 这几个别处也有（encyclopædia、角 θ），要夹在方括号、斜线里才算音标
_W = r"[A-Za-z]+(?:['’-][A-Za-z]+)*(?![A-Za-z])"
_POS = "(?:" + "|".join(sorted(POS, key=lambda w: (-len(w), w))) + r")(?![A-Za-z'’-])\.?"
_MARK = r"(?:[-*＊※#•·●○■□▪▲△◆◇★☆✓√►➢]+[ \t]*|[(（]?[0-9]{1,4}[)）.．、:：]+[ \t]*|[0-9]{1,4}[ \t]+|[①-⑳][ \t]*)?"
_HEADW = r"[(（]?(?:(?:sb|sth)\.|" + _W + r")[)）]?"
_HEAD = _HEADW + r"(?:(?:[ \t]+|[ \t]*/[ \t]*)" + _HEADW + r"){0,7}"
_BLOCK = r"(?:[\[【][^\[\]【】\n]{1,60}[\]】]|/[^/\n" + _CJK + r"]{1,60}/|[(（][^()（）\n]{1,60}[)）]|<[^<>\n]{1,30}>)"
_OPEN = r"[“\"'《〈「『(（\[【<…~～ \t]*"

RE = {
    "CJK": f"[{_CJK}]",
    "IPA": f"[{_IPA}]",
    "PHON_BLOCK": r"(?:[英美][ \t]*[:：]?[ \t]*)?(?:[\[【][^\[\]【】\n" + _CJK + r"]{1,60}[\]】]|/[^/\n" + _CJK + r"]{1,60}/)",
    "PHON_MARK": f"[{_IPA2}]",
    "PHON_RUN": f"[A-Za-z{_IPA2}'’ˊˋ′.(-]*[{_IPA}][A-Za-z{_IPA2}'’ˊˋ′.()-]*",
    # 行尾断开的词：govern-⏎ment。前面还有别的词才算，词缀表里单独一行的 “anti-” 不动
    "BROKEN": r"(?<=[^ \t\n][ \t])([A-Za-z]+)-[ \t]*\n[ \t]*([A-Za-z]+)",
    "PARA": r"\n[ \t]*\n|\n(?=[ \t]*(?:[-*•]|[0-9]{1,3}[.)])[ \t])",
    # 词条：词（编号、括号都可以有）+ 音标、词性 + 中文
    "GLOSS": f"({_MARK})({_HEAD})((?:[ \\t,，;；:：=—–&、|~～/…-]|\\.{{2,}}|{_BLOCK}|{_POS}){{0,12}})(?={_OPEN}[{_CJK}]|$)",
    # 中文写在前面：放弃 abandon
    "GLOSS_FIRST": f"{_MARK}([{_CJK}][^A-Za-z0-9。！？!?\n]{{0,14}}?)[ \t:：=—–-]*({_HEADW}(?:[ \t]+{_HEADW}){{0,3}})",
    "BARE": f"{_MARK}({_HEAD})((?:[ \\t,，;；、]|{_BLOCK}|{_POS}){{0,8}})",
    # 词后面是英文解释，或者对话：abandon: to leave / Tom: Hello
    "DEF": f"{_MARK}{_W}(?:[ \\t]+{_W}){{0,3}}(?:[ \\t]*[:：=]|[ \\t]+[-–—])[ \\t]*[^ \\t].*|{_MARK}{_W}[ \\t]+{_POS}(?<=\\.)[ \\t]*[A-Za-z(].*",
    # 一行里排了好几个词条（放弃 ability），或者词条后面跟着例句：从中文回到英文的地方断开
    "PAIR": f"([{_CJK}][；;。！？，,、)）】…”]*)[ \\t]*(?:[0-9]{{1,4}}[.．、)）][ \\t]*)?(?=[A-Za-z])"
            f"(?!(?:sb|sth|etc|and|or)(?![A-Za-z])|{_POS}(?:[ \\t]*[&/,，][ \\t]*{_POS})*(?:[ \\t]*{_BLOCK})*[ \\t]*[{_CJK}&/])",
    "LIST_SEP": r"[ \t]*[,，、;；|/][ \t]*",
    "SENT_END": r"[.!?]+[\"')\]”’]*[ \t]+(?=[\"'(“‘]?[A-Z0-9])|[。！？]+[\"')\]”’）」』]*[ \t]*(?=[\"'(“‘]?[A-Za-z])",
    "BEFORE_END": r"([A-Za-z.]+)[.!?]+[\"')\]”’]*[ \t]+$",
    "LINE_END": r"[.!?。！？:：;；…][\"')\]”’）」』]*$",
    "PHRASE_KEY": r"[a-z]+(?:['-][a-z]+)*(?: [a-z]+(?:['-][a-z]+)*){1,5}",
    "READ_POS": f"(?<![A-Za-z'’-]){_POS}(?=[ \\t]*(?:[&/,，][ \\t]*)?(?:{_POS}[ \\t]*)*{_BLOCK}?{_OPEN}[{_CJK}])",
    "READ_CJK": f"[{_CJK}\u3000-\u303f\uff00-\uffef·]+",
    "READ_EMPTY": r"[(\[<{][ \t,;.]*[)\]>}]",
    "READ_HEAD": r"^[ \t,;:=/|&.)\]-]+",
    "READ_TAIL": r"[ \t,;:=/|&(\[-]+$",
}
_re = {k: re.compile(v) for k, v in RE.items()}

# ---------- 清理文字 ----------

_LIGATURES = {"ﬀ": "ff", "ﬁ": "fi", "ﬂ": "fl", "ﬃ": "ffi", "ﬄ": "ffl", "ﬅ": "st", "ﬆ": "st",
              "æ": "ae", "Æ": "Ae", "œ": "oe", "Œ": "Oe", "ø": "o", "Ø": "O", "ß": "ss", "ł": "l", "Ł": "L", "đ": "d", "Đ": "D"}
_LIG_RE = re.compile("[" + "".join(_LIGATURES) + "]")


def strip_phonetics(text: str) -> str:
    """去掉音标。留着的话会被切成 “ment”“tend” 这种假单词，朗读时也会念成怪声"""
    text = _re["PHON_BLOCK"].sub(lambda m: " " if _re["PHON_MARK"].search(m.group(0)) else m.group(0), text)
    return _re["PHON_RUN"].sub(" ", text)


def clean_text(text: str) -> str:
    """把排版带来的问题抹平：连字 ﬁ、全角字母、é 这类重音、看不见的字符、音标，还有行尾断成两截的词"""
    text = re.sub("\r\n?|[\u2028\u2029\x0b\x0c\x85]", "\n", text)
    text = re.sub("\u00ad[ \t]*\n", "-\n", text)
    text = re.sub("[\u00ad\u200b-\u200f\u202a-\u202e\u2060\ufeff]", "", text)
    text = re.sub("[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]", " ", text)
    text = re.sub("[\u2010\u2011]", "-", text)
    text = re.sub("[\uff10-\uff19\uff21-\uff3a\uff41-\uff5a]", lambda m: chr(ord(m.group(0)) - 0xFEE0), text)
    text = strip_phonetics(text)
    text = _LIG_RE.sub(lambda m: _LIGATURES[m.group(0)], text)
    text = unicodedata.normalize("NFC", re.sub("(?<=[A-Za-z])[\u0300-\u036f]+", "", unicodedata.normalize("NFD", text)))
    text = re.sub("(?<=[A-Za-z])[‘ʼ`´＇′](?=[A-Za-z])", "’", text)

    def join(m: re.Match) -> str:
        a, b = m.group(1), m.group(2)
        whole = (a + b).lower()
        # 拼起来是个词就去掉连字符（govern-ment）；两半各自是词就留着（well-known）；都不是，多半是生僻词断开了
        if b[0].islower() and (lx.word(lx.lemma(whole)) or not (lx.word(lx.lemma(a.lower())) and lx.word(lx.lemma(b)))):
            return a + b
        return a + "-" + b

    return _re["BROKEN"].sub(join, text)


# ---------- 词条 ----------

@dataclass
class Entry:
    kind: str   # gloss 带中文意思的 | bare 只有词
    head: str   # 词条本身
    tail: str   # 词性、中文意思

    @property
    def words(self) -> int:
        return len(self.head.replace("/", " ").split())


def parse_entry(line: str) -> Entry | None:
    """这一行是不是词表里的一条：“3. Abandon v. 放弃”“give up”。普通句子返回 None"""
    m = _re["GLOSS"].match(line)
    if m and _re["CJK"].search(line, m.end(2)):
        head = m.group(2)
        tail = line[m.end(2):]
        ph = re.match(r"[ \t]*(?:\[[a-z][^\[\]A-Z\n]+\]|/[a-z][^/A-Z\n]+/)", tail)
        if ph and not _re["CJK"].search(ph.group(0)):
            tail = tail[ph.end():]  # [tent] 这种全是普通字母的音标
        ws = head.split()
        while len(ws) > 1 and ws[-1].lower() in POS - {"a"}:  # abandon v 放弃：词性后面没有点
            tail = ws.pop() + " " + tail.strip()
        return Entry("gloss", " ".join(ws), re.sub(r"^[ \t,，;；:：=—–|~～/…-]+", "", tail).strip())
    m = _re["GLOSS_FIRST"].fullmatch(line)
    if m:
        return Entry("gloss", re.sub("[ \t]+", " ", m.group(2)), m.group(1).strip())
    m = _re["BARE"].fullmatch(line)
    if m and m.group(1).count(" ") < 6:
        return Entry("bare", re.sub("[ \t]+", " ", m.group(1)), m.group(2).strip(" \t,，;；、"))
    return None


def entry_text(e: Entry) -> str:
    return (e.head + " " + e.tail).strip()


def readable(text: str) -> str:
    """拿去朗读的文字：去掉音标、词性和中文（英文嗓音念这些是一串怪声），sb / sth 念全。没有英文的原样返回"""
    out = text
    if _re["PHON_MARK"].search(out):
        out = strip_phonetics(out)
    if _re["CJK"].search(out):
        out = _re["READ_POS"].sub(" ", out)
        out = _re["READ_CJK"].sub(" ", out)
        out = _re["READ_EMPTY"].sub(" ", out)
    if out != text:
        out = re.sub("[ \t\n]+", " ", out)
        out = re.sub(r" (?=[,.;:!?)\]])", "", out)
        out = _re["READ_TAIL"].sub("", _re["READ_HEAD"].sub("", out))
    out = re.sub(r"(?<![A-Za-z'’-])(sb|sth)(?![A-Za-z-])\.?", lambda m: "somebody" if m.group(1) == "sb" else "something", out)
    return out if re.search("[A-Za-z0-9]", out) else text


def tidy_sentence(sentence: str, fits) -> str:
    """练习用的句子里混着音标、中文时（以前扫描词表，会把好几行并成一句），只留有用的那一小段。
    fits(句子)：要填的词在不在这段里"""
    if not (_re["CJK"].search(sentence) or _re["IPA"].search(sentence)):
        return sentence
    for part in split_sentences(sentence):
        text = example_text(part)
        if fits(text):
            return text
    text = readable(sentence)
    return text if fits(text) else sentence


def example_text(sentence: str) -> str:
    """例句只留英文：词条留词本身，中英对照的去掉中文"""
    if not _re["CJK"].search(sentence):
        e = parse_entry(sentence)
        return e.head if e and e.tail else sentence
    e = parse_entry(sentence)
    return e.head if e else readable(sentence)


# ---------- 分句 ----------

def _line_kind(line: str) -> str:
    if not re.search("[A-Za-z]", line):
        return "cjk" if _re["CJK"].search(line) else "text"
    e = parse_entry(line)
    if e:
        return e.kind
    return "def" if _re["DEF"].fullmatch(line) else "text"


def _split_prose(para: str) -> list[str]:
    out = []
    start = 0
    for m in _re["SENT_END"].finditer(para):
        prev = _re["BEFORE_END"].search(para[start : m.end()])
        if prev and (prev.group(1).lower().rstrip(".") in ABBREV or re.fullmatch("[A-HJ-Z]", prev.group(1))):  # Dr. Smith / J. K. Rowling
            continue
        out.append(para[start : m.end()].strip())
        start = m.end()
    if para[start:].strip():
        out.append(para[start:].strip())
    return out


def _split_line(line: str) -> list[str]:
    """一整行（或并好的一段）→ 句子。词条去掉编号和音标；一行好几个词条的拆开"""
    e = parse_entry(line)
    if e and e.kind == "gloss":
        cuts = [] if _re["GLOSS_FIRST"].fullmatch(line) else [(m.end(1), m.end()) for m in _re["PAIR"].finditer(line)]
        if not cuts:
            return [entry_text(e)]
        out, pos = [], 0
        for end, start in cuts + [(len(line), len(line))]:
            part = line[pos:end].strip()
            pe = parse_entry(part) if part else None
            out += [entry_text(pe)] if pe else _split_prose(part)
            pos = start
        return out
    if e:
        return [entry_text(e)]
    parts = [x for x in _re["LIST_SEP"].split(line) if x]
    if len(parts) >= 3 and not re.search("[.!?。！？]", line):  # abandon, ability, abnormal
        es = [parse_entry(x) for x in parts]
        if all(x and x.kind == "bare" and x.words <= 3 for x in es) and sum(x.words == 1 for x in es) * 5 >= len(es) * 4:
            return [x.head for x in es]
    return _split_prose(line)


def _is_title(line: str, after: str) -> bool:
    """标题单独成句：后面另起一句，自己没有句末标点，而且词首都大写，或者明显比下一行短"""
    if not after or len(line) > 80 or re.search("[,，-]$", line) or not re.match("[\"'(“‘]?[A-Z]", after):
        return False
    words = re.findall("[A-Za-z]+", line)
    long = [w for w in words if len(w) >= 4]
    return bool(words) and (all(w[0].isupper() for w in long or words)
                            or len(line) * 5 < len(after) * 3 and words[-1].lower() not in STOPWORDS)


def split_sentences(text: str) -> list[str]:
    out: list[str] = []
    for para in _re["PARA"].split(clean_text(text)):
        lines = [re.sub("[ \t]+", " ", line).strip(" |") for line in para.split("\n")]  # | 是表格的竖线
        lines = [x for x in lines if re.search("[A-Za-z0-9]", x) or _re["CJK"].search(x)]
        kinds = [_line_kind(line) for line in lines]
        n = sum(k != "cjk" for k in kinds)
        single = sum(k in ("gloss", "def") or (k == "bare" and parse_entry(x).words == 1) for x, k in zip(lines, kinds))
        # 词条行为主的词表逐行保留，避免相邻行误配成词组；文章的普通软换行仍合并。
        if n > 1 and sum(k in ("gloss", "bare", "def") for k in kinds) * 5 >= n * 4 and single * 2 >= n:
            rows: list[str] = []
            for i, (line, k) in enumerate(zip(lines, kinds)):
                if k == "cjk" and i and kinds[i - 1] == "bare":
                    rows[-1] += " " + line  # 意思写在词的下一行
                else:
                    rows.append(line)
            for row in rows:
                out.extend(_split_line(row))
            continue
        buf: list[str] = []

        def flush() -> None:
            if buf:
                out.extend(_split_line(" ".join(buf)))
                buf.clear()

        for i, (line, k) in enumerate(zip(lines, kinds)):
            ended = not buf or bool(_re["LINE_END"].search(buf[-1]))
            if k in ("gloss", "cjk") or (ended and not _re["LINE_END"].search(line) and _is_title(line, lines[i + 1] if i + 1 < len(lines) else "")):
                flush()
                out.extend(_split_line(line))
                continue
            if k == "def" and ended:
                flush()
            buf.append(line)
        flush()
    return out


def is_word_list(sentences: list[str]) -> bool:
    """这篇是词表，不是文章：每行都是词条，或者行数多时大多数是"""
    rows = [parse_entry(x) for x in sentences if re.search("[A-Za-z]", x)]
    n = sum(e is not None for e in rows)
    return n > 0 and (n == len(rows) or n >= 3 and n * 10 >= len(rows) * 6)


def tokenize(sentence: str) -> list[Token]:
    return [Token(m.group(0), m.start(), m.end()) for m in TOKEN_RE.finditer(sentence)]


# ---------- 词组匹配 ----------

def _tok_matches(p: str, t: Token) -> bool:
    if not t.is_word:
        return False
    low = t.low
    return p == low or p == lx.lemma(low)


def _match_from(pt: list[str], toks: list[Token], i: int, k: int = 0) -> int | None:
    """词组的第 k 个词起，从句子第 i 个词开始匹配；成功返回匹配结束的位置（不含）"""
    if k == len(pt):
        return i
    if i >= len(toks):
        return None
    p = pt[k]
    if p in OBJ_PLACEHOLDERS:
        for span in (1, 2, 3):  # sb / sth 占 1~3 个词
            seg = toks[i : i + span]
            if len(seg) < span or not all(s.is_word for s in seg):
                break
            if not _looks_like_object(seg):
                continue
            end = _match_from(pt, toks, i + span, k + 1)
            if end is not None:
                return end
        return None
    if p in POSS_PLACEHOLDERS:
        t = toks[i]
        if t.low in POSSESSIVES or t.low.endswith("'s"):
            return _match_from(pt, toks, i + 1, k + 1)
        # the company's → 两个词
        if i + 1 < len(toks) and toks[i + 1].low.endswith("'s") and toks[i].is_word:
            return _match_from(pt, toks, i + 2, k + 1)
        return None
    if p == "oneself":
        return _match_from(pt, toks, i + 1, k + 1) if toks[i].low in REFLEXIVES else None
    if _tok_matches(p, toks[i]):
        return _match_from(pt, toks, i + 1, k + 1)
    return None


def _looks_like_object(seg: list[Token]) -> bool:
    """sb / sth 占位能不能是这几个词：代词、名词，或“限定词 + 名词”；副词、动词变形、介词都不行"""
    lows = [t.low for t in seg]
    if lows[-1] in DETERMINERS or lows[-1] in PARTICLES or lows[-1] in {"and", "but", "or", "to"}:
        return False
    if any(w in ADVERBS or w.endswith("ly") for w in lows):
        return False
    if len(seg) == 1:
        w = lows[0]
        if w in OBJ_PRONOUNS:
            return True
        if w in STOPWORDS:
            return False
        base = lx.lemma(w)
        # given / taking 这种动词变形不当宾语；名词复数（plans → plan）可以
        return base == w or (w.endswith("s") and w.rstrip("s").startswith(base[:-1] if len(base) > 3 else base))
    return lows[0] in DETERMINERS or lows[-1].endswith("'s") is False and lows[0] in OBJ_PRONOUNS


def _match_separable(pt: list[str], toks: list[Token], i: int) -> int | None:
    """turn it down / take your coat off：动词和小品词之间夹 1~3 个词"""
    if len(pt) != 2 or pt[1] not in PARTICLES:
        return None
    for gap in (1, 2, 3):
        j = i + 1 + gap
        if j >= len(toks):
            return None
        mid = toks[i + 1 : j]
        if not all(m.is_word and m.low not in PARTICLES and m.low not in {"and", "but", "or", "to", "that", "which"} for m in mid):
            return None
        if _tok_matches(pt[1], toks[j]):
            return j + 1
    return None


def find_phrases(toks: list[Token]) -> list[tuple[int, int, str]]:
    """返回 [(起, 止, 词组)]，长的优先，被更长词组完全覆盖的不要"""
    found = []
    for i, t in enumerate(toks):
        if not t.is_word:
            continue
        heads = {t.low, lx.lemma(t.low)}
        best = None
        for head in heads:
            for p, pt, _tr in lx.phrases_starting_with(head):
                end = _match_from(pt, toks, i, 0)
                if end is None:
                    end = _match_separable(pt, toks, i)
                if end is None:
                    continue
                score = (len(pt), -(end - i))
                if best is None or score > best[0]:
                    best = (score, i, end, p)
        if best:
            found.append(best)
    found.sort(key=lambda b: (-b[0][0], b[1]))
    chosen: list[tuple[int, int, str]] = []
    for _score, s, e, p in found:
        if any(cs <= s and e <= ce for cs, ce, _ in chosen):
            continue
        chosen.append((s, e, p))
    return sorted(chosen)


def _phrase_basic(p: str) -> tuple[bool, int]:
    """返回（是不是普通搭配，组成词里最难那个的词频排名）。
    两个词、第二个词不是 up/down/off 这类会改变意思的小品词时，算“普通搭配”的候选，
    再由 filter_candidates 按词频门槛决定藏不藏。"""
    toks = [t for t in p.split() if t not in OBJ_PLACEHOLDERS | POSS_PLACEHOLDERS | {"oneself"}]
    content = [t for t in toks if t not in STOPWORDS]
    ranks = []
    for t in content:
        info = lx.word(lx.lemma(t))
        ranks.append(info["rank"] if info and info["rank"] else 10**6)
    hardest = max(ranks, default=0)
    words = p.split()
    preps = {"to", "in", "on", "at", "for", "of", "with", "from", "into", "about", "by", "as"}
    # need to / live in / refuse to：常见动词 + 介词；he is：两个虚词
    plain = len(words) == 2 and (all(w in STOPWORDS for w in words)
                                 or (words[0] not in STOPWORDS and words[1] in preps))
    return plain, hardest


# ---------- 主流程 ----------

def _surface(sentence: str, toks: list[Token], s: int, e: int) -> str:
    return sentence[toks[s].start : toks[e - 1].end]


def usable_sentences(text: str) -> list[str]:
    """长段按单词边界分段，不丢弃原文；AI 识别和 extract 使用同一份编号。"""
    out = []
    for sentence in split_sentences(text):
        while len(sentence) > 1200:
            cut = sentence.rfind(" ", 0, 1201)
            if cut <= 0:
                cut = sentence.find(" ", 1200)
                if cut < 0:
                    break  # 单个超长词保持原样，不切出并不存在的词。
            out.append(sentence[:cut])
            sentence = sentence[cut:].lstrip()
        out.append(sentence)
    return out


def _starts_here(sentence: str, toks: list[Token], i: int) -> bool:
    """这个词前面是汉字、冒号或开引号：大写是因为在开头，不是人名地名（英文句号不算：Mr. Smith）"""
    p = toks[i - 1]
    if _re["CJK"].match(p.text) or p.text in set(":：•·。！？“‘「『《"):
        return True
    return p.text in {'"', "'"} and p.end == toks[i].start and (p.start == 0 or sentence[p.start - 1] in " (（—–")


def _is_title_case(sentence: str, toks: list[Token]) -> bool:
    """标题（The Reluctant Baker）：每个词都大写，大写说明不了是人名"""
    words = [t.text for t in toks if t.is_word]
    long = [w for w in words if len(w) >= 4]
    return len(words) >= 2 and bool(long) and all(w[0].isupper() for w in long) and not _re["LINE_END"].search(sentence)


def extract(text: str, max_examples: int = 3, analysis: dict | None = None, unknown: list | None = None) -> list[Candidate]:
    """单词用词典识别；词组在 AI 分析过的句子里用 AI 的结果，其余句子用词典匹配。
    落在词组里的单词，在那一处不再单独算作单词（词组已经解释了它）。
    analysis：ai.analyze 的结果，没有就全部用词典。unknown：词典里没有、没能列进来的词放进这里，好告诉用户。"""
    cands: dict[str, Candidate] = {}
    analysis = analysis or {}
    covered: set[int] = set(analysis.get("covered") or ())
    ai_phrases: dict[int, list[dict]] = {}
    for f in analysis.get("phrases", []):
        ai_phrases.setdefault(f["sid"], []).append(f)
    ai_words: dict[tuple[int, int], dict] = {(w["sid"], w["start"]): w for w in analysis.get("words", [])}

    def add(key: str, kind: str, sentence: str, surface: str, **extra) -> Candidate | None:
        c = cands.get(key)
        if c is None:
            if kind == "phrase":
                if extra.get("source") == "ai":
                    c = Candidate(key, kind, translation=extra.get("meaning") or "", source="ai", ptype=extra.get("ptype", ""))
                    if not c.translation and lx.phrase(key):
                        c.translation = lx.short_tr(lx.phrase(key)["translation"])
                elif extra.get("gloss"):  # 词表里自己写了意思的词组
                    c = Candidate(key, kind, translation=extra["gloss"], source="list")
                else:
                    info = lx.phrase(key)
                    if not info:
                        return None
                    c = Candidate(key, kind, translation=lx.short_tr(info["translation"]))
                    c.basic, c.rank = _phrase_basic(key)
            else:
                info = lx.word(key)
                if info:
                    c = Candidate(key, kind, translation=lx.short_tr(info["translation"]), phonetic=info["phonetic"],
                                  tags=info["tags"], level=info["level"], rank=info["rank"])
                elif extra.get("meaning"):  # 词典里没有，但 AI 认为是难词
                    c = Candidate(key, kind, translation=extra["meaning"], source="ai")
                elif extra.get("gloss"):  # 词典里没有，但词表里写了意思
                    c = Candidate(key, kind, translation=extra["gloss"], source="list")
                else:
                    return None
            cands[key] = c
        elif kind == "phrase" and extra.get("source") == "ai" and c.source != "ai":
            # 同一个词组，后半部分词典匹配、前半部分 AI：用 AI 的释义和类型
            c.source, c.ptype, c.basic = "ai", extra.get("ptype", ""), False
            c.translation = extra.get("meaning") or c.translation
        if extra.get("meaning") and kind == "word":
            c.ai_pick = True
            c.ctx = c.ctx or extra["meaning"]
        c.count += 1
        shown = example_text(sentence)
        if not all(x in shown for x in extra.get("pieces") or [surface]):
            shown = sentence
        if c.examples and c.examples[0]["sentence"] == c.examples[0]["surface"] and shown != surface:
            c.examples.clear()  # 有了真的句子，就不拿光秃秃的词条当例句
        if len(c.examples) < max_examples and all(ex["sentence"] != shown for ex in c.examples) and (shown != surface or not c.examples):
            ex = {"sentence": shown, "surface": surface}
            if extra.get("pieces"):
                ex["pieces"] = extra["pieces"]
            if extra.get("meaning"):
                ex["meaning"] = extra["meaning"]
            c.examples.append(ex)
        return c

    sentences = usable_sentences(text)
    listed = is_word_list(sentences)
    for sid, sentence in enumerate(sentences):
        toks = tokenize(sentence)
        taken: list[tuple[int, int]] = []  # 被词组占掉的字符范围
        entry = parse_entry(sentence)
        if entry and not sentence.startswith(entry.head):
            entry = None
        gloss = entry.tail[:80] if entry and entry.kind == "gloss" else ""
        head_end = len(entry.head) if entry else 0
        own = bool(entry) and entry.words == 1 and (bool(gloss) or listed)  # 整条就一个词：哪怕是 about 也是特意列出来的
        capital_ok = bool(gloss) or _is_title_case(sentence, toks)
        shout_ok = not re.search("[a-z]", sentence[:head_end] if gloss else sentence)  # 全是大写：大写说明不了是缩写
        found = False
        if sid in covered:
            for f in ai_phrases.get(sid, []):
                add(f["phrase"], "phrase", sentence, f["surface"], source="ai", pieces=f["pieces"],
                    meaning=f["meaning"], ptype=f["kind"])
                found = True
                taken += [tuple(x) for x in f["spans"]]
        else:
            for s, e, p in find_phrases(toks):
                c = add(p, "phrase", sentence, _surface(sentence, toks, s, e))
                if c is not None and gloss and s == 0 and toks[e - 1].end == head_end:
                    c.basic = False  # 词表里专门列出来的，不算“普通搭配”
                if c is not None and not c.basic:
                    # 只占词组本身的词；sb / sth 位置上的宾语照常算单词
                    literal = {w for w in p.split() if w not in OBJ_PLACEHOLDERS | POSS_PLACEHOLDERS | {"oneself"}}
                    taken += [(t.start, t.end) for t in toks[s:e] if t.low in literal or lx.lemma(t.low) in literal]
                found = True
        if gloss and not found and 2 <= entry.words <= 5:
            # 词组词典里没有，但词表里写了意思：照样收
            key = re.sub("[()（）]", "", entry.head).lower().replace("’", "'").replace("sb.", "sb").replace("sth.", "sth")
            key = re.sub("[ \t]+", " ", re.sub("sb ?/ ?sth", "sth", key)).strip()
            if _re["PHRASE_KEY"].fullmatch(key) and key.split()[0] not in SUBJECTS:
                add(key, "phrase", sentence, entry.head, gloss=gloss)
                taken.append((0, head_end))
        first_word = next((i for i, t in enumerate(toks) if t.is_word), -1)
        for i, t in enumerate(toks):
            if not t.is_word:
                continue
            if any(a <= t.start and t.end <= b for a, b in taken):
                continue  # 词组里的词
            aw = ai_words.get((sid, t.start))
            if aw and not aw["meaning"]:
                aw = None
            low = t.low
            in_head = t.end <= head_end
            if gloss and not in_head and low in POS:
                continue  # v. adj. 这些
            if in_head and entry.words > 1 and low in SLOTS:
                continue  # make up one's mind 的 one's
            if t.text[0].isupper() and i != first_word and not aw and not (capital_ok and (in_head or not gloss)) and not _starts_here(sentence, toks, i):
                continue  # 句中大写，多半是人名地名
            if t.text.isupper() and len(t.text) > 1 and not aw and not (shout_ok and len(t.text) > 2 and (in_head or not gloss)):
                continue  # 缩写
            if own and in_head and len(low) >= 2:
                base = lx.lemma(low)
                if lx.word(low) if base in STOPWORDS else gloss and not shout_ok and t.text[0].isupper() and not lx.word(low) and not lx.form(low):
                    base = low  # about 这类词；Laos 老挝：别按复数还原成 lao
                if not add(base, "word", sentence, t.text, gloss=gloss, meaning=aw["meaning"] if aw else "") and unknown is not None:
                    unknown.append(low)
                continue
            if not aw and (low in STOPWORDS or len(low) <= 2):
                continue
            base = lx.lemma(low)
            if aw and not lx.word(base):
                base = aw["lemma"]  # 词典里没有：用 AI 给的原形（microplastics → microplastic）
            if base in STOPWORDS and not aw:
                continue
            if add(base, "word", sentence, t.text, meaning=aw["meaning"] if aw else ""):
                continue
            parts = t.text.split("-")
            if len(parts) > 1:  # government-backed 词典里没有：拆开认
                for part in parts:
                    pb = lx.lemma(part.lower())
                    if len(part) > 3 and part[0].islower() and pb not in STOPWORDS:
                        add(pb, "word", sentence, part)
            elif unknown is not None and t.text[0].islower() and len(low) >= 4 and "'" not in low:
                unknown.append(low)
    return list(cands.values())


def filter_candidates(cands: list[dict], hide_level: str | None = "gk", hide_rank: int = 2000,
                      known: set[str] | None = None, include_phrases: bool = True) -> list[dict]:
    """hide_level：这一级及更简单的考试词不显示；hide_rank：词频排名在前 N 的不显示"""
    known = known or set()
    cut = lx.LEVELS.index(hide_level) if hide_level in lx.LEVELS else -1
    out = []
    for c in cands:
        if c["key"] in known:
            continue
        if c["kind"] == "phrase":
            if not include_phrases:
                continue
            if c.get("basic") and c.get("rank", 0) <= max(hide_rank, 1500):
                continue
            out.append(c)
            continue
        if c.get("aiPick"):
            out.append(c)
            continue
        if c["level"] in lx.LEVELS and lx.LEVELS.index(c["level"]) <= cut:
            continue
        if 0 < c["rank"] <= hide_rank:
            continue
        out.append(c)
    return out
