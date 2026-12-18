"""Customer identity rework.

- phone nullable (contact-only profiles), unique among live
  customers when present; blank phones become NULL.
- offer_note (ưu đãi riêng).
- CustomerContact.normalized_value backfilled with the canonical
  handle (lowercase, @/URL prefixes stripped) used for identity
  resolution; contact_value is rewritten to the same value.
- LoyaltyPointTransaction ledger table (backfilled in orders 0006).
"""

import django.db.models.deletion
from django.conf import settings
from django.db import migrations, models

from apps.customer.models import (
    normalize_contact_handle, normalize_phone_value,
)


def normalize_existing(apps, schema_editor):
    Customer = apps.get_model("customer", "Customer")
    CustomerContact = apps.get_model("customer", "CustomerContact")
    for customer in Customer.objects.all().iterator():
        phone = normalize_phone_value(customer.phone)
        if phone != customer.phone:
            Customer.objects.filter(pk=customer.pk).update(phone=phone)
    contacts = CustomerContact.objects.select_related(
        "contact_platform").all()
    for contact in contacts.iterator():
        normalized = normalize_contact_handle(
            contact.contact_platform.code, contact.contact_value)
        CustomerContact.objects.filter(pk=contact.pk).update(
            normalized_value=normalized,
            contact_value=normalized or contact.contact_value)



class Migration(migrations.Migration):

    dependencies = [
        ('customer', '0003_customer_loyalty_points'),
        ('orders', '0005_order_completed_stock_deducted'),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.CreateModel(
            name='LoyaltyPointTransaction',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('created_at', models.DateTimeField(auto_now_add=True, db_index=True, null=True)),
                ('updated_at', models.DateTimeField(auto_now=True, null=True)),
                ('deleted_at', models.DateTimeField(blank=True, db_index=True, null=True)),
                ('transaction_type', models.CharField(choices=[('EARN', 'Tích điểm'), ('REVERSE', 'Thu hồi điểm'), ('REDEEM', 'Đổi điểm'), ('ADJUSTMENT', 'Điều chỉnh'), ('MERGE', 'Gộp khách hàng')], db_index=True, max_length=20)),
                ('points', models.IntegerField()),
                ('balance_after', models.IntegerField()),
                ('product_total', models.DecimalField(blank=True, decimal_places=2, max_digits=14, null=True)),
                ('note', models.TextField(blank=True, null=True)),
            ],
            options={
                'db_table': 'loyalty_point_transactions',
                'ordering': ['-created_at', '-id'],
            },
        ),
        migrations.AddField(
            model_name='customer',
            name='offer_note',
            field=models.TextField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name='customercontact',
            name='normalized_value',
            field=models.CharField(blank=True, db_index=True, default='', max_length=255),
        ),
        migrations.AlterField(
            model_name='customer',
            name='phone',
            field=models.CharField(blank=True, max_length=20, null=True),
        ),
        migrations.AlterField(
            model_name='customeraddress',
            name='receiver_phone',
            field=models.CharField(blank=True, max_length=20, null=True),
        ),
        migrations.AddIndex(
            model_name='customercontact',
            index=models.Index(fields=['contact_platform', 'normalized_value'], name='idx_customer_contact_identity'),
        ),
        migrations.AddConstraint(
            model_name='customer',
            constraint=models.UniqueConstraint(condition=models.Q(('phone__isnull', False), models.Q(('phone', ''), _negated=True), ('deleted_at__isnull', True)), fields=('phone',), name='uniq_customer_phone_when_present'),
        ),
        migrations.AddField(
            model_name='loyaltypointtransaction',
            name='created_by',
            field=models.ForeignKey(blank=True, db_column='created_by', null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='%(class)s_created', to=settings.AUTH_USER_MODEL),
        ),
        migrations.AddField(
            model_name='loyaltypointtransaction',
            name='customer',
            field=models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='loyalty_transactions', to='customer.customer'),
        ),
        migrations.AddField(
            model_name='loyaltypointtransaction',
            name='deleted_by',
            field=models.ForeignKey(blank=True, db_column='deleted_by', null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='%(class)s_deleted', to=settings.AUTH_USER_MODEL),
        ),
        migrations.AddField(
            model_name='loyaltypointtransaction',
            name='order',
            field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='loyalty_transactions', to='orders.order'),
        ),
        migrations.AddField(
            model_name='loyaltypointtransaction',
            name='updated_by',
            field=models.ForeignKey(blank=True, db_column='updated_by', null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='%(class)s_updated', to=settings.AUTH_USER_MODEL),
        ),
        migrations.AddIndex(
            model_name='loyaltypointtransaction',
            index=models.Index(fields=['customer', '-created_at'], name='idx_loyalty_customer_created'),
        ),
        migrations.RunPython(normalize_existing,
                             migrations.RunPython.noop),
    ]
