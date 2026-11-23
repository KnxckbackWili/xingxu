"""有限大小的表头导入，以及所有单元格按文本导出的工作簿。"""
from datetime import date, datetime
from io import BytesIO
from zipfile import ZipFile, BadZipFile
from xml.etree.ElementTree import ParseError
from defusedxml.common import DefusedXmlException

from fastapi import HTTPException
from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from openpyxl.utils.exceptions import InvalidFileException

INVALID_EXCEL = (BadZipFile, KeyError, ValueError, OSError, TypeError, IndexError, ParseError, DefusedXmlException, InvalidFileException)
try:
    from lxml.etree import XMLSyntaxError
    INVALID_EXCEL += (XMLSyntaxError,)
except ImportError:
    pass

MAX_EXCEL_BYTES = 10 * 1024 * 1024
MAX_EXCEL_ROWS = 5000
SCHEMAS = {
    "vehicles": [("vehicle_no", "车辆编号"), ("fleet_no", "车号"), ("model", "型号"), ("config_no", "配置号"), ("commissioning_note", "调车时间记录"), ("note", "备注")],
    "vehicle-records": [("vehicle_no", "车辆编号"), ("category", "分类"), ("content", "变更内容"), ("recorded_by_name", "记录人"), ("recorded_on", "记录时间")],
    "work": [("stage", "阶段"), ("name", "工作项"), ("done", "已完成"), ("note", "备注")],
    "issues": [("description", "问题描述"), ("vehicle_no", "车辆编号"), ("is_closed", "已关闭"), ("resolution", "处理结果"), ("responsible_party", "责任方")],
    "documents": [("name", "资料名称"), ("note", "备注"), ("filenames", "已上传文件")],
    "items": [("name", "名称"), ("spec", "规格"), ("quantity", "数量"), ("unit", "单位"), ("arrived", "已到"), ("note", "备注")],
}
SHEET_NAMES = {"vehicles": "车辆", "vehicle-records": "车辆记录", "work": "工作", "issues": "问题", "documents": "资料", "items": "物品"}
LIFECYCLE = [("index", "序号"), ("project_name", "项目名称"), ("contract_no", "项目合同号"), ("model", "型号"), ("config_no", "配置号"), ("vehicle_no", "车辆编号"), ("commissioning_note", "调车时间记录"), ("fleet_no", "车号"), ("category", "分类"), ("content", "变更内容"), ("recorded_by_name", "记录人"), ("recorded_on", "记录时间")]


def as_text(value):
    if value is None:
        return ""
    if isinstance(value, bool):
        return "是" if value else "否"
    if isinstance(value, (date, datetime)):
        return f"{value.year}.{value.month}.{value.day}"
    return str(value)


def add_sheet(wb, title, columns, rows):
    ws = wb.create_sheet(title)
    ws.freeze_panes = "A2"
    ws.append([label for _, label in columns])
    for cell in ws[1]:
        cell.font = Font(name="微软雅黑", bold=True, color="FFFFFF", size=11)
        cell.fill = PatternFill("solid", fgColor="2563EB")
        cell.alignment = Alignment(vertical="center", wrap_text=True)
    ws.row_dimensions[1].height = 32
    for row in rows:
        ws.append([as_text(row.get(key)) for key, _ in columns])
        for cell in ws[ws.max_row]:
            # 显式文本类型使 =、+、-、@ 开头的数据不会变成公式。
            cell.data_type = "s"
            cell.number_format = "@"
            cell.alignment = Alignment(vertical="top", wrap_text=True)
    for i, (key, label) in enumerate(columns, 1):
        ws.column_dimensions[get_column_letter(i)].width = 44 if key in {"content", "description", "note", "filenames", "commissioning_note", "resolution"} else (24 if key in {"name", "project_name", "contract_no"} else 18)
    ws.auto_filter.ref = ws.dimensions
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    ws.page_setup.orientation = "landscape"
    ws.page_setup.paperSize = ws.PAPERSIZE_A4
    ws.page_setup.fitToWidth = 1
    ws.print_title_rows = "1:1"
    return ws


