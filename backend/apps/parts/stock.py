"""The parts stock ledger. Every change to stock goes through `_move`, which
locks the part's stock row, refuses to go below zero, writes the ledger line
and updates the on-hand count in one transaction."""

from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from typing import Any

from django.core.exceptions import ValidationError
from django.db import transaction
from django.db.models import DecimalField, Sum, Value
from django.db.models.functions import Coalesce
from django.utils import timezone

from .models import Part, PartHold, PartStock, StockCheck, StockMovement

logger = logging.getLogger(__name__)
K = StockMovement.Kind
ZERO = Decimal("0")


def _qty(value: Decimal) -> str:
    """2.00 -> "2"; 1.50 -> "1.5"."""
    text = f"{value.normalize():f}"
    return text


def on_hand(part: Part) -> Decimal:
    stock = PartStock.objects.filter(part=part).first()
    return stock.on_hand if stock else ZERO


def _sum(qs: Any) -> Decimal:
    total = qs.aggregate(t=Coalesce(Sum("quantity"), Value(ZERO), output_field=DecimalField()))["t"]
    return Decimal(total)


def active_holds(**filters: Any) -> Any:
    """Holds still waiting for their work order's final invoice."""
    return PartHold.objects.filter(issued_movement__isnull=True, **filters)


def held(part: Part) -> Decimal:
    """How many are put aside for work orders (still on the shelf)."""
    return _sum(active_holds(part=part))


def available(part: Part) -> Decimal:
    """On hand less what's held for work orders."""
    return on_hand(part) - held(part)


def invoicing_on() -> bool:
    """Parts on a work order are held until its final invoice (the
    `work-order-invoicing` flag, which is site-wide). Off: they leave stock
    when they go on the job, as before. A missing flag counts as on."""
    from apps.core.models import FeatureFlag

    flag = FeatureFlag.objects.filter(key="work-order-invoicing").first()
    return True if flag is None else flag.enabled


def ledger_total(part: Part) -> Decimal:
    total = StockMovement.objects.filter(part=part).aggregate(
        t=Coalesce(Sum("quantity"), Value(ZERO), output_field=DecimalField())
    )["t"]
    return Decimal(total)


def _move(
    part: Part,
    kind: str,
    quantity: Decimal,
    *,
    work_order: Any = None,
    unit_cost: Decimal | None = None,
    unit_price: Decimal | None = None,
    reference: str = "",
    note: str = "",
    reverses: StockMovement | None = None,
    occurred_at: datetime | None = None,
    invoice_line: Any = None,
) -> StockMovement:
    PartStock.objects.get_or_create(part=part)
    stock = PartStock.objects.select_for_update().get(part=part)
    balance = stock.on_hand + quantity
    if balance < 0:
        raise ValidationError(
            {
                "quantity": f"Only {_qty(stock.on_hand)} of {part.part_number} on hand. "
                "If the shelf has more, count it first."
            }
        )
    movement = StockMovement(  # type: ignore[misc]  # MONEY fields are nullable
        part=part,
        kind=kind,
        quantity=quantity,
        work_order=work_order,
        unit_cost=unit_cost,
        unit_price=unit_price,
        reference=reference,
        note=note,
        reverses=reverses,
        invoice_line=invoice_line,
        balance_after=balance,
        occurred_at=occurred_at or timezone.now(),
    )
    movement.save()
    stock.on_hand = balance
    stock.save()
    return movement


def _positive(quantity: Decimal) -> None:
    if quantity <= 0:
        raise ValidationError({"quantity": "Must be more than zero."})


def _usable(part: Part) -> None:
    if part.is_deleted:
        raise ValidationError({"part": "That part has been removed from the catalog."})


@transaction.atomic
def receive(
    part: Part,
    quantity: Decimal,
    *,
    unit_cost: Decimal | None = None,
    reference: str = "",
    note: str = "",
    invoice_line: Any = None,
) -> StockMovement:
    """Parts arrived: typed in on the part page, or received from an invoice."""
    _positive(quantity)
    _usable(part)
    if unit_cost is None:
        unit_cost = part.cost
    return _move(
        part,
        K.RECEIVE,
        quantity,
        unit_cost=unit_cost,
        reference=reference,
        note=note,
        invoice_line=invoice_line,
    )


