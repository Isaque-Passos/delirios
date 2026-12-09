import { NextResponse } from "next/server";
import { z } from "zod";
import {
  getCurrentSessionUser,
  getRequestClientKey,
  grantOrderCapabilityCookie,
} from "@/lib/auth/session";
import { checkRateLimit } from "@/lib/audit/audit";
import { createTicketOrder, OrderPaymentSetupError } from "@/lib/orders/service";
import { handleRouteError, jsonError, jsonOk, parseJsonBody } from "@/lib/http/api-utils";

const ticketCheckoutSchema = z.object({
  eventId: z.string().min(1, "Evento obrigatório."),
  buyerName: z.string().trim().min(2, "Informe o nome do comprador.").max(120),
  buyerEmail: z.string().trim().email("Informe um e-mail válido.").max(160),
  buyerPhone: z.string().trim().max(30).optional().nullable(),
  items: z
    .array(
      z.object({
        ticketLotId: z.string().min(1),
        quantity: z.number().int().min(1).max(10),
      })
    )
    .min(1, "Selecione ao menos um lote.")
    .max(20, "Máximo de 20 itens por pedido."),
});

export async function POST(request: Request) {
  try {
    const clientKey = await getRequestClientKey();
    const limit = await checkRateLimit(`checkout:tickets:${clientKey}`, 20, 60_000 * 5);
    if (!limit.allowed) {
      return jsonError("Muitas tentativas de reserva. Aguarde alguns instantes.", 429);
    }

    const body = await parseJsonBody(request, ticketCheckoutSchema);
    const sessionUser = await getCurrentSessionUser();

    const result = await createTicketOrder({
      authenticatedUserId: sessionUser?.id ?? null,
      buyerName: body.buyerName,
      buyerEmail: body.buyerEmail,
      buyerPhone: body.buyerPhone,
      eventId: body.eventId,
      items: body.items,
    });

    await grantOrderCapabilityCookie(result.order.id, result.rawBuyerAccessToken);

    return jsonOk(
      {
        order: {
          id: result.order.id,
          code: result.order.code,
          status: result.order.status,
          totalCents: result.order.totalCents,
          reservationExpiresAt: result.order.reservationExpiresAt,
        },
        payment: {
          id: result.paymentAttempt.id,
          provider: result.paymentAttempt.provider,
          pixQrCode: result.paymentAttempt.pixQrCode,
          pixQrCodeBase64: result.paymentAttempt.pixQrCodeBase64,
          expiresAt: result.paymentAttempt.expiresAt,
        },
      },
      201
    );
  } catch (err) {
    if (err instanceof OrderPaymentSetupError) {
      // Pedido e reserva já existem: garante o acesso do comprador para ele tentar gerar o Pix de novo
      await grantOrderCapabilityCookie(err.orderId, err.rawBuyerAccessToken).catch(() => undefined);
      return NextResponse.json(
        { error: `Pedido reservado, mas o Pix não pôde ser gerado agora: ${err.message}`, orderId: err.orderId },
        { status: err.status }
      );
    }
    return handleRouteError(err);
  }
}
