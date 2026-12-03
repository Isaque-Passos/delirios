import QRCode from "qrcode";
import { CheckinOutcome, TicketStatus, UserRole } from "@prisma/client";
import { lockTicketRow, prisma } from "@/lib/db/prisma";
import { recordAuditLog } from "@/lib/audit/audit";

export class TicketDomainError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export const TICKET_QR_PREFIX = "DELIRIO_TICKET:";

export function buildTicketQrPayload(qrSecretToken: string): string {
  return `${TICKET_QR_PREFIX}${qrSecretToken}`;
}

export function extractTicketCodeOrToken(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (trimmed.startsWith(TICKET_QR_PREFIX)) {
    return trimmed.slice(TICKET_QR_PREFIX.length).trim();
  }
  return trimmed;
}

/** Gera imagem QR Code contendo exclusivamente o token opaco do ingresso (zero CPF ou dados pessoais). */
export async function generateTicketQrDataUrl(qrSecretToken: string): Promise<string> {
  return QRCode.toDataURL(buildTicketQrPayload(qrSecretToken), {
    width: 280,
    margin: 2,
    color: {
      dark: "#100E0F",
      light: "#F2EEE5",
    },
  });
}

export async function verifyDoorkeeperPermission(
  userId: string,
  role: UserRole,
  eventId: string
): Promise<boolean> {
  if (role === UserRole.ADMIN) return true;
  if (role !== UserRole.DOORKEEPER) return false;

  const assignment = await prisma.doorkeeperAssignment.findUnique({
    where: { userId_eventId: { userId, eventId } },
  });
  return Boolean(assignment?.active);
}

async function findTicketByCodeOrToken(rawValue: string) {
  const tokenOrCode = extractTicketCodeOrToken(rawValue);
  if (!tokenOrCode) return null;

  return prisma.ticket.findFirst({
    where: {
      OR: [
        { qrSecretToken: tokenOrCode },
        { code: tokenOrCode.toUpperCase() },
      ],
    },
    include: {
      event: { select: { id: true, title: true } },
      ticketLot: { select: { id: true, name: true } },
      checkedInBy: { select: { id: true, name: true } },
    },
  });
}

export async function lookupTicketForDoor(params: {
  eventId: string;
  scannedValue: string;
  operatorUserId: string;
  operatorRole: UserRole;
}) {
  const authorized = await verifyDoorkeeperPermission(
    params.operatorUserId,
    params.operatorRole,
    params.eventId
  );
  if (!authorized) {
    throw new TicketDomainError("Operador não autorizado para a portaria deste evento.", 403);
  }

  const ticket = await findTicketByCodeOrToken(params.scannedValue);
  if (!ticket) {
    return {
      found: false as const,
      state: "NOT_FOUND" as const,
      message: "Ingresso inexistente.",
    };
  }

  if (ticket.eventId !== params.eventId) {
    return {
      found: true as const,
      state: "WRONG_EVENT" as const,
      message: `Ingresso pertence a outro evento (${ticket.event.title}).`,
      ticket: {
        id: ticket.id,
        code: ticket.code,
        holderName: ticket.holderName,
        lotName: ticket.ticketLot.name,
        eventTitle: ticket.event.title,
        status: ticket.status,
      },
    };
  }

  const stateMap: Record<TicketStatus, { state: string; message: string }> = {
    VALID: { state: "VALID", message: "Ingresso válido e pronto para confirmação de entrada." },
    USED: { state: "ALREADY_USED", message: "Ingresso já utilizado anteriormente." },
    CANCELLED: { state: "CANCELLED", message: "Ingresso cancelado." },
    REFUNDED: { state: "REFUNDED", message: "Ingresso reembolsado — entrada bloqueada." },
  };

  return {
    found: true as const,
    state: stateMap[ticket.status].state,
    message: stateMap[ticket.status].message,
    ticket: {
      id: ticket.id,
      code: ticket.code,
      holderName: ticket.holderName,
      lotName: ticket.ticketLot.name,
      eventTitle: ticket.event.title,
      status: ticket.status,
      usedAt: ticket.usedAt,
      checkedInByName: ticket.checkedInBy?.name ?? null,
    },
  };
}

/**
 * Valida e confirma entrada no servidor com atomicidade absoluta no PostgreSQL.
 * Duas requisições simultâneas sobre o mesmo ingresso jamais registram duas entradas.
 */
