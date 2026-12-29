from rest_framework import serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response
from django.db import transaction
from django.db.models import F, Prefetch, Q, Sum
from django.utils import timezone

from consultations.models import Consultation
from laboratory.models import LabRequest
from prescriptions.models import PrescriptionItem
from users.roles import CASHIER, PHARMACIST, RECEPTIONIST
from users.models import User
from audit.models import AuditLog
from audit.services import log_record_action, snapshot_payment
from notifications.models import Notification
from notifications.service import send_notification
from pharmacy.models import MedicationBatch, StockMovement
from pharmacy.models import Medication
from services.models import MedicalService

from .models import (
    BillingItem,
    Invoice,
    InvoiceItem,
    Payment,
)

from .serializers import (
    BillingItemSerializer,
    InvoiceSerializer,
    InvoiceItemSerializer,
    PaymentSerializer,
)

BILLING_STAFF = [RECEPTIONIST, CASHIER, PHARMACIST]


class PharmacySaleLineInputSerializer(serializers.Serializer):
    medication = serializers.IntegerField(min_value=1)
    quantity = serializers.IntegerField(min_value=1)


class PharmacySaleInputSerializer(serializers.Serializer):
    lines = PharmacySaleLineInputSerializer(many=True, allow_empty=False)
    payment_method = serializers.ChoiceField(choices=Payment.PaymentMethod.choices)
    customer_name = serializers.CharField(max_length=200, required=False, allow_blank=True)
    customer_phone = serializers.CharField(max_length=30, required=False, allow_blank=True)


def _invoice_item_stock_reference(item):
    return f"{item.invoice.invoice_number}#{item.pk}"


def _deduct_invoice_item_stock(item, user):
    """Décrémente les lots FEFO pour une vente comptoir (hors ordonnance déjà délivrée)."""
    if not item.medication_id or item.prescription_item_id:
        return
    batches = list(
        MedicationBatch.objects.select_for_update()
        .filter(medication_id=item.medication_id, quantity__gt=0)
        .filter(
            Q(expiration_date__isnull=True)
            | Q(expiration_date__gte=timezone.localdate())
        )
        .order_by(F("expiration_date").asc(nulls_last=True), "id")
    )
    if sum(batch.quantity for batch in batches) < item.quantity:
        raise ValidationError(
            {"quantity": f"Stock insuffisant pour {item.medication.name}."}
        )
    remaining = item.quantity
    reference = _invoice_item_stock_reference(item)
    for batch in batches:
        if not remaining:
            break
        taken = min(batch.quantity, remaining)
        batch.quantity -= taken
        batch.save(update_fields=["quantity"])
        StockMovement.objects.create(
            medication=item.medication,
            batch=batch,
            movement_type=StockMovement.MovementType.OUT,
            quantity=taken,
            reason="Vente pharmacie",
            reference=reference,
            performed_by=user,
        )
        remaining -= taken


def _restore_invoice_item_stock(item, user):
    """Restaure les lots consommés par une ligne de vente au comptoir."""
    reference = _invoice_item_stock_reference(item)
    already_returned = dict(
        StockMovement.objects.filter(
            reference=reference,
            movement_type=StockMovement.MovementType.RETURN,
        )
        .values_list("batch_id")
        .annotate(total=Sum("quantity"))
    )
    outgoing = StockMovement.objects.select_related("batch").filter(
        reference=reference,
        movement_type=StockMovement.MovementType.OUT,
    )
    for movement in outgoing:
        if movement.batch_id is None:
            continue
        quantity_to_return = movement.quantity - already_returned.get(movement.batch_id, 0)
        if quantity_to_return <= 0:
            continue
        batch = MedicationBatch.objects.select_for_update().get(pk=movement.batch_id)
        batch.quantity += quantity_to_return
        batch.save(update_fields=["quantity"])
        StockMovement.objects.create(
            medication=movement.medication,
            batch=batch,
            movement_type=StockMovement.MovementType.RETURN,
            quantity=quantity_to_return,
            reason="Annulation vente pharmacie",
            reference=reference,
            performed_by=user,
        )


def _notify_billing_staff(title, message, notif_type):
    for user in User.objects.filter(
        role__in=BILLING_STAFF,
        status=User.Status.ACTIVE,
    ):
        send_notification(
            user=user,
            title=title,
            message=message,
            notif_type=notif_type,
        )


class BillingItemViewSet(viewsets.ModelViewSet):

    queryset = BillingItem.objects.all()

    serializer_class = BillingItemSerializer

    read_roles = BILLING_STAFF
    write_roles = []  # catalogue des tarifs : ADMIN uniquement

    filterset_fields = ["category", "is_active"]
    search_fields = ["name", "description", "category"]
    ordering_fields = ["id", "name", "price"]
    ordering = ["name"]


