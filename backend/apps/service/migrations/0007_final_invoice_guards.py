from django.db import migrations

from apps.core.migration_ops import PreventHardDelete


class Migration(migrations.Migration):
    dependencies = [("service", "0006_final_invoices")]

    operations = [
        PreventHardDelete("service_workorderinvoice"),
        PreventHardDelete("service_quickbookssettings"),
    ]