export async function checkInTicketAtomic(params: {
  eventId: string;
  scannedValue: string;
  operatorUserId: string;
  operatorRole: UserRole;
}) {
  const authorized = await verifyDoorkeeperPermission(
    params.operatorUserId,
    params.operatorRole,
    params.eventId
  );

  if (!authorized) {
    await prisma.ticketCheckinLog
      .create({
        data: {
          eventId: params.eventId,
          operatorUserId: params.operatorUserId,
          scannedValue: params.scannedValue.slice(0, 120),
          outcome: CheckinOutcome.UNAUTHORIZED,
        },
      })
      .catch(() => undefined);

    throw new TicketDomainError("Operador não autorizado para validar ingressos deste evento.", 403);
  }

  const cleaned = extractTicketCodeOrToken(params.scannedValue);
  if (!cleaned) {
    throw new TicketDomainError("Informe o código ou leia o QR Code do ingresso.", 400);
  }

  return prisma.$transaction(async (tx) => {
    const initialTicket = await tx.ticket.findFirst({
      where: {
        OR: [{ qrSecretToken: cleaned }, { code: cleaned.toUpperCase() }],
      },
      select: { id: true },
    });

    if (!initialTicket) {
      await tx.ticketCheckinLog.create({
        data: {
          eventId: params.eventId,
          operatorUserId: params.operatorUserId,
          scannedValue: cleaned.slice(0, 120),
          outcome: CheckinOutcome.NOT_FOUND,
        },
      });
      return {
        ok: false as const,
        outcome: CheckinOutcome.NOT_FOUND,
        message: "Ingresso inexistente.",
      };
    }

    await lockTicketRow(tx, initialTicket.id);

    const ticket = await tx.ticket.findUnique({
      where: { id: initialTicket.id },
      include: {
        event: { select: { id: true, title: true } },
        ticketLot: { select: { id: true, name: true } },
        checkedInBy: { select: { id: true, name: true } },
      },
    });

    if (!ticket) {
      return {
        ok: false as const,
        outcome: CheckinOutcome.NOT_FOUND,
        message: "Ingresso inexistente.",
      };
    }

    if (ticket.eventId !== params.eventId) {
      await tx.ticketCheckinLog.create({
        data: {
          ticketId: ticket.id,
          eventId: params.eventId,
          operatorUserId: params.operatorUserId,
          scannedValue: cleaned.slice(0, 120),
          outcome: CheckinOutcome.WRONG_EVENT,
        },
      });
      return {
        ok: false as const,
        outcome: CheckinOutcome.WRONG_EVENT,
        message: `Recusado: ingresso pertence ao evento "${ticket.event.title}".`,
        ticketCode: ticket.code,
      };
    }

    if (ticket.status === TicketStatus.USED) {
      await tx.ticketCheckinLog.create({
        data: {
          ticketId: ticket.id,
          eventId: params.eventId,
          operatorUserId: params.operatorUserId,
          scannedValue: cleaned.slice(0, 120),
          outcome: CheckinOutcome.ALREADY_USED,
        },
      });
      return {
        ok: false as const,
        outcome: CheckinOutcome.ALREADY_USED,
        message: "Recusado: ingresso já utilizado.",
        ticketCode: ticket.code,
        usedAt: ticket.usedAt,
        checkedInByName: ticket.checkedInBy?.name ?? null,
      };
    }

    if (ticket.status === TicketStatus.CANCELLED) {
      await tx.ticketCheckinLog.create({
        data: {
          ticketId: ticket.id,
          eventId: params.eventId,
          operatorUserId: params.operatorUserId,
          scannedValue: cleaned.slice(0, 120),
          outcome: CheckinOutcome.CANCELLED,
        },
      });
      return {
        ok: false as const,
        outcome: CheckinOutcome.CANCELLED,
        message: "Recusado: ingresso cancelado.",
        ticketCode: ticket.code,
      };
    }

    if (ticket.status === TicketStatus.REFUNDED) {
      await tx.ticketCheckinLog.create({
        data: {
          ticketId: ticket.id,
          eventId: params.eventId,
          operatorUserId: params.operatorUserId,
          scannedValue: cleaned.slice(0, 120),
          outcome: CheckinOutcome.REFUNDED,
        },
      });
      return {
        ok: false as const,
        outcome: CheckinOutcome.REFUNDED,
        message: "Recusado: ingresso reembolsado.",
        ticketCode: ticket.code,
      };
    }

    const now = new Date();
    const updated = await tx.ticket.updateMany({
      where: {
        id: ticket.id,
        eventId: params.eventId,
        status: TicketStatus.VALID,
      },
      data: {
        status: TicketStatus.USED,
        usedAt: now,
        checkedInByUserId: params.operatorUserId,
      },
    });

    if (updated.count !== 1) {
      await tx.ticketCheckinLog.create({
        data: {
          ticketId: ticket.id,
          eventId: params.eventId,
          operatorUserId: params.operatorUserId,
          scannedValue: cleaned.slice(0, 120),
          outcome: CheckinOutcome.ALREADY_USED,
        },
      });
      return {
        ok: false as const,
        outcome: CheckinOutcome.ALREADY_USED,
        message: "Recusado: ingresso já utilizado.",
        ticketCode: ticket.code,
      };
    }

    await tx.ticketCheckinLog.create({
      data: {
        ticketId: ticket.id,
        eventId: params.eventId,
        operatorUserId: params.operatorUserId,
        scannedValue: cleaned.slice(0, 120),
        outcome: CheckinOutcome.VALID_CHECKED_IN,
      },
    });

    await recordAuditLog(
      {
        actorUserId: params.operatorUserId,
        actorRole: params.operatorRole,
        action: "TICKET_CHECKED_IN",
        entityType: "Ticket",
        entityId: ticket.id,
        summary: `Entrada confirmada do ingresso ${ticket.code}`,
        metadata: { eventId: ticket.eventId },
      },
      tx
    );

    return {
      ok: true as const,
      outcome: CheckinOutcome.VALID_CHECKED_IN,
      message: "Válido — entrada confirmada!",
      ticketCode: ticket.code,
      holderName: ticket.holderName,
      lotName: ticket.ticketLot.name,
      usedAt: now,
    };
  });
}