class InvoiceViewSet(viewsets.ModelViewSet):

    queryset = Invoice.objects.select_related("patient", "service").prefetch_related(
        Prefetch(
            "items",
            queryset=InvoiceItem.objects.select_related(
                "service",
                "doctor__user",
                "doctor__service",
                "consultation",
                "lab_request",
                "prescription_item__prescription",
            ),
        )
    )

    serializer_class = InvoiceSerializer

    read_roles = BILLING_STAFF
    write_roles = BILLING_STAFF
    # DELETE : ADMIN uniquement (une facture s'annule via son statut)

    filterset_fields = {
        "status": ["exact"],
        "patient": ["exact"],
        "service": ["exact"],
        "invoice_date": ["gte", "lte"],
    }
    search_fields = [
        "invoice_number",
        "patient__first_name",
        "patient__last_name",
        "patient__patient_number",
        "customer_name",
    ]
    ordering_fields = ["id", "invoice_date", "total", "balance"]
    ordering = ["-invoice_date"]

    def perform_create(self, serializer):
        with transaction.atomic():
            if not serializer.validated_data.get("patient") and not serializer.validated_data.get("customer_name"):
                raise ValidationError(
                    {"customer_name": "Indiquez un patient ou le nom du client pour cette vente."}
                )
            invoice = serializer.save(created_by=self.request.user)
            self._add_unbilled_activities(invoice)
            _notify_billing_staff(
                title="Nouvelle facture",
                message=(
                    f"La facture {invoice.invoice_number} a été créée pour "
                    f"{invoice.patient.first_name + ' ' + invoice.patient.last_name if invoice.patient else invoice.customer_name} "
                    f"(montant : {invoice.total})."
                ),
                notif_type=Notification.Type.INVOICE,
            )
            # Reuse the fully eager-loaded list queryset for the create response;
            # nested invoice lines otherwise fetch their doctor/service per row.
            serializer.instance = self.get_queryset().get(pk=invoice.pk)

    @action(detail=False, methods=["post"], url_path="pharmacy-sale")
    def pharmacy_sale(self, request):
        """Encaisse un panier pharmacie et met à jour facture, paiement et lots atomiquement."""
        sale = PharmacySaleInputSerializer(data=request.data)
        sale.is_valid(raise_exception=True)
        lines = sale.validated_data["lines"]

        with transaction.atomic():
            medication_ids = {line["medication"] for line in lines}
            medications = {
                medication.pk: medication
                for medication in Medication.objects.select_for_update().filter(
                    pk__in=medication_ids, is_active=True
                )
            }
            if len(medications) != len(medication_ids):
                raise ValidationError(
                    {"lines": "Un médicament sélectionné est introuvable ou inactif."}
                )

            service = MedicalService.objects.filter(
                is_active=True, name__icontains="pharm"
            ).order_by("id").first()
            invoice_serializer = InvoiceSerializer(
                data={
                    "customer_name": sale.validated_data.get("customer_name", "").strip(),
                    "customer_phone": sale.validated_data.get("customer_phone", "").strip(),
                    "service": service.pk if service else None,
                }
            )
            invoice_serializer.is_valid(raise_exception=True)
            invoice = invoice_serializer.save(created_by=request.user)

            total = 0
            for line in lines:
                medication = medications[line["medication"]]
                item = InvoiceItem.objects.create(
                    invoice=invoice,
                    medication=medication,
                    description=medication.name,
                    quantity=line["quantity"],
                    unit_price=medication.unit_price,
                    service=service,
                )
                _deduct_invoice_item_stock(item, request.user)
                total += item.total

            if total <= 0:
                raise ValidationError(
                    {"lines": "Le panier doit avoir un montant supérieur à zéro."}
                )
            payment_serializer = PaymentSerializer(
                data={
                    "invoice": invoice.pk,
                    "amount": total,
                    "payment_method": sale.validated_data["payment_method"],
                }
            )
            payment_serializer.is_valid(raise_exception=True)
            payment = payment_serializer.save(received_by=request.user)
            invoice.recalculate_totals()

            _notify_billing_staff(
                title="Vente pharmacie",
                message=f"Vente {invoice.invoice_number} encaissée ({total}).",
                notif_type=Notification.Type.PAYMENT,
            )
            log_record_action(
                actor=request.user,
                action=AuditLog.Action.CREATE,
                table_name="billing.Invoice",
                record_id=invoice.pk,
                new={
                    "invoice_number": invoice.invoice_number,
                    "total": str(total),
                    "payment": payment.payment_number,
                },
                request=request,
            )
            return Response(
                {
                    "invoice_id": invoice.pk,
                    "invoice_number": invoice.invoice_number,
                    "payment_id": payment.pk,
                    "payment_number": payment.payment_number,
                    "total": str(total),
                },
                status=status.HTTP_201_CREATED,
            )

    @transaction.atomic
    def perform_update(self, serializer):
        invoice = serializer.instance
        next_status = serializer.validated_data.get("status", invoice.status)
        if invoice.status == Invoice.Status.CANCELLED and next_status != Invoice.Status.CANCELLED:
            raise ValidationError({"status": "Une facture annulée ne peut pas être réactivée."})
        if next_status == Invoice.Status.CANCELLED and invoice.status != Invoice.Status.CANCELLED:
            for item in invoice.items.select_related("medication", "invoice"):
                _restore_invoice_item_stock(item, self.request.user)
        invoice = serializer.save()
        invoice.recalculate_totals()

    @staticmethod
    def _add_unbilled_activities(invoice):
        pending_items = []
        consultation_items = (
            Consultation.objects.select_for_update(of=("self",))
            .filter(
                patient=invoice.patient,
                status__in=(Consultation.Status.OPEN, Consultation.Status.COMPLETED),
                doctor__consultation_fee__gt=0,
            )
            .select_related("doctor__user", "doctor__service")
            .order_by("consultation_date", "id")
        )
        invoiced_consultations = set(
            InvoiceItem.objects.filter(consultation__in=consultation_items)
            .exclude(invoice__status=Invoice.Status.CANCELLED)
            .values_list("consultation_id", flat=True)
        )
        for consultation in consultation_items:
            if consultation.pk in invoiced_consultations:
                continue
            doctor = consultation.doctor
            doctor_name = doctor.user.get_full_name() or doctor.user.username
            pending_items.append(
                InvoiceItem(
                    invoice=invoice,
                    consultation=consultation,
                    doctor=doctor,
                    service=doctor.service,
                    description=f"Consultation - Dr {doctor_name}",
                    unit_price=doctor.consultation_fee,
                    total=doctor.consultation_fee,
                )
            )

        exam_items = (
            LabRequest.objects.select_for_update(of=("self",))
            .filter(
                patient=invoice.patient,
                status=LabRequest.Status.VALIDATED,
                lab_test__price__gt=0,
            )
            .select_related("lab_test__service", "doctor__user")
            .order_by("requested_at", "id")
        )
        invoiced_requests = set(
            InvoiceItem.objects.filter(lab_request__in=exam_items)
            .exclude(invoice__status=Invoice.Status.CANCELLED)
            .values_list("lab_request_id", flat=True)
        )
        for request in exam_items:
            if request.pk in invoiced_requests:
                continue
            pending_items.append(
                InvoiceItem(
                    invoice=invoice,
                    lab_request=request,
                    doctor=request.doctor,
                    service=request.lab_test.service,
                    description=request.lab_test.name,
                    unit_price=request.lab_test.price,
                    total=request.lab_test.price,
                )
            )

        dispensed_items = (
            PrescriptionItem.objects.select_for_update(of=("self",))
            .filter(
                prescription__patient=invoice.patient,
                prescription__status__in=(
                    "PARTIALLY_DISPENSED",
                    "DISPENSED",
                ),
                dispensed_quantity__gt=0,
                medication__unit_price__gt=0,
            )
            .select_related(
                "medication",
                "prescription__doctor__user",
                "prescription__doctor__service",
            )
            .order_by("prescription__prescription_date", "id")
        )
        billed_quantities = dict(
            InvoiceItem.objects.filter(prescription_item__in=dispensed_items)
            .exclude(invoice__status=Invoice.Status.CANCELLED)
            .values_list("prescription_item_id")
            .annotate(total=Sum("quantity"))
        )
        for item in dispensed_items:
            billed_quantity = billed_quantities.get(item.pk, 0)
            quantity_to_bill = item.dispensed_quantity - billed_quantity
            if quantity_to_bill <= 0:
                continue
            line_total = item.medication.unit_price * quantity_to_bill
            pending_items.append(
                InvoiceItem(
                    invoice=invoice,
                    prescription_item=item,
                    medication=item.medication,
                    doctor=item.prescription.doctor,
                    description=item.medication.name,
                    quantity=quantity_to_bill,
                    unit_price=item.medication.unit_price,
                    total=line_total,
                )
            )

        if pending_items:
            InvoiceItem.objects.bulk_create(pending_items)
            invoice.recalculate_totals()

    @transaction.atomic
    def perform_destroy(self, instance):
        # Payment.invoice est en RESTRICT : supprimer une facture payée exploserait
        # en 500 (RestrictedError). On refuse proprement ; l'annulation se fait
        # via le statut CANCELLED.
        if instance.payments.exists():
            raise ValidationError(
                {
                    "detail": (
                        "Impossible de supprimer une facture qui a des paiements. "
                        "Utilisez plutôt le statut « Annulée »."
                    )
                }
            )
        for item in instance.items.select_related("medication", "invoice"):
            _restore_invoice_item_stock(item, self.request.user)
        instance.delete()


