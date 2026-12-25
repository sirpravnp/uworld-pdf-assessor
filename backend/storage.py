from __future__ import annotations

import json
import shutil
from pathlib import Path
from typing import List, Optional

from .models import Assessment, AssessmentMeta, AttemptState


class FileStorage:
    def __init__(self, data_root: Path):
        self.data_root = data_root
        self.assessments_dir = data_root / "assessments"
        self.attempts_dir = data_root / "attempts"
        self.media_dir = data_root / "media"
        self.uploads_dir = data_root / "uploads"

        for d in (self.assessments_dir, self.attempts_dir, self.media_dir, self.uploads_dir):
            d.mkdir(parents=True, exist_ok=True)

    # --- Assessments ---
    def save_assessment(self, assessment: Assessment) -> None:
        path = self.assessments_dir / f"{assessment.id}.json"
        path.write_text(assessment.model_dump_json(indent=2), encoding="utf-8")

    def get_assessment(self, assessment_id: str) -> Optional[Assessment]:
        path = self.assessments_dir / f"{assessment_id}.json"
        if not path.exists():
            return None
        return Assessment.model_validate_json(path.read_text(encoding="utf-8"))

    def list_assessments(self) -> List[AssessmentMeta]:
        items: List[AssessmentMeta] = []
        for path in sorted(self.assessments_dir.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True):
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
                items.append(AssessmentMeta.model_validate(data))
            except Exception:
                continue
        return items

    def delete_assessment(self, assessment_id: str) -> bool:
        path = self.assessments_dir / f"{assessment_id}.json"
        if not path.exists():
            return False
        path.unlink(missing_ok=True)
        # Clean media and attempts
        media_sub = self.media_dir / assessment_id
        if media_sub.exists():
            shutil.rmtree(media_sub, ignore_errors=True)
        for att_path in self.attempts_dir.glob("*.json"):
            try:
                att = AttemptState.model_validate_json(att_path.read_text(encoding="utf-8"))
                if att.assessment_id == assessment_id:
                    att_path.unlink(missing_ok=True)
            except Exception:
                continue
        return True

    # --- Attempts ---
    def save_attempt(self, attempt: AttemptState) -> None:
        path = self.attempts_dir / f"{attempt.id}.json"
        path.write_text(attempt.model_dump_json(indent=2), encoding="utf-8")

    def get_attempt(self, attempt_id: str) -> Optional[AttemptState]:
        path = self.attempts_dir / f"{attempt_id}.json"
        if not path.exists():
            return None
        return AttemptState.model_validate_json(path.read_text(encoding="utf-8"))

    def list_attempts(self, assessment_id: Optional[str] = None) -> List[AttemptState]:
        items: List[AttemptState] = []
        for path in sorted(self.attempts_dir.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True):
            try:
                att = AttemptState.model_validate_json(path.read_text(encoding="utf-8"))
                if assessment_id is None or att.assessment_id == assessment_id:
                    items.append(att)
            except Exception:
                continue
        return items
