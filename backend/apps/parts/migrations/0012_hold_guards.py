from django.db import migrations

from apps.core.migration_ops import PreventHardDelete


class Migration(migrations.Migration):
    dependencies = [("parts", "0011_holds_and_line_work_order")]

    operations = [PreventHardDelete("parts_parthold")]
