from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [("billing", "0004_nullable_invoice_discount")]

    operations = [
        migrations.AlterField(
            model_name="invoice",
            name="patient",
            field=models.ForeignKey(
                blank=True,
                null=True,
                on_delete=models.RESTRICT,
                related_name="invoices",
                to="patients.patient",
            ),
        ),
        migrations.AddField(
            model_name="invoice",
            name="customer_name",
            field=models.CharField(blank=True, max_length=200),
        ),
        migrations.AddField(
            model_name="invoice",
            name="customer_phone",
            field=models.CharField(blank=True, max_length=30),
        ),
    ]
