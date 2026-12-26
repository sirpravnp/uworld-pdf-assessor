"""
Read a separate answer document (PDF or Word) and match it to an assessment's questions.

Matching is by question number. Anything ambiguous is left unmatched and
reported, because a wrong answer key is worse than a missing one.
"""
from __future__ import annotations

import re
import tempfile
from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from .docx_to_pdf import ensure_pdf
from .extractor import (
    FlowItem,
    _extract_flow_items_native,
    _join_wrapped_lines,
    _parse_flow_items_to_questions,
)

SUMMARY_PREFIX = "Matched answers for"
LETTER = r"\(?([A-Z])\)?"  # some matching sets run well past H
NUMBER = r"#?(\d{1,3})"

# "Question 12", "Q12:", "Item 12 of 50"
RE_STRONG_HEADER = re.compile(
    rf"^(?:Question|Item|Q)\s*\.?\s*{NUMBER}\b(?:\s+of\s+\d+)?\s*[.:)\-–—]*\s*(.*)$", re.IGNORECASE
)
# "12. ..." / "12) ..."
RE_NUMBER_HEADER = re.compile(rf"^{NUMBER}\s*[.:)\-–—]\s*(.*)$")
# "Correct Answer: B", "Answer B", "The correct answer is (B)"
RE_ANSWER = re.compile(
    r"^(?i:(?:the\s+)?(?:correct\s+(?:answer|choice|option)|answer|ans|key(?=\s*[:=]))(?:\s+(?:choice|option))?(?:\s+is)?)"
    rf"\s*[.:=\-–—]?\s*{LETTER}(?=$|[\s.:,;)\-–—])"
    # "Answer B is incorrect because ..." is discussion, not the key
    r"(?!\s+(?:is|was|would|and|or)\b(?!\s+(?:the\s+)?correct))\s*[.:,;\-–—]*\s*(.*)$"
)
# A letter that is clearly the answer: "B", "(B) text", "B. Text", "B - text",
# but not "E. coli" or "A-fib"
RE_LEADING_LETTER = re.compile(
    r"^(?:\(([A-Z])\)|([A-Z])(?=$|[:)]|\.(?!\s*[a-z])|\s+[\-–—]\s))\s*[.:)\-–—]*\s*(.*)$"
)
# "B Because ...", but not "B cells" or "A 62-year-old man"
RE_SPACED_LETTER = re.compile(r"^([A-H])\s+(?=[A-Z][a-z])(.*)$")
RE_EXPLANATION_LABEL = re.compile(r"^(?:Explanation|Rationale|Discussion)\s*[:\-–—]\s*", re.IGNORECASE)

PAIR = r"\d{1,3}\s*[.:)\-–—]?\s*\(?[A-Z]\)?"
RE_PAIR_LINE = re.compile(rf"^{PAIR}(?:[\s,;|]+{PAIR})*[\s,;|]*$")
RE_PAIR = re.compile(rf"{NUMBER}\s*[.:)\-–—]?\s*{LETTER}")
RE_ONLY_NUMBER = re.compile(rf"^{NUMBER}[.)]?$")
RE_ONLY_LETTER = re.compile(rf"^{LETTER}[.)]?$")


@dataclass
class Entry:
    letter: Optional[str] = None
    lines: List[str] = field(default_factory=list)


def _read_table(rows: List[List[str]]) -> Optional[Dict[int, Entry]]:
    """Read an answer grid laid out in rows (1 | B | why) or columns (1 2 3 / B C D)."""
    found: Dict[int, Entry] = {}
    for row, below in zip(rows, rows[1:] + [[]]):
        cells = [c.strip() for c in row]
        numbers = [RE_ONLY_NUMBER.match(c) for c in cells]
        letters = [RE_ONLY_LETTER.match(c) for c in cells]
        pairs = [i for i in range(len(cells) - 1) if numbers[i] and letters[i + 1]]
        for i in pairs:
            # Extra cells are an explanation only when the row describes one question
            extra = [c for c in cells[i + 2 :] if c] if len(pairs) == 1 else []
            found[int(numbers[i].group(1))] = Entry(letters[i + 1].group(1), extra)
        if not pairs and below and sum(map(bool, numbers)) >= 2:
            for num, cell in zip(numbers, below):
                letter = RE_ONLY_LETTER.match(cell.strip())
                if num and letter:
                    found[int(num.group(1))] = Entry(letter.group(1))
    return found or None


