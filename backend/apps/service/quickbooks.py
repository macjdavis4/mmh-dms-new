"""The QuickBooks Desktop import file (IIF) for one work order's final invoice.

QuickBooks Desktop 2019 imports invoices from IIF: tab-separated text with a
header row per record type, one TRNS line for the invoice (what the customer
owes, to Accounts Receivable), one SPL line per invoice line (income, as a
negative amount), and ENDTRNS. The amounts of a transaction add up to zero.

Account, item and customer names must match the QuickBooks company file
exactly. They come from QuickBooksSettings, whose defaults are placeholders
until they're matched to the real file (see docs/MANUAL_STEPS.md)."""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import Any

TRNS_HEADER = (
    "!TRNS",
    "TRNSID",
    "TRNSTYPE",
    "DATE",
    "ACCNT",
    "NAME",
    "CLASS",
    "AMOUNT",
    "DOCNUM",
    "MEMO",
    "CLEAR",
    "TOPRINT",
    "NAMEISTAXABLE",
    "ADDR1",
    "ADDR2",
    "ADDR3",
    "ADDR4",
    "ADDR5",
    "TERMS",
    "PONUM",
)
SPL_HEADER = (
    "!SPL",
    "SPLID",
    "TRNSTYPE",
    "DATE",
    "ACCNT",
    "NAME",
    "CLASS",
    "AMOUNT",
    "DOCNUM",
    "MEMO",
    "CLEAR",
    "QNTY",
    "PRICE",
    "INVITEM",
    "TAXABLE",
    "EXTRA",
)
END_HEADER = ("!ENDTRNS",)
# QuickBooks Desktop reads IIF as Windows text.
ENCODING = "cp1252"
NEWLINE = "\r\n"


@dataclass(frozen=True)
class Line:
    """One invoice line: labor or a part."""

    kind: str  # "labor" | "part"
    item: str  # QuickBooks item name
    account: str  # QuickBooks income account
    description: str
    quantity: Decimal
    unit_price: Decimal
    amount: Decimal
    taxable: bool


@dataclass(frozen=True)
class Invoice:
    number: str
    invoice_date: date
    customer: str
    address: tuple[str, ...]
    po_number: str
    memo: str
    lines: tuple[Line, ...]
    tax: Decimal
    tax_rate: Decimal
    total: Decimal
    taxable_customer: bool


def clean(value: Any) -> str:
    """No tabs or line breaks inside a field (they'd split the record), no
    double quotes (QuickBooks treats them specially), trimmed."""
    text = re.sub(r"[\t\r\n]+", " ", str(value or ""))
    return text.replace('"', "'").strip()


def _money(value: Decimal) -> str:
    return f"{value:.2f}"


def _qty(value: Decimal) -> str:
    text = f"{value.normalize():f}"
    return text


def _row(*fields: Any) -> str:
    return "\t".join(clean(f) for f in fields)


def build(invoice: Invoice, settings: Any) -> str:
    """The whole file as text (CRLF line endings)."""
    day = invoice.invoice_date.strftime("%m/%d/%Y")
    qb_class = settings.qb_class
    address = (invoice.customer, *invoice.address)[:5]
    address = address + ("",) * (5 - len(address))
    rows = [
        "\t".join(TRNS_HEADER),
        "\t".join(SPL_HEADER),
        "\t".join(END_HEADER),
        _row(
            "TRNS",
            "",
            "INVOICE",
            day,
            settings.ar_account,
            invoice.customer,
            qb_class,
            _money(invoice.total),
            invoice.number,
            invoice.memo,
            "N",
            "Y",
            "Y" if invoice.taxable_customer else "N",
            *address,
            settings.terms,
            invoice.po_number,
        ),
    ]
    for line in invoice.lines:
        rows.append(
            _row(
                "SPL",
                "",
                "INVOICE",
                day,
                line.account,
                "",
                qb_class,
                _money(-line.amount),
                invoice.number,
                line.description,
                "N",
                _qty(-line.quantity),
                _money(line.unit_price),
                line.item,
                "Y" if line.taxable else "N",
                "",
            )
        )
    rows.append(
        _row(
            "SPL",
            "",
            "INVOICE",
            day,
            settings.tax_account,
            settings.tax_agency,
            "",
            _money(-invoice.tax),
            invoice.number,
            "Maine sales tax",
            "N",
            "",
            f"{_qty(invoice.tax_rate)}%",
            settings.tax_item,
            "N",
            "AUTOSTAX",
        )
    )
    rows.append("ENDTRNS")
    return NEWLINE.join(rows) + NEWLINE
