import { after } from "next/server";
import {
  InventoryMovementType,
  OrderStatus,
  OrderType,
  PaymentAttemptStatus,
  PaymentProvider,
  Prisma,
  ReservationStatus,
  TicketStatus,
  WebhookStatus,
} from "@prisma/client";
import {
  lockEventRow,
  lockOrderRow,
  lockProductVariantRows,
  lockTicketLotRows,
  prisma,
  type DbTx,
} from "@/lib/db/prisma";
import { getEnv } from "@/lib/env";
import { recordAuditLog } from "@/lib/audit/audit";
import { generateOpaqueToken } from "@/lib/auth/session";
import { generateUniqueReadableCode } from "@/lib/codes";
import { formatCentsBRL } from "@/lib/format";
import { sendTransactionalEmail } from "@/lib/email/mailer";
import { renderEmail } from "@/lib/email/templates";
import { syncProcessingRefunds } from "@/lib/cancellations/service";
import {
  PixGatewayAmbiguousError,
  PixPaymentNotFoundError,
  PixPaymentRejectedError,
  isAmbiguousGatewayFailure,
  resolvePixPaymentGateway,
  verifyMercadoPagoSignature,
  type CreatePixPaymentResult,
  type FetchedPixPayment,
  type PixPaymentRef,
} from "@/lib/payments/provider";

export class PaymentDomainError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const IN_FLIGHT_RETRY_COOLDOWN_MS = 15_000;

/** Intervalo mínimo entre consultas ao provedor feitas pela página do pedido. */
const PROVIDER_POLL_INTERVAL_MS = 10_000;

/** Executa depois da resposta HTTP; fora de uma requisição (testes, scripts), executa na hora. */
async function runAfterResponse(task: () => Promise<void>): Promise<void> {
  try {
    after(task);
  } catch {
    await task();
  }
}

/** Cancela no provedor as cobranças de uma reserva liberada. Falhas não desfazem a liberação. */
async function cancelPixAtProvider(refs: PixPaymentRef[]): Promise<void> {
  if (refs.length === 0) return;
  await runAfterResponse(async () => {
    try {
      const gateway = resolvePixPaymentGateway();
      for (const ref of refs) {
        // Se já foi paga, o cancelamento é recusado e o webhook cuida da reconciliação
        await gateway.cancelPayment?.(ref).catch((err) => {
          console.warn("[PIX CANCEL]", ref.providerOrderId, err instanceof Error ? err.message : err);
        });
      }
    } catch (err) {
      console.warn("[PIX CANCEL]", err instanceof Error ? err.message : err);
    }
  });
}

/**
 * Libera todas as reservas vencidas (PENDING_PAYMENT com reservationExpiresAt <= agora).
 * Usa bloqueio de linhas em ordem determinística para evitar race condition com pagamentos concorrentes.
 */
export async function releaseExpiredReservations(now = new Date()): Promise<number> {
  const expiredOrders = await prisma.order.findMany({
    where: {
      status: OrderStatus.PENDING_PAYMENT,
      reservationExpiresAt: { lte: now },
    },
    select: { id: true },
    take: 50,
  });

  let releasedCount = 0;
  for (const row of expiredOrders) {
    const didRelease = await releaseOrderReservationById(
      row.id,
      ReservationStatus.EXPIRED,
      OrderStatus.EXPIRED,
      now
    );
    if (didRelease) releasedCount += 1;
  }
  return releasedCount;
}

const RELEASE_THROTTLE_MS = 30_000;
const releaseThrottleState = globalThis as unknown as {
  __delirioLastRelease?: number;
  __delirioReleaseInFlight?: Promise<number> | null;
};

/**
 * Versão para páginas e consultas públicas: roda a limpeza no máximo uma vez a cada 30 s por
 * processo e compartilha a execução em andamento entre requisições simultâneas. Evita que cada
 * visualização dispare até 50 transações em dias de abertura de lote. O checkout continua
 * chamando `releaseExpiredReservations()` diretamente para liberar estoque na hora.
 */
export async function releaseExpiredReservationsThrottled(): Promise<number> {
  const now = Date.now();
  if (releaseThrottleState.__delirioReleaseInFlight) {
    return releaseThrottleState.__delirioReleaseInFlight;
  }
  if (
    releaseThrottleState.__delirioLastRelease &&
    now - releaseThrottleState.__delirioLastRelease < RELEASE_THROTTLE_MS
  ) {
    return 0;
  }
  releaseThrottleState.__delirioLastRelease = now;
  const run = releaseExpiredReservations().finally(() => {
    releaseThrottleState.__delirioReleaseInFlight = null;
  });
  releaseThrottleState.__delirioReleaseInFlight = run;
  return run;
}

