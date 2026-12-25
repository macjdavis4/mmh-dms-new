"""Parts held for work orders, supplier invoice lines tied to a work order, and
the final invoice (parts leave stock; QuickBooks Desktop import file)."""

from datetime import timedelta
from decimal import Decimal
from typing import Any

import pytest
from django.core.exceptions import ValidationError
from django.utils import timezone
from rest_framework.test import APIClient

from apps.core.models import FeatureFlag
from apps.customers.models import Address, Customer
from apps.parts import invoices, stock
from apps.parts.models import Invoice, InvoiceLine, Part, PartHold, StockMovement
from apps.service import billing, quickbooks
from apps.service.models import LaborLine, QuickBooksSettings, WorkOrder, WorkOrderInvoice
from apps.units.models import Unit

MOVES = "/api/v1/stock-movements"
WOS = "/api/v1/work-orders"


@pytest.fixture
def part(db: Any) -> Part:
    p = Part.objects.create(
        manufacturer="Hyundai",
        part_number="31N4-01050",
        description="Engine oil filter",
        cost=Decimal("9.80"),
        list_price=Decimal("18.50"),
    )
    stock.count(p, Decimal("10"))
    return p


@pytest.fixture
def customer(db: Any) -> Customer:
    c = Customer.objects.create(name="Katahdin Lumber")
    Address.objects.create(
        customer=c, kind="billing", line1="1 Mill St", city="Millinocket", postal_code="04462"
    )
    return c


def make_wo(customer: Customer | None = None, serial: str = "HHKHHN04L0094") -> WorkOrder:
    unit = Unit.objects.create(make="Hyundai", model="35LN-9A", serial_number=serial)
    return WorkOrder.objects.create(
        unit=unit, customer=customer, complaint="Leaks oil", customer_po="PO 7781"
    )


@pytest.fixture
def work_order(customer: Customer) -> WorkOrder:
    return make_wo(customer)


def complete(wo: WorkOrder) -> None:
    wo.correction = "Replaced filter"
    wo.status = WorkOrder.Status.COMPLETED
    wo.completed_at = timezone.now()
    wo.save()


def add_labor(wo: WorkOrder, mechanic: Any, hours: str = "2") -> None:
    LaborLine.objects.create(
        work_order=wo, mechanic=mechanic, hours=Decimal(hours), description="Diagnose"
    )


def body(part: Part, wo: WorkOrder, qty: str) -> dict[str, str]:
    return {"part": str(part.pk), "work_order": str(wo.pk), "quantity": qty}


def part_api(client: APIClient, part: Part) -> dict[str, Any]:
    return client.get(f"/api/v1/parts/{part.pk}").json()  # type: ignore[no-any-return]


# --- Holding parts --------------------------------------------------------------------------


@pytest.mark.django_db
def test_parts_on_a_job_are_held_not_taken(
    client_for: Any, part: Part, work_order: WorkOrder, customer: Customer
) -> None:
    mechanic = client_for("service")
    res = mechanic.post(f"{MOVES}/issue", body(part, work_order, "3"), format="json")
    assert res.status_code == 201, res.json()
    assert res.json()["held"] is True
    [row] = res.json()["parts_used"]
    assert (row["quantity"], row["held"], row["amount"]) == ("3.00", "3.00", "55.50")
    # Still in stock, but not available to anyone else.
    p = part_api(mechanic, part)
    assert (p["on_hand"], p["held"], p["available"]) == ("10.00", "3.00", "7.00")
    assert not StockMovement.objects.filter(work_order=work_order).exists()
    # Another job can't take what's held.
    other = make_wo(customer, serial="OTHER-1")
    refused = mechanic.post(f"{MOVES}/issue", body(part, other, "8"), format="json")
    assert refused.status_code == 400
    assert "Only 7 of 31N4-01050 available" in refused.json()["fields"]["quantity"][0]
    # Giving some back shrinks the hold; it never touches the ledger.
    back = mechanic.post(f"{MOVES}/return", body(part, work_order, "1"), format="json")
    assert back.status_code == 201, back.json()
    assert back.json()["parts_used"][0]["quantity"] == "2.00"
    assert part_api(mechanic, part)["available"] == "8.00"
    assert stock.ledger_total(part) == Decimal("10")
    # Can't cancel with parts held on it.
    cancel = mechanic.post(f"{WOS}/{work_order.pk}/status", {"status": "cancelled"}, format="json")
    assert cancel.status_code == 400


@pytest.mark.django_db
def test_old_parts_taken_from_stock_still_count_and_return(
    part: Part, work_order: WorkOrder
) -> None:
    """Parts issued before holds existed: still on the job, returned via the ledger."""
    stock.issue(part, work_order, Decimal("2"))
    stock.hold(part, work_order, Decimal("1"))
    assert stock.used_on(work_order, part) == Decimal("3")
    [row] = stock.parts_used(work_order)
    assert (row.quantity, row.held) == (Decimal("3"), Decimal("1"))
    # Holds go first, then the ledger.
    assert stock.remove_from_work_order(part, work_order, Decimal("2")) is not None
    assert stock.held(part) == 0
    assert stock.on_hand(part) == Decimal("9")


