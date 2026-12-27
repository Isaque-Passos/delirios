/**
 * Direitos do titular (LGPD art. 18): acesso/portabilidade (exportação) e
 * eliminação (anonimização da conta).
 *
 * Pedidos e pagamentos não são apagados: ficam retidos pelo prazo legal
 * (art. 16, I — obrigações fiscais e do CDC), sem os dados de contato do titular
 * que não são necessários para isso.
 */
import {
  CancellationStatus,
  DeliveryStatus,
  EventStatus,
  OrderStatus,
  Prisma,
  RefundStatus,
  TicketStatus,
  UserRole,
} from "@prisma/client";
import { lockUserRow, prisma, type DbTx } from "@/lib/db/prisma";
import { recordAuditLog } from "@/lib/audit/audit";
import { PRIVACY_POLICY_VERSION } from "@/lib/privacy/policy";

export class PrivacyDomainError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export const ANONYMIZED_NAME = "Titular excluído";

export function anonymizedEmailFor(userId: string) {
  return `excluido-${userId}@anonimizado.invalid`;
}

/** Exportação completa dos dados do titular em formato estruturado (art. 18, II e V). */
export async function exportUserData(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: {
      sessions: {
        orderBy: { createdAt: "desc" },
        select: { createdAt: true, expiresAt: true, revokedAt: true, userAgent: true },
      },
      orders: {
        orderBy: { createdAt: "desc" },
        include: {
          event: { select: { title: true, startsAt: true, venueName: true } },
          items: {
            select: {
              itemType: true,
              titleSnapshot: true,
              variantSnapshot: true,
              unitPriceCentsSnapshot: true,
              quantity: true,
              totalCentsSnapshot: true,
            },
          },
          tickets: {
            select: {
              code: true,
              holderName: true,
              holderEmail: true,
              status: true,
              usedAt: true,
              createdAt: true,
            },
          },
          delivery: {
            select: {
              recipientName: true,
              recipientPhone: true,
              street: true,
              number: true,
              complement: true,
              neighborhood: true,
              city: true,
              state: true,
              zipCode: true,
              notes: true,
              status: true,
              dispatchedAt: true,
              deliveredAt: true,
            },
          },
          paymentAttempts: {
            select: { provider: true, amountCents: true, status: true, approvedAt: true, createdAt: true },
          },
          cancellations: {
            select: { status: true, reason: true, adminDecisionNote: true, createdAt: true },
          },
          refunds: { select: { amountCents: true, status: true, confirmedAt: true, createdAt: true } },
        },
      },
      supportTickets: {
        orderBy: { createdAt: "desc" },
        include: {
          messages: {
            orderBy: { createdAt: "asc" },
            select: { senderRole: true, body: true, createdAt: true },
          },
        },
      },
    },
  });

  if (!user) throw new PrivacyDomainError("Conta não encontrada.", 404);

  return {
    geradoEm: new Date().toISOString(),
    controlador: "Atlética Delírio — Biomedicina UNIARAXÁ",
    observacao:
      "Cópia dos seus dados pessoais tratados pela Atlética Delírio, conforme o art. 18 da LGPD. Sua senha não é incluída porque é guardada apenas em formato criptografado.",
    conta: {
      nome: user.name,
      email: user.email,
      telefone: user.phone,
      documento: user.documentOptional,
      perfil: user.role,
      possuiSenha: Boolean(user.passwordHash),
      criadaEm: user.createdAt,
      atualizadaEm: user.updatedAt,
      cienciaPoliticaPrivacidadeEm: user.privacyAcceptedAt,
      versaoPoliticaPrivacidade: user.privacyPolicyVersion,
    },
    sessoes: user.sessions,
    pedidos: user.orders.map((o) => ({
      codigo: o.code,
      tipo: o.orderType,
      status: o.status,
      evento: o.event,
      nomeComprador: o.buyerNameSnapshot,
      emailComprador: o.buyerEmailSnapshot,
      telefoneComprador: o.buyerPhoneSnapshot,
      subtotalCentavos: o.subtotalCents,
      taxaEntregaCentavos: o.deliveryFeeCents,
      totalCentavos: o.totalCents,
      criadoEm: o.createdAt,
      pagoEm: o.paidAt,
      canceladoEm: o.cancelledAt,
      itens: o.items,
      ingressos: o.tickets,
      entrega: o.delivery,
      pagamentos: o.paymentAttempts,
      cancelamentos: o.cancellations,
      reembolsos: o.refunds,
    })),
    atendimentos: user.supportTickets.map((t) => ({
      protocolo: t.protocol,
      assunto: t.subject,
      categoria: t.category,
      status: t.status,
      criadoEm: t.createdAt,
      mensagens: t.messages,
    })),
  };
}

const OPEN_ORDER_STATUSES: OrderStatus[] = [
  OrderStatus.PENDING_PAYMENT,
  OrderStatus.NEEDS_RECONCILIATION,
  OrderStatus.REFUND_REQUESTED,
];
const OPEN_DELIVERY_STATUSES: DeliveryStatus[] = [
  DeliveryStatus.AWAITING_PREPARATION,
  DeliveryStatus.PREPARING,
  DeliveryStatus.OUT_FOR_DELIVERY,
];
const OPEN_CANCELLATION_STATUSES: CancellationStatus[] = [
  CancellationStatus.REQUESTED,
  CancellationStatus.UNDER_REVIEW,
  CancellationStatus.APPROVED,
];
const OPEN_REFUND_STATUSES: RefundStatus[] = [RefundStatus.PENDING, RefundStatus.PROCESSING];

