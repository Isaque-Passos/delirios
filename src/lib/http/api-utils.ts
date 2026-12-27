import { NextResponse } from "next/server";
import { ZodError, type ZodSchema } from "zod";
import { AuthError } from "@/lib/auth/session";
import { OrderDomainError } from "@/lib/orders/service";
import { PaymentDomainError } from "@/lib/payments/service";
import { TicketDomainError } from "@/lib/tickets/service";
import { CatalogDomainError } from "@/lib/catalog/service";
import { DeliveryDomainError } from "@/lib/deliveries/service";
import { CancellationDomainError } from "@/lib/cancellations/service";
import { SupportDomainError } from "@/lib/support/service";
import { PrivacyDomainError } from "@/lib/privacy/data-subject";

export function jsonOk<T>(data: T, status = 200) {
  return NextResponse.json(data, { status });
}

export function jsonError(message: string, status = 400, details?: unknown) {
  return NextResponse.json(
    details ? { error: message, details } : { error: message },
    { status }
  );
}

export async function parseJsonBody<T>(request: Request, schema: ZodSchema<T>): Promise<T> {
  const raw = await request.json().catch(() => {
    throw new OrderDomainError("Corpo da requisição JSON inválido.", 400);
  });
  return schema.parse(raw);
}

export function handleRouteError(err: unknown) {
  if (err instanceof ZodError) {
    return jsonError(
      err.issues[0]?.message || "Dados de entrada inválidos.",
      400,
      err.issues.map((i) => ({ path: i.path.join("."), message: i.message }))
    );
  }

  if (
    err instanceof AuthError ||
    err instanceof OrderDomainError ||
    err instanceof PaymentDomainError ||
    err instanceof TicketDomainError ||
    err instanceof CatalogDomainError ||
    err instanceof DeliveryDomainError ||
    err instanceof CancellationDomainError ||
    err instanceof SupportDomainError ||
    err instanceof PrivacyDomainError
  ) {
    return jsonError(err.message, err.status);
  }

  console.error("[API ERROR]", err);
  return jsonError("Erro interno inesperado. Tente novamente.", 500);
}
