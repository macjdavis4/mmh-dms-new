"""First and last name for individual customers. Two new columns with a
database default, so the running version (which doesn't know them) can keep
inserting rows."""

from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("customers", "0002_db_guards")]

    operations = [
        migrations.AddField(
            model_name="customer",
            name="first_name",
            field=models.CharField(blank=True, default="", db_default="", max_length=80),
        ),
        migrations.AddField(
            model_name="customer",
            name="last_name",
            field=models.CharField(blank=True, default="", db_default="", max_length=80),
        ),
    ]
