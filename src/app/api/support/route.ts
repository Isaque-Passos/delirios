import { z } from "zod";
import { SupportCategory, UserRole } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import {
  getCurrentSessionUser,
  getRequestClientKey,
  requireSessionUser,
} from "@/lib/auth/session";
import { checkRateLimit } from "@/lib/audit/audit";
import { createSupportTicket } from "@/lib/support/service";
import { handleRouteError, jsonError, jsonOk, parseJsonBody } from "@/lib/http/api-utils";

const createSupportSchema = z.object({
  orderId: z.string().optional().nullable(),
  requesterName: z.string().trim().min(2, "Informe seu nome.").max(120),
  requesterEmail: z.string().trim().email("Informe um e-mail válido.").max(160),
  subject: z.string().trim().min(3, "Informe o assunto.").max(160),
  category: z.nativeEnum(SupportCategory).default(SupportCategory.GENERAL),
  messageBody: z.string().trim().min(5, "Descreva sua dúvida ou solicitação.").max(2000),
});

export async function GET() {
  try {
    const user = await requireSessionUser();
    const where = user.role === UserRole.ADMIN ? {} : { userId: user.id };
    const tickets = await prisma.supportTicket.findMany({
      where,
      orderBy: { updatedAt: "desc" },
      include: {
        order: { select: { id: true, code: true } },
        messages: { orderBy: { createdAt: "asc" } },
      },
    });
    return jsonOk({ tickets });
  } catch (err) {
    return handleRouteError(err);
  }
}

export async function POST(request: Request) {
  try {
    const clientKey = await getRequestClientKey();
    const limit = await checkRateLimit(`support:create:${clientKey}`, 10, 60_000 * 10);
    if (!limit.allowed) {
      return jsonError("Muitos chamados enviados em sequência. Aguarde alguns minutos.", 429);
    }

    const sessionUser = await getCurrentSessionUser();
    const body = await parseJsonBody(request, createSupportSchema);

    const ticket = await createSupportTicket({
      userId: sessionUser?.id ?? null,
      orderId: body.orderId || null,
      requesterName: sessionUser ? sessionUser.name : body.requesterName,
      requesterEmail: sessionUser ? sessionUser.email : body.requesterEmail,
      subject: body.subject,
      category: body.category ?? SupportCategory.GENERAL,
      messageBody: body.messageBody,
    });

    return jsonOk({ ticket }, 201);
  } catch (err) {
    return handleRouteError(err);
  }
}
