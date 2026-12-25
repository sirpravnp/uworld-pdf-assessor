from __future__ import annotations

from typing import Any, Dict, List, Optional
from pydantic import BaseModel, Field


class ChoiceItem(BaseModel):
    label: str  # "A", "B", "C", ...
    text: str


class TableBlock(BaseModel):
    id: str
    headers: List[str] = Field(default_factory=list)
    rows: List[List[str]] = Field(default_factory=list)


class ImageAsset(BaseModel):
    id: str
    url: str
    page: int
    width: int
    height: int
    caption: Optional[str] = None


class QuestionAudit(BaseModel):
    verbatim_score: float = 100.0
    method: str = "native"  # "native" | "ai_vision"
    warnings: List[str] = Field(default_factory=list)


class Question(BaseModel):
    id: str
    number: int
    stem: str
    choices: List[ChoiceItem] = Field(default_factory=list)
    correct_answer: Optional[str] = None
    explanation: str = ""
    tables: List[TableBlock] = Field(default_factory=list)
    images: List[ImageAsset] = Field(default_factory=list)
    source_pages: List[int] = Field(default_factory=list)
    raw_source_text: str = ""
    audit: QuestionAudit = Field(default_factory=QuestionAudit)


class AssessmentMeta(BaseModel):
    id: str
    title: str
    filename: str
    created_at: str
    page_count: int
    question_count: int
    image_count: int
    extraction_method: str
    avg_verbatim_score: float
    is_scanned: bool = False
    warnings: List[str] = Field(default_factory=list)


class Assessment(AssessmentMeta):
    page_images: List[str] = Field(default_factory=list)
    questions: List[Question] = Field(default_factory=list)


class AttemptState(BaseModel):
    id: str
    assessment_id: str
    mode: str = "tutor"  # "tutor" | "timed" | "untimed"
    time_limit_seconds: int = 0
    elapsed_seconds: int = 0
    current_index: int = 0
    status: str = "in_progress"  # "in_progress" | "completed"
    question_order: List[str] = Field(default_factory=list)
    answers: Dict[str, str] = Field(default_factory=dict)  # question_id -> choice label
    submitted: Dict[str, bool] = Field(default_factory=dict)  # question_id -> bool (tutor mode)
    strikethroughs: Dict[str, List[str]] = Field(default_factory=dict)  # question_id -> [labels]
    flagged: Dict[str, bool] = Field(default_factory=dict)  # question_id -> bool
    notes: Dict[str, str] = Field(default_factory=dict)  # question_id -> note text
    highlights: Dict[str, List[str]] = Field(default_factory=dict)  # question_id -> highlighted substrings
    question_times: Dict[str, int] = Field(default_factory=dict)  # question_id -> seconds spent
    created_at: str = ""
    updated_at: str = ""


class CreateAttemptRequest(BaseModel):
    mode: str = "tutor"  # "tutor" | "timed" | "untimed"
    time_limit_minutes: Optional[int] = None
    randomize: bool = False


class UpdateAttemptRequest(BaseModel):
    elapsed_seconds: Optional[int] = None
    current_index: Optional[int] = None
    status: Optional[str] = None
    answers: Optional[Dict[str, str]] = None
    submitted: Optional[Dict[str, bool]] = None
    strikethroughs: Optional[Dict[str, List[str]]] = None
    flagged: Optional[Dict[str, bool]] = None
    notes: Optional[Dict[str, str]] = None
    highlights: Optional[Dict[str, List[str]]] = None
    question_times: Optional[Dict[str, int]] = None


class UpdateQuestionRequest(BaseModel):
    stem: Optional[str] = None
    choices: Optional[List[ChoiceItem]] = None
    correct_answer: Optional[str] = None
    explanation: Optional[str] = None
