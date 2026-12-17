"""Money Bag transactions can settle a sales batch (đợt)."""

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("system", "0002_moneybagtransaction"),
    ]

    operations = [
        migrations.AddField(
            model_name="moneybagtransaction",
            name="batch_code",
            field=models.CharField(
                blank=True, db_index=True, max_length=50, null=True),
        ),
    ]