@transaction.atomic
def count(part: Part, counted: Decimal, *, note: str = "", reference: str = "") -> StockMovement:
    """Set stock to what's on the shelf. The first count is the opening count;
    later ones record the difference as an adjustment."""
    if counted < 0:
        raise ValidationError({"counted": "Can't be below zero."})
    _usable(part)
    PartStock.objects.get_or_create(part=part)
    current = PartStock.objects.select_for_update().get(part=part).on_hand
    difference = counted - current
    if difference == 0:
        raise ValidationError({"counted": f"That matches what we have ({_qty(current)})."})
    first = not StockMovement.objects.filter(part=part).exists()
    kind = K.OPENING if first and difference > 0 else K.ADJUST
    return _move(part, kind, difference, unit_cost=part.cost, note=note, reference=reference)


def _open_work_order(work_order: Any) -> None:
    """Lock the work order so it can't be closed while parts go on or off it."""
    work_order = type(work_order).objects.select_for_update().get(pk=work_order.pk)
    if not work_order.is_open:
        raise ValidationError(
            {"work_order": f"{work_order.number} is {work_order.get_status_display().lower()}."}
        )


@transaction.atomic
def issue(part: Part, work_order: Any, quantity: Decimal, *, note: str = "") -> StockMovement:
    """A mechanic took parts off the shelf for a job. Price and cost are
    kept as they are today."""
    _positive(quantity)
    _usable(part)
    _open_work_order(work_order)
    return _move(
        part,
        K.ISSUE,
        -quantity,
        work_order=work_order,
        unit_cost=part.cost,
        unit_price=part.list_price,
        note=note,
    )


def _taken(work_order: Any, part: Part) -> Decimal:
    """Taken from stock for the job through the ledger (issued less returned)."""
    return -_sum(StockMovement.objects.filter(work_order=work_order, part=part))


@transaction.atomic
def return_to_stock(
    part: Part, work_order: Any, quantity: Decimal, *, note: str = ""
) -> StockMovement:
    """Unused parts back on the shelf from a job."""
    _positive(quantity)
    _open_work_order(work_order)
    used = _taken(work_order, part)
    if quantity > used:
        raise ValidationError(
            {"quantity": f"Only {_qty(used)} of {part.part_number} on {work_order.number}."}
        )
    last = (
        StockMovement.objects.filter(work_order=work_order, part=part, kind=K.ISSUE)
        .order_by("-occurred_at", "-created_at")
        .first()
    )
    return _move(
        part,
        K.RETURN,
        quantity,
        work_order=work_order,
        unit_cost=last.unit_cost if last else part.cost,
        unit_price=last.unit_price if last else part.list_price,
        note=note,
    )


@transaction.atomic
def reverse(movement: StockMovement, *, note: str = "") -> StockMovement:
    """Put a mistaken movement right with an equal and opposite one."""
    movement = StockMovement.objects.select_for_update().get(pk=movement.pk)
    if movement.kind == K.REVERSAL:
        raise ValidationError({"movement": "This is already a reversal."})
    if StockMovement.objects.filter(reverses=movement).exists():
        raise ValidationError({"movement": "This has already been reversed."})
    if (
        movement.kind == K.RECEIVE
        and movement.invoice_line_id is not None
        and active_holds(invoice_line_id=movement.invoice_line_id).exists()
    ):
        hold_ = active_holds(invoice_line_id=movement.invoice_line_id).select_related("work_order")
        number = hold_[0].work_order.number
        raise ValidationError(
            {"movement": f"These parts are held for {number}. Take them off that job first."}
        )
    if PartHold.objects.filter(issued_movement=movement).exists():
        raise ValidationError(
            {"movement": "This came off the shelf with a final invoice. Void the invoice instead."}
        )
    if movement.work_order is not None:
        _open_work_order(movement.work_order)
    reversal = _move(
        movement.part,
        K.REVERSAL,
        -movement.quantity,
        work_order=movement.work_order,
        unit_cost=movement.unit_cost,
        unit_price=movement.unit_price,
        reverses=movement,
        invoice_line=movement.invoice_line,
        note=note or f"Reverses: {movement.get_kind_display().lower()}",
        reference=movement.reference,
    )
    if movement.invoice_line is not None:
        from .invoices import refresh_status

        refresh_status(movement.invoice_line.invoice)
    return reversal


