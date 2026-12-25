"""The final invoice for a work order.

When the work is done and every part for it is in, the final invoice:
  1. takes the job's held parts out of stock through the ledger,
  2. records the amounts as they are that day (labor at the labor rate, parts
     at the price they went on the job, Maine sales tax), and
  3. keeps a QuickBooks Desktop import file for the office to download.
All in one transaction. An admin can void it: the parts go back to being held
for the job, and the work order can change again."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

from django.core.exceptions import ValidationError
from django.db import transaction
from django.utils import timezone

from apps.parts import invoices as parts_invoices
from apps.parts import stock as parts_stock
from apps.parts.models import InvoiceLine

from . import quickbooks
from .models import QuickBooksSettings, WorkOrder, WorkOrderInvoice

CENT = Decimal("0.01")
ZERO = Decimal("0")


def money(value: Decimal) -> Decimal:
    return value.quantize(CENT, rounding=ROUND_HALF_UP)


@dataclass
class Draft:
    """What the final invoice would say, and anything stopping it."""

    lines: list[quickbooks.Line] = field(default_factory=list)
    labor_hours: Decimal = ZERO
    labor_rate: Decimal = ZERO
    labor_amount: Decimal = ZERO
    parts_amount: Decimal = ZERO
    taxable_amount: Decimal = ZERO
    tax_rate: Decimal = ZERO
    tax: Decimal = ZERO
    total: Decimal = ZERO
    tax_exempt: bool = False
    problems: list[str] = field(default_factory=list)
    waiting: list[dict[str, str]] = field(default_factory=list)

    @property
    def ready(self) -> bool:
        return not self.problems


def waiting_lines(work_order: WorkOrder) -> list[dict[str, str]]:
    """Parts ordered for this job (on supplier invoices) that haven't arrived."""
    rows = []
    lines = parts_invoices.with_received(
        InvoiceLine.objects.filter(work_order=work_order)
        .exclude(invoice__status="cancelled")
        .exclude(invoice__deleted_at__isnull=False)
        .select_related("invoice", "part")
    )
    for line in lines:
        left = parts_invoices.outstanding(line)
        if left > 0:
            rows.append(
                {
                    "invoice": str(line.invoice),
                    "invoice_id": str(line.invoice_id),
                    "part_number": line.part_number or (line.part.part_number if line.part else ""),
                    "description": line.description,
                    "outstanding": f"{left:.2f}",
                }
            )
    return rows


def draft(work_order: WorkOrder, *, tax_exempt: bool = False) -> Draft:
    qb = QuickBooksSettings.load()
    d = Draft(tax_exempt=tax_exempt, tax_rate=qb.tax_rate, labor_rate=qb.labor_rate)
    taxable = ZERO
    for labor in work_order.labor.select_related("mechanic").order_by("work_date", "created_at"):
        amount = money(labor.hours * qb.labor_rate)
        who = (labor.mechanic.full_name or labor.mechanic.email) if labor.mechanic else ""
        text = " - ".join(x for x in (f"{labor.work_date:%m/%d/%Y}", who, labor.description) if x)
        d.lines.append(
            quickbooks.Line(
                kind="labor",
                item=qb.labor_item,
                account=qb.labor_account,
                description=f"Labor: {text}",
                quantity=labor.hours,
                unit_price=qb.labor_rate,
                amount=amount,
                taxable=qb.tax_labor and not tax_exempt,
            )
        )
        d.labor_hours += labor.hours
        d.labor_amount += amount
        if qb.tax_labor and not tax_exempt:
            taxable += amount
    for used in parts_stock.parts_used(work_order):
        part = used.part
        if used.unit_price is None:
            d.problems.append(f"{part.part_number} has no list price. Set one on the part first.")
            continue
        amount = money(used.quantity * used.unit_price)
        d.lines.append(
            quickbooks.Line(
                kind="part",
                item=part.part_number if qb.item_per_part else qb.parts_item,
                account=qb.parts_account,
                description=f"{part.part_number} {part.description}".strip(),
                quantity=used.quantity,
                unit_price=used.unit_price,
                amount=amount,
                taxable=qb.tax_parts and not tax_exempt,
            )
        )
        d.parts_amount += amount
        if qb.tax_parts and not tax_exempt:
            taxable += amount
    d.taxable_amount = taxable
    d.tax = money(taxable * qb.tax_rate / 100)
    d.total = d.labor_amount + d.parts_amount + d.tax

    if work_order.status != WorkOrder.Status.COMPLETED:
        d.problems.insert(0, "Complete the work order first.")
    d.waiting = waiting_lines(work_order)
    if d.waiting:
        d.problems.append(
            "Parts for this job haven't all arrived. Receive them, or close what won't come."
        )
    if d.labor_hours > 0 and qb.labor_rate <= 0:
        d.problems.append("Set the labor rate under Admin > QuickBooks first.")
    if not d.lines:
        d.problems.append("There's no labor or parts on this work order to invoice.")
    return d


def current(work_order: WorkOrder) -> WorkOrderInvoice | None:
    return work_order.final_invoices.filter(voided_at__isnull=True).first()


def _address(work_order: WorkOrder) -> tuple[str, ...]:
    customer = work_order.customer
    if customer is None:
        return ()
    addresses = [a for a in customer.addresses.all() if a.deleted_at is None]
    billing = sorted(addresses, key=lambda a: (a.kind != "billing", not a.is_primary))
    if not billing:
        return ()
    a = billing[0]
    town = " ".join(x for x in (f"{a.city}, {a.state}", a.postal_code) if x)
    return tuple(x for x in (a.line1, a.line2, town) if x)