def _to_lines(items: List[FlowItem]) -> Tuple[List[str], Dict[int, Entry]]:
    lines: List[str] = []
    grid: Dict[int, Entry] = {}
    for item in items:
        if item.kind == "text":
            lines.extend(line.strip() for line in item.text.splitlines())
            lines.append("")
        elif item.kind == "table" and item.table is not None:
            rows = [r for r in [item.table.headers, *item.table.rows] if r]
            answers = _read_table(rows)
            if answers:
                grid.update(answers)
            else:
                # Explanations are shown as plain text, so keep other tables readable as text
                lines.extend(["", *(" | ".join(r) for r in rows), ""])
    return lines, grid


def _pair_split_columns(lines: List[str]) -> List[str]:
    """Rejoin keys whose numbers and letters were extracted as separate lines."""
    out: List[str] = []
    tokens = [line for line in lines if line]
    i = 0
    while i < len(tokens):
        n = i
        while n < len(tokens) and RE_ONLY_NUMBER.match(tokens[n]):
            n += 1
        count = n - i
        letters = tokens[n : n + count]
        if count and len(letters) == count and all(RE_ONLY_LETTER.match(t) for t in letters):
            after = tokens[n + count] if n + count < len(tokens) else ""
            if not RE_ONLY_LETTER.match(after):
                out.extend(
                    f"{RE_ONLY_NUMBER.match(a).group(1)}. {RE_ONLY_LETTER.match(b).group(1)}"
                    for a, b in zip(tokens[i:n], letters)
                )
                i = n + count
                continue
        out.append(tokens[i])
        i += 1
    return out if len(out) != len(tokens) else lines


def _letter_at_start(text: str) -> Optional[Tuple[str, str]]:
    m = RE_ANSWER.match(text)
    if m:
        return m.group(1), m.group(2)
    m = RE_LEADING_LETTER.match(text)
    if m:
        return m.group(1) or m.group(2), m.group(3)
    m = RE_SPACED_LETTER.match(text)
    return (m.group(1), m.group(2)) if m else None


def _parse_key_lines(lines: List[str]) -> Dict[int, Entry]:
    lines = _pair_split_columns(lines)
    strong = sum(bool(RE_STRONG_HEADER.match(s)) for s in lines) >= 2
    labelled = sum(bool(RE_ANSWER.match(s)) for s in lines) >= 2

    entries: Dict[int, Entry] = {}
    current: Optional[Entry] = None
    previous: Optional[Entry] = None
    current_num = 0

    for s in lines:
        if RE_PAIR_LINE.match(s):
            pairs = RE_PAIR.findall(s)
            for num, letter in pairs:
                entry = entries.setdefault(int(num), Entry(letter))
                entry.letter = entry.letter or letter
            # Text after a lone "3 B" explains question 3
            current = entry if len(pairs) == 1 else None
            current_num = int(pairs[-1][0])
            continue

        header = RE_STRONG_HEADER.match(s) if strong else RE_NUMBER_HEADER.match(s) or RE_STRONG_HEADER.match(s)
        if header:
            num, rest = int(header.group(1)), header.group(2)
            if strong:
                starts = num != current_num
                lead = _letter_at_start(rest)
            elif labelled:
                # Answers are spelled out ("Answer: B"), so "1. A 62-year-old" is a stem.
                # Numbered lists inside an explanation must not start a new entry.
                m = RE_ANSWER.match(rest)
                lead = (m.group(1), m.group(2)) if m else None
                starts = current is None or (current_num < num <= current_num + 3 and current.letter is not None)
                if previous and current.letter is None and num == current_num:
                    # The number seen before was a list item in the previous explanation
                    previous.lines.extend(current.lines)
                    current.lines = [rest]
                    continue
            else:
                lead = _letter_at_start(rest)
                starts = lead is not None and num > current_num
            if starts:
                previous = current
                current = entries.setdefault(num, Entry())
                current_num = num
                if lead and current.letter is None:
                    current.letter, rest = lead
                    current.lines = []
                if rest:
                    # Keep the number of an unanswered entry: it may turn out to be a list item
                    current.lines.append(rest if current.letter else s)
                continue

        if current is None:
            continue
        m = RE_ANSWER.match(s)
        if m and current.letter is None:
            # Whatever came before the answer was the repeated question, not the explanation
            current.letter = m.group(1)
            current.lines = [m.group(2)] if m.group(2) else []
        else:
            current.lines.append(s)
    return entries