class InvoiceItemViewSet(viewsets.ModelViewSet):

    queryset = InvoiceItem.objects.select_related(
        "invoice",
        "service",
        "doctor__user",
        "consultation",
        "lab_request",
        "prescription_item__prescription",
    )

    serializer_class = InvoiceItemSerializer

    read_roles = BILLING_STAFF
    write_roles = BILLING_STAFF
    delete_roles = BILLING_STAFF  # retirer une ligne d'une facture en cours

    filterset_fields = ["invoice"]
    ordering = ["id"]

    @transaction.atomic
    def perform_create(self, serializer):
        invoice = serializer.validated_data["invoice"]
        item = serializer.save(service=invoice.service)
        _deduct_invoice_item_stock(item, self.request.user)

    @transaction.atomic
    def perform_update(self, serializer):
        previous_invoice = serializer.instance.invoice
        next_medication = serializer.validated_data.get(
            "medication", serializer.instance.medication
        )
        if (
            (next_medication.pk if next_medication else None)
            != serializer.instance.medication_id
            or (
                serializer.instance.medication_id
                and serializer.validated_data.get("quantity", serializer.instance.quantity)
                != serializer.instance.quantity
            )
        ):
            raise ValidationError(
                {"quantity": "Retirez puis recréez une ligne médicament pour ajuster le stock."}
            )
        item = serializer.save()
        item.invoice.recalculate_totals()
        if previous_invoice.pk != item.invoice_id:
            previous_invoice.recalculate_totals()

    @transaction.atomic
    def perform_destroy(self, instance):
        invoice = instance.invoice
        _restore_invoice_item_stock(instance, self.request.user)
        instance.delete()
        invoice.recalculate_totals()


