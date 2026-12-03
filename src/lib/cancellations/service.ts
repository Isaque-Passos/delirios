import {
  CancellationStatus,
  InventoryMovementType,
  OrderStatus,
  OrderType,
  PhysicalReturnStatus,
  RefundStatus,
  TicketStatus,
  UserRole,
} from "@prisma/client";
import { lockOrderRow, lockProductVariantRows, prisma } from "@/lib/db/prisma";
import { recordAuditLog } from "@/lib/audit/audit";
import { resolvePixPaymentGateway } from "@/lib/payments/provider";

export class CancellationDomainError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export async function createCancellationRequest(params: {
  orderId: string;
  userId: string;
  reason: string;
}) {
  const reason = params.reason.trim();
  if (reason.length < 5) {
    throw new CancellationDomainError("Descreva o motivo da solicitação de cancelamento.", 400);
  }

  return prisma.$transaction(async (tx) => {
    await lockOrderRow(tx, params.orderId);
    const order = await tx.order.findUnique({
      where: { id: params.orderId },
      include: {
        cancellations: true,
        tickets: true,
      },
    });

    if (!order) {
      throw new CancellationDomainError("Pedido não encontrado.", 404);
    }
    if (order.userId !== params.userId) {
      throw new CancellationDomainError("Você só pode solicitar cancelamento dos próprios pedidos.", 403);
    }
    if (order.status !== OrderStatus.PAID && order.status !== OrderStatus.NEEDS_RECONCILIATION) {
      throw new CancellationDomainError(
        "Somente pedidos pagos ou em reconciliação aceitam solicitação formal de cancelamento.",
        409
      );
    }

    const openReq = order.cancellations.find(
      (c) =>
        c.status === CancellationStatus.REQUESTED ||
        c.status === CancellationStatus.UNDER_REVIEW ||
        c.status === CancellationStatus.APPROVED ||
        c.status === CancellationStatus.COMPLETED
    );
    if (openReq) {
      throw new CancellationDomainError(
        "Já existe uma solicitação de cancelamento registrada para este pedido.",
        409
      );
    }

    const reqRecord = await tx.cancellationRequest.create({
      data: {
        orderId: order.id,
        userId: params.userId,
        reason,
        status: CancellationStatus.REQUESTED,
        physicalReturnRequired: order.orderType === OrderType.PRODUCT,
        physicalReturnStatus:
          order.orderType === OrderType.PRODUCT
            ? PhysicalReturnStatus.PENDING
            : PhysicalReturnStatus.NOT_APPLICABLE,
      },
    });

    await recordAuditLog(
      {
        actorUserId: params.userId,
        actorRole: UserRole.BUYER,
        action: "CANCELLATION_REQUESTED",
        entityType: "CancellationRequest",
        entityId: reqRecord.id,
        summary: `Solicitação de cancelamento aberta para o pedido ${order.code}`,
      },
      tx
    );

    return reqRecord;
  });
}

/**
 * Decisão administrativa de cancelamento e disparo idempotente de reembolso.
 * - Impede múltiplos reembolsos para o mesmo pedido/pagamento.
 * - Bloqueia automaticamente ingressos reembolsados na portaria.
 * - Exige decisão explícita quando algum ingresso já foi utilizado.
 * - NÃO devolve automaticamente produto ao estoque vendável ao reembolsar.
 */
