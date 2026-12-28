import {
  CancellationStatus,
  InventoryMovementType,
  OrderStatus,
  OrderType,
  PaymentAttemptStatus,
  PhysicalReturnStatus,
  RefundStatus,
  TicketStatus,
  UserRole,
} from "@prisma/client";
import { lockOrderRow, lockProductVariantRows, lockTicketLotRows, prisma, type DbTx } from "@/lib/db/prisma";
import { recordAuditLog } from "@/lib/audit/audit";
import { isAmbiguousGatewayFailure, resolvePixPaymentGateway, type CreateRefundResult } from "@/lib/payments/provider";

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

  // Passo 1 (transacional): validar regras, bloquear pedido/pagamento e criar (ou retomar) o registro Refund
  const prep = await prisma.$transaction(async (tx) => {
    const req = await tx.cancellationRequest.findUnique({
      where: { id: params.cancellationRequestId },
    });
    if (!req) throw new CancellationDomainError("Solicitação não encontrada.", 404);

    await lockOrderRow(tx, req.orderId);

    // Relê a solicitação já com o pedido bloqueado para evitar decisões concorrentes
    const lockedReq = await tx.cancellationRequest.findUniqueOrThrow({ where: { id: req.id } });

    const order = await tx.order.findUnique({
      where: { id: lockedReq.orderId },
      include: {
        tickets: true,
        paymentAttempts: { orderBy: { createdAt: "desc" } },
        refunds: { orderBy: { createdAt: "desc" } },
      },
    });
    if (!order) throw new CancellationDomainError("Pedido não encontrado.", 404);

    const existingFinishedRefund = order.refunds.find(
      (r) =>
        r.cancellationRequestId === lockedReq.id &&
        (r.status === RefundStatus.APPROVED || r.status === RefundStatus.PROCESSING)
    );
    if (existingFinishedRefund) {
      return {
        kind: "REUSED" as const,
        cancellation: lockedReq,
        refund: existingFinishedRefund,
      };
    }

    // APPROVED continua aceito para permitir nova tentativa depois de um reembolso que falhou
    if (!APPROVABLE_CANCELLATION_STATUSES.includes(lockedReq.status)) {
      throw new CancellationDomainError("Solicitação já finalizada.", 409);
    }

    if (
      order.tickets.some((t) => t.status === TicketStatus.USED) &&
      !params.allowUsedTicketOverride
    ) {
      throw new CancellationDomainError(
        "Ingresso já utilizado na portaria exige tratamento administrativo explícito.",
        409
      );
    }

    const updatedReq = await tx.cancellationRequest.update({
      where: { id: lockedReq.id },
      data: {
        status: CancellationStatus.APPROVED,
        adminDecisionNote: note,
        decidedByUserId: params.adminUserId,
        decidedAt: new Date(),
      },
    });

    // Reembolso criado mas sem confirmação do provedor (ex.: queda do servidor): reenvia com a MESMA chave idempotente
    const pendingRefund = order.refunds.find(
      (r) => r.cancellationRequestId === lockedReq.id && r.status === RefundStatus.PENDING
    );
    if (pendingRefund) {
      const attempt = order.paymentAttempts.find((p) => p.id === pendingRefund.paymentAttemptId);
      if (!attempt?.providerPaymentId) {
        throw new CancellationDomainError("Pagamento do reembolso pendente não localizado.", 409);
      }
      return {
        kind: "SEND" as const,
        cancellation: updatedReq,
        refund: pendingRefund,
      };
    }

    const approvedPayment = order.paymentAttempts.find(
      (p) => p.status === PaymentAttemptStatus.APPROVED
    );
    if (!approvedPayment || !approvedPayment.providerPaymentId) {
      throw new CancellationDomainError("Nenhum pagamento aprovado encontrado para reembolsar.", 409);
    }

    const refund = await tx.refund.create({
      data: {
        cancellationRequestId: lockedReq.id,
        orderId: order.id,
        paymentAttemptId: approvedPayment.id,
        idempotencyKey: await nextRefundIdempotencyKey(tx, approvedPayment.id, "delirio-ref"),
        amountCents: approvedPayment.amountCents,
        status: RefundStatus.PENDING,
        initiatedByUserId: params.adminUserId,
      },
    });

    return {
      kind: "SEND" as const,
      cancellation: updatedReq,
      refund,
    };
  });

  if (prep.kind === "REUSED") {
    return {
      cancellation: prep.cancellation,
      refund: prep.refund,
      reusedExistingRefund: true,
    };
  }

  const finalized = await sendRefundToProviderAndApply({
    refundId: prep.refund.id,
    actorUserId: params.adminUserId,
    actorRole: params.adminRole,
  });

  const cancellation = await prisma.cancellationRequest.findUniqueOrThrow({
    where: { id: prep.cancellation.id },
  });

  return {
    cancellation,
    refund: finalized,
    reusedExistingRefund: false,
  };
}