export async function releaseOrderReservationById(
  orderId: string,
  reservationTargetStatus: ReservationStatus,
  orderTargetStatus: OrderStatus,
  now = new Date()
): Promise<boolean> {
  let refsToCancel: PixPaymentRef[] = [];
  const released = await prisma.$transaction(async (tx) => {
    await lockOrderRow(tx, orderId);
    const order = await tx.order.findUnique({
      where: { id: orderId },
      include: {
        reservations: { where: { status: ReservationStatus.ACTIVE } },
        paymentAttempts: {
          where: { status: PaymentAttemptStatus.PENDING, provider: PaymentProvider.MERCADO_PAGO },
          select: { providerOrderId: true, providerPaymentId: true },
        },
      },
    });

    if (!order || order.status !== OrderStatus.PENDING_PAYMENT) {
      return false;
    }

    if (
      orderTargetStatus === OrderStatus.EXPIRED &&
      order.reservationExpiresAt &&
      order.reservationExpiresAt > now
    ) {
      return false;
    }

    await releaseActiveReservationsTx(tx, order.id, order.reservations, reservationTargetStatus, now);

    await tx.order.update({
      where: { id: order.id },
      data: {
        status: orderTargetStatus,
        cancelledAt: orderTargetStatus === OrderStatus.CANCELLED ? now : order.cancelledAt,
      },
    });

    await tx.paymentAttempt.updateMany({
      where: { orderId: order.id, status: PaymentAttemptStatus.PENDING },
      data: {
        status:
          orderTargetStatus === OrderStatus.EXPIRED
            ? PaymentAttemptStatus.EXPIRED
            : PaymentAttemptStatus.CANCELLED,
      },
    });

    refsToCancel = order.paymentAttempts.filter((attempt) => attempt.providerOrderId);
    return true;
  });

  await cancelPixAtProvider(refsToCancel);
  return released;
}

async function releaseActiveReservationsTx(
  tx: DbTx,
  orderId: string,
  reservations: Array<{ id: string; ticketLotId: string | null; variantId: string | null; quantity: number }>,
  targetStatus: ReservationStatus,
  now: Date
) {
  const lotIds = reservations.map((r) => r.ticketLotId).filter((id): id is string => Boolean(id));
  const variantIds = reservations.map((r) => r.variantId).filter((id): id is string => Boolean(id));

  if (lotIds.length > 0) {
    await lockTicketLotRows(tx, lotIds);
  }
  if (variantIds.length > 0) {
    await lockProductVariantRows(tx, variantIds);
  }

  for (const res of reservations) {
    if (res.ticketLotId) {
      await tx.ticketLot.update({
        where: { id: res.ticketLotId },
        data: { quantityReserved: { decrement: res.quantity } },
      });
    }
    if (res.variantId) {
      await tx.productVariant.update({
        where: { id: res.variantId },
        data: {
          stockReserved: { decrement: res.quantity },
          stockAvailable: { increment: res.quantity },
        },
      });
      await tx.inventoryMovement.create({
        data: {
          variantId: res.variantId,
          orderId,
          type: InventoryMovementType.RESERVE_RELEASE,
          quantityDeltaAvailable: res.quantity,
          quantityDeltaReserved: -res.quantity,
          reason:
            targetStatus === ReservationStatus.EXPIRED
              ? "Liberação automática por expiração do prazo Pix"
              : "Liberação por cancelamento do pedido",
        },
      });
    }

    await tx.inventoryReservation.update({
      where: { id: res.id },
      data: { status: targetStatus, releasedAt: now },
    });
  }
}

/**
 * Cria ou reaproveita uma cobrança Pix ativa para o pedido.
 * Em caso de timeout/falha ambígua na criação, mantém e reutiliza o MESMO slot e a MESMA
 * X-Idempotency-Key (e consulta previamente o provedor por external_reference) para jamais
 * gerar uma segunda cobrança no provedor.
 */
