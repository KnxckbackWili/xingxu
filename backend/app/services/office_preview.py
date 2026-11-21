"""Read Office package contents locally. No macros, hyperlinks or external references are evaluated."""
from itertools import islice
import posixpath

from defusedxml.ElementTree import fromstring

MB = 1024 * 1024
W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
P = '{http://schemas.openxmlformats.org/presentationml/2006/main}'
A = '{http://schemas.openxmlformats.org/drawingml/2006/main}'
REL = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id'
REL_ENTRY = '{http://schemas.openxmlformats.org/package/2006/relationships}Relationship'
OT = '{urn:oasis:names:tc:opendocument:xmlns:text:1.0}'
OD = '{urn:oasis:names:tc:opendocument:xmlns:drawing:1.0}'
TABLE = '{urn:oasis:names:tc:opendocument:xmlns:table:1.0}'


class Package:
    def __init__(self, archive):
        self.archive = archive
        self.remaining = 24 * MB

    def xml(self, name):
        entry = self.archive.getinfo(name)
        if entry.file_size > min(5 * MB, self.remaining):
            raise ValueError('XML preview limit')
        self.remaining -= entry.file_size
        return fromstring(self.archive.read(entry), forbid_dtd=True)

    def related(self, part, reltype):
        folder, filename = posixpath.split(part)
        rels = self.xml(posixpath.join(folder, '_rels', filename + '.rels'))
        result = {}
        for rel in rels.iter(REL_ENTRY):
            if rel.get('TargetMode', 'Internal') != 'Internal' or not rel.get('Type', '').endswith('/' + reltype):
                continue
            target = rel.get('Target', '')
            member = posixpath.normpath(posixpath.join(folder, target)).lstrip('/')
            if not member.startswith('../'):
                result[rel.get('Id')] = member
        return result


def paragraphs(xml, namespace):
    for p in xml.iter(namespace + 'p'):
        runs = []
        for e in p.iter():
            if e.tag == namespace + 't':
                runs.append(e.text or '')
            elif e.tag == namespace + 'tab':
                runs.append('\t')
            elif e.tag in (namespace + 'br', namespace + 'cr'):
                runs.append('\n')
        if runs:
            yield ''.join(runs)


def _presentations(pkg, result):
    part = 'ppt/presentation.xml'
    rels = pkg.related(part, 'slide')
    for number, slide in enumerate(pkg.xml(part).iter(P + 'sldId'), 1):
        if result.full():
            result.truncated = True
            break
        member = rels.get(slide.get(REL))
        if member:
            result.add(f'第 {number} 页', 'lines', paragraphs(pkg.xml(member), A), 250)


def _spreadsheets(pkg, result):
    # openpyxl handles date/number formats. Read-only mode streams worksheet rows
    # and opens neither macros nor linked workbooks. Bound eager metadata first.
    from openpyxl import load_workbook
    entries = [i for i in pkg.archive.infolist() if i.filename.lower().endswith(('.xml', '.rels'))]
    if any(i.file_size > 10 * MB for i in entries) or sum(i.file_size for i in entries) > 24 * MB:
        raise ValueError('workbook XML preview limit')
    wb = load_workbook(pkg.archive.fp, read_only=True, data_only=True, keep_links=False)
    try:
        for ws in wb.worksheets:
            if result.full():
                result.truncated = True
                break
            if (ws.max_row or 0) > 120 or (ws.max_column or 0) > 24:
                result.truncated = True
            # Dimensionless streaming sheets need an extra row/column to detect clipping.
            # Supplying max_row would make openpyxl synthesize blank rows up to that limit.
            width = min(ws.max_column or 25, 25)
            rows = []
            for values in islice(ws.iter_rows(max_col=width, values_only=True), 121):
                row = list(values)
                while row and row[-1] in (None, ''):
                    row.pop()
                rows.append(row)
            if len(rows) > 120:
                result.truncated = True
                rows.pop()
            while rows and not rows[-1]:
                rows.pop()
            result.add(ws.title, 'rows', rows, 120)
    finally:
        wb.close()


def _odf_paragraphs(node):
    for line in node.iter():
        if line.tag in (OT+'p', OT+'h'):
            yield ''.join(line.itertext())


def _odf_rows(table, result):
    for row in table.iter(TABLE+'table-row'):
        cells = []
        for cell in row:
            if cell.tag not in (TABLE+'table-cell', TABLE+'covered-table-cell'):
                continue
            repeat = int(cell.get(TABLE+'number-columns-repeated', 1))
            space = 24 - len(cells)
            if repeat > space:
                result.truncated = True
            cells.extend(['\n'.join(_odf_paragraphs(cell))] * max(0, min(repeat, space)))
            if len(cells) >= 24:
                break
        repeat = int(row.get(TABLE+'number-rows-repeated', 1))
        for _ in range(max(0, min(repeat, 121))):
            yield cells


def office_sections(suffix, archive, result):
    package = Package(archive)
    if suffix.startswith('.doc'):
        result.add('正文', 'lines', paragraphs(package.xml('word/document.xml'), W), 1000)
        return 'document'
    if suffix.startswith('.ppt'):
        _presentations(package, result)
        return 'slides'
    if suffix.startswith('.xls'):
        _spreadsheets(package, result)
        return 'spreadsheet'
    xml = package.xml('content.xml')
    if suffix == '.odt':
        result.add('正文', 'lines', _odf_paragraphs(xml), 1000)
        return 'document'
    if suffix == '.odp':
        for number, slide in enumerate(xml.iter(OD + 'page'), 1):
            result.add(f'第 {number} 页', 'lines', _odf_paragraphs(slide), 250)
        return 'slides'
    for tab in xml.iter(TABLE + 'table'):
        result.add(tab.get(TABLE+'name', '工作表'), 'rows', _odf_rows(tab, result), 120)
    return 'spreadsheet'