class PaymentViewSet(viewsets.ModelViewSet):

    queryset = Payment.objects.select_related(
        "invoice__patient", "invoice__service", "received_by"
    )

    serializer_class = PaymentSerializer

    read_roles = BILLING_STAFF
    write_roles = BILLING_STAFF
    # DELETE : ADMIN uniquement (trace comptable)

    filterset_fields = {
        "invoice": ["exact"],
        "status": ["exact"],
        "payment_method": ["exact"],
        "payment_date": ["gte", "lte"],
    }
    search_fields = ["payment_number", "reference"]
    ordering_fields = ["id", "payment_date", "amount"]
    ordering = ["-payment_date"]

    def perform_create(self, serializer):
        with transaction.atomic():
            payment = serializer.save(received_by=self.request.user)
            payment.invoice.recalculate_totals()
            if payment.status == Payment.Status.COMPLETED:
                _notify_billing_staff(
                    title="Paiement reçu",
                    message=(
                        f"Le paiement {payment.payment_number} de {payment.amount} "
                        f"a été enregistré pour la facture "
                        f"{payment.invoice.invoice_number}."
                    ),
                    notif_type=Notification.Type.PAYMENT,
                )
            log_record_action(
                actor=self.request.user,
                action=AuditLog.Action.CREATE,
                table_name="billing.Payment",
                record_id=payment.pk,
                new=snapshot_payment(payment),
                request=self.request,
            )

    @transaction.atomic
    def perform_update(self, serializer):
        old_invoice = serializer.instance.invoice
        old = snapshot_payment(serializer.instance)
        payment = serializer.save()
        payment.invoice.recalculate_totals()
        if old_invoice.pk != payment.invoice_id:
            old_invoice.recalculate_totals()
        log_record_action(
            actor=self.request.user,
            action=AuditLog.Action.UPDATE,
            table_name="billing.Payment",
            record_id=payment.pk,
            old=old,
            new=snapshot_payment(payment),
            request=self.request,
        )

    @transaction.atomic
    def perform_destroy(self, instance):
        old = snapshot_payment(instance)
        invoice = instance.invoice
        payment_id = instance.pk
        instance.delete()
        invoice.recalculate_totals()
        log_record_action(
            actor=self.request.user,
            action=AuditLog.Action.DELETE,
            table_name="billing.Payment",
            record_id=payment_id,
            old=old,
            request=self.request,
        )
