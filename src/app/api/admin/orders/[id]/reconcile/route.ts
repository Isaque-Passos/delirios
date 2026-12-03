import { z } from "zod";
import { OrderStatus, RefundStatus, UserRole } from "@prisma/client";
import { lockOrderRow, prisma } from "@/lib/db/prisma";
import { requireRole } from "@/lib/auth/session";
import { recordAuditLog } from "@/lib/audit/audit";
import { resolvePixPaymentGateway } from "@/lib/payments/provider";
import { handleRouteError, jsonError, jsonOk, parseJsonBody } from "@/lib/http/api-utils";

const reconcileSchema = z.object({
  action: z.enum(["REFUND_LATE_PAYMENT"]),
  note: z.string().trim().min(3).max(400),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const admin = await requireRole([UserRole.ADMIN]);
    const { id: orderId } = await context.params;
    const body = await parseJsonBody(request, reconcileSchema);

    const prep = await prisma.$transaction(async (tx) => {
      await lockOrderRow(tx, orderId);
      const order = await tx.order.findUnique({
        where: { id: orderId },
        include: {
          paymentAttempts: { where: { status: "APPROVED" }, orderBy: { createdAt: "desc" } },
          refunds: true,
        },
      });
      if (!order) return { error: "Pedido não encontrado.", status: 404 as const };
      if (order.status !== OrderStatus.NEEDS_RECONCILIATION) {
        return { error: "Pedido não está pendente de reconciliação.", status: 409 as const };
      }

      const existingRefund = order.refunds.find(
        (r) => r.status === RefundStatus.APPROVED || r.status === RefundStatus.PROCESSING
      );
      if (existingRefund) {
        return { reused: existingRefund };
      }

      const approvedPayment = order.paymentAttempts[0];
      if (!approvedPayment?.providerPaymentId) {
        return { error: "Pagamento aprovado não localizado.", status: 409 as const };
      }

      const refund = await tx.refund.create({
        data: {
          orderId: order.id,
          paymentAttemptId: approvedPayment.id,
          idempotencyKey: `delirio-reconcile-ref-${approvedPayment.id}`,
          amountCents: approvedPayment.amountCents,
          status: RefundStatus.PENDING,
          initiatedByUserId: admin.id,
        },
      });

      return { refund, approvedPayment, order };
    });

    if ("error" in prep) {
      return jsonError(prep.error!, prep.status);
    }
    if ("reused" in prep) {
      return jsonOk({ refund: prep.reused, reused: true });
    }

    const gateway = resolvePixPaymentGateway();
    const res = await gateway.createRefund({
      providerPaymentId: prep.approvedPayment.providerPaymentId!,
      amountCents: prep.refund.amountCents,
      idempotencyKey: prep.refund.idempotencyKey,
    });

    const refundStatus =
      res.status === "APPROVED"
        ? RefundStatus.APPROVED
        : res.status === "FAILED"
        ? RefundStatus.FAILED
        : RefundStatus.PROCESSING;

    const updated = await prisma.$transaction(async (tx) => {
      const r = await tx.refund.update({
        where: { id: prep.refund.id },
        data: {
          providerRefundId: res.providerRefundId,
          status: refundStatus,
          rawResponseJson: res.rawResponse as object,
          confirmedAt: refundStatus === RefundStatus.APPROVED ? new Date() : null,
        },
      });

      if (refundStatus === RefundStatus.APPROVED) {
        await tx.order.update({
          where: { id: prep.order.id },
          data: { status: OrderStatus.REFUNDED },
        });
      }

      await recordAuditLog(
        {
          actorUserId: admin.id,
          actorRole: admin.role,
          action: "ORDER_RECONCILED_REFUND",
          entityType: "Order",
          entityId: prep.order.id,
          summary: `Reconciliação de pagamento tardio estornada: ${body.note}`,
        },
        tx
      );

      return r;
    });

    return jsonOk({ refund: updated });
  } catch (err) {
    return handleRouteError(err);
  }
}