# --- Supplier invoice lines for a job ------------------------------------------------------


def supplier_invoice(part: Part, wo: WorkOrder | None, shipped: str, backordered: str = "0") -> Any:
    inv = invoices.create_blank(supplier="Hyundai Parts")
    invoices.save_invoice(
        inv,
        {"invoice_number": f"INV-{Invoice.objects.count()}"},
        [
            {
                "part": part,
                "part_number": part.part_number,
                "description": part.description,
                "quantity_shipped": Decimal(shipped),
                "quantity_backordered": Decimal(backordered),
                "unit_cost": Decimal("9.50"),
                "work_order": wo,
            }
        ],
    )
    return inv


@pytest.mark.django_db
def test_received_for_a_job_goes_into_stock_and_is_held(
    client_for: Any, part: Part, work_order: WorkOrder
) -> None:
    parts = client_for("parts")
    inv = supplier_invoice(part, work_order, "4", backordered="2")
    detail = parts.get(f"/api/v1/parts-invoices/{inv.pk}").json()
    [line] = detail["lines"]
    assert (line["work_order"], line["work_order_number"]) == (
        str(work_order.pk),
        work_order.number,
    )
    got = parts.post(
        f"/api/v1/parts-invoices/{inv.pk}/receive",
        {"lines": [{"line": line["id"], "quantity": "4"}]},
        format="json",
    )
    assert got.status_code == 200, got.json()
    assert stock.on_hand(part) == Decimal("14")
    assert stock.held(part) == Decimal("4")
    hold = PartHold.objects.get(work_order=work_order)
    assert hold.unit_cost == Decimal("9.50") and hold.unit_price == Decimal("18.50")
    # The receipt can't be reversed while its parts are held for the job.
    receipt = StockMovement.objects.get(invoice_line_id=line["id"])
    undo = parts.post(f"{MOVES}/{receipt.pk}/reverse", {}, format="json")
    assert undo.status_code == 400
    assert work_order.number in undo.json()["fields"]["movement"][0]
    # The final invoice waits for the backorder.
    complete(work_order)
    d = billing.draft(work_order)
    assert not d.ready and d.waiting[0]["outstanding"] == "2.00"
    # Closing what won't come clears it.
    invoices.close_line(InvoiceLine.objects.get(pk=line["id"]), "Supplier cancelled")
    assert billing.draft(work_order).waiting == []


@pytest.mark.django_db
def test_line_work_order_can_change_for_parts_still_to_come(
    client_for: Any, part: Part, work_order: WorkOrder
) -> None:
    parts = client_for("parts")
    inv = supplier_invoice(part, None, "1", backordered="3")
    line = inv.lines.get()
    res = parts.post(
        f"/api/v1/parts-invoice-lines/{line.pk}/work-order",
        {"work_order": str(work_order.pk)},
        format="json",
    )
    assert res.status_code == 200, res.json()
    assert res.json()["work_order_number"] == work_order.number
    cancelled = make_wo(serial="CANC-1")
    cancelled.status = WorkOrder.Status.CANCELLED
    cancelled.save()
    refused = parts.post(
        f"/api/v1/parts-invoice-lines/{line.pk}/work-order",
        {"work_order": str(cancelled.pk)},
        format="json",
    )
    assert refused.status_code == 400
    # Mechanics can't change supplier invoices.
    mech = client_for("service").post(
        f"/api/v1/parts-invoice-lines/{line.pk}/work-order", {"work_order": None}, format="json"
    )
    assert mech.status_code == 403


# --- The final invoice ---------------------------------------------------------------------


