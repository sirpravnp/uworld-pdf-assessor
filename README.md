# PDF → UWorld-Style Assessment Studio

Turn any exam PDF (digital or scanned) into an authentic UWorld-style practice assessment with verbatim transcription, embedded figures/lab tables, timer, USMLE Lab Values, calculator, highlighting, strikethroughs, and 1-click Source PDF verification.

## Quick Start

```bash
./start.sh
```

Then open **http://127.0.0.1:8000** in your browser.

## Answer Documents

If the answers are in a separate PDF or Word (.docx) file, add it when you import the exam, or later with **Add answer document** on an existing assessment. Answers and explanations are matched by question number. Questions without a usable answer are listed so you can check them. Works with keys (`1. B`), answer tables, and full explanation documents (`Question 1 ... Correct Answer: B`) that have selectable text. Figures in the answer document are not imported.

## GitHub Pages Site

`./export_pages.sh` encrypts everything in `data/` with a password and builds the site into `docs/`.

PDFs can also be uploaded on the site itself. They are converted in the browser by the same Python extractor (through Pyodide), encrypted with the site password, and saved only in that browser. They do not sync between devices, and clearing the browser's site data deletes them. Scanned PDFs need the local app.

## How Verbatim Transcription Works

- **Exact Local Native Mode (Default)**: Extracts native PDF text via PyMuPDF without paraphrasing or rewriting, preserves bordered lab tables via `pdfplumber`, and renders embedded figures at 220 DPI (preserving vector arrows and labels drawn over images).
- **AI Vision Mode (Optional, for Scanned PDFs)**: Supports Google Gemini (`gemini-2.5-flash`) or OpenAI (`gpt-4o`) with a strict zero-paraphrase verbatim prompt.
- **1-Click Source PDF Verification**: Every page of your uploaded PDF is rendered so you can click **Source PDF / View Source PDF Page** during review (or anytime) to compare against the original page and apply quick inline edits if needed.