const APPROVABLE_CANCELLATION_STATUSES: CancellationStatus[] = [
  CancellationStatus.REQUESTED,
  CancellationStatus.UNDER_REVIEW,
  CancellationStatus.APPROVED,
];

/**
 * Gera a chave idempotente do reembolso. A primeira tentativa mantém o formato original
 * (`<prefixo>-<paymentAttemptId>`); novas tentativas após falha recebem sufixo `-r2`, `-r3`...
 * Sem isso, a restrição UNIQUE de Refund.idempotencyKey impedia qualquer nova tentativa.
 */
export async function nextRefundIdempotencyKey(
  tx: DbTx,
  paymentAttemptId: string,
  prefix: string
): Promise<string> {
  const previous = await tx.refund.count({ where: { paymentAttemptId } });
  return previous === 0 ? `${prefix}-${paymentAttemptId}` : `${prefix}-${paymentAttemptId}-r${previous + 1}`;
}

function toRefundStatus(status: CreateRefundResult["status"]): RefundStatus {
  if (status === "APPROVED") return RefundStatus.APPROVED;
  if (status === "FAILED") return RefundStatus.FAILED;
  return RefundStatus.PROCESSING;
}

/**
 * Envia o reembolso ao provedor e aplica o resultado localmente.
 * - Recusa do provedor: marca o reembolso como FAILED (pode ser tentado de novo, com outra chave).
 * - Timeout ou falha temporária: continua PENDING e a nova tentativa repete a mesma chave.
 * - Falha ao gravar os efeitos locais DEPOIS que o provedor aceitou: o reembolso NÃO é marcado
 *   como FAILED (o dinheiro já pode ter sido devolvido); fica PROCESSING com o ID do provedor para
 *   que `syncProcessingRefunds` conclua os efeitos (ingressos, pedido, solicitação).
 */
