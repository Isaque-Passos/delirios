import { z } from "zod";
import { OrderStatus, PaymentAttemptStatus, RefundStatus, UserRole } from "@prisma/client";
import { lockOrderRow, prisma } from "@/lib/db/prisma";
import { requireRole } from "@/lib/auth/session";
import { recordAuditLog } from "@/lib/audit/audit";
import {
  nextRefundIdempotencyKey,
  sendRefundToProviderAndApply,
} from "@/lib/cancellations/service";
import { handleRouteError, jsonError, jsonOk, parseJsonBody } from "@/lib/http/api-utils";

const reconcileSchema = z.object({
  /**
   * REFUND_LATE_PAYMENT: estorna pagamento aprovado depois que a reserva venceu (pedido NEEDS_RECONCILIATION).
   * REFUND_DUPLICATE_PAYMENT: estorna uma segunda cobrança Pix paga para um pedido que já estava pago.
   */
  action: z.enum(["REFUND_LATE_PAYMENT", "REFUND_DUPLICATE_PAYMENT"]),
  paymentAttemptId: z.string().min(1).optional(),
  note: z.string().trim().min(3).max(400),
});

type PrepResult =
  | { error: string; status: 404 | 409 }
  | { reused: { id: string; status: RefundStatus } }
  | {
      refund: { id: string; amountCents: number; idempotencyKey: string };
      providerPaymentId: string;
      orderId: string;
    };

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const admin = await requireRole([UserRole.ADMIN]);
    const { id: orderId } = await context.params;
    const body = await parseJsonBody(request, reconcileSchema);

    const prep: PrepResult = await prisma.$transaction(async (tx) => {
      await lockOrderRow(tx, orderId);
      const order = await tx.order.findUnique({
        where: { id: orderId },
        include: {
          paymentAttempts: {
            where: { status: PaymentAttemptStatus.APPROVED },
            orderBy: [{ approvedAt: "asc" }, { createdAt: "asc" }],
          },
          refunds: true,
        },
      });
      if (!order) return { error: "Pedido não encontrado.", status: 404 as const };

      let targetAttempt: (typeof order.paymentAttempts)[number] | undefined;

      if (body.action === "REFUND_LATE_PAYMENT") {
        if (order.status !== OrderStatus.NEEDS_RECONCILIATION) {
          return { error: "Pedido não está pendente de reconciliação.", status: 409 as const };
        }
        targetAttempt = body.paymentAttemptId
          ? order.paymentAttempts.find((p) => p.id === body.paymentAttemptId)
          : order.paymentAttempts[order.paymentAttempts.length - 1];
      } else {
        if (!body.paymentAttemptId) {
          return { error: "Informe a cobrança duplicada a estornar.", status: 409 as const };
        }
        if (order.status !== OrderStatus.PAID) {
          return { error: "Estorno de cobrança duplicada exige pedido pago.", status: 409 as const };
        }
        // A primeira cobrança aprovada é a que pagou o pedido; só as seguintes são duplicadas
        const [payingAttempt, ...duplicates] = order.paymentAttempts;
        if (payingAttempt?.id === body.paymentAttemptId) {
          return { error: "Esta cobrança é a que pagou o pedido; use o fluxo de cancelamento.", status: 409 as const };
        }
        targetAttempt = duplicates.find((p) => p.id === body.paymentAttemptId);
      }

      if (!targetAttempt?.providerPaymentId) {
        return { error: "Pagamento aprovado não localizado.", status: 409 as const };
      }

      const attemptRefunds = order.refunds.filter((r) => r.paymentAttemptId === targetAttempt.id);
      const existingRefund = attemptRefunds.find(
        (r) => r.status === RefundStatus.APPROVED || r.status === RefundStatus.PROCESSING
      );
      if (existingRefund) {
        return { reused: existingRefund };
      }

      // Reembolso já criado e nunca confirmado: reenvia com a mesma chave idempotente
      const pendingRefund = attemptRefunds.find((r) => r.status === RefundStatus.PENDING);
      const refund =
        pendingRefund ??
        (await tx.refund.create({
          data: {
            orderId: order.id,
            paymentAttemptId: targetAttempt.id,
            idempotencyKey: await nextRefundIdempotencyKey(
              tx,
              targetAttempt.id,
              "delirio-reconcile-ref"
            ),
            amountCents: targetAttempt.amountCents,
            status: RefundStatus.PENDING,
            initiatedByUserId: admin.id,
          },
        }));

      await recordAuditLog(
        {
          actorUserId: admin.id,
          actorRole: admin.role,
          action:
            body.action === "REFUND_LATE_PAYMENT"
              ? "ORDER_RECONCILED_REFUND"
              : "ORDER_DUPLICATE_PAYMENT_REFUND",
          entityType: "Order",
          entityId: order.id,
          summary:
            body.action === "REFUND_LATE_PAYMENT"
              ? `Reconciliação de pagamento tardio estornada: ${body.note}`
              : `Cobrança Pix duplicada estornada: ${body.note}`,
          metadata: { paymentAttemptId: targetAttempt.id },
        },
        tx
      );

      return {
        refund,
        providerPaymentId: targetAttempt.providerPaymentId,
        orderId: order.id,
      };
    });

    if ("error" in prep) {
      return jsonError(prep.error, prep.status);
    }
    if ("reused" in prep) {
      return jsonOk({ refund: prep.reused, reused: true });
    }

    const updated = await sendRefundToProviderAndApply({
      refundId: prep.refund.id,
      providerPaymentId: prep.providerPaymentId,
      amountCents: prep.refund.amountCents,
      idempotencyKey: prep.refund.idempotencyKey,
      actorUserId: admin.id,
      actorRole: admin.role,
    });

    return jsonOk({ refund: updated });
  } catch (err) {
    return handleRouteError(err);
  }
}