@transaction.atomic
def finalize(
    work_order: WorkOrder, *, tax_exempt: bool = False, invoice_date: date | None = None
) -> WorkOrderInvoice:
    """Make the final invoice: parts leave stock, amounts are kept, and the
    QuickBooks file is built (none for our own stock)."""
    work_order = WorkOrder.objects.select_for_update().get(pk=work_order.pk)
    if current(work_order) is not None:
        raise ValidationError({"work_order": f"{work_order.number} has already been invoiced."})
    d = draft(work_order, tax_exempt=tax_exempt)
    if not d.ready:
        raise ValidationError({"work_order": d.problems})
    day = invoice_date or timezone.localdate()
    if day > timezone.localdate():
        raise ValidationError({"invoice_date": "The invoice date can't be in the future."})
    parts_stock.issue_holds(work_order, reference=work_order.number)
    customer = work_order.customer
    unit = work_order.unit
    memo = " ".join(
        x for x in (work_order.number, unit.make, unit.model, f"SN {unit.serial_number}") if x
    )
    iif = ""
    if customer is not None:
        iif = quickbooks.build(
            quickbooks.Invoice(
                number=work_order.number,
                invoice_date=day,
                customer=customer.name,
                address=_address(work_order),
                po_number=work_order.customer_po,
                memo=memo,
                lines=tuple(d.lines),
                tax=d.tax,
                tax_rate=d.tax_rate,
                total=d.total,
                taxable_customer=not tax_exempt,
            ),
            QuickBooksSettings.load(),
        )
    return WorkOrderInvoice.objects.create(
        work_order=work_order,
        invoice_number=work_order.number,
        invoice_date=day,
        customer_name=customer.name if customer else "",
        labor_hours=d.labor_hours,
        labor_rate=d.labor_rate,
        labor_amount=d.labor_amount,
        parts_amount=d.parts_amount,
        tax_exempt=tax_exempt,
        tax_rate=d.tax_rate,
        taxable_amount=d.taxable_amount,
        tax=d.tax,
        total=d.total,
        lines=[
            {
                "kind": line.kind,
                "item": line.item,
                "description": line.description,
                "quantity": str(line.quantity),
                "unit_price": str(line.unit_price),
                "amount": str(line.amount),
                "taxable": line.taxable,
            }
            for line in d.lines
        ],
        iif=iif,
    )


@transaction.atomic
def void(invoice: WorkOrderInvoice, reason: str) -> WorkOrderInvoice:
    """Undo a final invoice: the parts go back to being held for the job.
    The voided record stays (and is in the audit log)."""
    invoice = WorkOrderInvoice.objects.select_for_update().get(pk=invoice.pk)
    if invoice.voided_at is not None:
        raise ValidationError({"invoice": "This invoice has already been voided."})
    reason = reason.strip()
    if not reason:
        raise ValidationError({"reason": "Say why it's being voided."})
    WorkOrder.objects.select_for_update().get(pk=invoice.work_order_id)
    parts_stock.unissue_holds(invoice.work_order, note=f"Final invoice voided: {reason}"[:200])
    invoice.voided_at = timezone.now()
    invoice.void_reason = reason[:200]
    invoice.save()
    return invoice


def as_data(work_order: WorkOrder, *, tax_exempt: bool = False) -> dict[str, Any]:
    """Everything the work order page shows about the final invoice."""
    invoice = current(work_order)
    internal = work_order.customer_id is None
    if invoice is not None:
        return {
            "invoiced": True,
            "internal": internal,
            "ready": False,
            "problems": [],
            "waiting": [],
            "invoice": {
                "id": str(invoice.pk),
                "invoice_number": invoice.invoice_number,
                "invoice_date": invoice.invoice_date.isoformat(),
                "customer_name": invoice.customer_name,
                "labor_hours": str(invoice.labor_hours),
                "labor_rate": str(invoice.labor_rate),
                "labor_amount": str(invoice.labor_amount),
                "parts_amount": str(invoice.parts_amount),
                "tax_exempt": invoice.tax_exempt,
                "tax_rate": str(invoice.tax_rate),
                "tax": str(invoice.tax),
                "total": str(invoice.total),
                "lines": invoice.lines,
                "has_file": bool(invoice.iif),
                "created_at": invoice.created_at.isoformat(),
                "created_by": _name(invoice.created_by),
            },
            "draft": None,
        }
    d = draft(work_order, tax_exempt=tax_exempt)
    return {
        "invoiced": False,
        "internal": internal,
        "ready": d.ready,
        "problems": d.problems,
        "waiting": d.waiting,
        "invoice": None,
        "draft": {
            "labor_hours": str(d.labor_hours),
            "labor_rate": str(d.labor_rate),
            "labor_amount": str(d.labor_amount),
            "parts_amount": str(d.parts_amount),
            "tax_exempt": d.tax_exempt,
            "tax_rate": str(d.tax_rate),
            "taxable_amount": str(d.taxable_amount),
            "tax": str(d.tax),
            "total": str(d.total),
            "lines": [
                {
                    "kind": line.kind,
                    "description": line.description,
                    "quantity": str(line.quantity),
                    "unit_price": str(line.unit_price),
                    "amount": str(line.amount),
                    "taxable": line.taxable,
                }
                for line in d.lines
            ],
        },
    }


def _name(user: Any) -> str:
    return (user.full_name or user.email) if user else ""


def iif_bytes(invoice: WorkOrderInvoice) -> bytes:
    return invoice.iif.encode(quickbooks.ENCODING, errors="replace")