def workbook_bytes(sheets):
    wb = Workbook()
    wb.remove(wb.active)
    for title, columns, rows in sheets:
        add_sheet(wb, title, columns, rows)
    out = BytesIO()
    wb.save(out)
    return out.getvalue()


def read_workbook(data):
    if not data or len(data) > MAX_EXCEL_BYTES:
        raise HTTPException(413, "Excel 文件必须为 10 MB 以内的 .xlsx")
    try:
        with ZipFile(BytesIO(data)) as z:
            if sum(x.file_size for x in z.infolist()) > 80 * 1024 * 1024 or len(z.infolist()) > 1000:
                raise HTTPException(413, "Excel 解压内容过大")
        return load_workbook(BytesIO(data), read_only=True, data_only=False, keep_links=False)
    except INVALID_EXCEL as error:
        raise HTTPException(422, "无法读取 Excel，请使用 .xlsx 格式") from error


def _read_sheet(ws, columns, required, aliases=None):
    names = {label: key for key, label in columns}
    names.update({key: key for key, _ in columns})
    names.update(aliases or {})
    iterator = iter(ws.iter_rows())
    header = None
    header_line = 0
    # 兼容公司表格首行标题/合并单元格，前十行内寻找完整表头。
    for line, row in enumerate(iterator, 1):
        mapped = [names.get(str(c.value or "").strip()) for c in row]
        if required <= set(mapped):
            header, header_line = mapped, line
            if len([x for x in mapped if x]) != len(set(x for x in mapped if x)):
                raise HTTPException(422, "表头存在重复栏目")
            break
        if line >= 10:
            break
    if header is None:
        labels = [label for key, label in columns if key in required]
        raise HTTPException(422, "缺少必需表头：" + "、".join(labels))
    rows, errors = [], []
    for number, cells in enumerate(iterator, header_line + 1):
        if number > MAX_EXCEL_ROWS + header_line:
            raise HTTPException(413, f"每张表最多导入 {MAX_EXCEL_ROWS} 行")
        result = {}
        for key, cell in zip(header, cells):
            if key:
                if cell.data_type == "f":
                    errors.append({"row": number, "message": "不支持导入公式，请粘贴为文本后重试"})
                value = cell.value
                result[key] = value.strip() if isinstance(value, str) else value
        if not any(v is not None and v != "" for v in result.values()):
            continue
        missing = [key for key in required if result.get(key) in (None, "")]
        if missing:
            errors.append({"row": number, "message": "必填项为空：" + "、".join(missing)})
        result["_row"] = number
        rows.append(result)
    return rows, errors


def read_sheet(ws, columns, required, aliases=None):
    try:
        return _read_sheet(ws, columns, required, aliases)
    except INVALID_EXCEL as error:
        raise HTTPException(422, "Excel 内容损坏或格式无效，请重新保存为 .xlsx 后导入") from error


def read_rows(data, kind):
    if kind == "lifecycle":
        columns, required = LIFECYCLE, {"vehicle_no"}
    elif kind in SCHEMAS:
        columns = SCHEMAS[kind]
        required = {"vehicle_no"} if kind == "vehicles" else {"name"}
    else:
        raise HTTPException(404, "不支持此类 Excel 导入")
    wb = read_workbook(data)
    try:
        return read_sheet(wb.active, columns, required, {"名称": "name", "工作名称": "name", "工作项名称": "name", "资料": "name", "到了没": "arrived", "完成": "done"})
    finally:
        wb.close()


def parse_bool(value):
    if value in (None, "", False, 0, "0", "否", "未完成", "未到", "没做", "没关", "false", "False"):
        return False
    if value in (True, 1, "1", "是", "完成", "已完成", "已到", "已关", "true", "True", "✓"):
        return True
    raise ValueError("状态请填写“是”或“否”")


def parse_date(value):
    if isinstance(value, datetime):
        return value.date().isoformat()
    if isinstance(value, date):
        return value.isoformat()
    value = str(value or "").strip()
    if not value:
        return ""
    normalized = value.replace(".", "-").replace("/", "-")[:10]
    try:
        y, m, d = [int(v) for v in normalized.split("-")]
        return date(y, m, d).isoformat()
    except (ValueError, TypeError) as error:
        raise ValueError("记录时间须为有效日期，如 2026.5.23") from error