# --- Work order parts ---------------------------------------------------------------------


def is_invoiced(work_order: Any) -> bool:
    return bool(work_order.final_invoices.filter(voided_at__isnull=True).exists())


def _holdable_work_order(work_order: Any, *, completed_ok: bool) -> Any:
    """Lock the work order. Parts can be held for an open one, and (for parts
    that arrive after the job is done) a completed one not yet invoiced."""
    work_order = type(work_order).objects.select_for_update().get(pk=work_order.pk)
    if is_invoiced(work_order):
        raise ValidationError(
            {"work_order": f"{work_order.number} has been invoiced. Parts on it can't change."}
        )
    if work_order.is_open or (completed_ok and work_order.status == "completed"):
        return work_order
    raise ValidationError(
        {"work_order": f"{work_order.number} is {work_order.get_status_display().lower()}."}
    )


@transaction.atomic
def hold(
    part: Part,
    work_order: Any,
    quantity: Decimal,
    *,
    note: str = "",
    invoice_line: Any = None,
    unit_cost: Decimal | None = None,
) -> PartHold:
    """Put parts aside for a job. They stay on the shelf and in stock, and
    can't be used for anything else, until the job's final invoice."""
    _positive(quantity)
    _usable(part)
    work_order = _holdable_work_order(work_order, completed_ok=invoice_line is not None)
    PartStock.objects.get_or_create(part=part)
    stock = PartStock.objects.select_for_update().get(part=part)  # serialises holds on a part
    free = stock.on_hand - held(part)
    if quantity > free:
        raise ValidationError(
            {
                "quantity": f"Only {_qty(max(free, ZERO))} of {part.part_number} available "
                f"({_qty(stock.on_hand)} on hand, {_qty(stock.on_hand - free)} held for other "
                "jobs). If the shelf has more, count it first."
            }
        )
    return PartHold.objects.create(
        part=part,
        work_order=work_order,
        quantity=quantity,
        unit_price=part.list_price,
        unit_cost=part.cost if unit_cost is None else unit_cost,
        note=note,
        invoice_line=invoice_line,
    )


def used_on(work_order: Any, part: Part) -> Decimal:
    """How many of a part are on the work order now: taken from stock (issued
    less returned) plus still held for it."""
    taken = -_sum(StockMovement.objects.filter(work_order=work_order, part=part))
    return taken + _sum(active_holds(work_order=work_order, part=part))


@transaction.atomic
def add_to_work_order(
    part: Part, work_order: Any, quantity: Decimal, *, note: str = ""
) -> PartHold | StockMovement:
    """A mechanic put parts on a job: held until the final invoice, or (flag
    off) taken out of stock straight away."""
    if invoicing_on():
        return hold(part, work_order, quantity, note=note)
    return issue(part, work_order, quantity, note=note)


@transaction.atomic
def remove_from_work_order(
    part: Part, work_order: Any, quantity: Decimal, *, note: str = ""
) -> StockMovement | None:
    """Unused parts back on the shelf. Held parts are let go first (newest
    first); anything beyond that was taken from stock and is returned to it
    through the ledger. Returns the ledger line, if one was needed."""
    _positive(quantity)
    _holdable_work_order(work_order, completed_ok=False)
    used = used_on(work_order, part)
    if quantity > used:
        raise ValidationError(
            {"quantity": f"Only {_qty(used)} of {part.part_number} on {work_order.number}."}
        )
    left = quantity
    for h in (
        active_holds(work_order=work_order, part=part).select_for_update().order_by("-created_at")
    ):
        if left <= 0:
            break
        take = min(left, h.quantity)
        left -= take
        if take == h.quantity:
            h.delete()  # soft delete: released back to the shelf
        else:
            h.quantity -= take
            h.save()
    if left > 0:
        return return_to_stock(part, work_order, left, note=note)
    return None


