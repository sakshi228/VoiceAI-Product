"""Pull plain text out of an uploaded call script so it can be used as the bot's persona."""
import io
import json

TEXT_TYPES = ('.txt', '.md', '.json')
ALLOWED = TEXT_TYPES + ('.pdf', '.docx')
MAX_SCRIPT_BYTES = 4 * 1024 * 1024  # same 4 MB limit as the upload screens


class ScriptError(ValueError):
    pass


def extract_text(name: str, data: bytes) -> str:
    ext = '.' + name.rsplit('.', 1)[-1].lower() if '.' in name else ''
    if ext not in ALLOWED:
        raise ScriptError(f'Use one of: {", ".join(ALLOWED)}.')
    if len(data) > MAX_SCRIPT_BYTES:
        raise ScriptError(f'The script must be {MAX_SCRIPT_BYTES // (1024 * 1024)} MB or smaller.')

    if ext in TEXT_TYPES:
        text = data.decode('utf-8-sig', errors='replace')
        if ext == '.json':
            try:  # pretty-print so the LLM reads it more easily
                text = json.dumps(json.loads(text), indent=2, ensure_ascii=False)
            except ValueError:
                pass
    elif ext == '.pdf':
        from pypdf import PdfReader
        try:
            reader = PdfReader(io.BytesIO(data))
            text = '\n\n'.join((page.extract_text() or '') for page in reader.pages)
        except Exception as e:  # noqa: BLE001 - any parser failure means "can't read it"
            raise ScriptError(f'Could not read the PDF ({e}).')
    else:  # .docx
        import docx
        try:
            doc = docx.Document(io.BytesIO(data))
        except Exception as e:  # noqa: BLE001
            raise ScriptError(f'Could not read the Word file ({e}).')
        parts = [p.text for p in doc.paragraphs]
        for table in doc.tables:
            for row in table.rows:
                parts.append(' | '.join(cell.text for cell in row.cells))
        text = '\n'.join(parts)

    text = '\n'.join(line.rstrip() for line in text.replace('\r\n', '\n').split('\n')).strip()
    if not text:
        raise ScriptError('No readable text was found in this script (a scanned PDF has no text layer).')
    return text
