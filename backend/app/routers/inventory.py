"""Site item receipts, loans and destinations with an append-only stock ledger."""
from datetime import date
from decimal import Decimal
from itertools import batched
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy.orm import Session

from app.db import get_db
from app.deps import get_current_user, permission, recheck_user
from app.models import Item, ItemMovement, User
from app.records import add_log, client_id, commit, json_value, project_or_404, serialize, touch_project
from app.services.excel_io import MAX_EXCEL_ROWS, workbook_bytes
from app.services.item_stock import ARRIVAL_RECEIPT, backfill_receipt_id, quantity_decimal, receive_arrival, record_movement
from app.time_utils import utcnow
from app.routers.excel import xlsx_response

router = APIRouter(prefix='/api', tags=['现场物品流转'])
MOVEMENT_LABELS = {ARRIVAL_RECEIPT: '到齐入库', 'receive': '入库', 'borrow': '借出', 'return': '归还', 'issue': '领用',
                   'transfer': '转移', 'consume': '消耗', 'return_owner': '退还', 'adjust': '盘点调整'}
EPSILON = Decimal('0.000000001')


class ItemSelection(BaseModel, extra='forbid'):
    id: UUID
    updated_at: str = Field(min_length=1, max_length=40)


class ItemSelectionBatch(BaseModel, extra='forbid'):
    items: list[ItemSelection] = Field(min_length=1, max_length=MAX_EXCEL_ROWS)


@router.post('/projects/{project_id}/items/batch-delete')
@permission('authenticated')
def delete_items(project_id: str, body: ItemSelectionBatch,
                 db: Session = Depends(get_db), user=Depends(get_current_user)):
    project = project_or_404(db, project_id, lock=True)
    recheck_user(db, user)
    versions = {str(item.id): item.updated_at for item in body.items}
    if len(versions) != len(body.items):
        raise HTTPException(422, '所选物品不能重复')
    active = []
    has_movements = db.query(ItemMovement.id).filter(
        ItemMovement.item_id == Item.id, ItemMovement.movement_type != ARRIVAL_RECEIPT,
    ).exists()
    for ids in batched(versions, 500):
        rows = db.query(Item, has_movements).filter(Item.project_id == project_id, Item.id.in_(ids)).all()
        if len(rows) != len(ids):
            raise HTTPException(404, '所选物品中有记录不存在或不属于本项目，请刷新后重新选择')
        for row, has_history in rows:
            if row.deleted_at:
                continue
            if has_history:
                raise HTTPException(409, f'「{row.name}」已有流转记录，请取消勾选后再批量删除')
            if json_value(row.updated_at) != versions[row.id]:
                raise HTTPException(409, f'「{row.name}」已发生变化，请重新核对要删除的物品')
            active.append(row)
    if active:
        deleted_at = utcnow()
        for row in active:
            row.deleted_at = deleted_at
            add_log(db, user, project_id, 'items', row, 'delete')
        touch_project(db, project)
    commit(db)
    return {'affected': len(active), 'rev': project.rev}


@router.post('/projects/{project_id}/items/batch-arrival-receipt')
@permission('authenticated')
def backfill_arrivals(project_id: str, body: ItemSelectionBatch,
                      db: Session = Depends(get_db), user=Depends(get_current_user)):
    project = project_or_404(db, project_id, lock=True)
    recheck_user(db, user)
    versions = {str(item.id): item.updated_at for item in body.items}
    if len(versions) != len(body.items):
        raise HTTPException(422, '所选物品不能重复')
    pending = []
    for ids in batched(versions, 500):
        rows = db.query(Item).filter(Item.project_id == project_id, Item.id.in_(ids)).all()
        if len(rows) != len(ids):
            raise HTTPException(404, '所选物品中有记录不存在或不属于本项目')
        recorded = set()
        completed = set()
        for item_id, movement_id, movement_type in db.query(
            ItemMovement.item_id, ItemMovement.id, ItemMovement.movement_type,
        ).filter(ItemMovement.item_id.in_(ids)):
            recorded.add(item_id)
            if movement_type == ARRIVAL_RECEIPT:
                completed.add(movement_id)
        for item in rows:
            version = versions[item.id]
            receipt_id = backfill_receipt_id(item.id, version)
            if receipt_id in completed:
                continue
            if (item.deleted_at or not item.arrived or item.quantity <= 0 or item.stock_quantity
                    or item.borrowed_quantity or item.id in recorded or version != json_value(item.updated_at)):
                raise HTTPException(409, f'「{item.name}」已变化，请刷新后重新核对要补入库的物品')
            pending.append((item, receipt_id))
    for item, receipt_id in pending:
        receive_arrival(db, user, item, no_history=True, identifier=receipt_id)
    if pending:
        touch_project(db, project)
    commit(db)
    return {'affected': len(pending), 'rev': project.rev}