@transaction.atomic
def issue_holds(work_order: Any, *, reference: str = "") -> list[StockMovement]:
    """The final invoice: every part held for the job leaves stock through the
    ledger, at the price and cost it was held at."""
    movements = []
    for h in active_holds(work_order=work_order).select_for_update().select_related("part"):
        movement = _move(
            h.part,
            K.ISSUE,
            -h.quantity,
            work_order=work_order,
            unit_cost=h.unit_cost,
            unit_price=h.unit_price,
            reference=reference,
            note=f"Final invoice {reference}".strip(),
        )
        h.issued_movement = movement
        h.save()
        movements.append(movement)
    return movements


@transaction.atomic
def unissue_holds(work_order: Any, *, note: str = "") -> int:
    """Voiding a final invoice: its ledger lines are reversed and the parts
    are held for the job again."""
    count_ = 0
    for h in PartHold.objects.filter(
        work_order=work_order, issued_movement__isnull=False
    ).select_for_update():
        movement = h.issued_movement
        assert movement is not None
        _move(
            h.part,
            K.REVERSAL,
            -movement.quantity,
            work_order=work_order,
            unit_cost=movement.unit_cost,
            unit_price=movement.unit_price,
            reverses=movement,
            note=note or "Final invoice voided",
            reference=movement.reference,
        )
        h.issued_movement = None
        h.save()
        count_ += 1
    return count_


@dataclass
class UsedPart:
    part: Part
    quantity: Decimal
    unit_price: Decimal | None
    amount: Decimal | None
    held: Decimal = ZERO  # of the quantity, how many are still on the shelf for the job


def parts_used(work_order: Any) -> list[UsedPart]:
    """Net parts on a work order, one line per part, priced as put on the job:
    taken from stock (ledger) plus still held for it."""
    rows: dict[Any, dict[str, Any]] = {}

    def row_for(part: Part) -> dict[str, Any]:
        return rows.setdefault(
            part.pk, {"part": part, "qty": ZERO, "held": ZERO, "amount": ZERO, "priced": True}
        )

    for m in StockMovement.objects.filter(work_order=work_order).select_related("part"):
        row = row_for(m.part)
        row["qty"] -= m.quantity
        if m.unit_price is None:
            row["priced"] = False
        else:
            row["amount"] -= m.quantity * m.unit_price
    for h in active_holds(work_order=work_order).select_related("part"):
        row = row_for(h.part)
        row["qty"] += h.quantity
        row["held"] += h.quantity
        if h.unit_price is None:
            row["priced"] = False
        else:
            row["amount"] += h.quantity * h.unit_price
    result = []
    for row in rows.values():
        if row["qty"] == 0:
            continue
        price = (row["amount"] / row["qty"]).quantize(Decimal("0.01")) if row["priced"] else None
        amount = row["amount"].quantize(Decimal("0.01")) if row["priced"] else None
        result.append(UsedPart(row["part"], row["qty"], price, amount, row["held"]))
    return sorted(result, key=lambda r: r.part.number_normalized)


# --- Nightly check ------------------------------------------------------------------------


def check_drift() -> StockCheck:
    """Recompute every part's on hand from the ledger and compare it with the
    stored count. Differences are recorded and logged as errors (Sentry alerts);
    they are not "fixed" here, because a person needs to find out why."""
    run = StockCheck.objects.create()
    ledger = {
        row["part"]: Decimal(row["total"])
        for row in StockMovement.objects.values("part").annotate(total=Sum("quantity"))
    }
    stored = {s.part_id: s.on_hand for s in PartStock.objects.all()}
    drift = []
    for part_id in sorted(set(ledger) | set(stored), key=str):
        in_ledger = ledger.get(part_id, ZERO)
        in_store = stored.get(part_id, ZERO)
        if in_ledger != in_store:
            number = (
                Part.all_objects.filter(pk=part_id).values_list("part_number", flat=True).first()
            )
            drift.append(
                {
                    "part": str(part_id),
                    "part_number": number or "",
                    "ledger": str(in_ledger),
                    "stored": str(in_store),
                }
            )
    run.parts_checked = len(set(ledger) | set(stored))
    run.drift = drift
    run.finished_at = timezone.now()
    run.save()
    if drift:
        logger.error(
            "stock drift: %d part(s) differ from the ledger",
            len(drift),
            extra={"drift": drift},
        )
    else:
        logger.info("stock check: %d parts match the ledger", run.parts_checked)
    return run