@pytest.mark.django_db
def test_final_invoice_takes_parts_out_and_builds_the_quickbooks_file(
    client_for: Any, make_user: Any, part: Part, work_order: WorkOrder
) -> None:
    mechanic = make_user("service", email="mech@example.com")
    add_labor(work_order, mechanic, "2")
    stock.hold(part, work_order, Decimal("3"))
    office = client_for("parts")
    url = f"{WOS}/{work_order.pk}/final-invoice"

    early = office.get(url).json()
    assert early["ready"] is False
    assert early["problems"][0] == "Complete the work order first."
    assert office.post(url, {}, format="json").status_code == 400

    complete(work_order)
    preview = office.get(url).json()
    assert preview["ready"] is True, preview["problems"]
    d = preview["draft"]
    # 2 h x $100 + 3 x $18.50; 5.5% tax on parts only: 55.50 x 5.5% = 3.0525 -> 3.05
    assert (d["labor_amount"], d["parts_amount"], d["tax"], d["total"]) == (
        "200.00",
        "55.50",
        "3.05",
        "258.55",
    )
    assert office.get(f"{url}?tax_exempt=1").json()["draft"]["tax"] == "0.00"

    made = office.post(url, {"invoice_date": timezone.localdate().isoformat()}, format="json")
    assert made.status_code == 201, made.json()
    assert made.json()["invoiced"] is True
    assert made.json()["invoice"]["total"] == "258.55"
    # The parts left stock through the ledger, at the held price.
    assert stock.on_hand(part) == Decimal("7")
    assert stock.held(part) == 0
    issue = StockMovement.objects.get(work_order=work_order, kind="issue")
    assert (issue.quantity, issue.unit_price, issue.reference) == (
        Decimal("-3"),
        Decimal("18.50"),
        work_order.number,
    )
    # The work order page still lists them.
    [row] = stock.parts_used(work_order)
    assert (row.quantity, row.held) == (Decimal("3"), Decimal("0"))

    # The QuickBooks file.
    f = office.get(f"{url}/iif")
    assert f.status_code == 200
    assert f["Content-Disposition"] == f'attachment; filename="{work_order.number}.iif"'
    text = f.content.decode("cp1252")
    rows = [r.split("\t") for r in text.split("\r\n") if r]
    assert rows[0][0] == "!TRNS" and rows[1][0] == "!SPL" and rows[2] == ["!ENDTRNS"]
    trns = dict(zip(rows[0], rows[3], strict=True))
    assert trns["TRNSTYPE"] == "INVOICE"
    assert trns["NAME"] == "Katahdin Lumber"
    assert trns["DOCNUM"] == work_order.number
    assert trns["PONUM"] == "PO 7781"
    assert trns["ADDR2"] == "1 Mill St" and trns["ADDR3"] == "Millinocket, ME 04462"
    spl = [dict(zip(rows[1], r, strict=True)) for r in rows[4:-1]]
    assert [s["INVITEM"] for s in spl] == ["Labor", "Parts", "Maine Sales Tax"]
    assert spl[0]["QNTY"] == "-2" and spl[0]["PRICE"] == "100.00"
    assert spl[1]["MEMO"] == "31N4-01050 Engine oil filter"
    assert spl[2]["PRICE"] == "5.5%" and spl[2]["AMOUNT"] == "-3.05"
    # Debits and credits balance.
    assert sum(Decimal(trns["AMOUNT"]) for _ in [0]) + sum(
        Decimal(s["AMOUNT"]) for s in spl
    ) == Decimal("0")
    assert rows[-1] == ["ENDTRNS"]
    # Downloading again gives the same file.
    assert office.get(f"{url}/iif").content == f.content

    # Invoiced: nothing on the job changes any more.
    assert office.post(url, {}, format="json").status_code == 400
    assert (
        client_for("service")
        .post(f"{MOVES}/issue", body(part, work_order, "1"), format="json")
        .status_code
        == 400
    )
    reopen = client_for("service").post(
        f"{WOS}/{work_order.pk}/status", {"status": "in_progress"}, format="json"
    )
    assert reopen.status_code == 400
    assert "Void the final invoice" in reopen.json()["fields"]["status"][0]
    labor = client_for("admin").post(
        f"{WOS}/{work_order.pk}/labor",
        {"mechanic": str(mechanic.pk), "hours": "1", "work_date": timezone.localdate()},
        format="json",
    )
    assert labor.status_code == 400

    # The final-invoice ledger line can't be reversed on its own.
    rev = client_for("parts").post(f"{MOVES}/{issue.pk}/reverse", {}, format="json")
    assert rev.status_code == 400

    # Only an admin can void it; the parts are held for the job again.
    void_url = f"{url}/void"
    assert office.post(void_url, {"reason": "Wrong rate"}, format="json").status_code == 403
    admin = client_for("admin")
    assert admin.post(void_url, {"reason": " "}, format="json").status_code == 400
    voided = admin.post(void_url, {"reason": "Wrong rate"}, format="json")
    assert voided.status_code == 200, voided.json()
    assert voided.json()["invoiced"] is False
    assert stock.on_hand(part) == Decimal("10")
    assert stock.held(part) == Decimal("3")
    assert WorkOrderInvoice.objects.get(work_order=work_order).voided_at is not None
    # And it can be invoiced again.
    assert office.post(url, {}, format="json").status_code == 201
    assert WorkOrderInvoice.objects.filter(work_order=work_order).count() == 2