/**
 * Motivos que impedem a exclusão agora (para o titular não perder o que comprou
 * nem deixar um reembolso sem destino). Lista vazia = pode excluir.
 */
export async function getAccountDeletionBlockers(userId: string, now = new Date(), db: DbTx = prisma): Promise<string[]> {
  const blockers: string[] = [];

  const [openOrders, openDeliveries, openCancellations, openRefunds, futureTickets] = await Promise.all([
    db.order.count({ where: { userId, status: { in: OPEN_ORDER_STATUSES } } }),
    db.delivery.count({
      where: { order: { userId, status: OrderStatus.PAID }, status: { in: OPEN_DELIVERY_STATUSES } },
    }),
    db.cancellationRequest.count({ where: { userId, status: { in: OPEN_CANCELLATION_STATUSES } } }),
    db.refund.count({ where: { order: { userId }, status: { in: OPEN_REFUND_STATUSES } } }),
    db.ticket.count({
      where: {
        ownerUserId: userId,
        status: TicketStatus.VALID,
        event: {
          status: { notIn: [EventStatus.CANCELLED, EventStatus.CLOSED] },
          OR: [
            { endsAt: { gt: now } },
            { endsAt: null, startsAt: { gt: new Date(now.getTime() - 24 * 60 * 60 * 1000) } },
            { endsAt: null, startsAt: null },
          ],
        },
      },
    }),
  ]);

  if (openOrders > 0) blockers.push("Você tem pedido aguardando pagamento ou em análise.");
  if (openDeliveries > 0) blockers.push("Você tem entrega de produto ainda não concluída.");
  if (openCancellations > 0) blockers.push("Você tem pedido de cancelamento em andamento.");
  if (openRefunds > 0) blockers.push("Você tem reembolso em processamento.");
  if (futureTickets > 0) blockers.push("Você tem ingresso válido para um evento que ainda vai acontecer.");

  return blockers;
}

/**
 * Anonimiza a conta do titular (art. 18, VI). Irreversível.
 * Remove dados de contato, endereço, senha e sessões; mantém os registros
 * financeiros mínimos exigidos por lei.
 */
export async function anonymizeUserAccount(userId: string) {
  await prisma.$transaction(async (tx) => {
    await lockUserRow(tx, userId);
    const user = await tx.user.findUnique({ where: { id: userId } });
    if (!user || user.anonymizedAt) throw new PrivacyDomainError("Conta não encontrada.", 404);
    if (user.role !== UserRole.BUYER) {
      throw new PrivacyDomainError(
        "Contas da organização (admin ou portaria) devem ser desativadas por outro administrador.",
        403
      );
    }

    const blockers = await getAccountDeletionBlockers(userId, new Date(), tx);
    if (blockers.length > 0) {
      throw new PrivacyDomainError(
        `Ainda não é possível excluir sua conta: ${blockers.join(" ")} Tente de novo depois que isso for concluído ou fale com o suporte.`,
        409
      );
    }

    const anonEmail = anonymizedEmailFor(userId);
    const now = new Date();

    await tx.session.deleteMany({ where: { userId } });
    await tx.authToken.deleteMany({ where: { OR: [{ userId }, { email: user.email }] } });

    await tx.order.updateMany({
      where: { userId },
      data: { buyerNameSnapshot: ANONYMIZED_NAME, buyerEmailSnapshot: anonEmail, buyerPhoneSnapshot: null, notes: null },
    });

    await tx.delivery.updateMany({
      where: { order: { userId } },
      data: {
        recipientName: ANONYMIZED_NAME,
        recipientPhone: "removido",
        street: "removido",
        number: "-",
        complement: null,
        neighborhood: "removido",
        zipCode: "00000-000",
        notes: null,
      },
    });

    await tx.ticket.updateMany({
      where: { ownerUserId: userId },
      data: { holderName: ANONYMIZED_NAME, holderEmail: anonEmail },
    });

    await tx.supportTicket.updateMany({
      where: { userId },
      data: { requesterName: ANONYMIZED_NAME, requesterEmail: anonEmail },
    });

    await tx.emailLog.updateMany({
      where: { OR: [{ userId }, { toEmail: user.email }] },
      data: { toEmail: anonEmail, payloadJson: Prisma.DbNull },
    });

    await tx.user.update({
      where: { id: userId },
      data: {
        name: ANONYMIZED_NAME,
        email: anonEmail,
        phone: null,
        documentOptional: null,
        passwordHash: null,
        active: false,
        anonymizedAt: now,
      },
    });

    await recordAuditLog(
      {
        actorUserId: userId,
        actorRole: UserRole.BUYER,
        action: "LGPD_ACCOUNT_ANONYMIZED",
        entityType: "User",
        entityId: userId,
        summary: `Conta anonimizada a pedido do titular (política ${PRIVACY_POLICY_VERSION})`,
      },
      tx
    );
  });
}