export async function sendRefundToProviderAndApply(params: {
  refundId: string;
  actorUserId: string;
  actorRole: UserRole;
}) {
  const gateway = resolvePixPaymentGateway();
  const refund = await prisma.refund.findUniqueOrThrow({
    where: { id: params.refundId },
    include: { paymentAttempt: true },
  });

  let providerResult: CreateRefundResult;
  try {
    providerResult = await gateway.createRefund({
      providerOrderId: refund.paymentAttempt.providerOrderId,
      providerPaymentId: refund.paymentAttempt.providerPaymentId,
      amountCents: refund.amountCents,
      partial: refund.amountCents < refund.paymentAttempt.amountCents,
      idempotencyKey: refund.idempotencyKey,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Erro ao processar reembolso";
    const failedRefund = await prisma.refund.update({
      where: { id: params.refundId },
      data: {
        // Sem resposta, o dinheiro pode já ter sido devolvido: continua PENDING para repetir com a mesma chave
        status: isAmbiguousGatewayFailure(err) ? RefundStatus.PENDING : RefundStatus.FAILED,
        errorMessage: message.slice(0, 400),
      },
    });
    throw new CancellationDomainError(
      `Falha ao comunicar reembolso ao provedor: ${failedRefund.errorMessage}`,
      502
    );
  }

  try {
    return await prisma.$transaction((tx) =>
      applyRefundOutcomeTx(tx, {
        refundId: params.refundId,
        status: toRefundStatus(providerResult.status),
        providerRefundId: providerResult.providerRefundId,
        rawResponse: providerResult.rawResponse,
        actorUserId: params.actorUserId,
        actorRole: params.actorRole,
      })
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Erro ao gravar reembolso";
    await prisma.refund
      .update({
        where: { id: params.refundId },
        data: {
          status: RefundStatus.PROCESSING,
          providerRefundId: providerResult.providerRefundId,
          errorMessage: `Provedor aceitou o reembolso, mas a atualização local falhou: ${message}`.slice(0, 400),
        },
      })
      .catch(() => undefined);
    throw new CancellationDomainError(
      "O reembolso foi enviado ao provedor, mas houve falha ao atualizar o pedido. Use \"Sincronizar reembolsos\" no painel para concluir.",
      500
    );
  }
}

/**
 * Grava o resultado de um reembolso e aplica os efeitos no pedido conforme a origem:
 * - Reembolso de cancelamento: invalida ingressos (os não usados voltam à venda no lote),
 *   atualiza pedido e solicitação.
 * - Reembolso de reconciliação (pagamento tardio): pedido vai para REFUNDED quando aprovado.
 * - Reembolso de pagamento duplicado (pedido já pago por outra cobrança): o pedido não muda.
 * Deve ser chamada dentro de transação; bloqueia a linha do pedido.
 */
export async function applyRefundOutcomeTx(
  tx: DbTx,
  input: {
    refundId: string;
    status: RefundStatus;
    providerRefundId: string | null;
    rawResponse?: Record<string, unknown>;
    actorUserId: string | null;
    actorRole: UserRole | null;
  }
) {
  const current = await tx.refund.findUniqueOrThrow({ where: { id: input.refundId } });
  await lockOrderRow(tx, current.orderId);

  const order = await tx.order.findUniqueOrThrow({
    where: { id: current.orderId },
    include: { paymentAttempts: { where: { status: PaymentAttemptStatus.APPROVED } } },
  });

  const updatedRefund = await tx.refund.update({
    where: { id: current.id },
    data: {
      providerRefundId: input.providerRefundId ?? current.providerRefundId,
      status: input.status,
      rawResponseJson: input.rawResponse ? (input.rawResponse as object) : undefined,
      confirmedAt: input.status === RefundStatus.APPROVED ? new Date() : null,
      errorMessage: input.status === RefundStatus.FAILED ? current.errorMessage ?? "Reembolso recusado pelo provedor" : null,
    },
  });

  if (input.status !== RefundStatus.FAILED) {
    if (current.cancellationRequestId) {
      // Ingressos ainda não usados devolvem a vaga ao lote para voltar à venda.
      // Ingresso já usado na portaria não volta (a pessoa já entrou no evento).
      const unusedTickets = await tx.ticket.findMany({
        where: { orderId: order.id, status: TicketStatus.VALID },
        select: { ticketLotId: true },
      });
      const returnedPerLot = new Map<string, number>();
      for (const t of unusedTickets) {
        returnedPerLot.set(t.ticketLotId, (returnedPerLot.get(t.ticketLotId) ?? 0) + 1);
      }
      if (returnedPerLot.size > 0) {
        await lockTicketLotRows(tx, [...returnedPerLot.keys()]);
        for (const [ticketLotId, quantity] of returnedPerLot) {
          await tx.ticketLot.update({
            where: { id: ticketLotId },
            data: { quantitySold: { decrement: quantity } },
          });
        }
      }

      await tx.ticket.updateMany({
        where: {
          orderId: order.id,
          status: { in: [TicketStatus.VALID, TicketStatus.USED] },
        },
        data: { status: TicketStatus.REFUNDED },
      });

      await tx.order.update({
        where: { id: order.id },
        data: {
          status:
            input.status === RefundStatus.APPROVED
              ? OrderStatus.REFUNDED
              : OrderStatus.REFUND_REQUESTED,
        },
      });

      await tx.cancellationRequest.update({
        where: { id: current.cancellationRequestId },
        data: {
          status:
            input.status === RefundStatus.APPROVED
              ? CancellationStatus.COMPLETED
              : CancellationStatus.APPROVED,
        },
      });
    } else if (
      input.status === RefundStatus.APPROVED &&
      order.status === OrderStatus.NEEDS_RECONCILIATION
    ) {
      await tx.order.update({
        where: { id: order.id },
        data: { status: OrderStatus.REFUNDED },
      });
    }
  }

  await recordAuditLog(
    {
      actorUserId: input.actorUserId,
      actorRole: input.actorRole,
      action: "REFUND_PROCESSED",
      entityType: "Refund",
      entityId: updatedRefund.id,
      summary: `Reembolso ${updatedRefund.status} para pedido ${order.code}`,
      metadata: {
        providerRefundId: updatedRefund.providerRefundId,
        amountCents: updatedRefund.amountCents,
      },
    },
    tx
  );

  return updatedRefund;
}

/**
 * Consulta no provedor os reembolsos que ficaram "em processamento" e conclui os que mudaram.
 * Chamada pelo painel (Sincronizar reembolsos) e pelo webhook de pagamento.
 */
export async function syncProcessingRefunds(params: {
  orderId?: string;
  actorUserId?: string | null;
  actorRole?: UserRole | null;
} = {}) {
  const gateway = resolvePixPaymentGateway();
  const pending = await prisma.refund.findMany({
    where: {
      status: RefundStatus.PROCESSING,
      providerRefundId: { not: null },
      ...(params.orderId ? { orderId: params.orderId } : {}),
    },
    include: { paymentAttempt: { select: { providerOrderId: true, providerPaymentId: true } } },
    orderBy: { createdAt: "asc" },
    take: 50,
  });

  const summary = { checked: 0, approved: 0, failed: 0, stillProcessing: 0, errors: 0 };
  if (!gateway.fetchRefund) return summary;

  for (const refund of pending) {
    if (!refund.paymentAttempt.providerPaymentId || !refund.providerRefundId) continue;
    summary.checked += 1;
    try {
      const result = await gateway.fetchRefund({
        ...refund.paymentAttempt,
        providerRefundId: refund.providerRefundId,
      });
      const status = toRefundStatus(result.status);
      // Aplica também quando continua PROCESSING, para concluir efeitos locais que falharam antes
      await prisma.$transaction((tx) =>
        applyRefundOutcomeTx(tx, {
          refundId: refund.id,
          status,
          providerRefundId: result.providerRefundId,
          rawResponse: result.rawResponse,
          actorUserId: params.actorUserId ?? null,
          actorRole: params.actorRole ?? null,
        })
      );
      if (status === RefundStatus.APPROVED) summary.approved += 1;
      else if (status === RefundStatus.FAILED) summary.failed += 1;
      else summary.stillProcessing += 1;
    } catch (err) {
      summary.errors += 1;
      console.error("[REFUND SYNC]", refund.id, err);
    }
  }

  return summary;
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
    const found = await tx.cancellationRequest.findUnique({
      where: { id: params.cancellationRequestId },
      select: { orderId: true },
    });
    if (!found) throw new CancellationDomainError("Solicitação não encontrada.", 404);
    // Bloqueia o pedido para que dois cliques simultâneos não devolvam o item ao estoque duas vezes
    await lockOrderRow(tx, found.orderId);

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
    // Só existe devolução física depois que o cancelamento foi aprovado
    if (
      req.status !== CancellationStatus.APPROVED &&
      req.status !== CancellationStatus.COMPLETED
    ) {
      throw new CancellationDomainError(
        "Registre a devolução física somente após aprovar o cancelamento do pedido.",
        409
      );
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