export async function createOrReusePixPaymentForOrder(orderId: string, requestingUserId?: string | null) {
  await releaseExpiredReservations();
  const env = getEnv();
  const gateway = resolvePixPaymentGateway();

  const prep = await prisma.$transaction(async (tx) => {
    await lockOrderRow(tx, orderId);
    const order = await tx.order.findUnique({
      where: { id: orderId },
      include: {
        paymentAttempts: { orderBy: { createdAt: "desc" } },
        items: true,
      },
    });

    if (!order) {
      throw new PaymentDomainError("Pedido não encontrado.", 404);
    }

    if (requestingUserId && order.userId !== requestingUserId) {
      throw new PaymentDomainError("Acesso negado a este pedido.", 403);
    }

    if (order.status === OrderStatus.PAID) {
      throw new PaymentDomainError("Este pedido já foi pago.", 409);
    }

    if (order.status !== OrderStatus.PENDING_PAYMENT) {
      throw new PaymentDomainError("Não é possível gerar cobrança Pix para pedido expirado ou cancelado.", 409);
    }

    const now = new Date();
    if (order.reservationExpiresAt && order.reservationExpiresAt <= now) {
      throw new PaymentDomainError("O prazo da reserva deste pedido expirou.", 409);
    }

    const activeAttempt = order.paymentAttempts.find(
      (attempt) =>
        attempt.status === PaymentAttemptStatus.PENDING &&
        attempt.amountCents === order.totalCents &&
        (!attempt.expiresAt || attempt.expiresAt > now) &&
        Boolean(attempt.pixQrCode)
    );

    if (activeAttempt) {
      return { reused: true as const, isRecoveryRetry: false, attempt: activeAttempt, order };
    }

    // Verifica se há tentativa em andamento ou em erro/timeout recuperável para REUTILIZAR o mesmo slot e idempotencyKey
    // Só abre um novo slot (-v2) se tentativas anteriores forem terminais (EXPIRED, CANCELLED ou REJECTED).
    const recoverableAttempt = order.paymentAttempts.find(
      (attempt) =>
        attempt.amountCents === order.totalCents &&
        (attempt.status === PaymentAttemptStatus.PENDING ||
          attempt.status === PaymentAttemptStatus.ERROR)
    );

    if (recoverableAttempt) {
      if (
        recoverableAttempt.status === PaymentAttemptStatus.PENDING &&
        !recoverableAttempt.pixQrCode &&
        now.getTime() - recoverableAttempt.updatedAt.getTime() < IN_FLIGHT_RETRY_COOLDOWN_MS
      ) {
        throw new PaymentDomainError(
          "Cobrança Pix em processamento no provedor. Aguarde alguns instantes e tente atualizar.",
          409
        );
      }

      const resetToPending = await tx.paymentAttempt.update({
        where: { id: recoverableAttempt.id },
        data: {
          status: PaymentAttemptStatus.PENDING,
          lastCheckedAt: now,
        },
      });

      return {
        reused: false as const,
        isRecoveryRetry: true,
        attempt: resetToPending,
        order,
      };
    }

    const attemptNumber = order.paymentAttempts.length + 1;
    const idempotencyKey = `delirio-pix-${order.id}-v${attemptNumber}`;
    const expiresAt =
      order.reservationExpiresAt ?? new Date(Date.now() + env.reservationTtlMinutes * 60_000);

    const createdAttempt = await tx.paymentAttempt.create({
      data: {
        orderId: order.id,
        provider: gateway.provider,
        idempotencyKey,
        currency: "BRL",
        amountCents: order.totalCents,
        status: PaymentAttemptStatus.PENDING,
        expiresAt,
      },
    });

    return {
      reused: false as const,
      isRecoveryRetry: false,
      attempt: createdAttempt,
      order,
    };
  });

  if (prep.reused) {
    return prep.attempt;
  }

  try {
    let gatewayResult: CreatePixPaymentResult | null = null;

    if (prep.attempt.providerOrderId && gateway.resumePixPayment) {
      gatewayResult = await gateway.resumePixPayment(prep.attempt.providerOrderId);
    } else if (prep.isRecoveryRetry && gateway.findPaymentByExternalReference) {
      gatewayResult = await gateway.findPaymentByExternalReference(prep.order.id);
    }

    if (!gatewayResult) {
      const reservationEndsAt =
        prep.order.reservationExpiresAt ??
        prep.attempt.expiresAt ??
        new Date(Date.now() + env.reservationTtlMinutes * 60_000);
      gatewayResult = await gateway.createPixPayment({
        orderId: prep.order.id,
        orderCode: prep.order.code,
        amountCents: prep.order.totalCents,
        description: `Atlética Delírio - Pedido ${prep.order.code}`,
        payerName: prep.order.buyerNameSnapshot,
        payerEmail: prep.order.buyerEmailSnapshot,
        expiresAt: reservationEndsAt,
        // Conta desde a criação do pedido, não de agora, para a repetição enviar o mesmo corpo
        validForMinutes: (reservationEndsAt.getTime() - prep.order.createdAt.getTime()) / 60_000,
        idempotencyKey: prep.attempt.idempotencyKey,
      });
    }

    // Para o comprador vale o prazo da reserva, não o vencimento mais longo exigido pelo provedor
    const reservationExpiresAt = prep.order.reservationExpiresAt;
    const attemptExpiresAt =
      reservationExpiresAt && reservationExpiresAt < gatewayResult.expiresAt
        ? reservationExpiresAt
        : gatewayResult.expiresAt;

    const { updated, reservationLost } = await saveCreatedPix(prep.order.id, prep.attempt.id, {
      provider: gatewayResult.provider,
      providerOrderId: gatewayResult.providerOrderId ?? null,
      providerPaymentId: gatewayResult.providerPaymentId,
      receivingAccountId: gatewayResult.receivingAccountId,
      rawStatusDetail: gatewayResult.rawStatusDetail,
      pixQrCode: gatewayResult.pixQrCode,
      pixQrCodeBase64: gatewayResult.pixQrCodeBase64,
      pixTicketUrl: gatewayResult.pixTicketUrl,
      expiresAt: attemptExpiresAt,
      lastCheckedAt: new Date(),
    });

    await recordAuditLog({
      actorUserId: prep.order.userId,
      action: prep.isRecoveryRetry ? "PAYMENT_PIX_RECOVERED" : "PAYMENT_PIX_CREATED",
      entityType: "Order",
      entityId: prep.order.id,
      summary: `${
        prep.isRecoveryRetry ? "Cobrança Pix recuperada com mesma chave idempotente" : "Cobrança Pix gerada"
      } via ${gatewayResult.provider} para pedido ${prep.order.code}`,
      metadata: {
        paymentAttemptId: updated.id,
        amountCents: updated.amountCents,
        provider: updated.provider,
      },
    });

    if (gatewayResult.status === PaymentAttemptStatus.APPROVED) {
      // Já veio paga: confirma o pedido agora, com as mesmas conferências do webhook. Se algo falhar,
      // a cobrança segue pendente e o webhook ou a página do pedido tentam de novo.
      try {
        await applyVerifiedPaymentUpdate(await gateway.fetchPayment(updated));
      } catch (err) {
        console.error("[PIX CREATE CONFIRM]", prep.order.code, err instanceof Error ? err.message : err);
      }
      return await prisma.paymentAttempt.findUniqueOrThrow({ where: { id: updated.id } });
    }

    if (reservationLost) {
      await cancelPixAtProvider([updated]);
      throw new PaymentDomainError("O prazo da reserva deste pedido expirou.", 409);
    }

    return updated;
  } catch (err) {
    if (err instanceof PaymentDomainError) throw err;
    const rejected = err instanceof PixPaymentRejectedError;
    const createdOrderId =
      err instanceof PixPaymentRejectedError || err instanceof PixGatewayAmbiguousError ? err.providerOrderId : null;
    const ambiguous = isAmbiguousGatewayFailure(err);
    const detail = err instanceof Error ? err.message : "Falha na API de pagamento";
    const prefix = ambiguous ? "AMBIGUOUS_TIMEOUT: " : "PROVIDER_ERROR: ";

    // Um webhook pode ter confirmado ou encerrado esta cobrança enquanto a chamada falhava
    await prisma.paymentAttempt.updateMany({
      where: { id: prep.attempt.id, status: PaymentAttemptStatus.PENDING },
      data: {
        // Recusada de vez, a próxima tentativa abre outra cobrança; com ERROR ela retoma esta
        status: rejected ? PaymentAttemptStatus.REJECTED : PaymentAttemptStatus.ERROR,
        ...(createdOrderId ? { providerOrderId: createdOrderId } : {}),
        rawStatusDetail: (prefix + detail).slice(0, 250),
        lastCheckedAt: new Date(),
      },
    });

    await recordAuditLog({
      actorUserId: prep.order.userId,
      action: ambiguous ? "PAYMENT_PIX_CREATE_TIMEOUT" : "PAYMENT_PIX_CREATE_ERROR",
      entityType: "Order",
      entityId: prep.order.id,
      summary: `Falha ao gerar Pix para pedido ${prep.order.code} (reserva preservada; chave idempotente mantida)`,
    }).catch(() => undefined);

    // O detalhe técnico do provedor fica no log e no painel, não na tela do comprador
    console.error("[PIX CREATE]", prep.order.code, detail);
    throw new PaymentDomainError(
      "Não foi possível gerar o Pix agora. Tente novamente em instantes.",
      ambiguous ? 504 : 502
    );
  }
}