class MovementBody(BaseModel):
    model_config = ConfigDict(extra='forbid', allow_inf_nan=False, str_strip_whitespace=True)
    id: str | None = None
    movement_type: Literal['receive', 'borrow', 'return', 'issue', 'transfer', 'consume', 'return_owner', 'adjust']
    quantity: float = Field(default=0, ge=0, le=1_000_000_000)
    quantity_after: float | None = Field(default=None, ge=0, le=1_000_000_000)
    expected_stock_quantity: float | None = Field(default=None, ge=0, le=1_000_000_000)
    loan_id: str | None = None
    from_location: str = Field(default='', max_length=200)
    to_location: str = Field(default='', max_length=200)
    handler: str = Field(default='', max_length=200)
    occurred_on: date | None = None
    note: str = Field(default='', max_length=10000)

    @field_validator('quantity', 'quantity_after', 'expected_stock_quantity', mode='before')
    @classmethod
    def numeric_quantity(cls, value):
        if value is not None and (isinstance(value, bool) or not isinstance(value, (int, float))):
            raise ValueError('数量必须是数值')
        return value


def _item(db, project_id, item_id):
    item = db.get(Item, item_id, populate_existing=True)
    if not item or item.project_id != project_id or item.deleted_at:
        raise HTTPException(404, '物品不存在或已删除')
    return item


def movement_snapshot(db, project_id, item_ids=None):
    """Use the same project snapshot revision for stock, outstanding loans and history."""
    query = db.query(ItemMovement).join(Item, Item.id == ItemMovement.item_id).filter(
        ItemMovement.project_id == project_id, Item.deleted_at.is_(None))
    if item_ids is not None:
        query = query.filter(ItemMovement.item_id.in_(item_ids))
    rows = query.order_by(ItemMovement.created_at.desc(), ItemMovement.id.desc()).all()
    returned = {}
    for row in rows:
        if row.movement_type == 'return' and row.loan_id:
            returned[row.loan_id] = returned.get(row.loan_id, Decimal(0)) + quantity_decimal(row.quantity)
    result = []
    for row in rows:
        data = serialize(row)
        if row.movement_type == 'borrow':
            amount = returned.get(row.id, Decimal(0))
            data.update(returned_quantity=float(amount), outstanding_quantity=max(0.0, float(quantity_decimal(row.quantity) - amount)))
        result.append(data)
    return result


@router.get('/projects/{project_id}/items/{item_id}/movements')
@permission('authenticated')
def list_movements(project_id: str, item_id: str, db: Session = Depends(get_db), user=Depends(get_current_user)):
    project_or_404(db, project_id)
    _item(db, project_id, item_id)
    rows = movement_snapshot(db, project_id, [item_id])
    names = {person.id: person.display_name for person in db.query(User).all()}
    for row in rows:
        row['created_by_name'] = names.get(row['created_by'], '历史成员')
    return rows


def _same_retry(prior, body):
    if prior.movement_type != body.movement_type or prior.loan_id != body.loan_id:
        return False
    if body.movement_type == 'adjust':
        if prior.balance_after != body.quantity_after:
            return False
    elif prior.quantity != body.quantity:
        return False
    for field in ('from_location', 'to_location', 'handler', 'note'):
        # Blank locations/handler are filled from stock or the referenced loan.
        supplied = getattr(body, field)
        if field in body.model_fields_set and (supplied or field == 'note') and getattr(prior, field) != supplied:
            return False
    return not body.occurred_on or prior.occurred_on == body.occurred_on.isoformat()


