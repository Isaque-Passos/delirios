import { z } from "zod";
import { PaymentAttemptStatus, PaymentProvider, UserRole } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import {
  getCurrentSessionUser,
  readOrderCapabilities,
  verifyOrderTokenMatchesHash,
} from "@/lib/auth/session";
import { getEnv } from "@/lib/env";
import {
  buildMercadoPagoSignatureHeader,
  getHomologationGatewayInstance,
} from "@/lib/payments/provider";
import { processMercadoPagoWebhook } from "@/lib/payments/service";
import { handleRouteError, jsonError, jsonOk, parseJsonBody } from "@/lib/http/api-utils";

const simulateSchema = z.object({
  orderId: z.string().min(1),
  outcome: z.enum(["APPROVED", "EXPIRED", "REJECTED"]),
});

/**
 * Endpoint EXCLUSIVO de homologação para simular retorno oficial do provedor via fluxo de webhook assinado.
 * Bloqueado em produção ou quando PAYMENT_MODE != homologation.
 */
export async function POST(request: Request) {
  try {
    const env = getEnv();
    if (env.appEnv === "production" || env.paymentMode !== "homologation") {
      return jsonError("Simulador desativado fora do ambiente de homologação.", 403);
    }

    const sessionUser = await getCurrentSessionUser();
    const body = await parseJsonBody(request, simulateSchema);

    const order = await prisma.order.findUnique({
      where: { id: body.orderId },
      include: {
        paymentAttempts: { orderBy: { createdAt: "desc" }, take: 1 },
      },
    });

    if (!order) {
      return jsonError("Pedido não encontrado.", 404);
    }

    // Exige vínculo com o pedido: admin, dono logado ou visitante com o cookie de acesso do checkout.
    // Antes, um visitante anônimo podia "pagar" qualquer pedido de um servidor de homologação.
    const isAdminOrOwner =
      sessionUser !== null &&
      (sessionUser.role === UserRole.ADMIN || sessionUser.id === order.userId);
    const caps = await readOrderCapabilities();
    const cap = caps.find((c) => c.orderId === order.id);
    const hasCheckoutCapability = Boolean(
      cap && verifyOrderTokenMatchesHash(cap.rawToken, order.buyerAccessTokenHash)
    );
    if (!isAdminOrOwner && !hasCheckoutCapability) {
      return jsonError("Sem permissão para simular este pedido.", 403);
    }

    const attempt = order.paymentAttempts[0];
    if (!attempt || !attempt.providerPaymentId || attempt.provider !== PaymentProvider.HOMOLOGATION_MOCK) {
      return jsonError("Nenhuma tentativa Pix de homologação ativa para este pedido.", 409);
    }

    const mappedStatus =
      body.outcome === "APPROVED"
        ? PaymentAttemptStatus.APPROVED
        : body.outcome === "EXPIRED"
        ? PaymentAttemptStatus.EXPIRED
        : PaymentAttemptStatus.REJECTED;

    getHomologationGatewayInstance().setSimulatedPayment({
      provider: PaymentProvider.HOMOLOGATION_MOCK,
      providerPaymentId: attempt.providerPaymentId,
      receivingAccountId: "HOMOLOG_ACCOUNT",
      externalReference: order.id,
      currency: "BRL",
      amountCents: attempt.amountCents,
      status: mappedStatus,
      rawStatusDetail: `homologation_simulated_${body.outcome.toLowerCase()}`,
    });

    const ts = String(Math.floor(Date.now() / 1000));
    const requestId = `homolog-req-${Date.now()}`;
    const secret = env.mpWebhookSecret || env.authSecret;
    const xSignature = buildMercadoPagoSignatureHeader({
      dataId: attempt.providerPaymentId,
      requestId,
      ts,
      secret,
    });

    const result = await processMercadoPagoWebhook({
      xSignature,
      xRequestId: requestId,
      queryDataId: attempt.providerPaymentId,
      payload: {
        id: `${attempt.providerPaymentId}-${body.outcome}-${ts}`,
        action: `payment.${body.outcome.toLowerCase()}`,
        type: "payment",
        data: { id: attempt.providerPaymentId },
      },
    });

    return jsonOk({ ok: true, result });
  } catch (err) {
    return handleRouteError(err);
  }
}
