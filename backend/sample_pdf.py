from __future__ import annotations

import io
import math
from pathlib import Path

import fitz  # PyMuPDF
from PIL import Image, ImageDraw


def _create_ecg_figure_png() -> bytes:
    """Create a crisp synthetic ECG rhythm strip PNG (ST-segment elevation in leads II, III, aVF)."""
    w, h = 760, 220
    img = Image.new("RGB", (w, h), (255, 248, 248))
    draw = ImageDraw.Draw(img)

    # Draw standard ECG grid (light pink small squares, darker pink large squares)
    for x in range(0, w, 10):
        color = (235, 180, 180) if x % 50 == 0 else (248, 225, 225)
        draw.line([(x, 0), (x, h)], fill=color, width=1)
    for y in range(0, h, 10):
        color = (235, 180, 180) if y % 50 == 0 else (248, 225, 225)
        draw.line([(0, y), (w, y)], fill=color, width=1)

    # Label
    draw.rectangle([(8, 8), (135, 32)], fill=(255, 255, 255), outline=(180, 180, 180))
    draw.text((14, 14), "Lead II  25 mm/s", fill=(30, 30, 30))

    # Draw synthetic ECG waveform with prominent ST elevation ("tombstone" morphology)
    baseline = 135
    pts = []
    cycle = 170
    for x in range(20, w - 20):
        t = (x - 20) % cycle
        y = baseline
        if 15 <= t < 32:  # P wave
            y -= int(12 * math.sin(math.pi * (t - 15) / 17.0))
        elif 44 <= t < 48:  # Q wave
            y += 10
        elif 48 <= t < 54:  # R wave up
            y -= int(72 * (t - 48) / 6.0)
        elif 54 <= t < 60:  # R wave down to elevated J-point
            y -= int(72 - 42 * (t - 54) / 6.0)
        elif 60 <= t < 96:  # Convex ST elevation merging into T wave
            y -= int(30 + 18 * math.sin(math.pi * (t - 60) / 36.0))
        elif 96 <= t < 118:  # T wave descent
            y -= int(30 * (1.0 - (t - 96) / 22.0))
        pts.append((x, y))

    draw.line(pts, fill=(15, 23, 42), width=2)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def generate_sample_usmle_pdf(output_path: Path) -> Path:
    """
    Generate a realistic 3-question USMLE-style PDF containing:
    - Clinical vignettes with exact vital signs and lab values
    - A bordered laboratory table
    - An embedded ECG figure image
    - Multiple-choice options (A-E)
    - A trailing Answer Key & Explanations section
    """
    doc = fitz.open()

    # --- Page 1: Questions 1 & 2 ---
    p1 = doc.new_page(width=612, height=792)
    p1.insert_text((50, 48), "USMLE Step 2 CK — Sample Practice Block", fontsize=14, fontname="helv")
    p1.draw_line((50, 56), (562, 56), color=(0.2, 0.3, 0.5), width=1.2)

    q1_text = (
        "1. A 62-year-old man comes to the emergency department because of substernal chest pressure "
        "radiating to his jaw for the past 90 minutes. He is diaphoretic and nauseated. He has a "
        "15-year history of hypertension and hyperlipidemia. Blood pressure is 92/58 mm Hg, pulse is "
        "54/min, and respirations are 20/min. Physical examination shows jugular venous distention "
        "and clear lung fields bilaterally. An ECG strip from lead II is shown below."
    )
    p1.insert_textbox(fitz.Rect(50, 70, 562, 165), q1_text, fontsize=10.5, fontname="helv")

    # Insert ECG image
    ecg_bytes = _create_ecg_figure_png()
    p1.insert_image(fitz.Rect(75, 172, 535, 300), stream=ecg_bytes)

    q1_prompt = "Which of the following medications is contraindicated in the immediate management of this patient?"
    p1.insert_textbox(fitz.Rect(50, 308, 562, 336), q1_prompt, fontsize=10.5, fontname="helv")

    q1_choices = (
        "A. Aspirin\n"
        "B. Clopidogrel\n"
        "C. Nitroglycerin\n"
        "D. Unfractionated heparin\n"
        "E. Atorvastatin"
    )
    p1.insert_textbox(fitz.Rect(65, 342, 562, 430), q1_choices, fontsize=10.5, fontname="helv")

    # --- Page 2: Question 2 (with structured lab table) ---
    p2_q2 = doc.new_page(width=612, height=792)
    q2_text = (
        "2. A 24-year-old woman with type 1 diabetes mellitus is brought to the emergency department "
        "because of abdominal pain, vomiting, and confusion for 12 hours. She ran out of insulin "
        "2 days ago. Temperature is 37.2°C (99.0°F), blood pressure is 98/60 mm Hg, pulse is 118/min, "
        "and respirations are 28/min and deep. Serum laboratory studies show:"
    )
    p2_q2.insert_textbox(fitz.Rect(50, 55, 562, 145), q2_text, fontsize=10.5, fontname="helv")

    # Draw a crisp bordered 2-column lab table
    rows = [
        ("Laboratory Test", "Result"),
        ("Sodium", "131 mEq/L"),
        ("Potassium", "5.3 mEq/L"),
        ("Chloride", "95 mEq/L"),
        ("Bicarbonate", "10 mEq/L"),
        ("Glucose", "540 mg/dL"),
        ("Arterial pH", "7.14"),
    ]
    tx, ty = 90, 155
    col_w = [210, 170]
    row_h = 20
    for r_idx, (c1, c2) in enumerate(rows):
        y0 = ty + r_idx * row_h
        y1 = y0 + row_h
        fill = (0.91, 0.93, 0.97) if r_idx == 0 else None
        p2_q2.draw_rect(fitz.Rect(tx, y0, tx + col_w[0], y1), color=(0.3, 0.3, 0.3), fill=fill, width=0.6)
        p2_q2.draw_rect(fitz.Rect(tx + col_w[0], y0, tx + col_w[0] + col_w[1], y1), color=(0.3, 0.3, 0.3), fill=fill, width=0.6)
        p2_q2.insert_text((tx + 8, y0 + 14), c1, fontsize=9.5, fontname="helv")
        p2_q2.insert_text((tx + col_w[0] + 8, y0 + 14), c2, fontsize=9.5, fontname="helv")

    q2_after = (
        "After initiating intravenous 0.9% saline and regular insulin infusion, which of the following "
        "electrolyte abnormalities is most likely to develop if not carefully monitored?\n\n"
        "A. Hypercalcemia\n"
        "B. Hypernatremia\n"
        "C. Hypokalemia\n"
        "D. Hypermagnesemia\n"
        "E. Hyperphosphatemia"
    )
    p2_q2.insert_textbox(fitz.Rect(50, 315, 562, 500), q2_after, fontsize=10.5, fontname="helv")

    # --- Page 3: Question 3 + Answer Key ---
    p2 = doc.new_page(width=612, height=792)
    q3_text = (
        "3. A 48-year-old woman comes to the physician for a 3-month history of progressive fatigue, "
        "cold intolerance, constipation, and a 6-kg (13.2-lb) weight gain. Physical examination shows "
        "dry skin, periorbital edema, and delayed relaxation of the Achilles tendon reflex. Serum TSH "
        "is 24.6 µU/mL and free T4 is 0.4 ng/dL. Which of the following is the most likely underlying "
        "mechanism of this patient's condition?\n\n"
        "A. Autoimmune destruction of thyroid follicles mediated by T lymphocytes\n"
        "B. Activating mutation of the TSH receptor\n"
        "C. Pituitary adenoma secreting thyroid-stimulating hormone\n"
        "D. Viral-induced subacute granulomatous thyroiditis\n"
        "E. Iodine-induced inhibition of thyroid hormone organification"
    )
    p2.insert_textbox(fitz.Rect(50, 55, 562, 260), q3_text, fontsize=10.5, fontname="helv")

    p2.draw_line((50, 280), (562, 280), color=(0.5, 0.5, 0.5), width=0.8)
    p2.insert_text((50, 305), "Answer Key", fontsize=13, fontname="helv")

    key_text = (
        "1. C. This patient presents with an inferior wall ST-elevation myocardial infarction (STEMI) "
        "with right ventricular involvement (hypotension, bradycardia, jugular venous distention, "
        "and clear lung fields). Right ventricular infarction is preload-dependent; venodilators such "
        "as nitroglycerin can precipitate severe hypotension and are contraindicated. Management "
        "focuses on intravenous fluid resuscitation, antiplatelet therapy (aspirin, P2Y12 inhibitor), "
        "anticoagulation, and urgent revascularization.\n\n"
        "2. C. Although the initial serum potassium is elevated (5.3 mEq/L) due to extracellular shift "
        "from acidosis and insulin deficiency, patients with diabetic ketoacidosis have a significant "
        "total-body potassium deficit. Administration of intravenous insulin drives potassium back "
        "into cells, which can rapidly cause life-threatening hypokalemia if potassium is not "
        "monitored and repleted once serum levels fall below 5.3 mEq/L.\n\n"
        "3. A. Elevated TSH with low free T4 indicates primary hypothyroidism. In iodine-sufficient "
        "regions, the most common cause is Hashimoto (chronic lymphocytic) thyroiditis, characterized "
        "by autoimmune T-cell-mediated destruction of thyroid follicles and anti-thyroid peroxidase "
        "(anti-TPO) antibodies."
    )
    p2.insert_textbox(fitz.Rect(50, 322, 562, 740), key_text, fontsize=10, fontname="helv")

    output_path.parent.mkdir(parents=True, exist_ok=True)
    doc.save(str(output_path))
    doc.close()
    return output_path
