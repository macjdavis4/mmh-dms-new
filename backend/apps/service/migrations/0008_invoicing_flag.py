"""Holding parts for work orders and the final invoice for QuickBooks are
behind the `work-order-invoicing` feature flag (on). Switched off, parts put
on a work order leave stock straight away, as before."""

from django.db import migrations


def add_flag(apps, schema_editor):  # type: ignore[no-untyped-def]
    FeatureFlag = apps.get_model("core", "FeatureFlag")
    if not FeatureFlag.objects.filter(key="work-order-invoicing").exists():
        FeatureFlag.objects.create(
            key="work-order-invoicing",
            description="Parts held for work orders; final invoice for QuickBooks",
            enabled=True,
        )


class Migration(migrations.Migration):
    dependencies = [
        ("service", "0007_final_invoice_guards"),
        ("core", "0004_audit_failure_actions"),
    ]

    operations = [migrations.RunPython(add_flag, migrations.RunPython.noop)]
