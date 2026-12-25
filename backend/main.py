from __future__ import annotations

import random
import tempfile
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from .answer_key import apply_answers, match_answers, parse_answer_document
from .extractor import extract_pdf_assessment
from .models import (
    Assessment,
    AttemptState,
    CreateAttemptRequest,
    UpdateAttemptRequest,
    UpdateQuestionRequest,
)
from .sample_pdf import generate_sample_usmle_pdf
from .storage import FileStorage

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DATA_ROOT = PROJECT_ROOT / "data"
FRONTEND_DIST = PROJECT_ROOT / "frontend" / "dist"

storage = FileStorage(DATA_ROOT)

app = FastAPI(title="UWorld-Style PDF Assessment API", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Serve extracted figures & rendered source PDF pages
app.mount("/media", StaticFiles(directory=str(storage.media_dir)), name="media")


@app.get("/api/health")
def health():
    return {"status": "ok"}


@app.get("/api/assessments")
def list_assessments():
    assessments = storage.list_assessments()
    attempts = storage.list_attempts()
    attempts_by_aid = {}
    for att in attempts:
        attempts_by_aid.setdefault(att.assessment_id, []).append(att)

    result = []
    for meta in assessments:
        aid_attempts = attempts_by_aid.get(meta.id, [])
        result.append({
            **meta.model_dump(),
            "attempt_count": len(aid_attempts),
            "latest_attempt": aid_attempts[0].model_dump() if aid_attempts else None,
        })
    return result


async def _with_answers(assessment: Assessment, answers_file: UploadFile) -> tuple[Assessment, str]:
    if not (answers_file.filename or "").lower().endswith((".pdf", ".docx", ".doc")):
        raise ValueError("The answer document must be a PDF or Word (.docx) file.")
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "answers"
        path.write_bytes(await answers_file.read())
        answers = parse_answer_document(path)
    data = assessment.model_dump()
    matched = match_answers(data["questions"], answers)
    return Assessment.model_validate(apply_answers(data, matched)), matched["summary"]


@app.post("/api/assessments/upload", response_model=Assessment)
async def upload_pdf(
    file: UploadFile = File(...),
    answers_file: Optional[UploadFile] = File(default=None),
    title: Optional[str] = Form(default=None),
    extraction_mode: str = Form(default="auto"),
    api_key: Optional[str] = Form(default=None),
):
    if not file.filename or not file.filename.lower().endswith(".pdf"):
        raise HTTPException(status_code=400, detail="Please upload a valid .pdf file.")

    upload_id = uuid.uuid4().hex[:10]
    pdf_path = storage.uploads_dir / f"{upload_id}_{Path(file.filename).name}"
    content = await file.read()
    if not content:
        raise HTTPException(status_code=400, detail="Uploaded PDF is empty.")
    pdf_path.write_bytes(content)

    try:
        assessment = await extract_pdf_assessment(
            pdf_path=pdf_path,
            original_filename=file.filename,
            title=title,
            media_root=storage.media_dir,
            extraction_mode=extraction_mode,
            api_key=(api_key or "").strip() or None,
        )
        if answers_file is not None:
            assessment, _summary = await _with_answers(assessment, answers_file)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"PDF extraction failed: {exc}")

    storage.save_assessment(assessment)
    return assessment


@app.post("/api/assessments/sample", response_model=Assessment)
async def create_sample_assessment():
    sample_path = storage.uploads_dir / f"sample_usmle_{uuid.uuid4().hex[:6]}.pdf"
    generate_sample_usmle_pdf(sample_path)
    assessment = await extract_pdf_assessment(
        pdf_path=sample_path,
        original_filename="Sample_USMLE_Step2_Block.pdf",
        title="Sample USMLE Step 2 CK Block (3 Qs)",
        media_root=storage.media_dir,
        extraction_mode="native",
    )
    storage.save_assessment(assessment)
    return assessment


@app.get("/api/assessments/{assessment_id}", response_model=Assessment)
def get_assessment(assessment_id: str):
    assessment = storage.get_assessment(assessment_id)
    if not assessment:
        raise HTTPException(status_code=404, detail="Assessment not found.")
    return assessment


