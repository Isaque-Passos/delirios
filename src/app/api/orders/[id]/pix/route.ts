import { getCurrentSessionUser } from "@/lib/auth/session";
import { createOrReusePixPaymentForOrder } from "@/lib/payments/service";
import { prisma } from "@/lib/db/prisma";
import { readOrderCapabilities, verifyOrderTokenMatchesHash } from "@/lib/auth/session";
import { UserRole } from "@prisma/client";
import { handleRouteError, jsonError, jsonOk } from "@/lib/http/api-utils";

export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const order = await prisma.order.findUnique({ where: { id } });
    if (!order) {
      return jsonError("Pedido não encontrado.", 404);
    }

    const sessionUser = await getCurrentSessionUser();
    const caps = await readOrderCapabilities();
    const cap = caps.find((c) => c.orderId === order.id);
    const hasCap = Boolean(cap && verifyOrderTokenMatchesHash(cap.rawToken, order.buyerAccessTokenHash));

    if (
      !hasCap &&
      (!sessionUser || (sessionUser.role !== UserRole.ADMIN && sessionUser.id !== order.userId))
    ) {
      return jsonError("Você não tem permissão para acessar esta cobrança.", 403);
    }

    const attempt = await createOrReusePixPaymentForOrder(order.id);
    return jsonOk({
      payment: {
        id: attempt.id,
        provider: attempt.provider,
        status: attempt.status,
        amountCents: attempt.amountCents,
        pixQrCode: attempt.pixQrCode,
        pixQrCodeBase64: attempt.pixQrCodeBase64,
        expiresAt: attempt.expiresAt,
      },
    });
  } catch (err) {
    return handleRouteError(err);
  }
}