/**
 * Salva a cobrança recém-criada com o pedido bloqueado. Entre a chamada ao provedor e este ponto, o
 * webhook pode ter aprovado o pagamento ou a reserva pode ter vencido, e nada disso pode ser desfeito.
 */
async function saveCreatedPix(
  orderId: string,
  attemptId: string,
  data: Prisma.PaymentAttemptUncheckedUpdateInput
) {
  return prisma.$transaction(async (tx) => {
    await lockOrderRow(tx, orderId);
    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { status: true } });
    const current = await tx.paymentAttempt.findUniqueOrThrow({ where: { id: attemptId }, select: { status: true } });
    const updated = await tx.paymentAttempt.update({ where: { id: attemptId }, data });
    return {
      updated,
      reservationLost:
        order.status !== OrderStatus.PENDING_PAYMENT && current.status !== PaymentAttemptStatus.APPROVED,
    };
  });
}

/** Identifica o aviso para reconhecer repetições, mesmo quando ele vem sem `id` próprio. */
function webhookEventKey(payload: Record<string, unknown>, data: Record<string, unknown>, requestId: string | null) {
  if (payload.id) return String(payload.id);
  if (data.version) return `v${data.version}`;
  return requestId ?? "unknown";
}

/** O aviso pode trazer dados do comprador; guarda só o que ajuda a investigar um problema. */
function webhookSummary(payload: Record<string, unknown>, data: Record<string, unknown>): Prisma.InputJsonObject {
  const pick = (source: Record<string, unknown>, keys: string[]) =>
    Object.fromEntries(
      keys.filter((key) => ["string", "number", "boolean"].includes(typeof source[key])).map((key) => [key, source[key]])
    );
  return {
    ...pick(payload, ["id", "type", "action", "live_mode", "date_created"]),
    data: pick(data, ["id", "status", "status_detail", "version", "external_reference"]),
  } as Prisma.InputJsonObject;
}