export async function decideCancellationAndRefund(params: {
  cancellationRequestId: string;
  adminUserId: string;
  adminRole: UserRole;
  decision: "APPROVE_WITH_REFUND" | "REJECT";
  adminDecisionNote: string;
  allowUsedTicketOverride?: boolean;
}) {
  if (params.adminRole !== UserRole.ADMIN) {
    throw new CancellationDomainError("Apenas administradores podem decidir cancelamentos.", 403);
  }

  const note = params.adminDecisionNote.trim();
  if (note.length < 3) {
    throw new CancellationDomainError("Informe uma justificativa administrativa.", 400);
  }

  if (params.decision === "REJECT") {
    return prisma.$transaction(async (tx) => {
      const req = await tx.cancellationRequest.findUnique({
        where: { id: params.cancellationRequestId },
      });
      if (!req) throw new CancellationDomainError("Solicitação não encontrada.", 404);
      if (req.status !== CancellationStatus.REQUESTED && req.status !== CancellationStatus.UNDER_REVIEW) {
        throw new CancellationDomainError("Solicitação já finalizada.", 409);
      }

      const updated = await tx.cancellationRequest.update({
        where: { id: req.id },
        data: {
          status: CancellationStatus.REJECTED,
          adminDecisionNote: note,
          decidedByUserId: params.adminUserId,
          decidedAt: new Date(),
        },
      });

      await recordAuditLog(
        {
          actorUserId: params.adminUserId,
          actorRole: params.adminRole,
          action: "CANCELLATION_REJECTED",
          entityType: "CancellationRequest",
          entityId: req.id,
          summary: `Cancelamento recusado: ${note}`,
        },
        tx
      );

      return { cancellation: updated, refund: null };
    });
  }

  // Passo 1 (transacional): validar regras, bloquear pedido/pagamento e criar registro Refund idempotente
  const prep = await prisma.$transaction(async (tx) => {
    const req = await tx.cancellationRequest.findUnique({
      where: { id: params.cancellationRequestId },
    });
    if (!req) throw new CancellationDomainError("Solicitação não encontrada.", 404);

    await lockOrderRow(tx, req.orderId);

    const order = await tx.order.findUnique({
      where: { id: req.orderId },
      include: {
        tickets: true,
        paymentAttempts: { orderBy: { createdAt: "desc" } },
        refunds: true,
      },
    });
    if (!order) throw new CancellationDomainError("Pedido não encontrado.", 404);

    if (
      order.tickets.some((t) => t.status === TicketStatus.USED) &&
      !params.allowUsedTicketOverride
    ) {
      throw new CancellationDomainError(
        "Ingresso já utilizado na portaria exige tratamento administrativo explícito.",
        409
      );
    }

    const existingActiveRefund = order.refunds.find(
      (r) =>
        r.status === RefundStatus.APPROVED ||
        r.status === RefundStatus.PROCESSING ||
        r.status === RefundStatus.PENDING
    );
    if (existingActiveRefund) {
      return {
        alreadyExists: true as const,
        cancellation: req,
        refund: existingActiveRefund,
        providerPaymentId: null as string | null,
      };
    }

    const approvedPayment = order.paymentAttempts.find((p) => p.status === "APPROVED");
    if (!approvedPayment || !approvedPayment.providerPaymentId) {
      throw new CancellationDomainError("Nenhum pagamento aprovado encontrado para reembolsar.", 409);
    }

    const now = new Date();
    const updatedReq = await tx.cancellationRequest.update({
      where: { id: req.id },
      data: {
        status: CancellationStatus.APPROVED,
        adminDecisionNote: note,
        decidedByUserId: params.adminUserId,
        decidedAt: now,
      },
    });

    const refund = await tx.refund.create({
      data: {
        cancellationRequestId: req.id,
        orderId: order.id,
        paymentAttemptId: approvedPayment.id,
        idempotencyKey: `delirio-ref-${approvedPayment.id}`,
        amountCents: approvedPayment.amountCents,
        status: RefundStatus.PENDING,
        initiatedByUserId: params.adminUserId,
      },
    });

    return {
      alreadyExists: false as const,
      cancellation: updatedReq,
      refund,
      providerPaymentId: approvedPayment.providerPaymentId,
      orderId: order.id,
    };
  });

  if (prep.alreadyExists) {
    return {
      cancellation: prep.cancellation,
      refund: prep.refund,
      reusedExistingRefund: true,
    };
  }

  // Passo 2 (externo): chamar provedor com X-Idempotency-Key
  try {
    const gateway = resolvePixPaymentGateway();
    const providerResult = await gateway.createRefund({
      providerPaymentId: prep.providerPaymentId!,
      amountCents: prep.refund.amountCents,
      idempotencyKey: prep.refund.idempotencyKey,
    });

    // Passo 3 (transacional): gravar resultado do reembolso, invalidar ingressos e atualizar pedido
    // IMPORTANTE: NÃO devolve produto físico ao estoque vendável automaticamente!
    const finalized = await prisma.$transaction(async (tx) => {
      await lockOrderRow(tx, prep.orderId!);

      const refundStatus =
        providerResult.status === "APPROVED"
          ? RefundStatus.APPROVED
          : providerResult.status === "FAILED"
          ? RefundStatus.FAILED
          : RefundStatus.PROCESSING;

      const updatedRefund = await tx.refund.update({
        where: { id: prep.refund.id },
        data: {
          providerRefundId: providerResult.providerRefundId,
          status: refundStatus,
          rawResponseJson: providerResult.rawResponse as object,
          confirmedAt: refundStatus === RefundStatus.APPROVED ? new Date() : null,
        },
      });

      if (refundStatus !== RefundStatus.FAILED) {
        await tx.ticket.updateMany({
          where: {
            orderId: prep.orderId!,
            status: { in: [TicketStatus.VALID, TicketStatus.USED] },
          },
          data: { status: TicketStatus.REFUNDED },
        });

        await tx.order.update({
          where: { id: prep.orderId! },
          data: {
            status:
              refundStatus === RefundStatus.APPROVED
                ? OrderStatus.REFUNDED
                : OrderStatus.REFUND_REQUESTED,
          },
        });

        await tx.cancellationRequest.update({
          where: { id: prep.cancellation.id },
          data: {
            status:
              refundStatus === RefundStatus.APPROVED
                ? CancellationStatus.COMPLETED
                : CancellationStatus.APPROVED,
          },
        });
      }

      await recordAuditLog(
        {
          actorUserId: params.adminUserId,
          actorRole: params.adminRole,
          action: "REFUND_PROCESSED",
          entityType: "Refund",
          entityId: updatedRefund.id,
          summary: `Reembolso ${updatedRefund.status} para pedido ${prep.orderId}`,
          metadata: {
            providerRefundId: providerResult.providerRefundId,
            amountCents: updatedRefund.amountCents,
          },
        },
        tx
      );

      return updatedRefund;
    });

    return {
      cancellation: prep.cancellation,
      refund: finalized,
      reusedExistingRefund: false,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Erro ao processar reembolso";
    const failedRefund = await prisma.refund.update({
      where: { id: prep.refund.id },
      data: {
        status: RefundStatus.FAILED,
        errorMessage: message.slice(0, 400),
      },
    });
    throw new CancellationDomainError(`Falha ao comunicar reembolso ao provedor: ${failedRefund.errorMessage}`, 502);
  }
}

/**
 * Registra separadamente o recebimento físico de produto devolvido,
 * decidindo se o item volta para o estoque vendável ou é descartado.
 */
export async function processPhysicalReturnRestock(params: {
  cancellationRequestId: string;
  adminUserId: string;
  adminRole: UserRole;
  action: "RECEIVED" | "RESTOCKED" | "DISCARDED";
  notes: string;
}) {
  if (params.adminRole !== UserRole.ADMIN) {
    throw new CancellationDomainError("Apenas administradores podem registrar devolução física.", 403);
  }

  return prisma.$transaction(async (tx) => {
    const req = await tx.cancellationRequest.findUnique({
      where: { id: params.cancellationRequestId },
      include: { order: { include: { items: true } } },
    });
    if (!req) throw new CancellationDomainError("Solicitação não encontrada.", 404);
    if (!req.physicalReturnRequired) {
      throw new CancellationDomainError("Este pedido não exige devolução física de produto.", 409);
    }
    if (req.physicalReturnStatus === PhysicalReturnStatus.RESTOCKED) {
      throw new CancellationDomainError("Devolução física já foi reintegrada ao estoque.", 409);
    }

    if (params.action === "RESTOCKED") {
      const variantIds = req.order.items
        .map((i) => i.variantId)
        .filter((id): id is string => Boolean(id));
      await lockProductVariantRows(tx, variantIds);

      for (const item of req.order.items) {
        if (!item.variantId) continue;
        await tx.productVariant.update({
          where: { id: item.variantId },
          data: { stockAvailable: { increment: item.quantity } },
        });
        await tx.inventoryMovement.create({
          data: {
            variantId: item.variantId,
            orderId: req.orderId,
            actorUserId: params.adminUserId,
            type: InventoryMovementType.PHYSICAL_RETURN,
            quantityDeltaAvailable: item.quantity,
            quantityDeltaReserved: 0,
            reason: `Devolução física conferida: ${params.notes.trim()}`,
          },
        });
      }
    }

    const statusMap: Record<typeof params.action, PhysicalReturnStatus> = {
      RECEIVED: PhysicalReturnStatus.RECEIVED,
      RESTOCKED: PhysicalReturnStatus.RESTOCKED,
      DISCARDED: PhysicalReturnStatus.DISCARDED,
    };

    const updated = await tx.cancellationRequest.update({
      where: { id: req.id },
      data: {
        physicalReturnStatus: statusMap[params.action],
        physicalReturnNotes: params.notes.trim(),
        physicalReturnRestockedAt: params.action === "RESTOCKED" ? new Date() : null,
      },
    });

    await recordAuditLog(
      {
        actorUserId: params.adminUserId,
        actorRole: params.adminRole,
        action: `PHYSICAL_RETURN_${params.action}`,
        entityType: "CancellationRequest",
        entityId: req.id,
        summary: `Devolução física marcada como ${params.action}: ${params.notes.trim()}`,
      },
      tx
    );

    return updated;
  });
}
