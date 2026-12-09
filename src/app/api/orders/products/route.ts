import { NextResponse } from "next/server";
import { z } from "zod";
import {
  getCurrentSessionUser,
  getRequestClientKey,
  grantOrderCapabilityCookie,
} from "@/lib/auth/session";
import { checkRateLimit } from "@/lib/audit/audit";
import { createProductOrder, OrderPaymentSetupError } from "@/lib/orders/service";
import { handleRouteError, jsonError, jsonOk, parseJsonBody } from "@/lib/http/api-utils";

const productCheckoutSchema = z.object({
  buyerName: z.string().trim().min(2, "Informe o nome do comprador.").max(120),
  buyerEmail: z.string().trim().email("Informe um e-mail válido.").max(160),
  buyerPhone: z.string().trim().min(8, "Informe um telefone/WhatsApp válido.").max(30),
  items: z
    .array(
      z.object({
        variantId: z.string().min(1),
        quantity: z.number().int().min(1).max(10),
      })
    )
    .min(1, "Adicione ao menos um produto ao pedido.")
    .max(20, "Máximo de 20 itens por pedido."),
  delivery: z.object({
    recipientName: z.string().trim().min(2, "Informe o nome do destinatário.").max(120),
    recipientPhone: z.string().trim().min(8, "Informe o telefone de quem receberá.").max(30),
    street: z.string().trim().min(2, "Informe a rua/avenida.").max(160),
    number: z.string().trim().min(1, "Informe o número.").max(30),
    complement: z.string().trim().max(120).optional().nullable(),
    neighborhood: z.string().trim().min(2, "Informe o bairro.").max(100),
    city: z.string().trim().min(2, "Informe a cidade.").max(80),
    state: z.string().trim().min(2, "Informe o estado (UF).").max(30),
    zipCode: z.string().trim().min(8, "Informe um CEP válido.").max(15),
    notes: z.string().trim().max(240).optional().nullable(),
  }),
});

export async function POST(request: Request) {
  try {
    const clientKey = await getRequestClientKey();
    const limit = await checkRateLimit(`checkout:products:${clientKey}`, 20, 60_000 * 5);
    if (!limit.allowed) {
      return jsonError("Muitas tentativas de pedido. Aguarde alguns instantes.", 429);
    }

    const body = await parseJsonBody(request, productCheckoutSchema);
    const sessionUser = await getCurrentSessionUser();

    const result = await createProductOrder({
      authenticatedUserId: sessionUser?.id ?? null,
      buyerName: body.buyerName,
      buyerEmail: body.buyerEmail,
      buyerPhone: body.buyerPhone,
      items: body.items,
      delivery: body.delivery,
    });

    await grantOrderCapabilityCookie(result.order.id, result.rawBuyerAccessToken);

    return jsonOk(
      {
        order: {
          id: result.order.id,
          code: result.order.code,
          status: result.order.status,
          subtotalCents: result.order.subtotalCents,
          deliveryFeeCents: result.order.deliveryFeeCents,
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