export async function processMercadoPagoWebhook(params: {
  xSignature: string | null;
  xRequestId: string | null;
  queryDataId: string | null;
  payload: Record<string, unknown>;
}) {
  const env = getEnv();
  const dataObj = (params.payload.data ?? {}) as Record<string, unknown>;
  const resourceId = String(params.queryDataId ?? dataObj.id ?? params.payload.id ?? "").trim();
  const externalEventId = webhookEventKey(params.payload, dataObj, params.xRequestId);
  const action = String(params.payload.action ?? params.payload.type ?? "payment.updated");

  const secret =
    env.mpWebhookSecret ||
    (env.paymentMode === "homologation" ? env.authSecret : "");

  const signatureValid = verifyMercadoPagoSignature({
    xSignature: params.xSignature,
    xRequestId: params.xRequestId,
    dataId: resourceId,
    secret,
  });

  if (!signatureValid) {
    await prisma.webhookEvent
      .create({
        data: {
          provider:
            env.paymentMode === "mercadopago"
              ? PaymentProvider.MERCADO_PAGO
              : PaymentProvider.HOMOLOGATION_MOCK,
          externalEventId: `${externalEventId}-rejected-${Date.now()}`,
          action,
          resourceId: resourceId || "missing",
          requestId: params.xRequestId,
          signatureValid: false,
          // Não guarda o corpo de requisições com assinatura inválida: qualquer um pode
          // chamar esta URL, e guardar o conteúdo deixaria encher o banco com lixo.
          payloadJson: {},
          status: WebhookStatus.REJECTED,
          errorMessage: "Assinatura HMAC x-signature inválida ou ausente",
          processedAt: new Date(),
        },
      })
      .catch(() => undefined);

    throw new PaymentDomainError("Assinatura do webhook inválida.", 401);
  }

  const provider =
    env.paymentMode === "mercadopago"
      ? PaymentProvider.MERCADO_PAGO
      : PaymentProvider.HOMOLOGATION_MOCK;

  // Deduplicação idempotente de notificações repetidas
  const eventKey = {
    provider_externalEventId_action_resourceId: { provider, externalEventId, action, resourceId },
  };
  const existing = await prisma.webhookEvent.findUnique({ where: eventKey });

  if (existing && existing.status === WebhookStatus.PROCESSED) {
    return {
      status: "IGNORED_DUPLICATE" as const,
      webhookEventId: existing.id,
    };
  }

  // Duas entregas simultâneas do mesmo aviso não podem falhar na chave única. O upsert do Prisma
  // com update vazio consulta antes de inserir e deixa essa brecha; ON CONFLICT DO NOTHING não.
  await prisma.webhookEvent.createMany({
    data: {
      provider,
      externalEventId,
      action,
      resourceId,
      requestId: params.xRequestId,
      signatureValid: true,
      payloadJson: webhookSummary(params.payload, dataObj),
      status: WebhookStatus.RECEIVED,
    },
    skipDuplicates: true,
  });
  const webhookRow = await prisma.webhookEvent.findUniqueOrThrow({ where: eventKey });

  const ignore = async (reason: string) => {
    await prisma.webhookEvent.update({
      where: { id: webhookRow.id },
      data: { status: WebhookStatus.PROCESSED, errorMessage: reason, processedAt: new Date() },
    });
    return {
      status: "IGNORED" as const,
      webhookEventId: webhookRow.id,
      reason,
      reconciliationResult: undefined,
    };
  };

  // Mercado Pago avisa por order; o simulador interno usa o formato de pagamento.
  const usesOrders = provider === PaymentProvider.MERCADO_PAGO;
  const expectedTopic = usesOrders ? "order" : "payment";
  const topic = params.payload.type;
  if (typeof topic === "string" && topic !== expectedTopic) {
    return ignore(`Tópico ${topic.slice(0, 60)} não é usado pelo site`);
  }

  try {
    const gateway = resolvePixPaymentGateway();
    const fetched = await gateway.fetchPayment(
      usesOrders
        ? { providerOrderId: resourceId, providerPaymentId: null }
        : { providerPaymentId: resourceId }
    );
    if (!(await isPaymentFromThisSite(fetched))) {
      // A mesma conta pode receber por fora do site. Responder com erro faria o aviso se repetir por dias.
      return await ignore("Pagamento não pertence a um pedido do site");
    }
    const result = await applyVerifiedPaymentUpdate(fetched);

    await prisma.webhookEvent.update({
      where: { id: webhookRow.id },
      data: {
        status: WebhookStatus.PROCESSED,
        processedAt: new Date(),
      },
    });

    return {
      status: "PROCESSED" as const,
      webhookEventId: webhookRow.id,
      reconciliationResult: result,
    };
  } catch (err) {
    if (err instanceof PixPaymentNotFoundError) {
      return ignore(err.message);
    }
    const message = err instanceof Error ? err.message : "Erro ao processar webhook";
    await prisma.webhookEvent.update({
      where: { id: webhookRow.id },
      data: {
        status: err instanceof PaymentDomainError && err.status === 422 ? WebhookStatus.REJECTED : WebhookStatus.FAILED,
        errorMessage: message.slice(0, 450),
        processedAt: new Date(),
      },
    });
    throw err;
  }
}

/** Com order, só ela identifica a cobrança: o ID da transação não é comparado com registros antigos. */
function findAttemptByProviderIds(fetched: FetchedPixPayment) {
  return prisma.paymentAttempt.findFirst({
    where: {
      provider: fetched.provider,
      ...(fetched.providerOrderId
        ? { providerOrderId: fetched.providerOrderId }
        : { providerPaymentId: fetched.providerPaymentId }),
    },
  });
}

async function isPaymentFromThisSite(fetched: FetchedPixPayment): Promise<boolean> {
  if (await findAttemptByProviderIds(fetched)) return true;
  if (!fetched.externalReference) return false;
  const order = await prisma.order.findUnique({
    where: { id: fetched.externalReference },
    select: { id: true },
  });
  return Boolean(order);
}

/**
 * Consulta o provedor quando o comprador está com a página do pedido aberta, para confirmar o
 * pagamento mesmo se o webhook atrasar ou falhar. Devolve true se o pedido pode ter mudado.
 */
export async function refreshPendingPixPayment(orderId: string): Promise<boolean> {
  const attempt = await prisma.paymentAttempt.findFirst({
    where: {
      orderId,
      provider: PaymentProvider.MERCADO_PAGO,
      status: PaymentAttemptStatus.PENDING,
      providerOrderId: { not: null },
    },
    orderBy: { createdAt: "desc" },
    select: { id: true, providerOrderId: true, providerPaymentId: true },
  });
  if (!attempt) return false;

  // Reserva a vez desta consulta: abas e requisições simultâneas não multiplicam chamadas ao provedor
  const now = new Date();
  const claimed = await prisma.paymentAttempt.updateMany({
    where: {
      id: attempt.id,
      OR: [
        { lastCheckedAt: null },
        { lastCheckedAt: { lte: new Date(now.getTime() - PROVIDER_POLL_INTERVAL_MS) } },
      ],
    },
    data: { lastCheckedAt: now },
  });
  if (claimed.count === 0) return false;

  try {
    const fetched = await resolvePixPaymentGateway().fetchPayment(attempt);
    if (fetched.status === PaymentAttemptStatus.PENDING) return false;
    await applyVerifiedPaymentUpdate(fetched);
    return true;
  } catch (err) {
    console.warn("[PIX POLL]", orderId, err instanceof Error ? err.message : err);
    return false;
  }
}

/**
 * Aplica atualização verificada no provedor.
 * Exige EXPLICITAMENTE status === PaymentAttemptStatus.APPROVED para liberar pedido,
 * emitir ingressos ou confirmar baixa de estoque. Status ERROR/PENDING/REJECTED/CANCELLED/EXPIRED
 * nunca liberam o pedido.
 */