@router.post('/projects/{project_id}/items/{item_id}/movements', status_code=201)
@permission('authenticated')
def create_movement(project_id: str, item_id: str, body: MovementBody,
                    db: Session = Depends(get_db), user=Depends(get_current_user)):
    project = project_or_404(db, project_id, lock=True)
    recheck_user(db, user)
    item = _item(db, project_id, item_id)
    identifier = client_id(body.id)
    if body.expected_stock_quantity is not None and body.movement_type != 'adjust':
        raise HTTPException(422, '只有盘点调整可以填写现场库存原值')
    if body.loan_id:
        body.loan_id = client_id(body.loan_id)
    prior = db.get(ItemMovement, identifier)
    if prior:
        if prior.project_id != project_id or prior.item_id != item_id or not _same_retry(prior, body):
            raise HTTPException(409, '这个流水编号已有其他内容，请刷新后核对原记录')
        return {'item': serialize(item), 'movement': serialize(prior), 'accepted': False, 'rev': project.rev}
    kind = body.movement_type
    quantity = quantity_decimal(body.quantity)
    before, borrowed = quantity_decimal(item.stock_quantity), quantity_decimal(item.borrowed_quantity)
    after, borrowed_after = before, borrowed
    source, destination, handler = body.from_location, body.to_location, body.handler
    if kind != 'adjust' and quantity <= 0:
        raise HTTPException(422, '流转数量必须大于零')
    if kind != 'adjust' and body.quantity_after is not None:
        raise HTTPException(422, '只有盘点调整可以填写调整后库存')
    if kind != 'return' and body.loan_id:
        raise HTTPException(422, '只有归还可以关联借出记录')
    if kind in {'borrow', 'issue', 'return_owner'} and (not handler or not destination):
        raise HTTPException(422, '请填写借用或领用人，以及物品去向')
    if kind == 'return':
        if not body.loan_id:
            raise HTTPException(422, '请先选择要归还的借出记录')
        loan = db.get(ItemMovement, body.loan_id)
        if not loan or loan.item_id != item_id or loan.project_id != project_id or loan.movement_type != 'borrow':
            raise HTTPException(422, '关联的借出记录不存在或不属于此物品')
        returns = db.query(ItemMovement.quantity).filter_by(loan_id=loan.id, movement_type='return').all()
        outstanding = quantity_decimal(loan.quantity) - sum((quantity_decimal(row.quantity) for row in returns), Decimal(0))
        if quantity > outstanding + EPSILON:
            raise HTTPException(422, f'这笔借出尚有 {float(outstanding):g}{item.unit} 未归还')
        source = source or loan.to_location
        handler = handler or loan.handler
        borrowed_after = max(Decimal(0), borrowed - quantity)
    if kind in {'receive', 'return'}:
        destination = destination or item.location
        if before > 0 and item.location and destination != item.location:
            raise HTTPException(422, '剩余库存与入库地点不同，请先登记全部转移或另建一条物品')
        after = before + quantity
    elif kind in {'borrow', 'issue', 'consume', 'return_owner'}:
        if quantity > before + EPSILON:
            raise HTTPException(422, f'现场库存仅有 {float(before):g}{item.unit}，请核对数量')
        source = source or item.location
        after = max(Decimal(0), before - quantity)
        if kind == 'borrow':
            borrowed_after = borrowed + quantity
    elif kind == 'transfer':
        if not destination:
            raise HTTPException(422, '请填写转移后的现场位置')
        if abs(quantity - before) > EPSILON:
            raise HTTPException(422, '位置转移需填写全部现场库存；部分转移请另建物品台账')
        source = source or item.location
    elif kind == 'adjust':
        if body.quantity_after is None or not body.note:
            raise HTTPException(422, '盘点调整须填写调整后库存和调整原因')
        if body.expected_stock_quantity is not None and quantity_decimal(body.expected_stock_quantity) != before:
            last_editor = db.query(User.display_name).join(ItemMovement, ItemMovement.created_by == User.id).filter(
                ItemMovement.item_id == item.id, ItemMovement.movement_type != 'transfer', ItemMovement.quantity > 0,
            ).order_by(ItemMovement.created_at.desc(), ItemMovement.id.desc()).limit(1).scalar()
            raise HTTPException(409, {'field': 'stock_quantity', 'current': float(before),
                                      'changed_by': last_editor or '其他成员', 'message': '现场库存已变化，请核对最新数量'})
        after = quantity_decimal(body.quantity_after)
        quantity = abs(after - before)
        destination = destination or item.location
        source = source or item.location
    # A partial withdrawal describes the departing goods, not the remaining stock.
    if kind in {'transfer', 'adjust'} or (kind in {'receive', 'return'} and before == 0):
        if destination:
            item.location = destination
        if handler and kind != 'return':
            item.custodian = handler
    movement = record_movement(db, user, item, identifier, kind, quantity, after, borrowed_after,
                               from_location=source, to_location=destination, handler=handler, loan_id=body.loan_id,
                               occurred_on=body.occurred_on, note=body.note)
    touch_project(db, project)
    commit(db)
    return {'item': serialize(item), 'movement': serialize(movement), 'accepted': True, 'rev': project.rev}


@router.get('/projects/{project_id}/item-movements/export.xlsx')
@permission('authenticated')
def export_movements(project_id: str, db: Session = Depends(get_db), user=Depends(get_current_user)):
    project = project_or_404(db, project_id)
    items = {item.id: item for item in db.query(Item).filter_by(project_id=project_id, deleted_at=None)}
    names = {person.id: person.display_name for person in db.query(User).all()}
    rows = movement_snapshot(db, project_id, list(items))
    for row in rows:
        item = items[row['item_id']]
        row.update(item_name=item.name, item_code=item.item_code, unit=item.unit,
                   movement_label=MOVEMENT_LABELS[row['movement_type']],
                   operator_name=names.get(row['created_by'], '历史成员'))
    columns = [('item_name', '物品名称'), ('item_code', '物品编号'), ('movement_label', '流转类型'),
               ('occurred_on', '发生日期'), ('quantity', '数量'), ('unit', '单位'),
               ('balance_after', '现场库存'), ('borrowed_after', '借出未还'),
               ('from_location', '来源'), ('to_location', '去向'), ('handler', '经手 / 借用人'),
               ('outstanding_quantity', '本笔未还数量'), ('loan_id', '关联借出编号'),
               ('note', '备注'), ('operator_name', '登记人'), ('created_at', '登记时间'), ('id', '流水编号')]
    return xlsx_response(workbook_bytes([('物品流转记录', columns, rows)]), f'{project.name}-物品流转记录.xlsx')
