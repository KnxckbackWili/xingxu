"""Keep the on-site balance, movement and audit entry in the same project transaction."""
from decimal import Decimal
from uuid import UUID, uuid4, uuid5

from fastapi import HTTPException

from app.config import TIMEZONE
from app.models import ItemMovement
from app.records import add_log
from app.time_utils import today_in, utcnow


ARRIVAL_RECEIPT = 'arrival_receipt'
STOCK_LIMIT = Decimal('1000000000')


def quantity_decimal(value):
    return Decimal(str(value or 0))


def record_movement(db, user, item, identifier, movement_type, quantity, stock_after, borrowed_after, *,
                    from_location='', to_location='', handler='', occurred_on=None, loan_id=None, note=''):
    if stock_after > STOCK_LIMIT or borrowed_after > STOCK_LIMIT:
        raise HTTPException(422, '流转后数量超过允许上限')
    before = item.stock_quantity or 0
    item.stock_quantity, item.borrowed_quantity = float(stock_after), float(borrowed_after)
    item.updated_at = utcnow()
    movement = ItemMovement(id=identifier, project_id=item.project_id, item_id=item.id, created_by=user.id,
                            movement_type=movement_type, quantity=float(quantity), balance_after=item.stock_quantity,
                            borrowed_after=item.borrowed_quantity, loan_id=loan_id,
                            from_location=from_location, to_location=to_location, handler=handler,
                            occurred_on=(occurred_on or today_in(TIMEZONE)).isoformat(), note=note)
    db.add(movement)
    log = add_log(db, user, item.project_id, 'item-movements', movement, 'create',
                  new={'item_id': item.id, 'movement_type': movement_type, 'quantity': movement.quantity,
                       'balance_before': before, 'balance_after': item.stock_quantity,
                       'borrowed_after': item.borrowed_quantity, 'from_location': from_location,
                       'to_location': to_location, 'handler': handler, 'loan_id': loan_id,
                       'occurred_on': movement.occurred_on, 'note': note})
    log.row_label = item.name
    return movement


def backfill_receipt_id(item_id, original_version):
    # One retryable receipt for the exact legacy row the operator reviewed.
    return str(uuid5(UUID(item_id), 'arrival-receipt:' + original_version))


def receive_arrival(db, user, item, *, no_history=False, unrecorded_only=False, identifier=None):
    stock = quantity_decimal(item.stock_quantity)
    borrowed = quantity_decimal(item.borrowed_quantity)
    demand = quantity_decimal(item.quantity)
    if demand <= stock + borrowed:
        return 0
    history = [] if no_history else db.query(
        ItemMovement.movement_type, ItemMovement.quantity, ItemMovement.balance_after, ItemMovement.borrowed_after,
    ).filter_by(item_id=item.id).order_by(ItemMovement.created_at, ItemMovement.id).all()
    if unrecorded_only and (stock or borrowed or history):
        return 0

    # A stocktake may establish an opening balance without a receipt. Count stock
    # evidenced by each balance plus units borrowed or permanently issued up to that
    # point. A downward count or a return from a borrower is not a new delivery.
    received = issued = Decimal(0)
    for kind, quantity, balance_after, borrowed_after in history:
        if kind in ('receive', ARRIVAL_RECEIPT):
            received += quantity_decimal(quantity)
        elif kind in ('issue', 'consume', 'return_owner'):
            issued += quantity_decimal(quantity)
        received = max(received, quantity_decimal(balance_after) + quantity_decimal(borrowed_after) + issued)
    remaining = demand - max(received, stock + borrowed + issued)
    if remaining <= 0:
        return 0
    record_movement(db, user, item, identifier or str(uuid4()), ARRIVAL_RECEIPT, remaining, stock + remaining, borrowed,
                    to_location=item.location or '', note='确认全部到货，补齐入库数量')
    return float(remaining)
