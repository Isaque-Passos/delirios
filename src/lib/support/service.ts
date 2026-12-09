import {
  SupportCategory,
  SupportSenderRole,
  SupportStatus,
  UserRole,
} from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { generateUniqueReadableCode } from "@/lib/codes";
import { normalizeEmail } from "@/lib/auth/session";
import { recordAuditLog } from "@/lib/audit/audit";

export class SupportDomainError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export async function createSupportTicket(params: {
  userId?: string | null;
  orderId?: string | null;
  requesterName: string;
  requesterEmail: string;
  subject: string;
  category: SupportCategory;
  messageBody: string;
}) {
  if (params.orderId) {
    const order = await prisma.order.findUnique({ where: { id: params.orderId } });
    if (!order) {
      throw new SupportDomainError("Pedido informado não foi encontrado.", 404);
    }
    if (!params.userId || order.userId !== params.userId) {
      throw new SupportDomainError("Você só pode vincular chamados aos seus próprios pedidos.", 403);
    }
  }

  const ticket = await prisma.supportTicket.create({
    data: {
      protocol: await generateUniqueReadableCode("SUP", async (candidate) =>
        Boolean(await prisma.supportTicket.findUnique({ where: { protocol: candidate }, select: { id: true } }))
      ),
      orderId: params.orderId ?? null,
      userId: params.userId ?? null,
      requesterName: params.requesterName.trim(),
      requesterEmail: normalizeEmail(params.requesterEmail),
      subject: params.subject.trim(),
      category: params.category,
      status: SupportStatus.OPEN,
      messages: {
        create: {
          senderUserId: params.userId ?? null,
          senderRole: SupportSenderRole.BUYER,
          body: params.messageBody.trim(),
        },
      },
    },
    include: { messages: true },
  });

  await recordAuditLog({
    actorUserId: params.userId ?? null,
    action: "SUPPORT_TICKET_OPENED",
    entityType: "SupportTicket",
    entityId: ticket.id,
    summary: `Chamado ${ticket.protocol} aberto (${ticket.category})`,
  });

  return ticket;
}

export async function replySupportTicket(params: {
  supportTicketId: string;
  senderUserId: string;
  senderRole: UserRole;
  body: string;
  nextStatus?: SupportStatus;
}) {
  const body = params.body.trim();
  if (body.length < 2) {
    throw new SupportDomainError("Digite uma mensagem válida.", 400);
  }

  const ticket = await prisma.supportTicket.findUnique({
    where: { id: params.supportTicketId },
  });
  if (!ticket) {
    throw new SupportDomainError("Chamado não encontrado.", 404);
  }

  const isAdmin = params.senderRole === UserRole.ADMIN;
  if (!isAdmin && ticket.userId !== params.senderUserId) {
    throw new SupportDomainError("Você só pode responder aos próprios chamados.", 403);
  }

  const resolvedStatus =
    isAdmin && params.nextStatus
      ? params.nextStatus
      : isAdmin
      ? SupportStatus.WAITING_BUYER
      : SupportStatus.IN_PROGRESS;

  const message = await prisma.$transaction(async (tx) => {
    const created = await tx.supportMessage.create({
      data: {
        supportTicketId: ticket.id,
        senderUserId: params.senderUserId,
        senderRole: isAdmin ? SupportSenderRole.ADMIN : SupportSenderRole.BUYER,
        body,
      },
    });

    await tx.supportTicket.update({
      where: { id: ticket.id },
      data: { status: resolvedStatus },
    });

    return created;
  });

  await recordAuditLog({
    actorUserId: params.senderUserId,
    actorRole: params.senderRole,
    action: isAdmin ? "SUPPORT_ADMIN_REPLIED" : "SUPPORT_BUYER_REPLIED",
    entityType: "SupportTicket",
    entityId: ticket.id,
    summary: `Resposta registrada no chamado ${ticket.protocol} (status: ${resolvedStatus})`,
  });

  return message;
}