def parse_answer_document(path: Path) -> Dict[int, Tuple[str, str]]:
    """Return {question number: (letter, explanation)}."""
    with tempfile.TemporaryDirectory() as tmp:
        pdf_path = ensure_pdf(Path(path), Path(tmp))
        items, _pages, _count, is_scanned, _warnings = _extract_flow_items_native(pdf_path, Path(tmp), "answers")

    lines, grid = _to_lines(items)
    entries: Dict[int, Entry] = {}

    # A full copy of the exam (choices included) reads best with the question parser
    questions, _ = _parse_flow_items_to_questions([it for it in items if it.kind != "image"])
    complete = [q for q in questions if len(q.choices) >= 2 and q.correct_answer]
    if len(complete) >= 2 or (complete and len(complete) == len(questions)):
        unique = Counter(q.number for q in questions)
        for q in complete:
            if unique[q.number] == 1:
                tables = {t.id: "\n".join(" | ".join(r) for r in [t.headers, *t.rows] if r) for t in q.tables}
                text = re.sub(r"\[\[TABLE_(tbl_\d+)\]\]", lambda m: tables.get(m.group(1), ""), q.explanation)
                entries[q.number] = Entry(q.correct_answer, [text])
    else:
        entries = _parse_key_lines(lines)

    for num, entry in grid.items():
        known = entries.setdefault(num, entry)
        known.letter = known.letter or entry.letter

    result = {
        num: (e.letter, RE_EXPLANATION_LABEL.sub("", _join_wrapped_lines(e.lines).strip()))
        for num, e in entries.items()
        if e.letter
    }
    if not result:
        # Checked after parsing: a real answer key can be very short
        if is_scanned:
            raise ValueError("The answer document looks scanned or empty, so its answers could not be read.")
        raise ValueError(
            'No answers were found in the answer document. It needs numbered answers, like "1. B" or "Question 1 ... Correct Answer: B".'
        )
    return result


def match_answers(questions: List[Dict[str, Any]], answers: Dict[int, Tuple[str, str]]) -> Dict[str, Any]:
    """Match parsed answers to dumped questions. Returns updates by question id and a summary."""
    counts = Counter(q["number"] for q in questions)
    updates: Dict[str, Dict[str, str]] = {}
    missing: List[int] = []
    for q in questions:
        letter, explanation = answers.get(q["number"], (None, ""))
        labels = {c["label"] for c in q["choices"]}
        if not letter or counts[q["number"]] > 1 or letter not in labels:
            missing.append(q["number"])
            continue
        updates[q["id"]] = {"correct_answer": letter}
        if explanation:
            updates[q["id"]]["explanation"] = explanation

    if not updates:
        raise ValueError(
            f"The answer document was read ({len(answers)} answers), but the exam has {len(questions)} "
            f"question{'' if len(questions) == 1 else 's'} it could be matched to and none fit. "
            "If the exam should have more questions, its PDF layout was not recognized."
        )
    summary = f"{SUMMARY_PREFIX} {len(updates)} of {len(questions)} questions."
    if missing:
        shown = ", ".join(map(str, missing[:15])) + (", ..." if len(missing) > 15 else "")
        summary += f" No usable answer for: {shown}."
    return {"updates": updates, "summary": summary}


def apply_answers(data: Dict[str, Any], matched: Dict[str, Any]) -> Dict[str, Any]:
    """Apply match_answers() output to a dumped Assessment, in place."""
    for q in data["questions"]:
        q.update(matched["updates"].get(q["id"], {}))
    warnings = [w for w in data["warnings"] if not w.startswith(SUMMARY_PREFIX)]
    # Answers can arrive in several documents, so judge by the combined result
    complete = all(q["correct_answer"] for q in data["questions"])
    data["warnings"] = warnings if complete else [matched["summary"], *warnings]
    return data