export async function applyVerifiedPaymentUpdate(fetched: FetchedPixPayment) {
  const env = getEnv();
  const now = new Date();

  let attemptLookup = await findAttemptByProviderIds(fetched);

  // Fallback seguro caso o provedor tenha criado a cobrança e dado timeout antes de salvarmos os IDs dela
  if (!attemptLookup && fetched.externalReference) {
    attemptLookup = await prisma.paymentAttempt.findFirst({
      where: {
        orderId: fetched.externalReference,
        provider: fetched.provider,
        providerOrderId: null,
        providerPaymentId: null,
      },
      orderBy: { createdAt: "desc" },
    });
  }

  if (!attemptLookup) {
    throw new PaymentDomainError(
      `Tentativa de pagamento não localizada para ID ${fetched.providerOrderId ?? fetched.providerPaymentId}.`,
      404
    );
  }

  // Validação rigorosa de moeda, valor, referência e conta recebedora
  if (fetched.currency !== "BRL") {
    await recordAuditLog({
      action: "PAYMENT_CURRENCY_MISMATCH",
      entityType: "Order",
      entityId: attemptLookup.orderId,
      summary: `Moeda divergente (${fetched.currency}) rejeitada`,
    });
    throw new PaymentDomainError("Moeda da transação incompatível com BRL.", 422);
  }

  if (fetched.externalReference && fetched.externalReference !== attemptLookup.orderId) {
    await recordAuditLog({
      action: "PAYMENT_ORDER_MISMATCH",
      entityType: "Order",
      entityId: attemptLookup.orderId,
      summary: "Referência externa do pagamento diverge do pedido",
    });
    throw new PaymentDomainError("Pagamento pertence a outro pedido.", 422);
  }

  if (
    env.mpReceivingAccountId &&
    fetched.receivingAccountId &&
    fetched.receivingAccountId !== env.mpReceivingAccountId
  ) {
    await recordAuditLog({
      action: "PAYMENT_ACCOUNT_MISMATCH",
      entityType: "Order",
      entityId: attemptLookup.orderId,
      summary: "Conta recebedora divergente da configurada",
    });
    throw new PaymentDomainError("Conta recebedora divergente.", 422);
  }

  if (
    env.mpReceivingAccountId &&
    !fetched.receivingAccountId &&
    fetched.provider === PaymentProvider.MERCADO_PAGO &&
    fetched.status === PaymentAttemptStatus.APPROVED
  ) {
    // Falha passageira ao descobrir a conta: responde com erro para o provedor avisar de novo
    throw new PaymentDomainError("Não foi possível conferir a conta recebedora agora.", 503);
  }

  const divergentAmount = [
    fetched.amountCents,
    fetched.transactionAmountCents,
    fetched.status === PaymentAttemptStatus.APPROVED ? fetched.paidAmountCents : null,
  ].find((cents) => cents !== null && cents !== undefined && cents !== attemptLookup.amountCents);
  if (divergentAmount !== undefined) {
    await recordAuditLog({
      action: "PAYMENT_AMOUNT_MISMATCH",
      entityType: "Order",
      entityId: attemptLookup.orderId,
      summary: `Valor no provedor (${divergentAmount}) diverge do pedido (${attemptLookup.amountCents})`,
    });
    throw new PaymentDomainError("Valor do pagamento diverge do total do pedido.", 422);
  }

  let shouldSendConfirmationEmail = false;
  let refundSyncOrderId: string | null = null;
  let emailOrderData: {
    orderId: string;
    orderCode: string;
    userId: string;
    buyerEmail: string;
    buyerName: string;
    totalCents: number;
    ticketCodes: string[];
  } | null = null;

  const outcome = await prisma.$transaction(async (tx) => {
    await lockOrderRow(tx, attemptLookup.orderId);

    const order = await tx.order.findUnique({
      where: { id: attemptLookup.orderId },
      include: {
        items: true,
        reservations: true,
        tickets: true,
      },
    });

    if (!order) {
      throw new PaymentDomainError("Pedido não encontrado.", 404);
    }

    if (fetched.amountCents !== order.totalCents) {
      throw new PaymentDomainError("Valor incompatível com o pedido.", 422);
    }

    // Relê a tentativa com o pedido bloqueado para decidir com o estado mais recente
    const currentAttempt = await tx.paymentAttempt.findUniqueOrThrow({
      where: { id: attemptLookup.id },
    });
    const wasApproved = currentAttempt.status === PaymentAttemptStatus.APPROVED;
    // Um pagamento aprovado nunca "desaprova": avisos posteriores (ex.: refunded/charged_back,
    // mapeados como ERROR) não podem apagar o APPROVED, senão o reembolso não encontra o pagamento.
    const keepApproved = wasApproved && fetched.status !== PaymentAttemptStatus.APPROVED;
    if (keepApproved) {
      refundSyncOrderId = order.id;
    }
    // Consulta feita antes e aplicada depois: "pendente" não reabre uma cobrança já encerrada
    const closedStatuses: PaymentAttemptStatus[] = [
      PaymentAttemptStatus.EXPIRED,
      PaymentAttemptStatus.CANCELLED,
      PaymentAttemptStatus.REJECTED,
    ];
    const keepClosed =
      fetched.status === PaymentAttemptStatus.PENDING && closedStatuses.includes(currentAttempt.status);

    await tx.paymentAttempt.update({
      where: { id: attemptLookup.id },
      data: {
        providerOrderId: fetched.providerOrderId ?? currentAttempt.providerOrderId,
        providerPaymentId: fetched.providerPaymentId || currentAttempt.providerPaymentId,
        receivingAccountId: fetched.receivingAccountId ?? attemptLookup.receivingAccountId,
        status: keepApproved || keepClosed ? currentAttempt.status : fetched.status,
        rawStatusDetail: fetched.rawStatusDetail,
        lastCheckedAt: now,
        approvedAt:
          fetched.status === PaymentAttemptStatus.APPROVED
            ? currentAttempt.approvedAt ?? now
            : currentAttempt.approvedAt,
      },
    });

    // Idempotência: pedido já está pago e com entregas/ingressos processados
    if (order.status === OrderStatus.PAID) {
      if (fetched.status === PaymentAttemptStatus.APPROVED && !wasApproved) {
        // Segunda cobrança Pix paga para o mesmo pedido: sinaliza para estorno no painel
        await recordAuditLog(
          {
            actorUserId: order.userId,
            action: "PAYMENT_DUPLICATE_APPROVED",
            entityType: "Order",
            entityId: order.id,
            summary: `Cobrança Pix duplicada aprovada para o pedido já pago ${order.code}; estornar no painel`,
            metadata: {
              paymentAttemptId: currentAttempt.id,
              providerOrderId: fetched.providerOrderId,
              providerPaymentId: fetched.providerPaymentId,
              amountCents: fetched.amountCents,
            },
          },
          tx
        );
        return { orderStatus: OrderStatus.PAID, note: "DUPLICATE_PAYMENT" as const };
      }
      return { orderStatus: OrderStatus.PAID, note: "ALREADY_PAID" as const };
    }

    if (fetched.status === PaymentAttemptStatus.PENDING) {
      return { orderStatus: order.status, note: "STILL_PENDING" as const };
    }

    if (fetched.status === PaymentAttemptStatus.EXPIRED) {
      // Só a cobrança mais recente pode expirar o pedido: o aviso atrasado de uma cobrança
      // antiga não pode derrubar um pedido que está sendo pago por uma cobrança nova.
      const latestAttempt = await tx.paymentAttempt.findFirst({
        where: { orderId: order.id },
        orderBy: { createdAt: "desc" },
        select: { id: true },
      });
      if (latestAttempt?.id !== currentAttempt.id) {
        return { orderStatus: order.status, note: "STALE_ATTEMPT_EXPIRED" as const };
      }
      if (order.status === OrderStatus.PENDING_PAYMENT) {
        const activeReservations = order.reservations.filter((r) => r.status === ReservationStatus.ACTIVE);
        await releaseActiveReservationsTx(tx, order.id, activeReservations, ReservationStatus.EXPIRED, now);
        await tx.order.update({
          where: { id: order.id },
          data: { status: OrderStatus.EXPIRED },
        });
        return { orderStatus: OrderStatus.EXPIRED, note: "PAYMENT_EXPIRED" as const };
      }
      return { orderStatus: order.status, note: "PAYMENT_EXPIRED" as const };
    }

    if (
      fetched.status === PaymentAttemptStatus.REJECTED ||
      fetched.status === PaymentAttemptStatus.CANCELLED
    ) {
      return { orderStatus: order.status, note: "PAYMENT_NOT_APPROVED" as const };
    }

    if (fetched.status === PaymentAttemptStatus.ERROR) {
      await recordAuditLog(
        {
          actorUserId: order.userId,
          action: "PAYMENT_STATUS_ERROR_KEPT_PENDING",
          entityType: "Order",
          entityId: order.id,
          summary: `Status ERROR recebido para pedido ${order.code}; reserva ativa preservada sem liberar o pedido`,
          metadata: { providerOrderId: fetched.providerOrderId, providerPaymentId: fetched.providerPaymentId, detail: fetched.rawStatusDetail },
        },
        tx
      );
      return { orderStatus: order.status, note: "PAYMENT_ERROR_NOT_APPROVED" as const };
    }

    // Exigência explícita: SOMENTE status APPROVED pode prosseguir para liberação do pedido
    if (fetched.status !== PaymentAttemptStatus.APPROVED) {
      return { orderStatus: order.status, note: "PAYMENT_NOT_APPROVED" as const };
    }

    const activeReservations = order.reservations.filter((r) => r.status === ReservationStatus.ACTIVE);
    const reservationStillValid =
      order.status === OrderStatus.PENDING_PAYMENT &&
      activeReservations.length > 0 &&
      (!order.reservationExpiresAt || order.reservationExpiresAt > now);

    // Pagamento tardio após expiração/liberação da reserva -> NÃO emite ingresso nem baixa estoque!
    if (!reservationStillValid) {
      // Reserva vencida que ninguém liberou ainda: devolve o estoque, já que a limpeza automática
      // só olha pedidos aguardando pagamento e não encontraria mais este.
      await releaseActiveReservationsTx(tx, order.id, activeReservations, ReservationStatus.EXPIRED, now);
      await tx.order.update({
        where: { id: order.id },
        data: { status: OrderStatus.NEEDS_RECONCILIATION },
      });

      await recordAuditLog(
        {
          actorUserId: order.userId,
          action: "LATE_PAYMENT_NEEDS_RECONCILIATION",
          entityType: "Order",
          entityId: order.id,
          summary: `Pagamento aprovado após expiração/liberação da reserva do pedido ${order.code}`,
          metadata: { providerOrderId: fetched.providerOrderId, providerPaymentId: fetched.providerPaymentId },
        },
        tx
      );

      return {
        orderStatus: OrderStatus.NEEDS_RECONCILIATION,
        note: "LATE_PAYMENT_RECONCILIATION" as const,
      };
    }

    // Confirmar reservas, baixar estoque reservado, gerar ingressos e marcar pedido como PAID
    if (order.orderType === OrderType.TICKET) {
      if (order.eventId) {
        await lockEventRow(tx, order.eventId);
      }
      const lotIds = order.items.map((i) => i.ticketLotId).filter((id): id is string => Boolean(id));
      await lockTicketLotRows(tx, lotIds);

      const generatedCodes: string[] = [];

      for (const item of order.items) {
        if (!item.ticketLotId || !order.eventId) continue;

        await tx.ticketLot.update({
          where: { id: item.ticketLotId },
          data: {
            quantityReserved: { decrement: item.quantity },
            quantitySold: { increment: item.quantity },
          },
        });

        for (let i = 0; i < item.quantity; i += 1) {
          const code = await generateUniqueReadableCode("DL", async (candidate) =>
            Boolean(await tx.ticket.findUnique({ where: { code: candidate }, select: { id: true } }))
          );
          const qrSecretToken = generateOpaqueToken(24);
          await tx.ticket.create({
            data: {
              orderId: order.id,
              orderItemId: item.id,
              eventId: order.eventId,
              ticketLotId: item.ticketLotId,
              ownerUserId: order.userId,
              holderName: order.buyerNameSnapshot,
              holderEmail: order.buyerEmailSnapshot,
              code,
              qrSecretToken,
              status: TicketStatus.VALID,
            },
          });
          generatedCodes.push(code);
        }
      }

      emailOrderData = {
        orderId: order.id,
        orderCode: order.code,
        userId: order.userId,
        buyerEmail: order.buyerEmailSnapshot,
        buyerName: order.buyerNameSnapshot,
        totalCents: order.totalCents,
        ticketCodes: generatedCodes,
      };
    } else {
      const variantIds = order.items.map((i) => i.variantId).filter((id): id is string => Boolean(id));
      await lockProductVariantRows(tx, variantIds);

      for (const item of order.items) {
        if (!item.variantId) continue;
        await tx.productVariant.update({
          where: { id: item.variantId },
          data: { stockReserved: { decrement: item.quantity } },
        });
        await tx.inventoryMovement.create({
          data: {
            variantId: item.variantId,
            orderId: order.id,
            actorUserId: order.userId,
            type: InventoryMovementType.SALE_CONFIRM,
            quantityDeltaAvailable: 0,
            quantityDeltaReserved: -item.quantity,
            reason: `Saída confirmada por pagamento aprovado do pedido ${order.code}`,
          },
        });
      }

      emailOrderData = {
        orderId: order.id,
        orderCode: order.code,
        userId: order.userId,
        buyerEmail: order.buyerEmailSnapshot,
        buyerName: order.buyerNameSnapshot,
        totalCents: order.totalCents,
        ticketCodes: [],
      };
    }

    await tx.inventoryReservation.updateMany({
      where: { orderId: order.id, status: ReservationStatus.ACTIVE },
      data: { status: ReservationStatus.CONFIRMED, confirmedAt: now },
    });

    await tx.order.update({
      where: { id: order.id },
      data: {
        status: OrderStatus.PAID,
        paidAt: now,
      },
    });

    await recordAuditLog(
      {
        actorUserId: order.userId,
        action: "ORDER_PAYMENT_APPROVED",
        entityType: "Order",
        entityId: order.id,
        summary: `Pedido ${order.code} confirmado como pago (${order.orderType})`,
        metadata: {
          provider: fetched.provider,
          providerOrderId: fetched.providerOrderId,
          providerPaymentId: fetched.providerPaymentId,
          totalCents: order.totalCents,
        },
      },
      tx
    );

    shouldSendConfirmationEmail = true;
    return { orderStatus: OrderStatus.PAID, note: "CONFIRMED" as const };
  });

  // Aviso de pagamento já aprovado que mudou no provedor (ex.: reembolso concluído): conclui reembolsos pendentes
  if (refundSyncOrderId) {
    await syncProcessingRefunds({ orderId: refundSyncOrderId }).catch((err) => {
      console.error("[REFUND SYNC VIA WEBHOOK]", err);
    });
  }

  if (shouldSendConfirmationEmail && emailOrderData !== null) {
    const info = emailOrderData as {
      orderId: string;
      orderCode: string;
      userId: string;
      buyerEmail: string;
      buyerName: string;
      totalCents: number;
      ticketCodes: string[];
    };
    const ticketSummary =
      info.ticketCodes.length > 0
        ? `Ingressos emitidos: ${info.ticketCodes.join(", ")}. Acesse sua área do comprador para exibir o QR Code.`
        : "Seu pedido da loja foi confirmado e entrou na fila de preparação para entrega em Araxá/MG.";

    await sendTransactionalEmail({
      to: info.buyerEmail,
      subject: `Atlética Delírio — Pedido ${info.orderCode} confirmado`,
      ...renderEmail({
        heading: "Pagamento confirmado",
        paragraphs: [
          `Olá, ${info.buyerName}! Seu pagamento de ${formatCentsBRL(info.totalCents)} para o pedido ${info.orderCode} foi confirmado.`,
          ticketSummary,
        ],
        action: { label: "Abrir minha conta", url: `${getEnv().appBaseUrl}/minha-conta` },
      }),
      template: "order_confirmed",
      orderId: info.orderId,
      userId: info.userId,
      payload: { orderCode: info.orderCode, totalCents: info.totalCents },
    });
  }

  return outcome;
}