@app.post("/api/assessments/{assessment_id}/answers")
async def add_answers(assessment_id: str, file: UploadFile = File(...)):
    assessment = storage.get_assessment(assessment_id)
    if not assessment:
        raise HTTPException(status_code=404, detail="Assessment not found.")
    try:
        updated, summary = await _with_answers(assessment, file)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Answer document could not be read: {exc}")
    storage.save_assessment(updated)
    return {"summary": summary}


@app.patch("/api/assessments/{assessment_id}/questions/{question_id}", response_model=Assessment)
def update_question(assessment_id: str, question_id: str, payload: UpdateQuestionRequest):
    assessment = storage.get_assessment(assessment_id)
    if not assessment:
        raise HTTPException(status_code=404, detail="Assessment not found.")

    found = False
    for q in assessment.questions:
        if q.id == question_id:
            if payload.stem is not None:
                q.stem = payload.stem
            if payload.choices is not None:
                q.choices = payload.choices
            if payload.correct_answer is not None:
                q.correct_answer = payload.correct_answer.strip().upper()[:1] or None
            if payload.explanation is not None:
                q.explanation = payload.explanation
            found = True
            break

    if not found:
        raise HTTPException(status_code=404, detail="Question not found.")

    storage.save_assessment(assessment)
    return assessment


@app.delete("/api/assessments/{assessment_id}")
def delete_assessment(assessment_id: str):
    ok = storage.delete_assessment(assessment_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Assessment not found.")
    return {"deleted": True}


@app.get("/api/assessments/{assessment_id}/attempts")
def list_assessment_attempts(assessment_id: str):
    return [a.model_dump() for a in storage.list_attempts(assessment_id)]


@app.post("/api/assessments/{assessment_id}/attempts", response_model=AttemptState)
def create_attempt(assessment_id: str, req: CreateAttemptRequest):
    assessment = storage.get_assessment(assessment_id)
    if not assessment:
        raise HTTPException(status_code=404, detail="Assessment not found.")

    q_ids = [q.id for q in assessment.questions]
    if req.randomize:
        random.shuffle(q_ids)

    # Default UWorld timing: 90 seconds per question if timed mode and no custom limit provided
    if req.mode == "timed":
        if req.time_limit_minutes and req.time_limit_minutes > 0:
            time_limit_seconds = int(req.time_limit_minutes * 60)
        else:
            time_limit_seconds = max(60, len(q_ids) * 90)
    else:
        time_limit_seconds = 0

    now = datetime.now(timezone.utc).isoformat()
    attempt = AttemptState(
        id=uuid.uuid4().hex[:12],
        assessment_id=assessment_id,
        mode=req.mode,
        time_limit_seconds=time_limit_seconds,
        elapsed_seconds=0,
        current_index=0,
        status="in_progress",
        question_order=q_ids,
        created_at=now,
        updated_at=now,
    )
    storage.save_attempt(attempt)
    return attempt


@app.get("/api/attempts/{attempt_id}", response_model=AttemptState)
def get_attempt(attempt_id: str):
    attempt = storage.get_attempt(attempt_id)
    if not attempt:
        raise HTTPException(status_code=404, detail="Attempt not found.")
    return attempt


@app.patch("/api/attempts/{attempt_id}", response_model=AttemptState)
def update_attempt(attempt_id: str, req: UpdateAttemptRequest):
    attempt = storage.get_attempt(attempt_id)
    if not attempt:
        raise HTTPException(status_code=404, detail="Attempt not found.")

    update_data = req.model_dump(exclude_none=True)
    for k, v in update_data.items():
        setattr(attempt, k, v)
    attempt.updated_at = datetime.now(timezone.utc).isoformat()
    storage.save_attempt(attempt)
    return attempt


# Serve built frontend SPA when available
if FRONTEND_DIST.exists():
    assets_dir = FRONTEND_DIST / "assets"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

    @app.get("/{full_path:path}")
    def serve_spa(full_path: str):
        target = FRONTEND_DIST / full_path
        if full_path and target.exists() and target.is_file():
            return FileResponse(str(target))
        return FileResponse(str(FRONTEND_DIST / "index.html"))