@pytest.mark.django_db
def test_own_stock_work_order_has_no_file_but_parts_leave_stock(
    client_for: Any, make_user: Any, part: Part
) -> None:
    wo = make_wo(None)
    add_labor(wo, make_user("service", email="m@example.com"), "1")
    stock.hold(part, wo, Decimal("2"))
    complete(wo)
    office = client_for("sales")
    res = office.post(f"{WOS}/{wo.pk}/final-invoice", {}, format="json")
    assert res.status_code == 201, res.json()
    assert res.json()["internal"] is True
    assert res.json()["invoice"]["has_file"] is False
    assert stock.on_hand(part) == Decimal("8")
    assert office.get(f"{WOS}/{wo.pk}/final-invoice/iif").status_code == 404


@pytest.mark.django_db
def test_final_invoice_problems(make_user: Any, part: Part, work_order: WorkOrder) -> None:
    complete(work_order)
    assert "There's no labor or parts" in billing.draft(work_order).problems[0]
    work_order.status = WorkOrder.Status.IN_PROGRESS
    work_order.save()
    part.list_price = None
    part.save()
    stock.hold(part, work_order, Decimal("1"))
    complete(work_order)
    assert any("no list price" in p for p in billing.draft(work_order).problems)
    qb = QuickBooksSettings.load()
    qb.labor_rate = Decimal("0")
    qb.save()
    add_labor(work_order, make_user("service", email="m2@example.com"))
    assert any("labor rate" in p for p in billing.draft(work_order).problems)
    with pytest.raises(ValidationError):
        billing.finalize(work_order)
    # Nothing moved.
    assert stock.held(part) == Decimal("1") and stock.on_hand(part) == Decimal("10")


@pytest.mark.django_db
def test_future_invoice_date_refused(
    client_for: Any, make_user: Any, work_order: WorkOrder
) -> None:
    add_labor(work_order, make_user("service", email="m3@example.com"))
    complete(work_order)
    tomorrow = (timezone.localdate() + timedelta(days=1)).isoformat()
    res = client_for("admin").post(
        f"{WOS}/{work_order.pk}/final-invoice", {"invoice_date": tomorrow}, format="json"
    )
    assert res.status_code == 400
    assert not WorkOrderInvoice.objects.exists()


@pytest.mark.django_db
@pytest.mark.parametrize(
    ("role", "can_see", "can_make"),
    [
        ("admin", True, True),
        ("sales", True, True),
        ("parts", True, True),
        ("service", True, False),
        ("read_only", True, False),
    ],
)
def test_final_invoice_roles(
    client_for: Any, make_user: Any, work_order: WorkOrder, role: str, can_see: bool, can_make: bool
) -> None:
    add_labor(work_order, make_user("service", email="m4@example.com"))
    complete(work_order)
    client = client_for(role)
    url = f"{WOS}/{work_order.pk}/final-invoice"
    assert (client.get(url).status_code == 200) is can_see
    made = client.post(url, {}, format="json")
    assert made.status_code == (201 if can_make else 403)


@pytest.mark.django_db
@pytest.mark.parametrize(
    ("role", "read", "write"),
    [
        ("admin", 200, 200),
        ("sales", 200, 403),
        ("parts", 200, 403),
        ("service", 403, 403),
        ("read_only", 403, 403),
    ],
)
def test_quickbooks_settings_roles(client_for: Any, role: str, read: int, write: int) -> None:
    client = client_for(role)
    assert client.get("/api/v1/quickbooks-settings").status_code == read
    res = client.patch(
        "/api/v1/quickbooks-settings", {"labor_rate": "115.00", "terms": "Net 15"}, format="json"
    )
    assert res.status_code == write
    if write == 200:
        assert QuickBooksSettings.load().labor_rate == Decimal("115.00")


@pytest.mark.django_db
def test_quickbooks_settings_validation(client_for: Any) -> None:
    admin = client_for("admin")
    bad = admin.patch("/api/v1/quickbooks-settings", {"labor_rate": "-1"}, format="json")
    assert bad.status_code == 400
    bad = admin.patch("/api/v1/quickbooks-settings", {"tax_rate": "100"}, format="json")
    assert bad.status_code == 400


@pytest.mark.django_db
def test_flag_off_parts_leave_stock_at_once_and_invoicing_is_hidden(
    client_for: Any, part: Part, work_order: WorkOrder
) -> None:
    FeatureFlag.objects.update_or_create(key="work-order-invoicing", defaults={"enabled": False})
    mechanic = client_for("service")
    res = mechanic.post(f"{MOVES}/issue", body(part, work_order, "2"), format="json")
    assert res.status_code == 201
    assert res.json()["kind"] == "issue"
    assert stock.on_hand(part) == Decimal("8")
    assert client_for("admin").get(f"{WOS}/{work_order.pk}/final-invoice").status_code == 404
    assert client_for("admin").get("/api/v1/quickbooks-settings").status_code == 404


def test_iif_fields_are_cleaned() -> None:
    assert quickbooks.clean('Line one\tTab\r\nTwo "quoted"') == "Line one Tab Two 'quoted'"
